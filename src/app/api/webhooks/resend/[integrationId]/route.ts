import { NextResponse } from "next/server";
import { handleResendWebhook } from "@/server/integrations/webhooks-inbound";
import { errorResponse } from "@/server/http";

export const runtime = "nodejs";

/** Resend events (delivery, opens, clicks, bounces, complaints, inbound email) – Svix-signed. */
export async function POST(request: Request, { params }: { params: Promise<{ integrationId: string }> }) {
  try {
    const { integrationId } = await params;
    const raw = await request.text();
    if (raw.length > 5_000_000) return NextResponse.json({ error: "Payload too large" }, { status: 413 });
    const res = await handleResendWebhook(integrationId, raw, {
      id: request.headers.get("svix-id"),
      timestamp: request.headers.get("svix-timestamp"),
      signature: request.headers.get("svix-signature"),
    });
    return NextResponse.json({ ok: true, ...res });
  } catch (error) {
    return errorResponse(error);
  }
}
