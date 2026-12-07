"use server";

import { revalidatePath } from "next/cache";
import { withCtx } from "@/server/actions/action";
import { disconnectGoogle } from "@/server/services/calendar-sync.service";

export async function disconnectGoogleAction() {
  return withCtx(async (ctx) => {
    await disconnectGoogle(ctx);
    revalidatePath("/calendar");
    revalidatePath("/integrations");
    return null;
  }, "Google Calendar disconnected.");
}
