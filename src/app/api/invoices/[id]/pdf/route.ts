import { getAppSession } from "@/server/auth/session";
import { errorResponse } from "@/server/http";
import { UnauthorizedError } from "@/server/errors";
import { renderInvoicePdf } from "@/server/pdf/commerce-pdf";

export const runtime = "nodejs";

/** GET /api/invoices/:id/pdf – A4 invoice PDF (session + `invoices.read`). `?inline=1` previews in the browser. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getAppSession();
    if (!session?.ctx) throw new UnauthorizedError();
    const { id } = await params;
    const { buffer, fileName } = await renderInvoicePdf(session.ctx, id);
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
