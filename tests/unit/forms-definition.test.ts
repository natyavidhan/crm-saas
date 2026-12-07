import { describe, expect, it } from "vitest";
import {
  defaultFormFields,
  fieldIdFromLabel,
  formFieldWarnings,
  readStoredFields,
  toPublicFields,
  validateFormFields,
  type FormField,
  type LeadCustomFieldDef,
} from "@/server/forms/fields";
import { classifyRequestSite, corsHeaders, decideOrigin, isHostAllowed, normalizeDomainEntry, parseAllowedDomains } from "@/server/forms/domains";
import { buildEmbedScript, embedSnippets } from "@/server/forms/embed";

function field(id: string, type: FormField["type"], extra: Partial<FormField> = {}): FormField {
  return { id, type, label: id, placeholder: "", helpText: "", required: false, options: [], defaultValue: "", mapTo: "", ...extra };
}

const CUSTOM: LeadCustomFieldDef[] = [
  { key: "budget_range", label: "Budget range", type: "SELECT", options: ["Low", "High"], required: false },
  { key: "renewal", label: "Renewal date", type: "DATE", options: [], required: true },
];

describe("form definition validation", () => {
  it("accepts the default fields", () => {
    const res = validateFormFields(defaultFormFields(), CUSTOM);
    expect(res.errors).toEqual({});
    expect(res.fields.map((f) => f.mapTo)).toEqual(["firstName", "lastName", "email", "phone", "companyName", "description"]);
  });

  it("requires an identity mapping and unique ids / targets", () => {
    expect(validateFormFields([field("msg", "textarea")]).errors.fields).toEqual([
      "Map at least one field to First name, Full name or Email so submissions can create leads.",
    ]);
    const res = validateFormFields([field("email", "email", { mapTo: "email" }), field("email", "text"), field("email2", "email", { mapTo: "email" })]);
    expect(res.errors["fields.1.id"]).toEqual(["“email” is used by another field."]);
    expect(res.errors["fields.2.mapTo"]).toEqual(["Email is already mapped by another field."]);
  });

  it("checks type compatibility, consent targets and custom fields", () => {
    const res = validateFormFields(
      [
        field("email", "text", { mapTo: "email" }),
        field("first", "text", { mapTo: "firstName" }),
        field("news", "text", { mapTo: "emailOptIn" }),
        field("range", "select", { mapTo: "cf:budget_range", options: ["Low", "Medium"] }),
        field("ghost", "text", { mapTo: "cf:missing" }),
        field("weird", "text", { mapTo: "nonsense" }),
      ],
      CUSTOM,
    );
    expect(res.errors["fields.0.mapTo"]).toEqual(["Short text fields can't be saved to Email."]);
    expect(res.errors["fields.2.mapTo"]).toEqual(["Short text fields can't be saved to Email marketing consent."]);
    expect(res.errors["fields.3.options"]?.[0]).toMatch(/must match the custom field's options/);
    expect(res.errors["fields.4.mapTo"]).toEqual(["This custom field no longer exists."]);
    expect(res.errors["fields.5.mapTo"]).toEqual(["Unknown mapping target."]);
  });

  it("validates options, hidden values, reserved ids and full-name conflicts", () => {
    const res = validateFormFields([
      field("first", "text", { mapTo: "firstName" }),
      field("full", "text", { mapTo: "fullName" }),
      field("plan", "select"),
      field("dup", "radio", { options: ["A", "a"] }),
      field("tag", "hidden"),
    ]);
    expect(res.errors["fields.2.options"]).toEqual(["Add at least one option."]);
    expect(res.errors["fields.3.options"]).toEqual(["Options must be unique."]);
    expect(res.errors["fields.4.defaultValue"]).toEqual(["Hidden fields need a value."]);
    expect(res.errors.fields).toEqual(["Use either Full name or First/Last name, not both."]);
    // Structural (zod) errors such as reserved ids are reported before semantic checks run.
    const reserved = validateFormFields([field("email", "email", { mapTo: "email" }), field("utm_source", "text"), field("Bad Id", "text")]);
    expect(reserved.errors["fields.1.id"]).toEqual(["This name is reserved."]);
    expect(reserved.errors["fields.2.id"]?.[0]).toMatch(/lowercase letters/);
    const hidden = validateFormFields([field("first", "text", { mapTo: "firstName" }), field("tag", "hidden")]);
    expect(hidden.errors["fields.1.defaultValue"]).toEqual(["Hidden fields need a value."]);
    const typedHidden = validateFormFields([field("first", "text", { mapTo: "firstName" }), field("renew", "hidden", { mapTo: "cf:renewal", defaultValue: "soon" })], CUSTOM);
    expect(typedHidden.errors["fields.1.defaultValue"]).toEqual(["Use the format YYYY-MM-DD."]);
  });

  it("normalises fields and warns about uncollected required custom fields", () => {
    const res = validateFormFields([field("first", "text", { mapTo: "firstName", options: ["x"], defaultValue: "y" }), field("note", "hidden", { required: true, defaultValue: "v", placeholder: "p" })]);
    expect(res.fields[0]).toMatchObject({ options: [], defaultValue: "" });
    expect(res.fields[1]).toMatchObject({ required: false, placeholder: "" });
    expect(formFieldWarnings(res.fields, CUSTOM)[0]).toMatch(/Renewal date/);
  });

  it("derives unique field ids from labels and reads stored JSON leniently", () => {
    expect(fieldIdFromLabel("Preferred contact time", [])).toBe("preferred_contact_time");
    expect(fieldIdFromLabel("Email", ["email", "email_2"])).toBe("email_3");
    expect(fieldIdFromLabel("123 go", [])).toBe("field_123_go");
    expect(fieldIdFromLabel("Referrer", [])).toBe("referrer_field");
    expect(readStoredFields([{ id: "ok", type: "text", label: "OK" }, { id: "Bad Id", type: "text", label: "x" }, "junk"]).map((f) => f.id)).toEqual(["ok"]);
    expect(readStoredFields(null)).toEqual([]);
    const pub = toPublicFields([field("secret", "hidden", { defaultValue: "internal", label: "Internal" })]);
    expect(pub[0]).not.toHaveProperty("defaultValue");
    expect(pub[0]!.label).toBe("");
  });
});

describe("allowed domains", () => {
  it("normalises entries and matches subdomains", () => {
    expect(normalizeDomainEntry("https://www.Example.com/contact?x=1")).toBe("example.com");
    expect(normalizeDomainEntry("*.shop.example.in:8443")).toBe("shop.example.in");
    expect(normalizeDomainEntry("not a domain")).toBeNull();
    expect(parseAllowedDomains("example.com, https://example.com\nlocalhost 127.0.0.1\nexample bad!")).toEqual({
      domains: ["example.com", "localhost", "127.0.0.1"],
      invalid: ["example", "bad!"],
    });
    expect(isHostAllowed("blog.example.com", ["example.com"])).toBe(true);
    expect(isHostAllowed("example.com", ["example.com"])).toBe(true);
    expect(isHostAllowed("evilexample.com", ["example.com"])).toBe(false);
    expect(isHostAllowed(null, ["example.com"])).toBe(false);
  });

  it("classifies request sites and decides access", () => {
    const firstPartyHosts = ["crm.test:3000"];
    expect(classifyRequestSite({ origin: "http://crm.test:3000", firstPartyHosts })).toEqual({ kind: "first-party" });
    expect(classifyRequestSite({ origin: null, referer: "https://www.example.com/page", firstPartyHosts })).toEqual({ kind: "third-party", host: "www.example.com" });
    expect(classifyRequestSite({ origin: "null", referer: null, firstPartyHosts })).toEqual({ kind: "unknown" });

    const allowed = ["example.com"];
    const decide = (site: ReturnType<typeof classifyRequestSite>, embedHost: string | null = null) => decideOrigin({ site, embedHost, allowedDomains: allowed, firstPartyHosts });
    expect(decide({ kind: "first-party" }).allowed).toBe(true);
    expect(decide({ kind: "first-party" }, "shop.example.com")).toEqual({ allowed: true, site: "shop.example.com" });
    expect(decide({ kind: "first-party" }, "evil.test").allowed).toBe(false);
    expect(decide({ kind: "third-party", host: "www.example.com" }).allowed).toBe(true);
    expect(decide({ kind: "third-party", host: "evil.test" })).toMatchObject({ allowed: false, reason: expect.stringMatching(/evil\.test/) });
    expect(decide({ kind: "unknown" }).allowed).toBe(false);
    expect(decideOrigin({ site: { kind: "unknown" }, embedHost: null, allowedDomains: [], firstPartyHosts }).allowed).toBe(true);
  });

  it("answers CORS without credentials", () => {
    const hosts = ["crm.test"];
    expect(corsHeaders("https://any.site", [], hosts)).toEqual({ "Access-Control-Allow-Origin": "*" });
    expect(corsHeaders("https://www.example.com", ["example.com"], hosts)).toEqual({ "Access-Control-Allow-Origin": "https://www.example.com", Vary: "Origin" });
    expect(corsHeaders("https://evil.test", ["example.com"], hosts)).toEqual({ Vary: "Origin" });
    expect(corsHeaders("http://crm.test", ["example.com"], hosts)).toEqual({});
    expect(corsHeaders(null, [], hosts)).toEqual({});
  });
});

describe("embed script", () => {
  it("bakes in the origin and slug safely", () => {
    const script = buildEmbedScript({ origin: "https://crm.test/", slug: "contact-abc123", title: "Say </script> hi" });
    expect(script).toContain('var ORIGIN = "https://crm.test";');
    expect(script).toContain('var SLUG = "contact-abc123";');
    expect(script).not.toContain("</script>");
    expect(script).toContain("\\u003c/script>");
    const snippets = embedSnippets({ origin: "https://crm.test", slug: "contact-abc123", title: 'A "quoted" form' });
    expect(snippets.script).toBe('<div data-crm-form="contact-abc123"></div>\n<script src="https://crm.test/api/public/forms/contact-abc123/embed.js" async></script>');
    expect(snippets.iframe).toContain('title="A &quot;quoted&quot; form"');
  });
});
