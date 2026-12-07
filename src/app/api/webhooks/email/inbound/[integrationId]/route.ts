import { NextResponse } from "next/server";
import { handleGenericInboundEmail } from "@/server/integrations/webhooks-inbound";
import { errorResponse } from "@/server/http";

export const runtime = "nodejs";

export async function POST(request: Request, { params }: { params: Promise<{ integrationId: string }> }) {
  try {
    const { integrationId } = await params;
    const raw = await request.text();
    if (raw.length > 5_000_000) return NextResponse.json({ error: "Payload too large" }, { status: 413 });
    const res = await handleGenericInboundEmail(integrationId, raw, request.headers.get("x-signature-256"));
    return NextResponse.json({ ok: true, ...res });
  } catch (error) {
    return errorResponse(error);
  }
}
