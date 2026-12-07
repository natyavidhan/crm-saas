"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import Papa from "papaparse";
import { FileSpreadsheetIcon, UploadIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SectionCard } from "@/components/shared/section-card";
import { FormMessage } from "@/components/shared/form-message";
import { TagPicker, type TagOption } from "@/components/crm/tag-picker";
import { UserSelect } from "@/components/crm/user-select";
import { useServerAction } from "@/hooks/use-server-action";
import { importLeadsAction } from "@/server/actions/lead.actions";

type Row = Record<string, string>;
const MAX_ROWS = 5000;

const GUESSES: Record<string, string[]> = {
  firstName: ["first name", "firstname", "first", "given name"],
  lastName: ["last name", "lastname", "surname", "family name"],
  fullName: ["name", "full name", "contact name", "lead name"],
  email: ["email", "e-mail", "email address", "mail"],
  phone: ["phone", "mobile", "phone number", "contact number", "whatsapp", "mobile number"],
  companyName: ["company", "company name", "organisation", "organization", "business"],
  jobTitle: ["title", "job title", "designation", "position"],
  website: ["website", "url", "web"],
  city: ["city", "town"],
  state: ["state", "region", "province"],
  country: ["country"],
  postalCode: ["pin", "pincode", "pin code", "zip", "postal code", "postcode"],
  estimatedValue: ["value", "estimated value", "deal value", "budget", "amount"],
  description: ["notes", "description", "comments", "remarks"],
  source: ["source", "lead source"],
  stage: ["stage", "status", "lead stage"],
  tags: ["tags", "labels"],
};

function guess(header: string, fields: { key: string }[]): string {
  const h = header.trim().toLowerCase();
  for (const f of fields) {
    if (GUESSES[f.key]?.includes(h) || f.key.toLowerCase() === h) return f.key;
  }
  return "";
}

