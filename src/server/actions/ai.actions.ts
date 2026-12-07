"use server";

import { withCtx } from "@/server/actions/action";
import { draftReply, naturalLanguageSearch, performanceSummary, recordInsights, summarizeConversation } from "@/server/services/ai.service";

/** Drafts a reply for the composer. The user reviews it; sending it marks the message AI-written. */
export async function aiDraftReplyAction(conversationId: string) {
  return withCtx((ctx) => draftReply(ctx, String(conversationId)));
}

export async function aiSummarizeConversationAction(conversationId: string) {
  return withCtx((ctx) => summarizeConversation(ctx, String(conversationId)));
}

export async function aiRecordInsightsAction(type: "lead" | "contact" | "deal", id: string) {
  return withCtx((ctx) => {
    const kind = type === "lead" || type === "contact" || type === "deal" ? type : "lead";
    return recordInsights(ctx, kind, String(id));
  });
}

export async function aiPerformanceSummaryAction(input: { range?: string; from?: string; to?: string; owner?: string }) {
  return withCtx((ctx) =>
    performanceSummary(ctx, {
      range: typeof input?.range === "string" ? input.range : undefined,
      from: typeof input?.from === "string" ? input.from : undefined,
      to: typeof input?.to === "string" ? input.to : undefined,
      owner: typeof input?.owner === "string" && input.owner ? input.owner : undefined,
    }),
  );
}

export async function aiSearchAction(query: string) {
  return withCtx((ctx) => naturalLanguageSearch(ctx, { query: String(query ?? "") }));
}
