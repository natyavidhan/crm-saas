import { describe, expect, it } from "vitest";
import {
  campaignIssues,
  formatDuration,
  formatOffset,
  formatPct,
  pct,
  splitDelay,
  stepOffsets,
  toMinutes,
  type CampaignStepDraft,
  type CampaignTemplateRef,
} from "@/components/campaigns/campaign-logic";

const step = (over: Partial<CampaignStepDraft> = {}): CampaignStepDraft => ({ delayMinutes: 0, subject: "Hi {{contact.firstName}}", body: "Hello", bodyHtml: null, templateId: null, ...over });
const template = (over: Partial<CampaignTemplateRef> = {}): CampaignTemplateRef => ({
  id: "t1",
  name: "Promo",
  channel: "WHATSAPP",
  subject: null,
  body: "Hi {{1}}, offer from {{2}}",
  bodyHtml: null,
  whatsappTemplateName: "promo",
  whatsappStatus: "APPROVED",
  variables: ["contact.firstName", "organization.name"],
  archived: false,
  ...over,
});
const tpls = (...list: CampaignTemplateRef[]) => new Map(list.map((t) => [t.id, t]));

describe("campaignIssues", () => {
  it("accepts a complete email campaign", () => {
    expect(campaignIssues({ channel: "EMAIL", type: "ONE_TIME", segmentId: "s", steps: [step()] }, tpls())).toEqual([]);
  });

  it("requires a segment, a message, subject and body", () => {
    expect(campaignIssues({ channel: "EMAIL", type: "ONE_TIME", segmentId: null, steps: [] }, tpls()).map((i) => i.path)).toEqual(["segmentId", "steps"]);
    const issues = campaignIssues({ channel: "EMAIL", type: "ONE_TIME", segmentId: "s", steps: [step({ subject: " ", body: "" })] }, tpls());
    expect(issues.map((i) => i.path)).toEqual(["steps.0.subject", "steps.0.body"]);
  });

  it("uses the email template's subject and body when the step has none", () => {
    const t = template({ id: "e1", channel: "EMAIL", subject: "From template", body: "Body", whatsappTemplateName: null, whatsappStatus: "NOT_REQUIRED", variables: [] });
    expect(campaignIssues({ channel: "EMAIL", type: "ONE_TIME", segmentId: "s", steps: [step({ subject: null, body: "", templateId: "e1" })] }, tpls(t))).toEqual([]);
    expect(campaignIssues({ channel: "EMAIL", type: "ONE_TIME", segmentId: "s", steps: [step({ templateId: "missing" })] }, tpls())[0]!.message).toMatch(/no longer exists/);
    expect(campaignIssues({ channel: "EMAIL", type: "ONE_TIME", segmentId: "s", steps: [step({ templateId: "e1" })] }, tpls({ ...t, archived: true }))[0]!.message).toMatch(/archived/);
  });

  it("flags merge tags that don't resolve in campaigns", () => {
    const issues = campaignIssues({ channel: "EMAIL", type: "ONE_TIME", segmentId: "s", steps: [step({ body: "Your deal {{deal.title}} with {{owner.name}}" })] }, tpls());
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toMatch(/\{\{deal\.title\}\} isn't available/);
  });

  it("limits one-time campaigns to one message and drips to increasing send times", () => {
    expect(campaignIssues({ channel: "EMAIL", type: "ONE_TIME", segmentId: "s", steps: [step(), step()] }, tpls())[0]!.message).toMatch(/single message/);
    const drip = campaignIssues({ channel: "EMAIL", type: "DRIP", segmentId: "s", steps: [step({ delayMinutes: 0 }), step({ delayMinutes: 0 }), step({ delayMinutes: 60 })] }, tpls());
    expect(drip.map((i) => i.path)).toEqual(["steps.1.delayMinutes"]);
    expect(campaignIssues({ channel: "EMAIL", type: "DRIP", segmentId: "s", steps: [step({ delayMinutes: 30 }), step({ delayMinutes: 1440 })] }, tpls())).toEqual([]);
  });

  it("requires approved, fully mapped WhatsApp templates", () => {
    const run = (t?: CampaignTemplateRef) => campaignIssues({ channel: "WHATSAPP", type: "ONE_TIME", segmentId: "s", steps: [step({ subject: null, body: "", templateId: t ? t.id : null })] }, t ? tpls(t) : tpls());
    expect(run()[0]!.message).toMatch(/approved WhatsApp template/);
    expect(run(template({ whatsappStatus: "PENDING" }))[0]!.message).toMatch(/not approved by Meta yet/);
    expect(run(template({ whatsappStatus: "REJECTED" }))[0]!.message).toMatch(/rejected by Meta/);
    expect(run(template({ variables: ["contact.firstName"] }))[0]!.message).toMatch(/map every placeholder/);
    expect(run(template({ variables: ["contact.firstName", "deal.title"] }))[0]!.message).toMatch(/deal\.title/);
    expect(run(template({ channel: "EMAIL" }))[0]!.message).toMatch(/choose a WhatsApp template/);
    expect(run(template())).toEqual([]);
  });
});

describe("delays and formatting", () => {
  it("splits and joins delays", () => {
    expect(splitDelay(2880)).toEqual({ amount: 2, unit: "days" });
    expect(splitDelay(180)).toEqual({ amount: 3, unit: "hours" });
    expect(splitDelay(90)).toEqual({ amount: 90, unit: "minutes" });
    expect(splitDelay(0)).toEqual({ amount: 0, unit: "minutes" });
    expect(toMinutes(2, "days")).toBe(2880);
    expect(toMinutes(1.5, "hours")).toBe(90);
    expect(toMinutes(Number.NaN, "hours")).toBe(0);
  });

  it("describes when each step is sent", () => {
    expect(stepOffsets([{ delayMinutes: 0 }, { delayMinutes: 2880 }, { delayMinutes: 4320 }])).toEqual([0, 2880, 7200]);
    expect(formatOffset(0, "ONE_TIME")).toBe("At launch");
    expect(formatOffset(0, "DRIP")).toBe("Right after enrolment");
    expect(formatOffset(180, "DRIP")).toBe("After 3 hours");
    expect(formatOffset(2880, "DRIP")).toBe("Day 2");
    expect(formatOffset(2880 + 90, "DRIP")).toBe("Day 2 + 1 hour 30 minutes");
    expect(formatDuration(1500)).toBe("1 day 1 hour");
    expect(formatDuration(0)).toBe("no wait");
  });

  it("computes rates only with a denominator", () => {
    expect(pct(1, 0)).toBeNull();
    expect(pct(1, 4)).toBe(25);
    expect(formatPct(null)).toBe("—");
    expect(formatPct(25)).toBe("25%");
    expect(formatPct(2.345)).toBe("2.3%");
    expect(formatPct(0)).toBe("0%");
  });
});
