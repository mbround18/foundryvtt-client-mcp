import { execFileSync } from "node:child_process";
import { join } from "node:path";

const root = join(import.meta.dirname, "../../../..");

/** A new world for every run; Foundry stops again afterwards. */
export default function setup() {
  execFileSync("node", [join(root, "apps/extension/build.mjs")], { stdio: "inherit" });
  execFileSync(join(root, "scripts/real-foundry.sh"), ["start"], { stdio: "inherit" });
  return () => void execFileSync(join(root, "scripts/real-foundry.sh"), ["stop"], { stdio: "inherit" });
}
