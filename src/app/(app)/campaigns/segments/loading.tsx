import { Skeleton } from "@/components/ui/skeleton";

export default function SegmentsLoading() {
  return (
    <div aria-busy="true" aria-label="Loading segments">
      <div className="flex flex-col gap-3 border-b px-4 py-4 sm:px-6">
        <Skeleton className="h-6 w-32" />
        <Skeleton className="h-4 w-full max-w-lg" />
        <Skeleton className="h-8 w-72" />
      </div>
      <div className="grid gap-3 px-4 py-4 sm:px-6">
        <Skeleton className="h-8 w-64" />
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-20 w-full" />
        ))}
      </div>
    </div>
  );
}
