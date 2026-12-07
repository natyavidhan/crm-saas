import { createReadStream } from "node:fs";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { randomToken } from "@/server/security/crypto";

/**
 * Local-disk object storage. Keys are generated server-side (never from user input) and are
 * resolved inside UPLOAD_DIR, so path traversal is impossible. Mount UPLOAD_DIR on a persistent
 * volume in production (see docs/DEPLOYMENT.md).
 */
function root() {
  return path.resolve(process.env.UPLOAD_DIR ?? ".data/uploads");
}

function resolveKey(key: string) {
  if (!/^[a-z0-9]+\/\d{4}\/[A-Za-z0-9_-]+$/i.test(key)) throw new Error("Invalid storage key");
  const full = path.resolve(root(), key);
  if (!full.startsWith(root() + path.sep)) throw new Error("Invalid storage key");
  return full;
}

export async function putObject(organizationId: string, data: Buffer): Promise<string> {
  const key = `${organizationId}/${new Date().getUTCFullYear()}/${randomToken(18)}`;
  const full = resolveKey(key);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, data, { mode: 0o640 });
  return key;
}

export async function getObjectStream(key: string): Promise<{ stream: ReadableStream; size: number }> {
  const full = resolveKey(key);
  const info = await stat(full);
  return { stream: Readable.toWeb(createReadStream(full)) as ReadableStream, size: info.size };
}

export async function deleteObject(key: string) {
  await rm(resolveKey(key), { force: true });
}
