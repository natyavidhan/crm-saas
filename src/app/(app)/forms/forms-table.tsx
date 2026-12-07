"use client";

import Link from "next/link";
import { FormInputIcon } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/data/empty-state";
import { FormStatusBadge } from "@/components/forms/form-badges";
import { formatDate, formatDateTime } from "@/lib/format";
import { FormActionsMenu } from "./form-actions-menu";
import { NewFormDialog } from "./new-form-dialog";
import { RelativeTime } from "@/components/shared/relative-time";

export interface FormRow {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  status: string;
  submissionCount: number;
  lastSubmissionAt: string | null;
  createdAt: string;
}

export function FormsTable({ rows, origin, canManage, filtered }: { rows: FormRow[]; origin: string; canManage: boolean; filtered: boolean }) {
  if (!rows.length) {
    return (
      <EmptyState
        icon={FormInputIcon}
        title={filtered ? "No forms match these filters" : "No forms yet"}
        description={
          filtered
            ? "Try a different search or status."
            : "Create a form, share its link or embed it on your website – every submission becomes a lead, routed by your assignment rules."
        }
        action={!filtered && canManage ? <NewFormDialog variant="outline" /> : null}
      />
    );
  }
  return (
    <div className="-mx-4 overflow-x-auto sm:mx-0 sm:rounded-lg sm:border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-4">Name</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="text-right">Submissions</TableHead>
            <TableHead>Last submission</TableHead>
            <TableHead>Created</TableHead>
            <TableHead className="w-12 pr-4">
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((f) => (
            <TableRow key={f.id}>
              <TableCell className="max-w-80 pl-4">
                <Link href={`/forms/${f.id}`} className="group block min-w-0">
                  <span className="block truncate font-medium group-hover:underline">{f.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">/f/{f.slug}</span>
                </Link>
              </TableCell>
              <TableCell>
                <FormStatusBadge status={f.status} />
              </TableCell>
              <TableCell className="text-right tabular">
                <Link href={`/forms/${f.id}?tab=submissions`} className="hover:underline">
                  {f.submissionCount.toLocaleString("en-IN")}
                </Link>
              </TableCell>
              <TableCell className="text-sm whitespace-nowrap text-muted-foreground">
                {/* Relative/local times differ between server render and hydration by design. */}
                {f.lastSubmissionAt ? (
                  <time dateTime={f.lastSubmissionAt} title={formatDateTime(f.lastSubmissionAt)} suppressHydrationWarning>
                    <RelativeTime date={f.lastSubmissionAt} />
                  </time>
                ) : (
                  "—"
                )}
              </TableCell>
              <TableCell className="text-sm whitespace-nowrap text-muted-foreground">
                <time dateTime={f.createdAt} suppressHydrationWarning>
                  {formatDate(f.createdAt)}
                </time>
              </TableCell>
              <TableCell className="pr-4 text-right">
                <FormActionsMenu form={f} publicUrl={`${origin}/f/${f.slug}`} canManage={canManage} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
