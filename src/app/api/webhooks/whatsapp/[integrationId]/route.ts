import { NextResponse } from "next/server";
import { handleWhatsAppWebhook, verifyWhatsAppSubscription } from "@/server/integrations/webhooks-inbound";
import { errorResponse } from "@/server/http";

export const runtime = "nodejs";

/** Meta webhook verification handshake. */
export async function GET(request: Request, { params }: { params: Promise<{ integrationId: string }> }) {
  try {
    const { integrationId } = await params;
    const challenge = await verifyWhatsAppSubscription(integrationId, new URL(request.url).searchParams);
    return new Response(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
  } catch (error) {
    return errorResponse(error);
  }
}

/** Inbound messages and delivery statuses (signature-verified). */
export async function POST(request: Request, { params }: { params: Promise<{ integrationId: string }> }) {
  try {
    const { integrationId } = await params;
    const raw = await request.text();
    if (raw.length > 1_000_000) return NextResponse.json({ error: "Payload too large" }, { status: 413 });
    const res = await handleWhatsAppWebhook(integrationId, raw, request.headers.get("x-hub-signature-256"));
    return NextResponse.json({ ok: true, ...res });
  } catch (error) {
    return errorResponse(error);
  }
}
