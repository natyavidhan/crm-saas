"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { parseInput, withCtx } from "@/server/actions/action";
import { addNote, deleteNote, togglePin, updateNote, type TimelineTarget } from "@/server/services/activity.service";
import { deleteAttachment } from "@/server/services/attachment.service";
import { refreshLeadScore } from "@/server/services/lead-scoring";
import { tenantDb } from "@/server/db";

const targetSchema = z.union([
  z.object({ leadId: z.string() }),
  z.object({ contactId: z.string() }),
  z.object({ companyId: z.string() }),
  z.object({ dealId: z.string() }),
]);

function pathFor(t: TimelineTarget) {
  if ("leadId" in t) return `/leads/${t.leadId}`;
  if ("contactId" in t) return `/contacts/${t.contactId}`;
  if ("companyId" in t) return `/companies/${t.companyId}`;
  return `/deals/${t.dealId}`;
}

const noteSchema = z.object({
  target: targetSchema,
  body: z.string().max(20000),
  type: z.enum(["NOTE", "CALL", "MEETING", "EMAIL", "WHATSAPP"]).default("NOTE"),
  occurredAt: z.coerce.date().optional(),
});

export async function addNoteAction(input: unknown) {
  return withCtx(async (ctx) => {
    const data = parseInput(noteSchema, input);
    await addNote(ctx, data.target, { body: data.body, type: data.type, occurredAt: data.occurredAt });
    if ("leadId" in data.target) await refreshLeadScore(tenantDb(ctx.organizationId), data.target.leadId);
    revalidatePath(pathFor(data.target));
    return null;
  }, "Saved to timeline.");
}

export async function updateNoteAction(id: string, body: string, path: string) {
  return withCtx(async (ctx) => {
    await updateNote(ctx, String(id), String(body ?? ""));
    revalidatePath(String(path));
    return null;
  }, "Note updated.");
}

export async function deleteNoteAction(id: string, path: string) {
  return withCtx(async (ctx) => {
    await deleteNote(ctx, String(id));
    revalidatePath(String(path));
    return null;
  }, "Note deleted.");
}

export async function togglePinAction(id: string, path: string) {
  return withCtx(async (ctx) => {
    await togglePin(ctx, String(id));
    revalidatePath(String(path));
    return null;
  });
}

export async function deleteAttachmentAction(id: string, path: string) {
  return withCtx(async (ctx) => {
    await deleteAttachment(ctx, String(id));
    revalidatePath(String(path));
    return null;
  }, "File deleted.");
}
