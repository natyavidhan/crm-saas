/**
 * Permission catalogue and system role definitions. This file is the source of truth that the
 * seed (`syncRbac`) writes into the Role / Permission / RolePermission tables. At runtime
 * permissions are read from the database (see rbac/roles.ts) with these as a fallback.
 * Client-safe: contains no server imports.
 */
export const PERMISSIONS = {
  "leads.read.all": "View all leads",
  "leads.read.own": "View leads assigned to me",
  "leads.create": "Create leads",
  "leads.update": "Edit leads",
  "leads.delete": "Delete and archive leads",
  "leads.import": "Import leads from CSV",
  "leads.export": "Export leads",
  "leads.assign": "Assign leads to team members",
  "contacts.read": "View contacts and companies",
  "contacts.write": "Create and edit contacts and companies",
  "contacts.delete": "Delete contacts and companies",
  "contacts.export": "Export contacts",
  "deals.read.all": "View all deals",
  "deals.read.own": "View deals I own",
  "deals.write": "Create and edit deals",
  "deals.delete": "Delete deals",
  "tasks.read.all": "View all team tasks",
  "tasks.write": "Create and edit tasks",
  "tasks.delete": "Delete tasks",
  "inbox.read.all": "View all conversations",
  "inbox.read.own": "View conversations assigned to me",
  "inbox.send": "Send email and WhatsApp messages",
  "templates.manage": "Manage message templates",
  "automations.read": "View automations",
  "automations.manage": "Create, edit and activate automations",
  "campaigns.read": "View campaigns and segments",
  "campaigns.manage": "Manage campaigns, segments and suppression lists",
  "forms.read": "View lead capture forms",
  "forms.manage": "Manage lead capture forms",
  "products.read": "View product catalogue",
  "products.manage": "Manage products, categories and tax rates",
  "quotations.read": "View quotations",
  "quotations.manage": "Create and edit quotations",
  "invoices.read": "View invoices",
  "invoices.manage": "Create, issue and void invoices",
  "payments.record": "Record payments",
  "reports.read.all": "View organisation-wide reports",
  "reports.read.own": "View my own performance reports",
  "distribution.manage": "Manage lead assignment rules and availability",
  "integrations.manage": "Manage integrations, API keys and webhooks",
  "team.read": "View team members",
  "team.manage": "Invite members and change roles",
  "settings.manage": "Manage organisation settings, pipelines, stages and fields",
  "audit.read": "View audit logs",
  "data.export": "Export organisation data",
  "data.delete": "Delete organisation data",
  "ai.use": "Use AI assistance features",
  "platform.admin": "Platform administration (all organisations)",
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

export const ROLE_KEYS = [
  "SUPER_ADMIN",
  "ORG_ADMIN",
  "SALES_MANAGER",
  "SALES_EXECUTIVE",
  "MARKETING_EXECUTIVE",
  "SUPPORT_EXECUTIVE",
] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

/** Roles that can be granted inside an organisation (Super Admin is platform-level). */
export const ASSIGNABLE_ROLES: RoleKey[] = [
  "ORG_ADMIN",
  "SALES_MANAGER",
  "SALES_EXECUTIVE",
  "MARKETING_EXECUTIVE",
  "SUPPORT_EXECUTIVE",
];

const all = ALL_PERMISSIONS;
const orgAdmin = all.filter((p) => p !== "platform.admin");

export const ROLE_DEFINITIONS: Record<
  RoleKey,
  { name: string; description: string; rank: number; permissions: Permission[] }
> = {
  SUPER_ADMIN: {
    name: "Super Admin",
    description: "Platform operator with access to every organisation and platform administration.",
    rank: 100,
    permissions: all,
  },
  ORG_ADMIN: {
    name: "Organization Admin",
    description: "Full control of the organisation: settings, team, integrations and data.",
    rank: 80,
    permissions: orgAdmin,
  },
  SALES_MANAGER: {
    name: "Sales Manager",
    description: "Manages the sales team, pipeline, distribution rules, quotations and invoices.",
    rank: 60,
    permissions: [
      "leads.read.all",
      "leads.create",
      "leads.update",
      "leads.delete",
      "leads.import",
      "leads.export",
      "leads.assign",
      "contacts.read",
      "contacts.write",
      "contacts.delete",
      "contacts.export",
      "deals.read.all",
      "deals.write",
      "deals.delete",
      "tasks.read.all",
      "tasks.write",
      "tasks.delete",
      "inbox.read.all",
      "inbox.send",
      "templates.manage",
      "automations.read",
      "automations.manage",
      "campaigns.read",
      "forms.read",
      "products.read",
      "products.manage",
      "quotations.read",
      "quotations.manage",
      "invoices.read",
      "invoices.manage",
      "payments.record",
      "reports.read.all",
      "reports.read.own",
      "distribution.manage",
      "team.read",
      "ai.use",
    ],
  },
  SALES_EXECUTIVE: {
    name: "Sales Executive",
    description: "Works assigned leads and deals, manages own tasks and customer conversations.",
    rank: 40,
    permissions: [
      "leads.read.own",
      "leads.create",
      "leads.update",
      "contacts.read",
      "contacts.write",
      "deals.read.own",
      "deals.write",
      "tasks.write",
      "inbox.read.own",
      "inbox.send",
      "products.read",
      "quotations.read",
      "quotations.manage",
      "invoices.read",
      "reports.read.own",
      "team.read",
      "ai.use",
    ],
  },
  MARKETING_EXECUTIVE: {
    name: "Marketing Executive",
    description: "Runs campaigns, forms, segments and nurturing automations.",
    rank: 40,
    permissions: [
      "leads.read.all",
      "leads.create",
      "leads.update",
      "leads.import",
      "leads.export",
      "contacts.read",
      "contacts.write",
      "contacts.export",
      "tasks.write",
      "inbox.read.own",
      "inbox.send",
      "templates.manage",
      "automations.read",
      "automations.manage",
      "campaigns.read",
      "campaigns.manage",
      "forms.read",
      "forms.manage",
      "products.read",
      "reports.read.all",
      "reports.read.own",
      "team.read",
      "ai.use",
    ],
  },
  SUPPORT_EXECUTIVE: {
    name: "Customer Support Executive",
    description: "Handles customer conversations and keeps customer records up to date.",
    rank: 30,
    permissions: [
      "leads.read.all",
      "contacts.read",
      "contacts.write",
      "deals.read.all",
      "tasks.write",
      "inbox.read.all",
      "inbox.send",
      "products.read",
      "quotations.read",
      "invoices.read",
      "reports.read.own",
      "team.read",
      "ai.use",
    ],
  },
};

export function roleLabel(key: string): string {
  return ROLE_DEFINITIONS[key as RoleKey]?.name ?? key;
}

export function isRoleKey(value: string): value is RoleKey {
  return (ROLE_KEYS as readonly string[]).includes(value);
}
