// Bundles the extension into dist/ and writes a manifest limited to the sites in sites.json.
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { build } from "esbuild";

process.chdir(import.meta.dirname);
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const outdir = process.env.EXTENSION_OUT ?? "dist";
const sites = process.env.FOUNDRY_SITES?.split(",") ?? JSON.parse(readFileSync("sites.json", "utf8"));

// Match patterns cannot hold a port, and a trailing * covers query strings.
const matches = sites.map((site) => {
  const { protocol, hostname, pathname } = new URL(site);
  return `${protocol}//${hostname}${pathname}*`;
});

rmSync(outdir, { recursive: true, force: true });
await build({
  absWorkingDir: import.meta.dirname,
  entryPoints: ["background", "content", "page", "popup"].map((name) => `src/${name}.ts`),
  bundle: true,
  format: "iife",
  target: "firefox140",
  outdir,
});
cpSync("static", outdir, { recursive: true });

const manifest = {
  // MV2 because Firefox MV3 has no persistent background page, which the WebSocket needs.
  manifest_version: 2,
  name: "Claude for Foundry VTT",
  version,
  description: "Lets your local Claude play and build in Foundry VTT from your logged-in tab.",
  permissions: ["storage"],
  background: { scripts: ["background.js"], persistent: true },
  browser_action: { default_title: "Claude for Foundry VTT", default_popup: "popup.html", default_icon: "icon.svg" },
  icons: { 48: "icon.svg", 96: "icon.svg" },
  content_scripts: [
    { matches, js: ["page.js"], world: "MAIN", run_at: "document_idle" },
    { matches, js: ["content.js"], run_at: "document_idle" },
  ],
  browser_specific_settings: {
    gecko: {
      id: "foundryvtt-client-mcp@mbround18",
      strict_min_version: "140.0",
      // Game content and chat are handed to the local MCP server, and from there to Claude.
      data_collection_permissions: { required: ["websiteContent", "personalCommunications"] },
    },
  },
};
writeFileSync(`${outdir}/manifest.json`, JSON.stringify(manifest, null, 2));
console.log(`built ${outdir} for ${matches.join(", ")}`);
