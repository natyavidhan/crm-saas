import { NextResponse } from "next/server";
import { getAppSession } from "@/server/auth/session";
import { completeGoogleConnection, verifyGoogleState } from "@/server/services/calendar-sync.service";
import { appUrl } from "@/server/env";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getAppSession();
  if (!session?.ctx) return NextResponse.redirect(appUrl("/login"));
  const url = new URL(request.url);
  const error = url.searchParams.get("error");
  if (error) return NextResponse.redirect(appUrl(`/calendar?google=error&reason=${encodeURIComponent(error)}`));
  try {
    verifyGoogleState(url.searchParams.get("state") ?? "", session.ctx);
    await completeGoogleConnection(session.ctx, url.searchParams.get("code") ?? "");
    return NextResponse.redirect(appUrl("/calendar?google=connected"));
  } catch (e) {
    console.error("[google] OAuth callback failed:", e);
    return NextResponse.redirect(appUrl(`/calendar?google=error&reason=${encodeURIComponent((e as Error).message)}`));
  }
}
