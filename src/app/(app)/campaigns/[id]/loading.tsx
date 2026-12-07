import { Skeleton } from "@/components/ui/skeleton";

export default function CampaignLoading() {
  return (
    <div aria-busy="true" aria-label="Loading campaign">
      <div className="flex flex-col gap-2 border-b px-4 py-4 sm:px-6">
        <Skeleton className="h-6 w-64 max-w-full" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <div className="grid grid-cols-1 gap-4 px-4 py-4 sm:px-6">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
          {Array.from({ length: 10 }, (_, i) => (
            <Skeleton key={i} className="h-20" />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-72" />
          ))}
        </div>
        <Skeleton className="h-48" />
      </div>
    </div>
  );
}
