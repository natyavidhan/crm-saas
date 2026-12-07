import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

/** Reads the newest sandbox platform email sent to `to` and extracts the first URL in it. */
export async function latestOutboxLink(to: string, contains: string): Promise<string> {
  const dir = path.join(process.cwd(), ".data", "outbox");
  const files = (await readdir(dir)).filter((f) => f.includes(to.replace(/[^a-z0-9@._-]/gi, "_"))).sort();
  for (const file of files.reverse()) {
    const mail = JSON.parse(await readFile(path.join(dir, file), "utf8")) as { text: string };
    const url = mail.text.match(/https?:\/\/\S+/)?.[0];
    if (url && url.includes(contains)) return url;
  }
  throw new Error(`No outbox email for ${to} containing ${contains}`);
}

export function tokenFromUrl(url: string): string {
  const u = new URL(url);
  return u.searchParams.get("token") ?? decodeURIComponent(u.pathname.split("/").pop()!);
}
