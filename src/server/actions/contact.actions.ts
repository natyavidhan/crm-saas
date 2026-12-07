"use server";

import { revalidatePath } from "next/cache";
import { withCtx } from "@/server/actions/action";
import {
  archiveCompany,
  archiveContact,
  companyOptions,
  contactOptions,
  createCompany,
  createContact,
  deleteCompany,
  deleteContact,
  updateCompany,
  updateContact,
} from "@/server/services/contact.service";

export async function createContactAction(input: unknown) {
  return withCtx(async (ctx) => {
    const c = await createContact(ctx, input);
    revalidatePath("/contacts");
    return { id: c.id };
  }, "Contact created.");
}

export async function updateContactAction(id: string, input: unknown) {
  return withCtx(async (ctx) => {
    await updateContact(ctx, String(id), input);
    revalidatePath("/contacts");
    revalidatePath(`/contacts/${id}`);
    return null;
  }, "Contact updated.");
}

export async function archiveContactAction(id: string, archived: boolean) {
  return withCtx(async (ctx) => {
    await archiveContact(ctx, String(id), Boolean(archived));
    revalidatePath("/contacts");
    revalidatePath(`/contacts/${id}`);
    return null;
  }, archived ? "Contact archived." : "Contact restored.");
}

export async function deleteContactAction(id: string) {
  return withCtx(async (ctx) => {
    await deleteContact(ctx, String(id));
    revalidatePath("/contacts");
    return null;
  }, "Contact and related personal data deleted.");
}

export async function createCompanyAction(input: unknown) {
  return withCtx(async (ctx) => {
    const c = await createCompany(ctx, input);
    revalidatePath("/companies");
    return { id: c.id };
  }, "Company created.");
}

export async function updateCompanyAction(id: string, input: unknown) {
  return withCtx(async (ctx) => {
    await updateCompany(ctx, String(id), input);
    revalidatePath("/companies");
    revalidatePath(`/companies/${id}`);
    return null;
  }, "Company updated.");
}

export async function archiveCompanyAction(id: string, archived: boolean) {
  return withCtx(async (ctx) => {
    await archiveCompany(ctx, String(id), Boolean(archived));
    revalidatePath("/companies");
    revalidatePath(`/companies/${id}`);
    return null;
  }, archived ? "Company archived." : "Company restored.");
}

export async function deleteCompanyAction(id: string) {
  return withCtx(async (ctx) => {
    await deleteCompany(ctx, String(id));
    revalidatePath("/companies");
    return null;
  }, "Company deleted.");
}

export async function searchCompaniesAction(q: string) {
  return withCtx((ctx) => companyOptions(ctx, String(q ?? "")));
}

export async function searchContactsAction(q: string) {
  return withCtx((ctx) => contactOptions(ctx, String(q ?? "")));
}
