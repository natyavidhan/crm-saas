import { Skeleton } from "@/components/ui/skeleton";

export default function SuppressionLoading() {
  return (
    <div aria-busy="true" aria-label="Loading suppression list">
      <div className="flex flex-col gap-3 border-b px-4 py-4 sm:px-6">
        <Skeleton className="h-6 w-44" />
        <Skeleton className="h-4 w-full max-w-lg" />
        <Skeleton className="h-8 w-72" />
      </div>
      <div className="grid gap-3 px-4 py-4 sm:px-6">
        <div className="flex flex-wrap gap-2">
          <Skeleton className="h-8 w-64" />
          <Skeleton className="h-8 w-36" />
          <Skeleton className="h-8 w-36" />
        </div>
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-12 w-full" />
        ))}
      </div>
    </div>
  );
}
