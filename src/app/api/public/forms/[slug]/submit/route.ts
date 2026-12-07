import { NextResponse, type NextRequest } from "next/server";
import { errorResponse } from "@/server/http";
import { appUrl } from "@/server/env";
import { ForbiddenError, NotFoundError, RateLimitError, ValidationError } from "@/server/errors";
import { clientIp } from "@/server/security/rate-limit";
import { getFormAccessPolicy, submitForm } from "@/server/services/form-submission.service";
import { corsHeaders } from "@/server/forms/domains";
import { PREFLIGHT_HEADERS, firstPartyHosts, prefersHtml, readSubmissionPayload, withHeaders } from "@/server/forms/http";

type Params = { params: Promise<{ slug: string }> };

async function cors(request: NextRequest, slug: string) {
  const policy = await getFormAccessPolicy(slug);
  return corsHeaders(request.headers.get("origin"), policy?.allowedDomains ?? [], firstPartyHosts(request.headers, appUrl()));
}

export async function OPTIONS(request: NextRequest, { params }: Params) {
  const { slug } = await params;
  return new NextResponse(null, { status: 204, headers: { ...(await cors(request, slug)), ...PREFLIGHT_HEADERS } });
}

/** Where a plain (no-JS) HTML form post is sent after an error. */
function errorRedirect(slug: string, error: unknown) {
  if (error instanceof NotFoundError) return appUrl(`/f/${slug}`);
  const code =
    error instanceof ValidationError ? "invalid" : error instanceof RateLimitError ? "rate_limited" : error instanceof ForbiddenError ? "forbidden" : "server";
  return appUrl(`/f/${slug}?error=${code}`);
}

/**
 * Public submission endpoint. Accepts JSON (fetch / API clients) and urlencoded or multipart form
 * posts. Plain HTML form posts are answered with a 303 redirect (success page or redirect URL).
 */
export async function POST(request: NextRequest, { params }: Params) {
  const { slug } = await params;
  const html = prefersHtml(request);
  const corsHeaderValues = await cors(request, slug);
  try {
    const payload = await readSubmissionPayload(request);
    const result = await submitForm(slug, payload, {
      ip: clientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
      origin: request.headers.get("origin"),
      referer: request.headers.get("referer"),
      firstPartyHosts: firstPartyHosts(request.headers, appUrl()),
    });
    if (html) return NextResponse.redirect(result.redirectUrl ?? appUrl(`/f/${slug}?submitted=1`), 303);
    return NextResponse.json(
      { ok: true, message: result.message, redirectUrl: result.redirectUrl },
      { status: 200, headers: { ...corsHeaderValues, "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (html) return NextResponse.redirect(errorRedirect(slug, error), 303);
    return withHeaders(errorResponse(error), { ...corsHeaderValues, "Cache-Control": "no-store" });
  }
}
