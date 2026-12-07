import { prisma } from "@/server/db";
import { ValidationError } from "@/server/errors";
import { enqueue, jobId } from "@/server/queue/queues";
import { participantFor } from "@/server/messaging/outbound";

/**
 * Enrols a contact or lead in a running drip campaign (used by the "Add to campaign" workflow
 * action and the campaign UI). Idempotent per (campaign, address).
 */
export async function enrollInCampaign(organizationId: string, campaignId: string, target: { contactId?: string | null; leadId?: string | null }) {
  const campaign = await prisma.campaign.findFirst({ where: { id: campaignId, organizationId }, include: { steps: { orderBy: { position: "asc" }, take: 1 } } });
  if (!campaign) throw new ValidationError("Campaign not found.");
  if (campaign.type !== "DRIP") return { enrolled: false, reason: "Only drip campaigns accept new enrolments." };
  if (campaign.status !== "RUNNING") return { enrolled: false, reason: `Campaign is ${campaign.status.toLowerCase()}.` };
  const [contact, lead] = await Promise.all([
    target.contactId ? prisma.contact.findFirst({ where: { id: target.contactId, organizationId } }) : null,
    target.leadId ? prisma.lead.findFirst({ where: { id: target.leadId, organizationId } }) : null,
  ]);
  const raw = campaign.channel === "EMAIL" ? (contact?.email ?? lead?.email) : (contact?.phone ?? lead?.phone);
  const address = raw ? participantFor(campaign.channel, raw) : null;
  if (!address) return { enrolled: false, reason: `No ${campaign.channel === "EMAIL" ? "email address" : "phone number"} on record.` };
  const suppressed = await prisma.suppressionEntry.findUnique({ where: { organizationId_channel_value: { organizationId, channel: campaign.channel, value: address } } });
  if (suppressed) return { enrolled: false, reason: "Recipient is on the suppression list." };
  const existing = await prisma.campaignRecipient.findUnique({ where: { campaignId_address: { campaignId, address } } });
  if (existing) return { enrolled: false, reason: "Already enrolled.", recipientId: existing.id };
  const firstDelay = campaign.steps[0]?.delayMinutes ?? 0;
  const recipient = await prisma.campaignRecipient.create({
    data: {
      organizationId,
      campaignId,
      contactId: contact?.id ?? null,
      leadId: contact ? null : (lead?.id ?? null),
      address,
      status: "ACTIVE",
      currentStep: 0,
      nextRunAt: new Date(Date.now() + firstDelay * 60_000),
    },
  });
  await enqueue("campaigns", "recipient-step", { kind: "recipient-step", campaignId, recipientId: recipient.id }, { delay: firstDelay * 60_000, jobId: jobId("cr", recipient.id, 0) });
  return { enrolled: true, recipientId: recipient.id };
}
