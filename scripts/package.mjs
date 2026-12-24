// Builds the files of a release into dist/release. With Mozilla API keys in the environment the extension is signed;
// without them it is only zipped, which is enough to try the packaging.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const out = join(root, "dist/release");
const work = join(root, "dist/web-ext");
const version = process.env.VERSION?.replace(/^v/, "");
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) throw new Error('Set VERSION, for example "v1.2.3".');

const pnpm = (...args) =>
  execFileSync("pnpm", args, { cwd: root, stdio: "inherit", env: { ...process.env, VERSION: version } });
const webExt = (...args) => pnpm("--filter", "@foundryvtt-client-mcp/extension", "exec", "web-ext", ...args);

rmSync(join(root, "dist"), { recursive: true, force: true });
mkdirSync(out, { recursive: true });
pnpm("build");

const io = ["--source-dir", "dist", "--artifacts-dir", work, "--no-input"];
if (process.env.WEB_EXT_API_KEY) {
  // Mozilla asks for the source when the uploaded code is bundled.
  const source = join(root, "source.zip");
  const extra = existsSync(source) ? ["--upload-source-code", source] : [];
  webExt("sign", ...io, "--channel", "unlisted", "--approval-timeout", "900000", ...extra);
} else {
  console.warn("No Mozilla API keys: the extension will not be signed, and Firefox will refuse to install it.");
  webExt("build", ...io);
}

const built = readdirSync(work).filter((name) => /\.(xpi|zip)$/.test(name));
if (built.length !== 1) throw new Error(`Expected one packaged extension, found: ${built.join(", ") || "none"}`);
const xpi = "claude-for-foundry.xpi";
copyFileSync(join(work, built[0]), join(out, xpi));
copyFileSync(join(root, "apps/server/dist/index.mjs"), join(out, "foundryvtt-client-mcp.mjs"));

// Installed extensions poll this file, through the manifest's update_url.
const update = {
  version,
  update_link: `https://github.com/mbround18/foundryvtt-client-mcp/releases/download/v${version}/${xpi}`,
  update_hash: `sha256:${createHash("sha256").update(readFileSync(join(out, xpi))).digest("hex")}`,
};
const addons = { "foundryvtt-client-mcp@mbround18": { updates: [update] } };
writeFileSync(join(out, "updates.json"), JSON.stringify({ addons }, null, 2));
console.log(`packaged ${version}: ${readdirSync(out).join(", ")}`);
