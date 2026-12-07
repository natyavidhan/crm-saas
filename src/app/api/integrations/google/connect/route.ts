import { NextResponse } from "next/server";
import { getAppSession } from "@/server/auth/session";
import { buildGoogleAuthUrl } from "@/server/services/calendar-sync.service";
import { appUrl } from "@/server/env";

export const runtime = "nodejs";

export async function GET() {
  const session = await getAppSession();
  if (!session?.ctx) return NextResponse.redirect(appUrl("/login"));
  try {
    return NextResponse.redirect(buildGoogleAuthUrl(session.ctx));
  } catch (error) {
    return NextResponse.redirect(appUrl(`/calendar?google=error&reason=${encodeURIComponent((error as Error).message)}`));
  }
}
