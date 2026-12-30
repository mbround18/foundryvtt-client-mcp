import type { Feature } from "@foundryvtt-client-mcp/contract";
import { hasD20Rules } from "./d20.ts";
import type { FoundryEnv } from "./env.ts";
import { canUseItems } from "./items.ts";
import { canLevelUp } from "./level-up.ts";
import { canImportMaps } from "./map-import.ts";

/**
 * What a tool may need, and whether this user has it in this game. Only for things settled by the game system, modules,
 * role and permissions. What depends on the target, such as owning an actor, is for the tool itself to refuse with a reason.
 */
const canUse: Record<Feature, (env: FoundryEnv) => boolean> = {
  "map-import": canImportMaps,
  "d20-rules": hasD20Rules,
  "savage-worlds": ({ game }) => game.system.id === "swade",
  "use-items": canUseItems,
  "level-up": canLevelUp,
  "game-master": ({ game }) => !!game.user?.isGM,
  "create-scenes": ({ game, CONFIG }) => !!CONFIG.Scene?.documentClass.canUserCreate(game.user),
  "place-tokens": ({ game }) => !!game.user?.can?.("TOKEN_CREATE"),
  "browse-files": ({ game }) => !!game.user?.can?.("FILES_BROWSE"),
  "file-upload": ({ game }) => !!game.user?.can?.("FILES_UPLOAD"),
};

export const listFeatures = (env: FoundryEnv): Feature[] =>
  (Object.keys(canUse) as Feature[]).filter((feature) => canUse[feature](env));

/** Foundry applies a changed permission without a reload. Calls back with the new list when one matters here. */
export function watchFeatures(env: FoundryEnv, signal: AbortSignal, changed: (features: Feature[]) => void): void {
  let last = String(listFeatures(env));
  // Later, so Foundry has taken the change in by then.
  const check = () =>
    setTimeout(() => {
      const now = listFeatures(env);
      if (signal.aborted || String(now) === last) return;
      last = String(now);
      changed(now);
    });
  for (const name of ["updateUser", "createSetting", "updateSetting", "deleteSetting"]) {
    const hook = env.Hooks.on(name, check);
    signal.addEventListener("abort", () => env.Hooks.off(name, hook));
  }
}
