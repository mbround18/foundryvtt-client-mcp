import { beforeEach, expect, test, vi } from "vitest";
import { listFeatures } from "./features.ts";
import { runTool } from "./run.ts";
import type { History } from "./undo.ts";

let env: any;
let scene: any;
let history: History;
let importer: ReturnType<typeof vi.fn>;
let hooks: Map<string, (...args: any[]) => void>;

const point = { x: 0, y: 0 };
const map = {
  resolution: { map_origin: point, map_size: { x: 20, y: 10 }, pixels_per_grid: 50 },
  line_of_sight: [], portals: [], lights: [] as unknown[], image: "aGk=",
};
const importMap = (args = {}): Promise<any> =>
  runTool(env, "import_map", { path: "Nomad Camp.dd2vtt", activate: false, map, ...args }, history);

beforeEach(() => {
  history = [];
  hooks = new Map();
  scene = {
    id: "s", uuid: "Scene.s", active: false, lights: { size: 0 },
    walls: Object.assign([{ door: 0 }, { door: 0 }, { door: 1 }], { size: 3 }),
    update: vi.fn(), view: vi.fn(async () => void (env.canvas.scene = scene)), activate: vi.fn(), delete: vi.fn(),
    toObject: () => ({ _id: "s" }),
  };
  importer = vi.fn(async ({ sceneName }) => {
    hooks.get("createScene")?.({ name: sceneName, someoneElses: true }, {}, "other");
    hooks.get("createScene")?.(Object.assign(scene, { name: sceneName }), {}, "me");
  });
  class DDImporter {}
  Object.assign(DDImporter.prototype, { _handleImport: importer });
  env = {
    game: {
      ready: true, user: { id: "me", can: () => true }, world: { id: "w" }, system: { id: "swade" }, packs: new Map(),
      modules: new Map([["dd-import", { active: true }]]), settings: { get: () => ({ webpQuality: 0.5 }) },
    },
    foundry: {
      utils: { fromUuid: async () => scene },
      applications: { apps: { FilePicker: { implementation: { browse: vi.fn(async () => ({ files: ["worlds/w/other.png"] })) } } } },
    },
    CONFIG: { Scene: { documentClass: { canUserCreate: () => true } } },
    CONST: {},
    Hooks: { on: (name: string, fn: any) => (hooks.set(name, fn), 1), off: (name: string) => hooks.delete(name) },
    canvas: { ready: true, scene: null },
    DDImporter,
  };
});

test("is on offer only with the module, its method and the user's permissions", async () => {
  expect(listFeatures(env)).toContain("map-import");
  const without = (change: object) => listFeatures({ ...env, ...change }).filter((f) => f === "map-import");
  expect(without({ DDImporter: undefined })).toEqual([]);
  expect(without({ DDImporter: class {} })).toEqual([]);
  expect(without({ game: { ...env.game, modules: new Map([["dd-import", { active: false }]]) } })).toEqual([]);
  expect(without({ game: { ...env.game, user: { can: () => false } } })).toEqual([]);
  expect(without({ CONFIG: { Scene: { documentClass: { canUserCreate: () => false } } } })).toEqual([]);

  env.DDImporter = undefined;
  await expect(importMap()).rejects.toThrow("Universal Battlemap Importer");
});

test("imports with the user's choices, lights the map, shows it and can be undone", async () => {
  expect(await importMap()).toEqual({
    uuid: "Scene.s", name: "Nomad Camp", columns: 20, rows: 10, walls: 2, doors: 1, lights: 0, active: false, shown: true,
  });
  const [options, [file]] = importer.mock.calls[0]!;
  expect(options).toMatchObject({ sceneName: "Nomad Camp", path: "worlds/w", source: "data", webpQuality: 0.5, padding: 0 });
  expect(file).toMatchObject({ name: "Nomad-Camp", image: "aGk=" });
  expect(scene.update).toHaveBeenCalledWith({ "environment.globalLight.enabled": true });
  expect(scene.activate).not.toHaveBeenCalled();
  expect(hooks.size).toBe(0);
  await runTool(env, "undo_last_change", { overwrite: false }, history);
  expect(scene.delete).toHaveBeenCalled();
});

test("leaves a map's own lights alone, and never replaces an uploaded picture", async () => {
  env.foundry.applications.apps.FilePicker.implementation.browse = async () => ({ files: ["worlds/w/nomad-camp.webp", "worlds/w/Nomad-Camp-2.png"] });
  await importMap({ map: { ...map, lights: [{}] } });
  expect(importer.mock.calls[0]![1][0].name).toBe("Nomad-Camp-3");
  expect(scene.update).not.toHaveBeenCalled();
});

test("a failed import is an error, but a missing thumbnail is not", async () => {
  const succeed = importer.getMockImplementation() as (options: unknown) => Promise<void>;
  importer.mockImplementation(async (options) => {
    await succeed(options);
    throw new Error("no thumbnail");
  });
  expect(await importMap()).toMatchObject({ shown: true });
  importer.mockRejectedValue(new Error("upload refused"));
  await expect(importMap()).rejects.toThrow("upload refused");
  importer.mockResolvedValue(undefined);
  await expect(importMap()).rejects.toThrow("without making a scene");
  expect(history).toHaveLength(1);
});
