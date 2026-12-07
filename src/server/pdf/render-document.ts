/**
 * Renders a quotation / invoice print model to an A4 PDF with pdfkit's built-in Helvetica.
 * Only WinAnsi characters can be drawn with the built-in fonts, so text is sanitised first.
 */
import PDFDocument from "pdfkit";
import * as pdfkitModule from "pdfkit";
import Helvetica from "pdfkit/standard-fonts/Helvetica";
import HelveticaBold from "pdfkit/standard-fonts/HelveticaBold";
import type { PdfDocumentModel, PdfItemRow } from "./document-model";

// Register the two fonts we use explicitly (static imports), so rendering does not depend on
// pdfkit finding its font files at runtime – e.g. in a traced standalone build or a bundled worker.
type RegisterFonts = (...fonts: unknown[]) => void;
const registerStdFonts =
  (pdfkitModule as unknown as { registerStdFonts?: RegisterFonts }).registerStdFonts ?? (PDFDocument as unknown as { registerStdFonts?: RegisterFonts }).registerStdFonts;
registerStdFonts?.(Helvetica, HelveticaBold);

const PAGE = { width: 595.28, height: 841.89 };
const MARGIN = { top: 40, bottom: 54, left: 36, right: 36 };
const CONTENT_W = PAGE.width - MARGIN.left - MARGIN.right;
const BOTTOM_LIMIT = PAGE.height - MARGIN.bottom;

const C = {
  text: "#111827",
  muted: "#6b7280",
  border: "#d1d5db",
  head: "#f3f4f6",
  warnFill: "#fef3c7",
  warnBorder: "#f59e0b",
  warnText: "#78350f",
  infoFill: "#eff6ff",
  infoBorder: "#93c5fd",
  infoText: "#1e3a8a",
};

const WIN_ANSI_EXTRA = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");

/** Replaces characters the standard PDF fonts cannot draw. */
export function pdfSafe(value: string | null | undefined): string {
  if (!value) return "";
  const text = value
    .replace(/₹/g, "Rs.")
    .replace(/→/g, ">")
    .replace(/←/g, "<")
    .replace(/[≥]/g, ">=")
    .replace(/[≤]/g, "<=")
    .replace(/\t/g, " ");
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (ch === "\n" || (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || WIN_ANSI_EXTRA.has(ch)) {
      out += ch;
      continue;
    }
    const base = ch.normalize("NFKD").replace(/[̀-ͯ]/g, "");
    out += base && [...base].every((c) => c.codePointAt(0)! <= 0x7e) ? base : "?";
  }
  return out;
}

type Doc = PDFKit.PDFDocument;

function font(doc: Doc, weight: "regular" | "bold", size: number, color = C.text) {
  doc.font(weight === "bold" ? "Helvetica-Bold" : "Helvetica").fontSize(size).fillColor(color);
}

interface Column {
  key: keyof PdfItemRow | "qty";
  label: string;
  width: number;
  align: "left" | "right";
  sub?: keyof PdfItemRow;
}

function columns(model: PdfDocumentModel): Column[] {
  const cols: Column[] = [
    { key: "index", label: "#", width: 22, align: "left" },
    { key: "description", label: "Description", width: 0, align: "left" },
    { key: "hsnSac", label: "HSN/SAC", width: 50, align: "left" },
    { key: "qty", label: "Qty", width: 40, align: "right", sub: "unit" },
    { key: "rate", label: "Rate", width: 56, align: "right" },
  ];
  if (model.showDiscount) cols.push({ key: "discount", label: "Disc.", width: 30, align: "right" });
  cols.push({ key: "taxable", label: "Taxable value", width: 62, align: "right" });
  if (model.taxColumns === "CGST_SGST") {
    cols.push({ key: "cgst", label: "CGST", width: 50, align: "right", sub: "cgstRate" });
    cols.push({ key: "sgst", label: "SGST", width: 50, align: "right", sub: "sgstRate" });
  } else {
    cols.push({ key: "igst", label: "IGST", width: 58, align: "right", sub: "igstRate" });
  }
  if (model.showOtherTax) cols.push({ key: "other", label: "Other tax", width: 46, align: "right", sub: "otherRate" });
  cols.push({ key: "total", label: "Amount", width: 64, align: "right" });
  const fixed = cols.reduce((s, c) => s + c.width, 0);
  cols.find((c) => c.key === "description")!.width = Math.max(80, CONTENT_W - fixed);
  return cols;
}

const PAD = 4;

function drawTableHeader(doc: Doc, cols: Column[], y: number): number {
  const h = 22;
  doc.rect(MARGIN.left, y, CONTENT_W, h).fill(C.head);
  let x = MARGIN.left;
  font(doc, "bold", 7.5, C.text);
  for (const c of cols) {
    doc.text(c.label, x + PAD, y + 7, { width: c.width - PAD * 2, align: c.align, lineBreak: false });
    x += c.width;
  }
  doc.moveTo(MARGIN.left, y + h).lineTo(MARGIN.left + CONTENT_W, y + h).lineWidth(0.6).strokeColor(C.border).stroke();
  return y + h;
}

