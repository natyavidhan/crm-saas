import { createHash } from "node:crypto";
import { tenantDb } from "@/server/db";
import { authorize, can, type Ctx } from "@/server/context";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { assertTargetAccess, logActivity, type TimelineTarget } from "@/server/services/activity.service";
import { deleteObject, getObjectStream, putObject } from "@/server/storage/local";
import { audit } from "@/server/audit";
import { getEnv } from "@/server/env";

/** Extension → served Content-Type. Anything else (html, svg, js, exe…) is rejected. */
export const ALLOWED_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  txt: "text/plain",
  csv: "text/csv",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  zip: "application/zip",
};

function writePermission(target: TimelineTarget) {
  if ("leadId" in target) return "leads.update" as const;
  if ("dealId" in target) return "deals.write" as const;
  return "contacts.write" as const;
}

export async function uploadAttachment(ctx: Ctx, target: TimelineTarget, file: { name: string; size: number; data: Buffer }) {
  authorize(ctx, writePermission(target));
  await assertTargetAccess(ctx, target);
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  const mime = ALLOWED_TYPES[ext];
  if (!mime) throw new ValidationError(`File type .${ext || "?"} is not allowed.`);
  const maxBytes = getEnv().MAX_UPLOAD_MB * 1024 * 1024;
  if (file.size > maxBytes) throw new ValidationError(`Files are limited to ${getEnv().MAX_UPLOAD_MB} MB.`);
  if (file.size === 0) throw new ValidationError("The file is empty.");
  const safeName = file.name.replace(/[^\w.\- ()]/g, "_").slice(0, 200);
  const key = await putObject(ctx.organizationId, file.data);
  const db = tenantDb(ctx.organizationId);
  try {
    const attachment = await db.attachment.create({
      data: {
        organizationId: ctx.organizationId,
        fileName: safeName,
        mimeType: mime,
        sizeBytes: file.size,
        storageKey: key,
        checksum: createHash("sha256").update(file.data).digest("hex"),
        uploadedById: ctx.userId,
        ...target,
      },
    });
    await logActivity(db, ctx, { type: "FILE_UPLOADED", title: `Uploaded ${safeName}`, metadata: { attachmentId: attachment.id }, ...target });
    return attachment;
  } catch (error) {
    await deleteObject(key).catch(() => undefined);
    throw error;
  }
}

export async function listAttachments(ctx: Ctx, target: TimelineTarget) {
  await assertTargetAccess(ctx, target);
  return tenantDb(ctx.organizationId).attachment.findMany({
    where: target,
    orderBy: { createdAt: "desc" },
    include: { uploadedBy: { select: { name: true } } },
  });
}

function targetOf(a: { leadId: string | null; contactId: string | null; companyId: string | null; dealId: string | null }): TimelineTarget {
  if (a.leadId) return { leadId: a.leadId };
  if (a.dealId) return { dealId: a.dealId };
  if (a.contactId) return { contactId: a.contactId };
  if (a.companyId) return { companyId: a.companyId };
  throw new NotFoundError("Attachment");
}

export async function openAttachment(ctx: Ctx, id: string) {
  const a = await tenantDb(ctx.organizationId).attachment.findFirst({ where: { id } });
  if (!a) throw new NotFoundError("Attachment");
  await assertTargetAccess(ctx, targetOf(a));
  const { stream, size } = await getObjectStream(a.storageKey);
  return { attachment: a, stream, size };
}

export async function deleteAttachment(ctx: Ctx, id: string) {
  const db = tenantDb(ctx.organizationId);
  const a = await db.attachment.findFirst({ where: { id } });
  if (!a) throw new NotFoundError("Attachment");
  const target = targetOf(a);
  await assertTargetAccess(ctx, target);
  if (a.uploadedById !== ctx.userId && !can(ctx, "settings.manage") && !can(ctx, writePermission(target))) throw new ForbiddenError();
  await db.attachment.delete({ where: { id } });
  await deleteObject(a.storageKey).catch((e: Error) => console.error("[storage] delete failed:", e.message));
  await audit(ctx, "attachment.deleted", { type: "Attachment", id }, { fileName: a.fileName });
}
