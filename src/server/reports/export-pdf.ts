/**
 * Renders a report to a landscape A4 PDF: title, organisation, filters, generation time, KPI summary,
 * every table (header rows repeat on new pages) and the metric definitions. Fonts are the two
 * standard Helvetica faces registered by the commerce PDF module (imported, not re-registered), so
 * rendering never depends on pdfkit finding font files at runtime.
 */
import PDFDocument from "pdfkit";
import { format } from "date-fns";
import { pdfSafe } from "@/server/pdf/render-document";
import { formatValue } from "./format";
import type { CellValue, ReportColumn, ReportData, ReportTable } from "./types";

const PAGE = { width: 841.89, height: 595.28 };
const MARGIN = { top: 36, bottom: 40, left: 36, right: 36 };
const CONTENT_W = PAGE.width - MARGIN.left - MARGIN.right;
const BOTTOM = PAGE.height - MARGIN.bottom - 14; // room for the footer
const PAD = 4;
const C = { text: "#111827", muted: "#6b7280", border: "#d1d5db", head: "#f3f4f6", infoFill: "#eff6ff", infoBorder: "#93c5fd", infoText: "#1e3a8a", warnFill: "#fef3c7", warnBorder: "#f59e0b", warnText: "#78350f" };

type Doc = PDFKit.PDFDocument;

/** Text safe for the standard fonts (₹ has no glyph in Helvetica). */
export function pdfText(value: string): string {
  return pdfSafe(value.replace(/₹/g, "Rs. "));
}

function font(doc: Doc, weight: "regular" | "bold", size: number, color = C.text) {
  doc.font(weight === "bold" ? "Helvetica-Bold" : "Helvetica").fontSize(size).fillColor(color);
}

