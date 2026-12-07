/**
 * Public form submission pipeline: resolves the form by slug, rate-limits, checks the sending
 * site against the form's allowed domains, filters spam, validates against the form definition,
 * then creates a lead (or attaches the submission to the existing lead/contact) and records the
 * submission with a `form.submitted` outbox event. No next/* imports (shared with the worker).
 */
import type { Prisma, SubmissionStatus } from "@/generated/prisma/client";
import { prisma, tenantDb } from "@/server/db";
import { systemContext, type Ctx } from "@/server/context";
import { ForbiddenError, NotFoundError, ValidationError, isAppError } from "@/server/errors";
import { withEvents } from "@/server/events/events";
import { logActivity } from "@/server/services/activity.service";
import { createLead, findDuplicateCandidates } from "@/server/services/lead.service";
import { notifyRoles, notifyUsers } from "@/server/services/notification.service";
import { enforceRateLimit } from "@/server/security/rate-limit";
import { sha256 } from "@/server/security/crypto";
import { META_KEYS, readStoredFields, toPublicFields, type FormField } from "@/server/forms/fields";
import { coerceSubmissionValues, validateSubmission, type SubmissionValues } from "@/server/forms/validation";
import { mapSubmissionToLead, submissionSummary, type MappedLead } from "@/server/forms/mapping";
import { createTimingToken, detectSpam } from "@/server/forms/spam";
import { classifyRequestSite, decideOrigin } from "@/server/forms/domains";
import { readEmbedToken } from "@/server/forms/embed";
import { fullName } from "@/lib/utils-shared";

export const DEFAULT_SUCCESS_MESSAGE = "Thanks! We've received your details and will be in touch soon.";

/** Public submission limits: per visitor (IP) per form, and per form overall. */
export const SUBMISSION_RATE_LIMITS = {
  perIp: { limit: 5, windowSeconds: 10 * 60 },
  perForm: { limit: 300, windowSeconds: 60 * 60 },
} as const;

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,99}$/;

// ───────────────────────────── Lookup ─────────────────────────────

/** Active form + organisation for public pages/endpoints, or null (unknown, inactive or suspended). */
export async function getPublicForm(slug: string) {
  if (!SLUG_PATTERN.test(slug)) return null;
  const form = await prisma.form.findUnique({
    where: { slug },
    include: { organization: { select: { id: true, name: true, status: true } } },
  });
  if (!form || form.status !== "ACTIVE" || form.organization.status !== "ACTIVE") return null;
  return { form, fields: readStoredFields(form.fields), organization: form.organization };
}

/** Lightweight lookup for CORS decisions (works for inactive forms too). */
export async function getFormAccessPolicy(slug: string): Promise<{ allowedDomains: string[] } | null> {
  if (!SLUG_PATTERN.test(slug)) return null;
  return prisma.form.findUnique({ where: { slug }, select: { allowedDomains: true } });
}

/** Definition served to headless/API integrations, with a fresh timing token. */
export async function getPublicDefinition(slug: string, now = Date.now()) {
  const found = await getPublicForm(slug);
  if (!found) throw new NotFoundError("Form");
  const { form, fields } = found;
  return {
    slug: form.slug,
    name: form.name,
    description: form.description,
    organization: found.organization.name,
    submitLabel: form.submitLabel,
    requireConsent: form.requireConsent,
    consentText: form.consentText,
    fields: toPublicFields(fields)
      .filter((f) => f.type !== "hidden")
      .map(({ id, type, label, placeholder, helpText, required, options }) => ({ id, type, label, placeholder, helpText, required, options })),
    token: createTimingToken(form.id, now),
    tokenField: META_KEYS.token,
    honeypotField: form.enableHoneypot ? META_KEYS.honeypot : null,
    consentField: form.requireConsent ? META_KEYS.consent : null,
  };
}

// ───────────────────────────── Submission ─────────────────────────────

