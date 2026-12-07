import { formatValue } from "@/server/reports/format";
import type { ReportTable as TableSpec } from "@/server/reports/types";
import { cn } from "@/lib/utils";

/** Accessible data table for a report section (also the exact-number twin of its chart). */
export function ReportTable({ table, caption, currency }: { table: TableSpec; caption: string; currency: string }) {
  const numeric = (format: string) => format !== "text";
  // Long tables scroll inside the card (sticky header) so the page stays scannable; every row stays reachable.
  const scroll = table.rows.length > 12;
  return (
    <div className={cn("overflow-x-auto", scroll && "max-h-96 overflow-y-auto border-b")} tabIndex={0} role="region" aria-label={`${caption} table${scroll ? ` (${table.rows.length} rows, scrollable)` : ""}`}>
      <table className="w-full text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className={cn("text-xs text-muted-foreground", scroll && "sticky top-0 z-10")}>
          <tr className={cn("border-y", scroll ? "bg-muted" : "bg-muted/40")}>
            {table.columns.map((c, i) => (
              <th key={c.key} scope="col" className={cn("px-3 py-2 font-medium whitespace-nowrap", numeric(c.format) ? "text-right" : "text-left", i === 0 && "min-w-36 pl-4", i === table.columns.length - 1 && "pr-4")}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.length === 0 ? (
            <tr>
              <td colSpan={table.columns.length} className="px-4 py-6 text-center text-muted-foreground">
                {table.emptyText}
              </td>
            </tr>
          ) : (
            table.rows.map((row, r) => (
              <tr key={r} className="border-b last:border-0">
                {table.columns.map((c, i) => {
                  const Cell = i === 0 ? "th" : "td";
                  return (
                    <Cell
                      key={c.key}
                      scope={i === 0 ? "row" : undefined}
                      className={cn(
                        "px-3 py-2",
                        numeric(c.format) ? "text-right whitespace-nowrap tabular" : "text-left",
                        i === 0 && "pl-4 font-medium",
                        i === table.columns.length - 1 && "pr-4",
                        c.format === "text" && i > 0 && "text-muted-foreground",
                      )}
                    >
                      {formatValue(row[c.key], c.format, currency)}
                    </Cell>
                  );
                })}
              </tr>
            ))
          )}
        </tbody>
        {table.total && table.rows.length ? (
          <tfoot className={cn(scroll && "sticky bottom-0 bg-card")}>
            <tr className="border-t-2 font-semibold">
              {table.columns.map((c, i) => {
                const Cell = i === 0 ? "th" : "td";
                return (
                  <Cell key={c.key} scope={i === 0 ? "row" : undefined} className={cn("px-3 py-2", numeric(c.format) ? "text-right whitespace-nowrap tabular" : "text-left", i === 0 && "pl-4", i === table.columns.length - 1 && "pr-4")}>
                    {table.total![c.key] === undefined || table.total![c.key] === "" ? "" : formatValue(table.total![c.key], c.format, currency)}
                  </Cell>
                );
              })}
            </tr>
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}
