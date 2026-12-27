import type { Feature } from "@foundryvtt-client-mcp/contract";
import { hasD20Rules } from "./d20.ts";
import type { FoundryEnv } from "./env.ts";
import { canImportMaps } from "./map-import.ts";

/** What this user can do in this game beyond the ordinary tools. */
export function listFeatures(env: FoundryEnv): Feature[] {
  const features: Feature[] = [];
  if (canImportMaps(env)) features.push("map-import");
  if (hasD20Rules(env)) features.push("d20-rules");
  if (env.game.user?.isGM) features.push("game-master");
  if (env.game.user?.can?.("FILES_UPLOAD")) features.push("file-upload");
  return features;
}