export interface SubmitContext {
  /** Client IP (only its salted hash is stored). */
  ip: string;
  userAgent?: string | null;
  /** Origin / Referer request headers. */
  origin?: string | null;
  referer?: string | null;
  /** host:port values of this app (hosted & embedded pages post first-party). */
  firstPartyHosts: string[];
  now?: number;
}

export interface SubmitOutcome {
  status: SubmissionStatus;
  submissionId: string;
  leadId: string | null;
  contactId: string | null;
  /** What to show the visitor (identical for spam, so bots learn nothing). */
  message: string;
  redirectUrl: string | null;
}

export function hashIp(ip: string): string {
  return sha256(`${ip}${process.env.AUTH_SECRET ?? ""}`);
}

function firstString(v: unknown): string | null {
  const x = Array.isArray(v) ? v[0] : v;
  return typeof x === "string" && x.trim() ? x.trim() : null;
}

function httpUrl(v: unknown): string | null {
  const s = firstString(v)?.slice(0, 1000) ?? null;
  if (!s || !/^https?:\/\//i.test(s)) return null;
  try {
    new URL(s);
    return s;
  } catch {
    return null;
  }
}

function readMeta(payload: Record<string, unknown>) {
  const utm = (k: string) => firstString(payload[k])?.slice(0, 200) ?? null;
  return {
    utmSource: utm(META_KEYS.utmSource),
    utmMedium: utm(META_KEYS.utmMedium),
    utmCampaign: utm(META_KEYS.utmCampaign),
    utmTerm: utm(META_KEYS.utmTerm),
    utmContent: utm(META_KEYS.utmContent),
    referrer: httpUrl(payload[META_KEYS.referrer]),
    pageUrl: httpUrl(payload[META_KEYS.pageUrl]),
  };
}

/** Raw (unvalidated) values kept for spam/rejected rows – known fields only, truncated. */
function rawData(fields: FormField[], payload: Record<string, unknown>): Record<string, unknown> {
  const coerced = coerceSubmissionValues(fields, payload);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(coerced)) {
    if (typeof v === "string") out[k] = v.slice(0, 2000);
    else if (Array.isArray(v)) out[k] = v.slice(0, 20).map((x) => String(x).slice(0, 200));
    else out[k] = v;
  }
  return out;
}

type FormRow = NonNullable<Awaited<ReturnType<typeof getPublicForm>>>["form"];

interface Prepared {
  form: FormRow;
  fields: FormField[];
  ctx: Ctx;
  base: Omit<Prisma.FormSubmissionUncheckedCreateInput, "data" | "status">;
  data: Record<string, unknown>;
  values: SubmissionValues;
  mapped: MappedLead;
  summary: string;
  metadata: Record<string, unknown>;
}

/**
 * Processes one public submission. Throws NotFoundError (unknown/inactive form), RateLimitError,
 * ForbiddenError (site not allowed – a REJECTED row is kept) and ValidationError (field errors).
 * Spam is stored as SPAM and reported back exactly like a success.
 */
