import Link from "next/link";
import { AlertTriangleIcon, BanIcon, CheckCheckIcon, CheckIcon, ClockIcon, LoaderIcon, MailIcon, MessageCircleIcon, XCircleIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  CAMPAIGN_STATUS_LABEL,
  CHANNEL_LABEL,
  MESSAGE_STATUS_LABEL,
  RECIPIENT_STATUS_LABEL,
  SUPPRESSION_REASON_LABEL,
  type CampaignChannel,
  type CampaignStatusKey,
  type RecipientStatusKey,
} from "@/components/campaigns/campaign-logic";

/** Server-renderable building blocks shared by the campaign pages. */

const TABS = [
  { key: "campaigns", href: "/campaigns", label: "Campaigns" },
  { key: "segments", href: "/campaigns/segments", label: "Segments" },
  { key: "suppression", href: "/campaigns/suppression", label: "Suppression list" },
] as const;

export function CampaignsNav({ active }: { active: (typeof TABS)[number]["key"] }) {
  return (
    <nav aria-label="Campaign sections" className="-mb-px flex gap-1 overflow-x-auto">
      {TABS.map((t) => (
        <Link
          key={t.key}
          href={t.href}
          aria-current={active === t.key ? "page" : undefined}
          className={cn("border-b-2 border-transparent px-3 py-2 text-sm whitespace-nowrap text-muted-foreground hover:text-foreground", active === t.key && "border-foreground font-medium text-foreground")}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

const CAMPAIGN_TONE: Record<CampaignStatusKey, { pill: string; dot: string }> = {
  DRAFT: { pill: "bg-muted text-muted-foreground", dot: "bg-muted-foreground/60" },
  SCHEDULED: { pill: "bg-info/12 text-foreground", dot: "bg-info" },
  RUNNING: { pill: "bg-success/15 text-foreground", dot: "bg-success" },
  PAUSED: { pill: "bg-warning/15 text-foreground", dot: "bg-warning" },
  COMPLETED: { pill: "bg-muted text-foreground", dot: "bg-foreground/70" },
  CANCELLED: { pill: "bg-destructive/10 text-destructive", dot: "bg-destructive" },
};

export function CampaignStatusBadge({ status, label, className }: { status: CampaignStatusKey; label?: string; className?: string }) {
  const tone = CAMPAIGN_TONE[status];
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs font-medium whitespace-nowrap", tone.pill, className)}>
      <span className={cn("size-1.5 shrink-0 rounded-full", tone.dot)} aria-hidden />
      {label ?? CAMPAIGN_STATUS_LABEL[status]}
    </span>
  );
}

const RECIPIENT_TONE: Record<RecipientStatusKey, string> = {
  PENDING: "bg-info/12 text-foreground",
  ACTIVE: "bg-info/12 text-foreground",
  COMPLETED: "bg-success/15 text-foreground",
  SKIPPED: "bg-muted text-muted-foreground",
  FAILED: "bg-destructive/10 text-destructive",
  UNSUBSCRIBED: "bg-destructive/10 text-destructive",
  EXITED: "bg-muted text-muted-foreground",
};

export function RecipientStatusBadge({ status }: { status: RecipientStatusKey }) {
  return <span className={cn("inline-flex rounded-md px-1.5 py-0.5 text-xs font-medium whitespace-nowrap", RECIPIENT_TONE[status])}>{RECIPIENT_STATUS_LABEL[status]}</span>;
}

const MESSAGE_ICON: Record<string, { icon: typeof CheckIcon; className: string }> = {
  SANDBOX: { icon: AlertTriangleIcon, className: "text-warning" },
  QUEUED: { icon: LoaderIcon, className: "text-muted-foreground" },
  SENDING: { icon: LoaderIcon, className: "text-muted-foreground" },
  SCHEDULED: { icon: ClockIcon, className: "text-info" },
  SENT: { icon: CheckIcon, className: "text-muted-foreground" },
  DELIVERED: { icon: CheckCheckIcon, className: "text-success" },
  READ: { icon: CheckCheckIcon, className: "text-info" },
  FAILED: { icon: XCircleIcon, className: "text-destructive" },
  BLOCKED: { icon: BanIcon, className: "text-destructive" },
  CANCELLED: { icon: BanIcon, className: "text-muted-foreground" },
};

/** Message delivery status with icon + label (sandbox is always spelled out as not delivered). */
export function MessageStatusLabel({ status, title }: { status: string; title?: string | null }) {
  const s = MESSAGE_ICON[status] ?? { icon: CheckIcon, className: "text-muted-foreground" };
  const Icon = s.icon;
  return (
    <span className="inline-flex items-center gap-1 text-xs whitespace-nowrap" title={title ?? (status === "SANDBOX" ? "No provider is connected for this channel, so the message was recorded but not sent." : undefined)}>
      <Icon className={cn("size-3.5 shrink-0", s.className)} aria-hidden />
      {MESSAGE_STATUS_LABEL[status] ?? status.toLowerCase()}
    </span>
  );
}

export function ChannelIcon({ channel, className }: { channel: CampaignChannel; className?: string }) {
  const Icon = channel === "WHATSAPP" ? MessageCircleIcon : MailIcon;
  return <Icon className={cn("size-4 shrink-0 text-muted-foreground", className)} aria-label={CHANNEL_LABEL[channel]} />;
}

export function SuppressionReasonBadge({ reason }: { reason: string }) {
  const optOut = reason === "UNSUBSCRIBED" || reason === "COMPLAINED";
  return (
    <span className={cn("inline-flex rounded-md px-1.5 py-0.5 text-xs font-medium whitespace-nowrap", optOut ? "bg-destructive/10 text-destructive" : reason === "BOUNCED" || reason === "INVALID" ? "bg-warning/15 text-foreground" : "bg-muted text-muted-foreground")}>
      {SUPPRESSION_REASON_LABEL[reason] ?? reason}
    </span>
  );
}

/**
 * Same wording as the Integrations page: when a channel has no live provider nothing reaches
 * customers and every message is recorded as “Sandbox – not delivered”.
 */
export function ChannelModeBanner({ channels, canConnect, className }: { channels: CampaignChannel[]; canConnect: boolean; className?: string }) {
  if (!channels.length) return null;
  const names = channels.map((c) => CHANNEL_LABEL[c]).join(" and ");
  return (
    <div role="status" className={cn("flex items-start gap-3 rounded-lg border border-warning/40 bg-warning/5 px-4 py-3 text-sm", className)}>
      <span className="mt-1.5 size-2 shrink-0 rounded-full bg-warning" aria-hidden />
      <div className="min-w-0">
        <p className="font-medium">{names}: Sandbox mode</p>
        <p className="text-xs text-muted-foreground">
          Nothing is sent to customers. Messages are recorded with the status “Sandbox – not delivered” so flows can be tested safely.{" "}
          {canConnect ? (
            <Link href="/integrations" className="underline underline-offset-2 hover:text-foreground">
              Connect a provider
            </Link>
          ) : (
            "An administrator can connect a provider under Integrations."
          )}
        </p>
      </div>
    </div>
  );
}
