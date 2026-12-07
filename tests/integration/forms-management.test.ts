import { describe, expect, it } from "vitest";
import type { Form } from "@/generated/prisma/client";
import { prisma } from "@/server/db";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { createTimingToken } from "@/server/forms/spam";
import { defaultFormFields } from "@/server/forms/fields";
import {
  createForm,
  deleteForm,
  duplicateForm,
  getForm,
  getFormEditorOptions,
  listFormSubmissions,
  listForms,
  saveFormFields,
  saveFormSettings,
  setFormStatus,
  type FormSettingsInput,
} from "@/server/services/form.service";
import { submitForm } from "@/server/services/form-submission.service";
import { createOrgWithUsers } from "./factories";

let ipSeq = 0;
const hosted = () => ({
  ip: `10.30.${Math.floor(++ipSeq / 250)}.${(ipSeq % 250) + 1}`,
  origin: "http://localhost:3999",
  referer: null,
  firstPartyHosts: ["localhost:3999"],
});
const body = (form: Pick<Form, "id">, values: Record<string, unknown>) => ({ _t: createTimingToken(form.id, Date.now() - 5000), _hp: "", ...values });

function settingsOf(form: Form, overrides: Partial<FormSettingsInput> = {}): FormSettingsInput {
  return {
    name: form.name,
    description: form.description,
    status: form.status,
    submitLabel: form.submitLabel,
    successMessage: form.successMessage,
    redirectUrl: form.redirectUrl,
    sourceId: form.sourceId,
    defaultStageId: form.defaultStageId,
    defaultTagIds: form.defaultTagIds,
    assignment: form.assignToUserId ? "user" : form.autoAssign ? "auto" : "none",
    assignToUserId: form.assignToUserId,
    enableHoneypot: form.enableHoneypot,
    requireConsent: form.requireConsent,
    consentText: form.consentText,
    allowedDomains: form.allowedDomains,
    ...overrides,
  };
}