export async function submitForm(slug: string, payload: Record<string, unknown>, sc: SubmitContext): Promise<SubmitOutcome> {
  const found = await getPublicForm(slug);
  if (!found) throw new NotFoundError("Form");
  const { form, fields } = found;
  const now = sc.now ?? Date.now();
  const ipHash = hashIp(sc.ip || "unknown");

  const { perIp, perForm } = SUBMISSION_RATE_LIMITS;
  await enforceRateLimit(`form:ip:${form.id}:${ipHash}`, perIp.limit, perIp.windowSeconds, "Too many submissions from your network. Please try again later.");
  await enforceRateLimit(`form:all:${form.id}`, perForm.limit, perForm.windowSeconds, "This form is receiving too many submissions right now. Please try again later.");

  const db = tenantDb(form.organizationId);
  const meta = readMeta(payload);
  const base = {
    organizationId: form.organizationId,
    formId: form.id,
    ipHash,
    userAgent: sc.userAgent?.slice(0, 500) || null,
    referrer: meta.referrer,
    pageUrl: meta.pageUrl,
    utmSource: meta.utmSource,
    utmMedium: meta.utmMedium,
    utmCampaign: meta.utmCampaign,
    utmTerm: meta.utmTerm,
    utmContent: meta.utmContent,
  };
  const outcome = (status: SubmissionStatus, submissionId: string, ids: { leadId?: string | null; contactId?: string | null } = {}): SubmitOutcome => ({
    status,
    submissionId,
    leadId: ids.leadId ?? null,
    contactId: ids.contactId ?? null,
    message: form.successMessage?.trim() || DEFAULT_SUCCESS_MESSAGE,
    redirectUrl: form.redirectUrl || null,
  });

  // 1. Sending site vs. allowed domains.
  const site = classifyRequestSite({ origin: sc.origin, referer: sc.referer, firstPartyHosts: sc.firstPartyHosts });
  const embedHost = readEmbedToken(payload[META_KEYS.embed], form.id);
  const decision = decideOrigin({ site, embedHost, allowedDomains: form.allowedDomains, firstPartyHosts: sc.firstPartyHosts });
  if (!decision.allowed) {
    await db.formSubmission.create({
      data: { ...base, data: rawData(fields, payload) as Prisma.InputJsonValue, status: "REJECTED", spamReason: decision.reason.slice(0, 500) },
    });
    throw new ForbiddenError("This form doesn't accept submissions from this website.");
  }

  // 2. Spam: stored, never turned into a lead, answered like a success.
  const verdict = detectSpam({
    formId: form.id,
    enableHoneypot: form.enableHoneypot,
    honeypot: payload[META_KEYS.honeypot],
    token: payload[META_KEYS.token],
    now,
  });
  if (verdict.spam) {
    const row = await db.formSubmission.create({
      data: { ...base, data: rawData(fields, payload) as Prisma.InputJsonValue, status: "SPAM", spamReason: verdict.reason },
    });
    return outcome("SPAM", row.id);
  }

  // 3. Field validation (mirrors the browser).
  const result = validateSubmission(fields, payload, { requireConsent: form.requireConsent });
  if (!result.ok) throw new ValidationError("Please check the highlighted fields.", result.fieldErrors);

  const data: Record<string, unknown> = { ...result.values, ...(form.requireConsent ? { [META_KEYS.consent]: true } : {}) };
  const prepared: Prepared = {
    form,
    fields,
    ctx: systemContext(form.organizationId, { actorType: "PUBLIC" }),
    base,
    data,
    values: result.values,
    mapped: mapSubmissionToLead(fields, result.values),
    summary: submissionSummary(fields, data, { consent: form.requireConsent }),
    metadata: {
      formId: form.id,
      formName: form.name,
      utmSource: meta.utmSource,
      utmCampaign: meta.utmCampaign,
      pageUrl: meta.pageUrl,
      embeddedOn: decision.site,
    },
  };

  // 4. Known person? Attach instead of creating another lead.
  const dups = await findDuplicateCandidates(db, { email: prepared.mapped.email, phone: prepared.mapped.phone });
  const existingLead = dups.leads.find((l) => l.status === "ACTIVE");
  if (existingLead) return outcome("DUPLICATE", await attachToLead(prepared, existingLead.id), { leadId: existingLead.id });
  const existingContact = dups.contacts[0];
  if (existingContact) return outcome("DUPLICATE", await attachToContact(prepared, existingContact.id), { contactId: existingContact.id });

  // 5. New lead.
  const created = await createLeadFromSubmission(prepared);
  if (!created.ok) return outcome("REJECTED", created.submissionId);
  return outcome("ACCEPTED", created.submissionId, { leadId: created.leadId });
}

function eventPayload(p: Prepared, submissionId: string, ids: { leadId: string | null; contactId: string | null }, isDuplicate: boolean) {
  return {
    formId: p.form.id,
    formName: p.form.name,
    submissionId,
    leadId: ids.leadId,
    contactId: ids.contactId,
    isDuplicate,
    data: p.data,
  };
}

