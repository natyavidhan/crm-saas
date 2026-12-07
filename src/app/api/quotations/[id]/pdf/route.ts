import { getAppSession } from "@/server/auth/session";
import { errorResponse } from "@/server/http";
import { UnauthorizedError } from "@/server/errors";
import { renderQuotationPdf } from "@/server/pdf/commerce-pdf";

export const runtime = "nodejs";

/** GET /api/quotations/:id/pdf – A4 quotation PDF (session + `quotations.read`). `?inline=1` previews in the browser. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getAppSession();
    if (!session?.ctx) throw new UnauthorizedError();
    const { id } = await params;
    const { buffer, fileName } = await renderQuotationPdf(session.ctx, id);
    const inline = new URL(request.url).searchParams.get("inline") === "1";
    return new Response(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": String(buffer.length),
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${fileName}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
