/**
 * Demo commerce data for the demo organisation (Acme Industries, Mumbai – state 27):
 * product catalogue, quotations and GST invoices for the WON deals (issued on the win dates over
 * the last months), payments on realistic dates, a few partially paid / overdue / draft / void
 * invoices, and open quotations in various statuses.
 *
 * Amounts come from the same GST calculation the app uses (src/server/commerce/gst.ts) and numbers
 * from the same per-financial-year sequences, so everything shown in the UI is consistent.
 * Deterministic (seeded PRNG) and idempotent: re-running skips an org that already has the demo
 * catalogue. Writes rows directly (no domain events), so seeding never triggers automations.
 */
import type { PaymentMethod, Prisma } from "../src/generated/prisma/client";
import { prisma } from "../src/server/db";
import { calculateGst, lineColumns, totalColumns, type GstLineInput } from "../src/server/commerce/gst";
import { invoiceComplianceIssues } from "../src/server/commerce/compliance";
import { billingProfile, placeOfSupplyLabel, supplierDetails } from "../src/server/commerce/documents";
import { addDaysUtc, calendarDateInTimeZone, fiscalYearOf, formatInvoiceNumber, formatQuotationNumber, toDateOnly } from "../src/server/commerce/numbering";
import { formatPaiseIndian, paiseToDecimal, toPaise } from "../src/server/commerce/money";

let seed = 20261207;
function rand() {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
}
const int = (min: number, max: number) => Math.floor(rand() * (max - min + 1)) + min;
const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)]!;
const inr = (paise: number) => `₹${formatPaiseIndian(paise)}`;
/** Calendar-date arithmetic in UTC (document dates are stored as UTC midnight). */
const addDays = (date: Date, days: number) => addDaysUtc(date, days);
const subDays = (date: Date, days: number) => addDaysUtc(date, -days);
const atHour = (date: Date, hours: number) => new Date(toDateOnly(date).getTime() + hours * 3_600_000);

const CATEGORIES = [
  { name: "Machinery", description: "Compressors, pumps and power equipment" },
  { name: "Spare Parts & Consumables", description: "Service kits, bearings, belts and consumables" },
  { name: "Services", description: "Installation, maintenance contracts and training" },
  { name: "Software & Publications", description: "Monitoring licences and printed manuals" },
] as const;

type ProductDef = { sku: string; name: string; category: (typeof CATEGORIES)[number]["name"]; price: string; unit: string; hsn: string; rate: number; description?: string; active?: boolean };

const PRODUCTS: ProductDef[] = [
  { sku: "ACM-AC10", name: "Industrial Air Compressor 10 HP", category: "Machinery", price: "185000", unit: "pcs", hsn: "84148011", rate: 18, description: "Two-stage reciprocating, 500 L receiver tank" },
  { sku: "ACM-PMP3", name: "Submersible Pump 3 HP", category: "Machinery", price: "32000", unit: "pcs", hsn: "84137010", rate: 18, description: "Stainless steel, 3-phase" },
  { sku: "ACM-DG62", name: "Diesel Generator 62.5 kVA", category: "Machinery", price: "640000", unit: "pcs", hsn: "85021100", rate: 18, description: "Silent canopy, CPCB IV+ compliant" },
  { sku: "ACM-IWK", name: "Pneumatic Impact Wrench Kit", category: "Machinery", price: "14500", unit: "set", hsn: "84671900", rate: 18 },
  { sku: "ACM-SKF6205", name: "Ball Bearings SKF 6205 (pack of 10)", category: "Spare Parts & Consumables", price: "2950", unit: "pack", hsn: "84821011", rate: 18 },
  { sku: "ACM-SVC-KIT", name: "Compressor Service Kit", category: "Spare Parts & Consumables", price: "4200", unit: "kit", hsn: "84149090", rate: 18, description: "Air & oil filters, separator, 4 L compressor oil" },
  { sku: "ACM-VBELT", name: "V-Belt Set (B-section)", category: "Spare Parts & Consumables", price: "1850", unit: "set", hsn: "40103999", rate: 18 },
  { sku: "ACM-CLOTH", name: "Cotton Cleaning Waste", category: "Spare Parts & Consumables", price: "95", unit: "kg", hsn: "52029900", rate: 5 },
  { sku: "SRV-INSTALL", name: "Installation & Commissioning", category: "Services", price: "18000", unit: "job", hsn: "998732", rate: 18 },
  { sku: "SRV-AMC", name: "Annual Maintenance Contract – Compressors", category: "Services", price: "45000", unit: "year", hsn: "998717", rate: 18, description: "Quarterly preventive visits, 24×7 breakdown support" },
  { sku: "SRV-TRAIN", name: "Operator Training", category: "Services", price: "12000", unit: "day", hsn: "999293", rate: 18 },
  { sku: "SW-IOT", name: "IoT Machine Monitoring Licence", category: "Software & Publications", price: "24000", unit: "year", hsn: "997331", rate: 18, description: "Per machine, cloud dashboard and alerts" },
  { sku: "PUB-SAFETY", name: "Printed Safety Handbook", category: "Software & Publications", price: "350", unit: "copy", hsn: "49011010", rate: 0 },
  { sku: "ACM-AC5-OLD", name: "Air Compressor 5 HP (discontinued)", category: "Machinery", price: "98000", unit: "pcs", hsn: "84148011", rate: 18, active: false },
];

