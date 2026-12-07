import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { aiAvailability } from "@/server/ai/provider";
import { AiInsightsPanel } from "@/components/ai/ai-insights-panel";
import { can } from "@/server/context";
import { NotFoundError } from "@/server/errors";
import { getContact } from "@/server/services/contact.service";
import { listTimeline } from "@/server/services/activity.service";
import { listAttachments } from "@/server/services/attachment.service";
import { listTasksForRecord } from "@/server/services/task.service";
import { getCustomFieldDefs } from "@/server/services/custom-field.service";
import { memberOptions } from "@/server/services/options.service";
import { listConversationsForRecord } from "@/server/services/inbox.service";
import { tenantDb } from "@/server/db";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { DetailItem, DetailList, Panel, Stat } from "@/components/crm/detail";
import { CustomFieldValue } from "@/components/crm/custom-fields";
import { LifecycleBadge, TagChips } from "@/components/crm/badges";
import { Timeline } from "@/components/crm/timeline";
import { toTimelineItems } from "@/components/crm/timeline-utils";
import { Attachments } from "@/components/crm/attachments";
import { RelatedTasks } from "@/components/crm/related-tasks";
import { RelatedConversations } from "@/components/crm/related-conversations";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatDate, formatMoney } from "@/lib/format";
import { stateName } from "@/lib/gst";
import { ContactFormDialog } from "../contact-form-dialog";
import { RecordMenu } from "@/components/crm/record-menu";
import { DealsTable, PurchaseHistory } from "@/components/crm/record-tables";

export const metadata: Metadata = { title: "Contact" };

