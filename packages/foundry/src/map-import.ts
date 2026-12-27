import type { ToolHandlers } from "@foundryvtt-client-mcp/contract";
import type { FoundryEnv } from "./env.ts";
import { cleanName, freeName } from "./files.ts";
import { returning, showScene } from "./scene.ts";
import type { recorder } from "./undo.ts";

const MODULE = "dd-import";

/** The module has no public API, so check that the one method used here still exists. */
export const canImportMaps = ({ game, CONFIG, DDImporter }: FoundryEnv): boolean =>
  !!game.modules?.get(MODULE)?.active &&
  typeof DDImporter?.prototype?._handleImport === "function" &&
  CONFIG.Scene.documentClass.canUserCreate(game.user) &&
  game.user.can("FILES_UPLOAD");

export function mapImportHandlers(env: FoundryEnv, undo: ReturnType<typeof recorder>): Pick<ToolHandlers, "import_map"> {
  const { game, Hooks, DDImporter } = env;

  return {
    async import_map({ path: fileName, name, activate, map }) {
      if (!canImportMaps(env)) {
        throw new Error("This needs the Universal Battlemap Importer module switched on, and a user who may create scenes and upload files.");
      }
      const base = fileName.replace(/\.[^.]*$/, "");
      const title = name ?? base;
      // The choices last made in the module's own window.
      const chosen = game.settings.get(MODULE, "importSettings") ?? {};
      const source = chosen.source || "data";
      const bucket = chosen.bucket || "";
      const path = chosen.path || `worlds/${game.world.id}`;
      const image = await freeName(env, cleanName(base), source, path, bucket);

      const back = returning(env);
      // The module does not hand back the scene it makes.
      let scene: any;
      const hook = Hooks.on("createScene", (made: any, _options: unknown, userId: string) => {
        if (userId === game.user.id && made.name === title) scene ??= made;
      });
      try {
        await new DDImporter()._handleImport(
          {
            sceneName: title, source, bucket, path,
            padding: 0, // So that squares count from the corner of the artwork, as place_tokens promises.
            offset: chosen.offset || 0,
            fidelity: chosen.fidelity ?? 3,
            toWebp: chosen.webpConversion ?? true,
            webpQuality: chosen.webpQuality || 0.8,
          },
          [{ ...map, name: image, levelName: title }],
          { update() {} },
        );
      } catch (error) {
        // Only the thumbnail comes after the scene, and the map is fine without one.
        if (!scene) throw error;
      } finally {
        Hooks.off("createScene", hook);
      }
      if (!scene) throw new Error("The importer finished without making a scene. Look for a message in Foundry.");
      // Without any light, a map with walls is black for the players.
      if (!map.lights.length) await scene.update({ "environment.globalLight.enabled": true });
      undo.record(`import map ${title}`, [undo.created(scene), back(scene)]);

      const doors = scene.walls.filter((w: any) => w.door > 0).length;
      return {
        uuid: scene.uuid, name: scene.name,
        columns: map.resolution.map_size.x, rows: map.resolution.map_size.y,
        walls: scene.walls.size - doors, doors, lights: scene.lights.size,
        ...(await showScene(env, scene, activate)),
      };
    },
  };
}
