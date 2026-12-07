/**
 * Report registry: one runner per report. Every runner receives a validated, tenant-checked
 * context (see filters.ts) and returns `ReportData`, used by the pages and both exports.
 */
import type { Ctx } from "@/server/context";
import { NotFoundError } from "@/server/errors";
import { resolveReportContext, type ReportContext } from "./filters";
import { isReportKey, type ReportData, type ReportKey } from "./types";
import { salesReport } from "./sales";
import { revenueReport } from "./revenue";
import { conversionReport } from "./conversion";
import { marketingReport } from "./marketing";
import { employeesReport } from "./employees";
import { acquisitionReport } from "./acquisition";
import { retentionReport } from "./retention";
import { leadSourcesReport } from "./lead-sources";
import { automationReport } from "./automation";
import { forecastReport } from "./forecast";
import { followUpReport } from "./follow-up";

const RUNNERS: Record<ReportKey, (rc: ReportContext) => Promise<ReportData>> = {
  sales: salesReport,
  revenue: revenueReport,
  conversion: conversionReport,
  marketing: marketingReport,
  employees: employeesReport,
  acquisition: acquisitionReport,
  retention: retentionReport,
  "lead-sources": leadSourcesReport,
  automation: automationReport,
  forecast: forecastReport,
  "follow-up": followUpReport,
};

/**
 * Computes a report for the signed-in user. Requires `reports.read.all` (organisation-wide, optional
 * member filter) or `reports.read.own` (own records only). Unknown report keys throw NotFoundError.
 */
export async function runReport(ctx: Ctx, key: string, params: Record<string, string | string[] | undefined>, now = new Date()): Promise<{ data: ReportData; rc: ReportContext }> {
  if (!isReportKey(key)) throw new NotFoundError("Report");
  const rc = await resolveReportContext(ctx, key, params, now);
  const data = await RUNNERS[key](rc);
  return { data, rc };
}
