import { beforeAll, describe, expect, it } from "vitest";
import { MIN_FILL_TIME_MS, TOKEN_MAX_AGE_MS, createTimingToken, detectSpam, readTimingToken } from "@/server/forms/spam";
import { createEmbedToken, readEmbedToken } from "@/server/forms/embed";
import { signPayload } from "@/server/security/crypto";

beforeAll(() => {
  process.env.AUTH_SECRET = "unit-test-secret-unit-test-secret-012345";
});

const FORM = "form_abc";
const NOW = 1_800_000_000_000;

describe("timing token", () => {
  it("round-trips form id and issue time", () => {
    const token = createTimingToken(FORM, NOW);
    expect(readTimingToken(token)).toEqual({ formId: FORM, issuedAt: NOW });
    expect(readTimingToken(`${token}x`)).toBeNull();
    expect(readTimingToken("garbage")).toBeNull();
  });
});

describe("spam detection", () => {
  const valid = () => createTimingToken(FORM, NOW - 10_000);

  it("accepts a normal submission", () => {
    expect(detectSpam({ formId: FORM, enableHoneypot: true, honeypot: "", token: valid(), now: NOW })).toEqual({ spam: false });
  });

  it("flags a filled honeypot only when the honeypot is enabled", () => {
    expect(detectSpam({ formId: FORM, enableHoneypot: true, honeypot: "http://spam.example", token: valid(), now: NOW })).toEqual({
      spam: true,
      reason: "Honeypot field was filled in",
    });
    expect(detectSpam({ formId: FORM, enableHoneypot: false, honeypot: "http://spam.example", token: valid(), now: NOW }).spam).toBe(false);
  });

  it("flags missing, forged and foreign tokens", () => {
    expect(detectSpam({ formId: FORM, enableHoneypot: true, honeypot: "", token: undefined, now: NOW })).toMatchObject({ reason: "Missing timing token" });
    const forged = signPayload(`${FORM}:${NOW - 10_000}`, "another-secret");
    expect(detectSpam({ formId: FORM, enableHoneypot: true, honeypot: "", token: forged, now: NOW })).toMatchObject({ reason: "Invalid timing token" });
    const other = createTimingToken("form_other", NOW - 10_000);
    expect(detectSpam({ formId: FORM, enableHoneypot: true, honeypot: "", token: other, now: NOW })).toMatchObject({
      reason: "Timing token was issued for another form",
    });
  });

  it("flags submissions faster than 2 seconds and tokens older than 24 hours", () => {
    const fast = detectSpam({ formId: FORM, enableHoneypot: true, honeypot: "", token: createTimingToken(FORM, NOW - 800), now: NOW });
    expect(fast).toEqual({ spam: true, reason: "Submitted too quickly (0.8 s after the form loaded)" });
    expect(detectSpam({ formId: FORM, enableHoneypot: true, honeypot: "", token: createTimingToken(FORM, NOW - MIN_FILL_TIME_MS), now: NOW }).spam).toBe(false);
    const stale = detectSpam({ formId: FORM, enableHoneypot: true, honeypot: "", token: createTimingToken(FORM, NOW - TOKEN_MAX_AGE_MS - 1), now: NOW });
    expect(stale).toMatchObject({ spam: true, reason: expect.stringMatching(/expired/) });
    const future = detectSpam({ formId: FORM, enableHoneypot: true, honeypot: "", token: createTimingToken(FORM, NOW + 5 * 60_000), now: NOW });
    expect(future).toMatchObject({ spam: true, reason: expect.stringMatching(/future/) });
  });

  it("reads tokens from form-encoded arrays", () => {
    expect(detectSpam({ formId: FORM, enableHoneypot: true, honeypot: [""], token: [valid()], now: NOW }).spam).toBe(false);
  });
});

describe("embed token", () => {
  it("binds the verified parent host to one form", () => {
    const token = createEmbedToken(FORM, "Shop.Example.com");
    expect(readEmbedToken(token, FORM)).toBe("shop.example.com");
    expect(readEmbedToken(token, "form_other")).toBeNull();
    expect(readEmbedToken(createTimingToken(FORM, NOW), FORM)).toBeNull();
    expect(readEmbedToken(undefined, FORM)).toBeNull();
  });
});
