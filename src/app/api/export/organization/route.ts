import { getAppSession } from "@/server/auth/session";
import { exportOrganizationStream } from "@/server/services/data.service";
import { errorResponse } from "@/server/http";
import { UnauthorizedError } from "@/server/errors";
import { enforceRateLimit } from "@/server/security/rate-limit";

export const runtime = "nodejs";

/** Full organisation export (JSON). Requires the data.export permission. */
export async function GET() {
  try {
    const session = await getAppSession();
    if (!session?.ctx) throw new UnauthorizedError();
    await enforceRateLimit(`org-export:${session.ctx.organizationId}`, 3, 60 * 60, "Organisation exports are limited to 3 per hour.");
    const stream = await exportOrganizationStream(session.ctx);
    const slug = (session.organization?.slug ?? "organisation").replace(/[^a-z0-9-]/gi, "");
    return new Response(stream, {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${slug}-export-${new Date().toISOString().slice(0, 10)}.json"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
