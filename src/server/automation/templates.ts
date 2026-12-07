import { prisma } from "@/server/db";
import type { WorkflowDefinition, WorkflowNodeDef } from "@/server/automation/graph";

/** Starter workflows. `build` resolves organisation-specific ids (stages, templates, tags). */
export interface WorkflowTemplate {
  key: string;
  name: string;
  description: string;
  build: (organizationId: string) => Promise<WorkflowDefinition>;
}

const Y = 150;
const node = (key: string, type: WorkflowNodeDef["type"], kind: string, label: string, config: Record<string, unknown>, x: number, row: number): WorkflowNodeDef => ({
  key,
  type,
  kind,
  label,
  config,
  position: { x, y: row * Y },
});
const edge = (source: string, target: string, sourceHandle?: string) => ({ key: `${source}-${sourceHandle ?? "out"}-${target}`, source, target, sourceHandle: sourceHandle ?? null });

async function ids(organizationId: string) {
  const [stages, templates, tags] = await Promise.all([
    prisma.leadStage.findMany({ where: { organizationId }, select: { id: true, name: true, type: true } }),
    prisma.messageTemplate.findMany({ where: { organizationId }, select: { id: true, name: true, channel: true } }),
    prisma.tag.findMany({ where: { organizationId }, select: { id: true, name: true } }),
  ]);
  return {
    stage: (name: string) => stages.find((s) => s.name.toLowerCase() === name.toLowerCase())?.id ?? null,
    wonStage: stages.find((s) => s.type === "WON")?.id ?? null,
    template: (name: string) => templates.find((t) => t.name.toLowerCase() === name.toLowerCase())?.id ?? null,
    tag: (name: string) => tags.find((t) => t.name.toLowerCase() === name.toLowerCase())?.id ?? null,
  };
}