async function createLeadFromSubmission(p: Prepared): Promise<{ ok: true; submissionId: string; leadId: string } | { ok: false; submissionId: string }> {
  const { form, ctx, mapped } = p;
  const db = tenantDb(form.organizationId);
  const [source, stage, tags, member] = await Promise.all([
    form.sourceId
      ? db.leadSource.findFirst({ where: { id: form.sourceId }, select: { id: true } })
      : db.leadSource.findFirst({ where: { name: "Website Form" }, select: { id: true } }),
    form.defaultStageId ? db.leadStage.findFirst({ where: { id: form.defaultStageId }, select: { id: true } }) : null,
    form.defaultTagIds.length ? db.tag.findMany({ where: { id: { in: form.defaultTagIds } }, select: { id: true } }) : [],
    form.assignToUserId
      ? prisma.membership.findFirst({ where: { organizationId: form.organizationId, userId: form.assignToUserId, status: "ACTIVE" }, select: { userId: true } })
      : null,
  ]);
  // A deleted owner/stage/tag must never make submissions fail – fall back gracefully.
  const ownerId: string | null = member?.userId ?? (form.autoAssign ? "auto" : null);
  const { customFields, emailOptIn, whatsappOptIn, ...leadFields } = mapped;

  let leadId: string;
  try {
    const res = await createLead(
      ctx,
      {
        ...leadFields,
        stageId: stage?.id ?? null,
        sourceId: source?.id ?? null,
        ownerId,
        tagIds: tags.map((t) => t.id),
        customFields,
        emailOptIn,
        whatsappOptIn,
        utmSource: p.base.utmSource,
        utmMedium: p.base.utmMedium,
        utmCampaign: p.base.utmCampaign,
        utmTerm: p.base.utmTerm,
        utmContent: p.base.utmContent,
        referrer: p.base.referrer,
        landingPage: p.base.pageUrl,
      },
      { origin: "form", formId: form.id, trusted: true },
    );
    leadId = res.lead.id;
  } catch (error) {
    if (!isAppError(error)) throw error;
    // Configuration problem (e.g. a required custom field the form doesn't collect): keep the data.
    const row = await db.formSubmission.create({
      data: { ...p.base, data: p.data as Prisma.InputJsonValue, status: "REJECTED", spamReason: `Lead not created: ${error.message}`.slice(0, 500) },
    });
    await notifyRoles(form.organizationId, ["ORG_ADMIN", "MARKETING_EXECUTIVE"], {
      type: "form.rejected",
      title: `A submission to “${form.name}” could not create a lead`,
      body: `${error.message} The submission was saved – review it on the form's Submissions tab.`,
      link: `/forms/${form.id}?tab=submissions&status=REJECTED`,
    });
    return { ok: false, submissionId: row.id };
  }

  const submission = await withEvents(ctx, async (tx, emit) => {
    const row = await tx.formSubmission.create({ data: { ...p.base, leadId, data: p.data as Prisma.InputJsonValue, status: "ACCEPTED" } });
    await logActivity(tx, ctx, {
      type: "FORM_SUBMITTED",
      title: `Submitted form “${form.name}”`,
      body: p.summary,
      leadId,
      metadata: { ...p.metadata, submissionId: row.id, isDuplicate: false },
    });
    await tx.form.update({ where: { id: form.id }, data: { submissionCount: { increment: 1 } } });
    await emit({ type: "form.submitted", entityType: "lead", entityId: leadId, payload: eventPayload(p, row.id, { leadId, contactId: null }, false) });
    return row;
  });
  return { ok: true, submissionId: submission.id, leadId };
}

