// Bundles the server and its dependencies into one file, so it runs with nothing but Node.
import { readFileSync } from "node:fs";
import { build } from "esbuild";

process.chdir(import.meta.dirname);
const version = process.env.VERSION ?? JSON.parse(readFileSync("package.json", "utf8")).version;

await build({
  entryPoints: ["src/index.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile: "dist/index.mjs",
  define: { VERSION: JSON.stringify(version) },
  banner: {
    js: "#!/usr/bin/env node\nimport{createRequire}from'node:module';const require=createRequire(import.meta.url);",
  },
});
console.log(`built server ${version}`);
