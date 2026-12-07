import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import type { Form } from "@/generated/prisma/client";
import { prisma } from "@/server/db";
import type { Ctx } from "@/server/context";
import { ForbiddenError, NotFoundError, RateLimitError, ValidationError } from "@/server/errors";
import { createTimingToken } from "@/server/forms/spam";
import { createEmbedToken } from "@/server/forms/embed";
import { defaultFormFields, type FormField } from "@/server/forms/fields";
import { createForm, saveFormFields, saveFormSettings, setFormStatus, type FormSettingsInput } from "@/server/services/form.service";
import { DEFAULT_SUCCESS_MESSAGE, SUBMISSION_RATE_LIMITS, getPublicDefinition, hashIp, submitForm, type SubmitContext } from "@/server/services/form-submission.service";
import { createOrgWithUsers } from "./factories";

// ───────────── helpers ─────────────

const APP_HOSTS = ["localhost:3999"]; // APP_URL host in tests/integration/test-env.ts
let ipSeq = 0;
const nextIp = () => {
  ipSeq++;
  return `10.20.${Math.floor(ipSeq / 250)}.${(ipSeq % 250) + 1}`;
};

const hosted = (extra: Partial<SubmitContext> = {}): SubmitContext => ({
  ip: nextIp(),
  userAgent: "vitest-browser/1.0",
  origin: "http://localhost:3999",
  referer: "http://localhost:3999/f/form",
  firstPartyHosts: APP_HOSTS,
  ...extra,
});

/** Submission body with a timing token issued `ageMs` ago and an empty honeypot. */
const body = (form: Pick<Form, "id">, values: Record<string, unknown>, ageMs = 5_000) => ({ _t: createTimingToken(form.id, Date.now() - ageMs), _hp: "", ...values });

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

async function setup() {
  const res = await createOrgWithUsers(["ORG_ADMIN", "SALES_MANAGER", "SALES_EXECUTIVE", "MARKETING_EXECUTIVE"]);
  const marketing = res.users.MARKETING_EXECUTIVE.ctx;
  const form = await createForm(marketing, { name: "Contact us" });
  return { ...res, marketing, form };
}

async function withFields(ctx: Ctx, form: Form, extra: FormField[]) {
  await saveFormFields(ctx, form.id, [...defaultFormFields(), ...extra]);
}

const f = (id: string, type: FormField["type"], extra: Partial<FormField> = {}): FormField => ({
  id,
  type,
  label: id,
  placeholder: "",
  helpText: "",
  required: false,
  options: [],
  defaultValue: "",
  mapTo: "",
  ...extra,
});

// ───────────── tests ─────────────

