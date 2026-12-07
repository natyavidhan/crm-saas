import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeftIcon } from "lucide-react";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { NotFoundError } from "@/server/errors";
import { campaignEditorOptions, getCampaign, getCampaignReport, listCampaignRecipients } from "@/server/services/campaign.service";
import { PageHeader } from "@/components/shared/page-header";
import { SectionCard } from "@/components/shared/section-card";
import { FormMessage } from "@/components/shared/form-message";
import { DetailItem, DetailList } from "@/components/crm/detail";
import { Button } from "@/components/ui/button";
import { CampaignEditor } from "@/components/campaigns/campaign-editor";
import { CampaignActions } from "@/components/campaigns/campaign-actions";
import { CampaignReport, type ReportData } from "@/components/campaigns/campaign-report";
import { RecipientsTable } from "@/components/campaigns/recipients-table";
import { AudiencePreview } from "@/components/campaigns/audience-preview";
import { CampaignStatusBadge, ChannelIcon, ChannelModeBanner } from "@/components/campaigns/campaign-ui";
import { CHANNEL_LABEL, formatOffset, stepOffsets, TYPE_LABEL } from "@/components/campaigns/campaign-logic";
import { formatDateTime } from "@/lib/format";
import { fullName } from "@/lib/utils-shared";

export const metadata: Metadata = { title: "Campaign" };

type SP = Record<string, string | undefined>;

