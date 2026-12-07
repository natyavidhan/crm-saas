import Papa from "papaparse";
import { format } from "date-fns";
import { csvHeader, csvValue } from "./format";
import type { ReportData, ValueFormat } from "./types";

function unit(f: ValueFormat, currency: string): string {
  switch (f) {
    case "money":
      return currency;
    case "percent":
      return "%";
    case "days":
      return "days";
    case "hours":
      return "hours";
    case "duration":
      return "seconds";
    case "count":
      return "count";
    default:
      return "";
  }
}

/**
 * One CSV file per report: a header block (report, organisation, filters, generation time), the KPI
 * summary, then every table with its own header row, separated by blank lines. Numbers are raw
 * (units in the headers); text cells are formula-escaped. Prefixed with a UTF-8 BOM for Excel.
 */
export function reportToCsv(data: ReportData, timeZone: string): string {
  const rows: (string | number)[][] = [];
  rows.push([data.title]);
  rows.push(["Organisation", data.organizationName]);
  for (const f of data.filters) rows.push([f.label, f.value]);
  rows.push(["Generated at", `${format(new Date(data.generatedAt), "yyyy-MM-dd HH:mm")} (${timeZone})`]);
  for (const c of data.callouts) rows.push([c.tone === "warning" ? "Warning" : "Note", c.text]);
  rows.push([]);

  rows.push(["Summary"]);
  rows.push(["Metric", "Value", "Unit", "Detail"]);
  for (const k of data.kpis) rows.push([k.label, k.value === null ? (k.emptyText ?? "") : csvValue(k.value, k.format), unit(k.format, data.currency), k.hint ?? ""]);
  rows.push([]);

  for (const s of data.sections) {
    rows.push([s.title]);
    if (s.description) rows.push([s.description]);
    const cols = s.table.columns;
    rows.push(cols.map((c) => csvHeader(c, data.currency)));
    if (!s.table.rows.length) rows.push([s.table.emptyText]);
    for (const r of s.table.rows) rows.push(cols.map((c) => csvValue(r[c.key], c.format)));
    if (s.table.total && s.table.rows.length) rows.push(cols.map((c) => csvValue(s.table.total![c.key], c.format)));
    rows.push([]);
  }

  if (data.notes.length) {
    rows.push(["Definitions"]);
    for (const n of data.notes) rows.push([n]);
  }
  return `﻿${Papa.unparse(rows, { escapeFormulae: true, newline: "\r\n" })}`;
}
