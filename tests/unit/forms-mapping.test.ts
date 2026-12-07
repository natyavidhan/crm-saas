import { describe, expect, it } from "vitest";
import type { FormField } from "@/server/forms/fields";
import { formatSubmissionValue, keyValues, mapSubmissionToLead, splitFullName, submissionEntries, submissionSummary } from "@/server/forms/mapping";
import { validateSubmission } from "@/server/forms/validation";

function field(id: string, type: FormField["type"], extra: Partial<FormField> = {}): FormField {
  return { id, type, label: id, placeholder: "", helpText: "", required: false, options: [], defaultValue: "", mapTo: "", ...extra };
}

describe("submission → lead mapping", () => {
  it("splits full names into first and last name", () => {
    expect(splitFullName("Asha")).toEqual({ firstName: "Asha" });
    expect(splitFullName("  Asha   Rao Kulkarni ")).toEqual({ firstName: "Asha", lastName: "Rao Kulkarni" });
    const lead = mapSubmissionToLead([field("name", "text", { mapTo: "fullName" }), field("email", "email", { mapTo: "email" })], {
      name: "Vikram Iyer",
      email: "v@example.in",
    });
    expect(lead).toMatchObject({ firstName: "Vikram", lastName: "Iyer", email: "v@example.in" });
  });

  it("maps lead fields, custom fields and consent flags; unmapped values stay out of the lead", () => {
    const fields = [
      field("first", "text", { mapTo: "firstName" }),
      field("company", "text", { mapTo: "companyName" }),
      field("budget", "number", { mapTo: "estimatedValue" }),
      field("range", "select", { mapTo: "cf:budget_range", options: ["₹1L–5L", "₹5L–25L"] }),
      field("topics", "multiselect", { mapTo: "cf:topics", options: ["A", "B"] }),
      field("vip", "checkbox", { mapTo: "cf:is_vip" }),
      field("news", "checkbox", { mapTo: "emailOptIn" }),
      field("wa", "checkbox", { mapTo: "whatsappOptIn" }),
      field("note", "textarea"),
      field("campaign", "hidden", { mapTo: "cf:campaign", defaultValue: "diwali" }),
    ];
    const validated = validateSubmission(fields, {
      first: "Meera",
      company: "Lotus Interiors",
      budget: "75000",
      range: "₹1L–5L",
      topics: ["B"],
      vip: "on",
      news: "true",
      note: "Call after 5pm",
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    const lead = mapSubmissionToLead(fields, validated.values);
    expect(lead).toEqual({
      firstName: "Meera",
      companyName: "Lotus Interiors",
      estimatedValue: 75000,
      customFields: { budget_range: "₹1L–5L", topics: ["B"], is_vip: true, campaign: "diwali" },
      emailOptIn: true,
      whatsappOptIn: false,
    });
    expect(lead).not.toHaveProperty("description");
  });

  it("falls back to the email local part when no name is given", () => {
    expect(mapSubmissionToLead([field("email", "email", { mapTo: "email" })], { email: "priya.sharma@example.com" }).firstName).toBe("priya.sharma");
    expect(mapSubmissionToLead([field("note", "text")], { note: "hi" }).firstName).toBe("Website visitor");
  });

  it("renders readable summaries and key values", () => {
    const fields = [
      field("first", "text", { mapTo: "firstName", label: "First name" }),
      field("email", "email", { mapTo: "email", label: "Email" }),
      field("topics", "multiselect", { label: "Topics", options: ["A", "B"] }),
      field("news", "checkbox", { label: "Newsletter" }),
      field("msg", "textarea", { label: "Message" }),
    ];
    const data = { first: "Neha", email: "neha@example.com", topics: ["A", "B"], news: false, msg: "Hello", legacy_field: "kept", _consent: true };
    expect(submissionSummary(fields, data, { consent: true })).toBe(
      "First name: Neha\nEmail: neha@example.com\nTopics: A, B\nNewsletter: No\nMessage: Hello\nlegacy_field: kept\nConsent: given",
    );
    expect(submissionEntries(fields, data).map((e) => e.id)).toEqual(["first", "email", "topics", "news", "msg", "legacy_field"]);
    expect(keyValues(fields, data, 2)).toEqual([
      { label: "First name", value: "Neha" },
      { label: "Email", value: "neha@example.com" },
    ]);
    expect(keyValues(fields, data, 1, ["firstName"])).toEqual([{ label: "Email", value: "neha@example.com" }]);
    expect(formatSubmissionValue("checkbox", true)).toBe("Yes");
  });
});
