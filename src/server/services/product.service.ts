import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { tenantDb, type TenantDb } from "@/server/db";
import { authorize, type Ctx } from "@/server/context";
import { ConflictError, NotFoundError, ValidationError } from "@/server/errors";
import { parseInput } from "@/server/validation";
import { audit, diffFields } from "@/server/audit";
import { HSN_SAC_PATTERN } from "@/server/commerce/compliance";
import { decimalField, moneyField } from "@/server/commerce/documents";

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => v || null);

const optionalId = z
  .string()
  .trim()
  .max(64)
  .nullable()
  .optional()
  .transform((v) => v || null);

export const productInputSchema = z.object({
  name: z.string().trim().min(1, "Name is required.").max(200),
  sku: z
    .string()
    .trim()
    .min(1, "SKU is required.")
    .max(64)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, "Use letters, digits, '.', '_', '-' or '/' (no spaces)."),
  categoryId: optionalId,
  description: optionalText(2000),
  unitPrice: moneyField("Unit price"),
  unit: z
    .string()
    .trim()
    .max(20)
    .nullable()
    .optional()
    .transform((v) => v || "unit"),
  hsnSac: optionalText(8).refine((v) => !v || HSN_SAC_PATTERN.test(v), "HSN/SAC must be 4, 6 or 8 digits."),
  taxRateId: optionalId,
  isActive: z.boolean().optional(),
});

export const productListSchema = z.object({
  q: z.string().trim().max(200).optional().catch(undefined),
  categoryId: z.string().max(64).optional().catch(undefined),
  status: z.enum(["active", "inactive"]).optional().catch(undefined),
  sort: z.enum(["name", "sku", "unitPrice", "updatedAt"]).default("name").catch("name"),
  dir: z.enum(["asc", "desc"]).default("asc").catch("asc"),
  page: z.coerce.number().int().min(1).default(1).catch(1),
  pageSize: z.coerce.number().int().min(10).max(200).default(25).catch(25),
});

export const categoryInputSchema = z.object({
  name: z.string().trim().min(1, "Name is required.").max(100),
  description: optionalText(500),
});

export const taxRateInputSchema = z.object({
  name: z.string().trim().min(1, "Name is required.").max(60),
  rate: decimalField(2, "Rate", { max: 100_00n, maxLabel: "Rate cannot exceed 100%." }),
  isGst: z.boolean().default(true),
  isDefault: z.boolean().default(false),
  isActive: z.boolean().default(true),
});

