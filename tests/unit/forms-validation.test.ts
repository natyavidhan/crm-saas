import { describe, expect, it } from "vitest";
import type { FormField } from "@/server/forms/fields";
import { buildSubmissionSchema, coerceSubmissionValues, maxLengthFor, validateField, validateSubmission } from "@/server/forms/validation";

function field(id: string, type: FormField["type"], extra: Partial<FormField> = {}): FormField {
  return { id, type, label: id.replace(/_/g, " "), placeholder: "", helpText: "", required: false, options: [], defaultValue: "", mapTo: "", ...extra };
}

const contactForm: FormField[] = [
  field("first_name", "text", { required: true, mapTo: "firstName", label: "First name" }),
  field("email", "email", { required: true, mapTo: "email", label: "Email" }),
  field("phone", "phone", { mapTo: "phone" }),
  field("budget", "number", { mapTo: "estimatedValue" }),
  field("start", "date"),
  field("plan", "select", { options: ["Basic", "Pro"] }),
  field("size", "radio", { options: ["1-10", "11-50"] }),
  field("terms", "checkbox", { required: true }),
  field("interests", "multiselect", { options: ["Billing", "CRM", "Payroll"] }),
  field("source_tag", "hidden", { defaultValue: "spring-campaign" }),
];

describe("dynamic submission schema", () => {
  it("accepts a valid submission and returns typed values with hidden defaults", () => {
    const res = validateSubmission(contactForm, {
      first_name: "  Asha ",
      email: "asha@example.com",
      phone: "+91 98765-43210",
      budget: "1,50,000",
      start: "2026-12-31",
      plan: "Pro",
      size: "1-10",
      terms: "on",
      interests: ["CRM", "Payroll"],
      source_tag: "tampered-by-visitor",
      unknown_key: "dropped",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.values).toEqual({
      first_name: "Asha",
      email: "asha@example.com",
      phone: "+91 98765-43210",
      budget: 150000,
      start: "2026-12-31",
      plan: "Pro",
      size: "1-10",
      terms: true,
      interests: ["CRM", "Payroll"],
      source_tag: "spring-campaign",
    });
    expect(res.consent).toBe(false);
  });

  it("reports required, format and option errors per field", () => {
    const res = validateSubmission(contactForm, {
      email: "not-an-email",
      phone: "12345",
      budget: "lots",
      start: "2026-02-30",
      plan: "Enterprise",
      size: "500+",
      interests: ["CRM", "Hacking"],
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.fieldErrors).toMatchObject({
      first_name: ["This field is required."],
      email: ["Enter a valid email address."],
      phone: ["Enter a valid phone number (at least 7 digits)."],
      budget: ["Enter a number."],
      start: ["Enter a valid date."],
      plan: ["Choose one of the options."],
      size: ["Choose one of the options."],
      terms: ["Please tick this box to continue."],
      interests: ["Choose from the listed options."],
    });
  });

  it("rejects negative estimated values and enforces the target's max length", () => {
    const fields = [field("first_name", "text", { required: true, mapTo: "firstName" }), field("pin", "text", { mapTo: "postalCode" }), field("budget", "number", { mapTo: "estimatedValue" })];
    expect(maxLengthFor(fields[0]!)).toBe(100);
    expect(maxLengthFor(fields[1]!)).toBe(20);
    const res = validateSubmission(fields, { first_name: "x".repeat(101), pin: "4".repeat(21), budget: "-5" });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.fieldErrors.first_name).toEqual(["Must be at most 100 characters."]);
    expect(res.fieldErrors.pin).toEqual(["Must be at most 20 characters."]);
    expect(res.fieldErrors.budget).toEqual(["Enter a positive number."]);
  });

  it("requires at least one option for required multi-selects and treats blanks as missing", () => {
    const fields = [field("email", "email", { mapTo: "email" }), field("topics", "multiselect", { required: true, options: ["A", "B"] })];
    const res = validateSubmission(fields, { email: "a@b.co", topics: [] });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.fieldErrors.topics).toEqual(["Choose at least one option."]);
    // Blank optional values are omitted rather than stored as "".
    const ok = validateSubmission([field("email", "email", { mapTo: "email" }), field("note", "textarea")], { email: "a@b.co", note: "   " });
    expect(ok.ok && ok.values).toEqual({ email: "a@b.co" });
  });

  it("enforces the consent checkbox when the form requires it", () => {
    const fields = [field("email", "email", { required: true, mapTo: "email" })];
    const denied = validateSubmission(fields, { email: "a@b.co" }, { requireConsent: true });
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.fieldErrors._consent).toEqual(["Please accept to continue."]);
    const given = validateSubmission(fields, { email: "a@b.co", _consent: "true" }, { requireConsent: true });
    expect(given.ok && given.consent).toBe(true);
  });

  it("needs a name or email value when all identity fields are optional", () => {
    const fields = [field("name", "text", { mapTo: "fullName", label: "Name" }), field("email", "email", { mapTo: "email", label: "Email" }), field("phone", "phone", { mapTo: "phone" })];
    const res = validateSubmission(fields, { phone: "9876543210" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.fieldErrors).toEqual({ name: ["Please fill in Name or Email."] });
    expect(validateSubmission(fields, { email: "x@y.in" }).ok).toBe(true);
    // A hidden identity field always satisfies the rule.
    const withHidden = [...fields, field("first", "hidden", { mapTo: "firstName", defaultValue: "Callback request" })];
    expect(validateSubmission(withHidden, { phone: "9876543210" }).ok).toBe(true);
  });

  it("coerces form-encoded input (repeated keys, checkbox 'on', numbers in JSON)", () => {
    expect(
      coerceSubmissionValues(contactForm, { first_name: ["Ravi", "ignored"], terms: "on", interests: "CRM", budget: 2500, email: "" }),
    ).toEqual({ first_name: "Ravi", terms: true, interests: ["CRM"], budget: 2500 });
  });

  it("builds a schema that strips unknown keys and validates single fields", () => {
    const schema = buildSubmissionSchema(contactForm);
    const parsed = schema.safeParse({ first_name: "A", email: "a@b.co", terms: true, interests: [], extra: 1 });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data).not.toHaveProperty("extra");
    expect(validateField(contactForm[1]!, { email: "nope" })).toBe("Enter a valid email address.");
    expect(validateField(contactForm[1]!, { email: "ok@example.com" })).toBeNull();
  });
});
