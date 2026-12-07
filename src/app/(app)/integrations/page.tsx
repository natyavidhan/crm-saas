import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { tenantDb } from "@/server/db";
import { appUrl } from "@/server/env";
import { EVENT_TYPES } from "@/server/events/events";
import { ENDPOINTS } from "@/server/api/openapi";
import { API_SCOPES, aiUsage, getIntegrationCenter, listApiKeys, listIntegrationLogs } from "@/server/services/integration.service";
import { listIncomingWebhooks, listOutgoingWebhooks, listWebhookDeliveries } from "@/server/services/webhook.service";
import { PageHeader } from "@/components/shared/page-header";
import { SectionCard } from "@/components/shared/section-card";
import { FormMessage } from "@/components/shared/form-message";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FilterSelect, Pagination } from "@/components/data/list-controls";
import { subDays } from "date-fns";
import { formatDateTime, formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ProviderCard, RotateInboundSecret, SetupValue, type ProviderMeta } from "./provider-card";
import { AiSettingsCard } from "./ai-settings-card";
import { WebhooksPanel } from "./webhooks-panel";
import { ApiKeysPanel } from "./api-keys-panel";
import { GoogleCalendarControls } from "./google-calendar-controls";

export const metadata: Metadata = { title: "Integrations" };

const TABS = [
  { key: "channels", label: "Email & WhatsApp" },
  { key: "ai", label: "AI" },
  { key: "apps", label: "Calendar & forms" },
  { key: "webhooks", label: "Webhooks" },
  { key: "api", label: "API" },
  { key: "logs", label: "Logs" },
] as const;
type Tab = (typeof TABS)[number]["key"];

const META: Record<string, ProviderMeta> = {
  RESEND: {
    title: "Resend",
    description: "Transactional and marketing email via the Resend API, with delivery, open, click, bounce and inbound events.",
    fields: [
      { name: "apiKey", label: "API key", type: "password", secret: true, placeholder: "re_…" },
      { name: "fromEmail", label: "From address", type: "email", placeholder: "sales@yourdomain.com", help: "Must be on a domain verified in Resend." },
      { name: "fromName", label: "From name", type: "text", placeholder: "Acme Sales" },
      { name: "webhookSecret", label: "Webhook signing secret (optional)", type: "password", secret: true, placeholder: "whsec_…", help: "From Resend → Webhooks after adding the URL shown on this card." },
    ],
  },
  SMTP: {
    title: "SMTP",
    description: "Send through any SMTP server (Google Workspace, Microsoft 365, Zoho, Amazon SES…). Used when Resend is not connected.",
    defaults: { port: 587 },
    fields: [
      { name: "host", label: "Host", type: "text", placeholder: "smtp.example.com" },
      { name: "port", label: "Port", type: "number", placeholder: "587", help: "587 (STARTTLS), 465 (TLS), 25 or 2525." },
      { name: "secure", label: "Use implicit TLS", type: "checkbox", help: "Turn on for port 465." },
      { name: "user", label: "Username", type: "text", autoComplete: "off" },
      { name: "password", label: "Password", type: "password", secret: true },
      { name: "fromEmail", label: "From address", type: "email", placeholder: "sales@yourdomain.com" },
      { name: "fromName", label: "From name", type: "text" },
      { name: "inboundEnabled", label: "Receive replies through an inbound-email webhook", type: "checkbox", help: "For email-routing services that POST incoming mail as JSON. A signing secret is generated." },
    ],
  },
  WHATSAPP: {
    title: "WhatsApp Business Cloud API",
    description: "Official Meta Cloud API: approved templates, the 24-hour service window, delivery receipts and inbound messages.",
    fields: [
      { name: "accessToken", label: "Access token", type: "password", secret: true, help: "A permanent System User token with whatsapp_business_messaging permission." },
      { name: "phoneNumberId", label: "Phone number ID", type: "text", placeholder: "1234567890" },
      { name: "wabaId", label: "WhatsApp Business Account ID (optional)", type: "text" },
      { name: "appSecret", label: "App secret", type: "password", secret: true, help: "Used to verify X-Hub-Signature-256 on webhooks." },
      { name: "apiVersion", label: "Graph API version", type: "text", placeholder: "v26.0" },
    ],
  },
  ANTHROPIC: {
    title: "Anthropic (Claude)",
    description: "Claude models through the official Anthropic SDK.",
    defaults: { model: "claude-opus-5-5", effort: "medium" },
    fields: [
      { name: "apiKey", label: "API key", type: "password", secret: true, placeholder: "sk-ant-…" },
      { name: "model", label: "Model", type: "text", placeholder: "claude-opus-5-5" },
      {
        name: "effort",
        label: "Effort",
        type: "select",
        options: [
          { value: "medium", label: "Medium (balanced)" },
          { value: "low", label: "Low (fastest)" },
          { value: "high", label: "High (most thorough)" },
          { value: "", label: "Model default" },
        ],
        help: "How much reasoning the model applies. Use “Model default” for models without effort support.",
      },
    ],
  },
  OPENAI: {
    title: "OpenAI",
    description: "OpenAI chat models through the official REST API.",
    fields: [
      { name: "apiKey", label: "API key", type: "password", secret: true, placeholder: "sk-…" },
      { name: "model", label: "Model", type: "text", placeholder: "Model ID from your OpenAI account" },
    ],
  },
  OPENAI_COMPATIBLE: {
    title: "OpenAI-compatible endpoint",
    description: "Any server that implements /chat/completions (self-hosted or a gateway).",
    fields: [
      { name: "baseUrl", label: "Base URL", type: "url", placeholder: "https://llm.example.com/v1", help: "HTTPS required. Private network addresses are refused unless the operator allows them." },
      { name: "apiKey", label: "API key (if required)", type: "password", secret: true },
      { name: "model", label: "Model", type: "text" },
    ],
  },
};