export default async function ContactDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx, user } = await requirePageSession();
  let data;
  try {
    data = await getContact(ctx, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const { contact, financials } = data;
  const target = { contactId: id };
  const [timeline, files, tasks, users, customFields, tags, conversations, ai] = await Promise.all([
    listTimeline(ctx, target),
    listAttachments(ctx, target),
    listTasksForRecord(ctx, target),
    memberOptions(ctx),
    getCustomFieldDefs(ctx, "CONTACT"),
    tenantDb(ctx.organizationId).tag.findMany({ orderBy: { name: "asc" } }),
    listConversationsForRecord(ctx, target),
    aiAvailability(ctx.organizationId),
  ]);
  const aiOn = ai.enabled && can(ctx, "ai.use");
  const name = [contact.firstName, contact.lastName].filter(Boolean).join(" ");
  const canWrite = can(ctx, "contacts.write");
  const cf = (contact.customFields as Record<string, unknown>) ?? {};
  const path = `/contacts/${id}`;
  const openDeals = contact.deals.filter((d) => d.status === "OPEN");

  return (
    <>
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            {name}
            <LifecycleBadge stage={contact.lifecycleStage} />
          </span>
        }
        description={
          <>
            {[contact.jobTitle, null].filter(Boolean).join("")}
            {contact.company ? (
              <>
                {contact.jobTitle ? " · " : ""}
                <Link href={`/companies/${contact.company.id}`} className="underline-offset-2 hover:underline">
                  {contact.company.name}
                </Link>
              </>
            ) : contact.jobTitle ? null : (
              "Individual customer"
            )}
          </>
        }
        actions={
          <>
            {can(ctx, "quotations.manage") ? (
              <Button asChild size="sm" variant="outline">
                <Link href={`/quotations/new?contactId=${contact.id}`}>New quotation</Link>
              </Button>
            ) : null}
            {can(ctx, "invoices.manage") ? (
              <Button asChild size="sm" variant="outline">
                <Link href={`/invoices/new?contactId=${contact.id}`}>New invoice</Link>
              </Button>
            ) : null}
            {canWrite ? (
              <ContactFormDialog
                mode="edit"
                users={users}
                tags={tags.map((t) => ({ id: t.id, name: t.name, color: t.color }))}
                customFields={customFields}
                contact={{
                  id: contact.id,
                  firstName: contact.firstName,
                  lastName: contact.lastName,
                  email: contact.email,
                  phone: contact.phone,
                  jobTitle: contact.jobTitle,
                  company: contact.company ? { id: contact.company.id, label: contact.company.name } : null,
                  ownerId: contact.ownerId,
                  lifecycleStage: contact.lifecycleStage,
                  addressLine1: contact.addressLine1,
                  addressLine2: contact.addressLine2,
                  city: contact.city,
                  state: contact.state,
                  country: contact.country,
                  postalCode: contact.postalCode,
                  stateCode: contact.stateCode,
                  gstin: contact.gstin,
                  emailOptIn: contact.emailOptIn,
                  whatsappOptIn: contact.whatsappOptIn,
                  description: contact.description,
                  customFields: cf,
                  tagIds: contact.tags.map((t) => t.tagId),
                }}
              />
            ) : null}
            {can(ctx, "contacts.delete") ? <RecordMenu kind="contact" id={contact.id} name={name} archived={Boolean(contact.archivedAt)} /> : null}
          </>
        }
      />
      <div className="grid grid-cols-1 gap-6 px-4 py-4 sm:px-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="grid min-w-0 grid-cols-1 content-start gap-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Lifetime value" value={formatMoney(financials.lifetimeValue)} hint="Payments received" />
            <Stat label="Outstanding" value={formatMoney(financials.outstanding)} hint={`${financials.invoiceCount} invoice(s)`} />
            <Stat label="Open deals" value={openDeals.length} hint={formatMoney(openDeals.reduce((s, d) => s + Number(d.value), 0))} />
            <Stat label="Customer since" value={contact.customerSince ? formatDate(contact.customerSince, "MMM yyyy") : "—"} />
          </div>
          <Tabs defaultValue="activity">
            <TabsList className="flex-wrap">
              <TabsTrigger value="activity">Activity</TabsTrigger>
              <TabsTrigger value="conversations">Conversations ({conversations.length})</TabsTrigger>
              <TabsTrigger value="deals">Deals ({contact.deals.length})</TabsTrigger>
              <TabsTrigger value="purchases">Purchases ({contact.invoices.length})</TabsTrigger>
              <TabsTrigger value="tasks">Tasks ({tasks.filter((t) => t.status === "OPEN" || t.status === "IN_PROGRESS").length})</TabsTrigger>
              <TabsTrigger value="files">Files ({files.length})</TabsTrigger>
            </TabsList>
            <TabsContent value="activity" className="pt-3">
              <Timeline items={toTimelineItems(timeline)} target={target} path={path} currentUserId={user.id} canWrite={canWrite} />
            </TabsContent>
            <TabsContent value="conversations" className="pt-3">
              <RelatedConversations conversations={conversations} />
            </TabsContent>
            <TabsContent value="deals" className="pt-3">
              <DealsTable deals={contact.deals} />
            </TabsContent>
            <TabsContent value="purchases" className="pt-3">
              <PurchaseHistory invoices={contact.invoices} quotations={contact.quotations} />
            </TabsContent>
            <TabsContent value="tasks" className="pt-3">
              <RelatedTasks target={target} tasks={tasks} users={users} canWrite={can(ctx, "tasks.write")} />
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
          {aiOn ? <AiInsightsPanel type="contact" id={contact.id} /> : null}
          <Panel title="Contact details">
            <DetailList>
              <DetailItem label="Email">{contact.email ? <a className="hover:underline" href={`mailto:${contact.email}`}>{contact.email}</a> : null}</DetailItem>
              <DetailItem label="Phone">{contact.phone ? <a className="hover:underline" href={`tel:${contact.phone}`}>{contact.phone}</a> : null}</DetailItem>
              <DetailItem label="Company">{contact.company ? <Link className="hover:underline" href={`/companies/${contact.company.id}`}>{contact.company.name}</Link> : null}</DetailItem>
              <DetailItem label="Manager">{contact.owner?.name}</DetailItem>
              <DetailItem label="Address">
                {[contact.addressLine1, contact.addressLine2, contact.city, contact.state, contact.postalCode, contact.country].filter(Boolean).join(", ")}
              </DetailItem>
              <DetailItem label="GSTIN">{contact.gstin ? <span className="font-mono text-xs">{contact.gstin}</span> : null}</DetailItem>
              <DetailItem label="GST state">{contact.stateCode ? `${contact.stateCode} · ${stateName(contact.stateCode) ?? ""}` : null}</DetailItem>
              <DetailItem label="Source">{contact.source?.name}</DetailItem>
              <DetailItem label="Created">{formatDate(contact.createdAt)}</DetailItem>
              {contact.convertedFromLead ? (
                <DetailItem label="Origin">
                  <Link className="hover:underline" href={`/leads/${contact.convertedFromLead.id}`}>
                    Converted lead
                  </Link>
                </DetailItem>
              ) : null}
            </DetailList>
          </Panel>
          <Panel title="Consent">
            <DetailList>
              <DetailItem label="Marketing email">{contact.emailOptIn ? `Opted in ${contact.emailOptInAt ? formatDate(contact.emailOptInAt) : ""}` : "Not opted in"}</DetailItem>
              <DetailItem label="WhatsApp">{contact.whatsappOptIn ? `Opted in ${contact.whatsappOptInAt ? formatDate(contact.whatsappOptInAt) : ""}` : "Not opted in"}</DetailItem>
            </DetailList>
          </Panel>
          {contact.tags.length ? (
            <Panel title="Tags">
              <TagChips tags={contact.tags.map((t) => t.tag)} max={20} />
            </Panel>
          ) : null}
          {customFields.length ? (
            <Panel title="Custom fields">
              <DetailList>
                {customFields.map((d) => (
                  <DetailItem key={d.id} label={d.label}>
                    <CustomFieldValue def={d} value={cf[d.key]} />
                  </DetailItem>
                ))}
              </DetailList>
            </Panel>
          ) : null}
          {contact.description ? (
            <Panel title="Notes">
              <p className="text-sm whitespace-pre-wrap">{contact.description}</p>
            </Panel>
          ) : null}
        </aside>
      </div>
    </>
  );
}
