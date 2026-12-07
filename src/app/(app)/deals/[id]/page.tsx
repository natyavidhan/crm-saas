import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { aiAvailability } from "@/server/ai/provider";
import { AiInsightsPanel } from "@/components/ai/ai-insights-panel";
import { can } from "@/server/context";
import { NotFoundError } from "@/server/errors";
import { getDeal, getDealFormOptions } from "@/server/services/deal.service";
import { listTimeline } from "@/server/services/activity.service";
import { listAttachments } from "@/server/services/attachment.service";
import { listTasksForRecord } from "@/server/services/task.service";
import { memberOptions } from "@/server/services/options.service";
import { PageHeader } from "@/components/shared/page-header";
import { DetailItem, DetailList, Panel } from "@/components/crm/detail";
import { CustomFieldValue } from "@/components/crm/custom-fields";
import { DealStatusBadge } from "@/components/crm/badges";
import { Timeline } from "@/components/crm/timeline";
import { toTimelineItems } from "@/components/crm/timeline-utils";
import { Attachments } from "@/components/crm/attachments";
import { RelatedTasks } from "@/components/crm/related-tasks";
import { PurchaseHistory } from "@/components/crm/record-tables";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { formatDate, formatDateTime, formatMoney } from "@/lib/format";
import { DealFormDialog } from "../deal-form-dialog";
import { DealStageBar, DealOutcomeActions } from "./deal-detail-client";

export const metadata: Metadata = { title: "Deal" };

