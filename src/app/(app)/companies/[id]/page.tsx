import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { NotFoundError } from "@/server/errors";
import { getCompany } from "@/server/services/contact.service";
import { listTimeline } from "@/server/services/activity.service";
import { listAttachments } from "@/server/services/attachment.service";
import { listTasksForRecord } from "@/server/services/task.service";
import { getCustomFieldDefs } from "@/server/services/custom-field.service";
import { memberOptions } from "@/server/services/options.service";
import { tenantDb } from "@/server/db";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { DetailItem, DetailList, Panel, Stat } from "@/components/crm/detail";
import { CustomFieldValue } from "@/components/crm/custom-fields";
import { LifecycleBadge } from "@/components/crm/badges";
import { Timeline } from "@/components/crm/timeline";
import { toTimelineItems } from "@/components/crm/timeline-utils";
import { Attachments } from "@/components/crm/attachments";
import { RelatedTasks } from "@/components/crm/related-tasks";
import { DealsTable, PurchaseHistory } from "@/components/crm/record-tables";
import { RecordMenu } from "@/components/crm/record-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatDate, formatMoney } from "@/lib/format";
import { stateName } from "@/lib/gst";
import { CompanyFormDialog } from "../company-form-dialog";
import { ContactFormDialog } from "../../contacts/contact-form-dialog";

export const metadata: Metadata = { title: "Company" };