function cellText(row: PdfItemRow, c: Column): string {
  if (c.key === "qty") return row.quantity;
  return String(row[c.key as keyof PdfItemRow] ?? "");
}

function rowHeight(doc: Doc, cols: Column[], row: PdfItemRow): number {
  font(doc, "regular", 8);
  const desc = cols.find((c) => c.key === "description")!;
  const descH = doc.heightOfString(pdfSafe(row.description), { width: desc.width - PAD * 2 });
  const subLines = cols.some((c) => c.sub && row[c.sub]) ? 2 : 1;
  return Math.max(descH, subLines * 10) + PAD * 2 + 2;
}

function drawRow(doc: Doc, cols: Column[], row: PdfItemRow, y: number, h: number) {
  let x = MARGIN.left;
  for (const c of cols) {
    const w = c.width - PAD * 2;
    font(doc, "regular", 8);
    doc.text(pdfSafe(cellText(row, c)), x + PAD, y + PAD + 1, { width: w, align: c.align, lineBreak: c.key === "description" });
    if (c.sub && row[c.sub]) {
      font(doc, "regular", 6.5, C.muted);
      doc.text(pdfSafe(String(row[c.sub])), x + PAD, y + PAD + 11, { width: w, align: c.align, lineBreak: false });
    }
    x += c.width;
  }
  doc.moveTo(MARGIN.left, y + h).lineTo(MARGIN.left + CONTENT_W, y + h).lineWidth(0.4).strokeColor(C.border).stroke();
}

function ensureSpace(doc: Doc, y: number, needed: number): number {
  if (y + needed <= BOTTOM_LIMIT) return y;
  doc.addPage();
  return MARGIN.top;
}

function drawNotice(doc: Doc, notice: { tone: "warning" | "info"; text: string }, y: number): number {
  const fill = notice.tone === "warning" ? C.warnFill : C.infoFill;
  const border = notice.tone === "warning" ? C.warnBorder : C.infoBorder;
  const color = notice.tone === "warning" ? C.warnText : C.infoText;
  font(doc, "regular", 8, color);
  const text = pdfSafe(notice.text);
  const h = doc.heightOfString(text, { width: CONTENT_W - 16 }) + 12;
  y = ensureSpace(doc, y, h + 6);
  doc.rect(MARGIN.left, y, CONTENT_W, h).fillAndStroke(fill, border);
  font(doc, "regular", 8, color);
  doc.text(text, MARGIN.left + 8, y + 6, { width: CONTENT_W - 16 });
  return y + h + 8;
}

function drawParty(doc: Doc, x: number, y: number, width: number, heading: string | null, name: string, lines: string[], nameSize: number): number {
  let cy = y;
  if (heading) {
    font(doc, "bold", 7, C.muted);
    doc.text(pdfSafe(heading.toUpperCase()), x, cy, { width, characterSpacing: 0.5 });
    cy = doc.y + 2;
  }
  font(doc, "bold", nameSize);
  doc.text(pdfSafe(name), x, cy, { width });
  cy = doc.y + 2;
  font(doc, "regular", 8, "#374151");
  for (const line of lines) {
    doc.text(pdfSafe(line), x, cy, { width });
    cy = doc.y + 1;
  }
  return cy;
}

function drawMeta(doc: Doc, x: number, y: number, width: number, meta: { label: string; value: string }[]): number {
  let cy = y;
  const labelW = 78;
  for (const m of meta) {
    font(doc, "regular", 8, C.muted);
    doc.text(pdfSafe(m.label), x, cy, { width: labelW });
    font(doc, "bold", 8);
    doc.text(pdfSafe(m.value), x + labelW, cy, { width: width - labelW, align: "right" });
    cy = Math.max(doc.y, cy + 11) + 2;
  }
  return cy;
}