/** Truncates `text` with an ellipsis so it fits `width` at the current font. */
function fit(doc: Doc, text: string, width: number): string {
  if (doc.widthOfString(text) <= width) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (doc.widthOfString(`${text.slice(0, mid)}…`) <= width) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, lo).trimEnd()}…`;
}

function ensure(doc: Doc, y: number, needed: number): number {
  if (y + needed <= BOTTOM) return y;
  doc.addPage();
  return MARGIN.top;
}

function cell(value: CellValue | undefined, col: ReportColumn, currency: string): string {
  return pdfText(formatValue(value ?? null, col.format, currency));
}

/** Column widths: natural content widths, scaled to the content width; text columns absorb shrinking first. */
function columnWidths(doc: Doc, table: ReportTable, currency: string): number[] {
  const natural = table.columns.map((col) => {
    font(doc, "bold", 7.5);
    const words = col.label.split(/\s+/).map((w) => doc.widthOfString(pdfText(w)));
    const header = Math.max(...words, doc.widthOfString(pdfText(col.label)) / 2);
    font(doc, "regular", 8);
    let content = 0;
    for (const r of [...table.rows.slice(0, 300), ...(table.total ? [table.total] : [])]) content = Math.max(content, doc.widthOfString(cell(r[col.key], col, currency)));
    return Math.max(header, content) + PAD * 2 + 2;
  });
  const total = natural.reduce((s, w) => s + w, 0);
  if (total <= CONTENT_W) return natural.map((w) => (w / total) * CONTENT_W);
  const isText = table.columns.map((c) => c.format === "text");
  const fixed = natural.reduce((s, w, i) => s + (isText[i] ? 0 : w), 0);
  const textNatural = natural.reduce((s, w, i) => s + (isText[i] ? w : 0), 0);
  const textAvailable = CONTENT_W - fixed;
  if (textNatural > 0 && textAvailable >= 70 * isText.filter(Boolean).length) {
    return natural.map((w, i) => (isText[i] ? (w / textNatural) * textAvailable : w));
  }
  return natural.map((w) => (w / total) * CONTENT_W);
}

function drawHeaderRow(doc: Doc, cols: ReportColumn[], widths: number[], y: number): number {
  font(doc, "bold", 7.5);
  const heights = cols.map((c, i) => doc.heightOfString(pdfText(c.label), { width: widths[i]! - PAD * 2 }));
  const h = Math.max(...heights) + PAD * 2;
  doc.rect(MARGIN.left, y, CONTENT_W, h).fill(C.head);
  let x = MARGIN.left;
  font(doc, "bold", 7.5);
  cols.forEach((c, i) => {
    doc.text(pdfText(c.label), x + PAD, y + PAD, { width: widths[i]! - PAD * 2, align: c.format === "text" ? "left" : "right" });
    x += widths[i]!;
  });
  doc.moveTo(MARGIN.left, y + h).lineTo(MARGIN.left + CONTENT_W, y + h).lineWidth(0.6).strokeColor(C.border).stroke();
  return y + h;
}

function drawRow(doc: Doc, cols: ReportColumn[], widths: number[], row: Record<string, CellValue>, y: number, currency: string, bold = false): number {
  const h = 15;
  let x = MARGIN.left;
  font(doc, bold ? "bold" : "regular", 8);
  cols.forEach((c, i) => {
    const w = widths[i]! - PAD * 2;
    doc.text(fit(doc, cell(row[c.key], c, currency), w), x + PAD, y + 4, { width: w, align: c.format === "text" ? "left" : "right", lineBreak: false });
    x += widths[i]!;
  });
  if (bold) doc.moveTo(MARGIN.left, y).lineTo(MARGIN.left + CONTENT_W, y).lineWidth(0.8).strokeColor(C.text).stroke();
  doc.moveTo(MARGIN.left, y + h).lineTo(MARGIN.left + CONTENT_W, y + h).lineWidth(0.3).strokeColor(C.border).stroke();
  return y + h;
}

function drawTable(doc: Doc, title: string, table: ReportTable, y: number, currency: string): number {
  if (!table.rows.length) {
    font(doc, "regular", 8.5, C.muted);
    doc.text(pdfText(table.emptyText), MARGIN.left, y, { width: CONTENT_W });
    return doc.y + 4;
  }
  const widths = columnWidths(doc, table, currency);
  y = drawHeaderRow(doc, table.columns, widths, y);
  const rows = [...table.rows.map((r) => ({ r, bold: false })), ...(table.total ? [{ r: table.total, bold: true }] : [])];
  for (const { r, bold } of rows) {
    if (y + 15 > BOTTOM) {
      doc.addPage();
      font(doc, "bold", 8, C.muted);
      doc.text(pdfText(`${title} (continued)`), MARGIN.left, MARGIN.top, { width: CONTENT_W });
      y = drawHeaderRow(doc, table.columns, widths, doc.y + 4);
    }
    y = drawRow(doc, table.columns, widths, r, y, currency, bold);
  }
  return y;
}

function drawCallout(doc: Doc, tone: "info" | "warning", text: string, y: number): number {
  const [fill, border, color] = tone === "warning" ? [C.warnFill, C.warnBorder, C.warnText] : [C.infoFill, C.infoBorder, C.infoText];
  font(doc, "regular", 8, color);
  const h = doc.heightOfString(pdfText(text), { width: CONTENT_W - 16 }) + 12;
  y = ensure(doc, y, h + 6);
  doc.rect(MARGIN.left, y, CONTENT_W, h).fillAndStroke(fill, border);
  font(doc, "regular", 8, color);
  doc.text(pdfText(text), MARGIN.left + 8, y + 6, { width: CONTENT_W - 16 });
  return y + h + 8;
}

function drawKpis(doc: Doc, data: ReportData, y: number): number {
  const perRow = Math.min(6, Math.max(3, data.kpis.length));
  const gap = 8;
  const w = (CONTENT_W - gap * (perRow - 1)) / perRow;
  const h = 58;
  data.kpis.forEach((k, i) => {
    const col = i % perRow;
    if (col === 0 && i > 0) y += h + gap;
    if (col === 0) y = ensure(doc, y, h);
    const x = MARGIN.left + col * (w + gap);
    doc.rect(x, y, w, h).lineWidth(0.6).strokeColor(C.border).stroke();
    font(doc, "regular", 7.5, C.muted);
    doc.text(fit(doc, pdfText(k.label), w - 12), x + 6, y + 6, { width: w - 12, lineBreak: false });
    font(doc, "bold", 13);
    const value = k.value === null ? (k.emptyText ?? "-") : formatValue(k.value, k.format, data.currency);
    doc.text(fit(doc, pdfText(value), w - 12), x + 6, y + 18, { width: w - 12, lineBreak: false });
    const change = k.change === undefined ? "" : k.change === null ? "no earlier data" : `${k.change > 0 ? "+" : ""}${k.change.toFixed(1)}% vs previous period`;
    font(doc, "regular", 6.5, C.muted);
    const hint = [change, k.hint].filter(Boolean).join(" · ");
    if (hint) doc.text(pdfText(hint), x + 6, y + 36, { width: w - 12, height: 18, ellipsis: true });
  });
  return y + h + 12;
}

function drawFooters(doc: Doc, data: ReportData) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const fy = PAGE.height - MARGIN.bottom + 8;
    doc.moveTo(MARGIN.left, fy - 5).lineTo(MARGIN.left + CONTENT_W, fy - 5).lineWidth(0.4).strokeColor(C.border).stroke();
    font(doc, "regular", 7, C.muted);
    doc.text(pdfText(`${data.title} - ${data.organizationName}`), MARGIN.left, fy, { width: CONTENT_W - 90, lineBreak: false });
    doc.text(`Page ${i - range.start + 1} of ${range.count}`, MARGIN.left + CONTENT_W - 90, fy, { width: 90, align: "right", lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
}

export async function reportToPdf(data: ReportData, timeZone: string): Promise<Buffer> {
  const doc = new PDFDocument({
    size: "A4",
    layout: "landscape",
    margins: MARGIN,
    bufferPages: true,
    info: { Title: pdfText(data.title), Author: pdfText(data.organizationName), Subject: pdfText(`${data.title} - ${data.filters[0]?.value ?? ""}`), Creator: "CRM reports" },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  // Title block
  let y = MARGIN.top;
  font(doc, "bold", 17);
  doc.text(pdfText(data.title), MARGIN.left, y, { width: CONTENT_W * 0.65 });
  font(doc, "regular", 10, C.muted);
  doc.text(pdfText(data.organizationName), MARGIN.left, doc.y + 2, { width: CONTENT_W * 0.65 });
  const leftBottom = doc.y;
  font(doc, "regular", 8, C.muted);
  doc.text(pdfText(`Generated ${format(new Date(data.generatedAt), "d MMM yyyy, HH:mm")} (${timeZone})`), MARGIN.left + CONTENT_W * 0.6, y + 4, { width: CONTENT_W * 0.4, align: "right" });
  y = Math.max(leftBottom, doc.y) + 8;
  doc.moveTo(MARGIN.left, y).lineTo(MARGIN.left + CONTENT_W, y).lineWidth(0.8).strokeColor(C.text).stroke();
  y += 8;

  // Filters
  for (const f of data.filters) {
    font(doc, "bold", 8.5);
    doc.text(pdfText(`${f.label}: `), MARGIN.left, y, { continued: true });
    font(doc, "regular", 8.5);
    doc.text(pdfText(f.value), { width: CONTENT_W });
    y = doc.y + 2;
  }
  y += 6;
  for (const c of data.callouts) y = drawCallout(doc, c.tone, c.text, y);

  // KPI summary
  font(doc, "bold", 11);
  y = ensure(doc, y, 80);
  doc.text("Summary", MARGIN.left, y);
  y = drawKpis(doc, data, doc.y + 4);

  // Sections
  for (const s of data.sections) {
    // Keep a section on one page when it fits on one; otherwise start it with room for a few rows.
    const tableH = s.table.rows.length ? 24 + (s.table.rows.length + (s.table.total ? 1 : 0)) * 15 : 16;
    const needed = 20 + (s.description ? 12 : 0) + tableH;
    y = ensure(doc, y + 6, needed <= BOTTOM - MARGIN.top ? needed : 70);
    font(doc, "bold", 11);
    doc.text(pdfText(s.title), MARGIN.left, y, { width: CONTENT_W });
    if (s.description) {
      font(doc, "regular", 8, C.muted);
      doc.text(pdfText(s.description), MARGIN.left, doc.y + 1, { width: CONTENT_W });
    }
    y = drawTable(doc, s.title, s.table, doc.y + 5, data.currency) + 8;
  }

  // Definitions
  if (data.notes.length) {
    y = ensure(doc, y + 4, 40);
    font(doc, "bold", 9);
    doc.text("Definitions", MARGIN.left, y);
    font(doc, "regular", 7.5, "#374151");
    for (const n of data.notes) {
      const h = doc.heightOfString(pdfText(n), { width: CONTENT_W - 10 });
      y = ensure(doc, doc.y + 2, h);
      doc.text(pdfText(`- ${n}`), MARGIN.left, y, { width: CONTENT_W });
    }
  }

  drawFooters(doc, data);
  doc.end();
  return done;
}