const STREETS = ["Plot 14, MIDC Industrial Area", "2nd Floor, Trade Centre", "Unit 7, Ambattur Industrial Estate", "B-41, Okhla Phase II", "Survey No. 88, GIDC Estate", "Plot 9, IDA Uppal", "Door 12/340, Kakkanad", "Shed 3, Bhosari MIDC", "Gala 21, Andheri Kurla Road", "Block C, Peenya 2nd Stage"];
const PINS: Record<string, string> = { Mumbai: "400093", Pune: "411026", Bengaluru: "560058", Chennai: "600058", "New Delhi": "110020", Ahmedabad: "382445", Hyderabad: "500039", Kochi: "682030" };

type Line = { productId: string | null; description: string; hsnSac: string; quantity: string; unit: string; unitPrice: string; discountPercent: string; taxRateId: string; rate: string; isGst: boolean };

function priced(lines: Line[], supplierState: string | null, customerState: string | null) {
  const calc = calculateGst({
    supplierStateCode: supplierState,
    placeOfSupplyStateCode: customerState,
    lines: lines.map<GstLineInput>((l) => ({ quantity: l.quantity, unitPrice: l.unitPrice, discountPercent: l.discountPercent, taxRate: l.rate, isGst: l.isGst })),
  });
  const rows = lines.map((l, i) => ({
    productId: l.productId,
    position: i,
    description: l.description,
    hsnSac: l.hsnSac,
    quantity: l.quantity,
    unit: l.unit,
    unitPrice: l.unitPrice,
    discountPercent: l.discountPercent,
    taxRateId: l.taxRateId,
    taxRate: l.rate,
    isGst: l.isGst,
    ...lineColumns(calc.lines[i]!),
  }));
  return { calc, rows, totals: totalColumns(calc.totals) };
}

