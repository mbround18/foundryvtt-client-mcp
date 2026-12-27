import { execFile } from "node:child_process";
import { readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import type { Update } from "@foundryvtt-client-mcp/contract";
import { KEYS, LIST, openRelease, sha256, SIGNATURE, type Release } from "@foundryvtt-client-mcp/release-signing";
import { isNewer, isRelease } from "./version.ts";

const REPO = "mbround18/foundryvtt-client-mcp";
const ASSET = "foundryvtt-client-mcp.mjs";
const TIMEOUT_MS = 60_000;
const RECHECK_MS = 60 * 60 * 1000;

export type Source = { url: string; keys: string[] };
export const GITHUB: Source = { url: `https://github.com/${REPO}/releases`, keys: KEYS };

type Options = { version: string; file: string; source?: Source; automatic?: boolean; onChange?: (update?: Update) => void };

/**
 * Finds newer releases of the server and, when asked, puts one in place of `file` for the next session to start.
 * Only releases signed by the developer count. The old file stays unless the new one is complete and runs here.
 */
export class Updater {
  update: Update | undefined;
  #options: Options;
  #source: Source;
  #release: Release | undefined;
  #checking: Promise<void> | undefined;
  #checkedAt = -Infinity;

  constructor(options: Options) {
    this.#options = options;
    this.#source = options.source ?? GITHUB;
  }

  #set(update: Update | undefined) {
    this.update = update;
    this.#options.onChange?.(update);
  }

  /** Look for a newer release, at most once an hour unless `now`. Never throws: being offline is no problem. */
  check(now = false): Promise<void> {
    if (!isRelease(this.#options.version)) return Promise.resolve(); // Built from the repository.
    const settled = this.update?.state === "installing" || this.update?.state === "installed";
    if (settled || (!now && Date.now() - this.#checkedAt < RECHECK_MS)) return this.#checking ?? Promise.resolve();
    this.#checkedAt = Date.now();
    this.#checking ??= this.#look()
      .catch((error: Error) => console.error(`Could not check for updates: ${error.message}`))
      .finally(() => (this.#checking = undefined));
    return this.#checking;
  }

  async #look() {
    const latest = `${this.#source.url}/latest/download`;
    const [list, signature] = await Promise.all([this.#download(`${latest}/${LIST}`), this.#download(`${latest}/${SIGNATURE}`)]);
    if (!list || !signature) return; // Not signed yet.
    let release: Release;
    try {
      release = openRelease(list, Buffer.from(signature).toString(), REPO, this.#source.keys);
    } catch (error) {
      return this.#set({ state: "blocked", problem: `The latest release was refused: ${(error as Error).message}.` });
    }
    const { version, date, files } = release;
    if (!isRelease(version) || !isNewer(version, this.#options.version) || !files[ASSET]) return this.#set(undefined);
    this.#release = release;
    // Another session may have installed it already.
    if (sha256(await readFile(this.#options.file)) === files[ASSET]) return this.#set({ state: "installed", version, date });
    this.#set({ state: "available", version, date });
    if (this.#options.automatic) await this.install(version);
  }

  /** Install the release on offer. `version` is the one the user was shown and agreed to. */
  async install(version: string): Promise<void> {
    const release = this.#release;
    if (this.update?.state !== "available" || release?.version !== version) return;
    const { date } = release;
    this.#set({ state: "installing", version, date });
    try {
      await this.#replace(version, release.files[ASSET]!);
      this.#set({ state: "installed", version, date });
    } catch (error) {
      console.error(`Could not update: ${(error as Error).message}`);
      this.#set({ state: "available", version, date, problem: (error as Error).message });
    }
  }

  async #replace(version: string, digest: string) {
    const data = await this.#download(`${this.#source.url}/download/v${version}/${ASSET}`);
    if (!data) throw new Error("The file is missing from the release.");
    if (sha256(data) !== digest) throw new Error("The download does not match its signed checksum.");

    const target = await realpath(this.#options.file);
    const fresh = `${target}.${process.pid}.mjs`;
    try {
      await writeFile(fresh, data, { mode: (await stat(target)).mode });
      // Also catches a release that needs a newer Node than this one.
      const run = promisify(execFile)(process.execPath, [fresh, "--version"], { timeout: 15_000 });
      const answer = await run.then(({ stdout }) => stdout.trim(), () => undefined);
      if (answer !== version) throw new Error("The new version does not start on this computer.");
      await rename(fresh, target);
    } finally {
      await rm(fresh, { force: true });
    }
  }

  async #download(url: string): Promise<Uint8Array | undefined> {
    const response = await fetch(url, { headers: { "user-agent": "foundryvtt-client-mcp" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (response.status === 404) return;
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  }
}
