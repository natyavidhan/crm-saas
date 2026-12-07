"use server";

import { revalidatePath } from "next/cache";
import { withCtx } from "@/server/actions/action";
import {
  createApiKey,
  disconnectIntegration,
  revokeApiKey,
  rotateSmtpInboundSecret,
  saveAiSettings,
  saveIntegration,
  testIntegration,
} from "@/server/services/integration.service";
import {
  createIncomingWebhook,
  deleteIncomingWebhook,
  deleteOutgoingWebhook,
  retryWebhookDelivery,
  rotateOutgoingSecret,
  saveOutgoingWebhook,
  sendTestWebhook,
} from "@/server/services/webhook.service";

const refresh = () => revalidatePath("/integrations");

export async function saveIntegrationAction(provider: string, input: unknown) {
  return withCtx(async (ctx) => {
    const res = await saveIntegration(ctx, String(provider), input);
    refresh();
    return { test: res.test, revealed: res.revealed, status: res.view.status };
  });
}

export async function testIntegrationAction(provider: string) {
  return withCtx(async (ctx) => {
    const res = await testIntegration(ctx, String(provider));
    refresh();
    return res.test;
  });
}

export async function disconnectIntegrationAction(provider: string) {
  return withCtx(async (ctx) => {
    await disconnectIntegration(ctx, String(provider));
    refresh();
    return null;
  }, "Integration disconnected. Credentials were deleted.");
}

export async function rotateSmtpInboundSecretAction() {
  return withCtx(async (ctx) => {
    const secret = await rotateSmtpInboundSecret(ctx);
    refresh();
    return { secret };
  });
}

export async function saveAiSettingsAction(input: unknown) {
  return withCtx(async (ctx) => {
    await saveAiSettings(ctx, input);
    revalidatePath("/", "layout");
    return null;
  }, "AI settings saved.");
}

export async function createApiKeyAction(input: unknown) {
  return withCtx(async (ctx) => {
    const res = await createApiKey(ctx, input);
    refresh();
    return res;
  });
}

export async function revokeApiKeyAction(id: string) {
  return withCtx(async (ctx) => {
    await revokeApiKey(ctx, String(id));
    refresh();
    return null;
  }, "API key revoked.");
}

export async function saveOutgoingWebhookAction(id: string | null, input: unknown) {
  return withCtx(async (ctx) => {
    const res = await saveOutgoingWebhook(ctx, id ? String(id) : null, input);
    refresh();
    return { id: res.webhook.id, secret: res.secret };
  });
}

export async function rotateOutgoingSecretAction(id: string) {
  return withCtx(async (ctx) => {
    const secret = await rotateOutgoingSecret(ctx, String(id));
    return { secret };
  });
}

export async function deleteOutgoingWebhookAction(id: string) {
  return withCtx(async (ctx) => {
    await deleteOutgoingWebhook(ctx, String(id));
    refresh();
    return null;
  }, "Webhook deleted.");
}

export async function sendTestWebhookAction(id: string) {
  return withCtx(async (ctx) => {
    const d = await sendTestWebhook(ctx, String(id));
    refresh();
    return { status: d.status, responseStatus: d.responseStatus, error: d.error };
  });
}

export async function retryWebhookDeliveryAction(id: string) {
  return withCtx(async (ctx) => {
    await retryWebhookDelivery(ctx, String(id));
    refresh();
    return null;
  }, "Delivery queued for retry.");
}

export async function createIncomingWebhookAction(name: string, signed: boolean) {
  return withCtx(async (ctx) => {
    const res = await createIncomingWebhook(ctx, String(name ?? ""), Boolean(signed));
    refresh();
    return res;
  });
}

export async function deleteIncomingWebhookAction(id: string) {
  return withCtx(async (ctx) => {
    await deleteIncomingWebhook(ctx, String(id));
    refresh();
    return null;
  }, "Incoming webhook deleted.");
}
