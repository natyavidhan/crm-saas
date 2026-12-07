import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { aiAvailability } from "@/server/ai/provider";
import { AiInsightsPanel } from "@/components/ai/ai-insights-panel";
import { can } from "@/server/context";
import { NotFoundError } from "@/server/errors";
import { getLead, getLeadFormOptions } from "@/server/services/lead.service";
import { listTimeline } from "@/server/services/activity.service";
import { listAttachments } from "@/server/services/attachment.service";
import { memberOptions } from "@/server/services/options.service";
import { listPipelines } from "@/server/services/deal.service";
import { PageHeader } from "@/components/shared/page-header";
import { DetailItem, DetailList, Panel } from "@/components/crm/detail";
import { CustomFieldValue } from "@/components/crm/custom-fields";
import { LeadStatusBadge } from "@/components/crm/badges";
import { Timeline } from "@/components/crm/timeline";
import { toTimelineItems } from "@/components/crm/timeline-utils";
import { Attachments } from "@/components/crm/attachments";
import { FormMessage } from "@/components/shared/form-message";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatDate, formatDateTime, formatMoney } from "@/lib/format";
import { LeadFormDialog } from "../lead-form-dialog";
import { LeadActions, LeadPipelinePanel, LeadTagsPanel, DuplicateBanner } from "./lead-detail-client";
import { RelatedTasks } from "@/components/crm/related-tasks";
import { listTasksForRecord } from "@/server/services/task.service";

export const metadata: Metadata = { title: "Lead" };

