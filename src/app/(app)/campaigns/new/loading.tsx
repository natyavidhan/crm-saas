import { Skeleton } from "@/components/ui/skeleton";

export default function NewCampaignLoading() {
  return (
    <div aria-busy="true" aria-label="Loading campaign editor">
      <div className="flex flex-col gap-2 border-b px-4 py-4 sm:px-6">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <div className="grid grid-cols-1 gap-6 px-4 py-4 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(300px,360px)]">
        <div className="grid content-start gap-4">
          {[40, 56, 40, 72].map((h, i) => (
            <Skeleton key={i} className="w-full" style={{ height: `${h * 4}px` }} />
          ))}
        </div>
        <div className="grid content-start gap-4">
          <Skeleton className="h-64" />
          <Skeleton className="h-80" />
        </div>
      </div>
    </div>
  );
}
