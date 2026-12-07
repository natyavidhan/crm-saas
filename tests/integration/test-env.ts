/** Shared configuration for integration tests (separate database + Redis DB index). */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgresql://crm:crm_dev_password@127.0.0.1:5544/crm_test?schema=public";
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://127.0.0.1:6390/15";

export function applyTestEnv() {
  Object.assign(process.env, {
    NODE_ENV: "test",
    DATABASE_URL: TEST_DATABASE_URL,
    REDIS_URL: TEST_REDIS_URL,
    APP_URL: "http://localhost:3999",
    AUTH_SECRET: process.env.TEST_AUTH_SECRET ?? "test-secret-test-secret-test-secret-0123456789",
    ENCRYPTION_KEY: process.env.TEST_ENCRYPTION_KEY ?? Buffer.alloc(32, 7).toString("base64"),
    PLATFORM_MAIL_TRANSPORT: "log",
    AUTH_REQUIRE_EMAIL_VERIFICATION: "true",
    ALLOW_PRIVATE_WEBHOOK_URLS: "true",
    UPLOAD_DIR: ".data/test-uploads",
  });
}
