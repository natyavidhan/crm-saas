import { requirePageSession } from "@/server/auth/session";
import { PageHeader } from "@/components/shared/page-header";
import { SettingsNav } from "./settings-nav";

export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const session = await requirePageSession();
  return (
    <>
      <PageHeader title="Settings" description="Manage your profile and how your organisation works." />
      <div className="flex min-w-0 flex-1 flex-col gap-6 px-4 py-4 sm:px-6 lg:flex-row">
        <SettingsNav permissions={[...session.ctx.permissions]} />
        <div className="min-w-0 flex-1 pb-10">{children}</div>
      </div>
    </>
  );
}
