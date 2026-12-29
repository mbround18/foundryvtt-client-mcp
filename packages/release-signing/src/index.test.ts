import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { isSigned, KEYS, NAMESPACE, openRelease } from "./index.ts";

let dir: string;
const pub = (name: string) => readFileSync(join(dir, `${name}.pub`), "utf8");
const keygen = (name: string, type = "ed25519") =>
  execFileSync("ssh-keygen", ["-q", "-t", type, "-N", "", "-C", name, "-f", join(dir, name)]);
function sign(text: string, key = "mine", namespace = NAMESPACE) {
  return execFileSync("ssh-keygen", ["-q", "-Y", "sign", "-f", join(dir, key), "-n", namespace], { input: text, stdio: "pipe" }).toString();
}
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "release-signing-"));
  keygen("mine");
  keygen("spare");
  keygen("other");
  keygen("ecdsa", "ecdsa");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const text = JSON.stringify({ repo: "me/app", version: "1.0.0", date: "2027-01-01", files: {} });
const data = Buffer.from(text);

test("accepts what ssh-keygen signed with a known key", () => {
  const keys = [pub("mine"), pub("spare")];
  expect(openRelease(data, sign(text), "me/app", keys).version).toBe("1.0.0");
  expect(openRelease(data, sign(text, "spare"), "me/app", keys).version).toBe("1.0.0");
});

test("refuses changed contents, another key, another purpose and another repository", () => {
  const keys = [pub("mine")];
  const refused = "not the developer's";
  expect(() => openRelease(Buffer.from(text.replace("1.0.0", "1.0.1")), sign(text), "me/app", keys)).toThrow(refused);
  expect(() => openRelease(data, sign(text, "other"), "me/app", keys)).toThrow(refused);
  expect(() => openRelease(data, sign(text, "mine", "git"), "me/app", keys)).toThrow(refused);
  expect(() => openRelease(data, sign(text), "me/other", keys)).toThrow("signed for me/app");
  expect(isSigned(data, sign(text, "ecdsa"), [pub("ecdsa")], NAMESPACE)).toBe(false);
});

test("refuses damaged signatures", () => {
  const keys = [pub("mine")];
  const good = sign(text);
  const raw = Buffer.from(good.replace(/-----.*-----|\s/g, ""), "base64");
  const armor = (bytes: Buffer) => `-----BEGIN SSH SIGNATURE-----\n${bytes.toString("base64")}\n-----END SSH SIGNATURE-----\n`;
  expect(isSigned(data, armor(raw), keys, NAMESPACE)).toBe(true);
  for (let i = 0; i < raw.length; i++) {
    const bad = Buffer.from(raw);
    bad[i]! ^= 1;
    expect(isSigned(data, armor(bad), keys, NAMESPACE), `byte ${i}`).toBe(false);
    expect(isSigned(data, armor(raw.subarray(0, i)), keys, NAMESPACE), `cut at ${i}`).toBe(false);
  }
  expect(isSigned(data, armor(Buffer.concat([raw, raw])), keys, NAMESPACE)).toBe(false);
  expect(isSigned(data, "", keys, NAMESPACE)).toBe(false);
});

test("the built-in keys are two different Ed25519 keys", () => {
  expect(new Set(KEYS.map((key) => key.split(" ")[1])).size).toBe(2);
  for (const key of KEYS) expect(key).toMatch(/^ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI\S{43} /);
});

test("paws.toml and the published list have the same keys as the server", () => {
  const listed = (file: string) => readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8").match(/ssh-ed25519 [A-Za-z0-9+/=]+/g);
  const keys = KEYS.map((key) => key.split(" ").slice(0, 2).join(" "));
  expect(listed("paws.toml")).toEqual(keys);
  expect(listed("docs/release-signers")).toEqual(keys);
});
