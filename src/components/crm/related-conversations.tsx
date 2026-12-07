import Link from "next/link";
import { MailIcon, MessageCircleIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatRelative } from "@/lib/format";

export function RelatedConversations({
  conversations,
}: {
  conversations: {
    id: string;
    channel: string;
    participant: string;
    subject: string | null;
    status: string;
    unreadCount: number;
    lastMessageAt: string | null;
    lastMessagePreview: string | null;
    assignee: string | null;
    messageCount: number;
  }[];
}) {
  if (!conversations.length) return <p className="py-6 text-center text-sm text-muted-foreground">No email or WhatsApp conversations yet.</p>;
  return (
    <ul className="divide-y rounded-lg border">
      {conversations.map((c) => {
        const Icon = c.channel === "WHATSAPP" ? MessageCircleIcon : MailIcon;
        return (
          <li key={c.id}>
            <Link href={`/inbox?c=${c.id}`} className="flex items-start gap-3 px-3 py-2.5 hover:bg-accent/50">
              <Icon className="mt-0.5 size-4 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 text-sm font-medium">
                  <span className="truncate">{c.subject ?? c.participant}</span>
                  {c.unreadCount ? <Badge className="h-4 px-1.5 text-[10px]">{c.unreadCount}</Badge> : null}
                </p>
                <p className="truncate text-xs text-muted-foreground">{c.lastMessagePreview ?? "No messages"}</p>
              </div>
              <span className="text-xs whitespace-nowrap text-muted-foreground">
                {c.messageCount} msg · {c.lastMessageAt ? formatRelative(c.lastMessageAt) : "—"}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