export default async function IntegrationsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ctx } = await requirePageSession();
  if (!can(ctx, "integrations.manage")) notFound();
  const sp = await searchParams;
  const tab: Tab = (TABS.some((t) => t.key === sp.tab) ? sp.tab : "channels") as Tab;
  const center = await getIntegrationCenter(ctx);
  const i = center.integrations;
  const emailLive = i.RESEND.status === "CONNECTED" ? "Resend" : i.SMTP.status === "CONNECTED" ? "SMTP" : null;
  const waLive = i.WHATSAPP.status === "CONNECTED";

  return (
    <>
      <PageHeader title="Integrations" description="Connect email, WhatsApp, AI and external systems. Credentials are encrypted and never displayed again.">
        <nav aria-label="Integration sections" className="-mb-px flex gap-1 overflow-x-auto">
          {TABS.map((t) => (
            <Link
              key={t.key}
              href={t.key === "channels" ? "/integrations" : `/integrations?tab=${t.key}`}
              aria-current={tab === t.key ? "page" : undefined}
              className={cn("border-b-2 border-transparent px-3 py-2 text-sm whitespace-nowrap text-muted-foreground hover:text-foreground", tab === t.key && "border-foreground font-medium text-foreground")}
            >
              {t.label}
            </Link>
          ))}
        </nav>
      </PageHeader>
      <div className="grid grid-cols-1 gap-6 px-4 py-4 sm:px-6">
        {tab === "channels" ? (
          <>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <ModeBanner label="Email" live={emailLive ? `Live via ${emailLive}` : null} />
              <ModeBanner label="WhatsApp" live={waLive ? `Live via Cloud API${i.WHATSAPP.config.displayPhoneNumber ? ` (${String(i.WHATSAPP.config.displayPhoneNumber)})` : ""}` : null} />
            </div>
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 2xl:grid-cols-3">
              <ProviderCard provider="RESEND" meta={META.RESEND!} view={i.RESEND}>
                {i.RESEND.webhookUrl ? <SetupValue label="Webhook URL (add in Resend → Webhooks)" value={i.RESEND.webhookUrl} help="Subscribe to email.* events, including email.received for inbound mail." /> : null}
                {i.RESEND.config.domainStatus ? <p className="text-xs text-muted-foreground">Domain status: {String(i.RESEND.config.domainStatus)}</p> : null}
              </ProviderCard>
              <ProviderCard provider="SMTP" meta={META.SMTP!} view={i.SMTP}>
                {i.SMTP.webhookUrl ? (
                  <>
                    <SetupValue label="Inbound email webhook" value={i.SMTP.webhookUrl} help={<>POST JSON {"{ from, to, subject, text, html, messageId, inReplyTo }"} signed with <code>X-Signature-256: sha256=HMAC(secret, body)</code>.</>} />
                    <div>
                      <RotateInboundSecret />
                    </div>
                  </>
                ) : null}
              </ProviderCard>
              <ProviderCard provider="WHATSAPP" meta={META.WHATSAPP!} view={i.WHATSAPP}>
                {i.WHATSAPP.webhookUrl ? (
                  <>
                    <SetupValue label="Callback URL (Meta app → WhatsApp → Configuration)" value={i.WHATSAPP.webhookUrl} />
                    <SetupValue label="Verify token" value={String(i.WHATSAPP.config.verifyToken ?? "")} help="Subscribe the webhook to the “messages” field." />
                  </>
                ) : null}
                {i.WHATSAPP.config.verifiedName ? (
                  <p className="text-xs text-muted-foreground">
                    {String(i.WHATSAPP.config.verifiedName)}
                    {i.WHATSAPP.config.qualityRating ? ` · quality ${String(i.WHATSAPP.config.qualityRating).toLowerCase()}` : ""} · API {String(i.WHATSAPP.config.apiVersion ?? center.whatsappDefaultApiVersion)}
                  </p>
                ) : null}
                <p className="text-xs text-muted-foreground">
                  Outside the 24-hour window only approved templates can be sent; marketing messages also need the customer’s WhatsApp opt-in. Manage templates under{" "}
                  <Link className="underline" href="/settings/templates">
                    Settings → Message templates
                  </Link>
                  .
                </p>
              </ProviderCard>
            </div>
          </>
        ) : null}

        {tab === "ai" ? <AiTab ctx={ctx} center={center} /> : null}
        {tab === "apps" ? <AppsTab ctx={ctx} center={center} /> : null}
        {tab === "webhooks" ? <WebhooksTab ctx={ctx} /> : null}
        {tab === "api" ? <ApiTab ctx={ctx} /> : null}
        {tab === "logs" ? <LogsTab ctx={ctx} sp={sp} /> : null}
      </div>
    </>
  );
}

