/**
 * Allowed-domain handling for embedded / cross-origin form submissions. Pure & client-safe.
 * An allowed domain also allows all of its subdomains; a leading "www." or "*." is ignored.
 */

const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/** "https://www.Example.com/contact" → "example.com"; invalid input → null. */
export function normalizeDomainEntry(input: string): string | null {
  let v = input.trim().toLowerCase();
  if (!v) return null;
  v = v.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  v = v.split(/[/?#]/)[0] ?? "";
  if (v.includes("@")) v = v.slice(v.lastIndexOf("@") + 1);
  v = v.replace(/:\d+$/, "").replace(/\.$/, "");
  v = v.replace(/^\*\./, "").replace(/^\./, "").replace(/^www\./, "");
  // Require a dot (example.com, 127.0.0.1) except for localhost – "example" alone is almost always a typo.
  return HOSTNAME.test(v) && (v.includes(".") || v === "localhost") ? v : null;
}

/** Parses a newline/comma separated list (or an array) into unique normalised domains. */
export function parseAllowedDomains(input: string | string[]): { domains: string[]; invalid: string[] } {
  const items = (Array.isArray(input) ? input : input.split(/[\s,;]+/)).map((s) => s.trim()).filter(Boolean);
  const domains: string[] = [];
  const invalid: string[] = [];
  for (const item of items) {
    const d = normalizeDomainEntry(item);
    if (!d) invalid.push(item);
    else if (!domains.includes(d)) domains.push(d);
  }
  return { domains, invalid };
}

/** Lower-cased hostname (no port) of a URL or origin, or null. */
export function hostnameOf(urlOrOrigin: string | null | undefined): string | null {
  if (!urlOrOrigin || urlOrOrigin === "null") return null;
  try {
    const host = new URL(urlOrOrigin).hostname.toLowerCase().replace(/\.$/, "");
    return host || null;
  } catch {
    return null;
  }
}

/** host:port of a URL or origin (used to recognise first-party requests), or null. */
export function hostOf(urlOrOrigin: string | null | undefined): string | null {
  if (!urlOrOrigin || urlOrOrigin === "null") return null;
  try {
    return new URL(urlOrOrigin).host.toLowerCase() || null;
  } catch {
    return null;
  }
}

/** True when `hostname` equals an allowed domain or is one of its subdomains. */
export function isHostAllowed(hostname: string | null | undefined, allowed: string[]): boolean {
  if (!hostname) return false;
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return allowed.some((d) => host === d || host.endsWith(`.${d}`));
}

export type RequestSite =
  | { kind: "first-party" }
  | { kind: "third-party"; host: string }
  | { kind: "unknown" };

/**
 * Classifies where a browser request came from using Origin (preferred) or Referer.
 * `firstPartyHosts` are host:port values of this app (APP_URL host, request Host header).
 */
export function classifyRequestSite(input: { origin?: string | null; referer?: string | null; firstPartyHosts: string[] }): RequestSite {
  const source = input.origin && input.origin !== "null" ? input.origin : input.referer;
  const host = hostOf(source);
  const hostname = hostnameOf(source);
  if (!host || !hostname) return { kind: "unknown" };
  if (input.firstPartyHosts.map((h) => h.toLowerCase()).includes(host)) return { kind: "first-party" };
  return { kind: "third-party", host: hostname };
}

export type OriginDecision = { allowed: true; site: string | null } | { allowed: false; site: string | null; reason: string };

/**
 * Decides whether a submission may be accepted given the form's allowed domains.
 * - No allowed domains configured → everything is accepted.
 * - First-party posts (hosted page) are accepted; embedded posts (first-party iframe) are checked
 *   against the parent site recorded in the signed embed token.
 * - Cross-origin posts must come from an allowed domain; posts without Origin/Referer are refused.
 */
export function decideOrigin(input: { site: RequestSite; embedHost: string | null; allowedDomains: string[]; firstPartyHosts: string[] }): OriginDecision {
  const { site, embedHost, allowedDomains } = input;
  const label = site.kind === "third-party" ? site.host : site.kind === "first-party" ? (embedHost ?? null) : null;
  if (!allowedDomains.length) return { allowed: true, site: label };
  if (site.kind === "first-party") {
    if (!embedHost) return { allowed: true, site: null };
    const firstPartyNames = input.firstPartyHosts.map((h) => h.replace(/:\d+$/, "").toLowerCase());
    if (firstPartyNames.includes(embedHost) || isHostAllowed(embedHost, allowedDomains)) return { allowed: true, site: embedHost };
    return { allowed: false, site: embedHost, reason: `Embedded on ${embedHost}, which is not an allowed domain` };
  }
  if (site.kind === "third-party") {
    if (isHostAllowed(site.host, allowedDomains)) return { allowed: true, site: site.host };
    return { allowed: false, site: site.host, reason: `Posted from ${site.host}, which is not an allowed domain` };
  }
  return { allowed: false, site: null, reason: "No Origin or Referer header – the sending website could not be verified" };
}

/** CORS response headers for the public form endpoints (never allows credentials). */
export function corsHeaders(origin: string | null, allowedDomains: string[], firstPartyHosts: string[]): Record<string, string> {
  if (!origin) return {};
  if (origin === "null") return allowedDomains.length ? {} : { "Access-Control-Allow-Origin": "*" };
  const site = classifyRequestSite({ origin, firstPartyHosts });
  if (site.kind !== "third-party") return {};
  if (!allowedDomains.length) return { "Access-Control-Allow-Origin": "*" };
  if (isHostAllowed(site.host, allowedDomains)) return { "Access-Control-Allow-Origin": origin, Vary: "Origin" };
  return { Vary: "Origin" };
}
