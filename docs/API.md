# REST API (v1)

A JSON API for integrating websites, back-office systems and scripts with the CRM. Every request
runs through the same services as the app, so validation, duplicate detection, assignment rules,
automations, audit logging and tenant isolation behave exactly as they do in the UI.

The machine-readable description is served at **`GET /api/v1/openapi.json`** (OpenAPI 3.1; no
authentication required). Import it into Postman, Insomnia or a client generator.

## Authentication

Create a key under **Integrations → API** (Organization Admins). Send it as a bearer token:

```
Authorization: Bearer crm_xxxxxxxx_…
```

Keys belong to the organisation (not a person), carry **scopes**, can expire and can be revoked
instantly. Only a SHA-256 hash is stored.

| Scope | Grants |
| --- | --- |
| `leads:read` / `leads:write` | read leads / create, update, move stage, reassign |
| `contacts:read` / `contacts:write` | read contacts / create and update contacts |
| `deals:read` / `deals:write` | read deals / create, update, move stage, mark won or lost |
| `tasks:read` / `tasks:write` | read tasks / create, update, complete, reopen |
| `activities:write` | add notes and log calls, meetings, emails, WhatsApp conversations (plus read access to the record type) |

## Conventions

- Base URL: your `APP_URL`, e.g. `https://crm.example.com/api/v1`
- Request and response bodies are JSON (`Content-Type: application/json`, max 256 KB).
- Dates are ISO 8601 strings in UTC; money is a number in the record's currency (INR by default).
- Lists accept `page` (default 1) and `pageSize` (10–100) and return
  `{ "data": [...], "meta": { "page", "pageSize", "total", "totalPages" } }`.
- Single records are returned as `{ "data": { ... } }`.
- `PATCH` is a partial update: send only the fields you change.

### Errors

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "firstName: First name is required.", "fields": { "firstName": ["First name is required."] } } }
```

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `INVALID_JSON` | Body is not valid JSON |
| 401 | `UNAUTHORIZED` | Missing, invalid, revoked or expired key; organisation suspended |
| 403 | `FORBIDDEN` | The key lacks the required scope |
| 404 | `NOT_FOUND` | No such record **in this organisation** |
| 409 | `CONFLICT` | Conflicting state (e.g. duplicate name) |
| 422 | `VALIDATION_ERROR` | Field errors in `error.fields` |
| 429 | `RATE_LIMITED` | Too many requests – wait for `Retry-After` seconds |
| 500 | `INTERNAL` | Unexpected error (logged with the reference in the message) |

### Rate limits

120 requests per minute per key by default (`API_RATE_LIMIT_PER_MINUTE`). Every response carries
`X-RateLimit-Limit` and `X-RateLimit-Remaining`.

## Endpoints

| Method | Path | Scope | Description |
| --- | --- | --- | --- |
| GET | `/api/v1/leads` | `leads:read` | List leads. Filters: `q`, `stageId`, `sourceId`, `ownerId`, `tagId`, `status` (ACTIVE, ARCHIVED, CONVERTED, ALL), `scoreMin`, `scoreMax`, `createdFrom`, `createdTo`, `sort`, `dir` |
| POST | `/api/v1/leads` | `leads:write` | Create a lead (duplicate check, assignment rules and automations run) |
| GET | `/api/v1/leads/{id}` | `leads:read` | Lead with score factors |
| PATCH | `/api/v1/leads/{id}` | `leads:write` | Update fields; `stageId` moves the stage; `ownerId` reassigns (`"auto"` = assignment rules, `null` = unassigned) |
| GET | `/api/v1/contacts` | `contacts:read` | List contacts. Filters: `q`, `companyId`, `ownerId`, `lifecycle`, `tagId`, `archived=1` |
| POST | `/api/v1/contacts` | `contacts:write` | Create a contact |
| GET | `/api/v1/contacts/{id}` | `contacts:read` | Contact with lifetime value and outstanding balance |
| PATCH | `/api/v1/contacts/{id}` | `contacts:write` | Update a contact |
| GET | `/api/v1/deals` | `deals:read` | List deals. Filters: `q`, `pipelineId`, `stageId`, `ownerId`, `status` (OPEN, WON, LOST, ALL), `closeFrom`, `closeTo` |
| POST | `/api/v1/deals` | `deals:write` | Create a deal in an open stage |
| GET | `/api/v1/deals/{id}` | `deals:read` | Deal |
| PATCH | `/api/v1/deals/{id}` | `deals:write` | Update; `stageId` moves it; `"status": "WON"` or `"LOST"` (with `lostReasonId`) closes it |
| GET | `/api/v1/tasks` | `tasks:read` | List tasks. `view` (all, overdue, today, upcoming, completed), `type`, `priority`, `assigneeId`, `q` |
| POST | `/api/v1/tasks` | `tasks:write` | Create a task or meeting (meetings need `startAt`) |
| GET | `/api/v1/tasks/{id}` | `tasks:read` | Task |
| PATCH | `/api/v1/tasks/{id}` | `tasks:write` | Update; `"status": "COMPLETED"` completes, `"OPEN"` reopens |
| POST | `/api/v1/notes` | `activities:write` | Add a note or log an interaction on exactly one of `leadId`, `contactId`, `companyId`, `dealId` |

## Examples

Create a lead from your website backend:

```bash
curl -X POST "$CRM_URL/api/v1/leads" \
  -H "Authorization: Bearer $CRM_API_KEY" -H "Content-Type: application/json" \
  -d '{"firstName":"Asha","lastName":"Rao","email":"asha@example.com","phone":"+919800000000",
       "companyName":"Rao Traders","estimatedValue":120000,"emailOptIn":true}'
