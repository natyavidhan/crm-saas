"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import {
  BotIcon,
  Building2Icon,
  CheckSquareIcon,
  ContactIcon,
  HandshakeIcon,
  MoonIcon,
  PlusIcon,
  SearchIcon,
  SunIcon,
  UserPlusIcon,
} from "lucide-react";
import { useTheme } from "next-themes";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/spinner";
import { useApp } from "@/components/app-shell/app-context";
import { visibleNav } from "@/components/app-shell/nav-config";
import { globalSearchAction, type SearchResult } from "@/server/actions/search.actions";
import { aiSearchAction } from "@/server/actions/ai.actions";
import { toast } from "sonner";

const TYPE_ICONS = { lead: UserPlusIcon, contact: ContactIcon, company: Building2Icon, deal: HandshakeIcon } as const;

/** Opens with ⌘K / Ctrl+K. Navigation, quick actions and live search across CRM records. */
export function CommandPalette() {
  const app = useApp();
  const router = useRouter();
  const { setTheme, resolvedTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searching, startSearch] = useTransition();
  const [asking, startAsk] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    }
    function onOpen() {
      setOpen(true);
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener("open-command-palette", onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("open-command-palette", onOpen);
    };
  }, []);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    const q = query.trim();
    if (q.length < 2) return;
    timer.current = setTimeout(() => {
      startSearch(async () => {
        const res = await globalSearchAction(q);
        setResults(res.ok ? res.data : []);
      });
    }, 200);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [query]);

  const visibleResults = query.trim().length < 2 ? [] : results;
  const nav = useMemo(() => visibleNav(new Set(app.permissions)).flatMap((g) => g.items), [app.permissions]);

  function go(href: string) {
    setOpen(false);
    setQuery("");
    router.push(href);
  }

  function askAi() {
    const q = query.trim();
    startAsk(async () => {
      const res = await aiSearchAction(q);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.info(`AI search: ${res.data.explanation}`);
      go(res.data.href);
    });
  }

  const quickActions = [
    { label: "New lead", href: "/leads?new=1", icon: UserPlusIcon, show: app.can("leads.create") },
    { label: "New contact", href: "/contacts?new=1", icon: ContactIcon, show: app.can("contacts.write") },
    { label: "New deal", href: "/deals?new=1", icon: HandshakeIcon, show: app.can("deals.write") },
    { label: "New task", href: "/tasks?new=1", icon: CheckSquareIcon, show: app.can("tasks.write") },
  ].filter((a) => a.show);

  return (
    <CommandDialog open={open} onOpenChange={setOpen} title="Command palette" description="Search records or jump to a page">
      <Command>
      <CommandInput placeholder="Search leads, contacts, companies, deals… or type a command" value={query} onValueChange={setQuery} />
      <CommandList>
        <CommandEmpty>{searching ? <Spinner className="mx-auto" /> : "No results found."}</CommandEmpty>
        {visibleResults.length > 0 ? (
          <CommandGroup heading="Records">
            {visibleResults.map((r) => {
              const Icon = TYPE_ICONS[r.type];
              return (
                <CommandItem
                  key={`${r.type}-${r.id}`}
                  value={`${r.type} ${r.title} ${r.subtitle ?? ""} ${r.id}`}
                  keywords={[query]}
                  onSelect={() => go(r.href)}
                >
                  <Icon />
                  <span className="truncate">{r.title}</span>
                  {r.subtitle ? <span className="truncate text-xs text-muted-foreground">{r.subtitle}</span> : null}
                  <CommandShortcut className="capitalize">{r.type}</CommandShortcut>
                </CommandItem>
              );
            })}
          </CommandGroup>
        ) : null}
        {app.aiEnabled && query.trim().length >= 3 ? (
          <CommandGroup heading="Ask AI">
            <CommandItem value={`ask ai ${query}`} keywords={[query]} disabled={asking} onSelect={askAi}>
              {asking ? <Spinner /> : <BotIcon />}
              <span className="truncate">Find with AI: “{query.trim()}”</span>
              <CommandShortcut>filters</CommandShortcut>
            </CommandItem>
          </CommandGroup>
        ) : null}
        {quickActions.length ? (
          <CommandGroup heading="Create">
            {quickActions.map((a) => (
              <CommandItem key={a.href} value={`create ${a.label}`} onSelect={() => go(a.href)}>
                <PlusIcon />
                {a.label}
              </CommandItem>
            ))}
          </CommandGroup>
        ) : null}
        <CommandSeparator />
        <CommandGroup heading="Go to">
          {nav.map((item) => (
            <CommandItem key={item.href} value={`go ${item.title} ${(item.keywords ?? []).join(" ")}`} onSelect={() => go(item.href)}>
              <item.icon />
              {item.title}
            </CommandItem>
          ))}
        </CommandGroup>
        <CommandGroup heading="Preferences">
          <CommandItem
            value="toggle theme dark light mode"
            onSelect={() => {
              setTheme(resolvedTheme === "dark" ? "light" : "dark");
              setOpen(false);
            }}
          >
            {resolvedTheme === "dark" ? <SunIcon /> : <MoonIcon />}
            Toggle {resolvedTheme === "dark" ? "light" : "dark"} mode
          </CommandItem>
        </CommandGroup>
      </CommandList>
      </Command>
    </CommandDialog>
  );
}

export function SearchTrigger() {
  return (
    <Button
      variant="outline"
      size="sm"
      className="h-8 w-full max-w-xs min-w-0 shrink justify-start gap-2 text-muted-foreground sm:w-64"
      onClick={() => window.dispatchEvent(new Event("open-command-palette"))}
    >
      <SearchIcon className="size-4" />
      <span className="flex-1 text-left">Search…</span>
      <Kbd className="hidden sm:inline-flex">⌘K</Kbd>
    </Button>
  );
}