describe("public form submissions", () => {
  it("creates an assigned lead with attribution, outbox events and a timeline entry", async () => {
    const { org, users, form } = await setup();
    const ctx = hosted();
    const res = await submitForm(
      form.slug,
      body(form, {
        first_name: "Asha",
        last_name: "Rao",
        email: "Asha.Form@Example.com",
        phone: "98765 43210",
        company: "Rao Traders",
        message: "Need a quote for 40 units",
        utm_source: "google",
        utm_medium: "cpc",
        utm_campaign: "diwali",
        referrer: "https://www.google.com/",
        page_url: "https://acme.example/contact?utm_source=google",
      }),
      ctx,
    );
    expect(res).toMatchObject({ status: "ACCEPTED", contactId: null, message: DEFAULT_SUCCESS_MESSAGE, redirectUrl: null });

    const lead = await prisma.lead.findUniqueOrThrow({ where: { id: res.leadId! }, include: { source: true } });
    expect(lead).toMatchObject({
      organizationId: org.id,
      firstName: "Asha",
      lastName: "Rao",
      email: "Asha.Form@Example.com",
      emailNormalized: "asha.form@example.com",
      phoneNormalized: "919876543210",
      companyName: "Rao Traders",
      description: "Need a quote for 40 units",
      utmSource: "google",
      utmMedium: "cpc",
      utmCampaign: "diwali",
      referrer: "https://www.google.com/",
      landingPage: "https://acme.example/contact?utm_source=google",
      createdById: null,
    });
    expect(lead.source?.name).toBe("Website Form");
    // Default "Round robin – sales team" rule picks one of the sales users.
    expect([users.SALES_MANAGER.id, users.SALES_EXECUTIVE.id]).toContain(lead.ownerId);

    const events = await prisma.domainEvent.findMany({ where: { organizationId: org.id }, orderBy: { createdAt: "asc" } });
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(["lead.created", "lead.assigned", "form.submitted"]));
    expect(events.find((e) => e.type === "lead.created")!.payload).toMatchObject({ origin: "form", formId: form.id });
    const submitted = events.find((e) => e.type === "form.submitted")!;
    expect(submitted).toMatchObject({ entityType: "lead", entityId: lead.id });
    expect(submitted.payload).toMatchObject({
      formId: form.id,
      formName: "Contact us",
      submissionId: res.submissionId,
      leadId: lead.id,
      contactId: null,
      isDuplicate: false,
      data: { first_name: "Asha", email: "Asha.Form@Example.com", company: "Rao Traders" },
    });

    const submission = await prisma.formSubmission.findUniqueOrThrow({ where: { id: res.submissionId } });
    expect(submission).toMatchObject({ status: "ACCEPTED", leadId: lead.id, utmSource: "google", utmCampaign: "diwali", userAgent: "vitest-browser/1.0" });
    expect(submission.ipHash).toBe(hashIp(ctx.ip));
    expect(JSON.stringify(submission)).not.toContain(ctx.ip);

    const activity = await prisma.activity.findFirstOrThrow({ where: { leadId: lead.id, type: "FORM_SUBMITTED" } });
    expect(activity).toMatchObject({ title: "Submitted form “Contact us”", actorType: "PUBLIC", actorId: null });
    expect(activity.body).toContain("Email: Asha.Form@Example.com");
    expect(activity.body).toContain("Message: Need a quote for 40 units");
    expect((await prisma.form.findUniqueOrThrow({ where: { id: form.id } })).submissionCount).toBe(1);
  });

  it("applies the form's stage, tags, source, owner, consent and custom-field mapping", async () => {
    const { org, users, marketing, form } = await setup();
    const [stage, referral] = await Promise.all([
      prisma.leadStage.findFirstOrThrow({ where: { organizationId: org.id, name: "Qualified" } }),
      prisma.leadSource.findFirstOrThrow({ where: { organizationId: org.id, name: "Referral" } }),
    ]);
    const tag = await prisma.tag.create({ data: { organizationId: org.id, name: "Inbound" } });
    await prisma.customFieldDefinition.create({
      data: { organizationId: org.id, entity: "LEAD", key: "budget_range", label: "Budget range", type: "SELECT", options: ["Low", "High"] },
    });
    await withFields(marketing, form, [
      f("budget", "select", { mapTo: "cf:budget_range", options: ["Low", "High"] }),
      f("news", "checkbox", { mapTo: "emailOptIn", label: "Email me updates" }),
      f("campaign", "hidden", { defaultValue: "spring" }),
    ]);
    await saveFormSettings(
      marketing,
      form.id,
      settingsOf(form, {
        defaultStageId: stage.id,
        sourceId: referral.id,
        defaultTagIds: [tag.id],
        assignment: "user",
        assignToUserId: users.SALES_EXECUTIVE.id,
        requireConsent: true,
        consentText: "I agree to be contacted.",
        redirectUrl: "https://acme.example/thanks",
      }),
    );

    const values = { first_name: "Meera", email: "meera@example.com", budget: "High", news: "on", campaign: "visitor-tampered" };
    await expect(submitForm(form.slug, body(form, values), hosted())).rejects.toMatchObject({ fieldErrors: { _consent: ["Please accept to continue."] } });

    const res = await submitForm(form.slug, body(form, { ...values, _consent: "true" }), hosted());
    expect(res).toMatchObject({ status: "ACCEPTED", redirectUrl: "https://acme.example/thanks" });
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id: res.leadId! }, include: { tags: true } });
    expect(lead).toMatchObject({ stageId: stage.id, sourceId: referral.id, ownerId: users.SALES_EXECUTIVE.id, emailOptIn: true, customFields: { budget_range: "High" } });
    expect(lead.tags.map((t) => t.tagId)).toEqual([tag.id]);
    const submission = await prisma.formSubmission.findUniqueOrThrow({ where: { id: res.submissionId } });
    expect(submission.data).toMatchObject({ budget: "High", news: true, campaign: "spring", _consent: true });
  });

  it("attaches repeat submissions to the existing lead instead of creating another", async () => {
    const { org, marketing, form } = await setup();
    await withFields(marketing, form, [f("news", "checkbox", { mapTo: "emailOptIn" })]);
    const first = await submitForm(form.slug, body(form, { first_name: "Ravi", email: "ravi@example.com", phone: "9811111111" }), hosted());
    expect(first.status).toBe("ACCEPTED");

    // Same normalised email (different case), now opting in to email.
    const again = await submitForm(form.slug, body(form, { first_name: "Ravi K", email: "RAVI@example.com", news: true, message: "Following up" }), hosted());
    expect(again).toMatchObject({ status: "DUPLICATE", leadId: first.leadId, contactId: null });
    // Same phone in another format.
    const byPhone = await submitForm(form.slug, body(form, { first_name: "R", email: "other@example.com", phone: "+91 98111 11111" }), hosted());
    expect(byPhone).toMatchObject({ status: "DUPLICATE", leadId: first.leadId });

    expect(await prisma.lead.count({ where: { organizationId: org.id } })).toBe(1);
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id: first.leadId! } });
    expect(lead.firstName).toBe("Ravi"); // existing data is not overwritten…
    expect(lead.emailOptIn).toBe(true); // …but new consent is recorded
    const subs = await prisma.formSubmission.findMany({ where: { formId: form.id }, orderBy: { createdAt: "asc" } });
    expect(subs.map((s) => [s.status, s.leadId])).toEqual([
      ["ACCEPTED", first.leadId],
      ["DUPLICATE", first.leadId],
      ["DUPLICATE", first.leadId],
    ]);
    const activities = await prisma.activity.findMany({ where: { leadId: first.leadId!, type: "FORM_SUBMITTED" }, orderBy: { occurredAt: "asc" } });
    expect(activities.map((a) => a.title)).toEqual(["Submitted form “Contact us”", "Submitted form “Contact us” again", "Submitted form “Contact us” again"]);
    const events = await prisma.domainEvent.findMany({ where: { organizationId: org.id, type: "form.submitted" }, orderBy: { createdAt: "asc" } });
    expect(events.map((e) => (e.payload as { isDuplicate: boolean }).isDuplicate)).toEqual([false, true, true]);
    expect(await prisma.domainEvent.count({ where: { organizationId: org.id, type: "lead.updated", entityId: first.leadId! } })).toBe(1);
    expect((await prisma.form.findUniqueOrThrow({ where: { id: form.id } })).submissionCount).toBe(3);
  });

  it("logs a submission from an existing contact on the contact", async () => {
    const { org, form } = await setup();
    const contact = await prisma.contact.create({
      data: { organizationId: org.id, firstName: "Kavya", email: "kavya@example.com", emailNormalized: "kavya@example.com" },
    });
    const res = await submitForm(form.slug, body(form, { first_name: "Kavya", email: "kavya@example.com", message: "Reorder please" }), hosted());
    expect(res).toMatchObject({ status: "DUPLICATE", leadId: null, contactId: contact.id });
    expect(await prisma.lead.count({ where: { organizationId: org.id } })).toBe(0);
    const activity = await prisma.activity.findFirstOrThrow({ where: { contactId: contact.id, type: "FORM_SUBMITTED" } });
    expect(activity.body).toContain("Message: Reorder please");
    const submission = await prisma.formSubmission.findUniqueOrThrow({ where: { id: res.submissionId } });
    expect(submission.data).toMatchObject({ _contactId: contact.id });
    const event = await prisma.domainEvent.findFirstOrThrow({ where: { organizationId: org.id, type: "form.submitted" } });
    expect(event).toMatchObject({ entityType: "contact", entityId: contact.id });
    expect(event.payload).toMatchObject({ contactId: contact.id, leadId: null, isDuplicate: true });
  });

  it("stores spam without creating leads and answers like a success", async () => {
    const { org, form } = await setup();
    const valid = { first_name: "Bot", email: "bot@spam.example" };
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ ...body(form, valid), _hp: "http://spam.example" }, /Honeypot/],
      [{ ...valid }, /Missing timing token/],
      [body(form, valid, 600), /too quickly/],
      [body(form, valid, 25 * 60 * 60 * 1000), /expired/],
      [{ ...valid, _t: createTimingToken("another-form", Date.now() - 5000) }, /another form/],
    ];
    for (const [payload, reason] of cases) {
      const res = await submitForm(form.slug, payload, hosted());
      expect(res).toMatchObject({ status: "SPAM", leadId: null, message: DEFAULT_SUCCESS_MESSAGE });
      const row = await prisma.formSubmission.findUniqueOrThrow({ where: { id: res.submissionId } });
      expect(row.spamReason).toMatch(reason);
    }
    // Spam is checked before validation: even an empty spam body is "accepted".
    expect((await submitForm(form.slug, { _hp: "x" }, hosted())).status).toBe("SPAM");
    expect(await prisma.lead.count({ where: { organizationId: org.id } })).toBe(0);
    expect(await prisma.domainEvent.count({ where: { organizationId: org.id, type: "form.submitted" } })).toBe(0);
    expect((await prisma.form.findUniqueOrThrow({ where: { id: form.id } })).submissionCount).toBe(0);
  });

  it("rejects unknown and inactive forms", async () => {
    const { org, marketing, form } = await setup();
    await expect(submitForm("no-such-form", body(form, { first_name: "A" }), hosted())).rejects.toBeInstanceOf(NotFoundError);
    await setFormStatus(marketing, form.id, "INACTIVE");
    await expect(submitForm(form.slug, body(form, { first_name: "A", email: "a@example.com" }), hosted())).rejects.toBeInstanceOf(NotFoundError);
    await expect(getPublicDefinition(form.slug)).rejects.toBeInstanceOf(NotFoundError);
    await setFormStatus(marketing, form.id, "ACTIVE");
    await prisma.organization.update({ where: { id: org.id }, data: { status: "SUSPENDED" } });
    await expect(submitForm(form.slug, body(form, { first_name: "A", email: "a@example.com" }), hosted())).rejects.toBeInstanceOf(NotFoundError);
    expect(await prisma.formSubmission.count({ where: { formId: form.id } })).toBe(0);
  });

  it("returns field errors for invalid submissions and stores nothing", async () => {
    const { form } = await setup();
    const error = await submitForm(form.slug, body(form, { email: "nope", phone: "123" }), hosted()).catch((e) => e);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).fieldErrors).toEqual({
      first_name: ["This field is required."],
      email: ["Enter a valid email address."],
      phone: ["Enter a valid phone number (at least 7 digits)."],
    });
    expect(await prisma.formSubmission.count({ where: { formId: form.id } })).toBe(0);
  });

  it("enforces allowed domains for cross-origin and embedded posts", async () => {
    const { org, marketing, form } = await setup();
    await saveFormSettings(marketing, form.id, settingsOf(form, { allowedDomains: "https://www.example.com\nshop.example.in" }));
    const saved = await prisma.form.findUniqueOrThrow({ where: { id: form.id } });
    expect(saved.allowedDomains).toEqual(["example.com", "shop.example.in"]);
    const v = (n: number) => ({ first_name: `Visitor ${n}`, email: `visitor${n}@example.org` });

    // Allowed: a subdomain posting directly, Referer-only posts, the hosted page, embeds on allowed sites.
    expect((await submitForm(form.slug, body(form, v(1)), hosted({ origin: "https://blog.example.com", referer: null }))).status).toBe("ACCEPTED");
    expect((await submitForm(form.slug, body(form, v(2)), hosted({ origin: null, referer: "https://shop.example.in/contact" }))).status).toBe("ACCEPTED");
    expect((await submitForm(form.slug, body(form, v(3)), hosted())).status).toBe("ACCEPTED");
    expect((await submitForm(form.slug, { ...body(form, v(4)), _e: createEmbedToken(form.id, "www.example.com") }, hosted())).status).toBe("ACCEPTED");

    // Refused: other sites, embeds verified on other sites, and posts without Origin/Referer.
    await expect(submitForm(form.slug, body(form, v(5)), hosted({ origin: "https://evil.test", referer: null }))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(submitForm(form.slug, { ...body(form, v(6)), _e: createEmbedToken(form.id, "evil.test") }, hosted())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(submitForm(form.slug, body(form, v(7)), hosted({ origin: null, referer: null }))).rejects.toBeInstanceOf(ForbiddenError);

    const rejected = await prisma.formSubmission.findMany({ where: { formId: form.id, status: "REJECTED" }, orderBy: { createdAt: "asc" } });
    expect(rejected.map((r) => r.spamReason)).toEqual([
      "Posted from evil.test, which is not an allowed domain",
      "Embedded on evil.test, which is not an allowed domain",
      "No Origin or Referer header – the sending website could not be verified",
    ]);
    expect(rejected.every((r) => r.leadId === null)).toBe(true);
    expect(await prisma.lead.count({ where: { organizationId: org.id } })).toBe(4);
  });

  it("rate limits per visitor and answers 429 with Retry-After", async () => {
    const { form } = await setup();
    const ip = nextIp();
    const { limit } = SUBMISSION_RATE_LIMITS.perIp;
    for (let i = 0; i < limit; i++) {
      await submitForm(form.slug, body(form, { first_name: `Rate ${i}`, email: `rate${i}@example.com` }), hosted({ ip }));
    }
    const error = await submitForm(form.slug, body(form, { first_name: "Over", email: "over@example.com" }), hosted({ ip })).catch((e) => e);
    expect(error).toBeInstanceOf(RateLimitError);
    expect((error as RateLimitError).retryAfterSeconds).toBeGreaterThan(0);
    // Other visitors are unaffected.
    expect((await submitForm(form.slug, body(form, { first_name: "Other", email: "other@example.com" }), hosted())).status).toBe("ACCEPTED");

    // Through the route handler: 429 + Retry-After, CORS headers kept.
    const { POST } = await import("@/app/api/public/forms/[slug]/submit/route");
    const res = await POST(
      new NextRequest(`http://localhost:3999/api/public/forms/${form.slug}/submit`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", "x-forwarded-for": ip, origin: "https://partner.example" },
        body: JSON.stringify(body(form, { first_name: "Over", email: "over2@example.com" })),
      }),
      { params: Promise.resolve({ slug: form.slug }) },
    );
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(await res.json()).toMatchObject({ code: "RATE_LIMITED" });
  });

  it("route handler: JSON, plain HTML form posts (303) and CORS preflight", async () => {
    const { form } = await setup();
    const route = await import("@/app/api/public/forms/[slug]/submit/route");
    const params = { params: Promise.resolve({ slug: form.slug }) };
    const url = `http://localhost:3999/api/public/forms/${form.slug}/submit`;

    const json = await route.POST(
      new NextRequest(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", "x-forwarded-for": nextIp(), origin: "https://partner.example" },
        body: JSON.stringify(body(form, { first_name: "Json", email: "json@example.com" })),
      }),
      params,
    );
    expect(json.status).toBe(200);
    expect(await json.json()).toEqual({ ok: true, message: DEFAULT_SUCCESS_MESSAGE, redirectUrl: null });

    const formPost = (fields: Record<string, string>) =>
      route.POST(
        new NextRequest(url, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/html,application/xhtml+xml", "x-forwarded-for": nextIp(), origin: "http://localhost:3999" },
          body: new URLSearchParams(fields).toString(),
        }),
        params,
      );
    const token = createTimingToken(form.id, Date.now() - 5000);
    const ok = await formPost({ first_name: "Html", email: "html@example.com", _t: token, _hp: "" });
    expect(ok.status).toBe(303);
    expect(ok.headers.get("location")).toBe(`http://localhost:3999/f/${form.slug}?submitted=1`);
    const invalid = await formPost({ first_name: "", email: "bad", _t: token, _hp: "" });
    expect(invalid.status).toBe(303);
    expect(invalid.headers.get("location")).toBe(`http://localhost:3999/f/${form.slug}?error=invalid`);
    expect(await prisma.lead.count({ where: { email: "html@example.com" } })).toBe(1);

    const preflight = await route.OPTIONS(
      new NextRequest(url, { method: "OPTIONS", headers: { origin: "https://partner.example", "access-control-request-method": "POST" } }),
      params,
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    expect(preflight.headers.get("access-control-allow-methods")).toContain("POST");
    expect(preflight.headers.get("access-control-allow-credentials")).toBeNull();

    // multipart/form-data posts (e.g. a website builder's form) with repeated keys.
    const multipart = new FormData();
    for (const [k, v] of Object.entries({ first_name: "Multi", email: "multi@example.com", _t: token, _hp: "" })) multipart.append(k, v);
    const mp = await route.POST(
      new NextRequest(url, { method: "POST", headers: { accept: "application/json", "x-forwarded-for": nextIp(), origin: "http://localhost:3999" }, body: multipart }),
      params,
    );
    expect(mp.status).toBe(200);
    expect(await prisma.lead.count({ where: { email: "multi@example.com" } })).toBe(1);

    const missing = await route.POST(
      new NextRequest("http://localhost:3999/api/public/forms/missing-form/submit", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": nextIp() }, body: "{}" }),
      { params: Promise.resolve({ slug: "missing-form" }) },
    );
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: "NOT_FOUND" });
  });

  it("serves the public definition (with a timing token) and the embed loader", async () => {
    const { marketing, form } = await setup();
    await withFields(marketing, form, [f("campaign", "hidden", { defaultValue: "secret-campaign" })]);
    const definition = await import("@/app/api/public/forms/[slug]/route");
    const res = await definition.GET(
      new NextRequest(`http://localhost:3999/api/public/forms/${form.slug}`, { headers: { origin: "https://partner.example", "x-forwarded-for": nextIp() } }),
      { params: Promise.resolve({ slug: form.slug }) },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const json = (await res.json()) as { token: string; fields: { id: string }[]; tokenField: string; honeypotField: string | null };
    expect(json.fields.map((x) => x.id)).toEqual(["first_name", "last_name", "email", "phone", "company", "message"]);
    expect(JSON.stringify(json)).not.toContain("secret-campaign");
    expect(json).toMatchObject({ tokenField: "_t", honeypotField: "_hp" });
    // The served token is valid for a submission once 2 seconds have passed.
    const later = await submitForm(form.slug, { first_name: "Headless", email: "headless@example.com", _t: json.token }, hosted({ now: Date.now() + 3000 }));
    expect(later.status).toBe("ACCEPTED");
    const sub = await prisma.formSubmission.findUniqueOrThrow({ where: { id: later.submissionId } });
    expect(sub.data).toMatchObject({ campaign: "secret-campaign" });

    const embed = await import("@/app/api/public/forms/[slug]/embed.js/route");
    const script = await embed.GET(new NextRequest(`http://localhost:3999/api/public/forms/${form.slug}/embed.js`), { params: Promise.resolve({ slug: form.slug }) });
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toContain("javascript");
    expect(script.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    const source = await script.text();
    expect(source).toContain(`var SLUG = "${form.slug}";`);
    expect(source).toContain('var ORIGIN = "http://localhost:3999";');
    const gone = await embed.GET(new NextRequest("http://localhost:3999/api/public/forms/nope/embed.js"), { params: Promise.resolve({ slug: "nope" }) });
    expect(gone.status).toBe(404);
  });

  it("keeps the data when the lead can't be created (required custom field not on the form)", async () => {
    const { org, form } = await setup();
    await prisma.customFieldDefinition.create({
      data: { organizationId: org.id, entity: "LEAD", key: "gst_number", label: "GST number", type: "TEXT", required: true },
    });
    const res = await submitForm(form.slug, body(form, { first_name: "Nikhil", email: "nikhil@example.com" }), hosted());
    expect(res).toMatchObject({ status: "REJECTED", leadId: null, message: DEFAULT_SUCCESS_MESSAGE });
    const row = await prisma.formSubmission.findUniqueOrThrow({ where: { id: res.submissionId } });
    expect(row.spamReason).toMatch(/Lead not created: GST number is required/);
    expect(row.data).toMatchObject({ first_name: "Nikhil", email: "nikhil@example.com" });
    expect(await prisma.lead.count({ where: { organizationId: org.id } })).toBe(0);
    expect(await prisma.notification.count({ where: { organizationId: org.id, type: "form.rejected" } })).toBeGreaterThan(0);
  });
});
