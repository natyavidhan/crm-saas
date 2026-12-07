/**
 * Background worker: a long-running process that executes automations, sends messages, runs
 * campaigns, delivers webhooks and performs periodic maintenance. Runs independently of the web
 * app, so automations continue with no user online.
 *
 *   npm run worker          (development, TypeScript via tsx)
 *   npm run worker:start    (production, bundled dist/worker.mjs)
 */
import http from "node:http";
import { DelayedError, Worker, type Job } from "bullmq";
import { prisma } from "@/server/db";
import { createRedisConnection, getRedis } from "@/server/redis";
import { getEnv } from "@/server/env";
import { QUEUES, closeQueues, getQueue, type CampaignJob, type EventJob, type MaintenanceJob, type MessageJob, type WebhookJob, type WorkflowJob } from "@/server/queue/queues";
import { executeNodeJob, processDomainEvent } from "@/server/automation/engine";
import {
  processCustomerInactivity,
  processOverdueTasks,
  resetAvailability,
  resyncAllSchedules,
  runScheduledWorkflow,
  sendTaskReminder,
  sweepOutbox,
  sweepStalledExecutions,
  sweepStalledMessages,
  sweepTaskReminders,
} from "@/server/automation/maintenance";
import { deliverMessage, markFinalFailure, OutboundRateLimited } from "@/server/messaging/outbound";
import { performWebhookDelivery } from "@/server/services/webhook.service";
import { launchCampaign, processRecipientStep, scheduleDueCampaigns } from "@/server/marketing/campaign-runner";
import { syncTaskToGoogle } from "@/server/services/calendar-sync.service";

const env = getEnv();
const log = (level: "info" | "warn" | "error", msg: string, extra?: Record<string, unknown>) =>
  console[level](JSON.stringify({ ts: new Date().toISOString(), level, msg, ...extra }));

const isFinal = (job: Job) => job.attemptsMade + 1 >= (job.opts.attempts ?? 1);

const workers: Worker[] = [];

function startWorker<T>(name: string, processor: (job: Job<T>, token?: string) => Promise<unknown>, concurrency = env.WORKER_CONCURRENCY) {
  const worker = new Worker<T>(name, processor, { connection: createRedisConnection(), concurrency, lockDuration: 120_000 });
  worker.on("failed", (job, err) => {
    if (err instanceof DelayedError) return;
    log("warn", "job failed", { queue: name, jobId: job?.id, attempts: job?.attemptsMade, error: err.message });
  });
  worker.on("error", (err) => log("error", "worker error", { queue: name, error: err.message }));
  workers.push(worker as unknown as Worker);
  return worker;
}

startWorker<EventJob>(QUEUES.events, async (job) => processDomainEvent(job.data.eventId));

startWorker<WorkflowJob>(QUEUES.workflows, async (job) => executeNodeJob(job));

startWorker<MessageJob>(QUEUES.messages, async (job, token) => {
  try {
    return await deliverMessage(job.data.messageId, { finalAttempt: isFinal(job) });
  } catch (error) {
    if (error instanceof OutboundRateLimited) {
      await job.moveToDelayed(Date.now() + error.retryAfterSeconds * 1000, token);
      throw new DelayedError();
    }
    if (isFinal(job)) await markFinalFailure(job.data.messageId, (error as Error).message);
    throw error;
  }
});

startWorker<CampaignJob>(QUEUES.campaigns, async (job) => {
  if (job.data.kind === "launch") return launchCampaign(job.data.campaignId);
  if (job.data.recipientId) return processRecipientStep(job.data.recipientId);
  return { skipped: true };
}, 2);

startWorker<WebhookJob>(QUEUES.webhooks, async (job) => performWebhookDelivery(job.data.deliveryId, { finalAttempt: isFinal(job) }));

startWorker<MaintenanceJob & { eventId?: string }>(QUEUES.maintenance, async (job) => {
  switch (job.data.kind) {
    case "outbox-sweep":
      return sweepOutbox();
    case "stalled-executions":
      return { executions: await sweepStalledExecutions(), messages: await sweepStalledMessages() };
    case "overdue-tasks":
      return processOverdueTasks();
    case "task-reminders":
      return sweepTaskReminders();
    case "task-reminder":
      return job.data.taskId ? sendTaskReminder(job.data.taskId, job.data.at) : null;
    case "customer-inactivity":
      return processCustomerInactivity();
    case "availability-reset":
      return resetAvailability();
    case "campaign-scheduler":
      return scheduleDueCampaigns();
    case "scheduled-workflow":
      return job.data.workflowId ? runScheduledWorkflow(job.data.workflowId, job.processedOn ?? Date.now()) : null;
    case "calendar-sync":
      return job.data.taskId && job.data.organizationId ? syncTaskToGoogle(job.data.organizationId, job.data.taskId) : null;
    default:
      return null;
  }
}, 2);

async function registerSchedulers() {
  const q = getQueue("maintenance");
  const every = (id: MaintenanceJob["kind"], ms: number) => q.upsertJobScheduler(id, { every: ms }, { name: id, data: { kind: id } });
  await every("outbox-sweep", 30_000);
  await every("overdue-tasks", 5 * 60_000);
  await every("task-reminders", 5 * 60_000);
  await every("availability-reset", 15 * 60_000);
  await every("campaign-scheduler", 60_000);
  await every("stalled-executions", 10 * 60_000);
  await q.upsertJobScheduler("customer-inactivity", { pattern: "15 * * * *" }, { name: "customer-inactivity", data: { kind: "customer-inactivity" } });
  const res = await resyncAllSchedules();
  log("info", "schedulers registered", { scheduledWorkflows: res.scheduled });
}

let healthServer: http.Server | null = null;
if (process.env.WORKER_HEALTH_PORT) {
  healthServer = http
    .createServer(async (_req, res) => {
      try {
        await getRedis().ping();
        await prisma.$queryRaw`SELECT 1`;
        const running = workers.every((w) => w.isRunning());
        res.writeHead(running ? 200 : 503, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: running, workers: workers.length }));
      } catch (error) {
        res.writeHead(503, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: false, error: (error as Error).message }));
      }
    })
    .listen(Number(process.env.WORKER_HEALTH_PORT));
}

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  log("info", "shutting down", { signal });
  const timer = setTimeout(() => process.exit(1), 30_000);
  try {
    await Promise.all(workers.map((w) => w.close()));
    await closeQueues();
    await getRedis().quit().catch(() => undefined);
    await prisma.$disconnect();
    healthServer?.close();
  } finally {
    clearTimeout(timer);
    process.exit(0);
  }
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("unhandledRejection", (reason) => log("error", "unhandled rejection", { reason: String(reason) }));

registerSchedulers()
  .then(() => log("info", "worker started", { queues: Object.values(QUEUES), concurrency: env.WORKER_CONCURRENCY }))
  .catch((error) => {
    log("error", "failed to register schedulers", { error: (error as Error).message });
    process.exit(1);
  });
