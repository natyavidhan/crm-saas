import { prisma } from "@/server/db";
import { parseUnsubscribeToken, suppressAddress } from "@/server/messaging/outbound";
import { audit } from "@/server/audit";
import { verifySignedPayload } from "@/server/security/crypto";

export async function unsubscribeByToken(token: string) {
  const parsed = parseUnsubscribeToken(token);
  if (!parsed) return { ok: false as const };
  const org = await prisma.organization.findUnique({ where: { id: parsed.organizationId }, select: { id: true, name: true } });
  if (!org) return { ok: false as const };
  await suppressAddress(parsed.organizationId, parsed.channel, parsed.address, "UNSUBSCRIBED", "Unsubscribe link");
  await audit({ organizationId: parsed.organizationId, userId: null, actorType: "PUBLIC" }, "suppression.unsubscribed", { type: "SuppressionEntry" }, { channel: parsed.channel });
  return { ok: true as const, organizationName: org.name, channel: parsed.channel };
}

export async function describeUnsubscribe(token: string) {
  const parsed = parseUnsubscribeToken(token);
  if (!parsed) return null;
  const org = await prisma.organization.findUnique({ where: { id: parsed.organizationId }, select: { name: true } });
  if (!org) return null;
  const masked = parsed.address.replace(/^(.{2}).*(@.*)$/, "$1•••$2");
  const already = await prisma.suppressionEntry.findUnique({ where: { organizationId_channel_value: { organizationId: parsed.organizationId, channel: parsed.channel, value: parsed.address } } });
  return { organizationName: org.name, address: masked, alreadyUnsubscribed: Boolean(already) };
}

/** Click tracking: records the click and returns the destination URL. */
export async function trackClick(token: string) {
  const link = await prisma.trackedLink.findUnique({ where: { token } });
  if (!link) return null;
  const now = new Date();
  await prisma.trackedLink.update({ where: { id: link.id }, data: { clickCount: { increment: 1 }, firstClickedAt: link.firstClickedAt ?? now, lastClickedAt: now } });
  if (link.messageId) await prisma.message.updateMany({ where: { id: link.messageId, clickedAt: null }, data: { clickedAt: now } });
  if (link.campaignRecipientId) await prisma.campaignRecipient.updateMany({ where: { id: link.campaignRecipientId, clickedAt: null }, data: { clickedAt: now } });
  return /^https?:\/\//i.test(link.url) ? link.url : null;
}

/** Open tracking pixel. */
export async function trackOpen(token: string) {
  const messageId = verifySignedPayload(token);
  if (!messageId) return;
  const now = new Date();
  const msg = await prisma.message.findUnique({ where: { id: messageId }, select: { id: true, openedAt: true, campaignRecipientId: true } });
  if (!msg) return;
  if (!msg.openedAt) await prisma.message.update({ where: { id: msg.id }, data: { openedAt: now } });
  if (msg.campaignRecipientId) await prisma.campaignRecipient.updateMany({ where: { id: msg.campaignRecipientId, openedAt: null }, data: { openedAt: now } });
}
