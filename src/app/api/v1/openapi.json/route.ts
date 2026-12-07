import { openApiSpec } from "@/server/api/openapi";
import { appUrl } from "@/server/env";

/** Public, unauthenticated API description. */
export function GET() {
  return Response.json(openApiSpec(appUrl()), { headers: { "Cache-Control": "public, max-age=300" } });
}
