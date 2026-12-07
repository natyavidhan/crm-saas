/**
 * Demo data for lead capture forms: an active "Website contact form" (slug `acme-demo-contact`)
 * whose submissions mirror the demo leads sourced from "Website Form", a few spam submissions and
 * an inactive webinar registration form. Idempotent: skips when the demo form already exists.
 */
import { subDays, addSeconds } from "date-fns";
import type { Prisma } from "../src/generated/prisma/client";
import { prisma } from "../src/server/db";
import { sha256 } from "../src/server/security/crypto";
import type { FormField } from "../src/server/forms/fields";
import { submissionSummary } from "../src/server/forms/mapping";

export const DEMO_FORM_SLUG = "acme-demo-contact";
export const DEMO_WEBINAR_FORM_SLUG = "acme-demo-webinar";

function field(id: string, type: FormField["type"], label: string, extra: Partial<FormField> = {}): FormField {
  return { id, type, label, placeholder: "", helpText: "", required: false, options: [], defaultValue: "", mapTo: "", ...extra };
}

const USER_AGENTS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
];
const REFERRERS = ["https://www.google.com/", "https://www.linkedin.com/", null, "https://acme.example/pricing", "https://www.bing.com/"];
const PAGES = ["https://acme.example/contact", "https://acme.example/pricing", "https://acme.example/", "https://acme.example/solutions/manufacturing"];

const ipHash = (ip: string) => sha256(`${ip}${process.env.AUTH_SECRET ?? ""}`);

