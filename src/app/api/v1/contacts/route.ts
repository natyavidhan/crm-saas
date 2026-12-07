import { apiRoute, jsonBody, paged, query } from "@/server/api/v1";
import { contactOut } from "@/server/api/serializers";
import { createContact, getContact, listContacts } from "@/server/services/contact.service";

const pageSize = (v: string | undefined) => Math.min(100, Math.max(10, Number(v ?? 25) || 25));

/** GET /api/v1/contacts – list contacts (filters: q, companyId, ownerId, lifecycle, tagId, archived, sort, dir, page, pageSize). */
export const GET = apiRoute("contacts:read", async ({ ctx }, request) => {
  const q = query(request);
  const res = await listContacts(ctx, { ...q, pageSize: pageSize(q.pageSize) } as Parameters<typeof listContacts>[1]);
  return paged(res.rows.map(contactOut), res.total, res.page, res.pageSize);
});

/** POST /api/v1/contacts – create a contact. */
export const POST = apiRoute(
  "contacts:write",
  async ({ ctx }, request) => {
    const created = await createContact(ctx, await jsonBody(request));
    const { contact } = await getContact(ctx, created.id);
    return { data: contactOut(contact) };
  },
  { status: 201 },
);
