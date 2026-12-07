import { getAppSession } from "@/server/auth/session";
import { subscribeOrg } from "@/server/realtime/hub";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Server-Sent Events stream of organisation events for the signed-in user. */
export async function GET(request: Request) {
  const session = await getAppSession();
  if (!session?.ctx) return new Response("Unauthorized", { status: 401 });
  const { organizationId } = session.ctx;
  const userId = session.user.id;
  const encoder = new TextEncoder();

  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (data: string, event?: string) => {
        try {
          controller.enqueue(encoder.encode(`${event ? `event: ${event}\n` : ""}data: ${data}\n\n`));
        } catch {
          cleanup();
        }
      };
      send(JSON.stringify({ type: "connected" }));
      const unsubscribe = subscribeOrg(organizationId, (event) => {
        if (event.userId && event.userId !== userId) return;
        send(JSON.stringify(event));
      });
      const heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(`: ping\n\n`));
        } catch {
          cleanup();
        }
      }, 25_000);
      cleanup = () => {
        clearInterval(heartbeat);
        unsubscribe();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      request.signal.addEventListener("abort", () => cleanup());
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