export function ImportWizard({
  fields,
  sources,
  tags,
  users,
  canAssign,
}: {
  fields: { key: string; label: string }[];
  sources: { id: string; name: string }[];
  tags: TagOption[];
  users: { id: string; name: string }[];
  canAssign: boolean;
}) {
  const router = useRouter();
  const [fileName, setFileName] = useState<string | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [dupStrategy, setDupStrategy] = useState("skip");
  const [owner, setOwner] = useState("auto");
  const [sourceId, setSourceId] = useState("");
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [summary, setSummary] = useState<{ total: number; created: number; updated: number; skipped: number; failed: { row: number; error: string }[] } | null>(null);
  const { pending, run } = useServerAction();

  function onFile(file: File | undefined) {
    if (!file) return;
    setError(null);
    setSummary(null);
    Papa.parse<Row>(file, {
      header: true,
      skipEmptyLines: "greedy",
      complete: (res) => {
        if (res.errors.length && !res.data.length) {
          setError(res.errors[0]!.message);
          return;
        }
        const hdrs = (res.meta.fields ?? []).filter(Boolean);
        if (!hdrs.length) {
          setError("The file has no header row.");
          return;
        }
        if (res.data.length > MAX_ROWS) {
          setError(`This file has ${res.data.length.toLocaleString()} rows. Split it into files of at most ${MAX_ROWS.toLocaleString()} rows.`);
          return;
        }
        setFileName(file.name);
        setHeaders(hdrs);
        setRows(res.data);
        setMapping(Object.fromEntries(hdrs.map((h) => [h, guess(h, fields)])));
      },
      error: (err) => setError(err.message),
    });
  }

  const mappedTargets = Object.values(mapping).filter(Boolean);
  const hasName = mappedTargets.some((t) => ["firstName", "fullName", "email"].includes(t));

  return (
    <div className="grid max-w-5xl gap-6 px-4 py-4 sm:px-6">
      {summary ? (
        <SectionCard title="Import complete">
          <div className="grid gap-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[
                ["Rows", summary.total],
                ["Created", summary.created],
                ["Updated", summary.updated],
                ["Skipped (duplicates)", summary.skipped],
              ].map(([l, v]) => (
                <div key={l} className="rounded-md border px-3 py-2">
                  <p className="text-xs text-muted-foreground">{l}</p>
                  <p className="text-lg font-semibold tabular">{v}</p>
                </div>
              ))}
            </div>
            {summary.failed.length ? (
              <FormMessage type="error">
                {summary.failed.length} row(s) failed:
                <ul className="mt-1 max-h-48 list-disc overflow-y-auto pl-5 text-xs">
                  {summary.failed.slice(0, 100).map((f) => (
                    <li key={f.row}>
                      Row {f.row}: {f.error}
                    </li>
                  ))}
                </ul>
              </FormMessage>
            ) : null}
            <div className="flex gap-2">
              <Button asChild>
                <Link href="/leads">View leads</Link>
              </Button>
              <Button variant="outline" onClick={() => { setSummary(null); setRows([]); setHeaders([]); setFileName(null); }}>
                Import another file
              </Button>
            </div>
          </div>
        </SectionCard>
      ) : (
        <>
          <SectionCard title="1. Upload CSV" description="The first row must contain column headers. UTF-8 encoding recommended.">
            <label className="flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground hover:bg-accent/40">
              {fileName ? <FileSpreadsheetIcon className="size-6" /> : <UploadIcon className="size-6" />}
              <span className="font-medium text-foreground">{fileName ?? "Choose a CSV file"}</span>
              {fileName ? <span>{rows.length.toLocaleString()} rows detected</span> : <span>or drop it here</span>}
              <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => onFile(e.target.files?.[0])} />
            </label>
            {error ? <FormMessage type="error" className="mt-3">{error}</FormMessage> : null}
          </SectionCard>

          {headers.length ? (
            <SectionCard title="2. Map columns" description="Unmapped columns are ignored.">
              <div className="-mx-4 -my-4 overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="pl-4">CSV column</TableHead>
                      <TableHead>Sample</TableHead>
                      <TableHead className="pr-4">Import as</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {headers.map((h) => (
                      <TableRow key={h}>
                        <TableCell className="pl-4 font-medium">{h}</TableCell>
                        <TableCell className="max-w-64 truncate text-muted-foreground">{rows.find((r) => r[h])?.[h] ?? ""}</TableCell>
                        <TableCell className="pr-4">
                          <NativeSelect aria-label={`Map ${h}`} value={mapping[h] ?? ""} onChange={(e) => setMapping((m) => ({ ...m, [h]: e.target.value }))} className="w-60">
                            <option value="">Don&apos;t import</option>
                            {fields.map((f) => (
                              <option key={f.key} value={f.key} disabled={mappedTargets.includes(f.key) && mapping[h] !== f.key}>
                                {f.label}
                              </option>
                            ))}
                          </NativeSelect>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </SectionCard>
          ) : null}

          {headers.length ? (
            <SectionCard
              title="3. Options"
              footer={
                <Button
                  disabled={pending || !hasName}
                  onClick={() =>
                    run(
                      () =>
                        importLeadsAction({
                          rows,
                          mapping,
                          duplicateStrategy: dupStrategy,
                          ownerId: canAssign ? (owner === "auto" ? undefined : owner || null) : undefined,
                          sourceId: sourceId || null,
                          tagIds,
                        }),
                      {
                        onSuccess: (s) => {
                          setSummary(s);
                          router.refresh();
                        },
                      },
                    )
                  }
                >
                  {pending ? <Spinner /> : null}
                  {pending ? `Importing ${rows.length.toLocaleString()} rows…` : `Import ${rows.length.toLocaleString()} leads`}
                </Button>
              }
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="dup">When a lead with the same email or phone exists</Label>
                  <NativeSelect id="dup" value={dupStrategy} onChange={(e) => setDupStrategy(e.target.value)}>
                    <option value="skip">Skip the row</option>
                    <option value="update">Update the existing lead</option>
                    <option value="create">Create anyway (flagged as duplicate)</option>
                  </NativeSelect>
                </div>
                {canAssign ? (
                  <div className="grid gap-1.5">
                    <Label htmlFor="owner">Assign imported leads</Label>
                    <UserSelect id="owner" users={users} includeAuto value={owner} onChange={setOwner} />
                  </div>
                ) : null}
                <div className="grid gap-1.5">
                  <Label htmlFor="source">Default source</Label>
                  <NativeSelect id="source" value={sourceId} onChange={(e) => setSourceId(e.target.value)}>
                    <option value="">Import</option>
                    {sources.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
                <div className="grid gap-1.5">
                  <Label>Tag every imported lead</Label>
                  <TagPicker tags={tags} value={tagIds} onChange={setTagIds} />
                </div>
              </div>
              {!hasName ? <FormMessage type="info" className="mt-3">Map at least a first name, full name or email column.</FormMessage> : null}
            </SectionCard>
          ) : null}
        </>
      )}
    </div>
  );
}