function drawWatermarkAndFooter(doc: Doc, model: PdfDocumentModel) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    if (model.watermark) {
      doc.save();
      doc.rotate(-35, { origin: [PAGE.width / 2, PAGE.height / 2] });
      doc.font("Helvetica-Bold").fontSize(120).fillColor(model.watermark === "VOID" ? "#dc2626" : "#9ca3af").fillOpacity(0.12);
      doc.text(model.watermark, 0, PAGE.height / 2 - 60, { width: PAGE.width, align: "center", lineBreak: false });
      doc.restore();
      doc.fillOpacity(1);
    }
    const fy = PAGE.height - 34;
    doc.moveTo(MARGIN.left, fy - 6).lineTo(MARGIN.left + CONTENT_W, fy - 6).lineWidth(0.4).strokeColor(C.border).stroke();
    font(doc, "regular", 7, C.muted);
    doc.text(pdfSafe(`${model.title} ${model.number}  -  ${model.footer}`), MARGIN.left, fy, { width: CONTENT_W - 80, lineBreak: false });
    doc.text(`Page ${i - range.start + 1} of ${range.count}`, MARGIN.left + CONTENT_W - 80, fy, { width: 80, align: "right", lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
}

export async function renderDocumentPdf(model: PdfDocumentModel, opts: { compress?: boolean } = {}): Promise<Buffer> {
  const doc = new PDFDocument({
    size: "A4",
    margins: MARGIN,
    bufferPages: true,
    compress: opts.compress ?? true,
    info: {
      Title: pdfSafe(`${model.title} ${model.number}`),
      Author: pdfSafe(model.supplier.name),
      Subject: pdfSafe(`${model.title} for ${model.customer.name}`),
      Creator: "CRM",
    },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  // Header: supplier (left), title + number (right)
  const leftW = CONTENT_W * 0.58;
  const rightX = MARGIN.left + CONTENT_W * 0.6;
  const rightW = CONTENT_W * 0.4;
  let y = MARGIN.top;
  const supplierBottom = drawParty(doc, MARGIN.left, y, leftW, null, model.supplier.name, model.supplier.lines, 13);
  font(doc, "bold", 18);
  doc.text(pdfSafe(model.title.toUpperCase()), rightX, y, { width: rightW, align: "right" });
  font(doc, "regular", 9, C.muted);
  doc.text(pdfSafe(model.number), rightX, doc.y + 2, { width: rightW, align: "right" });
  y = Math.max(supplierBottom, doc.y) + 10;
  doc.moveTo(MARGIN.left, y).lineTo(MARGIN.left + CONTENT_W, y).lineWidth(0.8).strokeColor(C.text).stroke();
  y += 10;

  // Customer (left), document details (right)
  const customerBottom = drawParty(doc, MARGIN.left, y, leftW, model.customer.heading, model.customer.name, model.customer.lines, 10);
  const metaBottom = drawMeta(doc, rightX, y, rightW, model.meta);
  y = Math.max(customerBottom, metaBottom) + 10;

  for (const notice of model.notices) y = drawNotice(doc, notice, y);

  // Items
  const cols = columns(model);
  y = ensureSpace(doc, y, 60);
  y = drawTableHeader(doc, cols, y);
  for (const row of model.items) {
    const h = rowHeight(doc, cols, row);
    if (y + h > BOTTOM_LIMIT) {
      doc.addPage();
      y = drawTableHeader(doc, cols, MARGIN.top);
    }
    drawRow(doc, cols, row, y, h);
    y += h;
  }
  y += 10;

  // Totals (right) and amount in words (left)
  const totalsH = model.totals.length * 15 + 10;
  y = ensureSpace(doc, y, Math.max(totalsH, 60));
  const totalsX = MARGIN.left + CONTENT_W - 230;
  let ty = y;
  for (const t of model.totals) {
    if (t.strong) {
      doc.moveTo(totalsX, ty - 2).lineTo(MARGIN.left + CONTENT_W, ty - 2).lineWidth(0.6).strokeColor(C.text).stroke();
      ty += 2;
    }
    font(doc, t.strong ? "bold" : "regular", t.strong ? 9.5 : 8.5, t.strong ? C.text : "#374151");
    doc.text(pdfSafe(t.label), totalsX, ty, { width: 130, lineBreak: false });
    doc.text(pdfSafe(t.value), totalsX + 130, ty, { width: 100, align: "right", lineBreak: false });
    ty += t.strong ? 16 : 14;
  }
  font(doc, "bold", 7, C.muted);
  doc.text("AMOUNT IN WORDS", MARGIN.left, y, { width: totalsX - MARGIN.left - 20, characterSpacing: 0.5 });
  font(doc, "regular", 8.5);
  doc.text(pdfSafe(model.amountInWords), MARGIN.left, doc.y + 2, { width: totalsX - MARGIN.left - 20 });
  y = Math.max(ty, doc.y) + 14;

  // Notes & terms
  for (const [label, body] of [
    ["Notes", model.notes],
    ["Terms & conditions", model.terms],
  ] as const) {
    if (!body?.trim()) continue;
    font(doc, "regular", 8, "#374151");
    const h = doc.heightOfString(pdfSafe(body), { width: CONTENT_W }) + 14;
    y = ensureSpace(doc, y, Math.min(h, 120));
    font(doc, "bold", 7, C.muted);
    doc.text(label.toUpperCase(), MARGIN.left, y, { width: CONTENT_W, characterSpacing: 0.5 });
    font(doc, "regular", 8, "#374151");
    doc.text(pdfSafe(body.trim()), MARGIN.left, doc.y + 2, { width: CONTENT_W });
    y = doc.y + 10;
  }

  // Signatory
  y = ensureSpace(doc, y + 6, 56);
  const sigX = MARGIN.left + CONTENT_W - 200;
  font(doc, "regular", 8.5);
  doc.text(pdfSafe(`For ${model.signatory}`), sigX, y, { width: 200, align: "right" });
  doc.moveTo(sigX + 60, y + 40).lineTo(sigX + 200, y + 40).lineWidth(0.4).strokeColor(C.border).stroke();
  font(doc, "regular", 7.5, C.muted);
  doc.text("Authorised signatory", sigX, y + 44, { width: 200, align: "right" });

  drawWatermarkAndFooter(doc, model);
  doc.end();
  return done;
}
