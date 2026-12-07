import { z } from "zod";
import { apiRoute, jsonBody } from "@/server/api/v1";
import { addNote } from "@/server/services/activity.service";
import { parseInput } from "@/server/validation";
import { ForbiddenError } from "@/server/errors";

const noteSchema = z
  .object({
    body: z.string().trim().min(1, "Required").max(20_000),
    type: z.enum(["NOTE", "CALL", "MEETING", "EMAIL", "WHATSAPP"]).default("NOTE"),
    title: z.string().trim().max(200).optional(),
    occurredAt: z.coerce.date().optional(),
    leadId: z.string().optional(),
    contactId: z.string().optional(),
    companyId: z.string().optional(),
    dealId: z.string().optional(),
  })
  .refine((d) => [d.leadId, d.contactId, d.companyId, d.dealId].filter(Boolean).length === 1, { message: "Give exactly one of leadId, contactId, companyId or dealId.", path: ["leadId"] });

/** POST /api/v1/notes – add a note or log a call/meeting/email/WhatsApp interaction on a record's timeline. */
export const POST = apiRoute(
  "activities:write",
  async ({ ctx, scopes }, request) => {
    const d = parseInput(noteSchema, await jsonBody(request));
    // Writing to a record's timeline also requires read access to that record type.
    const need = d.leadId ? "leads:read" : d.dealId ? "deals:read" : "contacts:read";
    if (!scopes.has(need) && !scopes.has(need.replace(":read", ":write"))) throw new ForbiddenError(`Adding notes to this record type also needs the "${need}" scope.`);
    const target = d.leadId ? { leadId: d.leadId } : d.contactId ? { contactId: d.contactId } : d.companyId ? { companyId: d.companyId } : { dealId: d.dealId! };
    const activity = await addNote(ctx, target, { body: d.body, type: d.type, title: d.title, occurredAt: d.occurredAt });
    return { data: { id: activity.id, type: activity.type, title: activity.title, occurredAt: activity.occurredAt.toISOString(), ...target } };
  },
  { status: 201 },
);
