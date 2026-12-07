import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { ValidationError } from "@/server/errors";

/**
 * SSRF-hardened HTTP client for user-configured URLs (outgoing webhooks, "send webhook" actions).
 * The address check runs inside the socket's DNS lookup, so the IP that is actually connected
 * to is the one validated (no DNS-rebinding window). Private, loopback, link-local, CGNAT and
 * other reserved ranges are refused unless ALLOW_PRIVATE_WEBHOOK_URLS=true (dev/test only).
 */
const blocked = new net.BlockList();
for (const [addr, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blocked.addSubnet(addr, prefix, "ipv4");
}
for (const [addr, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
  ["64:ff9b::", 96],
] as const) {
  blocked.addSubnet(addr, prefix, "ipv6");
}

export function isBlockedAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return blocked.check(address, "ipv4");
  if (family === 6) {
    const mapped = address.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return blocked.check(mapped[1]!, "ipv4");
    return blocked.check(address, "ipv6");
  }
  return true;
}

function allowPrivate() {
  return process.env.ALLOW_PRIVATE_WEBHOOK_URLS === "true" || process.env.ALLOW_PRIVATE_WEBHOOK_URLS === "1";
}

export function assertSafeUrl(raw: string, opts: { allowPrivate?: boolean } = {}): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ValidationError("Enter a valid URL.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new ValidationError("Only http(s) URLs are allowed.");
  if (url.username || url.password) throw new ValidationError("URLs with embedded credentials are not allowed.");
  if (!(opts.allowPrivate ?? allowPrivate()) && net.isIP(url.hostname.replace(/^\[|\]$/g, "")) && isBlockedAddress(url.hostname.replace(/^\[|\]$/g, ""))) {
    throw new ValidationError("This address is not allowed (private or reserved network).");
  }
  return url;
}

export interface SafeResponse {
  status: number;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}

export async function safeFetch(
  rawUrl: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number; maxBodyBytes?: number; allowPrivate?: boolean } = {},
): Promise<SafeResponse> {
  const permitPrivate = init.allowPrivate ?? allowPrivate();
  const url = assertSafeUrl(rawUrl, { allowPrivate: permitPrivate });
  const client = url.protocol === "https:" ? https : http;
  const lookup: net.LookupFunction = (hostname, options, callback) => {
    dns.lookup(hostname, { ...options, all: false }, (err, address, family) => {
      if (err) return callback(err, "", 4);
      if (!permitPrivate && isBlockedAddress(address as string)) {
        return callback(new Error(`Blocked request to private address ${address}`), "", 4);
      }
      callback(null, address as string, family as number);
    });
  };
  return new Promise((resolve, reject) => {
    const req = client.request(
      url,
      {
        method: init.method ?? "POST",
        headers: { "User-Agent": "CRM-Webhooks/1.0", ...init.headers },
        lookup,
        timeout: init.timeoutMs ?? 10_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const max = init.maxBodyBytes ?? 64 * 1024;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size <= max) chunks.push(c);
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), headers: res.headers }));
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error("Request timed out")));
    req.on("error", reject);
    if (init.body) req.write(init.body);
    req.end();
  });
}
