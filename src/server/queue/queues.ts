import { Queue, type JobsOptions } from "bullmq";
import type IORedis from "ioredis";
import { createRedisConnection } from "@/server/redis";

export const QUEUES = {
  events: "crm-events",
  workflows: "crm-workflows",
  messages: "crm-messages",
  campaigns: "crm-campaigns",
  webhooks: "crm-webhooks",
  maintenance: "crm-maintenance",
} as const;

export type QueueKey = keyof typeof QUEUES;

export interface EventJob {
  eventId: string;
}
export interface WorkflowJob {
  executionId: string;
  nodeKey: string;
  iteration?: number;
}
export interface MessageJob {
  messageId: string;
}
export interface CampaignJob {
  kind: "launch" | "recipient-step";
  campaignId: string;
  recipientId?: string;
}
export interface WebhookJob {
  deliveryId: string;
}
export interface MaintenanceJob {
  kind:
    | "task-reminder"
    | "calendar-sync"
    | "outbox-sweep"
    | "overdue-tasks"
    | "task-reminders"
    | "customer-inactivity"
    | "scheduled-workflow"
    | "campaign-scheduler"
    | "availability-reset"
    | "stalled-executions";
  workflowId?: string;
  taskId?: string;
  organizationId?: string;
  at?: string;
}

const g = globalThis as unknown as { __crmQueues?: Map<string, Queue>; __crmQueueConn?: IORedis };

function connection(): IORedis {
  g.__crmQueueConn ??= createRedisConnection();
  return g.__crmQueueConn;
}

export function getQueue<T = unknown>(key: QueueKey): Queue<T> {
  g.__crmQueues ??= new Map();
  let q = g.__crmQueues.get(key);
  if (!q) {
    q = new Queue(QUEUES[key], {
      connection: connection(),
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: "exponential", delay: 3000 },
        removeOnComplete: { count: 2000, age: 7 * 24 * 3600 },
        removeOnFail: { count: 5000, age: 30 * 24 * 3600 },
      },
    });
    g.__crmQueues.set(key, q);
  }
  return q as Queue<T>;
}

/** BullMQ job ids must not contain ':' – normalise anything we derive ids from. */
export function jobId(...parts: (string | number)[]): string {
  return parts.join("_").replace(/:/g, "-");
}

export async function enqueue<T>(key: QueueKey, name: string, data: T, opts: JobsOptions = {}) {
  return getQueue<T>(key).add(name as never, data as never, opts);
}

export async function closeQueues() {
  await Promise.all([...(g.__crmQueues?.values() ?? [])].map((q) => q.close()));
  g.__crmQueues?.clear();
  await g.__crmQueueConn?.quit().catch(() => undefined);
  g.__crmQueueConn = undefined;
}
