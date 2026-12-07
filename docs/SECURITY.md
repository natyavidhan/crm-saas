# Security overview

How the CRM protects tenants, accounts and customer data, and what operators are responsible for.

## Tenant isolation

- Every tenant-owned table carries `organizationId`. Domain services use `tenantDb(organizationId)`,
  a Prisma client extension that injects the organisation into every read, update, delete and create
  for the registered tenant models, so a missing filter cannot leak data across organisations.
- The organisation always comes from the authenticated session, a verified token or an API key –
  never from request input. Referenced IDs in input (owners, stages, companies…) are validated against
  the same organisation.
- Raw SQL (reports, dashboards) always filters by organisation; public endpoints (forms, webhooks,
  unsubscribe links, tracking) resolve the tenant from signed tokens or integration IDs.
- Integration tests assert cross-tenant access fails for records, lists, API calls and exports.

## Authentication and sessions

- Passwords: scrypt with per-user salts and a policy (length, common-password list, no email in
  password); constant-time verification; transparent rehashing when parameters change.
- Email verification and password-reset tokens are random, single-use, stored hashed and expire
  (24 h / 1 h). A password reset revokes all sessions.
- Sessions: Auth.js JWT cookies (HttpOnly, SameSite=Lax, Secure in production) backed by a server-side
  `UserSession` row checked on every request, so sessions can be listed and revoked (Profile →
  Active sessions). Membership and organisation status are also checked on every request, so a
  suspended or removed member loses access immediately.
- Sign-in is rate limited per IP and per email (Redis) with temporary account lockout after
  repeated failures; sign-up, verification-email resends and password resets are rate limited per IP.

## Authorization

- Role-based access control with six roles (Super Admin, Organization Admin, Sales Manager, Sales
  Executive, Marketing Executive, Customer Support Executive) mapped to ~50 permissions stored in the
  database.
- Every server action, route handler and service method calls `authorize()` / `ownershipFilter()`
  on the server; the UI only hides what the server would refuse anyway.
- Record-level scoping: users with *own* permissions see only records they own or are assigned
  (leads, deals, tasks, conversations).
- API keys carry scopes mapped onto the same permissions.

## Input, output and web security

- All input is validated with zod schemas on the server; database access goes through Prisma
  (parameterised queries; raw SQL uses tagged templates).
- React escapes output; user-supplied HTML (inbound emails) is shown only inside a sandboxed iframe
  with no script permissions; merge-tag rendering escapes HTML.
- CSV exports neutralise spreadsheet formulas.
- Server Actions verify the request Origin (CSRF protection); state-changing route handlers check
  the origin or require a signature or API key.
- Headers: per-request nonce Content-Security-Policy (`script-src 'nonce-…' 'strict-dynamic'`,
  `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'` except
  embeddable forms), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: strict-origin-when-cross-origin`, a restrictive `Permissions-Policy`, and HSTS
  in production.
- Uploads: size limit, allow-listed types, stored outside the web root, served only to authorised
  users with `Content-Disposition`, `nosniff` and a sandboxing CSP.
- Rate limits: authentication, public forms (per IP and per form), exports, REST API (per key), AI
  (per organisation and user), outbound messages (per organisation and channel).

## Secrets and credentials

- No credentials in code or the repository; configuration comes from the environment
  (`.env.example` documents every variable).
- Integration credentials are encrypted with AES-256-GCM (`ENCRYPTION_KEY`, rotation supported via
  `ENCRYPTION_KEY_PREVIOUS`), write-only in the UI, and redacted from logs.
- API keys and webhook-verification tokens are stored hashed or encrypted; signing secrets are shown
  once.

## Webhooks and outbound requests

- Incoming webhooks are verified: Meta `X-Hub-Signature-256`, Resend (Svix, 5-minute tolerance),
  inbound email and generic incoming webhooks (`X-Signature-256` HMAC). Comparisons are
  constant-time; processing is idempotent by provider message ID.
- Outgoing webhooks are signed (`X-CRM-Signature`, timestamped HMAC).
- User-configured URLs (webhooks, OpenAI-compatible AI endpoints) go through an SSRF-hardened client
  that validates the resolved IP at connection time (no DNS-rebinding window) and refuses private,
  loopback, link-local and reserved ranges; SMTP hosts are checked the same way and limited to mail
  ports.

## Privacy and compliance features

- Marketing consent and WhatsApp opt-in are recorded per contact/lead; unsubscribe links, one-click
  `List-Unsubscribe`, STOP/START keywords and a suppression list are enforced for every send.
- WhatsApp policy rules (24-hour window, approved templates) are enforced before sending.
- Data portability: full JSON export per organisation (no secrets). Right to erasure: erase a person's
  records, messages and form submissions (opt-outs are kept so they stay honoured; issued invoices are
  retained for tax law). Organisation deletion with typed confirmation and password re-entry.
- Audit log of security-relevant actions (sign-ins, role changes, exports, deletions, integration and
  API key changes, approvals) with actor, IP and user agent.

## AI

- Off by default and optional; providers are configured per organisation.
- Prompts are minimised and redacted (emails, phone numbers, card numbers, GSTIN/PAN, URL query
  strings); record IDs and keys are never sent; prompts and outputs are not stored.
- AI-written customer messages require human approval by default; AI suggestions never change records
  automatically.

## Operator responsibilities

- Serve the app only over HTTPS and keep `APP_URL` accurate.
- Generate strong, unique `AUTH_SECRET` and `ENCRYPTION_KEY`; store them in a secret manager and back
  up the encryption key separately from database backups.
- Keep PostgreSQL and Redis on private networks with authentication; enable backups (see
  [BACKUP.md](BACKUP.md)).
- Keep dependencies and base images patched (`npm audit`, rebuild images regularly).
- Leave `ALLOW_PRIVATE_*` flags disabled in multi-tenant production.

## Reporting a vulnerability

Please report suspected vulnerabilities privately to the maintainers rather than opening a public
issue. Include steps to reproduce and the affected version.
