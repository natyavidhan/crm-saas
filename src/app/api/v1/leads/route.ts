import { apiRoute, jsonBody, paged, query } from "@/server/api/v1";
import { leadOut } from "@/server/api/serializers";
import { createLead, getLead, listLeads } from "@/server/services/lead.service";

const pageSize = (v: string | undefined) => Math.min(100, Math.max(10, Number(v ?? 25) || 25));

/** GET /api/v1/leads – list leads (filters: q, stageId, sourceId, ownerId, tagId, status, scoreMin, scoreMax, createdFrom, createdTo, sort, dir, page, pageSize). */
export const GET = apiRoute("leads:read", async ({ ctx }, request) => {
  const q = query(request);
  const res = await listLeads(ctx, { ...q, pageSize: pageSize(q.pageSize) } as Parameters<typeof listLeads>[1]);
  return paged(res.rows.map(leadOut), res.total, res.page, res.pageSize);
});

/** POST /api/v1/leads – create a lead (runs duplicate detection, assignment rules and automations). */
export const POST = apiRoute(
  "leads:write",
  async ({ ctx }, request) => {
    const body = await jsonBody(request);
    const created = await createLead(ctx, body, { origin: "api" });
    const { lead } = await getLead(ctx, created.lead.id);
    // Possible duplicates are reported (the lead is still created and flagged for review).
    return { data: leadOut(lead), possibleDuplicates: { leadIds: created.duplicates.leads.map((d) => d.id), contactIds: created.duplicates.contacts.map((d) => d.id) } };
  },
  { status: 201 },
);
