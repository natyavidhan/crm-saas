"use server";

import { revalidatePath } from "next/cache";
import { withCtx } from "@/server/actions/action";
import { setOrganizationStatus } from "@/server/services/platform.service";

export async function setOrganizationStatusAction(organizationId: string, status: "ACTIVE" | "SUSPENDED") {
  return withCtx(async (ctx) => {
    await setOrganizationStatus(ctx, String(organizationId), status === "SUSPENDED" ? "SUSPENDED" : "ACTIVE");
    revalidatePath("/admin");
    return null;
  }, "Organisation updated.");
}