export async function seedCommerceData(organizationId: string, users: Record<string, string>) {
  const existing = await prisma.product.findFirst({ where: { organizationId, sku: "ACM-AC10" }, select: { id: true } });
  if (existing) {
    console.info("  Commerce demo data already present – skipping");
    return;
  }
  console.info("→ Generating products, quotations, invoices and payments");
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId } });
  const supplier = supplierDetails(org);
  const today = calendarDateInTimeZone(org.timezone || "Asia/Kolkata");
  const admin = users["admin@demo.local"] ?? null;
  const manager = users["manager@demo.local"] ?? admin;
  const accounts = admin ?? manager;

  // ── Catalogue ──
  const taxRates = await prisma.taxRate.findMany({ where: { organizationId } });
  const rateFor = (r: number) => {
    const t = taxRates.find((x) => x.isGst && Number(x.rate) === r);
    if (!t) throw new Error(`Tax rate GST ${r}% missing for organisation ${organizationId}`);
    return t;
  };
  const categories = new Map<string, string>();
  for (const c of CATEGORIES) {
    const row = await prisma.productCategory.upsert({
      where: { organizationId_name: { organizationId, name: c.name } },
      update: {},
      create: { organizationId, name: c.name, description: c.description },
    });
    categories.set(c.name, row.id);
  }
  const products = new Map<string, { id: string; def: ProductDef; taxRateId: string; rate: string }>();
  for (const p of PRODUCTS) {
    const tax = rateFor(p.rate);
    const row = await prisma.product.create({
      data: {
        organizationId,
        categoryId: categories.get(p.category)!,
        name: p.name,
        sku: p.sku,
        description: p.description ?? null,
        unitPrice: p.price,
        unit: p.unit,
        hsnSac: p.hsn,
        taxRateId: tax.id,
        isActive: p.active ?? true,
        createdAt: subDays(today, 200),
      },
    });
    products.set(p.sku, { id: row.id, def: p, taxRateId: tax.id, rate: tax.rate.toFixed(2) });
  }
  const line = (sku: string, quantity: number | string, opts: { price?: string; discount?: string; description?: string } = {}): Line => {
    const p = products.get(sku)!;
    return {
      productId: p.id,
      description: opts.description ?? (p.def.description ? `${p.def.name}\n${p.def.description}` : p.def.name),
      hsnSac: p.def.hsn,
      quantity: String(quantity),
      unit: p.def.unit,
      unitPrice: opts.price ?? p.def.price,
      discountPercent: opts.discount ?? "0",
      taxRateId: p.taxRateId,
      rate: p.rate,
      isGst: true,
    };
  };

  // Give seeded companies a street address so billing snapshots are complete.
  const companies = await prisma.company.findMany({ where: { organizationId } });
  for (const [i, c] of companies.entries()) {
    if (c.addressLine1) continue;
    await prisma.company.update({ where: { id: c.id }, data: { addressLine1: STREETS[i % STREETS.length], postalCode: c.postalCode ?? (c.city ? PINS[c.city] ?? null : null), country: c.country ?? "India" } });
  }

  // Number sequences continue from whatever the organisation already used.
  const seqCache = new Map<string, number>();
  async function nextNumber(type: "QUOTATION" | "INVOICE", date: Date) {
    const fy = fiscalYearOf(date);
    const key = `${type}:${fy}`;
    if (!seqCache.has(key)) {
      const row = await prisma.numberSequence.findUnique({ where: { organizationId_type_fiscalYear: { organizationId, type, fiscalYear: fy } } });
      seqCache.set(key, row?.nextValue ?? 1);
    }
    const value = seqCache.get(key)!;
    seqCache.set(key, value + 1);
    await prisma.numberSequence.upsert({
      where: { organizationId_type_fiscalYear: { organizationId, type, fiscalYear: fy } },
      update: { nextValue: value + 1 },
      create: { organizationId, type, fiscalYear: fy, nextValue: value + 1 },
    });
    return type === "INVOICE" ? formatInvoiceNumber(org.invoicePrefix, fy, value) : formatQuotationNumber(org.quotationPrefix, fy, value);
  }

  async function activity(type: "QUOTATION" | "INVOICE" | "PAYMENT", title: string, doc: { contactId: string | null; companyId: string | null; dealId: string | null }, occurredAt: Date, actorId: string | null, body?: string) {
    await prisma.activity.create({
      data: { organizationId, type, title, body: body ?? null, contactId: doc.contactId, companyId: doc.companyId, dealId: doc.dealId, actorId, occurredAt, createdAt: occurredAt },
    });
  }

  const contactSelect = { id: true, firstName: true, lastName: true, email: true, gstin: true, stateCode: true, companyId: true, addressLine1: true, addressLine2: true, city: true, state: true, country: true, postalCode: true } as const;
  const companySelect = { id: true, name: true, email: true, gstin: true, stateCode: true, addressLine1: true, addressLine2: true, city: true, state: true, country: true, postalCode: true } as const;
  async function customerOf(deal: { contactId: string | null; companyId: string | null }) {
    const [contact, company] = await Promise.all([
      deal.contactId ? prisma.contact.findFirst({ where: { id: deal.contactId, organizationId }, select: contactSelect }) : null,
      deal.companyId ? prisma.company.findFirst({ where: { id: deal.companyId, organizationId }, select: companySelect }) : null,
    ]);
    const profile = billingProfile(contact, company);
    return {
      contactId: contact?.id ?? null,
      companyId: company?.id ?? null,
      customerName: profile.name ?? "Customer",
      customerEmail: profile.email,
      customerGstin: profile.gstin,
      customerStateCode: profile.stateCode,
      billingAddress: profile.address,
      placeOfSupply: placeOfSupplyLabel(profile.stateCode),
    };
  }

  /** Lines whose taxable value equals the deal value: equipment + installation/services remainder. */
  function linesForValue(value: number, i: number): Line[] {
    const mains = ["ACM-AC10", "ACM-PMP3", "SW-IOT", "ACM-IWK", "SRV-AMC", "ACM-DG62"];
    const lines: Line[] = [];
    let remaining = Math.round(value * 100);
    const main = products.get(mains[i % mains.length]!)!;
    const mainPrice = toPaise(main.def.price);
    let qty = Math.floor((remaining * 0.75) / mainPrice);
    if (qty < 1) {
      // Value below the main product price: sell spares instead.
      const kit = products.get("ACM-SVC-KIT")!;
      qty = Math.max(1, Math.floor((remaining * 0.7) / toPaise(kit.def.price)));
      lines.push(line("ACM-SVC-KIT", qty));
      remaining -= qty * toPaise(kit.def.price);
    } else {
      lines.push(line(main.def.sku, qty));
      remaining -= qty * mainPrice;
    }
    if (i % 3 === 0 && remaining > 600_000) {
      lines.push(line("PUB-SAFETY", 10));
      remaining -= 10 * 35_000;
    }
    if (remaining > 0) {
      lines.push(line("SRV-INSTALL", 1, { price: paiseToDecimal(remaining), description: "Installation, commissioning & operator handover" }));
    }
    return lines;
  }

  // ── Quotations & invoices for won deals ──
  const wonDeals = await prisma.deal.findMany({
    where: { organizationId, status: "WON", wonAt: { not: null } },
    orderBy: { wonAt: "asc" },
    select: { id: true, title: true, value: true, wonAt: true, ownerId: true, contactId: true, companyId: true },
  });

  type Role = "PAID" | "PAID_SPLIT" | "PARTIAL" | "OVERDUE" | "OVERDUE_PARTIAL" | "DRAFT" | "VOID";
  const roles = new Map<string, Role>();
  const byNewest = [...wonDeals].reverse();
  if (byNewest[0]) roles.set(byNewest[0].id, "DRAFT");
  if (byNewest[1]) roles.set(byNewest[1].id, "PARTIAL");
  const overdueCandidates = byNewest.filter((d) => !roles.has(d.id) && toDateOnly(d.wonAt!) < subDays(today, 25));
  if (overdueCandidates[0]) roles.set(overdueCandidates[0].id, "OVERDUE");
  if (overdueCandidates[1]) roles.set(overdueCandidates[1].id, "OVERDUE_PARTIAL");
  if (wonDeals[0] && !roles.has(wonDeals[0].id)) roles.set(wonDeals[0].id, "VOID");
  wonDeals.forEach((d, i) => {
    if (!roles.has(d.id)) roles.set(d.id, i % 3 === 1 ? "PAID_SPLIT" : "PAID");
  });

  type Plan = { kind: "quotation" | "invoice"; date: Date; run: () => Promise<void> };
  const plans: Plan[] = [];
  const methods: PaymentMethod[] = ["BANK_TRANSFER", "UPI", "BANK_TRANSFER", "CHEQUE", "UPI"];
  const reference = (m: PaymentMethod) =>
    m === "UPI" ? `UPI/${int(300000000, 999999999)}` : m === "CHEQUE" ? `CHQ ${String(int(1000, 9999)).padStart(6, "0")}` : `NEFT/HDFCN${int(10000000, 99999999)}`;

  for (const [i, deal] of wonDeals.entries()) {
    const role = roles.get(deal.id)!;
    const customer = await customerOf(deal);
    const doc = { contactId: customer.contactId, companyId: customer.companyId, dealId: deal.id };
    const wonOn = toDateOnly(deal.wonAt!);
    const quoteDate = subDays(wonOn, int(6, 18));
    const lines = linesForValue(Number(deal.value), i);
    const p = priced(lines, supplier.stateCode, customer.customerStateCode);
    const actor = deal.ownerId ?? manager;
    let quotationId = "";

    plans.push({
      kind: "quotation",
      date: quoteDate,
      run: async () => {
        const number = await nextNumber("QUOTATION", quoteDate);
        const sentAt = atHour(addDays(quoteDate, 1), 5);
        const q = await prisma.quotation.create({
          data: {
            organizationId,
            number,
            status: "CONVERTED",
            ...customer,
            dealId: deal.id,
            issueDate: quoteDate,
            validUntil: addDays(quoteDate, 30),
            currency: org.currency,
            ...p.totals,
            terms: org.invoiceTerms,
            notes: "Prices are exclusive of freight. Delivery within 2–3 weeks of the purchase order.",
            sentAt,
            acceptedAt: atHour(wonOn, 8),
            createdById: actor,
            createdAt: quoteDate,
            items: { create: p.rows },
          },
        });
        quotationId = q.id;
        await activity("QUOTATION", `Quotation ${number} created · ${inr(p.calc.totals.total)}`, doc, quoteDate, actor);
        await activity("QUOTATION", `Quotation ${number} accepted · ${inr(p.calc.totals.total)}`, doc, wonOn, actor);
      },
    });

    const issueDate = role === "DRAFT" ? today : addDays(wonOn, int(0, 3)) > today ? today : addDays(wonOn, int(0, 3));
    plans.push({
      kind: "invoice",
      date: issueDate,
      run: async () => {
        const base = {
          organizationId,
          quotationId,
          ...customer,
          dealId: deal.id,
          currency: org.currency,
          ...p.totals,
          terms: org.invoiceTerms,
          createdById: accounts,
          createdAt: issueDate,
        } satisfies Partial<Prisma.InvoiceUncheckedCreateInput>;
        const quoteNumber = (await prisma.quotation.findUniqueOrThrow({ where: { id: quotationId }, select: { number: true } })).number;
        await activity("QUOTATION", `Quotation ${quoteNumber} converted to an invoice`, doc, issueDate, accounts);
        if (role === "DRAFT") {
          await prisma.invoice.create({ data: { ...base, status: "DRAFT", issueDate, dueDate: null, amountPaid: "0", balanceDue: p.totals.total, items: { create: p.rows } } });
          return;
        }

        const issue = async (opts: { issueDate: Date; quotationLink: boolean; note?: string }) => {
          const number = await nextNumber("INVOICE", opts.issueDate);
          const issues = invoiceComplianceIssues({
            number,
            supplier: { legalName: supplier.legalName, address: supplier.hasStreetAddress ? supplier.address : null, gstin: supplier.gstin, stateCode: supplier.stateCode },
            customer: { name: customer.customerName, billingAddress: customer.billingAddress, gstin: customer.customerGstin, isBusiness: Boolean(customer.companyId || customer.customerGstin) },
            placeOfSupplyKnown: p.calc.placeOfSupplyKnown,
            items: p.rows.map((r) => ({ description: r.description, hsnSac: r.hsnSac, quantity: r.quantity, unitPrice: r.unitPrice, hasTaxRate: true })),
          });
          const dueDate = role === "PARTIAL" ? (addDays(opts.issueDate, 30) < addDays(today, 5) ? addDays(today, 10) : addDays(opts.issueDate, 30)) : addDays(opts.issueDate, org.invoiceDueDays);
          const inv = await prisma.invoice.create({
            data: {
              ...base,
              quotationId: opts.quotationLink ? quotationId : null,
              number,
              status: "ISSUED",
              issueDate: opts.issueDate,
              dueDate,
              issuedAt: atHour(opts.issueDate, 6),
              supplierName: supplier.name,
              supplierGstin: supplier.gstin,
              supplierAddress: supplier.address,
              supplierStateCode: supplier.stateCode,
              amountPaid: "0",
              balanceDue: p.totals.total,
              isTaxInvoice: issues.length === 0,
              complianceIssues: issues,
              notes: opts.note ?? null,
              items: { create: p.rows },
            },
          });
          await activity("INVOICE", `Invoice ${number} issued · ${inr(p.calc.totals.total)}`, doc, opts.issueDate, accounts);
          return { inv, number, dueDate };
        };

        const pay = async (invId: string, number: string, amountPaise: number, paidAt: Date, method: PaymentMethod, final: boolean) => {
          const at = paidAt > today ? today : paidAt;
          await prisma.payment.create({
            data: { organizationId, invoiceId: invId, amount: paiseToDecimal(amountPaise), method, reference: reference(method), paidAt: at, recordedById: accounts, createdAt: atHour(at, 9) },
          });
          await activity("PAYMENT", `Payment received · ${inr(amountPaise)} for ${number}${final ? " (paid in full)" : ""}`, doc, at, accounts, `Method: ${method.replace("_", " ").toLowerCase()}`);
          return at;
        };

        const total = p.calc.totals.total;
        if (role === "VOID") {
          // Issued to the wrong billing entity, voided and re-issued two days later.
          const wrong = await issue({ issueDate, quotationLink: false });
          const voidedAt = atHour(addDays(issueDate, 1), 7);
          await prisma.invoice.update({ where: { id: wrong.inv.id }, data: { status: "VOID", voidedAt, balanceDue: "0" } });
          await activity("INVOICE", `Invoice ${wrong.number} voided`, doc, voidedAt, accounts, "Billed to the wrong GSTIN – re-issued.");
          await prisma.auditLog.create({
            data: { organizationId, actorId: accounts, actorType: "USER", action: "invoice.voided", entityType: "Invoice", entityId: wrong.inv.id, metadata: { number: wrong.number, reason: "Billed to the wrong GSTIN – re-issued." }, createdAt: voidedAt },
          });
          const fixed = await issue({ issueDate: addDays(issueDate, 2), quotationLink: true, note: `Replaces invoice ${wrong.number}.` });
          const paidAt = await pay(fixed.inv.id, fixed.number, total, addDays(fixed.inv.issueDate, int(6, 14)), "BANK_TRANSFER", true);
          await prisma.invoice.update({ where: { id: fixed.inv.id }, data: { status: "PAID", amountPaid: p.totals.total, balanceDue: "0", paidAt } });
          return;
        }

        const { inv, number } = await issue({ issueDate, quotationLink: true });
        if (role === "OVERDUE") return; // issued, nothing received, due date passed
        if (role === "PAID" || role === "PAID_SPLIT") {
          let paid = 0;
          let last = issueDate;
          if (role === "PAID_SPLIT") {
            const advance = Math.round(total * 0.4);
            last = await pay(inv.id, number, advance, addDays(issueDate, int(2, 6)), pick(methods), false);
            paid += advance;
          }
          last = await pay(inv.id, number, total - paid, addDays(last, int(5, 20)), pick(methods), true);
          await prisma.invoice.update({ where: { id: inv.id }, data: { status: "PAID", amountPaid: p.totals.total, balanceDue: "0", paidAt: last } });
          return;
        }
        // PARTIAL / OVERDUE_PARTIAL: an advance received, balance outstanding.
        const advance = Math.round(total * (role === "PARTIAL" ? 0.5 : 0.3));
        await pay(inv.id, number, advance, addDays(issueDate, role === "PARTIAL" ? 1 : int(3, 8)), "UPI", false);
        await prisma.invoice.update({ where: { id: inv.id }, data: { status: "PARTIALLY_PAID", amountPaid: paiseToDecimal(advance), balanceDue: paiseToDecimal(total - advance) } });
      },
    });
  }

  // ── Quotations for open / lost deals in various statuses ──
  const openDeals = await prisma.deal.findMany({
    where: { organizationId, status: { in: ["OPEN", "LOST"] } },
    orderBy: { createdAt: "desc" },
    select: { id: true, title: true, value: true, status: true, ownerId: true, contactId: true, companyId: true, createdAt: true, lostAt: true },
  });
  const extra: { deal: (typeof openDeals)[number]; status: "DRAFT" | "SENT" | "ACCEPTED" | "REJECTED"; daysAgo: number; validDays: number; discount?: string }[] = [];
  const open = openDeals.filter((d) => d.status === "OPEN");
  const lost = openDeals.filter((d) => d.status === "LOST");
  if (open[0]) extra.push({ deal: open[0], status: "DRAFT", daysAgo: 1, validDays: 30 });
  if (open[1]) extra.push({ deal: open[1], status: "SENT", daysAgo: 6, validDays: 30, discount: "5" });
  if (open[2]) extra.push({ deal: open[2], status: "SENT", daysAgo: 48, validDays: 30 }); // shows as expired
  if (open[3]) extra.push({ deal: open[3], status: "ACCEPTED", daysAgo: 9, validDays: 30 });
  if (lost[0]) extra.push({ deal: lost[0], status: "REJECTED", daysAgo: 40, validDays: 15 });

  for (const [i, e] of extra.entries()) {
    const date = subDays(today, e.daysAgo);
    plans.push({
      kind: "quotation",
      date,
      run: async () => {
        const customer = await customerOf(e.deal);
        const lines = linesForValue(Number(e.deal.value) || 50_000, i + 2).map((l) => (e.discount && l.productId !== products.get("SRV-INSTALL")!.id ? { ...l, discountPercent: e.discount } : l));
        const p = priced(lines, supplier.stateCode, customer.customerStateCode);
        const number = await nextNumber("QUOTATION", date);
        const actor = e.deal.ownerId ?? manager;
        const doc = { contactId: customer.contactId, companyId: customer.companyId, dealId: e.deal.id };
        await prisma.quotation.create({
          data: {
            organizationId,
            number,
            status: e.status,
            ...customer,
            dealId: e.deal.id,
            issueDate: date,
            validUntil: addDays(date, e.validDays),
            currency: org.currency,
            ...p.totals,
            terms: org.invoiceTerms,
            sentAt: e.status === "DRAFT" ? null : atHour(addDays(date, 1), 5),
            acceptedAt: e.status === "ACCEPTED" ? atHour(addDays(date, 4), 8) : null,
            createdById: actor,
            createdAt: date,
            items: { create: p.rows },
          },
        });
        await activity("QUOTATION", `Quotation ${number} created · ${inr(p.calc.totals.total)}`, doc, date, actor);
        if (e.status === "ACCEPTED") await activity("QUOTATION", `Quotation ${number} accepted · ${inr(p.calc.totals.total)}`, doc, addDays(date, 4), actor);
        if (e.status === "REJECTED") await activity("QUOTATION", `Quotation ${number} rejected · ${inr(p.calc.totals.total)}`, doc, addDays(date, 8), actor);
      },
    });
  }

  // Allocate numbers in date order so numbering is chronological.
  plans.sort((a, b) => a.date.getTime() - b.date.getTime() || (a.kind === b.kind ? 0 : a.kind === "quotation" ? -1 : 1));
  for (const plan of plans) await plan.run();

  const [q, inv, pay] = await Promise.all([
    prisma.quotation.count({ where: { organizationId } }),
    prisma.invoice.groupBy({ by: ["status"], where: { organizationId }, _count: { _all: true } }),
    prisma.payment.count({ where: { organizationId } }),
  ]);
  console.info(`  ${PRODUCTS.length} products, ${q} quotations, invoices ${inv.map((g) => `${g.status.toLowerCase()}=${g._count._all}`).join(" ")}, ${pay} payments`);
}
