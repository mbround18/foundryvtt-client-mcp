import type { Feature, ToolHandlers } from "@foundryvtt-client-mcp/contract";
import type { FoundryEnv } from "./env.ts";
import { showScene } from "./scene.ts";
import type { recorder } from "./undo.ts";

const MODULE = "dd-import";

/** The module has no public API, so check that the one method used here still exists. */
const canImportMaps = ({ game, CONFIG, DDImporter }: FoundryEnv): boolean =>
  !!game.modules?.get(MODULE)?.active &&
  typeof DDImporter?.prototype?._handleImport === "function" &&
  CONFIG.Scene.documentClass.canUserCreate(game.user) &&
  game.user.can("FILES_UPLOAD");

/** What this user can do in this game beyond the ordinary tools. */
export const listFeatures = (env: FoundryEnv): Feature[] => (canImportMaps(env) ? ["map-import"] : []);

export function mapImportHandlers(env: FoundryEnv, undo: ReturnType<typeof recorder>): Pick<ToolHandlers, "import_map"> {
  const { game, Hooks, DDImporter } = env;

  /** An upload replaces a file of the same name without asking, and another scene may be using it. */
  async function freeName(wanted: string, source: string, folder: string, bucket: string): Promise<string> {
    const picker = env.foundry.applications.apps.FilePicker.implementation;
    let files: string[];
    try {
      ({ files } = await picker.browse(source, folder, { bucket }));
    } catch {
      return `${wanted}-${Date.now().toString(36)}`; // The user may upload but not look.
    }
    const taken = new Set(files.map((f) => decodeURIComponent(f.split("/").at(-1)!).replace(/\.[^.]*$/, "").toLowerCase()));
    let name = wanted;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${wanted}-${n}`;
    return name;
  }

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
      const image = await freeName(base.replace(/[^\p{L}\p{N}_-]+/gu, "-"), source, path, bucket);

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
      undo.record(`import map ${title}`, [undo.created(scene)]);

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
