import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Update } from "@foundryvtt-client-mcp/contract";
import { NAMESPACE, sha256 } from "@foundryvtt-client-mcp/release-signing";
import { Updater } from "./update.ts";

const NAME = "foundryvtt-client-mcp.mjs";
let keys: string;
let github: Server;
let files: Record<string, string>;
let asked: string[];
let dir: string;
let file: string;

beforeAll(async () => {
  keys = mkdtempSync(join(tmpdir(), "foundry-keys-"));
  for (const name of ["mine", "other"]) execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", join(keys, name)]);
  github = createServer((request, response) => {
    asked.push(request.url!);
    const body = files[request.url!];
    response.writeHead(body === undefined ? 404 : 200).end(body);
  });
  await new Promise<void>((resolve) => github.listen(0, "127.0.0.1", resolve));
});
afterAll(() => {
  github.close();
  rmSync(keys, { recursive: true, force: true });
});
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "foundry-update-"));
  file = join(dir, "server.mjs");
  writeFileSync(file, "old");
  files = {};
  asked = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const prints = (version: string) => `console.log("${version}")`;
type Changes = { code?: string; served?: string; key?: string; repo?: string };
function release(version: string, changes: Changes = {}) {
  const { code = prints(version), key = "mine", repo = "mbround18/foundryvtt-client-mcp" } = changes;
  const list = JSON.stringify({ repo, version, date: "2027-01-04", files: { [NAME]: sha256(Buffer.from(code)) } });
  const signature = execFileSync("ssh-keygen", ["-q", "-Y", "sign", "-f", join(keys, key), "-n", NAMESPACE], { input: list, stdio: "pipe" });
  files = {
    "/latest/download/release.json": list,
    "/latest/download/release.json.sig": signature.toString(),
    [`/download/v${version}/${NAME}`]: changes.served ?? code,
  };
  return { list, signature: signature.toString(), served: changes.served ?? code };
}
const ASSETS = [NAME, "release.json", "release.json.sig"];
const entry = (version: string, assets = ASSETS, more = {}) => ({
  tag_name: `v${version}`, draft: false, prerelease: false, published_at: "2027-01-04T10:00:00Z", assets: assets.map((name) => ({ name })), ...more,
});
/** Several releases at once, the last being the latest. `at` publishes one under another's number. */
function releases(...all: (Changes & { version: string; at?: string })[]) {
  const every: Record<string, string> = {};
  for (const { version, at = version, ...changes } of all) {
    const made = release(version, changes);
    Object.assign(every, files, {
      [`/download/v${at}/release.json`]: made.list,
      [`/download/v${at}/release.json.sig`]: made.signature,
      [`/download/v${at}/${NAME}`]: made.served,
    });
  }
  files = { ...every, "/list": JSON.stringify(all.map(({ version, at = version }) => entry(at))) };
}
function updater(version: string, options: { automatic?: boolean; onChange?: (update?: Update) => void } = {}) {
  const url = `http://127.0.0.1:${(github.address() as AddressInfo).port}`;
  return new Updater({ version, file, source: { url, list: `${url}/list`, keys: [readFileSync(join(keys, "mine.pub"), "utf8")] }, ...options });
}
/** The server file, after checking nothing is left lying beside it. */
const installed = () => {
  expect(readdirSync(dir)).toEqual(["server.mjs"]);
  return readFileSync(file, "utf8");
};
const offered = { version: "0.1.10", date: "2027-01-04" };

test("offers a newer release, and installs it only when told to", async () => {
  release("0.1.10");
  const states: unknown[] = [];
  const u = updater("0.1.9", { onChange: (update) => states.push(update?.state) });
  await u.check();
  expect(u.update).toEqual({ state: "available", ...offered });
  expect(installed()).toBe("old");
  await u.install("0.1.11"); // Not the one on offer.
  expect(installed()).toBe("old");
  await Promise.all([u.install("0.1.10"), u.install("0.1.10")]);
  expect(installed()).toBe(prints("0.1.10"));
  expect(states).toEqual(["available", "installing", "installed"]);

  // Another session, still running the old version, finds the work done.
  const other = updater("0.1.9");
  await other.check();
  expect(other.update).toEqual({ state: "installed", ...offered });
});

test("installs by itself when set to", async () => {
  release("0.1.10");
  await updater("0.1.9", { automatic: true }).check();
  expect(installed()).toBe(prints("0.1.10"));
});

test("refuses a release somebody else signed, or signed for something else", async () => {
  for (const forged of [{ key: "other" }, { repo: "mbround18/paws" }]) {
    release("0.2.0", forged);
    const u = updater("0.1.0", { automatic: true });
    await u.check();
    expect(u.update).toMatchObject({ state: "blocked", problem: expect.stringContaining("refused") });
    await u.install("0.2.0");
  }
  expect(installed()).toBe("old");
});