export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    key: "welcome-lead",
    name: "Welcome new leads",
    description: "Send a welcome email, schedule a follow-up for the owner and nudge them if the lead hasn't replied in 2 days.",
    async build(org) {
      const r = await ids(org);
      return {
        nodes: [
          node("trigger", "TRIGGER", "lead.created", "New lead created", {}, 0, 0),
          node("has_email", "CONDITION", "condition", "Has an email address?", { match: "all", conditions: [{ field: "lead.email", operator: "is_not_empty" }] }, 0, 1),
          node("welcome", "ACTION", "send_email", "Send welcome email", { templateId: r.template("Welcome email") }, -220, 2),
          node("welcome_wa", "ACTION", "send_whatsapp", "Send WhatsApp welcome", { templateId: r.template("welcome_message") }, 220, 2),
          node("follow_up", "ACTION", "schedule_follow_up", "Follow-up for owner", { title: "Follow up with {{lead.fullName}}", dueAmount: 1, dueUnit: "days", assignTo: "owner" }, -220, 3),
          node("wait", "DELAY", "delay", "Wait 2 days", { mode: "duration", amount: 2, unit: "days" }, -220, 4),
          node("replied", "CONDITION", "condition", "Replied?", { match: "all", conditions: [{ field: "communication.hasReplied", operator: "is_false" }] }, -220, 5),
          node("nudge", "ACTION", "notify_user", "Nudge owner", { to: "owner", title: "No reply yet from {{lead.fullName}}", message: "It's been 2 days since the welcome email. Consider calling {{lead.phone}}.", email: false }, -220, 6),
        ],
        edges: [edge("trigger", "has_email"), edge("has_email", "welcome", "true"), edge("has_email", "welcome_wa", "false"), edge("welcome", "follow_up"), edge("follow_up", "wait"), edge("wait", "replied"), edge("replied", "nudge", "true")],
      };
    },
  },
  {
    key: "won-lead-convert",
    name: "Convert leads moved to Won",
    description: "When a lead reaches the Won stage, convert it into a customer with a deal; ask the owner to add a value first if it's missing.",
    async build(org) {
      const r = await ids(org);
      return {
        nodes: [
          node("trigger", "TRIGGER", "lead.stage_changed", "Lead moved to Won", { toStageId: r.wonStage }, 0, 0),
          node("has_value", "CONDITION", "condition", "Has an estimated value?", { match: "all", conditions: [{ field: "lead.estimatedValue", operator: "gt", value: 0 }] }, 0, 1),
          node("convert", "ACTION", "convert_lead", "Convert to customer", { createDeal: true, markAsCustomer: true }, -220, 2),
          node("notify", "ACTION", "notify_user", "Tell the owner", { to: "owner", title: "{{lead.fullName}} is now a customer", message: "The lead was converted automatically and a deal was created.", email: false }, -220, 3),
          node("ask_value", "ACTION", "create_task", "Ask for deal value", { title: "Add the deal value for {{lead.fullName}} and convert", taskType: "TODO", priority: "HIGH", dueAmount: 4, dueUnit: "hours", assignTo: "owner" }, 220, 2),
        ],
        edges: [edge("trigger", "has_value"), edge("has_value", "convert", "true"), edge("convert", "notify"), edge("has_value", "ask_value", "false")],
      };
    },
  },
  {
    key: "stage-follow-up",
    name: "Call interested leads",
    description: "When a lead becomes Interested, create a call task for the owner due the same day.",
    async build(org) {
      const r = await ids(org);
      return {
        nodes: [
          node("trigger", "TRIGGER", "lead.stage_changed", "Lead moved to Interested", { toStageId: r.stage("Interested") }, 0, 0),
          node("call", "ACTION", "create_task", "Create call task", { title: "Call {{lead.fullName}} about next steps", taskType: "CALL", priority: "HIGH", dueAmount: 4, dueUnit: "hours", assignTo: "owner" }, 0, 1),
        ],
        edges: [edge("trigger", "call")],
      };
    },
  },
  {
    key: "deal-won-onboarding",
    name: "Deal won → onboarding",
    description: "Thank the customer, create a kick-off meeting task and notify admins when a deal is won.",
    async build() {
      return {
        nodes: [
          node("trigger", "TRIGGER", "deal.won", "Deal won", {}, 0, 0),
          node("thanks", "ACTION", "send_email", "Thank-you email", { subject: "Welcome aboard, {{contact.firstName}}!", body: "Hi {{contact.firstName}},\n\nThank you for choosing {{organization.name}}. {{owner.name}} will be in touch to schedule your kick-off.\n\nRegards,\n{{organization.name}}" }, 0, 1),
          node("kickoff", "ACTION", "create_task", "Schedule kick-off", { title: "Kick-off call: {{deal.title}}", taskType: "MEETING", priority: "HIGH", dueAmount: 2, dueUnit: "days", assignTo: "owner" }, 0, 2),
          node("notify", "ACTION", "notify_user", "Notify admins", { to: "role:ORG_ADMIN", title: "Deal won: {{deal.title}}", message: "Value: ₹{{deal.value}} · Owner: {{owner.name}}" }, 0, 3),
        ],
        edges: [edge("trigger", "thanks"), edge("thanks", "kickoff"), edge("kickoff", "notify")],
      };
    },
  },
  {
    key: "reengage",
    name: "Re-engage inactive customers",
    description: "After 60 days without activity, send a check-in email and tag the customer.",
    async build() {
      return {
        nodes: [
          node("trigger", "TRIGGER", "customer.inactive", "Inactive for 60 days", { days: 60 }, 0, 0),
          node("email", "ACTION", "send_email", "Check-in email", { subject: "It's been a while, {{contact.firstName}}", body: "Hi {{contact.firstName}},\n\nWe haven't spoken in a while – is there anything we can help you with?\n\n{{owner.name}}\n{{organization.name}}" }, 0, 1),
          node("task", "ACTION", "schedule_follow_up", "Follow-up call", { title: "Check in with {{contact.fullName}}", dueAmount: 3, dueUnit: "days", assignTo: "owner" }, 0, 2),
        ],
        edges: [edge("trigger", "email"), edge("email", "task")],
      };
    },
  },
  {
    key: "overdue-escalation",
    name: "Escalate overdue follow-ups",
    description: "When a follow-up is overdue, remind the owner and alert sales managers.",
    async build() {
      return {
        nodes: [
          node("trigger", "TRIGGER", "task.overdue", "Follow-up overdue", { taskType: "FOLLOW_UP" }, 0, 0),
          node("owner", "ACTION", "notify_user", "Remind owner", { to: "owner", title: "Overdue follow-up", message: "{{task.title}} is overdue.", email: true }, 0, 1),
          node("managers", "ACTION", "notify_user", "Alert managers", { to: "role:SALES_MANAGER", title: "Overdue follow-up: {{task.title}}", message: "Assigned to {{owner.name}}." }, 0, 2),
        ],
        edges: [edge("trigger", "owner"), edge("owner", "managers")],
      };
    },
  },
];
