import type { Job } from "bullmq";
import { getQueue, type QueueKey } from "@/server/queue/queues";
import { executeNodeJob, processDomainEvent } from "@/server/automation/engine";
import { deliverMessage } from "@/server/messaging/outbound";
import { performWebhookDelivery } from "@/server/services/webhook.service";
import { launchCampaign, processRecipientStep } from "@/server/marketing/campaign-runner";
import { sendTaskReminder } from "@/server/automation/maintenance";

const ORDER: QueueKey[] = ["events", "workflows", "messages", "webhooks", "campaigns", "maintenance"];

async function run(key: QueueKey, job: Job) {
  const d = job.data as Record<string, string>;
  switch (key) {
    case "events":
      return processDomainEvent(d.eventId!);
    case "workflows":
      return executeNodeJob({ data: job.data, attemptsMade: 0, opts: { attempts: 1 } } as never);
    case "messages":
      return deliverMessage(d.messageId!, { finalAttempt: true });
    case "webhooks":
      return performWebhookDelivery(d.deliveryId!, { finalAttempt: true });
    case "campaigns":
      return d.kind === "launch" ? launchCampaign(d.campaignId!) : processRecipientStep(d.recipientId!);
    case "maintenance":
      return d.kind === "task-reminder" ? sendTaskReminder(d.taskId!, d.at) : null;
  }
}

/**
 * Processes queued jobs in-process until the queues are empty (deterministic alternative to a
 * running worker). Delayed jobs are left alone unless `promoteDelayed` is set. Errors are collected.
 */
export async function drainQueues(opts: { promoteDelayed?: boolean; maxRounds?: number; only?: QueueKey[] } = {}) {
  const errors: { queue: string; jobId?: string; error: string }[] = [];
  let total = 0;
  for (let round = 0; round < (opts.maxRounds ?? 30); round++) {
    let processed = 0;
    for (const key of opts.only ?? ORDER) {
      const q = getQueue(key);
      if (opts.promoteDelayed) for (const j of await q.getJobs(["delayed"])) await j.promote();
      const jobs = await q.getJobs(["waiting", "prioritized"], 0, 200, true);
      for (const job of jobs) {
        await job.remove().catch(() => undefined);
        try {
          await run(key, job);
        } catch (e) {
          errors.push({ queue: key, jobId: job.id, error: (e as Error).message });
        }
        processed++;
      }
    }
    total += processed;
    if (!processed) break;
  }
  return { processed: total, errors };
}

export async function clearQueues() {
  for (const key of ORDER) await getQueue(key).obliterate({ force: true });
}

export async function delayedJobs(key: QueueKey) {
  return getQueue(key).getJobs(["delayed"]);
}
