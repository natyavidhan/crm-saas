import { cookies } from "next/headers";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { Separator } from "@/components/ui/separator";
import { AppSidebar } from "@/components/app-shell/app-sidebar";
import { AppContextProvider } from "@/components/app-shell/app-context";
import { CommandPalette, SearchTrigger } from "@/components/app-shell/command-palette";
import { NotificationsBell } from "@/components/app-shell/notifications-bell";
import { RealtimeListener } from "@/components/app-shell/realtime-listener";
import { requirePageSession } from "@/server/auth/session";
import { roleLabel } from "@/server/rbac/permissions";
import { aiAvailability } from "@/server/ai/provider";
import { can } from "@/server/context";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await requirePageSession();
  const cookieStore = await cookies();
  const defaultOpen = cookieStore.get("sidebar_state")?.value !== "false";
  const aiEnabled = can(session.ctx, "ai.use") && (await aiAvailability(session.ctx.organizationId)).enabled;

  return (
    <AppContextProvider
      value={{
        user: session.user,
        organization: session.organization,
        role: session.ctx.role,
        roleName: roleLabel(session.ctx.role),
        permissions: [...session.ctx.permissions],
        memberships: session.memberships,
        aiEnabled,
      }}
    >
      <SidebarProvider defaultOpen={defaultOpen}>
        <AppSidebar />
        <SidebarInset className="min-w-0">
          <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b bg-background/95 px-3 backdrop-blur supports-[backdrop-filter]:bg-background/80">
            <SidebarTrigger className="-ml-1" />
            <Separator orientation="vertical" className="mr-1 data-[orientation=vertical]:h-4" />
            <SearchTrigger />
            <div className="ml-auto flex items-center gap-1">
              <NotificationsBell />
            </div>
          </header>
          <div className="flex min-w-0 flex-1 flex-col">{children}</div>
        </SidebarInset>
        <CommandPalette />
        <RealtimeListener />
      </SidebarProvider>
    </AppContextProvider>
  );
}
