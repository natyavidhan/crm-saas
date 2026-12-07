import { API_SCOPES } from "@/server/services/integration.service";

/** OpenAPI 3.1 description of the public REST API (served at /api/v1/openapi.json). */

const str = { type: "string" };
const nstr = { type: ["string", "null"] };
const id = { type: "string", description: "Record id" };
const pageParams = [
  { name: "page", in: "query", schema: { type: "integer", minimum: 1, default: 1 } },
  { name: "pageSize", in: "query", schema: { type: "integer", minimum: 10, maximum: 100, default: 25 } },
  { name: "q", in: "query", schema: str, description: "Free-text search" },
  { name: "dir", in: "query", schema: { type: "string", enum: ["asc", "desc"] } },
];
const idParam = { name: "id", in: "path", required: true, schema: str };
const errors = {
  "401": { description: "Missing, invalid, revoked or expired API key", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
  "403": { description: "The key lacks the required scope", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
  "404": { description: "Record not found in this organisation", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
  "422": { description: "Validation failed (field errors in `error.fields`)", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
  "429": { description: "Rate limit exceeded (see Retry-After)", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
};
const one = (ref: string) => ({ content: { "application/json": { schema: { type: "object", properties: { data: { $ref: `#/components/schemas/${ref}` } } } } } });
const list = (ref: string) => ({
  content: {
    "application/json": {
      schema: { type: "object", properties: { data: { type: "array", items: { $ref: `#/components/schemas/${ref}` } }, meta: { $ref: "#/components/schemas/PageMeta" } } },
    },
  },
});
const body = (ref: string) => ({ required: true, content: { "application/json": { schema: { $ref: `#/components/schemas/${ref}` } } } });

export interface EndpointDoc {
  method: "GET" | "POST" | "PATCH";
  path: string;
  scope: string;
  summary: string;
}

export const ENDPOINTS: EndpointDoc[] = [
  { method: "GET", path: "/api/v1/leads", scope: "leads:read", summary: "List leads with filters and pagination" },
  { method: "POST", path: "/api/v1/leads", scope: "leads:write", summary: "Create a lead (duplicate detection, assignment rules and automations run)" },
  { method: "GET", path: "/api/v1/leads/{id}", scope: "leads:read", summary: "Get a lead with its score factors" },
  { method: "PATCH", path: "/api/v1/leads/{id}", scope: "leads:write", summary: "Update fields, move stage (stageId) or reassign (ownerId)" },
  { method: "GET", path: "/api/v1/contacts", scope: "contacts:read", summary: "List contacts" },
  { method: "POST", path: "/api/v1/contacts", scope: "contacts:write", summary: "Create a contact" },
  { method: "GET", path: "/api/v1/contacts/{id}", scope: "contacts:read", summary: "Get a contact with lifetime value and outstanding balance" },
  { method: "PATCH", path: "/api/v1/contacts/{id}", scope: "contacts:write", summary: "Update a contact" },
  { method: "GET", path: "/api/v1/deals", scope: "deals:read", summary: "List deals" },
  { method: "POST", path: "/api/v1/deals", scope: "deals:write", summary: "Create a deal" },
  { method: "GET", path: "/api/v1/deals/{id}", scope: "deals:read", summary: "Get a deal" },
  { method: "PATCH", path: "/api/v1/deals/{id}", scope: "deals:write", summary: "Update, move stage, or mark won/lost" },
  { method: "GET", path: "/api/v1/tasks", scope: "tasks:read", summary: "List tasks" },
  { method: "POST", path: "/api/v1/tasks", scope: "tasks:write", summary: "Create a task or meeting" },
  { method: "GET", path: "/api/v1/tasks/{id}", scope: "tasks:read", summary: "Get a task" },
  { method: "PATCH", path: "/api/v1/tasks/{id}", scope: "tasks:write", summary: "Update, complete (status COMPLETED) or reopen a task" },
  { method: "POST", path: "/api/v1/notes", scope: "activities:write", summary: "Add a note or log a call/meeting on a record's timeline" },
];

export function openApiSpec(serverUrl: string) {
  return {
    openapi: "3.1.0",
    info: {
      title: "CRM REST API",
      version: "1.0.0",
      description:
        "Organisation-scoped REST API. Authenticate with an API key created under Integrations → API (`Authorization: Bearer crm_…`). Keys carry scopes; each request is limited to the key's organisation. Rate limit: 120 requests per minute per key (configurable by the operator).",
    },
    servers: [{ url: serverUrl }],
    security: [{ apiKey: [] }],
    paths: {
      "/api/v1/leads": {
        get: {
          summary: "List leads",
          "x-scope": "leads:read",
          parameters: [
            ...pageParams,
            { name: "status", in: "query", schema: { type: "string", enum: ["ACTIVE", "ARCHIVED", "CONVERTED", "ALL"] } },
            { name: "stageId", in: "query", schema: str },
            { name: "sourceId", in: "query", schema: str },
            { name: "ownerId", in: "query", schema: str },
            { name: "tagId", in: "query", schema: str },
            { name: "scoreMin", in: "query", schema: { type: "integer" } },
            { name: "scoreMax", in: "query", schema: { type: "integer" } },
            { name: "createdFrom", in: "query", schema: { type: "string", format: "date" } },
            { name: "createdTo", in: "query", schema: { type: "string", format: "date" } },
            { name: "sort", in: "query", schema: { type: "string", enum: ["createdAt", "updatedAt", "score", "firstName", "lastActivityAt", "estimatedValue"] } },
          ],
          responses: { "200": { description: "Leads", ...list("Lead") }, ...errors },
        },
        post: { summary: "Create a lead", "x-scope": "leads:write", requestBody: body("LeadInput"), responses: { "201": { description: "Created", ...one("Lead") }, ...errors } },
      },
      "/api/v1/leads/{id}": {
        get: { summary: "Get a lead", "x-scope": "leads:read", parameters: [idParam], responses: { "200": { description: "Lead", ...one("Lead") }, ...errors } },
        patch: { summary: "Update a lead", "x-scope": "leads:write", parameters: [idParam], requestBody: body("LeadPatch"), responses: { "200": { description: "Updated", ...one("Lead") }, ...errors } },
      },
      "/api/v1/contacts": {
        get: {
          summary: "List contacts",
          "x-scope": "contacts:read",
          parameters: [...pageParams, { name: "lifecycle", in: "query", schema: { type: "string", enum: ["PROSPECT", "CUSTOMER", "CHURNED"] } }, { name: "companyId", in: "query", schema: str }, { name: "ownerId", in: "query", schema: str }, { name: "tagId", in: "query", schema: str }],
          responses: { "200": { description: "Contacts", ...list("Contact") }, ...errors },
        },
        post: { summary: "Create a contact", "x-scope": "contacts:write", requestBody: body("ContactInput"), responses: { "201": { description: "Created", ...one("Contact") }, ...errors } },
      },
      "/api/v1/contacts/{id}": {
        get: { summary: "Get a contact", "x-scope": "contacts:read", parameters: [idParam], responses: { "200": { description: "Contact", ...one("Contact") }, ...errors } },
        patch: { summary: "Update a contact", "x-scope": "contacts:write", parameters: [idParam], requestBody: body("ContactInput"), responses: { "200": { description: "Updated", ...one("Contact") }, ...errors } },
      },
      "/api/v1/deals": {
        get: {
          summary: "List deals",
          "x-scope": "deals:read",
          parameters: [...pageParams, { name: "status", in: "query", schema: { type: "string", enum: ["OPEN", "WON", "LOST", "ALL"] } }, { name: "pipelineId", in: "query", schema: str }, { name: "stageId", in: "query", schema: str }, { name: "ownerId", in: "query", schema: str }, { name: "closeFrom", in: "query", schema: { type: "string", format: "date" } }, { name: "closeTo", in: "query", schema: { type: "string", format: "date" } }],
          responses: { "200": { description: "Deals", ...list("Deal") }, ...errors },
        },
        post: { summary: "Create a deal", "x-scope": "deals:write", requestBody: body("DealInput"), responses: { "201": { description: "Created", ...one("Deal") }, ...errors } },
      },
      "/api/v1/deals/{id}": {
        get: { summary: "Get a deal", "x-scope": "deals:read", parameters: [idParam], responses: { "200": { description: "Deal", ...one("Deal") }, ...errors } },
        patch: { summary: "Update a deal", "x-scope": "deals:write", parameters: [idParam], requestBody: body("DealPatch"), responses: { "200": { description: "Updated", ...one("Deal") }, ...errors } },
      },
      "/api/v1/tasks": {
        get: {
          summary: "List tasks",
          "x-scope": "tasks:read",
          parameters: [...pageParams, { name: "view", in: "query", schema: { type: "string", enum: ["all", "overdue", "today", "upcoming", "completed"] } }, { name: "type", in: "query", schema: { type: "string", enum: ["TODO", "CALL", "EMAIL", "FOLLOW_UP", "MEETING"] } }, { name: "priority", in: "query", schema: { type: "string", enum: ["LOW", "MEDIUM", "HIGH", "URGENT"] } }, { name: "assigneeId", in: "query", schema: str }],
          responses: { "200": { description: "Tasks", ...list("Task") }, ...errors },
        },
        post: { summary: "Create a task", "x-scope": "tasks:write", requestBody: body("TaskInput"), responses: { "201": { description: "Created", ...one("Task") }, ...errors } },
      },
      "/api/v1/tasks/{id}": {
        get: { summary: "Get a task", "x-scope": "tasks:read", parameters: [idParam], responses: { "200": { description: "Task", ...one("Task") }, ...errors } },
        patch: { summary: "Update a task", "x-scope": "tasks:write", parameters: [idParam], requestBody: body("TaskPatch"), responses: { "200": { description: "Updated", ...one("Task") }, ...errors } },
      },
      "/api/v1/notes": {
        post: { summary: "Add a note / log an interaction", "x-scope": "activities:write", requestBody: body("NoteInput"), responses: { "201": { description: "Created" }, ...errors } },
      },
    },
    components: {
      securitySchemes: { apiKey: { type: "http", scheme: "bearer", description: "Organisation API key (crm_…)" } },
      "x-scopes": API_SCOPES,
      schemas: {
        Error: { type: "object", properties: { error: { type: "object", properties: { code: str, message: str, fields: { type: "object", additionalProperties: { type: "array", items: str } } } } } },
        PageMeta: { type: "object", properties: { page: { type: "integer" }, pageSize: { type: "integer" }, total: { type: "integer" }, totalPages: { type: "integer" } } },
        Ref: { type: "object", properties: { id: str, name: nstr } },
        Lead: {
          type: "object",
          properties: {
            id,
            firstName: str,
            lastName: nstr,
            email: nstr,
            phone: nstr,
            companyName: nstr,
            jobTitle: nstr,
            status: { type: "string", enum: ["ACTIVE", "ARCHIVED", "CONVERTED"] },
            score: { type: "integer" },
            estimatedValue: { type: ["number", "null"] },
            stage: { $ref: "#/components/schemas/Ref" },
            source: { $ref: "#/components/schemas/Ref" },
            owner: { $ref: "#/components/schemas/Ref" },
            tags: { type: "array", items: str },
            customFields: { type: "object" },
            emailOptIn: { type: "boolean" },
            whatsappOptIn: { type: "boolean" },
            utm: { type: "object" },
            createdAt: { type: "string", format: "date-time" },
            updatedAt: { type: "string", format: "date-time" },
          },
        },
        LeadInput: {
          type: "object",
          required: ["firstName"],
          properties: {
            firstName: str,
            lastName: str,
            email: str,
            phone: str,
            companyName: str,
            jobTitle: str,
            website: str,
            city: str,
            state: str,
            country: str,
            postalCode: str,
            stageId: str,
            sourceId: str,
            ownerId: { type: ["string", "null"], description: 'User id, null (unassigned) or "auto" (assignment rules, the default)' },
            estimatedValue: { type: "number" },
            description: str,
            customFields: { type: "object", description: "Keys of the organisation's lead custom fields" },
            tagIds: { type: "array", items: str },
            emailOptIn: { type: "boolean" },
            whatsappOptIn: { type: "boolean" },
          },
        },
        LeadPatch: { allOf: [{ $ref: "#/components/schemas/LeadInput" }], description: "Any subset of LeadInput fields; `stageId` and `ownerId` trigger a stage move / reassignment." },
        Contact: {
          type: "object",
          properties: { id, firstName: str, lastName: nstr, email: nstr, phone: nstr, jobTitle: nstr, lifecycleStage: { type: "string", enum: ["PROSPECT", "CUSTOMER", "CHURNED"] }, company: { $ref: "#/components/schemas/Ref" }, owner: { $ref: "#/components/schemas/Ref" }, gstin: nstr, tags: { type: "array", items: str }, customFields: { type: "object" }, createdAt: { type: "string", format: "date-time" } },
        },
        ContactInput: {
          type: "object",
          required: ["firstName"],
          properties: { firstName: str, lastName: str, email: str, phone: str, jobTitle: str, companyId: str, ownerId: str, sourceId: str, city: str, state: str, country: str, postalCode: str, stateCode: str, gstin: str, lifecycleStage: { type: "string", enum: ["PROSPECT", "CUSTOMER", "CHURNED"] }, emailOptIn: { type: "boolean" }, whatsappOptIn: { type: "boolean" }, description: str, customFields: { type: "object" }, tagIds: { type: "array", items: str } },
        },
        Deal: {
          type: "object",
          properties: { id, title: str, value: { type: "number" }, currency: str, status: { type: "string", enum: ["OPEN", "WON", "LOST"] }, probability: { type: ["integer", "null"] }, expectedCloseDate: { type: ["string", "null"], format: "date-time" }, pipeline: { $ref: "#/components/schemas/Ref" }, stage: { $ref: "#/components/schemas/Ref" }, owner: { $ref: "#/components/schemas/Ref" }, contactId: nstr, companyId: nstr, leadId: nstr, createdAt: { type: "string", format: "date-time" } },
        },
        DealInput: {
          type: "object",
          required: ["title"],
          properties: { title: str, value: { type: "number" }, currency: str, pipelineId: str, stageId: str, probability: { type: "integer" }, expectedCloseDate: { type: "string", format: "date" }, ownerId: str, contactId: str, companyId: str, leadId: str, description: str, customFields: { type: "object" } },
        },
        DealPatch: {
          type: "object",
          properties: { title: str, value: { type: "number" }, probability: { type: "integer" }, expectedCloseDate: { type: "string", format: "date" }, ownerId: str, contactId: str, companyId: str, description: str, stageId: str, status: { type: "string", enum: ["WON", "LOST"] }, lostReasonId: str, lostReasonNote: str },
        },
        Task: {
          type: "object",
          properties: { id, title: str, description: nstr, type: str, priority: str, status: str, dueAt: { type: ["string", "null"], format: "date-time" }, startAt: { type: ["string", "null"], format: "date-time" }, assignee: { $ref: "#/components/schemas/Ref" }, leadId: nstr, contactId: nstr, companyId: nstr, dealId: nstr },
        },
        TaskInput: {
          type: "object",
          required: ["title"],
          properties: { title: str, description: str, type: { type: "string", enum: ["TODO", "CALL", "EMAIL", "FOLLOW_UP", "MEETING"] }, priority: { type: "string", enum: ["LOW", "MEDIUM", "HIGH", "URGENT"] }, dueAt: { type: "string", format: "date-time" }, startAt: { type: "string", format: "date-time" }, endAt: { type: "string", format: "date-time" }, assigneeId: str, leadId: str, contactId: str, companyId: str, dealId: str, reminderMinutesBefore: { type: "integer" } },
        },
        TaskPatch: { allOf: [{ $ref: "#/components/schemas/TaskInput" }], description: "Any subset of TaskInput fields, plus `status`: COMPLETED or OPEN." },
        NoteInput: {
          type: "object",
          required: ["body"],
          properties: { body: str, type: { type: "string", enum: ["NOTE", "CALL", "MEETING", "EMAIL", "WHATSAPP"] }, title: str, occurredAt: { type: "string", format: "date-time" }, leadId: str, contactId: str, companyId: str, dealId: str },
          description: "Exactly one of leadId, contactId, companyId or dealId.",
        },
      },
    },
  };
}
