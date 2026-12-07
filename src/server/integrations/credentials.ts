import type { IntegrationProvider } from "@/generated/prisma/client";
import { prisma } from "@/server/db";
import { decryptJson } from "@/server/security/crypto";

export interface SmtpCredentials {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  password?: string;
  fromEmail: string;
  fromName?: string;
  /** HMAC secret for the generic inbound-email webhook (optional). */
  inboundSecret?: string;
}

export interface ResendCredentials {
  apiKey: string;
  fromEmail: string;
  fromName?: string;
  webhookSecret?: string;
}

/** Default Meta Graph API version for the WhatsApp Cloud API (v26.0, July 2026). Configurable per integration. */
export const WHATSAPP_DEFAULT_API_VERSION = "v26.0";

export interface WhatsAppCredentials {
  accessToken: string;
  phoneNumberId: string;
  wabaId?: string;
  appSecret: string;
  verifyToken: string;
  apiVersion?: string;
}

export interface AiCredentials {
  apiKey: string;
  baseUrl?: string;
  model?: string;
}

export type CredentialMap = {
  SMTP: SmtpCredentials;
  RESEND: ResendCredentials;
  WHATSAPP: WhatsAppCredentials;
  GOOGLE_CALENDAR: Record<string, never>;
  OPENAI: AiCredentials;
  ANTHROPIC: AiCredentials;
  OPENAI_COMPATIBLE: AiCredentials;
};

/** Loads and decrypts a CONNECTED integration's credentials, or null when not configured. */
export async function getConnectedCredentials<P extends IntegrationProvider>(
  organizationId: string,
  provider: P,
): Promise<{ id: string; credentials: CredentialMap[P]; config: Record<string, unknown> } | null> {
  const row = await prisma.integration.findUnique({ where: { organizationId_provider: { organizationId, provider } } });
  if (!row || row.status !== "CONNECTED" || !row.encryptedCredentials) return null;
  try {
    return { id: row.id, credentials: decryptJson<CredentialMap[P]>(row.encryptedCredentials), config: (row.config as Record<string, unknown>) ?? {} };
  } catch (error) {
    console.error(`[integrations] cannot decrypt ${provider} credentials for ${organizationId}:`, (error as Error).message);
    return null;
  }
}
