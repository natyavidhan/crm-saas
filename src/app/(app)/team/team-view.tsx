"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { CopyIcon, MailPlusIcon, MoreHorizontalIcon, SlidersHorizontalIcon, UserXIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { SectionCard } from "@/components/shared/section-card";
import { FieldErrorText, FormMessage } from "@/components/shared/form-message";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { useServerAction } from "@/hooks/use-server-action";
import {
  changeMemberRoleAction,
  inviteMemberAction,
  removeMemberAction,
  revokeInvitationAction,
  setMemberStatusAction,
  updateMemberDistributionAction,
} from "@/server/actions/team.actions";
import { initials } from "@/lib/utils-shared";

interface Member {
  id: string;
  userId: string;
  name: string;
  email: string;
  jobTitle: string | null;
  roleKey: string;
  roleName: string;
  status: "ACTIVE" | "SUSPENDED";
  isAvailable: boolean;
  unavailableUntil: string | null;
  maxOpenLeads: number | null;
  territories: string[];
  lastLoginAt: string | null;
  joinedAt: string;
  openLeads: number;
  openTasks: number;
  openDeals: number;
}

interface Invitation {
  id: string;
  email: string;
  roleName: string;
  invitedBy: string | null;
  expiresAt: string;
  createdAt: string;
}

