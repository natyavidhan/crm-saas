import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export function StageBadge({ name, color, className }: { name: string; color?: string | null; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-md border px-1.5 py-0.5 text-xs font-medium whitespace-nowrap", className)}>
      <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color ?? "#64748b" }} aria-hidden />
      {name}
    </span>
  );
}

export function ScoreBadge({ score, className }: { score: number; className?: string }) {
  const tone =
    score >= 70 ? "bg-success/15 text-success" : score >= 40 ? "bg-warning/15 text-warning" : "bg-muted text-muted-foreground";
  return (
    <span className={cn("inline-flex min-w-9 justify-center rounded-md px-1.5 py-0.5 text-xs font-semibold tabular", tone, className)} title="Lead score (0–100)">
      {score}
    </span>
  );
}

export function TagChips({ tags, max = 3 }: { tags: { id: string; name: string; color?: string | null }[]; max?: number }) {
  if (!tags.length) return null;
  const shown = tags.slice(0, max);
  return (
    <span className="inline-flex flex-wrap gap-1">
      {shown.map((t) => (
        <span
          key={t.id}
          className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium"
          style={{ backgroundColor: `${t.color ?? "#64748b"}22`, color: t.color ?? undefined }}
        >
          {t.name}
        </span>
      ))}
      {tags.length > max ? <span className="text-[11px] text-muted-foreground">+{tags.length - max}</span> : null}
    </span>
  );
}

const LIFECYCLE: Record<string, { label: string; className: string }> = {
  PROSPECT: { label: "Prospect", className: "bg-info/12 text-info" },
  CUSTOMER: { label: "Customer", className: "bg-success/15 text-success" },
  CHURNED: { label: "Churned", className: "bg-muted text-muted-foreground" },
};

export function LifecycleBadge({ stage }: { stage: string }) {
  const s = LIFECYCLE[stage] ?? LIFECYCLE.PROSPECT!;
  return <span className={cn("inline-flex rounded-md px-1.5 py-0.5 text-xs font-medium", s.className)}>{s.label}</span>;
}

export function DealStatusBadge({ status }: { status: string }) {
  if (status === "WON") return <Badge className="bg-success/15 text-success hover:bg-success/15">Won</Badge>;
  if (status === "LOST") return <Badge variant="destructive">Lost</Badge>;
  return <Badge variant="secondary">Open</Badge>;
}

export function LeadStatusBadge({ status }: { status: string }) {
  if (status === "CONVERTED") return <Badge className="bg-success/15 text-success hover:bg-success/15">Converted</Badge>;
  if (status === "ARCHIVED") return <Badge variant="outline">Archived</Badge>;
  return null;
}
