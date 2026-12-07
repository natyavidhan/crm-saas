import { NextResponse, type NextRequest } from "next/server";
import { errorResponse } from "@/server/http";
import { appUrl } from "@/server/env";
import { clientIp, enforceRateLimit } from "@/server/security/rate-limit";
import { getFormAccessPolicy, getPublicDefinition, hashIp } from "@/server/services/form-submission.service";
import { corsHeaders } from "@/server/forms/domains";
import { PREFLIGHT_HEADERS, firstPartyHosts, withHeaders } from "@/server/forms/http";

type Params = { params: Promise<{ slug: string }> };

async function cors(request: NextRequest, slug: string) {
  const policy = await getFormAccessPolicy(slug);
  return corsHeaders(request.headers.get("origin"), policy?.allowedDomains ?? [], firstPartyHosts(request.headers, appUrl()));
}

export async function OPTIONS(request: NextRequest, { params }: Params) {
  const { slug } = await params;
  return new NextResponse(null, { status: 204, headers: { ...(await cors(request, slug)), ...PREFLIGHT_HEADERS } });
}

/**
 * Public form definition for headless integrations: visible fields plus a fresh timing token
 * (`_t`) that must be sent back with the submission (no sooner than 2 s, within 24 h).
 */
export async function GET(request: NextRequest, { params }: Params) {
  const { slug } = await params;
  const headers = { ...(await cors(request, slug)), "Cache-Control": "no-store" };
  try {
    await enforceRateLimit(`form:def:${hashIp(clientIp(request.headers))}`, 60, 60);
    return NextResponse.json(await getPublicDefinition(slug), { headers });
  } catch (error) {
    return withHeaders(errorResponse(error), headers);
  }
}
