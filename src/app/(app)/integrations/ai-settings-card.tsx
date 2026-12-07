"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { FieldErrorText } from "@/components/shared/form-message";
import { SectionCard } from "@/components/shared/section-card";
import { useServerAction } from "@/hooks/use-server-action";
import { saveAiSettingsAction } from "@/server/actions/integration.actions";

type Provider = "ANTHROPIC" | "OPENAI" | "OPENAI_COMPATIBLE";
const LABEL: Record<Provider, string> = { ANTHROPIC: "Anthropic (Claude)", OPENAI: "OpenAI", OPENAI_COMPATIBLE: "OpenAI-compatible endpoint" };

export function AiSettingsCard({
  initial,
  connected,
}: {
  initial: { enabled: boolean; provider: Provider | null; requireApproval: boolean };
  connected: Provider[];
}) {
  const router = useRouter();
  const { pending, run, fieldErrors } = useServerAction();
  const [enabled, setEnabled] = useState(initial.enabled);
  const [provider, setProvider] = useState<Provider | "">(initial.provider ?? connected[0] ?? "");
  const [requireApproval, setRequireApproval] = useState(initial.requireApproval);
  const dirty = enabled !== initial.enabled || (provider || null) !== initial.provider || requireApproval !== initial.requireApproval;

  return (
    <SectionCard
      title="AI assistance"
      description="Optional. The CRM works fully without it. When on, users with the “Use AI” permission get drafts, summaries, insights and natural-language search."
      footer={
        <Button
          size="sm"
          disabled={pending || !dirty}
          onClick={() => run(() => saveAiSettingsAction({ enabled, provider: provider || null, requireApproval }), { onSuccess: () => router.refresh() })}
        >
          {pending ? <Spinner /> : null}
          Save AI settings
        </Button>
      }
    >
      <div className="grid gap-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <Label htmlFor="ai-enabled">Enable AI features</Label>
            <p className="text-xs text-muted-foreground">Requires a connected provider below.</p>
          </div>
          <Switch id="ai-enabled" checked={enabled} onCheckedChange={setEnabled} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="ai-provider">Provider</Label>
          <NativeSelect id="ai-provider" value={provider} onChange={(e) => setProvider(e.target.value as Provider)} disabled={!connected.length}>
            {!connected.length ? <option value="">Connect a provider first</option> : null}
            {connected.map((p) => (
              <option key={p} value={p}>
                {LABEL[p]}
              </option>
            ))}
          </NativeSelect>
          <FieldErrorText errors={fieldErrors.provider} />
        </div>
        <div className="flex items-start justify-between gap-4">
          <div>
            <Label htmlFor="ai-approval">Require approval for AI-written messages</Label>
            <p className="text-xs text-muted-foreground">
              Recommended. Emails and WhatsApp messages drafted by AI are held as “Awaiting approval” until a team member approves them.
            </p>
          </div>
          <Switch id="ai-approval" checked={requireApproval} onCheckedChange={setRequireApproval} />
        </div>
        <div className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
          <p className="font-medium text-foreground">What is shared with the provider</p>
          <p className="mt-1">
            Only what each feature needs: message text, timeline notes and record facts (stage, value, dates). Email addresses, phone numbers, card numbers, GSTIN/PAN and
            URL query strings are redacted from everything sent; contact details are never added, and greetings use first names only. Other free text in notes and messages is
            sent as written. Record IDs and API keys are never sent. Prompts and responses are not stored – only usage metadata.
          </p>
        </div>
      </div>
    </SectionCard>
  );
}
