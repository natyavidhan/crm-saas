import { cn } from "@/lib/utils";

export function FormStatusBadge({ status, className }: { status: string; className?: string }) {
  const active = status === "ACTIVE";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs font-medium whitespace-nowrap",
        active ? "bg-success/15 text-success" : "bg-muted text-muted-foreground",
        className,
      )}
    >
      <span className={cn("size-1.5 rounded-full", active ? "bg-success" : "bg-muted-foreground/60")} aria-hidden />
      {active ? "Active" : "Inactive"}
    </span>
  );
}

const SUBMISSION: Record<string, { label: string; className: string }> = {
  ACCEPTED: { label: "Accepted", className: "bg-success/15 text-success" },
  DUPLICATE: { label: "Duplicate", className: "bg-info/12 text-info" },
  SPAM: { label: "Spam", className: "bg-warning/15 text-warning" },
  REJECTED: { label: "Rejected", className: "bg-destructive/10 text-destructive" },
};

export const SUBMISSION_STATUS_LABELS: Record<string, string> = Object.fromEntries(Object.entries(SUBMISSION).map(([k, v]) => [k, v.label]));

export function SubmissionStatusBadge({ status, className }: { status: string; className?: string }) {
  const s = SUBMISSION[status] ?? { label: status, className: "bg-muted text-muted-foreground" };
  return <span className={cn("inline-flex rounded-md px-1.5 py-0.5 text-xs font-medium whitespace-nowrap", s.className, className)}>{s.label}</span>;
}
