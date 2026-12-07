/**
 * Report catalogue and the typed shape every report returns. The same `ReportData` feeds the
 * report pages, the CSV export and the PDF export, so the three can never disagree.
 * Client-safe: contains no server imports (client components import the catalogue and types).
 */

export const REPORT_KEYS = [
  "sales",
  "revenue",
  "conversion",
  "marketing",
  "employees",
  "acquisition",
  "retention",
  "lead-sources",
  "automation",
  "forecast",
  "follow-up",
] as const;
export type ReportKey = (typeof REPORT_KEYS)[number];

export function isReportKey(value: string): value is ReportKey {
  return (REPORT_KEYS as readonly string[]).includes(value);
}

/** Filters a report page offers (besides the date range, which every report has). */
export type ReportFilterKind = "owner" | "pipeline" | "source" | "channel";

export type RangePresetKey = "7d" | "30d" | "90d" | "mtd" | "qtd" | "ytd" | "12m" | "custom";

export interface ReportMeta {
  key: ReportKey;
  title: string;
  /** One-line description for the landing page card. */
  description: string;
  group: "Sales" | "Revenue & customers" | "Marketing" | "Team & operations";
  filters: ReportFilterKind[];
  /** Range preset used when the URL has none. */
  defaultRange: RangePresetKey;
  /** What the date range means for this report (shown next to the filters). */
  rangeHint: string;
}

export const REPORTS: Record<ReportKey, ReportMeta> = {
  sales: {
    key: "sales",
    title: "Sales",
    description: "Deals won by period, owner and pipeline, average deal size, sales cycle, win rate and lost-deal reasons.",
    group: "Sales",
    filters: ["owner", "pipeline"],
    defaultRange: "30d",
    rangeHint: "Deals won or lost in the period",
  },
  forecast: {
    key: "forecast",
    title: "Forecasting",
    description: "Projected, probability-weighted open pipeline by expected close month for the next 6 months.",
    group: "Sales",
    filters: ["owner", "pipeline"],
    defaultRange: "90d",
    rangeHint: "Period used for the historical win rate",
  },
  conversion: {
    key: "conversion",
    title: "Conversion",
    description: "Lead funnel by stage, stage-to-stage conversion and lead-to-customer conversion by source, owner and period.",
    group: "Sales",
    filters: ["owner", "source"],
    defaultRange: "90d",
    rangeHint: "Leads created in the period",
  },
  "lead-sources": {
    key: "lead-sources",
    title: "Lead sources",
    description: "Lead volume, conversion rate and won revenue for every lead source.",
    group: "Marketing",
    filters: ["owner"],
    defaultRange: "90d",
    rangeHint: "Leads created / deals won in the period",
  },
  marketing: {
    key: "marketing",
    title: "Marketing",
    description: "Campaign delivery and engagement, form submissions and their conversion, and UTM campaign/source performance.",
    group: "Marketing",
    filters: ["owner", "channel"],
    defaultRange: "90d",
    rangeHint: "Recipients enrolled, submissions and leads in the period",
  },
  acquisition: {
    key: "acquisition",
    title: "Customer acquisition",
    description: "New leads and new customers over time, by source and channel.",
    group: "Marketing",
    filters: ["owner", "source"],
    defaultRange: "90d",
    rangeHint: "Leads created / customers gained in the period",
  },
  revenue: {
    key: "revenue",
    title: "Revenue",
    description: "Invoiced vs collected by month, outstanding and overdue aging, GST per month and top customers.",
    group: "Revenue & customers",
    filters: ["owner"],
    defaultRange: "ytd",
    rangeHint: "Invoices issued and payments received in the period",
  },
  retention: {
    key: "retention",
    title: "Retention",
    description: "Repeat-purchase rate, churned contacts and monthly customer cohorts with later payments.",
    group: "Revenue & customers",
    filters: ["owner"],
    defaultRange: "12m",
    rangeHint: "Customers gained / invoices issued in the period",
  },
  employees: {
    key: "employees",
    title: "Employee performance",
    description: "Per member: leads assigned and converted, deals won, tasks completed and overdue, activities and response time.",
    group: "Team & operations",
    filters: ["owner"],
    defaultRange: "30d",
    rangeHint: "Assignments, conversions, wins, tasks and activities in the period",
  },
  "follow-up": {
    key: "follow-up",
    title: "Follow-up effectiveness",
    description: "Follow-ups completed on time, late or overdue, time to first follow-up and its effect on conversion.",
    group: "Team & operations",
    filters: ["owner", "source"],
    defaultRange: "30d",
    rangeHint: "Follow-ups due / leads created in the period",
  },
  automation: {
    key: "automation",
    title: "Automation performance",
    description: "Workflow runs by status, success rate, top errors, run time, busiest workflows and automated messages.",
    group: "Team & operations",
    filters: ["owner", "channel"],
    defaultRange: "30d",
    rangeHint: "Workflow runs and messages started in the period",
  },
};

export const REPORT_GROUPS: ReportMeta["group"][] = ["Sales", "Marketing", "Revenue & customers", "Team & operations"];

// ───────────────────────────── Report data ─────────────────────────────

/** How a number is displayed (UI/PDF) and exported (CSV header unit). */
/** `duration` values are in seconds and shown with an automatic unit (s, min, h, d). */
export type ValueFormat = "money" | "count" | "percent" | "days" | "hours" | "duration" | "decimal" | "text";

export type CellValue = string | number | null;

export interface ReportColumn {
  key: string;
  label: string;
  format: ValueFormat;
}

export interface ReportTable {
  columns: ReportColumn[];
  rows: Record<string, CellValue>[];
  /** Optional totals row (keys as in `rows`). */
  total?: Record<string, CellValue> | null;
  emptyText: string;
}

export interface ChartSeries {
  key: string;
  label: string;
}

export type ReportChart =
  /** Ranked horizontal bars (one series). */
  | { kind: "bar-list"; labelKey: string; valueKey: string; format: ValueFormat; valueLabel: string; limit?: number }
  /** Columns over an ordered x axis (time); one series, grouped series or stacked series. */
  | { kind: "columns"; xKey: string; series: ChartSeries[]; format: ValueFormat; stacked?: boolean }
  /** Ordered stage funnel: horizontal bars in stage order with share of the first step. */
  | { kind: "funnel"; labelKey: string; valueKey: string; format: ValueFormat };

export interface ReportSection {
  id: string;
  title: string;
  description?: string;
  table: ReportTable;
  chart?: ReportChart;
  /** Page layout hint. */
  width?: "full" | "half";
}

export interface ReportKpi {
  id: string;
  label: string;
  value: number | null;
  format: ValueFormat;
  hint?: string;
  /** Shown instead of the value when it is null (default "—", e.g. no basis for an average). */
  emptyText?: string;
  /** % change vs the previous period of equal length (null = nothing to compare with). */
  change?: number | null;
  /** Colours the change: true when an increase is good news. */
  upIsGood?: boolean;
}

export interface ReportCallout {
  tone: "info" | "warning";
  text: string;
}

export interface ReportData {
  key: ReportKey;
  title: string;
  organizationName: string;
  currency: string;
  /** Whose records the numbers cover. */
  scope: { kind: "organization" | "member" | "own"; label: string };
  /** Applied filters as label/value pairs (period first). */
  filters: { label: string; value: string }[];
  kpis: ReportKpi[];
  sections: ReportSection[];
  callouts: ReportCallout[];
  /** Definitions of the metrics, shown under the report and included in exports. */
  notes: string[];
  generatedAt: string;
  /** True when the report found no underlying records for the filters. */
  empty: boolean;
}
