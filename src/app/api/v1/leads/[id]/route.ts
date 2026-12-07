import { apiRoute, jsonBody, pick } from "@/server/api/v1";
import { leadOut } from "@/server/api/serializers";
import { assignLead, changeLeadStage, getLead, updateLead } from "@/server/services/lead.service";
import { ValidationError } from "@/server/errors";

type Params = { id: string };

export const GET = apiRoute<Params>("leads:read", async ({ ctx }, _request, { id }) => {
  const { lead, scoring } = await getLead(ctx, id);
  return { data: { ...leadOut(lead), scoreFactors: scoring.factors } };
});

const FIELDS = ["firstName", "lastName", "email", "phone", "companyName", "jobTitle", "website", "city", "state", "country", "postalCode", "sourceId", "estimatedValue", "description", "emailOptIn", "whatsappOptIn", "customFields"];

/** PATCH /api/v1/leads/{id} – partial update; `stageId` moves the stage, `ownerId` reassigns ("auto" = assignment rules). */
export const PATCH = apiRoute<Params>("leads:write", async ({ ctx }, request, { id }) => {
  const body = await jsonBody(request);
  const fields = pick(body, FIELDS);
  if (!Object.keys(fields).length && body.stageId === undefined && body.ownerId === undefined) throw new ValidationError("Nothing to update.");
  if (Object.keys(fields).length) await updateLead(ctx, id, fields);
  if (typeof body.stageId === "string") await changeLeadStage(ctx, id, body.stageId);
  if (body.ownerId !== undefined) {
    if (body.ownerId !== null && typeof body.ownerId !== "string") throw new ValidationError("ownerId must be a user id, \"auto\" or null.");
    await assignLead(ctx, id, body.ownerId as string | null);
  }
  const { lead } = await getLead(ctx, id);
  return { data: leadOut(lead) };
});
