import { NextResponse } from "next/server";
import { trackClick } from "@/server/services/unsubscribe.service";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  try {
    const url = await trackClick(token);
    if (url) return NextResponse.redirect(url, 302);
  } catch (error) {
    console.error("[tracking] click failed:", (error as Error).message);
  }
  return NextResponse.redirect(new URL("/", request.url), 302);
}
