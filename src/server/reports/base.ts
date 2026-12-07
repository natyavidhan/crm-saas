import type { ReportContext } from "./filters";
import { REPORTS, type ReportCallout, type ReportData, type ReportKey, type ReportKpi, type ReportSection } from "./types";

/** Wraps a report's computed parts with the shared header information (org, scope, filters, timestamp). */
export function baseReport(
  rc: ReportContext,
  key: ReportKey,
  parts: { kpis: ReportKpi[]; sections: ReportSection[]; notes?: string[]; callouts?: ReportCallout[]; empty: boolean },
): ReportData {
  const callouts: ReportCallout[] = [...(parts.callouts ?? [])];
  if (rc.f.scope.kind === "own") {
    callouts.unshift({ tone: "info", text: "You can view your own records only: these figures cover records you own or are assigned to." });
  }
  return {
    key,
    title: `${REPORTS[key].title} report`,
    organizationName: rc.org.name,
    currency: rc.org.currency,
    scope: rc.f.scope,
    filters: rc.f.summary,
    kpis: parts.kpis,
    sections: parts.sections,
    callouts,
    notes: parts.notes ?? [],
    generatedAt: rc.now.toISOString(),
    empty: parts.empty,
  };
}