export default async function LeadDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx, user } = await requirePageSession();
  let data;
  try {
    data = await getLead(ctx, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const { lead, duplicates, scoring } = data;
  const target = { leadId: id };
  const [timeline, files, options, users, pipelines, tasks, ai] = await Promise.all([
    listTimeline(ctx, target),
    listAttachments(ctx, target),
    getLeadFormOptions(ctx),
    memberOptions(ctx),
    listPipelines(ctx),
    listTasksForRecord(ctx, target),
    aiAvailability(ctx.organizationId),
  ]);
  const aiOn = ai.enabled && can(ctx, "ai.use");
  const name = [lead.firstName, lead.lastName].filter(Boolean).join(" ");
  const canWrite = can(ctx, "leads.update");
  const cf = (lead.customFields as Record<string, unknown>) ?? {};
  const path = `/leads/${id}`;

  return (
    <>
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            {name}
            <LeadStatusBadge status={lead.status} />
          </span>
        }
        description={[lead.jobTitle, lead.companyName].filter(Boolean).join(" · ") || lead.email || undefined}
        actions={
          <>
            {canWrite ? (
              <LeadFormDialog
                mode="edit"
                canAssign={can(ctx, "leads.assign")}
                options={{
                  stages: options.stages.map((s) => ({ id: s.id, name: s.name })),
                  sources: options.sources.map((s) => ({ id: s.id, name: s.name })),
                  tags: options.tags.map((t) => ({ id: t.id, name: t.name, color: t.color })),
                  customFields: options.customFields,
                  users,
                }}
                lead={{
                  id: lead.id,
                  firstName: lead.firstName,
                  lastName: lead.lastName,
                  email: lead.email,
                  phone: lead.phone,
                  companyName: lead.companyName,
                  jobTitle: lead.jobTitle,
                  website: lead.website,
                  city: lead.city,
                  state: lead.state,
                  country: lead.country,
                  postalCode: lead.postalCode,
                  stageId: lead.stageId,
                  sourceId: lead.sourceId,
                  ownerId: lead.ownerId,
                  estimatedValue: lead.estimatedValue?.toString() ?? null,
                  description: lead.description,
                  emailOptIn: lead.emailOptIn,
                  whatsappOptIn: lead.whatsappOptIn,
                  customFields: cf,
                  tagIds: lead.tags.map((t) => t.tagId),
                }}
              />
            ) : null}
            <LeadActions
              lead={{ id: lead.id, name, status: lead.status, companyName: lead.companyName, estimatedValue: lead.estimatedValue?.toString() ?? null }}
              pipelines={pipelines.map((p) => ({ id: p.id, name: p.name, isDefault: p.isDefault }))}
              permissions={{ update: canWrite, remove: can(ctx, "leads.delete"), convert: canWrite && can(ctx, "contacts.write"), deals: can(ctx, "deals.write") }}
            />
          </>
        }
      />
      <div className="grid grid-cols-1 gap-6 px-4 py-4 sm:px-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="grid min-w-0 grid-cols-1 content-start gap-4">
          {lead.status === "CONVERTED" ? (
            <FormMessage type="success">
              Converted {formatDate(lead.convertedAt)}.{" "}
              {lead.convertedContact ? (
                <Link className="font-medium underline" href={`/contacts/${lead.convertedContact.id}`}>
                  View contact
                </Link>
              ) : null}
              {lead.convertedDeal ? (
                <>
                  {" · "}
                  <Link className="font-medium underline" href={`/deals/${lead.convertedDeal.id}`}>
                    View deal “{lead.convertedDeal.title}”
                  </Link>
                </>
              ) : null}
            </FormMessage>
          ) : null}
          {duplicates.leads.length || duplicates.contacts.length ? (
            <DuplicateBanner
              leadId={lead.id}
              flagged={Boolean(lead.duplicateOfId)}
              canMerge={canWrite && can(ctx, "leads.delete")}
              leads={duplicates.leads.map((d) => ({ id: d.id, name: [d.firstName, d.lastName].filter(Boolean).join(" "), email: d.email, phone: d.phone }))}
              contacts={duplicates.contacts.map((d) => ({ id: d.id, name: [d.firstName, d.lastName].filter(Boolean).join(" "), email: d.email, phone: d.phone }))}
            />
          ) : null}
          <Tabs defaultValue="activity">
            <TabsList>
              <TabsTrigger value="activity">Activity</TabsTrigger>
              <TabsTrigger value="tasks">Tasks ({tasks.filter((t) => t.status !== "COMPLETED" && t.status !== "CANCELLED").length})</TabsTrigger>
              <TabsTrigger value="files">Files ({files.length})</TabsTrigger>
            </TabsList>
            <TabsContent value="activity" className="pt-3">
              <Timeline items={toTimelineItems(timeline)} target={target} path={path} currentUserId={user.id} canWrite={canWrite} />
            </TabsContent>
            <TabsContent value="tasks" className="pt-3">
              <RelatedTasks target={target} tasks={tasks} users={users} canWrite={can(ctx, "tasks.write")} />
            </TabsContent>
            <TabsContent value="files" className="pt-3">
              <Attachments
                target={target}
                path={path}
                canWrite={canWrite}
                items={files.map((f) => ({
                  id: f.id,
                  fileName: f.fileName,
                  sizeBytes: f.sizeBytes,
                  mimeType: f.mimeType,
                  createdAt: f.createdAt.toISOString(),
                  uploadedBy: f.uploadedBy?.name ?? null,
                }))}
              />
            </TabsContent>
          </Tabs>
        </div>
        <aside className="grid content-start gap-4">
          {aiOn ? <AiInsightsPanel type="lead" id={lead.id} /> : null}
          <LeadPipelinePanel
            lead={{ id: lead.id, stageId: lead.stageId, ownerId: lead.ownerId, score: lead.score }}
            stages={options.stages.map((s) => ({ id: s.id, name: s.name, color: s.color }))}
            users={users}
            factors={scoring.factors}
            canUpdate={canWrite}
            canAssign={can(ctx, "leads.assign")}
          />
          <Panel title="Details">
            <DetailList>
              <DetailItem label="Email">{lead.email ? <a className="underline-offset-2 hover:underline" href={`mailto:${lead.email}`}>{lead.email}</a> : null}</DetailItem>
              <DetailItem label="Phone">{lead.phone ? <a className="underline-offset-2 hover:underline" href={`tel:${lead.phone}`}>{lead.phone}</a> : null}</DetailItem>
              <DetailItem label="Company">{lead.companyName}</DetailItem>
              <DetailItem label="Job title">{lead.jobTitle}</DetailItem>
              <DetailItem label="Website">{lead.website}</DetailItem>
              <DetailItem label="Location">{[lead.city, lead.state, lead.country].filter(Boolean).join(", ")}</DetailItem>
              <DetailItem label="Source">{lead.source?.name}</DetailItem>
              <DetailItem label="Est. value">{lead.estimatedValue ? formatMoney(lead.estimatedValue.toString()) : null}</DetailItem>
              <DetailItem label="Consent">
                {[lead.emailOptIn ? "Email" : null, lead.whatsappOptIn ? "WhatsApp" : null].filter(Boolean).join(", ") || "None recorded"}
              </DetailItem>
              <DetailItem label="Created">{`${formatDateTime(lead.createdAt)}${lead.createdBy ? ` by ${lead.createdBy.name}` : ""}`}</DetailItem>
              {lead.description ? <DetailItem label="Description"><span className="whitespace-pre-wrap">{lead.description}</span></DetailItem> : null}
            </DetailList>
          </Panel>
          {lead.utmSource || lead.utmCampaign || lead.referrer || lead.landingPage ? (
            <Panel title="Attribution">
              <DetailList>
                <DetailItem label="UTM source">{lead.utmSource}</DetailItem>
                <DetailItem label="UTM medium">{lead.utmMedium}</DetailItem>
                <DetailItem label="UTM campaign">{lead.utmCampaign}</DetailItem>
                <DetailItem label="UTM term">{lead.utmTerm}</DetailItem>
                <DetailItem label="UTM content">{lead.utmContent}</DetailItem>
                <DetailItem label="Referrer">{lead.referrer}</DetailItem>
                <DetailItem label="Landing page">{lead.landingPage}</DetailItem>
              </DetailList>
            </Panel>
          ) : null}
          <LeadTagsPanel leadId={lead.id} tags={options.tags.map((t) => ({ id: t.id, name: t.name, color: t.color }))} value={lead.tags.map((t) => t.tagId)} canWrite={canWrite} />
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
          {lead.stageHistory.length ? (
            <Panel title="Stage history">
              <ol className="grid gap-2 text-sm">
                {lead.stageHistory.map((h) => (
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
          ) : null}
        </aside>
      </div>
    </>
  );
}
