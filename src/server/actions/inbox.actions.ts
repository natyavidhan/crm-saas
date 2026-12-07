"use server";

import { revalidatePath } from "next/cache";
import { withCtx } from "@/server/actions/action";
import {
  addInternalNote,
  approveMessage,
  assignConversation,
  discardOrCancelMessage,
  markConversationRead,
  sendFromInbox,
  setConversationStatus,
} from "@/server/services/inbox.service";

const refresh = () => revalidatePath("/inbox");

export async function sendMessageAction(input: unknown) {
  return withCtx(async (ctx) => {
    const msg = await sendFromInbox(ctx, input);
    refresh();
    return { id: msg.id, status: msg.status, conversationId: msg.conversationId, error: msg.error };
  });
}

export async function addInternalNoteAction(conversationId: string, body: string) {
  return withCtx(async (ctx) => {
    await addInternalNote(ctx, String(conversationId), String(body ?? ""));
    refresh();
    return null;
  });
}

export async function markReadAction(conversationId: string) {
  return withCtx(async (ctx) => {
    await markConversationRead(ctx, String(conversationId));
    return null;
  });
}

export async function assignConversationAction(conversationId: string, assigneeId: string | null) {
  return withCtx(async (ctx) => {
    await assignConversation(ctx, String(conversationId), assigneeId ? String(assigneeId) : null);
    refresh();
    return null;
  }, "Conversation assigned.");
}

export async function setConversationStatusAction(conversationId: string, status: "OPEN" | "PENDING" | "CLOSED") {
  return withCtx(async (ctx) => {
    await setConversationStatus(ctx, String(conversationId), status);
    refresh();
    return null;
  });
}

export async function approveMessageAction(messageId: string, body?: string) {
  return withCtx(async (ctx) => {
    await approveMessage(ctx, String(messageId), body ? String(body) : undefined);
    refresh();
    return null;
  }, "Approved and queued for delivery.");
}

export async function cancelMessageAction(messageId: string) {
  return withCtx(async (ctx) => {
    await discardOrCancelMessage(ctx, String(messageId));
    refresh();
    return null;
  }, "Message cancelled.");
}
