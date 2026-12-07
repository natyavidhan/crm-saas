"use server";

import { revalidatePath } from "next/cache";
import { withCtx } from "@/server/actions/action";
import { updateOrganization } from "@/server/services/organization.service";

export async function updateOrganizationAction(input: unknown) {
  return withCtx(async (ctx) => {
    await updateOrganization(ctx, input);
    revalidatePath("/", "layout");
    return null;
  }, "Organisation settings saved.");
}
