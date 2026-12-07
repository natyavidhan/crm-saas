import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { listTemplates, templateCanSync } from "@/server/services/template.service";
import { getConnectedCredentials } from "@/server/integrations/credentials";
import { TemplatesManager } from "./templates-manager";

export const metadata: Metadata = { title: "Message templates" };

export default async function TemplatesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ctx } = await requirePageSession();
  if (!can(ctx, "templates.manage")) notFound();
  const sp = await searchParams;
  const archived = sp.archived === "1";
  const [templates, canSync, waConnected] = await Promise.all([
    listTemplates(ctx, { channel: sp.channel, archived, q: sp.q }),
    templateCanSync(ctx.organizationId),
    getConnectedCredentials(ctx.organizationId, "WHATSAPP").then(Boolean),
  ]);
  return (
    <TemplatesManager
      archived={archived}
      channel={sp.channel === "EMAIL" || sp.channel === "WHATSAPP" ? sp.channel : ""}
      canSync={canSync}
      waConnected={waConnected}
      templates={templates.map((t) => ({
        id: t.id,
        name: t.name,
        channel: t.channel,
        category: t.category,
        subject: t.subject,
        body: t.body,
        whatsappTemplateName: t.whatsappTemplateName,
        whatsappLanguage: t.whatsappLanguage,
        whatsappStatus: t.whatsappStatus,
        variables: t.variables,
        needsMapping: t.needsMapping,
        usage: { messages: t._count.messages, campaigns: t._count.campaigns + t._count.campaignSteps },
        updatedAt: t.updatedAt.toISOString(),
      }))}
    />
  );
}
