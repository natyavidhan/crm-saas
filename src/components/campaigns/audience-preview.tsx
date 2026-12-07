"use client";

import { useEffect, useState } from "react";
import { CheckIcon, MinusIcon, RefreshCwIcon, UsersIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { previewSegmentAction } from "@/server/actions/campaign.actions";
import { CHANNEL_LABEL, type CampaignChannel } from "@/components/campaigns/campaign-logic";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

interface Eligibility {
  eligible: number;
  noAddress: number;
  noConsent: number;
  suppressed: number;
}

interface PreviewData {
  total: number;
  channels: Record<CampaignChannel, Eligibility>;
  sample: { contactId: string | null; leadId: string | null; name: string; email: string | null; phone: string | null; emailOptIn: boolean; whatsappOptIn: boolean }[];
}

export type AudienceRequest = { segmentId: string } | { entity: "CONTACT" | "LEAD"; rules: unknown };

/**
 * Live audience preview: evaluates the segment on the server (debounced) and shows how many members
 * a campaign on each channel would actually reach after the address, consent and suppression checks.
 */
export function AudiencePreview({ request, channel, showSample = false, className }: { request: AudienceRequest | null; channel?: CampaignChannel; showSample?: boolean; className?: string }) {
  const key = request ? JSON.stringify(request) : "";
  const [state, setState] = useState<{ key: string; data: PreviewData | null; error: string | null; loading: boolean }>({ key: "", data: null, error: null, loading: false });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setState((s) => ({ ...s, loading: true }));
      const res = await previewSegmentAction(JSON.parse(key));
      if (cancelled) return;
      setState(res.ok ? { key, data: res.data, error: null, loading: false } : { key, data: null, error: res.error, loading: false });
    }, 450);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key, nonce]);

  if (!request) return <p className={cn("text-sm text-muted-foreground", className)}>Choose a segment to see who will receive this campaign.</p>;

  const fresh = state.key === key;
  const data = state.data;
  const channels = channel ? [channel] : (["EMAIL", "WHATSAPP"] as const);
  return (
    <div className={cn("grid grid-cols-1 gap-3", className)} aria-live="polite" aria-busy={state.loading}>
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm">
          <UsersIcon className="size-4 text-muted-foreground" aria-hidden />
          {data ? (
            <span>
              <span className="font-semibold tabular">{formatNumber(data.total)}</span> matching {data.total === 1 ? "record" : "records"}
            </span>
          ) : state.error && fresh ? (
            <span className="text-destructive">{state.error}</span>
          ) : (
            <span className="text-muted-foreground">Calculating audience…</span>
          )}
        </p>
        <Button type="button" variant="ghost" size="icon-sm" onClick={() => setNonce((n) => n + 1)} aria-label="Refresh audience preview" title="Refresh preview" disabled={state.loading}>
          {state.loading ? <Spinner /> : <RefreshCwIcon />}
        </Button>
      </div>
      {data ? (
        <div className={cn("grid grid-cols-1 gap-2", channels.length > 1 && "sm:grid-cols-2", (!fresh || state.loading) && "opacity-60")}>
          {channels.map((c) => {
            const e = data.channels[c];
            return (
              <div key={c} className="rounded-md border px-3 py-2">
                <p className="text-xs text-muted-foreground">Would receive {CHANNEL_LABEL[c]}</p>
                <p className="text-lg font-semibold">{formatNumber(e.eligible)}</p>
                <ul className="mt-1 grid gap-0.5 text-xs text-muted-foreground">
                  <li>
                    {formatNumber(e.noAddress)} without {c === "EMAIL" ? "an email address" : "a mobile number"}
                  </li>
                  <li>
                    {formatNumber(e.noConsent)} without {c === "EMAIL" ? "marketing email consent" : "WhatsApp opt-in"}
                  </li>
                  <li>{formatNumber(e.suppressed)} on the suppression list</li>
                </ul>
              </div>
            );
          })}
        </div>
      ) : null}
      {showSample && data ? (
        data.sample.length ? (
          <div className={cn("overflow-hidden rounded-md border", (!fresh || state.loading) && "opacity-60")}>
            <p className="border-b bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
              {data.total > data.sample.length ? `First ${data.sample.length} of ${formatNumber(data.total)} by name` : "All members"}
            </p>
            <ul className="max-h-72 divide-y overflow-y-auto text-sm">
              {data.sample.map((m, i) => (
                <li key={m.contactId ?? m.leadId ?? i} className="grid gap-0.5 px-3 py-1.5">
                  <span className="truncate font-medium">{m.name}</span>
                  <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                    <Consent label={m.email ?? "No email"} ok={Boolean(m.email) && m.emailOptIn} title={m.email ? (m.emailOptIn ? "Email consent recorded" : "No email consent") : undefined} />
                    <Consent label={m.phone ?? "No phone"} ok={Boolean(m.phone) && m.whatsappOptIn} title={m.phone ? (m.whatsappOptIn ? "WhatsApp opt-in recorded" : "No WhatsApp opt-in") : undefined} />
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="rounded-md border border-dashed px-3 py-4 text-center text-sm text-muted-foreground">No records match these conditions yet.</p>
        )
      ) : null}
    </div>
  );
}

function Consent({ label, ok, title }: { label: string; ok: boolean; title?: string }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1" title={title}>
      {ok ? <CheckIcon className="size-3 shrink-0 text-success" aria-label="Consent recorded" /> : <MinusIcon className="size-3 shrink-0" aria-label="No consent" />}
      <span className="truncate">{label}</span>
    </span>
  );
}