function isUniqueViolation(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

async function assertRefs(db: TenantDb, d: { categoryId?: string | null; taxRateId?: string | null }) {
  if (d.categoryId && !(await db.productCategory.findFirst({ where: { id: d.categoryId }, select: { id: true } }))) {
    throw new ValidationError("Unknown category.", { categoryId: ["Unknown category"] });
  }
  if (d.taxRateId && !(await db.taxRate.findFirst({ where: { id: d.taxRateId }, select: { id: true } }))) {
    throw new ValidationError("Unknown tax rate.", { taxRateId: ["Unknown tax rate"] });
  }
}

async function assertSkuFree(db: TenantDb, sku: string, exceptId?: string) {
  const clash = await db.product.findFirst({ where: { sku: { equals: sku, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } });
  if (clash) throw new ValidationError("Another product already uses this SKU.", { sku: ["SKU already in use"] });
}

// ───────────────────────────── Products ─────────────────────────────

export async function listProducts(ctx: Ctx, params: z.input<typeof productListSchema>) {
  authorize(ctx, "products.read");
  const p = productListSchema.parse(params);
  const db = tenantDb(ctx.organizationId);
  const where: Prisma.ProductWhereInput = {};
  if (p.status) where.isActive = p.status === "active";
  if (p.categoryId) where.categoryId = p.categoryId;
  if (p.q) {
    where.OR = [
      { name: { contains: p.q, mode: "insensitive" } },
      { sku: { contains: p.q, mode: "insensitive" } },
      { hsnSac: { startsWith: p.q } },
      { description: { contains: p.q, mode: "insensitive" } },
    ];
  }
  const [rows, total] = await Promise.all([
    db.product.findMany({
      where,
      orderBy: [{ [p.sort]: p.dir }, { id: "asc" }],
      skip: (p.page - 1) * p.pageSize,
      take: p.pageSize,
      include: { category: { select: { id: true, name: true } }, taxRate: { select: { id: true, name: true, rate: true, isGst: true } } },
    }),
    db.product.count({ where }),
  ]);
  return { rows, total, page: p.page, pageSize: p.pageSize, params: p };
}

/** Active products matching a search, for the line-item picker. */
export async function searchProducts(ctx: Ctx, q: string) {
  authorize(ctx, ["products.read", "quotations.manage", "invoices.manage"]);
  const term = q.trim().slice(0, 100);
  const rows = await tenantDb(ctx.organizationId).product.findMany({
    where: {
      isActive: true,
      ...(term
        ? {
            OR: [
              { name: { contains: term, mode: "insensitive" } },
              { sku: { contains: term, mode: "insensitive" } },
              { hsnSac: { startsWith: term } },
            ],
          }
        : {}),
    },
    orderBy: { name: "asc" },
    take: 20,
    select: { id: true, name: true, sku: true, description: true, unitPrice: true, unit: true, hsnSac: true, taxRateId: true },
  });
  return rows.map((r) => ({ ...r, unitPrice: r.unitPrice.toFixed(2) }));
}

export async function createProduct(ctx: Ctx, input: unknown) {
  authorize(ctx, "products.manage");
  const data = parseInput(productInputSchema, input);
  const db = tenantDb(ctx.organizationId);
  await Promise.all([assertRefs(db, data), assertSkuFree(db, data.sku)]);
  try {
    return await db.product.create({
      data: {
        organizationId: ctx.organizationId,
        name: data.name,
        sku: data.sku,
        categoryId: data.categoryId,
        description: data.description,
        unitPrice: data.unitPrice,
        unit: data.unit,
        hsnSac: data.hsnSac,
        taxRateId: data.taxRateId,
        isActive: data.isActive ?? true,
      },
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError("Another product already uses this SKU.", { sku: ["SKU already in use"] });
    throw error;
  }
}

const PRODUCT_FIELDS = ["name", "sku", "categoryId", "description", "unitPrice", "unit", "hsnSac", "taxRateId", "isActive"] as const;

export async function updateProduct(ctx: Ctx, id: string, input: unknown) {
  authorize(ctx, "products.manage");
  const data = parseInput(productInputSchema, input);
  const db = tenantDb(ctx.organizationId);
  const before = await db.product.findFirst({ where: { id } });
  if (!before) throw new NotFoundError("Product");
  await Promise.all([assertRefs(db, data), assertSkuFree(db, data.sku, id)]);
  try {
    const updated = await db.product.update({
      where: { id },
      data: {
        name: data.name,
        sku: data.sku,
        categoryId: data.categoryId,
        description: data.description,
        unitPrice: data.unitPrice,
        unit: data.unit,
        hsnSac: data.hsnSac,
        taxRateId: data.taxRateId,
        ...(data.isActive === undefined ? {} : { isActive: data.isActive }),
      },
    });
    const changes = diffFields(before as unknown as Record<string, unknown>, updated as unknown as Record<string, unknown>, [...PRODUCT_FIELDS]);
    if (changes.unitPrice || changes.taxRateId) await audit(ctx, "product.pricing_changed", { type: "Product", id }, { sku: updated.sku, changes });
    return updated;
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError("Another product already uses this SKU.", { sku: ["SKU already in use"] });
    throw error;
  }
}

export async function setProductActive(ctx: Ctx, id: string, isActive: boolean) {
  authorize(ctx, "products.manage");
  const db = tenantDb(ctx.organizationId);
  const res = await db.product.updateMany({ where: { id }, data: { isActive } });
  if (!res.count) throw new NotFoundError("Product");
}

export async function deleteProduct(ctx: Ctx, id: string) {
  authorize(ctx, "products.manage");
  const db = tenantDb(ctx.organizationId);
  const product = await db.product.findFirst({ where: { id }, include: { _count: { select: { quotationItems: true, invoiceItems: true } } } });
  if (!product) throw new NotFoundError("Product");
  const used = product._count.quotationItems + product._count.invoiceItems;
  if (used) throw new ConflictError(`"${product.name}" is used on ${used} quotation/invoice line${used === 1 ? "" : "s"}. Deactivate it instead so past documents keep their link.`);
  await db.product.delete({ where: { id } });
  await audit(ctx, "product.deleted", { type: "Product", id }, { sku: product.sku, name: product.name, unitPrice: product.unitPrice.toFixed(2) });
}

// ───────────────────────────── Categories ─────────────────────────────

export async function listCategories(ctx: Ctx) {
  authorize(ctx, ["products.read", "products.manage"]);
  return tenantDb(ctx.organizationId).productCategory.findMany({
    orderBy: { name: "asc" },
    include: { _count: { select: { products: true } } },
  });
}

export async function createCategory(ctx: Ctx, input: unknown) {
  authorize(ctx, "products.manage");
  const data = parseInput(categoryInputSchema, input);
  try {
    return await tenantDb(ctx.organizationId).productCategory.create({ data: { organizationId: ctx.organizationId, ...data } });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError("A category with this name already exists.", { name: ["Name already in use"] });
    throw error;
  }
}

export async function updateCategory(ctx: Ctx, id: string, input: unknown) {
  authorize(ctx, "products.manage");
  const data = parseInput(categoryInputSchema, input);
  const db = tenantDb(ctx.organizationId);
  if (!(await db.productCategory.findFirst({ where: { id }, select: { id: true } }))) throw new NotFoundError("Category");
  try {
    return await db.productCategory.update({ where: { id }, data });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError("A category with this name already exists.", { name: ["Name already in use"] });
    throw error;
  }
}

/** Deletes a category; its products become uncategorised. */
export async function deleteCategory(ctx: Ctx, id: string) {
  authorize(ctx, "products.manage");
  const db = tenantDb(ctx.organizationId);
  const category = await db.productCategory.findFirst({ where: { id }, include: { _count: { select: { products: true } } } });
  if (!category) throw new NotFoundError("Category");
  await db.productCategory.delete({ where: { id } });
  await audit(ctx, "product_category.deleted", { type: "ProductCategory", id }, { name: category.name, products: category._count.products });
}

// ───────────────────────────── Tax rates ─────────────────────────────

export async function listTaxRates(ctx: Ctx, opts: { activeOnly?: boolean } = {}) {
  authorize(ctx, ["products.read", "products.manage", "quotations.read", "invoices.read"]);
  return tenantDb(ctx.organizationId).taxRate.findMany({
    where: opts.activeOnly ? { isActive: true } : {},
    orderBy: [{ isGst: "desc" }, { rate: "asc" }, { name: "asc" }],
    include: { _count: { select: { products: true, quotationItems: true, invoiceItems: true } } },
  });
}

export async function createTaxRate(ctx: Ctx, input: unknown) {
  authorize(ctx, "products.manage");
  const data = parseInput(taxRateInputSchema, input);
  if (data.isDefault && !data.isActive) throw new ValidationError("The default tax rate must be active.", { isDefault: ["Must be active"] });
  const db = tenantDb(ctx.organizationId);
  try {
    return await db.$transaction(async (tx) => {
      if (data.isDefault) await tx.taxRate.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
      return tx.taxRate.create({ data: { organizationId: ctx.organizationId, ...data } });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError("A tax rate with this name already exists.", { name: ["Name already in use"] });
    throw error;
  }
}

export async function updateTaxRate(ctx: Ctx, id: string, input: unknown) {
  authorize(ctx, "products.manage");
  const data = parseInput(taxRateInputSchema, input);
  if (data.isDefault && !data.isActive) throw new ValidationError("The default tax rate must be active.", { isDefault: ["Must be active"] });
  const db = tenantDb(ctx.organizationId);
  const before = await db.taxRate.findFirst({ where: { id } });
  if (!before) throw new NotFoundError("Tax rate");
  try {
    const updated = await db.$transaction(async (tx) => {
      if (data.isDefault) await tx.taxRate.updateMany({ where: { isDefault: true, id: { not: id } }, data: { isDefault: false } });
      return tx.taxRate.update({ where: { id }, data });
    });
    // Existing quotation/invoice lines keep their snapshot of the old rate.
    if (before.rate.toFixed(2) !== updated.rate.toFixed(2) || before.isGst !== updated.isGst) {
      await audit(ctx, "tax_rate.changed", { type: "TaxRate", id }, { name: updated.name, from: before.rate.toFixed(2), to: updated.rate.toFixed(2), isGst: updated.isGst });
    }
    return updated;
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError("A tax rate with this name already exists.", { name: ["Name already in use"] });
    throw error;
  }
}

export async function deleteTaxRate(ctx: Ctx, id: string) {
  authorize(ctx, "products.manage");
  const db = tenantDb(ctx.organizationId);
  const rate = await db.taxRate.findFirst({ where: { id }, include: { _count: { select: { products: true, quotationItems: true, invoiceItems: true } } } });
  if (!rate) throw new NotFoundError("Tax rate");
  const used = rate._count.products + rate._count.quotationItems + rate._count.invoiceItems;
  if (used) throw new ConflictError(`"${rate.name}" is used by ${used} product(s) or document line(s). Deactivate it instead.`);
  if (rate.isDefault) throw new ConflictError("Choose another default tax rate before deleting this one.");
  await db.taxRate.delete({ where: { id } });
  await audit(ctx, "tax_rate.deleted", { type: "TaxRate", id }, { name: rate.name, rate: rate.rate.toFixed(2) });
}

// ───────────────────────────── Options ─────────────────────────────

export async function productFormOptions(ctx: Ctx) {
  authorize(ctx, ["products.read", "products.manage"]);
  const db = tenantDb(ctx.organizationId);
  const [categories, taxRates] = await Promise.all([
    db.productCategory.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.taxRate.findMany({ orderBy: [{ isGst: "desc" }, { rate: "asc" }], select: { id: true, name: true, rate: true, isGst: true, isDefault: true, isActive: true } }),
  ]);
  return { categories, taxRates: taxRates.map((t) => ({ ...t, rate: t.rate.toFixed(2) })) };
}
