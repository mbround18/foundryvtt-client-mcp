import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename } from "node:path";
import { kindOf, MEDIA, type MediaFile } from "@foundryvtt-client-mcp/contract";

const MAX_MB = 90; // Base64 adds a third, and the connection takes 128 MiB.

/** Load a sound, picture or video. Any other type is refused, so documents and keys cannot be sent to the game this way. */
export async function readMedia(path: string): Promise<MediaFile> {
  // The game has no use for the folders on the user's computer, so only the name goes along.
  const name = basename(path);
  if (!kindOf(name)) {
    throw new Error(`${name} cannot be uploaded. Foundry takes ${[...new Set(Object.values(MEDIA).flatMap(Object.keys))].join(", ")}.`);
  }
  const file = path.replace(/^~(?=\/)/, homedir());
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) throw new Error(`There is no file at ${path}.`);
  if (!info.size) throw new Error(`${name} is empty.`);
  if (info.size > MAX_MB * 1024 * 1024) throw new Error(`${name} is ${Math.round(info.size / 1024 / 1024)} MB; the limit is ${MAX_MB} MB.`);
  return { name, data: await readFile(file, "base64") };
}

/** One file per message, so that many small ones do not add up to a message that is too large. */
export async function uploadAll(paths: string[], send: (file: MediaFile) => Promise<unknown>) {
  const uploaded: unknown[] = [];
  const failed: { name: string; why: string }[] = [];
  for (const path of paths) {
    try {
      uploaded.push({ from: basename(path), ...((await send(await readMedia(path))) as object) });
    } catch (error) {
      failed.push({ name: basename(path), why: (error as Error).message });
    }
  }
  if (!uploaded.length) throw new Error(failed.map((f) => f.why).join("\n"));
  return { uploaded, failed: failed.length ? failed : undefined };
}
