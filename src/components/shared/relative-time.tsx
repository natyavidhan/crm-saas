"use client";

import { formatDateTime, formatRelative } from "@/lib/format";

/**
 * Relative timestamp ("5 minutes ago") with the absolute date in the tooltip. Server and browser
 * render it a moment apart (and possibly in different time zones), so the text is allowed to
 * differ during hydration instead of forcing a client re-render of the whole tree.
 */
export function RelativeTime({ date, className }: { date: string | Date; className?: string }) {
  const iso = typeof date === "string" ? date : date.toISOString();
  return (
    <time dateTime={iso} title={formatDateTime(iso)} className={className} suppressHydrationWarning>
      {formatRelative(iso)}
    </time>
  );
}
