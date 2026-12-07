"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2Icon, CircleDashedIcon, PlugZapIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { FieldErrorText, FormMessage } from "@/components/shared/form-message";
import { CopyButton } from "@/components/forms/copy-button";
import { useServerAction } from "@/hooks/use-server-action";
import { disconnectIntegrationAction, rotateSmtpInboundSecretAction, saveIntegrationAction, testIntegrationAction } from "@/server/actions/integration.actions";
import type { IntegrationView } from "@/server/services/integration.service";
import { cn } from "@/lib/utils";
import { RelativeTime } from "@/components/shared/relative-time";

type FieldDef = {
  name: string;
  label: string;
  type: "text" | "password" | "email" | "number" | "checkbox" | "select" | "url";
  placeholder?: string;
  help?: string;
  secret?: boolean;
  options?: { value: string; label: string }[];
  autoComplete?: string;
};

export interface ProviderMeta {
  title: string;
  description: string;
  fields: FieldDef[];
  defaults?: Record<string, string | number | boolean>;
}

export function StatusBadge({ status }: { status: IntegrationView["status"] }) {
  if (status === "CONNECTED")
    return (
      <Badge variant="outline" className="gap-1 border-success/40 text-success">
        <CheckCircle2Icon className="size-3" /> Connected
      </Badge>
    );
  if (status === "ERROR")
    return (
      <Badge variant="outline" className="gap-1 border-destructive/40 text-destructive">
        <TriangleAlertIcon className="size-3" /> Error
      </Badge>
    );
  return (
    <Badge variant="outline" className="gap-1 text-muted-foreground">
      <CircleDashedIcon className="size-3" /> Not configured
    </Badge>
  );
}

