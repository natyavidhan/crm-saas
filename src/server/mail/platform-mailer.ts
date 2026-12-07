import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import nodemailer, { type Transporter } from "nodemailer";
import { getEnv } from "@/server/env";

/**
 * Platform transactional email (verification, password reset, invitations, reminders to staff).
 * Organisation-level customer messaging lives in server/integrations/email instead.
 *
 * Transports:
 *  - smtp   – nodemailer with SMTP_* settings
 *  - resend – Resend REST API with RESEND_API_KEY
 *  - log    – sandbox: nothing is sent; the message is printed to the server log and written to
 *             .data/outbox/*.json so developers and automated tests can follow links.
 */
export interface PlatformEmail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface PlatformSendResult {
  delivered: boolean;
  transport: "smtp" | "resend" | "log";
  id?: string;
}

let smtpTransport: Transporter | undefined;

export function platformMailIsSandbox(): boolean {
  return getEnv().PLATFORM_MAIL_TRANSPORT === "log";
}

export async function sendPlatformEmail(message: PlatformEmail): Promise<PlatformSendResult> {
  const env = getEnv();
  switch (env.PLATFORM_MAIL_TRANSPORT) {
    case "smtp": {
      if (!env.SMTP_HOST) throw new Error("PLATFORM_MAIL_TRANSPORT=smtp but SMTP_HOST is not set");
      smtpTransport ??= nodemailer.createTransport({
        host: env.SMTP_HOST,
        port: env.SMTP_PORT,
        secure: env.SMTP_SECURE,
        auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } : undefined,
      });
      const info = await smtpTransport.sendMail({
        from: env.MAIL_FROM,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
      });
      return { delivered: true, transport: "smtp", id: info.messageId };
    }
    case "resend": {
      if (!env.RESEND_API_KEY) throw new Error("PLATFORM_MAIL_TRANSPORT=resend but RESEND_API_KEY is not set");
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: env.MAIL_FROM,
          to: [message.to],
          subject: message.subject,
          text: message.text,
          html: message.html,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
      if (!res.ok) throw new Error(`Resend rejected platform email: ${body.message ?? res.status}`);
      return { delivered: true, transport: "resend", id: body.id };
    }
    case "log":
    default: {
      const record = { ...message, createdAt: new Date().toISOString() };
      console.info(
        `\n[platform-mail:sandbox] NOT SENT – to=${message.to} subject="${message.subject}"\n${message.text}\n`,
      );
      try {
        const dir = path.join(process.cwd(), ".data", "outbox");
        await mkdir(dir, { recursive: true });
        const file = `${Date.now()}-${message.to.replace(/[^a-z0-9@._-]/gi, "_")}.json`;
        await writeFile(path.join(dir, file), JSON.stringify(record, null, 2));
      } catch (error) {
        console.error("[platform-mail:sandbox] could not write outbox file:", (error as Error).message);
      }
      return { delivered: false, transport: "log" };
    }
  }
}

function layout(title: string, body: string, cta?: { label: string; url: string }) {
  const appName = getEnv().NEXT_PUBLIC_APP_NAME;
  const button = cta
    ? `<p style="margin:24px 0"><a href="${cta.url}" style="background:#18181b;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:600">${cta.label}</a></p><p style="color:#71717a;font-size:12px">If the button doesn't work, copy this link:<br>${cta.url}</p>`
    : "";
  return `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#fafafa;padding:24px"><div style="max-width:520px;margin:0 auto;background:#fff;border:1px solid #e4e4e7;border-radius:12px;padding:28px"><p style="font-weight:700;margin:0 0 16px">${appName}</p><h1 style="font-size:18px;margin:0 0 12px">${title}</h1><div style="color:#3f3f46;font-size:14px;line-height:1.6">${body}</div>${button}</div></body></html>`;
}

export function verificationEmail(name: string, url: string): Omit<PlatformEmail, "to"> {
  return {
    subject: "Verify your email address",
    text: `Hi ${name},\n\nConfirm your email address to activate your account:\n${url}\n\nThis link expires in 24 hours.`,
    html: layout("Verify your email address", `<p>Hi ${escapeHtml(name)},</p><p>Confirm your email address to activate your account. This link expires in 24 hours.</p>`, {
      label: "Verify email",
      url,
    }),
  };
}

export function passwordResetEmail(name: string, url: string): Omit<PlatformEmail, "to"> {
  return {
    subject: "Reset your password",
    text: `Hi ${name},\n\nUse this link to choose a new password (valid for 1 hour):\n${url}\n\nIf you didn't request this, you can ignore this email.`,
    html: layout("Reset your password", `<p>Hi ${escapeHtml(name)},</p><p>Use the button below to choose a new password. The link is valid for 1 hour. If you didn't request this, you can ignore this email.</p>`, {
      label: "Choose a new password",
      url,
    }),
  };
}

export function invitationEmail(orgName: string, inviterName: string, roleName: string, url: string): Omit<PlatformEmail, "to"> {
  return {
    subject: `You're invited to join ${orgName}`,
    text: `${inviterName} invited you to join ${orgName} as ${roleName}.\n\nAccept the invitation:\n${url}\n\nThe invitation expires in 7 days.`,
    html: layout(`Join ${escapeHtml(orgName)}`, `<p>${escapeHtml(inviterName)} invited you to join <strong>${escapeHtml(orgName)}</strong> as ${escapeHtml(roleName)}.</p><p>The invitation expires in 7 days.</p>`, {
      label: "Accept invitation",
      url,
    }),
  };
}

export function staffNotificationEmail(title: string, body: string, url?: string): Omit<PlatformEmail, "to"> {
  return {
    subject: title,
    text: `${body}${url ? `\n\n${url}` : ""}`,
    html: layout(escapeHtml(title), `<p>${escapeHtml(body)}</p>`, url ? { label: "Open", url } : undefined),
  };
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
