# Integration configuration guide

All organisation-level integrations are configured in the app under **Integrations** (requires the
*Manage integrations* permission – Organization Admins by default). Secrets are write-only: they are
encrypted with AES-256-GCM (`ENCRYPTION_KEY`) and only a masked hint (`••••1234`) is ever shown
again. Saving runs a live connection test; an integration is used for real traffic only while its
last test succeeded (status **Connected**). Every test, send and webhook is recorded under
**Integrations → Logs** with secrets redacted.

## Sandbox mode

Until an email or WhatsApp provider is connected, that channel runs in **sandbox mode**: messages
from the inbox, automations and campaigns go through all compliance checks and are stored with the
status **“Sandbox – not delivered”**. Nothing is sent and nothing is ever shown as delivered. This
makes it safe to build and test workflows before going live.

## Email

Email is sent through **Resend** if connected, otherwise through **SMTP**, otherwise sandbox.

### Resend

1. Verify your sending domain in Resend and create an API key (a sending-only key works; full
   access also lets the connection test check the domain status).
2. Integrations → Email & WhatsApp → **Resend → Connect**: API key, From address (on the verified
   domain), From name.
3. To receive delivery, open, click, bounce and complaint events and **inbound replies**, add the
   webhook URL shown on the card in Resend → Webhooks, subscribe to `email.*` events (including
   `email.received` for inbound mail), copy the signing secret (`whsec_…`) and paste it into the
   integration. Webhooks are verified with Svix signatures (5-minute tolerance).
4. Bounces and spam complaints add the address to the suppression list automatically.

### SMTP

Any SMTP server (Google Workspace, Microsoft 365, Zoho, Amazon SES, Postmark…): host, port
(587 STARTTLS, 465 implicit TLS, 25 or 2525), username/password and sender. The connection test
performs an SMTP handshake and authentication. Hosts that resolve to private or reserved addresses
are refused unless the operator sets `ALLOW_PRIVATE_SMTP_HOSTS=true` (self-hosted relays).

**Inbound replies over SMTP setups:** tick *Receive replies through an inbound-email webhook* to get
a webhook URL and a signing secret (shown once). Point an email-routing service (e.g. Cloudflare
Email Routing worker, Mailgun routes, Postmark inbound) at the URL and POST JSON:

```json
{ "from": "Asha Rao <asha@example.com>", "to": "sales@yourco.com", "subject": "Re: Quote",
  "text": "…", "html": "…", "messageId": "<…>", "inReplyTo": "<…>" }
```

with header `X-Signature-256: sha256=<hex HMAC-SHA256 of the raw body using the secret>`.

### What every email includes

An unsubscribe link and `List-Unsubscribe` / one-click headers. Marketing email requires recorded
email consent; suppressed addresses are never emailed. Open tracking (pixel) and click tracking
(redirect links) can be enabled per campaign.

## WhatsApp Business Cloud API (Meta)

1. In Meta for Developers create an app with the **WhatsApp** product, add/verify a phone number and
   create a **System User** with a permanent access token that has `whatsapp_business_messaging`
   (and `whatsapp_business_management` for template sync).
2. Integrations → **WhatsApp Business Cloud API → Connect**: access token, phone number ID,
   WhatsApp Business Account ID (needed for template sync), app secret (Meta app → Settings → Basic)
   and Graph API version (default `v26.0`). The connection test reads the number's verified name
   and quality rating.
3. Copy the **callback URL** and **verify token** from the card into your Meta app
   (WhatsApp → Configuration → Webhook) and subscribe to the `messages` field. Incoming payloads are
   verified with `X-Hub-Signature-256` (HMAC with the app secret).
4. Templates: create and get them approved in WhatsApp Manager, then **Settings → Message templates
   → Sync from WhatsApp**. Map each numbered placeholder (`{{1}}`, `{{2}}`, …) to a CRM field;
   templates with unmapped placeholders cannot be sent.

Rules enforced on every WhatsApp message:

- Free-form messages only inside the **24-hour customer service window** (after the customer's last
  message); outside it, only **approved templates**.
- Business-initiated messages outside the window require a recorded **WhatsApp opt-in**.
- Replying **STOP** (or *unsubscribe*, *opt out*…) suppresses the number and clears the opt-in;
  **START** re-subscribes.
