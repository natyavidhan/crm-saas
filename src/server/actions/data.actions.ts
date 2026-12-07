"use server";

import { withCtx } from "@/server/actions/action";
import { deleteOrganization, eraseDataSubject, findDataSubject } from "@/server/services/data.service";

export async function findDataSubjectAction(identifier: string) {
  return withCtx(async (ctx) => {
    const r = await findDataSubject(ctx, { identifier });
    return {
      leads: r.leads.map((l) => ({ id: l.id, name: [l.firstName, l.lastName].filter(Boolean).join(" "), email: l.email, phone: l.phone, status: l.status, createdAt: l.createdAt.toISOString() })),
      contacts: r.contacts.map((c) => ({ id: c.id, name: [c.firstName, c.lastName].filter(Boolean).join(" "), email: c.email, phone: c.phone, status: c.lifecycleStage, createdAt: c.createdAt.toISOString() })),
      conversations: r.conversations,
      retainedInvoices: r.retainedInvoices,
    };
  });
}

export async function eraseDataSubjectAction(identifier: string) {
  return withCtx((ctx) => eraseDataSubject(ctx, { identifier }));
}

export async function deleteOrganizationAction(input: { confirmName: string; password: string }) {
  return withCtx((ctx) => deleteOrganization(ctx, input));
}
