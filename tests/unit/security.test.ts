import { beforeAll, describe, expect, it } from "vitest";
import { hashPassword, needsRehash, passwordPolicyError, verifyPassword } from "@/server/security/password";
import { decrypt, decryptJson, encrypt, encryptJson, hmacSha256Hex, maskSecret, randomToken, safeEqual, signPayload, verifySignedPayload } from "@/server/security/crypto";

beforeAll(() => {
  process.env.ENCRYPTION_KEY = Buffer.alloc(32, 1).toString("base64");
  process.env.AUTH_SECRET = "unit-test-secret-unit-test-secret-1234";
});

describe("password hashing", () => {
  it("hashes with scrypt and verifies", async () => {
    const hash = await hashPassword("correct horse battery");
    expect(hash.startsWith("scrypt$32768$8$3$")).toBe(true);
    expect(await verifyPassword("correct horse battery", hash)).toBe(true);
    expect(await verifyPassword("wrong", hash)).toBe(false);
    expect(needsRehash(hash)).toBe(false);
  });

  it("uses a unique salt per hash", async () => {
    const [a, b] = await Promise.all([hashPassword("same-password-1"), hashPassword("same-password-1")]);
    expect(a).not.toEqual(b);
  });

  it("rejects malformed hashes and empty values", async () => {
    expect(await verifyPassword("x", null)).toBe(false);
    expect(await verifyPassword("x", "bcrypt$abc")).toBe(false);
    expect(needsRehash("scrypt$16384$8$1$a$b")).toBe(true);
  });

  it("enforces the password policy", () => {
    expect(passwordPolicyError("short")).toMatch(/at least 8/);
    expect(passwordPolicyError("password123")).toMatch(/too common/);
    expect(passwordPolicyError("aaaaaaaaaa")).toMatch(/repeated/);
    expect(passwordPolicyError("priya-secret-99", "priya@example.com")).toMatch(/email/);
    expect(passwordPolicyError("a-Long-unique-passphrase")).toBeNull();
  });
});

describe("encryption", () => {
  it("round-trips strings and JSON with AES-256-GCM", () => {
    const secret = encrypt("whatsapp-token-123");
    expect(secret).toMatch(/^v1\./);
    expect(secret).not.toContain("whatsapp-token-123");
    expect(decrypt(secret)).toBe("whatsapp-token-123");
    expect(decryptJson<{ a: number }>(encryptJson({ a: 1 }))).toEqual({ a: 1 });
  });

  it("detects tampering", () => {
    const parts = encrypt("value").split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => decrypt(parts.join("."))).toThrow();
  });

  it("decrypts with the previous key during rotation", () => {
    const old = encrypt("rotated");
    process.env.ENCRYPTION_KEY_PREVIOUS = process.env.ENCRYPTION_KEY;
    process.env.ENCRYPTION_KEY = Buffer.alloc(32, 2).toString("base64");
    expect(decrypt(old)).toBe("rotated");
    process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY_PREVIOUS;
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
  });

  it("rejects keys of the wrong length", () => {
    const saved = process.env.ENCRYPTION_KEY;
    process.env.ENCRYPTION_KEY = Buffer.alloc(16).toString("base64");
    expect(() => encrypt("x")).toThrow(/32 bytes/);
    process.env.ENCRYPTION_KEY = saved;
  });
});

describe("tokens and signatures", () => {
  it("generates URL-safe random tokens", () => {
    const t = randomToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toEqual(t);
  });

  it("compares in constant time", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });

  it("signs and verifies payloads", () => {
    const token = signPayload("contact:123");
    expect(verifySignedPayload(token)).toBe("contact:123");
    expect(verifySignedPayload(token.replace(/.$/, (c) => (c === "A" ? "B" : "A")))).toBeNull();
    expect(verifySignedPayload("garbage")).toBeNull();
  });

  it("computes HMAC-SHA256 like providers do", () => {
    // Known vector: HMAC_SHA256("key", "The quick brown fox jumps over the lazy dog")
    expect(hmacSha256Hex("key", "The quick brown fox jumps over the lazy dog")).toBe(
      "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8",
    );
  });

  it("masks secrets for display", () => {
    expect(maskSecret("sk-1234567890")).toBe("••••7890");
    expect(maskSecret("")).toBe("");
  });
});