- Delivery receipts (sent → delivered → read, or failed with Meta's error) update the message; a
  status never moves backwards.
- Outbound messages are rate limited per organisation and channel
  (`OUTBOUND_MESSAGES_PER_MINUTE`).

## Google Calendar

Operator setup (once per deployment):

1. Google Cloud Console → create an OAuth client (*Web application*), enable the Google Calendar
   API, and add the redirect URI `${APP_URL}/api/integrations/google/callback`.
2. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` and restart.

Each user then connects their own calendar (Calendar page or Integrations → Calendar & forms).
Meetings and calls created or updated in the CRM are pushed to the user's primary calendar. Sync
is one-way (CRM → Google); deleting a CRM meeting does not remove the Google event.

## AI providers (optional)

The CRM is fully functional without AI. To enable it, connect one provider under **Integrations → AI**
and switch on *Enable AI features*:

| Provider | Notes |
| --- | --- |
| Anthropic (Claude) | Official Anthropic SDK; default model `claude-opus-5-5`; effort low/medium/high; refusal fallback enabled on models that support it |
| OpenAI | Chat Completions API; enter the model ID you want to use |
| OpenAI-compatible | Any `/chat/completions` endpoint (self-hosted or gateway); HTTPS required; private addresses need `ALLOW_PRIVATE_AI_BASE_URL=true` |

Safeguards:

- **Approval by default:** messages written with an AI draft are held as *Awaiting approval* until a
  person approves them (*Require approval for AI-written messages*).
- **Data minimisation:** email addresses, phone numbers, card numbers, GSTIN/PAN and URL query strings
  are redacted from prompts; record IDs and keys are never sent; greetings use first names.
- **No content storage:** only usage metadata (feature, model, tokens, latency, status) is logged –
  see *AI usage* on the AI tab.
- **Limits:** `AI_ORG_REQUESTS_PER_MINUTE`, `AI_ORG_REQUESTS_PER_DAY`, `AI_USER_REQUESTS_PER_MINUTE`.
- Users need the *Use AI assistance* permission.

## Webhooks

### Outgoing

Integrations → Webhooks → **Add webhook**: choose events (or all). Each delivery is a JSON POST:

```json
{ "id": "evt_…", "type": "lead.created", "createdAt": "2026-12-07T10:00:00.000Z",
  "organizationId": "…", "data": { "entityType": "lead", "entityId": "…", "...": "event fields" } }
```

Headers: `X-CRM-Event`, `X-CRM-Delivery`, `X-CRM-Timestamp`, and
`X-CRM-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<raw body>">` using the endpoint's secret
(shown once; rotate any time). Verify in constant time and reject timestamps older than 5 minutes.
Non-2xx responses are retried with exponential backoff (up to 8 attempts); failed deliveries can be
retried manually. Workflows can also send webhooks with the *Send webhook* action.

Private, loopback and reserved addresses are refused (`ALLOW_PRIVATE_WEBHOOK_URLS` is for local
development only).

### Incoming

Create an incoming webhook to get a URL for external systems; use the *Incoming webhook* trigger in a
workflow to act on its payload (e.g. create a lead). With *Require signature*, requests must include
`X-Signature-256: sha256=<hex HMAC-SHA256 of the raw body>`.

## Website forms

Forms → New form → build fields → Settings (accepting submissions, allowed domains, default owner/
stage/tags, consent, success message or redirect) → Share:

- **Hosted link:** `${APP_URL}/f/<slug>`
- **JavaScript embed:** a `<script>` snippet that renders an auto-resizing iframe and emits a
  `crm-form:submitted` event on the page; UTM parameters and the page URL are captured.
- **Your own form/backend:** `GET /api/public/forms/<slug>` returns the fields and a timing token;
  POST to `/api/public/forms/<slug>/submit` (JSON, urlencoded or multipart).

Spam protection: honeypot field, minimum fill time (timing token), per-IP and per-form rate limits,
allowed domains (enforced for browsers via Origin/Referer and CORS).

## REST API keys

Integrations → API → **New API key**: choose scopes and expiry. The key (`crm_…`) is shown once and
stored only as a SHA-256 hash. See [API.md](API.md).
