import {
  BarChart3Icon,
  BoxIcon,
  Building2Icon,
  CalendarDaysIcon,
  CheckSquareIcon,
  ContactIcon,
  FileTextIcon,
  FormInputIcon,
  HandshakeIcon,
  InboxIcon,
  LayoutDashboardIcon,
  MegaphoneIcon,
  PlugIcon,
  ReceiptIndianRupeeIcon,
  SettingsIcon,
  UserPlusIcon,
  UsersIcon,
  WorkflowIcon,
  type LucideIcon,
} from "lucide-react";
import type { Permission } from "@/server/rbac/permissions";

export interface NavItem {
  title: string;
  href: string;
  icon: LucideIcon;
  /** Visible when the user has ANY of these permissions (server still enforces access). */
  anyOf?: Permission[];
  keywords?: string[];
}

export interface NavGroup {
  label?: string;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    items: [
      { title: "Overview", href: "/overview", icon: LayoutDashboardIcon, keywords: ["dashboard", "home"] },
      { title: "Inbox", href: "/inbox", icon: InboxIcon, anyOf: ["inbox.read.all", "inbox.read.own"], keywords: ["messages", "email", "whatsapp"] },
      { title: "Tasks", href: "/tasks", icon: CheckSquareIcon, keywords: ["todo", "follow-up"] },
      { title: "Calendar", href: "/calendar", icon: CalendarDaysIcon, keywords: ["meetings", "schedule"] },
    ],
  },
  {
    label: "CRM",
    items: [
      { title: "Leads", href: "/leads", icon: UserPlusIcon, anyOf: ["leads.read.all", "leads.read.own"] },
      { title: "Contacts", href: "/contacts", icon: ContactIcon, anyOf: ["contacts.read"], keywords: ["customers", "people"] },
      { title: "Companies", href: "/companies", icon: Building2Icon, anyOf: ["contacts.read"], keywords: ["accounts", "organisations"] },
      { title: "Deals", href: "/deals", icon: HandshakeIcon, anyOf: ["deals.read.all", "deals.read.own"], keywords: ["pipeline", "opportunities"] },
    ],
  },
  {
    label: "Growth",
    items: [
      { title: "Automations", href: "/automations", icon: WorkflowIcon, anyOf: ["automations.read"], keywords: ["workflows"] },
      { title: "Campaigns", href: "/campaigns", icon: MegaphoneIcon, anyOf: ["campaigns.read"], keywords: ["marketing", "segments"] },
      { title: "Forms", href: "/forms", icon: FormInputIcon, anyOf: ["forms.read"], keywords: ["lead capture"] },
    ],
  },
  {
    label: "Sales documents",
    items: [
      { title: "Products", href: "/products", icon: BoxIcon, anyOf: ["products.read"], keywords: ["catalogue", "sku"] },
      { title: "Quotations", href: "/quotations", icon: FileTextIcon, anyOf: ["quotations.read"], keywords: ["quotes", "estimates"] },
      { title: "Invoices", href: "/invoices", icon: ReceiptIndianRupeeIcon, anyOf: ["invoices.read"], keywords: ["billing", "gst", "payments"] },
    ],
  },
  {
    label: "Workspace",
    items: [
      { title: "Reports", href: "/reports", icon: BarChart3Icon, anyOf: ["reports.read.all", "reports.read.own"], keywords: ["analytics"] },
      { title: "Integrations", href: "/integrations", icon: PlugIcon, anyOf: ["integrations.manage"], keywords: ["api", "webhooks", "whatsapp"] },
      { title: "Team", href: "/team", icon: UsersIcon, anyOf: ["team.read"], keywords: ["members", "users", "roles"] },
      { title: "Settings", href: "/settings", icon: SettingsIcon, keywords: ["profile", "organisation", "pipelines"] },
    ],
  },
];

export function visibleNav(permissions: ReadonlySet<string>): NavGroup[] {
  return NAV_GROUPS.map((g) => ({
    ...g,
    items: g.items.filter((i) => !i.anyOf || i.anyOf.some((p) => permissions.has(p))),
  })).filter((g) => g.items.length > 0);
}
