import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { format } from "date-fns";
import { requirePageSession } from "@/server/auth/session";
import { listOrganizationsForPlatform } from "@/server/services/platform.service";
import { PageBody, PageHeader } from "@/components/shared/page-header";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { OrgStatusButton } from "./org-status-button";

export const metadata: Metadata = { title: "Platform admin" };

export default async function AdminPage() {
  const { ctx } = await requirePageSession();
  if (!ctx.isSuperAdmin) notFound();
  const { orgs, users, activeSessions } = await listOrganizationsForPlatform(ctx);
  return (
    <>
      <PageHeader title="Platform admin" description="Organisations hosted on this deployment. Visible to Super Admins only." />
      <PageBody className="grid gap-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {[
            ["Organisations", orgs.length],
            ["Users", users],
            ["Active sessions", activeSessions],
          ].map(([label, value]) => (
            <div key={label} className="rounded-lg border bg-card px-4 py-3">
              <p className="text-xs text-muted-foreground">{label}</p>
              <p className="text-xl font-semibold tabular">{value}</p>
            </div>
          ))}
        </div>
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Organisation</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Members</TableHead>
                <TableHead className="text-right">Leads</TableHead>
                <TableHead className="text-right">Contacts</TableHead>
                <TableHead className="text-right">Deals</TableHead>
                <TableHead>Created</TableHead>
                <TableHead className="pr-4" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {orgs.map((o) => (
                <TableRow key={o.id}>
                  <TableCell className="pl-4">
                    <p className="font-medium">{o.name}</p>
                    <p className="text-xs text-muted-foreground">{o.slug}</p>
                  </TableCell>
                  <TableCell>
                    <Badge variant={o.status === "ACTIVE" ? "secondary" : "destructive"}>{o.status.toLowerCase()}</Badge>
                  </TableCell>
                  <TableCell className="text-right tabular">{o._count.memberships}</TableCell>
                  <TableCell className="text-right tabular">{o._count.leads}</TableCell>
                  <TableCell className="text-right tabular">{o._count.contacts}</TableCell>
                  <TableCell className="text-right tabular">{o._count.deals}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">{format(o.createdAt, "d MMM yyyy")}</TableCell>
                  <TableCell className="pr-4 text-right">
                    {o.id === ctx.organizationId ? (
                      <span className="text-xs text-muted-foreground">Current</span>
                    ) : (
                      <OrgStatusButton id={o.id} name={o.name} status={o.status} />
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </PageBody>
    </>
  );
}