test("offers nothing when current, unsigned, offline or built from the repository", async () => {
  release("0.2.0");
  for (const version of ["0.2.0", "0.3.0", "0.1.0-dev"]) {
    const u = updater(version);
    await u.check();
    expect(u.update).toBeUndefined();
  }
  expect(asked).toHaveLength(4); // The build from the repository never asks.
  delete files["/latest/download/release.json.sig"];
  const unsigned = updater("0.1.0");
  await unsigned.check();
  expect(unsigned.update).toBeUndefined();
  const offline = new Updater({ version: "0.1.0", file, source: { url: "http://127.0.0.1:1", list: "http://127.0.0.1:1", keys: [] } });
  await offline.check();
  expect(offline.update).toBeUndefined();
});

test("keeps the old file when the new one is swapped, broken or missing, and lets the user try again", async () => {
  const attempt = async () => {
    const u = updater("0.1.0");
    await u.check();
    await u.install("0.2.0");
    return u;
  };
  release("0.2.0", { served: "evil" });
  expect((await attempt()).update).toMatchObject({ state: "available", problem: expect.stringContaining("checksum") });
  release("0.2.0", { code: "syntax error" });
  expect((await attempt()).update).toMatchObject({ problem: expect.stringContaining("does not start") });
  release("0.2.0", { code: prints("0.1.5") });
  expect((await attempt()).update).toMatchObject({ problem: expect.stringContaining("does not start") });
  release("0.2.0");
  const code = files[`/download/v0.2.0/${NAME}`]!;
  delete files[`/download/v0.2.0/${NAME}`];
  const u = await attempt();
  expect(u.update).toMatchObject({ problem: expect.stringContaining("missing") });
  expect(installed()).toBe("old");
  files[`/download/v0.2.0/${NAME}`] = code;
  await u.install("0.2.0");
  expect(u.update).toEqual({ state: "installed", version: "0.2.0", date: "2027-01-04" });
});

test("looks again after an hour, or when asked to", async () => {
  const u = updater("0.1.0");
  await u.check();
  await u.check();
  expect(asked).toHaveLength(2);
  release("0.2.0");
  await u.check(true);
  expect(u.update).toMatchObject({ state: "available", version: "0.2.0" });
});

test("lists the signed releases, newest first, and asks GitHub sparingly", async () => {
  const list = [
    entry("0.1.9"), entry("0.1.10"), entry("0.1.1", [NAME]), entry("0.3.0", ASSETS, { draft: true }), entry("0.4.0", ASSETS, { prerelease: true }), entry("nightly"),
  ];
  files = { "/list": JSON.stringify(list) };
  const u = updater("0.1.0-dev");
  await Promise.all([u.list(), u.list()]);
  await u.list();
  expect(u.versions).toEqual({ list: [{ version: "0.1.10", date: "2027-01-04" }, { version: "0.1.9", date: "2027-01-04" }] });
  expect(asked).toEqual(["/list"]);
});

test("says so when the versions cannot be listed, and asks again next time", async () => {
  for (const broken of [undefined, "not JSON"]) {
    files = broken ? { "/list": broken } : {};
    const u = updater("0.1.9");
    await u.list();
    expect(u.versions).toEqual({ list: [], problem: expect.stringContaining("list of versions") });
    releases({ version: "0.1.10" });
    await u.list();
    expect(u.versions).toEqual({ list: [offered] });
  }
});

test("switches to any listed version, older ones and over a build from the repository too", async () => {
  releases({ version: "0.1.8" }, { version: "0.1.10" });
  for (const running of ["0.1.9", "0.1.0-dev"]) {
    const u = updater(running);
    await u.check();
    await u.install("0.1.8"); // Not listed yet, so the user cannot have seen it.
    expect(u.update?.state).not.toBe("installed");
    await u.list();
    await u.install("0.1.8");
    expect(u.update).toEqual({ state: "installed", version: "0.1.8", date: "2027-01-04" });
    expect(installed()).toBe(prints("0.1.8"));
    await u.check(true); // The newer one must not come back over the user's choice.
    expect(u.update).toMatchObject({ version: "0.1.8" });
    await u.install("0.1.10"); // Changed their mind.
    expect(installed()).toBe(prints("0.1.10"));
    writeFileSync(file, "old");
  }
});

test("holds a chosen version to the same checks, and keeps the offer when it fails", async () => {
  const bad: [string, Parameters<typeof releases>[0]][] = [
    ["not the developer's", { version: "0.1.8", key: "other" }],
    ["signed for mbround18/paws", { version: "0.1.8", repo: "mbround18/paws" }],
    ["signed as 0.1.7", { version: "0.1.7", at: "0.1.8" }],
    ["checksum", { version: "0.1.8", served: "evil" }],
    ["does not start", { version: "0.1.8", code: "syntax error" }],
  ];
  for (const [problem, older] of bad) {
    releases(older, { version: "0.1.10" });
    const u = updater("0.1.9");
    await Promise.all([u.check(), u.list()]);
    await u.install("0.1.8");
    expect(u.versions.problem).toContain(problem);
    expect(u.update).toEqual({ state: "available", ...offered });
    expect(installed()).toBe("old");
  }
});

test("a choice made during a check is not undone by it", async () => {
  releases({ version: "0.1.8" }, { version: "0.1.10" });
  const u = updater("0.1.9", { automatic: true });
  await u.list();
  await Promise.all([u.check(), u.install("0.1.8")]);
  expect(installed()).toBe(prints("0.1.8"));
});