export async function seedFormsData(organizationId: string, users: Record<string, string>) {
  if (await prisma.form.findUnique({ where: { slug: DEMO_FORM_SLUG }, select: { id: true } })) {
    console.info("Demo forms already exist – skipping forms data.");
    return;
  }
  console.info("→ Creating lead capture forms");
  const marketing = users["marketing@demo.local"] ?? null;
  const now = new Date();
  const [websiteForm, eventSource, budget, webinarTag] = await Promise.all([
    prisma.leadSource.findFirst({ where: { organizationId, name: "Website Form" } }),
    prisma.leadSource.findFirst({ where: { organizationId, name: "Event" } }),
    prisma.customFieldDefinition.findFirst({ where: { organizationId, entity: "LEAD", key: "budget_range" } }),
    prisma.tag.findFirst({ where: { organizationId, name: "Newsletter" } }),
  ]);

  const fields: FormField[] = [
    field("first_name", "text", "First name", { required: true, mapTo: "firstName" }),
    field("last_name", "text", "Last name", { mapTo: "lastName" }),
    field("email", "email", "Work email", { mapTo: "email", placeholder: "you@company.com" }),
    field("phone", "phone", "Mobile number", { mapTo: "phone", placeholder: "+91 98765 43210", helpText: "We only call about your enquiry." }),
    field("company", "text", "Company", { mapTo: "companyName" }),
    field("city", "text", "City", { mapTo: "city" }),
    ...(budget
      ? [field("budget", "select", "Budget range", { mapTo: "cf:budget_range", options: budget.options, placeholder: "Select a range" })]
      : []),
    field("message", "textarea", "How can we help?", { mapTo: "description", placeholder: "Tell us a little about your requirement" }),
    field("email_updates", "checkbox", "Send me product news and offers by email", { mapTo: "emailOptIn" }),
    field("whatsapp_ok", "checkbox", "You can contact me on WhatsApp", { mapTo: "whatsappOptIn" }),
  ];

  const contactForm = await prisma.form.create({
    data: {
      organizationId,
      name: "Website contact form",
      slug: DEMO_FORM_SLUG,
      description: "Tell us what you need and our team will get back to you within one business day.",
      status: "ACTIVE",
      fields: fields as unknown as Prisma.InputJsonValue,
      submitLabel: "Send enquiry",
      successMessage: "Thanks for contacting Acme Industries! A member of our team will get back to you within one business day.",
      sourceId: websiteForm?.id ?? null,
      autoAssign: true,
      enableHoneypot: true,
      createdById: marketing,
      createdAt: subDays(now, 130),
    },
  });

  // Submissions behind the demo leads that came in through the website form.
  const leads = websiteForm
    ? await prisma.lead.findMany({
        where: { organizationId, sourceId: websiteForm.id, duplicateOfId: null },
        orderBy: { createdAt: "asc" },
      })
    : [];
  let count = 0;
  for (const [i, lead] of leads.entries()) {
    const cf = (lead.customFields as Record<string, unknown> | null) ?? {};
    const data: Record<string, unknown> = { first_name: lead.firstName };
    if (lead.lastName) data.last_name = lead.lastName;
    if (lead.email) data.email = lead.email;
    if (lead.phone) data.phone = lead.phone;
    if (lead.companyName) data.company = lead.companyName;
    if (lead.city) data.city = lead.city;
    if (budget && typeof cf.budget_range === "string") data.budget = cf.budget_range;
    if (lead.description) data.message = lead.description;
    data.email_updates = lead.emailOptIn;
    data.whatsapp_ok = lead.whatsappOptIn;
    const pageUrl = lead.utmSource
      ? `${PAGES[i % PAGES.length]}?utm_source=${encodeURIComponent(lead.utmSource)}${lead.utmMedium ? `&utm_medium=${encodeURIComponent(lead.utmMedium)}` : ""}${lead.utmCampaign ? `&utm_campaign=${encodeURIComponent(lead.utmCampaign)}` : ""}`
      : PAGES[i % PAGES.length]!;
    const submission = await prisma.formSubmission.create({
      data: {
        organizationId,
        formId: contactForm.id,
        leadId: lead.id,
        data: data as Prisma.InputJsonValue,
        status: "ACCEPTED",
        ipHash: ipHash(`203.0.113.${(i * 7) % 250}`),
        userAgent: USER_AGENTS[i % USER_AGENTS.length],
        referrer: REFERRERS[i % REFERRERS.length],
        pageUrl,
        utmSource: lead.utmSource,
        utmMedium: lead.utmMedium,
        utmCampaign: lead.utmCampaign,
        utmTerm: lead.utmTerm,
        utmContent: lead.utmContent,
        createdAt: lead.createdAt,
      },
    });
    await prisma.activity.create({
      data: {
        organizationId,
        type: "FORM_SUBMITTED",
        title: `Submitted form “${contactForm.name}”`,
        body: submissionSummary(fields, data),
        metadata: { formId: contactForm.id, formName: contactForm.name, submissionId: submission.id, isDuplicate: false, pageUrl },
        actorType: "PUBLIC",
        leadId: lead.id,
        occurredAt: addSeconds(lead.createdAt, 1),
      },
    });
    count++;
  }

  // A few submissions that the spam filter caught (stored for review, no leads created).
  const spam = [
    {
      days: 2,
      reason: "Honeypot field was filled in",
      ua: "Mozilla/5.0 (compatible; MSIE 9.0; Windows NT 6.1; Trident/5.0)",
      data: { first_name: "Best SEO", email: "seo-offers@spam.example", message: "Get 1000 high quality backlinks today!!! Visit http://spam.example now", email_updates: false, whatsapp_ok: false },
    },
    {
      days: 5,
      reason: "Submitted too quickly (0.4 s after the form loaded)",
      ua: "python-requests/2.32.3",
      data: { first_name: "John", email: "john.doe1987@mailinator.com", message: "Hello sir I want buy your product cheap price reply fast", email_updates: true, whatsapp_ok: true },
    },
    {
      days: 9,
      reason: "Missing timing token",
      ua: "curl/8.5.0",
      data: { first_name: "Crypto", email: "promo@spam.example", message: "Earn 10x returns on crypto in 7 days, guaranteed!!", email_updates: false, whatsapp_ok: false },
    },
  ];
  for (const [i, s] of spam.entries()) {
    await prisma.formSubmission.create({
      data: {
        organizationId,
        formId: contactForm.id,
        data: s.data as Prisma.InputJsonValue,
        status: "SPAM",
        spamReason: s.reason,
        ipHash: ipHash(`198.51.100.${20 + i}`),
        userAgent: s.ua,
        createdAt: subDays(now, s.days),
      },
    });
  }
  await prisma.form.update({ where: { id: contactForm.id }, data: { submissionCount: count } });

  // An inactive event form to show the list states.
  await prisma.form.create({
    data: {
      organizationId,
      name: "Webinar registration – Diwali 2026",
      slug: DEMO_WEBINAR_FORM_SLUG,
      description: "Register for our live session on festive-season demand planning.",
      status: "INACTIVE",
      fields: [
        field("full_name", "text", "Full name", { required: true, mapTo: "fullName" }),
        field("email", "email", "Email", { required: true, mapTo: "email" }),
        field("phone", "phone", "WhatsApp number", { mapTo: "phone" }),
        field("company", "text", "Company", { mapTo: "companyName" }),
        field("sessions", "multiselect", "Which sessions will you attend?", {
          required: true,
          options: ["Demand forecasting", "Inventory planning", "Live Q&A"],
        }),
        field("campaign", "hidden", "Campaign", { defaultValue: "diwali-webinar-2026", mapTo: "" }),
      ] as unknown as Prisma.InputJsonValue,
      submitLabel: "Register",
      successMessage: "You're registered! The joining link will reach your inbox a day before the session.",
      sourceId: eventSource?.id ?? websiteForm?.id ?? null,
      defaultTagIds: webinarTag ? [webinarTag.id] : [],
      autoAssign: false,
      enableHoneypot: true,
      requireConsent: true,
      consentText: "I agree to receive the joining link and reminders for this webinar by email and WhatsApp.",
      createdById: marketing,
      createdAt: subDays(now, 20),
    },
  });
  console.info(`✓ Forms ready: ${count} website form submissions, ${spam.length} spam submissions.`);
}
