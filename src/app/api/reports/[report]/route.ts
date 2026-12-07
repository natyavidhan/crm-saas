import { format } from "date-fns";
import { getAppSession } from "@/server/auth/session";
import { errorResponse } from "@/server/http";
import { NotFoundError, UnauthorizedError, ValidationError } from "@/server/errors";
import { enforceRateLimit } from "@/server/security/rate-limit";
import { assertReportAccess } from "@/server/reports/filters";
import { runReport } from "@/server/reports/registry";
import { reportToCsv } from "@/server/reports/export-csv";
import { reportToPdf } from "@/server/reports/export-pdf";
import { isReportKey } from "@/server/reports/types";

export const runtime = "nodejs";

/**
 * GET /api/reports/:report?format=csv|pdf&range=…&from=…&to=…&owner=…&pipeline=…&source=…&channel=…
 * Session + `reports.read.all` / `reports.read.own` (own-only users always get their own records).
 */
export async function GET(request: Request, { params }: { params: Promise<{ report: string }> }) {
  try {
    const session = await getAppSession();
    if (!session?.ctx) throw new UnauthorizedError();
    const { report } = await params;
    if (!isReportKey(report)) throw new NotFoundError("Report");
    assertReportAccess(session.ctx);
    const url = new URL(request.url);
    const kind = url.searchParams.get("format") ?? "csv";
    if (kind !== "csv" && kind !== "pdf") throw new ValidationError("Choose format=csv or format=pdf.", { format: ["Must be csv or pdf"] });
    await enforceRateLimit(`report-export:${session.user.id}`, 30, 60 * 10, "Too many report downloads. Please wait a few minutes and try again.");

    const { data } = await runReport(session.ctx, report, Object.fromEntries(url.searchParams));
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const fileName = `${report}-report-${format(new Date(data.generatedAt), "yyyy-MM-dd")}`;
    if (kind === "csv") {
      return new Response(reportToCsv(data, timeZone), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="${fileName}.csv"`,
          "Cache-Control": "private, no-store",
        },
      });
    }
    const pdf = await reportToPdf(data, timeZone);
    return new Response(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": String(pdf.length),
        "Content-Disposition": `attachment; filename="${fileName}.pdf"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
