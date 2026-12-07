"use server";

import { withCtx } from "@/server/actions/action";
import { globalSearch } from "@/server/services/search.service";
import type { SearchResult } from "@/server/services/search.service";

export type { SearchResult };

export async function globalSearchAction(query: string) {
  return withCtx((ctx) => globalSearch(ctx, String(query ?? "")));
}
