import Link from "next/link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DealStatusBadge, StageBadge } from "@/components/crm/badges";
import { formatDate, formatMoney } from "@/lib/format";

export function DealsTable({
  deals,
}: {
  deals: { id: string; title: string; value: unknown; status: string; expectedCloseDate: Date | null; stage: { name: string; color: string }; owner: { name: string } | null }[];
}) {
  if (!deals.length) return <p className="py-6 text-center text-sm text-muted-foreground">No deals yet.</p>;
  return (
    <div className="overflow-x-auto rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-4">Deal</TableHead>
            <TableHead>Stage</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="text-right">Value</TableHead>
            <TableHead className="pr-4">Close date</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {deals.map((d) => (
            <TableRow key={d.id}>
              <TableCell className="pl-4">
                <Link href={`/deals/${d.id}`} className="font-medium hover:underline">
                  {d.title}
                </Link>
                <span className="block text-xs text-muted-foreground">{d.owner?.name ?? "Unassigned"}</span>
              </TableCell>
              <TableCell>
                <StageBadge name={d.stage.name} color={d.stage.color} />
              </TableCell>
              <TableCell>
                <DealStatusBadge status={d.status} />
              </TableCell>
              <TableCell className="text-right tabular">{formatMoney(String(d.value))}</TableCell>
              <TableCell className="pr-4 text-sm text-muted-foreground">{formatDate(d.expectedCloseDate)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function PurchaseHistory({
  invoices,
  quotations,
}: {
  invoices: { id: string; number: string | null; status: string; issueDate: Date; total: unknown; balanceDue: unknown }[];
  quotations: { id: string; number: string; status: string; issueDate: Date; total: unknown }[];
}) {
  if (!invoices.length && !quotations.length) return <p className="py-6 text-center text-sm text-muted-foreground">No quotations or invoices yet.</p>;
  const rows = [
    ...invoices.map((i) => ({ id: i.id, href: `/invoices/${i.id}`, kind: "Invoice", number: i.number ?? "Draft", status: i.status, date: i.issueDate, total: Number(i.total), balance: Number(i.balanceDue) })),
    ...quotations.map((q) => ({ id: q.id, href: `/quotations/${q.id}`, kind: "Quotation", number: q.number, status: q.status, date: q.issueDate, total: Number(q.total), balance: null as number | null })),
  ].sort((a, b) => b.date.getTime() - a.date.getTime());
  return (
    <div className="overflow-x-auto rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-4">Document</TableHead>
            <TableHead>Date</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="text-right">Total</TableHead>
            <TableHead className="pr-4 text-right">Balance due</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={`${r.kind}-${r.id}`}>
              <TableCell className="pl-4">
                <Link href={r.href} className="font-medium hover:underline">
                  {r.kind} {r.number}
                </Link>
              </TableCell>
              <TableCell className="text-sm">{formatDate(r.date)}</TableCell>
              <TableCell className="text-sm capitalize">{r.status.toLowerCase().replace("_", " ")}</TableCell>
              <TableCell className="text-right tabular">{formatMoney(r.total)}</TableCell>
              <TableCell className="pr-4 text-right tabular">{r.balance === null ? "—" : formatMoney(r.balance)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
