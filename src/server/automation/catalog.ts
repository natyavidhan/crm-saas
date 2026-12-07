/**
 * Workflow node catalogue (client-safe). The builder UI renders from this and the engine
 * validates against it.
 */
export type NodeType = "TRIGGER" | "CONDITION" | "ACTION" | "DELAY" | "BRANCH";

export interface TriggerDef {
  kind: string;
  label: string;
  description: string;
  /** Domain event that fires it (scheduled / inactivity triggers are started by the worker). */
  event?: string;
  entity: "lead" | "contact" | "deal" | "task" | "none";
}

export const TRIGGERS: TriggerDef[] = [
  { kind: "lead.created", label: "New lead created", description: "A lead is created manually, imported, captured by a form or via API.", event: "lead.created", entity: "lead" },
  { kind: "lead.stage_changed", label: "Lead stage changed", description: "A lead moves to another stage (optionally a specific one).", event: "lead.stage_changed", entity: "lead" },
  { kind: "lead.assigned", label: "Lead assigned", description: "A lead gets an owner.", event: "lead.assigned", entity: "lead" },
  { kind: "customer.created", label: "Customer created", description: "A contact becomes a customer (deal won or marked as customer).", event: "customer.created", entity: "contact" },
  { kind: "deal.won", label: "Deal won", description: "A deal is marked as won.", event: "deal.won", entity: "deal" },
  { kind: "deal.lost", label: "Deal lost", description: "A deal is marked as lost.", event: "deal.lost", entity: "deal" },
  { kind: "deal.stage_changed", label: "Deal stage changed", description: "A deal moves to another stage.", event: "deal.stage_changed", entity: "deal" },
  { kind: "form.submitted", label: "Form submitted", description: "Someone submits a lead capture form.", event: "form.submitted", entity: "lead" },
  { kind: "email.received", label: "Email received", description: "An inbound email arrives in the inbox.", event: "email.received", entity: "contact" },
  { kind: "whatsapp.received", label: "WhatsApp message received", description: "An inbound WhatsApp message arrives.", event: "whatsapp.received", entity: "contact" },
  { kind: "task.overdue", label: "Follow-up overdue", description: "A task (follow-up by default) passes its due date without being completed.", event: "task.overdue", entity: "task" },
  { kind: "task.completed", label: "Task completed", description: "A task is marked as completed.", event: "task.completed", entity: "task" },
  { kind: "quotation.accepted", label: "Quotation accepted", description: "A customer accepts a quotation (or a sent quotation is converted to an invoice).", event: "quotation.accepted", entity: "contact" },
  { kind: "invoice.issued", label: "Invoice issued", description: "An invoice is issued with its number.", event: "invoice.issued", entity: "contact" },
  { kind: "invoice.paid", label: "Invoice paid", description: "An invoice is fully paid.", event: "invoice.paid", entity: "contact" },
  { kind: "schedule", label: "Scheduled date or time", description: "Runs on a schedule (cron) or once at a date/time, optionally for every matching record.", entity: "none" },
  { kind: "webhook.received", label: "Incoming webhook", description: "An external system calls this workflow's webhook URL.", event: "webhook.received", entity: "none" },
  { kind: "customer.inactive", label: "Customer inactivity", description: "A customer has had no activity for a number of days.", entity: "contact" },
  { kind: "manual", label: "Manual / API start", description: "Started by a user on a chosen record (also used for testing).", entity: "none" },
];

export interface ActionDef {
  kind: string;
  label: string;
  description: string;
  group: "Communication" | "Records" | "Tasks" | "Team" | "Integrations";
}

export const ACTIONS: ActionDef[] = [
  { kind: "send_email", label: "Send email", description: "Email the lead/contact using a template or custom content.", group: "Communication" },
  { kind: "send_whatsapp", label: "Send WhatsApp message", description: "Send an approved WhatsApp template (or free text inside the 24-hour window).", group: "Communication" },
  { kind: "add_to_campaign", label: "Add to campaign", description: "Enrol the contact/lead in a drip campaign.", group: "Communication" },
  { kind: "assign_lead", label: "Assign lead", description: "Assign via distribution rules or to a specific person.", group: "Records" },
  { kind: "update_lead_stage", label: "Update lead status", description: "Move the lead to a stage.", group: "Records" },
  { kind: "convert_lead", label: "Convert lead to customer", description: "Create a contact (and optionally a deal) from the lead.", group: "Records" },
  { kind: "update_record", label: "Update customer information", description: "Set field values on the lead/contact/deal.", group: "Records" },
  { kind: "add_tag", label: "Add tag", description: "Tag the lead or contact.", group: "Records" },
  { kind: "remove_tag", label: "Remove tag", description: "Remove a tag from the lead or contact.", group: "Records" },
  { kind: "create_deal", label: "Create deal", description: "Open a deal for the record.", group: "Records" },
  { kind: "create_lead", label: "Create lead", description: "Create a lead from trigger data (e.g. webhook payload).", group: "Records" },
  { kind: "create_task", label: "Create task", description: "Create a task for the owner or a specific user.", group: "Tasks" },
  { kind: "schedule_follow_up", label: "Schedule follow-up", description: "Create a follow-up task due after a delay.", group: "Tasks" },
  { kind: "notify_user", label: "Notify team member", description: "In-app (and optional email) notification.", group: "Team" },
  { kind: "send_webhook", label: "Send webhook", description: "POST JSON to an external URL (HMAC signed).", group: "Integrations" },
];

