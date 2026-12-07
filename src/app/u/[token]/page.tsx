import type { Metadata } from "next";
import { describeUnsubscribe } from "@/server/services/unsubscribe.service";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = { title: "Unsubscribe", robots: { index: false } };

export default async function UnsubscribePage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ done?: string }> }) {
  const { token } = await params;
  const { done } = await searchParams;
  const info = await describeUnsubscribe(token);
  return (
    <main className="grid min-h-svh place-items-center bg-muted/40 px-4">
      <div className="w-full max-w-md rounded-xl border bg-card p-6 text-center">
        {!info ? (
          <>
            <h1 className="text-lg font-semibold">Link not valid</h1>
            <p className="mt-2 text-sm text-muted-foreground">This unsubscribe link is invalid or has been altered.</p>
          </>
        ) : done || info.alreadyUnsubscribed ? (
          <>
            <h1 className="text-lg font-semibold">You&apos;re unsubscribed</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              {info.address} will no longer receive marketing messages from {info.organizationName}.
            </p>
          </>
        ) : (
          <>
            <h1 className="text-lg font-semibold">Unsubscribe from {info.organizationName}?</h1>
            <p className="mt-2 text-sm text-muted-foreground">We&apos;ll stop sending marketing messages to {info.address}.</p>
            <form method="post" action={`/api/public/unsubscribe/${encodeURIComponent(token)}`} className="mt-5">
              <Button type="submit">Unsubscribe</Button>
            </form>
          </>
        )}
      </div>
    </main>
  );
}
