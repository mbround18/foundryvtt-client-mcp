import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { isNewer, isRelease } from "./version.ts";

const REPO = "mbround18/foundryvtt-client-mcp";
const ASSET = "foundryvtt-client-mcp.mjs";
const TIMEOUT_MS = 60_000;

const sha256 = (data: Uint8Array) => `sha256:${createHash("sha256").update(data).digest("hex")}`;

/**
 * Put the latest release in place of `file`, the running server, for the next session to start. Gives its version, or
 * nothing when there is none newer. The old file stays unless the new one is complete and runs on this computer.
 */
export async function selfUpdate(version: string, file: string, get: typeof fetch = fetch): Promise<string | undefined> {
  if (!isRelease(version)) return; // Built from the repository.
  const download = async (url: string) => {
    const response = await get(url, { headers: { "user-agent": "foundryvtt-client-mcp" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    return response;
  };

  const release: any = await (await download(`https://api.github.com/repos/${REPO}/releases/latest`)).json();
  const latest = String(release.tag_name).replace(/^v/, "");
  if (!isRelease(latest) || !isNewer(latest, version)) return;
  const digest = release.assets?.find((asset: any) => asset.name === ASSET)?.digest;
  if (!digest) throw new Error(`Release ${latest} gives no checksum for ${ASSET}`);

  const target = await realpath(file);
  if (sha256(await readFile(target)) === digest) return latest; // Another session got there first.
  const url = `https://github.com/${REPO}/releases/download/v${latest}/${ASSET}`;
  const data = new Uint8Array(await (await download(url)).arrayBuffer());
  if (sha256(data) !== digest) throw new Error(`The download of ${latest} does not match its checksum`);

  const fresh = `${target}.${process.pid}.mjs`;
  try {
    await writeFile(fresh, data, { mode: (await stat(target)).mode });
    // Also catches a release that needs a newer Node than this one.
    const { stdout } = await promisify(execFile)(process.execPath, [fresh, "--version"], { timeout: 15_000 });
    if (stdout.trim() !== latest) throw new Error(`The download of ${latest} does not start`);
    await rename(fresh, target);
  } finally {
    await rm(fresh, { force: true });
  }
  return latest;
}