export default async function CompanyDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx, user } = await requirePageSession();
  let data;
  try {
    data = await getCompany(ctx, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const { company, financials } = data;
  const target = { companyId: id };
  const [timeline, files, tasks, users, customFields, contactFields, tags] = await Promise.all([
    listTimeline(ctx, target),
    listAttachments(ctx, target),
    listTasksForRecord(ctx, target),
    memberOptions(ctx),
    getCustomFieldDefs(ctx, "COMPANY"),
    getCustomFieldDefs(ctx, "CONTACT"),
    tenantDb(ctx.organizationId).tag.findMany({ orderBy: { name: "asc" } }),
  ]);
  const canWrite = can(ctx, "contacts.write");
  const cf = (company.customFields as Record<string, unknown>) ?? {};
  const path = `/companies/${id}`;
  const openDeals = company.deals.filter((d) => d.status === "OPEN");
  const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

  return (
    <>
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            {company.name}
            <LifecycleBadge stage={company.lifecycleStage} />
          </span>
        }
        description={[company.industry, [company.city, company.state].filter(Boolean).join(", ")].filter(Boolean).join(" · ") || undefined}
        actions={
          <>
            {can(ctx, "quotations.manage") ? (
              <Button asChild size="sm" variant="outline">
                <Link href={`/quotations/new?companyId=${company.id}`}>New quotation</Link>
              </Button>
            ) : null}
            {can(ctx, "invoices.manage") ? (
              <Button asChild size="sm" variant="outline">
                <Link href={`/invoices/new?companyId=${company.id}`}>New invoice</Link>
              </Button>
            ) : null}
            {canWrite ? (
              <CompanyFormDialog
                mode="edit"
                users={users}
                customFields={customFields}
                custom={cf}
                company={{
                  id: company.id,
                  name: company.name,
                  domain: company.domain,
                  website: company.website,
                  email: company.email,
                  phone: company.phone,
                  industry: company.industry,
                  size: company.size,
                  annualRevenue: str(company.annualRevenue),
                  addressLine1: company.addressLine1,
                  addressLine2: company.addressLine2,
                  city: company.city,
                  state: company.state,
                  country: company.country,
                  postalCode: company.postalCode,
                  gstin: company.gstin,
                  stateCode: company.stateCode,
                  ownerId: company.ownerId,
                  lifecycleStage: company.lifecycleStage,
                  description: company.description,
                }}
              />
            ) : null}
            {can(ctx, "contacts.delete") ? <RecordMenu kind="company" id={company.id} name={company.name} archived={Boolean(company.archivedAt)} /> : null}
          </>
        }
      />
      <div className="grid grid-cols-1 gap-6 px-4 py-4 sm:px-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="grid min-w-0 grid-cols-1 content-start gap-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Lifetime value" value={formatMoney(financials.lifetimeValue)} hint="Payments received" />
            <Stat label="Outstanding" value={formatMoney(financials.outstanding)} hint={`${financials.invoiceCount} invoice(s)`} />
            <Stat label="Open pipeline" value={formatMoney(openDeals.reduce((s, d) => s + Number(d.value), 0))} hint={`${openDeals.length} open deal(s)`} />
            <Stat label="Contacts" value={company.contacts.length} />
          </div>
          <Tabs defaultValue="contacts">
            <TabsList className="flex-wrap">
              <TabsTrigger value="contacts">Contacts ({company.contacts.length})</TabsTrigger>
              <TabsTrigger value="activity">Activity</TabsTrigger>
              <TabsTrigger value="deals">Deals ({company.deals.length})</TabsTrigger>
              <TabsTrigger value="purchases">Purchases ({company.invoices.length})</TabsTrigger>
              <TabsTrigger value="tasks">Tasks</TabsTrigger>
              <TabsTrigger value="files">Files ({files.length})</TabsTrigger>
            </TabsList>
            <TabsContent value="contacts" className="grid grid-cols-1 gap-3 pt-3">
              {canWrite ? (
                <div>
                  <ContactFormDialog
                    mode="create"
                    users={users}
                    tags={tags.map((t) => ({ id: t.id, name: t.name, color: t.color }))}
                    customFields={contactFields}
                    defaultCompany={{ id: company.id, label: company.name }}
                  />
                </div>
              ) : null}
              {company.contacts.length ? (
                <ul className="divide-y rounded-lg border">
                  {company.contacts.map((c) => (
                    <li key={c.id} className="flex items-center gap-3 px-3 py-2.5">
                      <div className="min-w-0 flex-1">
                        <Link href={`/contacts/${c.id}`} className="text-sm font-medium hover:underline">
                          {[c.firstName, c.lastName].filter(Boolean).join(" ")}
                        </Link>
                        <p className="truncate text-xs text-muted-foreground">{[c.jobTitle, c.email, c.phone].filter(Boolean).join(" · ")}</p>
                      </div>
                      <LifecycleBadge stage={c.lifecycleStage} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="py-6 text-center text-sm text-muted-foreground">No contacts linked yet.</p>
              )}
            </TabsContent>
            <TabsContent value="activity" className="pt-3">
              <Timeline items={toTimelineItems(timeline)} target={target} path={path} currentUserId={user.id} canWrite={canWrite} />
            </TabsContent>
            <TabsContent value="deals" className="pt-3">
              <DealsTable deals={company.deals} />
            </TabsContent>
            <TabsContent value="purchases" className="pt-3">
              <PurchaseHistory invoices={company.invoices} quotations={company.quotations} />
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
          <Panel title="Company details">
            <DetailList>
              <DetailItem label="Website">{company.website ? <a className="hover:underline" href={company.website} target="_blank" rel="noopener noreferrer">{company.website}</a> : null}</DetailItem>
              <DetailItem label="Email">{company.email}</DetailItem>
              <DetailItem label="Phone">{company.phone}</DetailItem>
              <DetailItem label="Size">{company.size}</DetailItem>
              <DetailItem label="Revenue">{company.annualRevenue ? formatMoney(company.annualRevenue.toString()) : null}</DetailItem>
              <DetailItem label="Manager">{company.owner?.name}</DetailItem>
              <DetailItem label="Address">{[company.addressLine1, company.addressLine2, company.city, company.state, company.postalCode, company.country].filter(Boolean).join(", ")}</DetailItem>
              <DetailItem label="GSTIN">{company.gstin ? <span className="font-mono text-xs">{company.gstin}</span> : null}</DetailItem>
              <DetailItem label="GST state">{company.stateCode ? `${company.stateCode} · ${stateName(company.stateCode) ?? ""}` : null}</DetailItem>
              <DetailItem label="Customer since">{company.customerSince ? formatDate(company.customerSince) : null}</DetailItem>
            </DetailList>
          </Panel>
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
          {company.description ? (
            <Panel title="About">
              <p className="text-sm whitespace-pre-wrap">{company.description}</p>
            </Panel>
          ) : null}
        </aside>
      </div>
    </>
  );
}
