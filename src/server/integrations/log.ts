import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/server/db";

export interface IntegrationLogInput {
  provider: string;
  direction: "OUTBOUND" | "INBOUND";
  event: string;
  status: "SUCCESS" | "ERROR" | "INFO";
  message?: string;
  details?: Record<string, unknown>;
  durationMs?: number;
}

const SECRET_KEYS = /token|secret|password|authorization|api[_-]?key|signature/i;

/** Removes anything that looks like a credential before it is written to the log table. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 5) return "[truncated]";
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, SECRET_KEYS.test(k) ? "[redacted]" : redact(v, depth + 1)]),
    );
  }
  if (typeof value === "string" && value.length > 2000) return `${value.slice(0, 2000)}…`;
  return value;
}

/** Appends an integration log entry (connection tests, sends, webhooks). Never throws. */
export async function logIntegration(organizationId: string, entry: IntegrationLogInput) {
  try {
    const integration = await prisma.integration.findFirst({
      where: { organizationId, provider: entry.provider as never },
      select: { id: true },
    });
    await prisma.integrationLog.create({
      data: {
        organizationId,
        integrationId: integration?.id ?? null,
        provider: entry.provider,
        direction: entry.direction,
        event: entry.event,
        status: entry.status,
        message: entry.message?.slice(0, 2000),
        details: entry.details ? (redact(entry.details) as Prisma.InputJsonValue) : undefined,
        durationMs: entry.durationMs,
      },
    });
  } catch (error) {
    console.error("[integration-log] failed to write log:", (error as Error).message);
  }
}
