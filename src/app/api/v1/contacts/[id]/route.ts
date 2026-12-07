import { apiRoute, jsonBody } from "@/server/api/v1";
import { contactOut } from "@/server/api/serializers";
import { getContact, updateContact } from "@/server/services/contact.service";

type Params = { id: string };

export const GET = apiRoute<Params>("contacts:read", async ({ ctx }, _request, { id }) => {
  const { contact, financials } = await getContact(ctx, id);
  return { data: { ...contactOut(contact), lifetimeValue: financials.lifetimeValue, outstanding: financials.outstanding } };
});

/** PATCH /api/v1/contacts/{id} – partial update. */
export const PATCH = apiRoute<Params>("contacts:write", async ({ ctx }, request, { id }) => {
  await updateContact(ctx, id, await jsonBody(request));
  const { contact } = await getContact(ctx, id);
  return { data: contactOut(contact) };
});
