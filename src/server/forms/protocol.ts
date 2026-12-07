/**
 * postMessage protocol between the /embed iframe and embed.js on the parent page.
 * Pure & client-safe.
 */
export const EMBED_MESSAGE_SOURCE = "orbit-crm-form";
export const EMBED_HOST_SOURCE = "orbit-crm-form-host";

export type EmbedMessage =
  | { source: typeof EMBED_MESSAGE_SOURCE; slug: string; type: "resize"; height: number }
  | { source: typeof EMBED_MESSAGE_SOURCE; slug: string; type: "submitted" }
  | { source: typeof EMBED_MESSAGE_SOURCE; slug: string; type: "redirect"; url: string };

export const EMBED_THEMES = ["light", "dark", "auto"] as const;
export type EmbedTheme = (typeof EMBED_THEMES)[number];