async function attachToLead(p: Prepared, leadId: string): Promise<string> {
  const { form, ctx, mapped } = p;
  const { submissionId, ownerId, name } = await withEvents(ctx, async (tx, emit) => {
    const lead = await tx.lead.findFirstOrThrow({ where: { id: leadId }, select: { firstName: true, lastName: true, ownerId: true, emailOptIn: true, whatsappOptIn: true } });
    const row = await tx.formSubmission.create({ data: { ...p.base, leadId, data: p.data as Prisma.InputJsonValue, status: "DUPLICATE" } });
    // New consent is recorded; existing consent is never revoked by a form.
    const consent: Record<string, boolean> = {};
    if (mapped.emailOptIn && !lead.emailOptIn) consent.emailOptIn = true;
    if (mapped.whatsappOptIn && !lead.whatsappOptIn) consent.whatsappOptIn = true;
    if (Object.keys(consent).length) {
      await tx.lead.update({ where: { id: leadId }, data: consent });
      await emit({ type: "lead.updated", entityType: "lead", entityId: leadId, payload: { leadId, changes: Object.keys(consent) } });
    }
    await logActivity(tx, ctx, {
      type: "FORM_SUBMITTED",
      title: `Submitted form “${form.name}” again`,
      body: p.summary,
      leadId,
      metadata: { ...p.metadata, submissionId: row.id, isDuplicate: true, consentUpdated: Object.keys(consent) },
    });
    await tx.form.update({ where: { id: form.id }, data: { submissionCount: { increment: 1 } } });
    await emit({ type: "form.submitted", entityType: "lead", entityId: leadId, payload: eventPayload(p, row.id, { leadId, contactId: null }, true) });
    return { submissionId: row.id, ownerId: lead.ownerId, name: fullName(lead.firstName, lead.lastName) };
  });
  if (ownerId) {
    await notifyUsers(form.organizationId, [ownerId], {
      type: "form.resubmitted",
      title: `${name} submitted “${form.name}” again`,
      body: "The submission was added to the existing lead.",
      link: `/leads/${leadId}`,
    });
  }
  return submissionId;
}

async function attachToContact(p: Prepared, contactId: string): Promise<string> {
  const { form, ctx, mapped } = p;
  const data = { ...p.data, _contactId: contactId };
  const { submissionId, ownerId, name } = await withEvents(ctx, async (tx, emit) => {
    const contact = await tx.contact.findFirstOrThrow({ where: { id: contactId }, select: { firstName: true, lastName: true, ownerId: true, emailOptIn: true, whatsappOptIn: true } });
    const row = await tx.formSubmission.create({ data: { ...p.base, leadId: null, data: data as Prisma.InputJsonValue, status: "DUPLICATE" } });
    const now = new Date();
    const consent: Record<string, boolean | Date> = {};
    if (mapped.emailOptIn && !contact.emailOptIn) Object.assign(consent, { emailOptIn: true, emailOptInAt: now });
    if (mapped.whatsappOptIn && !contact.whatsappOptIn) Object.assign(consent, { whatsappOptIn: true, whatsappOptInAt: now });
    if (Object.keys(consent).length) {
      await tx.contact.update({ where: { id: contactId }, data: consent });
      await emit({ type: "contact.updated", entityType: "contact", entityId: contactId, payload: { contactId, changes: Object.keys(consent).filter((k) => !k.endsWith("At")) } });
    }
    await logActivity(tx, ctx, {
      type: "FORM_SUBMITTED",
      title: `Submitted form “${form.name}”`,
      body: p.summary,
      contactId,
      metadata: { ...p.metadata, submissionId: row.id, isDuplicate: true },
    });
    await tx.form.update({ where: { id: form.id }, data: { submissionCount: { increment: 1 } } });
    await emit({
      type: "form.submitted",
      entityType: "contact",
      entityId: contactId,
      payload: { ...eventPayload(p, row.id, { leadId: null, contactId }, true), data },
    });
    return { submissionId: row.id, ownerId: contact.ownerId, name: fullName(contact.firstName, contact.lastName) };
  });
  if (ownerId) {
    await notifyUsers(form.organizationId, [ownerId], {
      type: "form.resubmitted",
      title: `${name} submitted “${form.name}”`,
      body: "Matched to an existing contact – no new lead was created.",
      link: `/contacts/${contactId}`,
    });
  }
  return submissionId;
}