function SecretReveal({ secrets, onClose }: { secrets: Record<string, string>; onClose: () => void }) {
  const entries = Object.entries(secrets);
  return (
    <Dialog open={entries.length > 0} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Copy this secret now</DialogTitle>
          <DialogDescription>It is stored encrypted and will not be shown again. You can rotate it later.</DialogDescription>
        </DialogHeader>
        {entries.map(([k, v]) => (
          <div key={k} className="grid gap-1.5">
            <Label>{k === "inboundSecret" ? "Inbound webhook signing secret" : k}</Label>
            <div className="flex gap-2">
              <Input readOnly value={v} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
              <CopyButton value={v} />
            </div>
          </div>
        ))}
        <DialogFooter>
          <Button onClick={onClose}>I’ve saved it</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ConfigureDialog({ provider, meta, view }: { provider: string; meta: ProviderMeta; view: IntegrationView }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string; tested: boolean } | null>(null);
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const { pending, run, fieldErrors } = useServerAction();
  const configured = view.status !== "NOT_CONFIGURED";

  const initial = (f: FieldDef): string | boolean => {
    const v = view.config[f.name] ?? meta.defaults?.[f.name];
    if (f.type === "checkbox") return Boolean(v);
    return v === null || v === undefined ? "" : String(v);
  };

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const values: Record<string, unknown> = {};
    for (const f of meta.fields) {
      if (f.type === "checkbox") values[f.name] = fd.get(f.name) === "on";
      else if (f.type === "number") values[f.name] = fd.get(f.name) ? Number(fd.get(f.name)) : undefined;
      else values[f.name] = String(fd.get(f.name) ?? "");
    }
    setResult(null);
    run(() => saveIntegrationAction(provider, values), {
      silentError: true,
      onError: (r) => setResult({ ok: false, message: r.error, tested: false }),
      onSuccess: (r) => {
        setResult({ ...r.test, tested: true });
        if (r.test.ok) toast.success(`${meta.title} connected.`);
        else toast.error(`Saved, but the connection test failed.`);
        if (Object.keys(r.revealed).length) setRevealed(r.revealed);
        router.refresh();
      },
    });
  }

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) setResult(null);
        }}
      >
        <DialogTrigger asChild>
          <Button size="sm" variant={configured ? "outline" : "default"}>
            <PlugZapIcon />
            {configured ? "Edit" : "Connect"}
          </Button>
        </DialogTrigger>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{configured ? `Edit ${meta.title}` : `Connect ${meta.title}`}</DialogTitle>
            <DialogDescription>Credentials are encrypted at rest and never shown again. Saving runs a live connection test.</DialogDescription>
          </DialogHeader>
          <form id={`form-${provider}`} onSubmit={submit} className="grid gap-3" autoComplete="off">
            {meta.fields.map((f) => {
              const id = `${provider}-${f.name}`;
              const hint = f.secret ? view.secrets[f.name] : undefined;
              if (f.type === "checkbox") {
                return (
                  <div key={f.name} className="flex items-start gap-2">
                    <Checkbox id={id} name={f.name} defaultChecked={Boolean(initial(f))} className="mt-0.5" />
                    <div className="grid gap-0.5">
                      <Label htmlFor={id}>{f.label}</Label>
                      {f.help ? <p className="text-xs text-muted-foreground">{f.help}</p> : null}
                    </div>
                  </div>
                );
              }
              return (
                <div key={f.name} className="grid gap-1.5">
                  <Label htmlFor={id}>{f.label}</Label>
                  {f.type === "select" ? (
                    <NativeSelect id={id} name={f.name} defaultValue={String(initial(f))}>
                      {f.options!.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </NativeSelect>
                  ) : (
                    <Input
                      id={id}
                      name={f.name}
                      type={f.type === "password" ? "password" : f.type === "number" ? "number" : f.type === "email" ? "email" : f.type === "url" ? "url" : "text"}
                      defaultValue={f.secret ? "" : String(initial(f))}
                      placeholder={hint ? `${hint} – leave blank to keep` : f.placeholder}
                      autoComplete={f.secret ? "new-password" : (f.autoComplete ?? "off")}
                      aria-invalid={Boolean(fieldErrors[f.name])}
                    />
                  )}
                  {f.help ? <p className="text-xs text-muted-foreground">{f.help}</p> : null}
                  <FieldErrorText errors={fieldErrors[f.name]} />
                </div>
              );
            })}
          </form>
          {result ? (
            <FormMessage type={result.ok ? "success" : "error"}>
              {result.tested ? (result.ok ? "Connection test passed. " : "Saved, but the connection test failed: ") : null}
              {result.message}
            </FormMessage>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              {result?.ok ? "Done" : "Cancel"}
            </Button>
            <Button type="submit" form={`form-${provider}`} disabled={pending}>
              {pending ? <Spinner /> : null}
              Save and test
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <SecretReveal secrets={revealed} onClose={() => setRevealed({})} />
    </>
  );
}

export function ProviderCard({ provider, meta, view, children }: { provider: string; meta: ProviderMeta; view: IntegrationView; children?: React.ReactNode }) {
  const router = useRouter();
  const { pending, run } = useServerAction();
  const configured = view.status !== "NOT_CONFIGURED";
  return (
    <section className={cn("flex flex-col rounded-lg border bg-card", view.status === "ERROR" && "border-destructive/40")} aria-label={meta.title}>
      <header className="flex flex-wrap items-start justify-between gap-2 px-4 pt-4">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">{meta.title}</h3>
          <p className="mt-0.5 text-sm text-muted-foreground">{meta.description}</p>
        </div>
        <StatusBadge status={view.status} />
      </header>
      <div className="grid flex-1 content-start gap-2 px-4 py-3 text-sm">
        {view.lastTestedAt ? (
          <p className="text-xs text-muted-foreground">
            Last tested <RelativeTime date={view.lastTestedAt} />
            {view.connectedAt ? ` · connected since ${new Date(view.connectedAt).toLocaleDateString("en-IN")}` : ""}
          </p>
        ) : null}
        {view.lastError ? <FormMessage type="error">{view.lastError}</FormMessage> : null}
        {children}
      </div>
      <footer className="flex flex-wrap items-center gap-2 border-t px-4 py-3">
        <ConfigureDialog provider={provider} meta={meta} view={view} />
        {configured ? (
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() =>
              run(() => testIntegrationAction(provider), {
                onSuccess: (t) => {
                  if (t.ok) toast.success(t.message);
                  else toast.error(t.message);
                  router.refresh();
                },
              })
            }
          >
            {pending ? <Spinner /> : <RefreshCwIcon />}
            Test connection
          </Button>
        ) : null}
        {configured ? (
          <ConfirmButton
            size="sm"
            variant="ghost"
            className="ml-auto text-destructive"
            title={`Disconnect ${meta.title}?`}
            description="The stored credentials are deleted. Anything that depends on this integration falls back to sandbox mode (or stops, for AI features) until it is connected again."
            confirmLabel="Disconnect"
            destructive
            onConfirm={() => run(() => disconnectIntegrationAction(provider), { onSuccess: () => router.refresh() })}
          >
            Disconnect
          </ConfirmButton>
        ) : null}
      </footer>
    </section>
  );
}

/** Read-only setup value with a copy button (webhook URLs, verify tokens). */
export function SetupValue({ label, value, help }: { label: string; value: string; help?: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-1">
      <p className="text-xs font-medium">{label}</p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs" title={value}>
          {value}
        </code>
        <CopyButton value={value} size="xs" label="Copy" />
      </div>
      {help ? <p className="text-xs text-muted-foreground">{help}</p> : null}
    </div>
  );
}

export function RotateInboundSecret() {
  const router = useRouter();
  const { pending, run } = useServerAction();
  const [secret, setSecret] = useState<Record<string, string>>({});
  return (
    <>
      <ConfirmButton
        size="xs"
        variant="outline"
        disabled={pending}
        title="Rotate the inbound signing secret?"
        description="Requests signed with the old secret will be rejected. Update your email-routing service with the new secret."
        confirmLabel="Rotate"
        onConfirm={() =>
          run(() => rotateSmtpInboundSecretAction(), {
            onSuccess: (r) => {
              setSecret({ inboundSecret: r.secret });
              router.refresh();
            },
          })
        }
      >
        Rotate signing secret
      </ConfirmButton>
      <SecretReveal secrets={secret} onClose={() => setSecret({})} />
    </>
  );
}