```

```json
{
  "data": { "id": "cm…", "firstName": "Asha", "status": "ACTIVE", "score": 35,
            "stage": { "id": "…", "name": "New" }, "owner": { "id": "…", "name": "Priya Sharma" }, "…": "…" },
  "possibleDuplicates": { "leadIds": [], "contactIds": [] }
}
```

Move a lead to a stage and log a call:

```bash
curl -X PATCH "$CRM_URL/api/v1/leads/$LEAD_ID" -H "Authorization: Bearer $CRM_API_KEY" \
  -H "Content-Type: application/json" -d '{"stageId":"'$QUALIFIED_STAGE_ID'"}'

curl -X POST "$CRM_URL/api/v1/notes" -H "Authorization: Bearer $CRM_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"leadId":"'$LEAD_ID'","type":"CALL","body":"Discussed AMC for 12 units; send quote."}'
```

Mark a deal as lost:

```bash
curl -X PATCH "$CRM_URL/api/v1/deals/$DEAL_ID" -H "Authorization: Bearer $CRM_API_KEY" \
  -H "Content-Type: application/json" -d '{"status":"LOST","lostReasonId":"'$REASON_ID'","lostReasonNote":"Budget"}'
```

Stage, source, tag, pipeline and lost-reason IDs are visible in the app (Settings) and in the
responses of the list endpoints.

## Webhooks

To be notified of changes instead of polling, add an outgoing webhook under
**Integrations → Webhooks**. Verify each request:

```js
import crypto from "node:crypto";

function verify(req, rawBody, secret) {
  const ts = req.headers["x-crm-timestamp"];
  const sig = req.headers["x-crm-signature"]; // "sha256=<hex>"
  if (!ts || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const expected = "sha256=" + crypto.createHmac("sha256", secret).update(`${ts}.${rawBody}`).digest("hex");
  return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}
```

Event types: `lead.created`, `lead.updated`, `lead.stage_changed`, `lead.assigned`,
`lead.converted`, `contact.created`, `contact.updated`, `customer.created`, `company.created`,
`deal.created`, `deal.stage_changed`, `deal.won`, `deal.lost`, `task.created`, `task.completed`,
`task.overdue`, `form.submitted`, `email.received`, `whatsapp.received`, `message.sent`,
`message.failed`, `webhook.received`, `customer.inactive`, `invoice.issued`, `invoice.paid`,
`quotation.accepted`.
