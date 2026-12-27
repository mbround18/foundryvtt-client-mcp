#!/usr/bin/env node
// TODO(shared): paws release sign
// Signs a published GitHub release with your SSH key: sign-release v1.2.3 [--dry-run]
// Only signs files it can rebuild, byte for byte, from the tagged commit. The repository's package.json says how:
//   "releaseSigning": { "build": "<command, given VERSION>", "output": "<folder it fills>", "required": ["<file that must match>"] }
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { LIST, NAMESPACE, openRelease, sha256, SIGNATURE } from "../src/index.ts";

const [tag, option] = process.argv.slice(2);
if (!/^v\d+\.\d+\.\d+$/.test(tag ?? "") || (option && option !== "--dry-run")) {
  console.error("Usage: sign-release v1.2.3 [--dry-run]");
  process.exit(2);
}
const key = process.env.RELEASE_KEY ?? join(homedir(), ".ssh/mbround18-release");
const read = (command, ...args) => execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
const root = read("git", "rev-parse", "--show-toplevel");
process.chdir(root);
const config = JSON.parse(readFileSync("package.json", "utf8")).releaseSigning;
const repo = read("gh", "repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner");
const version = tag.slice(1);

const work = mkdtempSync(join(tmpdir(), "sign-release-"));
const source = join(work, "source");
const published = join(work, "published");
try {
  // Straight from GitHub, as a tag already here could be out of date.
  read("git", "fetch", "--quiet", "--no-tags", "origin", `refs/tags/${tag}`);
  const commit = read("git", "rev-parse", "FETCH_HEAD^{commit}");
  // Rebuilding proves the files match the commit; the commit's own signature shows the code is yours.
  const [state, signer] = read("git", "log", "-1", "--format=%G?%n%GS", commit).split("\n");
  if (!["G", "U"].includes(state)) throw new Error(`Commit ${commit} has no signature this computer trusts, so ${tag} was not signed.`);

  mkdirSync(published);
  read("gh", "release", "download", tag, "--repo", repo, "--dir", published);
  const names = readdirSync(published);
  if (names.includes(SIGNATURE)) throw new Error(`${tag} is already signed.`);

  console.log(`Rebuilding ${tag}…`);
  read("git", "worktree", "add", "--quiet", "--detach", source, commit);
  const env = Object.fromEntries(["PATH", "HOME", "LANG", "XDG_DATA_HOME", "XDG_CACHE_HOME"].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));
  try {
    execFileSync("sh", ["-c", config.build], { cwd: source, env: { ...env, CI: "1", VERSION: version }, stdio: "pipe" });
  } catch (error) {
    throw new Error(`The build failed:\n${error.stdout}${error.stderr}`);
  }

  const files = {};
  const others = [];
  for (const name of names.filter((name) => name !== LIST)) {
    const data = readFileSync(join(published, name));
    const rebuilt = join(source, config.output, name);
    if (existsSync(rebuilt) && data.equals(readFileSync(rebuilt))) files[name] = sha256(data);
    else others.push(name);
  }
  console.log(`\n${repo} ${tag}\ncommit ${commit}, signed by ${signer}\n\nSame as the source, will be signed:`);
  for (const [name, digest] of Object.entries(files)) console.log(`  ${name}  ${digest}`);
  if (others.length) console.log(`Different from the source, left out:\n  ${others.join("\n  ")}`);
  for (const name of config.required ?? []) {
    if (!files[name]) throw new Error(`${name} on GitHub is not what the source builds. Do not sign or use this release until you know why.`);
  }
  if (!Object.keys(files).length) throw new Error("Nothing to sign.");

  if (option) {
    console.log("\nDry run: nothing was signed.");
  } else {
    const ask = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await ask.question(`\nSign and publish this for ${tag}? Type yes: `);
    ask.close();
    if (answer.trim() !== "yes") throw new Error("Nothing was signed.");

    const list = join(work, LIST);
    writeFileSync(list, `${JSON.stringify({ repo, version, date: new Date().toISOString().slice(0, 10), files }, null, 2)}\n`);
    execFileSync("ssh-keygen", ["-Y", "sign", "-f", key, "-n", NAMESPACE, list], { stdio: "inherit" });
    openRelease(readFileSync(list), readFileSync(join(work, SIGNATURE), "utf8"), repo); // The way users' copies will.
    execFileSync("gh", ["release", "upload", tag, list, join(work, SIGNATURE), "--repo", repo], { stdio: "inherit" });
    console.log(`${tag} is signed.`);
  }
} catch (error) {
  console.error(`\n${error.message}`);
  process.exitCode = 1;
} finally {
  if (existsSync(source)) execFileSync("git", ["worktree", "remove", "--force", source]);
  rmSync(work, { recursive: true, force: true });
}