describe("form management", () => {
  it("creates forms with default fields, a unique slug and the Website Form source", async () => {
    const { org, users } = await createOrgWithUsers(["MARKETING_EXECUTIVE"]);
    const ctx = users.MARKETING_EXECUTIVE.ctx;
    const a = await createForm(ctx, { name: "Website contact form" });
    const b = await createForm(ctx, { name: "Website contact form" });
    expect(a.slug).toMatch(/^website-contact-form-[a-z0-9]{6}$/);
    expect(b.slug).not.toBe(a.slug);
    const source = await prisma.leadSource.findFirstOrThrow({ where: { organizationId: org.id, name: "Website Form" } });
    expect(a).toMatchObject({ organizationId: org.id, status: "ACTIVE", sourceId: source.id, autoAssign: true, enableHoneypot: true, createdById: ctx.userId });
    const { fields } = await getForm(ctx, a.id);
    expect(fields.map((f) => f.id)).toEqual(["first_name", "last_name", "email", "phone", "company", "message"]);
    await expect(createForm(ctx, { name: "x" })).rejects.toBeInstanceOf(ValidationError);
    expect(await prisma.auditLog.count({ where: { organizationId: org.id, action: "form.created" } })).toBe(2);
  });

  it("validates and saves field definitions", async () => {
    const { org, users } = await createOrgWithUsers(["ORG_ADMIN"]);
    const ctx = users.ORG_ADMIN.ctx;
    const form = await createForm(ctx, { name: "Builder test" });
    await prisma.customFieldDefinition.create({
      data: { organizationId: org.id, entity: "LEAD", key: "industry", label: "Industry", type: "SELECT", options: ["Retail", "Pharma"] },
    });
    const bad = await saveFormFields(ctx, form.id, [
      { id: "msg", type: "textarea", label: "Message" },
      { id: "industry", type: "select", label: "Industry", options: ["Retail", "Mining"], mapTo: "cf:industry" },
    ]).catch((e) => e);
    expect(bad).toBeInstanceOf(ValidationError);
    expect((bad as ValidationError).fieldErrors).toMatchObject({
      fields: ["Map at least one field to First name, Full name or Email so submissions can create leads."],
      "fields.1.options": [expect.stringMatching(/must match the custom field's options/)],
    });

    const res = await saveFormFields(ctx, form.id, [
      { id: "name", type: "text", label: "Your name", required: true, mapTo: "fullName" },
      { id: "industry", type: "radio", label: "Industry", options: ["Retail", "Pharma"], mapTo: "cf:industry", placeholder: "ignored" },
      { id: "email", type: "email", label: "Email", mapTo: "email" },
    ]);
    expect(res.fields[1]).toMatchObject({ placeholder: "", options: ["Retail", "Pharma"] });
    const stored = await getForm(ctx, form.id);
    expect(stored.fields.map((f) => [f.id, f.mapTo])).toEqual([
      ["name", "fullName"],
      ["industry", "cf:industry"],
      ["email", "email"],
    ]);
  });

  it("validates settings: redirect URL, consent text, domains and referenced records", async () => {
    const { org, users } = await createOrgWithUsers(["ORG_ADMIN", "SALES_EXECUTIVE"]);
    const ctx = users.ORG_ADMIN.ctx;
    const form = await createForm(ctx, { name: "Settings test" });
    const fail = async (overrides: Partial<FormSettingsInput>): Promise<ValidationError> => {
      try {
        await saveFormSettings(ctx, form.id, settingsOf(form, overrides));
      } catch (error) {
        expect(error).toBeInstanceOf(ValidationError);
        return error as ValidationError;
      }
      throw new Error("expected a validation error");
    };

    expect((await fail({ redirectUrl: "javascript:alert(1)" })).fieldErrors).toHaveProperty("redirectUrl");
    expect((await fail({ requireConsent: true, consentText: "" })).fieldErrors).toHaveProperty("consentText");
    expect((await fail({ allowedDomains: "example.com\nnot a domain" })).fieldErrors).toHaveProperty("allowedDomains");
    expect((await fail({ assignment: "user", assignToUserId: null })).fieldErrors).toHaveProperty("assignToUserId");
    expect((await fail({ defaultStageId: "missing-stage" })).fieldErrors).toHaveProperty("defaultStageId");

    const saved = await saveFormSettings(
      ctx,
      form.id,
      settingsOf(form, {
        name: "Renamed",
        redirectUrl: "https://acme.example/thanks",
        allowedDomains: ["https://www.Acme.example/contact", "*.partner.in"],
        assignment: "user",
        assignToUserId: users.SALES_EXECUTIVE.id,
        enableHoneypot: false,
      }),
    );
    expect(saved).toMatchObject({
      name: "Renamed",
      redirectUrl: "https://acme.example/thanks",
      allowedDomains: ["acme.example", "partner.in"],
      assignToUserId: users.SALES_EXECUTIVE.id,
      autoAssign: false,
      enableHoneypot: false,
    });
    const unassigned = await saveFormSettings(ctx, form.id, settingsOf(saved, { assignment: "none" }));
    expect(unassigned).toMatchObject({ assignToUserId: null, autoAssign: false });
    expect(await prisma.auditLog.count({ where: { organizationId: org.id, action: "form.settings_updated" } })).toBe(2);
  });

  it("duplicates forms as inactive copies and deletes forms but keeps their leads", async () => {
    const { org, users } = await createOrgWithUsers(["MARKETING_EXECUTIVE"]);
    const ctx = users.MARKETING_EXECUTIVE.ctx;
    const form = await createForm(ctx, { name: "Original" });
    await saveFormSettings(ctx, form.id, settingsOf(form, { submitLabel: "Send", allowedDomains: "example.com" }));
    const copy = await duplicateForm(ctx, form.id);
    expect(copy).toMatchObject({ name: "Original (copy)", status: "INACTIVE", submitLabel: "Send", allowedDomains: ["example.com"], submissionCount: 0 });
    expect(copy.slug).not.toBe(form.slug);
    expect(copy.fields).toEqual(defaultFormFields());

    const res = await submitForm(form.slug, body(form, { first_name: "Kept", email: "kept@example.com" }), hosted());
    expect(res.status).toBe("ACCEPTED");
    await deleteForm(ctx, form.id);
    await expect(getForm(ctx, form.id)).rejects.toBeInstanceOf(NotFoundError);
    expect(await prisma.formSubmission.count({ where: { formId: form.id } })).toBe(0);
    expect(await prisma.lead.count({ where: { id: res.leadId! } })).toBe(1);
    expect((await listForms(ctx)).map((f) => f.id)).toEqual([copy.id]);
    expect(await prisma.auditLog.count({ where: { organizationId: org.id, action: "form.deleted" } })).toBe(1);
  });

  it("lists forms with last submission and submissions with status filters", async () => {
    const { users } = await createOrgWithUsers(["MARKETING_EXECUTIVE"]);
    const ctx = users.MARKETING_EXECUTIVE.ctx;
    const form = await createForm(ctx, { name: "Listed" });
    await submitForm(form.slug, body(form, { first_name: "One", email: "one@example.com" }), hosted());
    await submitForm(form.slug, body(form, { first_name: "One again", email: "one@example.com" }), hosted());
    await submitForm(form.slug, { first_name: "Spam" }, hosted());

    const [row] = await listForms(ctx, { q: "list" });
    expect(row).toMatchObject({ id: form.id, submissionCount: 2 });
    expect(row!.lastSubmissionAt).toBeInstanceOf(Date);
    expect(await listForms(ctx, { status: "INACTIVE" })).toEqual([]);

    const all = await listFormSubmissions(ctx, form.id, {});
    expect(all.total).toBe(3);
    expect(all.counts).toEqual({ ACCEPTED: 1, DUPLICATE: 1, SPAM: 1, REJECTED: 0 });
    const spam = await listFormSubmissions(ctx, form.id, { status: "SPAM", page: "1" });
    expect(spam.rows.map((r) => r.status)).toEqual(["SPAM"]);
    const dup = await listFormSubmissions(ctx, form.id, { status: "DUPLICATE" });
    expect(dup.rows[0]!.lead?.firstName).toBe("One");
    expect((await listFormSubmissions(ctx, form.id, { status: "bogus", page: "-4" })).total).toBe(3);
  });

  it("enforces forms.read / forms.manage permissions", async () => {
    const { users } = await createOrgWithUsers(["ORG_ADMIN", "SALES_MANAGER", "SALES_EXECUTIVE", "MARKETING_EXECUTIVE"]);
    const form = await createForm(users.MARKETING_EXECUTIVE.ctx, { name: "Permissions" });
    const settings = settingsOf(form);

    // Sales executives have neither forms.read nor forms.manage.
    const exec = users.SALES_EXECUTIVE.ctx;
    await expect(createForm(exec, { name: "Nope" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listForms(exec)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getForm(exec, form.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveFormFields(exec, form.id, defaultFormFields())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveFormSettings(exec, form.id, settings)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setFormStatus(exec, form.id, "INACTIVE")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(duplicateForm(exec, form.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(deleteForm(exec, form.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listFormSubmissions(exec, form.id)).rejects.toBeInstanceOf(ForbiddenError);

    // Sales managers can view but not change forms.
    const manager = users.SALES_MANAGER.ctx;
    expect((await listForms(manager)).map((f) => f.id)).toContain(form.id);
    expect((await getForm(manager, form.id)).form.id).toBe(form.id);
    expect((await getFormEditorOptions(manager)).stages.length).toBeGreaterThan(0);
    await expect(createForm(manager, { name: "Nope" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveFormSettings(manager, form.id, settings)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(deleteForm(manager, form.id)).rejects.toBeInstanceOf(ForbiddenError);

    // Admins and marketing can manage.
    expect((await setFormStatus(users.ORG_ADMIN.ctx, form.id, "INACTIVE")).status).toBe("INACTIVE");
    expect((await setFormStatus(users.MARKETING_EXECUTIVE.ctx, form.id, "ACTIVE")).status).toBe("ACTIVE");
  });

  it("isolates forms between organisations", async () => {
    const a = await createOrgWithUsers(["ORG_ADMIN", "SALES_EXECUTIVE"]);
    const b = await createOrgWithUsers(["ORG_ADMIN"]);
    const formA = await createForm(a.users.ORG_ADMIN.ctx, { name: "Org A form" });
    await submitForm(formA.slug, body(formA, { first_name: "Private", email: "private@example.com" }), hosted());
    const adminB = b.users.ORG_ADMIN.ctx;

    expect((await listForms(adminB)).map((f) => f.id)).not.toContain(formA.id);
    await expect(getForm(adminB, formA.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(listFormSubmissions(adminB, formA.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(saveFormFields(adminB, formA.id, defaultFormFields())).rejects.toBeInstanceOf(NotFoundError);
    await expect(saveFormSettings(adminB, formA.id, settingsOf(formA))).rejects.toBeInstanceOf(NotFoundError);
    await expect(setFormStatus(adminB, formA.id, "INACTIVE")).rejects.toBeInstanceOf(NotFoundError);
    await expect(duplicateForm(adminB, formA.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteForm(adminB, formA.id)).rejects.toBeInstanceOf(NotFoundError);

    // Org B can't point its own form at org A's stages, tags, sources or members.
    const formB = await createForm(adminB, { name: "Org B form" });
    const [stageA, sourceA] = await Promise.all([
      prisma.leadStage.findFirstOrThrow({ where: { organizationId: a.org.id } }),
      prisma.leadSource.findFirstOrThrow({ where: { organizationId: a.org.id } }),
    ]);
    const tagA = await prisma.tag.create({ data: { organizationId: a.org.id, name: "A only" } });
    const failB = (o: Partial<FormSettingsInput>) => saveFormSettings(adminB, formB.id, settingsOf(formB, o));
    await expect(failB({ defaultStageId: stageA.id })).rejects.toBeInstanceOf(ValidationError);
    await expect(failB({ sourceId: sourceA.id })).rejects.toBeInstanceOf(ValidationError);
    await expect(failB({ defaultTagIds: [tagA.id] })).rejects.toBeInstanceOf(ValidationError);
    await expect(failB({ assignment: "user", assignToUserId: a.users.SALES_EXECUTIVE.id })).rejects.toBeInstanceOf(ValidationError);

    // Org A's data is untouched.
    const still = await prisma.form.findUniqueOrThrow({ where: { id: formA.id } });
    expect(still).toMatchObject({ status: "ACTIVE", submissionCount: 1, organizationId: a.org.id });
  });
});
