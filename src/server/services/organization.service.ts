import { z } from "zod";
import { prisma } from "@/server/db";
import { audit, diffFields } from "@/server/audit";
import { authorize, type Ctx } from "@/server/context";
import { parseInput } from "@/server/validation";
import { PAN_PATTERN, validateGstin } from "@/lib/gst";

const optional = (max: number) => z.string().trim().max(max).optional().or(z.literal("")).transform((v) => v || null);

export const organizationSchema = z
  .object({
    name: z.string().trim().min(2, "Enter the organisation name.").max(120),
    timezone: z.string().trim().min(1).max(64),
    currency: z.string().trim().length(3).toUpperCase().default("INR"),
    legalName: optional(200),
    gstin: optional(15).transform((v) => (v ? v.toUpperCase() : null)),
    pan: optional(10).transform((v) => (v ? v.toUpperCase() : null)),
    stateCode: optional(2),
    addressLine1: optional(200),
    addressLine2: optional(200),
    city: optional(100),
    state: optional(100),
    postalCode: optional(12),
    email: optional(320).refine((v) => !v || z.email().safeParse(v).success, "Enter a valid email."),
    phone: optional(32),
    website: optional(200),
    invoicePrefix: z.string().trim().min(1).max(10).regex(/^[A-Z0-9-]+$/i, "Letters, numbers and dashes only."),
    quotationPrefix: z.string().trim().min(1).max(10).regex(/^[A-Z0-9-]+$/i, "Letters, numbers and dashes only."),
    invoiceDueDays: z.coerce.number().int().min(0).max(365),
    invoiceTerms: optional(2000),
  })
  .superRefine((v, ctx) => {
    if (v.gstin) {
      const check = validateGstin(v.gstin);
      if (!check.valid) ctx.addIssue({ code: "custom", path: ["gstin"], message: check.reason });
      else if (v.stateCode && v.stateCode !== check.stateCode)
        ctx.addIssue({ code: "custom", path: ["stateCode"], message: `GSTIN belongs to state code ${check.stateCode}.` });
    }
    if (v.pan && !PAN_PATTERN.test(v.pan)) ctx.addIssue({ code: "custom", path: ["pan"], message: "PAN format is invalid." });
  });

export async function getOrganization(ctx: Ctx) {
  return prisma.organization.findUniqueOrThrow({ where: { id: ctx.organizationId } });
}

export async function updateOrganization(ctx: Ctx, input: unknown) {
  authorize(ctx, "settings.manage");
  const data = parseInput(organizationSchema, input);
  const before = await getOrganization(ctx);
  // Derive state code from a valid GSTIN when not provided.
  const stateCode = data.stateCode ?? (data.gstin ? data.gstin.slice(0, 2) : null);
  const updated = await prisma.organization.update({
    where: { id: ctx.organizationId },
    data: { ...data, stateCode, invoicePrefix: data.invoicePrefix.toUpperCase(), quotationPrefix: data.quotationPrefix.toUpperCase() },
  });
  await audit(ctx, "organization.updated", { type: "Organization", id: ctx.organizationId }, {
    changes: diffFields(before as unknown as Record<string, unknown>, updated as unknown as Record<string, unknown>, Object.keys(data)),
  });
  return updated;
}
