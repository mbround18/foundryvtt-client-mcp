import { execFile } from "node:child_process";
import { readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import type { Update, Versions } from "@foundryvtt-client-mcp/contract";
import { KEYS, LIST, openRelease, sha256, SIGNATURE, type Release } from "@foundryvtt-client-mcp/release-signing";
import { isNewer, isRelease } from "./version.ts";

const REPO = "mbround18/foundryvtt-client-mcp";
const ASSET = "foundryvtt-client-mcp.mjs";
const TIMEOUT_MS = 60_000;
const RECHECK_MS = 60 * 60 * 1000;
/** GitHub answers 60 questions an hour without an account. */
const RELIST_MS = 5 * 60 * 1000;

/** `list` answers like GitHub's "list releases" API. It is not signed, so it only says what to look at. */
export type Source = { url: string; list: string; keys: string[] };
export const GITHUB: Source = {
  url: `https://github.com/${REPO}/releases`,
  list: `https://api.github.com/repos/${REPO}/releases?per_page=100`,
  keys: KEYS,
};
type Listed = { tag_name: string; draft: boolean; prerelease: boolean; published_at: string; assets: { name: string }[] };

type Options = { version: string; file: string; source?: Source; automatic?: boolean; onChange?: (update: Update | undefined, versions: Versions) => void };

/**
 * Finds releases of the server and, when asked, puts one in place of `file` for the next session to start.
 * Only releases signed by the developer count. The old file stays unless the new one is complete and runs here.
 */
export class Updater {
  update: Update | undefined;
  versions: Versions = { list: [] };
  #options: Options;
  #source: Source;
  #release: Release | undefined;
  #checking: Promise<void> | undefined;
  #checkedAt = -Infinity;
  #listing: Promise<void> | undefined;
  #listedAt = -Infinity;

  constructor(options: Options) {
    this.#options = options;
    this.#source = options.source ?? GITHUB;
  }

  #set(update: Update | undefined) {
    this.update = update;
    this.#options.onChange?.(update, this.versions);
  }

  #setVersions(versions: Versions) {
    this.versions = versions;
    this.#options.onChange?.(this.update, versions);
  }

  /** Whether the user, or automatic updating, has already picked a version in this session. */
  get #settled() {
    return this.update?.state === "installing" || this.update?.state === "installed";
  }

  /** Look up which versions can be chosen, for the popup. Never throws. */
  list(): Promise<void> {
    if (Date.now() - this.#listedAt < RELIST_MS) return Promise.resolve();
    this.#listing ??= this.#lookUp()
      .catch((error: Error) => {
        console.error(`Could not list the versions: ${error.message}`);
        this.#setVersions({ ...this.versions, problem: "Could not get the list of versions from GitHub." });
      })
      .finally(() => (this.#listing = undefined));
    return this.#listing;
  }

  async #lookUp() {
    const data = await this.#download(this.#source.list);
    if (!data) throw new Error("there is no list");
    const list = (JSON.parse(Buffer.from(data).toString()) as Listed[])
      .filter(({ draft, prerelease, assets }) => !draft && !prerelease && [ASSET, LIST, SIGNATURE].every((name) => assets.some((a) => a.name === name)))
      .map(({ tag_name, published_at }) => ({ version: tag_name.replace(/^v/, ""), date: published_at.slice(0, 10) }))
      .filter(({ version }) => isRelease(version))
      .sort((a, b) => (isNewer(a.version, b.version) ? -1 : 1));
    this.#listedAt = Date.now();
    this.#setVersions({ list });
  }

  /** Look for a newer release, at most once an hour unless `now`. Never throws: being offline is no problem. */
  check(now = false): Promise<void> {
    if (!isRelease(this.#options.version)) return Promise.resolve(); // Built from the repository.
    if (this.#settled || (!now && Date.now() - this.#checkedAt < RECHECK_MS)) return this.#checking ?? Promise.resolve();
    this.#checkedAt = Date.now();
    this.#checking ??= this.#look()
      .catch((error: Error) => console.error(`Could not check for updates: ${error.message}`))
      .finally(() => (this.#checking = undefined));
    return this.#checking;
  }

  async #look() {
    const signed = await this.#signedList("latest/download");
    if (!signed || this.#settled) return; // Not signed yet, or the user chose a version meanwhile.
    let release: Release;
    try {
      release = signed();
    } catch (error) {
      return this.#set({ state: "blocked", problem: `The latest release was refused: ${(error as Error).message}.` });
    }
    const { version, date, files } = release;
    if (!isRelease(version) || !isNewer(version, this.#options.version) || !files[ASSET]) return this.#set(undefined);
    this.#release = release;
    // Another session may have installed it already.
    const current = sha256(await readFile(this.#options.file));
    if (this.#settled) return;
    if (current === files[ASSET]) return this.#set({ state: "installed", version, date });
    this.#set({ state: "available", version, date });
    if (this.#options.automatic) await this.install(version);
  }

  /** Fetches a release's list. Calling the result checks its signature, and throws if it is not the developer's. */
  async #signedList(folder: string) {
    const [list, signature] = await Promise.all([LIST, SIGNATURE].map((name) => this.#download(`${this.#source.url}/${folder}/${name}`)));
    if (!list || !signature) return;
    return () => openRelease(list, Buffer.from(signature).toString(), REPO, this.#source.keys);
  }

  /** Install the release on offer, or any other listed one. `version` is the one the user was shown and agreed to. */
  async install(version: string): Promise<void> {
    if (this.update?.state === "installing") return;
    if (this.update?.state !== "available" || this.#release?.version !== version) return this.#switch(version);
    const release = this.#release;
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

  /** Install a version the user chose from the list, which may be older. If that fails, whatever was on offer still is. */
  async #switch(version: string) {
    const chosen = this.versions.list.find((listed) => listed.version === version);
    if (!chosen) return;
    const before = this.update;
    this.versions = { list: this.versions.list };
    this.#set({ state: "installing", ...chosen });
    try {
      const signed = await this.#signedList(`download/v${version}`);
      if (!signed) throw new Error("The release is not signed.");
      let release: Release;
      try {
        release = signed();
      } catch (error) {
        throw new Error(`The release was refused: ${(error as Error).message}.`);
      }
      // Its own number is signed too, so one release cannot be passed off as another.
      if (release.version !== version) throw new Error(`The release was refused: it was signed as ${release.version}.`);
      if (!release.files[ASSET]) throw new Error("The file is missing from the release.");
      await this.#replace(version, release.files[ASSET]);
      this.#set({ state: "installed", version, date: release.date });
    } catch (error) {
      console.error(`Could not install ${version}: ${(error as Error).message}`);
      this.versions = { ...this.versions, problem: `${version} was not installed. ${(error as Error).message}` };
      this.#set(before);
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
