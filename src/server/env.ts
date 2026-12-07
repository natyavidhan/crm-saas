import { z } from "zod";

/**
 * Server-side environment configuration, validated lazily on first access so that
 * `next build` (which imports route modules) does not require runtime secrets.
 */
const boolFlag = (fallback: boolean) =>
  z
    .enum(["true", "false", "1", "0", ""])
    .optional()
    .transform((v) => (v === undefined || v === "" ? fallback : v === "true" || v === "1"));

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined));

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.string().url().default("http://localhost:3000"),
  NEXT_PUBLIC_APP_NAME: z.string().default("Orbit CRM"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  REDIS_URL: z.string().min(1).default("redis://127.0.0.1:6379/0"),
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 characters"),
  ENCRYPTION_KEY: z.string().min(1, "ENCRYPTION_KEY is required (32 bytes, base64)"),
  ENCRYPTION_KEY_PREVIOUS: optionalString,
  AUTH_REQUIRE_EMAIL_VERIFICATION: boolFlag(true),
  ALLOW_REGISTRATION: boolFlag(true),

  // Platform (transactional) email: verification, password reset, invitations.
  PLATFORM_MAIL_TRANSPORT: z.enum(["smtp", "resend", "log"]).default("log"),
  MAIL_FROM: z.string().default("CRM <no-reply@localhost>"),
  SMTP_HOST: optionalString,
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_USER: optionalString,
  SMTP_PASSWORD: optionalString,
  SMTP_SECURE: boolFlag(false),
  RESEND_API_KEY: optionalString,

  // Google OAuth app used for the optional Google Calendar integration.
  GOOGLE_CLIENT_ID: optionalString,
  GOOGLE_CLIENT_SECRET: optionalString,

  // Security / limits
  ALLOW_PRIVATE_WEBHOOK_URLS: boolFlag(false),
  UPLOAD_DIR: z.string().default(".data/uploads"),
  MAX_UPLOAD_MB: z.coerce.number().positive().default(10),
  OUTBOUND_MESSAGES_PER_MINUTE: z.coerce.number().int().positive().default(60),
  WORKER_CONCURRENCY: z.coerce.number().int().positive().default(5),
  DATABASE_POOL_SIZE: z.coerce.number().int().positive().default(10),
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

export function getEnv(): Env {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  cached = parsed.data;
  return cached;
}

/** Proxy so callers can write `env.APP_URL` while validation stays lazy. */
export const env = new Proxy({} as Env, {
  get(_target, prop: string) {
    return getEnv()[prop as keyof Env];
  },
});

export function appUrl(path = ""): string {
  const base = getEnv().APP_URL.replace(/\/$/, "");
  return path ? `${base}${path.startsWith("/") ? path : `/${path}`}` : base;
}
