import { NextResponse } from "next/server";
import { receiveIncomingWebhook } from "@/server/services/webhook.service";
import { errorResponse } from "@/server/http";
import { clientIp, enforceRateLimit } from "@/server/security/rate-limit";

export const runtime = "nodejs";

/** Public endpoint that triggers "Incoming webhook" workflows. Optional HMAC: X-Signature-256: sha256=<hex>. */
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await params;
    await enforceRateLimit(`incoming-webhook:${token}`, 120, 60);
    await enforceRateLimit(`incoming-webhook-ip:${clientIp(request.headers)}`, 300, 60);
    const raw = await request.text();
    if (raw.length > 256 * 1024) return NextResponse.json({ error: "Payload too large (max 256 KB)" }, { status: 413 });
    const res = await receiveIncomingWebhook(token, raw, request.headers.get("x-signature-256"), request.headers.get("content-type"));
    return NextResponse.json({ received: true, eventId: res.eventId }, { status: 202 });
  } catch (error) {
    return errorResponse(error);
  }
}
