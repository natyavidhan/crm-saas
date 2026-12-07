"use client";

import { useState } from "react";
import { FileDownIcon, FileSpreadsheetIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

/**
 * Downloads the report as CSV or PDF with the current filters. Uses fetch so errors (rate limit,
 * permission) are shown as a toast instead of navigating to a JSON error page.
 */
export function ExportButtons({ reportKey, query }: { reportKey: string; query: string }) {
  const [busy, setBusy] = useState<"csv" | "pdf" | null>(null);

  async function download(kind: "csv" | "pdf") {
    setBusy(kind);
    try {
      const qs = new URLSearchParams(query);
      qs.set("format", kind);
      const res = await fetch(`/api/reports/${reportKey}?${qs.toString()}`, { headers: { Accept: kind === "csv" ? "text/csv" : "application/pdf" } });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `Download failed (HTTP ${res.status}).`);
      }
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? `${reportKey}-report.${kind}`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      toast.success(`${kind.toUpperCase()} downloaded`, { description: name });
    } catch (error) {
      toast.error(`Could not download the ${kind.toUpperCase()}`, { description: (error as Error).message });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" onClick={() => download("csv")} disabled={busy !== null} aria-busy={busy === "csv"}>
        {busy === "csv" ? <Spinner /> : <FileSpreadsheetIcon aria-hidden />}
        Download CSV
      </Button>
      <Button variant="outline" size="sm" onClick={() => download("pdf")} disabled={busy !== null} aria-busy={busy === "pdf"}>
        {busy === "pdf" ? <Spinner /> : <FileDownIcon aria-hidden />}
        Download PDF
      </Button>
    </div>
  );
}
