import { apiRoute, jsonBody, paged, query } from "@/server/api/v1";
import { dealOut } from "@/server/api/serializers";
import { createDeal, getDeal, listDeals } from "@/server/services/deal.service";

const pageSize = (v: string | undefined) => Math.min(100, Math.max(10, Number(v ?? 25) || 25));

/** GET /api/v1/deals – list deals (filters: q, pipelineId, stageId, ownerId, status, closeFrom, closeTo, sort, dir, page, pageSize). */
export const GET = apiRoute("deals:read", async ({ ctx }, request) => {
  const q = query(request);
  const res = await listDeals(ctx, { ...q, pageSize: pageSize(q.pageSize) } as Parameters<typeof listDeals>[1]);
  return paged(res.rows.map(dealOut), res.total, res.page, res.pageSize);
});

/** POST /api/v1/deals – create a deal in an open stage. */
export const POST = apiRoute(
  "deals:write",
  async ({ ctx }, request) => {
    const created = await createDeal(ctx, await jsonBody(request));
    return { data: dealOut(await getDeal(ctx, created.id)) };
  },
  { status: 201 },
);