export const NODE_LABELS: Record<NodeType, string> = {
  TRIGGER: "Trigger",
  CONDITION: "Condition",
  ACTION: "Action",
  DELAY: "Delay",
  BRANCH: "Branch",
};

/** Fields available to conditions, grouped by entity. Paths resolve against the execution context. */
export const CONDITION_FIELDS: { group: string; fields: { path: string; label: string; type: "text" | "number" | "date" | "boolean" | "tags" | "stage" | "source" | "user" }[] }[] = [
  {
    group: "Lead",
    fields: [
      { path: "lead.source", label: "Lead source", type: "source" },
      { path: "lead.score", label: "Lead score", type: "number" },
      { path: "lead.stage", label: "Lead stage", type: "stage" },
      { path: "lead.ownerId", label: "Assigned employee", type: "user" },
      { path: "lead.tags", label: "Lead tags", type: "tags" },
      { path: "lead.city", label: "Lead city", type: "text" },
      { path: "lead.state", label: "Lead state", type: "text" },
      { path: "lead.country", label: "Lead country", type: "text" },
      { path: "lead.estimatedValue", label: "Estimated value", type: "number" },
      { path: "lead.email", label: "Lead email", type: "text" },
      { path: "lead.phone", label: "Lead phone", type: "text" },
      { path: "lead.utmCampaign", label: "UTM campaign", type: "text" },
      { path: "lead.emailOptIn", label: "Email opt-in", type: "boolean" },
      { path: "lead.whatsappOptIn", label: "WhatsApp opt-in", type: "boolean" },
    ],
  },
  {
    group: "Contact / customer",
    fields: [
      { path: "contact.city", label: "Customer city", type: "text" },
      { path: "contact.state", label: "Customer state", type: "text" },
      { path: "contact.country", label: "Customer country", type: "text" },
      { path: "contact.tags", label: "Customer tags", type: "tags" },
      { path: "contact.lifecycleStage", label: "Lifecycle stage", type: "text" },
      { path: "contact.ownerId", label: "Relationship manager", type: "user" },
    ],
  },
  {
    group: "Deal",
    fields: [
      { path: "deal.value", label: "Deal value", type: "number" },
      { path: "deal.stage", label: "Deal stage", type: "text" },
      { path: "deal.probability", label: "Deal probability", type: "number" },
      { path: "deal.ownerId", label: "Deal owner", type: "user" },
    ],
  },
  {
    group: "Time elapsed (hours)",
    fields: [
      { path: "elapsed.sinceCreatedHours", label: "Since record created", type: "number" },
      { path: "elapsed.sinceLastActivityHours", label: "Since last activity", type: "number" },
      { path: "elapsed.sinceStageChangeHours", label: "Since stage change", type: "number" },
      { path: "elapsed.sinceTriggerHours", label: "Since workflow started", type: "number" },
    ],
  },
  {
    group: "Previous communication",
    fields: [
      { path: "communication.lastOutboundStatus", label: "Last message status", type: "text" },
      { path: "communication.hasReplied", label: "Replied after last message", type: "boolean" },
      { path: "communication.outboundCount", label: "Messages sent", type: "number" },
      { path: "communication.daysSinceLastContact", label: "Days since last contact", type: "number" },
    ],
  },
  {
    group: "Trigger",
    fields: [
      { path: "trigger.toStage", label: "New stage (stage changed)", type: "text" },
      { path: "trigger.fromStage", label: "Previous stage", type: "text" },
      { path: "trigger.body", label: "Message / webhook body", type: "text" },
    ],
  },
];

/** Template variables offered in message editors. */
export const TEMPLATE_VARIABLES = [
  "lead.firstName",
  "lead.lastName",
  "lead.fullName",
  "lead.email",
  "lead.phone",
  "lead.companyName",
  "contact.firstName",
  "contact.fullName",
  "contact.email",
  "deal.title",
  "deal.value",
  "owner.name",
  "owner.email",
  "organization.name",
  "user.name",
];

export function triggerDef(kind: string) {
  return TRIGGERS.find((t) => t.kind === kind);
}

export function actionDef(kind: string) {
  return ACTIONS.find((a) => a.kind === kind);
}
