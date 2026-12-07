import { apiRoute, jsonBody, pick } from "@/server/api/v1";
import { dealOut } from "@/server/api/serializers";
import { getDeal, markDealLost, markDealWon, moveDeal, updateDeal } from "@/server/services/deal.service";
import { ValidationError } from "@/server/errors";

type Params = { id: string };

export const GET = apiRoute<Params>("deals:read", async ({ ctx }, _request, { id }) => ({ data: dealOut(await getDeal(ctx, id)) }));

const FIELDS = ["title", "value", "currency", "probability", "expectedCloseDate", "ownerId", "contactId", "companyId", "description", "customFields"];

/**
 * PATCH /api/v1/deals/{id} – partial update. `stageId` moves the deal within its pipeline;
 * `status: "WON"` / `status: "LOST"` (with `lostReasonId`) closes it.
 */
export const PATCH = apiRoute<Params>("deals:write", async ({ ctx }, request, { id }) => {
  const body = await jsonBody(request);
  const fields = pick(body, FIELDS);
  if (!Object.keys(fields).length && body.stageId === undefined && body.status === undefined) throw new ValidationError("Nothing to update.");
  if (Object.keys(fields).length) await updateDeal(ctx, id, fields);
  if (typeof body.stageId === "string") await moveDeal(ctx, id, { stageId: body.stageId, lostReasonId: body.lostReasonId ?? null, lostReasonNote: body.lostReasonNote ?? null });
  if (body.status === "WON") await markDealWon(ctx, id);
  else if (body.status === "LOST") {
    if (typeof body.lostReasonId !== "string") throw new ValidationError("lostReasonId is required to mark a deal as lost.", { lostReasonId: ["Required"] });
    await markDealLost(ctx, id, body.lostReasonId, typeof body.lostReasonNote === "string" ? body.lostReasonNote : null);
  } else if (body.status !== undefined) throw new ValidationError('status can be "WON" or "LOST".');
  return { data: dealOut(await getDeal(ctx, id)) };
});
