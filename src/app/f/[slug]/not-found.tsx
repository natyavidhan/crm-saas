import { APP_NAME } from "@/lib/config";

export default function FormNotFound() {
  return (
    <main className="px-4 py-16">
      <div className="mx-auto w-full max-w-md rounded-xl border bg-card p-8 text-center">
        <h1 className="text-lg font-semibold tracking-tight">This form isn&apos;t available</h1>
        <p className="mt-2 text-sm text-muted-foreground">The link may be wrong, or the form is no longer accepting submissions.</p>
      </div>
      <p className="mt-6 text-center text-xs text-muted-foreground">Powered by {APP_NAME}</p>
    </main>
  );
}
