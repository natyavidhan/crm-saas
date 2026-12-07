import { trackOpen } from "@/server/services/unsubscribe.service";

export const runtime = "nodejs";

const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  try {
    await trackOpen(decodeURIComponent(token));
  } catch (error) {
    console.error("[tracking] open failed:", (error as Error).message);
  }
  return new Response(GIF, { headers: { "Content-Type": "image/gif", "Cache-Control": "no-store, max-age=0" } });
}
