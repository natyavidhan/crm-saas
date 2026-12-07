import { z } from "zod";
import type { CustomFieldDefinition, CustomFieldEntity, CustomFieldType } from "@/generated/prisma/client";
import { tenantDb } from "@/server/db";
import { authorize, type Ctx } from "@/server/context";
import { ConflictError, NotFoundError, ValidationError } from "@/server/errors";
import { parseInput } from "@/server/validation";
import { audit } from "@/server/audit";
import { slugify } from "@/lib/utils-shared";

export async function getCustomFieldDefs(ctx: Ctx, entity: CustomFieldEntity) {
  return tenantDb(ctx.organizationId).customFieldDefinition.findMany({
    where: { entity },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
  });
}

type Def = Pick<CustomFieldDefinition, "key" | "label" | "type" | "options" | "required">;

function coerce(def: Def, raw: unknown): unknown {
  if (raw === undefined || raw === null || raw === "") return null;
  const type: CustomFieldType = def.type;
  switch (type) {
    case "NUMBER": {
      const n = typeof raw === "number" ? raw : Number(String(raw).replace(/,/g, ""));
      if (!Number.isFinite(n)) throw new ValidationError(`${def.label} must be a number.`, { [`customFields.${def.key}`]: ["Must be a number"] });
      return n;
    }
    case "BOOLEAN":
      return raw === true || raw === "true" || raw === "on" || raw === "1" || raw === "yes";
    case "DATE": {
      const d = new Date(String(raw));
      if (Number.isNaN(d.getTime())) throw new ValidationError(`${def.label} must be a date.`, { [`customFields.${def.key}`]: ["Invalid date"] });
      return d.toISOString().slice(0, 10);
    }
    case "SELECT": {
      const v = String(raw);
      if (def.options.length && !def.options.includes(v)) {
        throw new ValidationError(`${def.label}: choose one of the listed options.`, { [`customFields.${def.key}`]: ["Invalid option"] });
      }
      return v;
    }
    case "MULTISELECT": {
      const values = (Array.isArray(raw) ? raw : String(raw).split(",")).map((v) => String(v).trim()).filter(Boolean);
      const invalid = def.options.length ? values.filter((v) => !def.options.includes(v)) : [];
      if (invalid.length) throw new ValidationError(`${def.label}: unknown option ${invalid[0]}.`);
      return values;
    }
    case "EMAIL": {
      const v = String(raw).trim();
      if (!z.email().safeParse(v).success) throw new ValidationError(`${def.label} must be an email address.`);
      return v;
    }
    case "URL": {
      const v = String(raw).trim();
      if (!/^https?:\/\/\S+$/i.test(v)) throw new ValidationError(`${def.label} must be a URL starting with http(s)://`);
      return v;
    }
    default:
      return String(raw).slice(0, 5000);
  }
}

/**
 * Validates custom field values against the organisation's definitions. Unknown keys are dropped.
 * With `partial`, only provided keys are validated and merged into `existing`.
 */
export function sanitizeCustomFields(
  defs: Def[],
  input: Record<string, unknown> | undefined | null,
  opts: { partial?: boolean; existing?: Record<string, unknown> } = {},
): Record<string, unknown> {
  const values: Record<string, unknown> = { ...(opts.existing ?? {}) };
  for (const def of defs) {
    if (opts.partial && !(input && def.key in input)) continue;
    const v = coerce(def, input?.[def.key]);
    if (def.required && (v === null || (Array.isArray(v) && v.length === 0))) {
      throw new ValidationError(`${def.label} is required.`, { [`customFields.${def.key}`]: ["Required"] });
    }
    if (v === null) delete values[def.key];
    else values[def.key] = v;
  }
  // Drop keys that no longer have a definition.
  for (const key of Object.keys(values)) if (!defs.some((d) => d.key === key)) delete values[key];
  return values;
}

const fieldSchema = z.object({
  entity: z.enum(["LEAD", "CONTACT", "COMPANY", "DEAL"]),
  label: z.string().trim().min(1).max(60),
  type: z.enum(["TEXT", "TEXTAREA", "NUMBER", "DATE", "BOOLEAN", "SELECT", "MULTISELECT", "URL", "EMAIL", "PHONE"]),
  options: z.array(z.string().trim().min(1).max(80)).max(100).default([]),
  required: z.boolean().default(false),
});

export async function createCustomField(ctx: Ctx, input: unknown) {
  authorize(ctx, "settings.manage");
  const data = parseInput(fieldSchema, input);
  if ((data.type === "SELECT" || data.type === "MULTISELECT") && data.options.length === 0) {
    throw new ValidationError("Add at least one option.", { options: ["Required for select fields"] });
  }
  const key = slugify(data.label).replace(/-/g, "_") || "field";
  const db = tenantDb(ctx.organizationId);
  if (await db.customFieldDefinition.findFirst({ where: { entity: data.entity, key } })) {
    throw new ConflictError("A field with this name already exists.");
  }
  const count = await db.customFieldDefinition.count({ where: { entity: data.entity } });
  const created = await db.customFieldDefinition.create({
    data: { ...data, key, position: count } as never,
  });
  await audit(ctx, "custom_field.created", { type: "CustomFieldDefinition", id: created.id }, { key, entity: data.entity });
  return created;
}

export async function updateCustomField(ctx: Ctx, id: string, input: unknown) {
  authorize(ctx, "settings.manage");
  const data = parseInput(fieldSchema.pick({ label: true, options: true, required: true }), input);
  const db = tenantDb(ctx.organizationId);
  const existing = await db.customFieldDefinition.findFirst({ where: { id } });
  if (!existing) throw new NotFoundError("Field");
  return db.customFieldDefinition.update({ where: { id }, data });
}

export async function deleteCustomField(ctx: Ctx, id: string) {
  authorize(ctx, "settings.manage");
  const db = tenantDb(ctx.organizationId);
  const existing = await db.customFieldDefinition.findFirst({ where: { id } });
  if (!existing) throw new NotFoundError("Field");
  await db.customFieldDefinition.delete({ where: { id } });
  await audit(ctx, "custom_field.deleted", { type: "CustomFieldDefinition", id }, { key: existing.key, entity: existing.entity });
}

export async function reorderCustomFields(ctx: Ctx, entity: CustomFieldEntity, orderedIds: string[]) {
  authorize(ctx, "settings.manage");
  const db = tenantDb(ctx.organizationId);
  await db.$transaction(orderedIds.map((id, position) => db.customFieldDefinition.updateMany({ where: { id, entity }, data: { position } })));
}
