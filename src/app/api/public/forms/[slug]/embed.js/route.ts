import type { NextRequest } from "next/server";
import { appUrl } from "@/server/env";
import { getPublicForm } from "@/server/services/form-submission.service";
import { buildEmbedScript } from "@/server/forms/embed";

type Params = { params: Promise<{ slug: string }> };

const BASE_HEADERS = {
  "Content-Type": "text/javascript; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
  // Loaded by <script> tags on customer websites.
  "Cross-Origin-Resource-Policy": "cross-origin",
  "Access-Control-Allow-Origin": "*",
};

/** Embed loader: mounts the form iframe on the host page (see buildEmbedScript). */
export async function GET(_request: NextRequest, { params }: Params) {
  const { slug } = await params;
  const found = await getPublicForm(slug);
  if (!found) {
    return new Response(`/* Form "${slug.replace(/[^a-z0-9-]/g, "")}" was not found or is not active. */\n`, {
      status: 404,
      headers: { ...BASE_HEADERS, "Cache-Control": "no-store" },
    });
  }
  const script = buildEmbedScript({ origin: appUrl(), slug: found.form.slug, title: found.form.name });
  return new Response(script, { status: 200, headers: { ...BASE_HEADERS, "Cache-Control": "public, max-age=300" } });
}
