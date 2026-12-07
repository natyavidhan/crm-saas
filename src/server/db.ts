import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";

/**
 * Models that carry an `organizationId` column. The tenant extension below injects the
 * organization id into every query on these models. Keep in sync with prisma/schema.prisma
 * (enforced by tests/unit/tenant-models.test.ts).
 */
export const TENANT_MODELS = new Set<string>([
  "Membership",
  "Invitation",
  "ApiKey",
  "AuditLog",
  "LeadStage",
  "LeadSource",
  "Lead",
  "Tag",
  "CustomFieldDefinition",
  "Company",
  "Contact",
  "Pipeline",
  "PipelineStage",
  "Deal",
  "LostReason",
  "LeadStageHistory",
  "DealStageHistory",
  "Activity",
  "Attachment",
  "Task",
  "Notification",
  "AssignmentRule",
  "Conversation",
  "Message",
  "MessageTemplate",
  "SuppressionEntry",
  "TrackedLink",
  "DomainEvent",
  "Workflow",
  "WorkflowVersion",
  "WorkflowExecution",
  "WorkflowExecutionStep",
  "Segment",
  "Campaign",
  "CampaignRecipient",
  "Form",
  "FormSubmission",
  "ProductCategory",
  "TaxRate",
  "Product",
  "Quotation",
  "Invoice",
  "Payment",
  "NumberSequence",
  "Integration",
  "UserCalendarConnection",
  "IntegrationLog",
  "OutgoingWebhook",
  "WebhookDelivery",
  "IncomingWebhook",
  "AiInteraction",
]);

function createPrismaClient() {
  const adapter = new PrismaPg({
    connectionString: process.env.DATABASE_URL,
    max: Number(process.env.DATABASE_POOL_SIZE ?? 10),
  });
  return new PrismaClient({
    adapter,
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });
}

const globalForPrisma = globalThis as unknown as { __crmPrisma?: ReturnType<typeof createPrismaClient> };

/** Unscoped client. Only for platform-level code (auth, public endpoints resolving a tenant, workers). */
export const prisma = globalForPrisma.__crmPrisma ?? createPrismaClient();
if (process.env.NODE_ENV !== "production") globalForPrisma.__crmPrisma = prisma;

type AnyArgs = Record<string, unknown> & {
  where?: Record<string, unknown>;
  data?: unknown;
  create?: Record<string, unknown>;
};

function withOrg(where: unknown, organizationId: string) {
  return { ...((where as Record<string, unknown>) ?? {}), organizationId };
}

/**
 * Returns a Prisma client whose queries on tenant models are always constrained to
 * `organizationId`. Reads, updates and deletes get `organizationId` merged into `where`;
 * creates get it set on `data`. Callers must use scalar foreign keys (e.g. `stageId`)
 * rather than `connect` for tenant models.
 */
export function tenantDb(organizationId: string) {
  if (!organizationId) throw new Error("tenantDb requires an organizationId");
  return prisma.$extends({
    name: "tenant-isolation",
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (!model || !TENANT_MODELS.has(model)) return query(args);
          const a = (args ?? {}) as AnyArgs;
          switch (operation) {
            case "findUnique":
            case "findUniqueOrThrow":
            case "findFirst":
            case "findFirstOrThrow":
            case "findMany":
            case "count":
            case "aggregate":
            case "groupBy":
            case "update":
            case "updateMany":
            case "updateManyAndReturn":
            case "delete":
            case "deleteMany":
              a.where = withOrg(a.where, organizationId);
              break;
            case "create":
              a.data = { ...((a.data as Record<string, unknown>) ?? {}), organizationId };
              break;
            case "createMany":
            case "createManyAndReturn":
              a.data = Array.isArray(a.data)
                ? a.data.map((d) => ({ ...(d as Record<string, unknown>), organizationId }))
                : { ...((a.data as Record<string, unknown>) ?? {}), organizationId };
              break;
            case "upsert":
              a.where = withOrg(a.where, organizationId);
              a.create = { ...(a.create ?? {}), organizationId };
              break;
            default:
              break;
          }
          return query(a as typeof args);
        },
      },
    },
  });
}

export type TenantDb = ReturnType<typeof tenantDb>;
/** Transaction client type for a tenant-scoped client. */
export type TenantTx = Parameters<Parameters<TenantDb["$transaction"]>[0]>[0];
