import Link from "next/link";
import { CircleCheckIcon, TriangleAlertIcon } from "lucide-react";
import { Panel } from "@/components/crm/detail";
import { cn } from "@/lib/utils";

/**
 * Shows whether the details a GST tax invoice needs are present. Deliberately worded as a
 * completeness check – it never claims the invoice is legally compliant.
 */
export function CompliancePanel({ issues, preview, canFixSettings }: { issues: string[]; preview: boolean; canFixSettings: boolean }) {
  const ok = issues.length === 0;
  const settingsIssue = issues.some((i) => i.includes("Settings"));
  return (
    <Panel title="GST details check">
      <div className={cn("flex items-start gap-2 text-sm", ok ? "text-success" : "text-warning")} role="status">
        {ok ? <CircleCheckIcon className="mt-0.5 size-4 shrink-0" /> : <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />}
        <p className="font-medium">
          {ok
            ? "Required GST fields present"
            : preview
              ? `${issues.length} detail${issues.length === 1 ? "" : "s"} missing – it will be issued as a plain invoice, not a tax invoice`
              : `Issued as a plain invoice – ${issues.length} GST detail${issues.length === 1 ? " was" : "s were"} missing`}
        </p>
      </div>
      {ok ? (
        <p className="mt-1 text-xs text-muted-foreground">{preview ? "Checked against your current organisation settings; re-checked when you issue." : "Checked when the invoice was issued."} This is a completeness check, not legal advice.</p>
      ) : (
        <>
          <ul className="mt-2 grid list-disc gap-1 pl-5 text-sm">
            {issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
          {preview && settingsIssue && canFixSettings ? (
            <Link href="/settings/organization" className="mt-2 inline-block text-xs font-medium text-brand hover:underline">
              Open organisation settings
            </Link>
          ) : null}
        </>
      )}
    </Panel>
  );
}
