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
}
function updater(version: string, options: { automatic?: boolean; onChange?: (update?: Update) => void } = {}) {
  const url = `http://127.0.0.1:${(github.address() as AddressInfo).port}`;
  return new Updater({ version, file, source: { url, keys: [readFileSync(join(keys, "mine.pub"), "utf8")] }, ...options });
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
  const offline = new Updater({ version: "0.1.0", file, source: { url: "http://127.0.0.1:1", keys: [] } });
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
