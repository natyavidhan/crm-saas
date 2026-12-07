"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const SECTIONS: { href: string; label: string; anyOf?: string[] }[] = [
  { href: "/settings/profile", label: "Profile & security" },
  { href: "/settings/organization", label: "Organisation", anyOf: ["settings.manage"] },
  { href: "/settings/pipelines", label: "Pipelines & deal stages", anyOf: ["settings.manage"] },
  { href: "/settings/lead-stages", label: "Lead stages", anyOf: ["settings.manage"] },
  { href: "/settings/fields", label: "Custom fields", anyOf: ["settings.manage"] },
  { href: "/settings/tags", label: "Tags, sources & reasons", anyOf: ["settings.manage"] },
  { href: "/settings/distribution", label: "Lead distribution", anyOf: ["distribution.manage", "settings.manage"] },
  { href: "/settings/templates", label: "Message templates", anyOf: ["templates.manage"] },
  { href: "/settings/data", label: "Data & privacy", anyOf: ["data.export", "data.delete"] },
  { href: "/settings/audit", label: "Audit log", anyOf: ["audit.read"] },
];

export function SettingsNav({ permissions }: { permissions: string[] }) {
  const pathname = usePathname();
  const set = new Set(permissions);
  return (
    <nav aria-label="Settings" className="lg:w-56 lg:shrink-0">
      <ul className="flex gap-1 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible">
        {SECTIONS.filter((s) => !s.anyOf || s.anyOf.some((p) => set.has(p))).map((s) => {
          const active = pathname === s.href || pathname.startsWith(`${s.href}/`);
          return (
            <li key={s.href}>
              <Link
                href={s.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "block rounded-md px-2.5 py-1.5 text-sm whitespace-nowrap text-muted-foreground hover:bg-accent hover:text-foreground",
                  active && "bg-accent font-medium text-foreground",
                )}
              >
                {s.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
