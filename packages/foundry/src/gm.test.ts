// @vitest-environment happy-dom
import { beforeEach, expect, test, vi } from "vitest";
import { tools, type ToolName } from "@foundryvtt-client-mcp/contract";
import { listFeatures, watchFeatures } from "./features.ts";
import { runTool } from "./run.ts";
import type { History } from "./undo.ts";

let env: any;
let history: History;
let config: Record<string, boolean>;
let stored: string[];
const call = (tool: ToolName, args = {}, extra = {}): Promise<any> =>
  runTool(env, tool, { ...(tools[tool].input.parse(args) as object), ...extra }, history);

const module = (id: string, extra = {}) => [id, { id, title: `The ${id}`, version: "2.1.0", active: false, relationships: { requires: [], systems: [] }, ...extra }] as const;
const needs = (id: string, compatibility = {}) => ({ relationships: { requires: [{ id, type: "module", compatibility }], systems: [] } });
const user = (id: string, name: string, role: number, extra = {}): any => {
  const data: any = { _id: id, name, role, color: "#111111", hotbar: {}, ...extra };
  return {
    ...data, id, uuid: `User.${id}`, documentName: "User", active: false, isOwner: true, character: null,
    toObject: () => structuredClone(data),
    canUserModify: (by: any, _: string, changes: any) => by.role === 4 || (by.id === id && !("name" in changes)),
  };
};

beforeEach(() => {
  history = [];
  config = { lib: false, dice: false, gone: true };
  stored = ["worlds/w/audio/song.mp3", "worlds/w/audio/My%20Tune.ogg", "worlds/w/audio/notes.txt"];
  const gm = user("gm", "Gamemaster", 4);
  const users = [gm, user("p1", "Mara", 1)];
  env = {
    game: {
      ready: true, system: { id: "swade", title: "SWADE", version: "6.0.0" }, world: { id: "w" }, users,
      user: Object.assign(gm, { isGM: true, can: () => env.game.user.isGM }),
      modules: new Map([
        module("lib"), module("dice", needs("lib")), module("old", needs("lib", { minimum: "3.0.0" })), module("orphan", needs("missing")),
        module("dnd", { relationships: { requires: [], systems: [{ id: "swade", compatibility: { maximum: "5" } }] } }),
      ]),
      settings: { get: () => config, set: async (_: string, __: string, value: any) => (config = value) },
    },
    foundry: {
      utils: {
        isNewerVersion: (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true }) > 0,
        fromUuid: async (uuid: string) => users.find((u) => u.uuid === uuid) ?? null,
      },
      applications: { apps: { FilePicker: { implementation: {
        browse: async (_: string, target: string) => {
          if (target.endsWith("new") && !stored.includes(`${target}/`)) throw new Error("no such folder");
          return { target, dirs: [], files: stored, privateDirs: [] };
        },
        createDirectory: async (_: string, target: string) => stored.push(`${target}/`),
        upload: async (_: string, folder: string, file: File) => ({ path: `${folder}/${file.name}` }),
      } } } },
    },
    CONFIG: { User: { documentClass: class { canUserModify = (by: any) => by.role === 4; } } },
    CONST: { USER_ROLES: { NONE: 0, PLAYER: 1, TRUSTED: 2, ASSISTANT: 3, GAMEMASTER: 4 } }, canvas: {}, Hooks: {},
  };
});

test("turning a module on brings what it needs, and undo restores the choice", async () => {
  const before = { ...config };
  expect(await call("set_modules", { enable: ["The dice"] })).toMatchObject({ alsoTurnedOn: ["The lib"] });
  expect(config).toMatchObject({ dice: true, lib: true });
  await expect(call("set_modules", { disable: ["lib"] })).rejects.toThrow("The dice need The lib");
  await call("undo_last_change");
  expect(config).toEqual(before);
});

