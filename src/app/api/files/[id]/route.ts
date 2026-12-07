import { getAppSession } from "@/server/auth/session";
import { openAttachment } from "@/server/services/attachment.service";
import { errorResponse } from "@/server/http";
import { UnauthorizedError } from "@/server/errors";

export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getAppSession();
    if (!session?.ctx) throw new UnauthorizedError();
    const { id } = await params;
    const { attachment, stream, size } = await openAttachment(session.ctx, id);
    return new Response(stream, {
      headers: {
        "Content-Type": attachment.mimeType,
        "Content-Length": String(size),
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(attachment.fileName)}`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
