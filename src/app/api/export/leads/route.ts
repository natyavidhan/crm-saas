import Papa from "papaparse";
import { getAppSession } from "@/server/auth/session";
import { exportLeadRows } from "@/server/services/lead.service";
import { errorResponse } from "@/server/http";
import { UnauthorizedError } from "@/server/errors";
import { enforceRateLimit } from "@/server/security/rate-limit";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const session = await getAppSession();
    if (!session?.ctx) throw new UnauthorizedError();
    await enforceRateLimit(`export:${session.user.id}`, 20, 60 * 10);
    const params = Object.fromEntries(new URL(request.url).searchParams);
    const rows = await exportLeadRows(session.ctx, params);
    const csv = Papa.unparse(rows as Record<string, unknown>[], { escapeFormulae: true });
    return new Response(`﻿${csv}`, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="leads-${new Date().toISOString().slice(0, 10)}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