export function TeamView({
  members,
  invitations,
  roles,
  currentUserId,
  canManage,
  canDistribute,
}: {
  members: Member[];
  invitations: Invitation[];
  roles: { key: string; name: string; description: string }[];
  currentUserId: string;
  canManage: boolean;
  canDistribute: boolean;
}) {
  const router = useRouter();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [distributionFor, setDistributionFor] = useState<Member | null>(null);
  const [removeFor, setRemoveFor] = useState<Member | null>(null);
  const { pending, run } = useServerAction();
  const refresh = () => router.refresh();

  return (
    <div className="grid gap-6 px-4 py-4 sm:px-6">
      <SectionCard
        title="Members"
        description="Workload shows open leads, deals and tasks currently owned by each member."
        actions={
          canManage ? (
            <Button size="sm" onClick={() => setInviteOpen(true)}>
              <MailPlusIcon />
              Invite member
            </Button>
          ) : null
        }
        className="overflow-hidden"
      >
        <div className="-mx-4 -my-4 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Member</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Leads</TableHead>
                <TableHead className="text-right">Deals</TableHead>
                <TableHead className="text-right">Tasks</TableHead>
                <TableHead>Last active</TableHead>
                <TableHead className="w-10 pr-4" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {members.map((m) => {
                const isSelf = m.userId === currentUserId;
                return (
                  <TableRow key={m.id} className={m.status === "SUSPENDED" ? "opacity-60" : undefined}>
                    <TableCell className="pl-4">
                      <div className="flex items-center gap-2.5">
                        <Avatar className="size-7">
                          <AvatarFallback className="text-[11px]">{initials(m.name)}</AvatarFallback>
                        </Avatar>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">
                            {m.name} {isSelf ? <span className="text-muted-foreground">(you)</span> : null}
                          </p>
                          <p className="truncate text-xs text-muted-foreground">{m.email}</p>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      {canManage && !isSelf ? (
                        <NativeSelect
                          aria-label={`Role for ${m.name}`}
                          className="w-48"
                          value={m.roleKey}
                          disabled={pending}
                          onChange={(e) => run(() => changeMemberRoleAction(m.id, e.target.value), { onSuccess: refresh })}
                        >
                          {roles.map((r) => (
                            <option key={r.key} value={r.key}>
                              {r.name}
                            </option>
                          ))}
                        </NativeSelect>
                      ) : (
                        <span className="text-sm">{m.roleName}</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {m.status === "SUSPENDED" ? (
                          <Badge variant="destructive">Suspended</Badge>
                        ) : m.isAvailable ? (
                          <Badge variant="secondary">Available</Badge>
                        ) : (
                          <Badge variant="outline">Unavailable</Badge>
                        )}
                        {m.territories.length ? (
                          <Badge variant="outline" className="max-w-40 truncate capitalize" title={m.territories.join(", ")}>
                            {m.territories.join(", ")}
                          </Badge>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular">
                      {m.openLeads}
                      {m.maxOpenLeads ? <span className="text-muted-foreground">/{m.maxOpenLeads}</span> : null}
                    </TableCell>
                    <TableCell className="text-right tabular">{m.openDeals}</TableCell>
                    <TableCell className="text-right tabular">{m.openTasks}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {m.lastLoginAt ? formatDistanceToNow(new Date(m.lastLoginAt), { addSuffix: true }) : "Never"}
                    </TableCell>
                    <TableCell className="pr-4">
                      {canDistribute || canManage || isSelf ? (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${m.name}`}>
                              <MoreHorizontalIcon />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => setDistributionFor(m)}>
                              <SlidersHorizontalIcon />
                              Availability & territories
                            </DropdownMenuItem>
                            {canManage && !isSelf ? (
                              <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  onSelect={() =>
                                    run(() => setMemberStatusAction(m.id, m.status === "ACTIVE" ? "SUSPENDED" : "ACTIVE"), {
                                      onSuccess: refresh,
                                    })
                                  }
                                >
                                  {m.status === "ACTIVE" ? "Suspend access" : "Reactivate"}
                                </DropdownMenuItem>
                                <DropdownMenuItem variant="destructive" onSelect={() => setRemoveFor(m)}>
                                  <UserXIcon />
                                  Remove from organisation
                                </DropdownMenuItem>
                              </>
                            ) : null}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </SectionCard>

      {canManage ? (
        <SectionCard title="Pending invitations" description="Invitations expire after 7 days.">
          {invitations.length === 0 ? (
            <p className="text-sm text-muted-foreground">No pending invitations.</p>
          ) : (
            <ul className="divide-y">
              {invitations.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{i.email}</p>
                    <p className="text-xs text-muted-foreground">
                      {i.roleName} · invited {i.invitedBy ? `by ${i.invitedBy} ` : ""}
                      {formatDistanceToNow(new Date(i.createdAt), { addSuffix: true })} · expires{" "}
                      {formatDistanceToNow(new Date(i.expiresAt), { addSuffix: true })}
                    </p>
                  </div>
                  <ConfirmButton
                    variant="ghost"
                    size="sm"
                    title="Revoke this invitation?"
                    description={`${i.email} will no longer be able to join with this link.`}
                    confirmLabel="Revoke"
                    destructive
                    onConfirm={() => run(() => revokeInvitationAction(i.id), { onSuccess: refresh })}
                  >
                    Revoke
                  </ConfirmButton>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      ) : null}

      <InviteDialog open={inviteOpen} onOpenChange={setInviteOpen} roles={roles} onDone={refresh} />
      {distributionFor ? (
        <DistributionDialog
          member={distributionFor}
          fullAccess={canDistribute}
          onClose={() => setDistributionFor(null)}
          onDone={refresh}
        />
      ) : null}
      {removeFor ? (
        <RemoveDialog
          member={removeFor}
          others={members.filter((m) => m.id !== removeFor.id && m.status === "ACTIVE")}
          onClose={() => setRemoveFor(null)}
          onDone={refresh}
        />
      ) : null}
    </div>
  );
}

function InviteDialog({
  open,
  onOpenChange,
  roles,
  onDone,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  roles: { key: string; name: string; description: string }[];
  onDone: () => void;
}) {
  const { pending, run, fieldErrors } = useServerAction();
  const [role, setRole] = useState("SALES_EXECUTIVE");
  const [sandboxLink, setSandboxLink] = useState<string | null>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) setSandboxLink(null);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Invite a team member</DialogTitle>
          <DialogDescription>They&apos;ll receive an email with a link to join this organisation.</DialogDescription>
        </DialogHeader>
        {sandboxLink ? (
          <div className="grid gap-3">
            <FormMessage type="info">
              Platform email is in sandbox mode, so the invitation email was <strong>not sent</strong>. Share this link
              with the person directly:
            </FormMessage>
            <div className="flex gap-2">
              <Input readOnly value={sandboxLink} onFocus={(e) => e.currentTarget.select()} />
              <Button
                variant="outline"
                size="icon"
                aria-label="Copy invitation link"
                onClick={() => navigator.clipboard.writeText(sandboxLink).then(() => toast.success("Link copied"))}
              >
                <CopyIcon />
              </Button>
            </div>
          </div>
        ) : (
          <form
            id="invite-form"
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              const email = String(new FormData(e.currentTarget).get("email") ?? "");
              run(() => inviteMemberAction({ email, role }), {
                onSuccess: (res) => {
                  onDone();
                  if (res.url) setSandboxLink(res.url);
                  else {
                    toast.success(`Invitation sent to ${email}`);
                    onOpenChange(false);
                  }
                },
              });
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="invite-email">Email</Label>
              <Input id="invite-email" name="email" type="email" required autoFocus />
              <FieldErrorText errors={fieldErrors.email} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="invite-role">Role</Label>
              <NativeSelect id="invite-role" value={role} onChange={(e) => setRole(e.target.value)}>
                {roles.map((r) => (
                  <option key={r.key} value={r.key}>
                    {r.name}
                  </option>
                ))}
              </NativeSelect>
              <p className="text-xs text-muted-foreground">{roles.find((r) => r.key === role)?.description}</p>
            </div>
          </form>
        )}
        <DialogFooter>
          {sandboxLink ? (
            <Button onClick={() => onOpenChange(false)}>Done</Button>
          ) : (
            <Button type="submit" form="invite-form" disabled={pending}>
              {pending ? <Spinner /> : null}
              Send invitation
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DistributionDialog({
  member,
  fullAccess,
  onClose,
  onDone,
}: {
  member: Member;
  fullAccess: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const { pending, run, fieldErrors } = useServerAction();
  const [available, setAvailable] = useState(member.isAvailable);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Availability · {member.name}</DialogTitle>
          <DialogDescription>Used by automated lead distribution rules.</DialogDescription>
        </DialogHeader>
        <form
          id="distribution-form"
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            const until = String(fd.get("unavailableUntil") ?? "");
            const max = String(fd.get("maxOpenLeads") ?? "");
            run(
              () =>
                updateMemberDistributionAction(member.id, {
                  isAvailable: available,
                  unavailableUntil: until ? new Date(until).toISOString() : null,
                  maxOpenLeads: max ? Number(max) : null,
                  territories: String(fd.get("territories") ?? "")
                    .split(",")
                    .map((t) => t.trim())
                    .filter(Boolean),
                }),
              {
                onSuccess: () => {
                  onDone();
                  onClose();
                },
              },
            );
          }}
        >
          <div className="flex items-center justify-between gap-4 rounded-md border px-3 py-2.5">
            <div>
              <Label htmlFor="available">Accepting new leads</Label>
              <p className="text-xs text-muted-foreground">Unavailable members are skipped by assignment rules.</p>
            </div>
            <Switch id="available" checked={available} onCheckedChange={setAvailable} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="unavailableUntil">Unavailable until (optional)</Label>
            <Input
              id="unavailableUntil"
              name="unavailableUntil"
              type="date"
              defaultValue={member.unavailableUntil?.slice(0, 10) ?? ""}
            />
            <p className="text-xs text-muted-foreground">Availability resumes automatically after this date.</p>
          </div>
          {fullAccess ? (
            <>
              <div className="grid gap-1.5">
                <Label htmlFor="maxOpenLeads">Maximum open leads (capacity)</Label>
                <Input id="maxOpenLeads" name="maxOpenLeads" type="number" min={0} defaultValue={member.maxOpenLeads ?? ""} />
                <FieldErrorText errors={fieldErrors.maxOpenLeads} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="territories">Territories</Label>
                <Input
                  id="territories"
                  name="territories"
                  placeholder="e.g. Maharashtra, Pune, India"
                  defaultValue={member.territories.join(", ")}
                />
                <p className="text-xs text-muted-foreground">
                  Comma-separated cities, states or countries matched by location-based assignment.
                </p>
              </div>
            </>
          ) : null}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="distribution-form" disabled={pending}>
            {pending ? <Spinner /> : null}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RemoveDialog({
  member,
  others,
  onClose,
  onDone,
}: {
  member: Member;
  others: Member[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { pending, run } = useServerAction();
  const [reassignTo, setReassignTo] = useState("");
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remove {member.name}?</DialogTitle>
          <DialogDescription>
            They will lose access to this organisation immediately. {member.openLeads} open lead(s), {member.openDeals} open
            deal(s) and {member.openTasks} open task(s) are assigned to them.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor="reassign">Reassign their open work to</Label>
          <NativeSelect id="reassign" value={reassignTo} onChange={(e) => setReassignTo(e.target.value)}>
            <option value="">Leave unassigned</option>
            {others.map((o) => (
              <option key={o.userId} value={o.userId}>
                {o.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={pending}
            onClick={() =>
              run(() => removeMemberAction(member.id, reassignTo || null), {
                onSuccess: () => {
                  onDone();
                  onClose();
                },
              })
            }
          >
            {pending ? <Spinner /> : null}
            Remove member
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