export default async function CampaignPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const { ctx, user, organization } = await requirePageSession();
  if (!can(ctx, "campaigns.read")) notFound();
  const { id } = await params;
  const sp = await searchParams;
  let loaded;
  try {
    loaded = await getCampaign(ctx, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const { campaign } = loaded;
  const canManage = can(ctx, "campaigns.manage");
  const back = (
    <Button asChild variant="ghost" size="icon-sm" className="-ml-1.5">
      <Link href="/campaigns" aria-label="Back to campaigns">
        <ArrowLeftIcon />
      </Link>
    </Button>
  );
  const offsets = stepOffsets(campaign.steps);
  const stepContent = (s: (typeof campaign.steps)[number]) =>
    s.template ? `Template “${s.template.name}”${s.subject ? ` · subject “${s.subject}”` : ""}` : s.subject || (campaign.channel === "WHATSAPP" ? "No template chosen" : "(no subject)");

  if (campaign.status === "DRAFT" && canManage) {
    const options = await campaignEditorOptions(ctx);
    return (
      <>
        <PageHeader
          title={
            <span className="flex items-center gap-2">
              {back}
              <span className="truncate">{campaign.name}</span>
              <CampaignStatusBadge status="DRAFT" />
            </span>
          }
          description="Drafts can be edited freely. Launching checks consent, the suppression list and channel rules for every recipient."
        />
        <CampaignEditor
          initial={{
            id: campaign.id,
            name: campaign.name,
            description: campaign.description ?? "",
            goal: campaign.goal ?? "",
            channel: campaign.channel,
            type: campaign.type,
            segmentId: campaign.segmentId ?? "",
            trackClicks: campaign.trackClicks,
            trackOpens: campaign.trackOpens,
            conversionWindowDays: campaign.conversionWindowDays,
            steps: campaign.steps.map((s) => ({ delayMinutes: s.delayMinutes, subject: s.subject, body: s.body, bodyHtml: s.bodyHtml, templateId: s.templateId })),
          }}
          segments={options.segments}
          templates={options.templates}
          providers={options.providers}
          canManageTemplates={can(ctx, "templates.manage")}
          orgName={organization.name}
          userName={user.name}
        />
      </>
    );
  }

  const started = Boolean(campaign.startedAt);
  const [report, recipients] = started ? await Promise.all([getCampaignReport(ctx, id), listCampaignRecipients(ctx, id, sp)]) : [null, null];
  const mode = report?.mode.mode ?? null;
  const header = (
    <PageHeader
      title={
        <span className="flex min-w-0 items-center gap-2">
          {back}
          <span className="truncate">{campaign.name}</span>
          <CampaignStatusBadge status={campaign.status} label={campaign.status === "SCHEDULED" && campaign.scheduledAt && campaign.scheduledAt <= new Date() ? "Starting" : undefined} />
        </span>
      }
      description={
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <ChannelIcon channel={campaign.channel} className="size-3.5" />
          {CHANNEL_LABEL[campaign.channel]} · {TYPE_LABEL[campaign.type]} · {campaign.segment ? `Segment “${campaign.segment.name}”` : "No segment"}
        </span>
      }
      actions={<CampaignActions id={campaign.id} status={campaign.status} type={campaign.type} started={started} canManage={canManage} />}
    />
  );

  const details = (
    <SectionCard title="Overview">
      <DetailList className="sm:grid-cols-2">
        <DetailItem label="Audience">{campaign.segment ? `${campaign.segment.name} (${campaign.segment.entity === "CONTACT" ? "contacts" : "leads"})` : null}</DetailItem>
        <DetailItem label="Goal">{campaign.goal}</DetailItem>
        <DetailItem label={campaign.status === "SCHEDULED" ? "Scheduled for" : "Scheduled"}>{campaign.scheduledAt ? formatDateTime(campaign.scheduledAt) : null}</DetailItem>
        <DetailItem label="Started">{campaign.startedAt ? formatDateTime(campaign.startedAt) : null}</DetailItem>
        <DetailItem label="Completed">{campaign.completedAt ? formatDateTime(campaign.completedAt) : campaign.status === "CANCELLED" ? `Cancelled ${formatDateTime(campaign.updatedAt)}` : null}</DetailItem>
        <DetailItem label="Messages">{`${campaign.steps.length} · ${campaign.steps.map((_, i) => formatOffset(offsets[i] ?? 0, campaign.type)).join(", ")}`}</DetailItem>
        <DetailItem label="Tracking">{campaign.channel === "EMAIL" ? [campaign.trackClicks ? "clicks" : null, campaign.trackOpens ? "opens" : null].filter(Boolean).join(" and ") || "Off" : "Delivery and read receipts"}</DetailItem>
        <DetailItem label="Conversions">{`Within ${campaign.conversionWindowDays} days of the last sent message`}</DetailItem>
        <DetailItem label="Created by">{campaign.createdBy?.name}</DetailItem>
      </DetailList>
      {campaign.description ? <p className="mt-3 text-sm whitespace-pre-wrap text-muted-foreground">{campaign.description}</p> : null}
    </SectionCard>
  );

  if (!report || !recipients) {
    return (
      <>
        {header}
        <div className="grid grid-cols-1 gap-4 px-4 py-4 sm:px-6">
          {campaign.status === "DRAFT" ? (
            <FormMessage type="info">This campaign is a draft. People who can manage campaigns can edit and launch it.</FormMessage>
          ) : campaign.status === "SCHEDULED" ? (
            <FormMessage type="info">
              {campaign.scheduledAt && campaign.scheduledAt > new Date()
                ? `Scheduled for ${formatDateTime(campaign.scheduledAt)}. The background worker starts it on time – nobody needs to be signed in. Nothing has been sent yet.`
                : "Starting: the background worker is evaluating the segment. This page refreshes automatically."}
            </FormMessage>
          ) : (
            <FormMessage type="info">This campaign was {campaign.status === "CANCELLED" ? "cancelled" : "stopped"} before it started. Nothing was sent.</FormMessage>
          )}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {details}
            <SectionCard title="Current audience" description="The segment is evaluated again when the campaign starts.">
              <AudiencePreview request={campaign.segmentId ? { segmentId: campaign.segmentId } : null} channel={campaign.channel} />
            </SectionCard>
          </div>
          <SectionCard title={campaign.type === "DRIP" ? "Messages in the sequence" : "Message"}>
            <ol className="grid gap-2">
              {campaign.steps.map((s, i) => (
                <li key={s.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 rounded-md border px-3 py-2 text-sm">
                  <span className="font-medium">Message {i + 1}</span>
                  <span className="text-xs text-muted-foreground">{formatOffset(offsets[i] ?? 0, campaign.type)}</span>
                  <span className="min-w-0 truncate">{stepContent(s)}</span>
                </li>
              ))}
            </ol>
          </SectionCard>
        </div>
      </>
    );
  }

  const data: ReportData = {
    mode: report.mode.mode,
    channel: campaign.channel,
    type: campaign.type,
    trackOpens: campaign.trackOpens,
    trackClicks: campaign.trackClicks,
    conversionWindowDays: campaign.conversionWindowDays,
    recipientsByStatus: report.recipientsByStatus,
    messages: report.messages,
    recipients: report.recipients,
    daily: report.daily,
    steps: campaign.steps.map((s, i) => {
      const st = report.steps.find((x) => x.step === i);
      return {
        index: i,
        when: formatOffset(offsets[i] ?? 0, campaign.type),
        content: stepContent(s),
        total: st?.total ?? 0,
        sent: st?.sent ?? 0,
        delivered: st?.delivered ?? 0,
        opened: st?.opened ?? 0,
        clicked: st?.clicked ?? 0,
        sandbox: st?.sandbox ?? 0,
        blocked: st?.blocked ?? 0,
        failed: st?.failed ?? 0,
        queued: st?.queued ?? 0,
        waiting: report.waitingByStep[i] ?? 0,
      };
    }),
  };

  return (
    <>
      {header}
      <div className="grid grid-cols-1 gap-4 px-4 py-4 sm:px-6">
        {mode === "sandbox" ? <ChannelModeBanner channels={[campaign.channel]} canConnect={can(ctx, "integrations.manage")} /> : null}
        {campaign.status === "PAUSED" ? (
          <FormMessage type="info">Paused: no new messages start{report.messages.held ? ` and ${report.messages.held} queued message${report.messages.held === 1 ? " is" : "s are"} held` : ""} until you resume.</FormMessage>
        ) : null}
        {campaign.status === "RUNNING" && campaign.type === "ONE_TIME" ? (
          <FormMessage type="info">Sending: the campaign completes when every message has left the delivery queue. Outbound messages are rate-limited per organisation.</FormMessage>
        ) : null}
        <CampaignReport data={data} />
        {details}
        <SectionCard title="Recipients" description="Everyone the campaign selected, including people skipped for missing consent or suppression.">
          <RecipientsTable
            channel={campaign.channel}
            steps={campaign.steps.length}
            total={recipients.total}
            page={recipients.page}
            pageSize={recipients.pageSize}
            filtered={Boolean(sp.q || sp.status || sp.engagement)}
            rows={recipients.rows.map((r) => {
              const person = r.contact ?? r.lead;
              const last = r.messages[0];
              return {
                id: r.id,
                name: (person ? fullName(person.firstName, person.lastName) : "") || r.address,
                href: r.contact ? `/contacts/${r.contact.id}` : r.lead ? `/leads/${r.lead.id}` : null,
                address: r.address,
                status: r.status,
                error: r.error,
                currentStep: r.currentStep,
                messages: r._count.messages,
                reached: r._count.messages > 0,
                last: last ? { status: last.status, error: last.error, at: (last.sentAt ?? last.createdAt).toISOString() } : null,
                openedAt: r.openedAt?.toISOString() ?? null,
                clickedAt: r.clickedAt?.toISOString() ?? null,
                repliedAt: r.repliedAt?.toISOString() ?? null,
                convertedAt: r.convertedAt?.toISOString() ?? null,
                createdAt: r.createdAt.toISOString(),
              };
            })}
          />
        </SectionCard>
      </div>
    </>
  );
}
