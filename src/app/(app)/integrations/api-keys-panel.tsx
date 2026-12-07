"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { KeyRoundIcon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { FieldErrorText } from "@/components/shared/form-message";
import { SectionCard } from "@/components/shared/section-card";
import { CopyButton } from "@/components/forms/copy-button";
import { useServerAction } from "@/hooks/use-server-action";
import { createApiKeyAction, revokeApiKeyAction } from "@/server/actions/integration.actions";
import { formatDate } from "@/lib/format";
import { RelativeTime } from "@/components/shared/relative-time";

export interface ApiKeyRow {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  createdBy: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  expired: boolean;
  revokedAt: string | null;
}

export interface EndpointRow {
  method: string;
  path: string;
  scope: string;
  summary: string;
}

function CreateKeyDialog({ scopes, onCreated }: { scopes: Record<string, string>; onCreated: (key: string) => void }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>(["leads:read", "leads:write"]);
  const { pending, run, fieldErrors } = useServerAction();
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    run(() => createApiKeyAction({ name: fd.get("name"), scopes: selected, expiresInDays: Number(fd.get("expires")) }), {
      onSuccess: (r) => {
        setOpen(false);
        onCreated(r.key);
        router.refresh();
      },
    });
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <PlusIcon /> New API key
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Create API key</DialogTitle>
          <DialogDescription>Grant only the scopes the integration needs. The key is shown once.</DialogDescription>
        </DialogHeader>
        <form id="api-key-form" onSubmit={submit} className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="key-name">Name</Label>
            <Input id="key-name" name="name" placeholder="e.g. Website backend" required />
            <FieldErrorText errors={fieldErrors.name} />
          </div>
          <fieldset className="grid gap-1.5">
            <legend className="mb-1 text-sm font-medium">Scopes</legend>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {Object.entries(scopes).map(([k, label]) => (
                <label key={k} className="flex items-start gap-2 text-sm">
                  <Checkbox className="mt-0.5" checked={selected.includes(k)} onCheckedChange={(c) => setSelected((s) => (c ? [...s, k] : s.filter((x) => x !== k)))} />
                  <span>
                    <span className="font-mono text-xs">{k}</span>
                    <span className="block text-xs text-muted-foreground">{label}</span>
                  </span>
                </label>
              ))}
            </div>
            <FieldErrorText errors={fieldErrors.scopes} />
          </fieldset>
          <div className="grid gap-1.5">
            <Label htmlFor="key-expires">Expires</Label>
            <NativeSelect id="key-expires" name="expires" defaultValue="365">
              <option value="30">In 30 days</option>
              <option value="90">In 90 days</option>
              <option value="365">In 1 year</option>
              <option value="0">Never</option>
            </NativeSelect>
          </div>
        </form>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="submit" form="api-key-form" disabled={pending || !selected.length}>
            {pending ? <Spinner /> : <KeyRoundIcon />}
            Create key
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ApiKeysPanel({ keys, scopes, endpoints, baseUrl }: { keys: ApiKeyRow[]; scopes: Record<string, string>; endpoints: EndpointRow[]; baseUrl: string }) {
  const router = useRouter();
  const { pending, run } = useServerAction();
  const [created, setCreated] = useState<string | null>(null);
  return (
    <div className="grid grid-cols-1 gap-6">
      <SectionCard title="API keys" description="Keys belong to the organisation, not to a person. Only a hash is stored." actions={<CreateKeyDialog scopes={scopes} onCreated={setCreated} />}>
        {keys.length ? (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Key</TableHead>
                  <TableHead>Scopes</TableHead>
                  <TableHead>Last used</TableHead>
                  <TableHead>Expires</TableHead>
                  <TableHead className="sr-only">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {keys.map((k) => {
                  const expired = k.expired;
                  return (
                    <TableRow key={k.id} className={k.revokedAt || expired ? "opacity-60" : undefined}>
                      <TableCell>
                        <p className="text-sm font-medium">{k.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {k.createdBy ? `by ${k.createdBy} · ` : ""}
                          {formatDate(k.createdAt)}
                        </p>
                      </TableCell>
                      <TableCell className="font-mono text-xs">{k.prefix}_…</TableCell>
                      <TableCell className="max-w-64">
                        <div className="flex flex-wrap gap-1">
                          {k.scopes.map((s) => (
                            <Badge key={s} variant="outline" className="font-mono text-[10px]">
                              {s}
                            </Badge>
                          ))}
                        </div>
                      </TableCell>
                      <TableCell className="text-xs">{k.lastUsedAt ? <RelativeTime date={k.lastUsedAt} /> : "Never"}</TableCell>
                      <TableCell className="text-xs">{k.revokedAt ? <Badge variant="secondary">revoked</Badge> : expired ? <Badge variant="secondary">expired</Badge> : k.expiresAt ? formatDate(k.expiresAt) : "Never"}</TableCell>
                      <TableCell className="text-right">
                        {!k.revokedAt ? (
                          <ConfirmButton
                            size="xs"
                            variant="ghost"
                            className="text-destructive"
                            disabled={pending}
                            title={`Revoke “${k.name}”?`}
                            description="Requests using this key will be rejected immediately. This cannot be undone."
                            confirmLabel="Revoke"
                            destructive
                            onConfirm={() => run(() => revokeApiKeyAction(k.id), { onSuccess: () => router.refresh() })}
                          >
                            Revoke
                          </ConfirmButton>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No API keys yet.</p>
        )}
      </SectionCard>

      <SectionCard
        title="REST API reference"
        description="JSON over HTTPS. Each request is limited to the key’s organisation and scopes; validation, automations and audit logging work exactly as in the app."
        actions={<CopyButton value={`${baseUrl}/api/v1/openapi.json`} size="sm" label="Copy OpenAPI URL" />}
      >
        <div className="grid grid-cols-1 gap-4 text-sm">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Method</TableHead>
                  <TableHead>Path</TableHead>
                  <TableHead>Scope</TableHead>
                  <TableHead>Description</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {endpoints.map((e) => (
                  <TableRow key={`${e.method} ${e.path}`}>
                    <TableCell className="font-mono text-xs font-semibold">{e.method}</TableCell>
                    <TableCell className="font-mono text-xs">{e.path}</TableCell>
                    <TableCell className="font-mono text-xs">{e.scope}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{e.summary}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <div>
            <p className="mb-1 text-xs font-medium">Example</p>
            <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs leading-relaxed">{`curl -X POST ${baseUrl}/api/v1/leads \\
  -H "Authorization: Bearer $CRM_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"firstName":"Asha","lastName":"Rao","email":"asha@example.com","phone":"+919800000000"}'`}</pre>
          </div>
          <ul className="grid gap-1 text-xs break-words text-muted-foreground">
            <li>Errors: <code>{`{ "error": { "code", "message", "fields"? } }`}</code> with status 400/401/403/404/422/429/500.</li>
            <li>Rate limit: 120 requests per minute per key; responses include <code>X-RateLimit-Limit</code> and <code>X-RateLimit-Remaining</code>, and 429s include <code>Retry-After</code>.</li>
            <li>Lists accept <code>page</code> and <code>pageSize</code> (max 100) and return <code>meta.total</code>.</li>
          </ul>
        </div>
      </SectionCard>

      <Dialog open={Boolean(created)} onOpenChange={(o) => !o && setCreated(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Your new API key</DialogTitle>
            <DialogDescription>Copy it now and store it in your secret manager. It will not be shown again.</DialogDescription>
          </DialogHeader>
          <div className="flex gap-2">
            <Input readOnly value={created ?? ""} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
            <CopyButton value={created ?? ""} />
          </div>
          <DialogFooter>
            <Button onClick={() => setCreated(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
