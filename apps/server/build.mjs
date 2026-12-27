// Bundles the server and its dependencies into one file, so it runs with nothing but Node.
import { readFileSync } from "node:fs";
import { build } from "esbuild";

process.chdir(import.meta.dirname);
// Releases set VERSION. A build from the repository says so, as the number in package.json is not kept up to date.
const version = process.env.VERSION ?? `${JSON.parse(readFileSync("package.json", "utf8")).version}-dev`;

await build({
  absWorkingDir: import.meta.dirname,
  entryPoints: ["src/index.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile: process.env.SERVER_OUT ?? "dist/index.mjs",
  // TEST_SOURCE lets the browser tests stand in for GitHub. It is fixed when building, so nothing can redirect a release.
  define: { VERSION: JSON.stringify(version), TEST_SOURCE: process.env.TEST_SOURCE ?? "null" },
  banner: {
    js: "#!/usr/bin/env node\nimport{createRequire}from'node:module';const require=createRequire(import.meta.url);",
  },
});
console.log(`built server ${version}`);