test("modules that cannot work are refused and nothing is saved", async () => {
  const before = { ...config };
  await expect(call("set_modules", { enable: ["old"] })).rejects.toThrow("3.0.0 or newer");
  await expect(call("set_modules", { enable: ["orphan"] })).rejects.toThrow("not installed");
  await expect(call("set_modules", { enable: ["dnd"] })).rejects.toThrow("5 or older");
  await expect(call("set_modules", { enable: ["dice"], disable: ["lib"] })).rejects.toThrow("needed by what you turn on");
  env.game.user.isGM = false;
  await expect(call("set_modules", { enable: ["dice"] })).rejects.toThrow("may not change modules");
  expect(config).toEqual(before);
});

test("users: no role change for oneself, no unknown names, no passwords", async () => {
  await expect(call("save_user", { user: "Gamemaster", role: "player" })).rejects.toThrow("logs a user out");
  await expect(call("save_user", { user: "Nobody", name: "X" })).rejects.toThrow("Users: Gamemaster, Mara");
  await expect(call("save_user", { name: "mara" })).rejects.toThrow("already is a user");
  await expect(call("update_document", { uuid: "User.p1", changes: { password: "x" } })).rejects.toThrow("open_password_window");
  expect(JSON.stringify(tools.save_user.input.parse({ user: "Mara", password: "x" }))).not.toContain("password");
});

test("a player cannot change another user or open their password window", async () => {
  env.game.user = Object.assign(env.game.users[1], { isGM: false, can: () => false });
  await expect(call("save_user", { user: "Gamemaster", color: "#ffffff" })).rejects.toThrow("may not make that change");
  await expect(call("open_password_window", { user: "Gamemaster" })).rejects.toThrow("may not change");
  await expect(call("save_user", { name: "New" })).rejects.toThrow("Only a GM");
  expect(listFeatures(env)).not.toContain("game-master");
});

test("tools follow what the user may do, also when that changes", async () => {
  const may = new Set<string>();
  const hooks = new Map<string, () => void>();
  env.game.user = Object.assign(env.game.users[1], { isGM: false, can: (what: string) => may.has(what) });
  env.CONFIG = { ...env.CONFIG, Scene: { documentClass: { canUserCreate: () => false } } };
  env.Hooks = { on: (name: string, fn: () => void) => (hooks.set(name, fn), name), off: (name: string) => hooks.delete(name) };
  expect(listFeatures(env)).toEqual(["savage-worlds", "use-items"]);

  const changed = vi.fn();
  const watch = new AbortController();
  watchFeatures(env, watch.signal, changed);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  hooks.get("updateSetting")!();
  await settle();
  expect(changed).not.toHaveBeenCalled();
  may.add("FILES_BROWSE").add("TOKEN_CREATE");
  hooks.get("updateSetting")!();
  await settle();
  expect(changed.mock.calls).toEqual([[["savage-worlds", "use-items", "place-tokens", "browse-files"]]]);
  watch.abort();
  expect(hooks.size).toBe(0);
});

test("uploads take a free name and stay out of folders that updates wipe", async () => {
  const file = (name: string) => ({ file: { name, data: btoa("hi") } });
  const upload = (args: object, name: string) => call("upload_files", { paths: ["x"], ...args }, file(name));
  expect(await upload({}, "song.wav")).toMatchObject({ path: "worlds/w/audio/song-2.wav", renamed: true });
  expect(await upload({ folder: "worlds/w/new" }, "Big Map!.PNG")).toEqual({ path: "worlds/w/new/Big-Map.png", kind: "image" });
  expect(stored).toContain("worlds/w/new/");
  for (const folder of ["modules/a", "./systems/swade", "/modules"]) await expect(upload({ folder }, "a.png")).rejects.toThrow("another folder");
  await expect(upload({ folder: "a/../../b" }, "a.png")).rejects.toThrow("not a folder");
  await expect(upload({}, "run.js")).rejects.toThrow("not a sound");
  expect((await call("browse_files", { folder: "worlds/w/audio", query: "my tune" })).files).toEqual(["worlds/w/audio/My%20Tune.ogg"]);
});
