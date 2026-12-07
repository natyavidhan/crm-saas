import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

const QUOTATION: Record<string, { label: string; className: string }> = {
  DRAFT: { label: "Draft", className: "bg-muted text-muted-foreground" },
  SENT: { label: "Sent", className: "bg-info/12 text-info" },
  ACCEPTED: { label: "Accepted", className: "bg-success/15 text-success" },
  REJECTED: { label: "Rejected", className: "bg-destructive/10 text-destructive" },
  EXPIRED: { label: "Expired", className: "bg-warning/15 text-warning" },
  CONVERTED: { label: "Invoiced", className: "bg-brand/12 text-brand" },
};

const INVOICE: Record<string, { label: string; className: string }> = {
  DRAFT: { label: "Draft", className: "bg-muted text-muted-foreground" },
  ISSUED: { label: "Issued", className: "bg-info/12 text-info" },
  PARTIALLY_PAID: { label: "Partially paid", className: "bg-warning/15 text-warning" },
  PAID: { label: "Paid", className: "bg-success/15 text-success" },
  VOID: { label: "Void", className: "bg-destructive/10 text-destructive line-through decoration-1" },
};

export function QuotationStatusBadge({ status, className }: { status: string; className?: string }) {
  const s = QUOTATION[status] ?? QUOTATION.DRAFT!;
  return <Badge className={cn("rounded-md hover:opacity-100", s.className, className)}>{s.label}</Badge>;
}

export function InvoiceStatusBadge({ status, className }: { status: string; className?: string }) {
  const s = INVOICE[status] ?? INVOICE.DRAFT!;
  return <Badge className={cn("rounded-md", s.className, className)}>{s.label}</Badge>;
}

export function OverdueBadge({ days, className }: { days: number; className?: string }) {
  return (
    <Badge className={cn("rounded-md bg-destructive/10 text-destructive", className)} title={`${days} day${days === 1 ? "" : "s"} past the due date`}>
      Overdue{days > 0 ? ` · ${days}d` : ""}
    </Badge>
  );
}

export const QUOTATION_STATUS_OPTIONS = Object.entries(QUOTATION).map(([value, s]) => ({ value, label: s.label }));
export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  BANK_TRANSFER: "Bank transfer (NEFT/RTGS/IMPS)",
  UPI: "UPI",
  CASH: "Cash",
  CHEQUE: "Cheque",
  CARD: "Card",
  OTHER: "Other",
};