export default async function DealDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx, user } = await requirePageSession();
  let deal;
  try {
    deal = await getDeal(ctx, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const target = { dealId: id };
  const [timeline, files, tasks, users, options, ai] = await Promise.all([
    listTimeline(ctx, target),
    listAttachments(ctx, target),
    listTasksForRecord(ctx, target),
    memberOptions(ctx),
    getDealFormOptions(ctx),
    aiAvailability(ctx.organizationId),
  ]);
  const aiOn = ai.enabled && can(ctx, "ai.use");
  const canWrite = can(ctx, "deals.write");
  const cf = (deal.customFields as Record<string, unknown>) ?? {};
  const probability = deal.probability ?? deal.stage.probability;
  const contactName = deal.contact ? [deal.contact.firstName, deal.contact.lastName].filter(Boolean).join(" ") : null;
  const path = `/deals/${id}`;

  return (
    <>
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            {deal.title}
            <DealStatusBadge status={deal.status} />
          </span>
        }
        description={`${formatMoney(deal.value.toString(), deal.currency)} · ${deal.pipeline.name}${deal.company ? ` · ${deal.company.name}` : contactName ? ` · ${contactName}` : ""}`}
        actions={
          <>
            {can(ctx, "quotations.manage") ? (
              <Button asChild size="sm" variant="outline">
                <Link href={`/quotations/new?dealId=${deal.id}`}>Create quotation</Link>
              </Button>
            ) : null}
            {can(ctx, "invoices.manage") ? (
              <Button asChild size="sm" variant="outline">
                <Link href={`/invoices/new?dealId=${deal.id}`}>Create invoice</Link>
              </Button>
            ) : null}
            {canWrite ? (
              <DealFormDialog
                mode="edit"
                pipelines={options.pipelines.map((p) => ({ id: p.id, name: p.name, stages: p.stages.map((s) => ({ id: s.id, name: s.name, type: s.type, probability: s.probability })) }))}
                users={users}
                customFields={options.customFields}
                canAssign={can(ctx, "deals.read.all")}
                deal={{
                  id: deal.id,
                  title: deal.title,
                  value: deal.value.toString(),
                  pipelineId: deal.pipelineId,
                  stageId: deal.stageId,
                  probability: deal.probability,
                  expectedCloseDate: deal.expectedCloseDate?.toISOString() ?? null,
                  ownerId: deal.ownerId,
                  contact: deal.contact ? { id: deal.contact.id, label: contactName! } : null,
                  company: deal.company ? { id: deal.company.id, label: deal.company.name } : null,
                  description: deal.description,
                  customFields: cf,
                }}
              />
            ) : null}
            <DealOutcomeActions
              dealId={deal.id}
              status={deal.status}
              lostReasons={options.lostReasons.map((r) => ({ id: r.id, name: r.name }))}
              canWrite={canWrite}
              canDelete={can(ctx, "deals.delete")}
            />
          </>
        }
      >
        <DealStageBar
          dealId={deal.id}
          currentStageId={deal.stageId}
          stages={deal.pipeline.stages.map((s) => ({ id: s.id, name: s.name, color: s.color, type: s.type }))}
          lostReasons={options.lostReasons.map((r) => ({ id: r.id, name: r.name }))}
          canWrite={canWrite}
        />
      </PageHeader>
      <div className="grid grid-cols-1 gap-6 px-4 py-4 sm:px-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0">
          <Tabs defaultValue="activity">
            <TabsList>
              <TabsTrigger value="activity">Activity</TabsTrigger>
              <TabsTrigger value="tasks">Tasks ({tasks.filter((t) => t.status === "OPEN" || t.status === "IN_PROGRESS").length})</TabsTrigger>
              <TabsTrigger value="documents">Quotes & invoices ({deal.quotations.length + deal.invoices.length})</TabsTrigger>
              <TabsTrigger value="files">Files ({files.length})</TabsTrigger>
            </TabsList>
            <TabsContent value="activity" className="pt-3">
              <Timeline items={toTimelineItems(timeline)} target={target} path={path} currentUserId={user.id} canWrite={canWrite} />
            </TabsContent>
            <TabsContent value="tasks" className="pt-3">
              <RelatedTasks target={target} tasks={tasks} users={users} canWrite={can(ctx, "tasks.write")} />
            </TabsContent>
            <TabsContent value="documents" className="pt-3">
              <PurchaseHistory invoices={deal.invoices} quotations={deal.quotations} />
            </TabsContent>
            <TabsContent value="files" className="pt-3">
              <Attachments
                target={target}
                path={path}
                canWrite={canWrite}
                items={files.map((f) => ({ id: f.id, fileName: f.fileName, sizeBytes: f.sizeBytes, mimeType: f.mimeType, createdAt: f.createdAt.toISOString(), uploadedBy: f.uploadedBy?.name ?? null }))}
              />
            </TabsContent>
          </Tabs>
        </div>
        <aside className="grid content-start gap-4">
          {aiOn ? <AiInsightsPanel type="deal" id={deal.id} /> : null}
          <Panel title="Deal details">
            <DetailList>
              <DetailItem label="Value">{formatMoney(deal.value.toString(), deal.currency)}</DetailItem>
              <DetailItem label="Probability">
                {probability}% {deal.probability === null ? <span className="text-xs text-muted-foreground">(stage default)</span> : null}
              </DetailItem>
              <DetailItem label="Weighted">{formatMoney((Number(deal.value) * probability) / 100, deal.currency)}</DetailItem>
              <DetailItem label="Expected close">{deal.expectedCloseDate ? formatDate(deal.expectedCloseDate) : null}</DetailItem>
              <DetailItem label="Owner">{deal.owner?.name}</DetailItem>
              <DetailItem label="Contact">{deal.contact ? <Link className="hover:underline" href={`/contacts/${deal.contact.id}`}>{contactName}</Link> : null}</DetailItem>
              <DetailItem label="Company">{deal.company ? <Link className="hover:underline" href={`/companies/${deal.company.id}`}>{deal.company.name}</Link> : null}</DetailItem>
              <DetailItem label="Origin lead">{deal.lead ? <Link className="hover:underline" href={`/leads/${deal.lead.id}`}>{[deal.lead.firstName, deal.lead.lastName].filter(Boolean).join(" ")}</Link> : null}</DetailItem>
              {deal.status === "WON" ? <DetailItem label="Won on">{formatDate(deal.wonAt)}</DetailItem> : null}
              {deal.status === "LOST" ? (
                <>
                  <DetailItem label="Lost on">{formatDate(deal.lostAt)}</DetailItem>
                  <DetailItem label="Lost reason">{deal.lostReason?.name}</DetailItem>
                  <DetailItem label="Details">{deal.lostReasonNote}</DetailItem>
                </>
              ) : null}
              <DetailItem label="Created">{`${formatDateTime(deal.createdAt)}${deal.createdBy ? ` by ${deal.createdBy.name}` : ""}`}</DetailItem>
            </DetailList>
          </Panel>
          {options.customFields.length ? (
            <Panel title="Custom fields">
              <DetailList>
                {options.customFields.map((d) => (
                  <DetailItem key={d.id} label={d.label}>
                    <CustomFieldValue def={d} value={cf[d.key]} />
                  </DetailItem>
                ))}
              </DetailList>
            </Panel>
          ) : null}
          {deal.description ? (
            <Panel title="Description">
              <p className="text-sm whitespace-pre-wrap">{deal.description}</p>
            </Panel>
          ) : null}
          <Panel title="Stage history">
            <ol className="grid gap-2 text-sm">
              {deal.stageHistory.map((h) => (
                <li key={h.id} className="flex flex-wrap justify-between gap-x-2">
                  <span>
                    {h.fromStage ? `${h.fromStage.name} → ` : "Entered "}
                    <span className="font-medium">{h.toStage.name}</span>
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {formatDate(h.changedAt)}
                    {h.changedBy ? ` · ${h.changedBy.name}` : ""}
                  </span>
                </li>
              ))}
            </ol>
          </Panel>
        </aside>
      </div>
    </>
  );
}
