import { NextResponse } from "next/server";
import { unsubscribeByToken } from "@/server/services/unsubscribe.service";
import { clientIp, enforceRateLimit } from "@/server/security/rate-limit";
import { errorResponse } from "@/server/http";

export const runtime = "nodejs";

/** RFC 8058 one-click unsubscribe (List-Unsubscribe-Post) and the confirmation page's form post. */
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  try {
    await enforceRateLimit(`unsub:${clientIp(request.headers)}`, 30, 60);
    const { token } = await params;
    const res = await unsubscribeByToken(token);
    if (!res.ok) return NextResponse.json({ error: "Invalid link" }, { status: 400 });
    const accept = request.headers.get("accept") ?? "";
    if (accept.includes("text/html")) return NextResponse.redirect(new URL(`/u/${encodeURIComponent(token)}?done=1`, request.url), 303);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
