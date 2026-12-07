import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { initials } from "@/lib/utils-shared";
import { cn } from "@/lib/utils";

export function UserAvatar({ name, className }: { name?: string | null; className?: string }) {
  return (
    <Avatar className={cn("size-6", className)}>
      <AvatarFallback className="text-[10px]">{initials(name)}</AvatarFallback>
    </Avatar>
  );
}

export function OwnerCell({ name }: { name?: string | null }) {
  if (!name) return <span className="text-sm text-muted-foreground">Unassigned</span>;
  return (
    <span className="inline-flex items-center gap-1.5 text-sm">
      <UserAvatar name={name} className="size-5" />
      <span className="truncate">{name}</span>
    </span>
  );
}
