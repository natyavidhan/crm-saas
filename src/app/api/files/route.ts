import { NextResponse } from "next/server";
import { getAppSession } from "@/server/auth/session";
import { uploadAttachment } from "@/server/services/attachment.service";
import { assertSameOrigin, errorResponse } from "@/server/http";
import { UnauthorizedError, ValidationError } from "@/server/errors";
import type { TimelineTarget } from "@/server/services/activity.service";

export const runtime = "nodejs";

/** Multipart upload: fields `file` and one of leadId | contactId | companyId | dealId. */
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getAppSession();
    if (!session?.ctx) throw new UnauthorizedError();
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw new ValidationError("Choose a file to upload.");
    const target = (["leadId", "contactId", "companyId", "dealId"] as const)
      .map((k) => [k, form.get(k)] as const)
      .find(([, v]) => typeof v === "string" && v.length > 0);
    if (!target) throw new ValidationError("Missing record reference.");
    const attachment = await uploadAttachment(session.ctx, { [target[0]]: String(target[1]) } as TimelineTarget, {
      name: file.name,
      size: file.size,
      data: Buffer.from(await file.arrayBuffer()),
    });
    return NextResponse.json({ id: attachment.id, fileName: attachment.fileName });
  } catch (error) {
    return errorResponse(error);
  }
}
