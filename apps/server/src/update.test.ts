import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { selfUpdate } from "./update.ts";

let dir: string;
let file: string;
let asked: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "foundry-update-"));
  file = join(dir, "server.mjs");
  writeFileSync(file, "old");
  asked = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const prints = (version: string) => `console.log("${version}")`;
/** GitHub, with one release. */
const github = (version: string, code: string, promised = code) =>
  (async (url: string) => {
    asked.push(url);
    const digest = `sha256:${createHash("sha256").update(promised).digest("hex")}`;
    return url.includes("api.github.com")
      ? Response.json({ tag_name: `v${version}`, assets: [{ name: "foundryvtt-client-mcp.mjs", digest }] })
      : new Response(code);
  }) as typeof fetch;

/** The server file, after checking nothing is left lying beside it. */
const installed = () => {
  expect(readdirSync(dir)).toEqual(["server.mjs"]);
  return readFileSync(file, "utf8");
};

test("replaces itself with a newer release, once", async () => {
  const get = github("0.1.10", prints("0.1.10"));
  expect(await selfUpdate("0.1.9", file, get)).toBe("0.1.10");
  expect(installed()).toBe(prints("0.1.10"));
  expect(asked[1]).toBe("https://github.com/mbround18/foundryvtt-client-mcp/releases/download/v0.1.10/foundryvtt-client-mcp.mjs");
  // A session still running the old version finds the work done.
  expect(await selfUpdate("0.1.9", file, get)).toBe("0.1.10");
  expect(asked).toHaveLength(3);
});

test("leaves a current server, and one built from the repository, alone", async () => {
  expect(await selfUpdate("0.2.0", file, github("0.2.0", prints("0.2.0")))).toBeUndefined();
  expect(await selfUpdate("0.3.0", file, github("0.2.0", prints("0.2.0")))).toBeUndefined();
  asked = [];
  expect(await selfUpdate("0.1.0-dev", file, github("0.2.0", prints("0.2.0")))).toBeUndefined();
  expect(asked).toEqual([]);
  expect(installed()).toBe("old");
});

test("keeps the old file when the new one is damaged, broken or out of reach", async () => {
  await expect(selfUpdate("0.1.0", file, github("0.2.0", prints("0.2.0").slice(1), prints("0.2.0")))).rejects.toThrow("checksum");
  await expect(selfUpdate("0.1.0", file, github("0.2.0", "syntax error"))).rejects.toThrow();
  await expect(selfUpdate("0.1.0", file, github("0.2.0", prints("0.1.5")))).rejects.toThrow("does not start");
  await expect(selfUpdate("0.1.0", file, async () => new Response("", { status: 403 }))).rejects.toThrow("403");
  expect(installed()).toBe("old");
});
