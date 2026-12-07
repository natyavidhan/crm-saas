export default function EmbeddedFormNotFound() {
  return (
    <div role="alert" className="m-1 rounded-lg border bg-card px-4 py-6 text-center text-sm">
      <p className="font-medium">This form isn&apos;t available.</p>
      <p className="mt-1 text-muted-foreground">It may have been switched off or removed.</p>
    </div>
  );
}