type Ctx = Awaited<ReturnType<typeof requirePageSession>>["ctx"];
type Center = Awaited<ReturnType<typeof getIntegrationCenter>>;

function ModeBanner({ label, live }: { label: string; live: string | null }) {
  return (
    <div className={cn("flex items-start gap-3 rounded-lg border px-4 py-3 text-sm", live ? "border-success/30 bg-success/5" : "border-warning/40 bg-warning/5")}>
      <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", live ? "bg-success" : "bg-warning")} aria-hidden />
      <div>
        <p className="font-medium">
          {label}: {live ?? "Sandbox mode"}
        </p>
        <p className="text-xs text-muted-foreground">
          {live
            ? "Messages are sent to customers. Delivery status updates arrive through the provider webhook."
            : "Nothing is sent to customers. Messages are recorded with the status “Sandbox – not delivered” so flows can be tested safely."}
        </p>
      </div>
    </div>
  );
}

async function AiTab({ ctx, center }: { ctx: Ctx; center: Center }) {
  const usage = await aiUsage(ctx);
  const connected = (["ANTHROPIC", "OPENAI", "OPENAI_COMPATIBLE"] as const).filter((p) => center.integrations[p].status === "CONNECTED");
  return (
    <>
      <AiSettingsCard initial={center.ai} connected={[...connected]} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 2xl:grid-cols-3">
        {(["ANTHROPIC", "OPENAI", "OPENAI_COMPATIBLE"] as const).map((p) => (
          <ProviderCard key={p} provider={p} meta={META[p]!} view={center.integrations[p]}>
            {center.integrations[p].config.model ? (
              <p className="text-xs text-muted-foreground">
                Model <code>{String(center.integrations[p].config.model)}</code>
                {center.integrations[p].config.effort ? ` · effort ${String(center.integrations[p].config.effort)}` : ""}
                {center.ai.enabled && center.ai.provider === p ? (
                  <Badge variant="outline" className="ml-2">
                    in use
                  </Badge>
                ) : null}
              </p>
            ) : null}
          </ProviderCard>
        ))}
      </div>
      <SectionCard title="AI usage – last 30 days" description="Request counts and tokens per feature. Content is never stored.">
        {usage.length ? (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Feature</TableHead>
                  <TableHead className="text-right">Succeeded</TableHead>
                  <TableHead className="text-right">Failed / declined</TableHead>
                  <TableHead className="text-right">Input tokens</TableHead>
                  <TableHead className="text-right">Output tokens</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {usage.map((u) => (
                  <TableRow key={u.feature}>
                    <TableCell className="font-mono text-xs">{u.feature}</TableCell>
                    <TableCell className="text-right tabular">{formatNumber(u.success)}</TableCell>
                    <TableCell className="text-right tabular">{formatNumber(u.failed)}</TableCell>
                    <TableCell className="text-right tabular">{formatNumber(u.inputTokens)}</TableCell>
                    <TableCell className="text-right tabular">{formatNumber(u.outputTokens)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No AI requests in the last 30 days.</p>
        )}
      </SectionCard>
    </>
  );
}

async function AppsTab({ ctx, center }: { ctx: Ctx; center: Center }) {
  const db = tenantDb(ctx.organizationId);
  const [forms, activeForms, submissions30] = await Promise.all([
    db.form.count(),
    db.form.count({ where: { status: "ACTIVE" } }),
    db.formSubmission.count({ where: { createdAt: { gte: subDays(new Date(), 30) }, status: { in: ["ACCEPTED", "DUPLICATE"] } } }),
  ]);
  const g = center.googleCalendar;
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <SectionCard title="Google Calendar" description="Two-way visibility of meetings: CRM meetings and calls are pushed to each user’s own Google Calendar.">
        <div className="grid grid-cols-1 gap-3 text-sm">
          {g.platformConfigured ? (
            <>
              <p className="text-xs text-muted-foreground">
                Each team member connects their own calendar. {g.connectedUsers} member{g.connectedUsers === 1 ? "" : "s"} connected.
              </p>
              <GoogleCalendarControls mine={g.mine} />
            </>
          ) : (
            <FormMessage type="info">
              Not available yet: the server operator needs to create a Google OAuth client and set <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code>.
            </FormMessage>
          )}
          <SetupValue label="Authorised redirect URI for the OAuth client" value={g.redirectUri} />
        </div>
      </SectionCard>
      <SectionCard
        title="Website forms"
        description="Hosted and embeddable lead capture forms with spam protection, UTM capture and automatic assignment."
        actions={
          <Button asChild size="sm" variant="outline">
            <Link href="/forms">Manage forms</Link>
          </Button>
        }
      >
        <dl className="grid grid-cols-3 gap-3 text-sm">
          <div>
            <dt className="text-xs text-muted-foreground">Forms</dt>
            <dd className="text-lg font-semibold tabular">{forms}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Active</dt>
            <dd className="text-lg font-semibold tabular">{activeForms}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Submissions (30 days)</dt>
            <dd className="text-lg font-semibold tabular">{submissions30}</dd>
          </div>
        </dl>
      </SectionCard>
    </div>
  );
}

async function WebhooksTab({ ctx }: { ctx: Ctx }) {
  const [outgoing, deliveries, incoming] = await Promise.all([listOutgoingWebhooks(ctx), listWebhookDeliveries(ctx, { limit: 50 }), listIncomingWebhooks(ctx)]);
  const names = new Map(outgoing.map((o) => [o.id, o.name]));
  return (
    <WebhooksPanel
      events={[...EVENT_TYPES]}
      outgoing={outgoing.map((o) => ({ id: o.id, name: o.name, url: o.url, events: o.events, isActive: o.isActive, failureCount: o.failureCount, lastDeliveryAt: o.lastDeliveryAt?.toISOString() ?? null }))}
      deliveries={deliveries.map((d) => ({
        id: d.id,
        webhookName: d.webhookId ? (names.get(d.webhookId) ?? null) : d.workflowExecutionId ? "Workflow action" : null,
        url: d.url,
        event: d.event,
        status: d.status,
        responseStatus: d.responseStatus,
        attempts: d.attempts,
        error: d.error,
        createdAt: d.createdAt.toISOString(),
        durationMs: d.durationMs,
      }))}
      incoming={incoming.map((w) => ({ id: w.id, name: w.name, url: w.url, signed: w.signed, isActive: w.isActive, receivedCount: w.receivedCount, lastReceivedAt: w.lastReceivedAt?.toISOString() ?? null }))}
    />
  );
}

async function ApiTab({ ctx }: { ctx: Ctx }) {
  const keys = await listApiKeys(ctx);
  return <ApiKeysPanel keys={keys} scopes={{ ...API_SCOPES }} endpoints={ENDPOINTS} baseUrl={appUrl()} />;
}

async function LogsTab({ ctx, sp }: { ctx: Ctx; sp: Record<string, string | undefined> }) {
  const logs = await listIntegrationLogs(ctx, { provider: sp.provider, status: sp.status, page: Number(sp.page ?? 1) || 1 });
  return (
    <SectionCard title="Integration logs" description="Connection tests, sends, webhooks and errors. Secrets are redacted before anything is logged.">
      <div className="mb-3 flex flex-wrap gap-2">
        <FilterSelect param="provider" label="Provider" allLabel="All providers" options={["RESEND", "SMTP", "WHATSAPP", "ANTHROPIC", "OPENAI", "OPENAI_COMPATIBLE", "GOOGLE_CALENDAR"].map((p) => ({ value: p, label: p.replace("_", " ").toLowerCase() }))} />
        <FilterSelect param="status" label="Status" allLabel="All statuses" options={["SUCCESS", "ERROR", "INFO"].map((s) => ({ value: s, label: s.toLowerCase() }))} />
      </div>
      {logs.rows.length ? (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Provider</TableHead>
                <TableHead>Event</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Message</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {logs.rows.map((l) => (
                <TableRow key={l.id}>
                  <TableCell className="text-xs whitespace-nowrap">{formatDateTime(l.createdAt)}</TableCell>
                  <TableCell className="text-xs">{l.provider.toLowerCase()}</TableCell>
                  <TableCell className="font-mono text-xs">
                    {l.direction === "INBOUND" ? "← " : "→ "}
                    {l.event}
                  </TableCell>
                  <TableCell className={cn("text-xs", l.status === "ERROR" ? "text-destructive" : l.status === "SUCCESS" ? "text-success" : "text-muted-foreground")}>{l.status.toLowerCase()}</TableCell>
                  <TableCell className="max-w-md text-xs">
                    <span className="line-clamp-2" title={l.message ?? undefined}>
                      {l.message ?? (l.details ? JSON.stringify(l.details) : "—")}
                    </span>
                    {l.durationMs ? <span className="text-muted-foreground"> · {l.durationMs} ms</span> : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">No log entries match.</p>
      )}
      <Pagination page={logs.page} pageSize={logs.pageSize} total={logs.total} />
    </SectionCard>
  );
}
