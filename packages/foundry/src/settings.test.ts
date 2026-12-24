// @vitest-environment happy-dom
import { beforeEach, expect, test } from "vitest";
import { tools, type ToolName } from "@foundryvtt-client-mcp/contract";
import { runTool } from "./run.ts";
import type { History } from "./undo.ts";

let env: any;
let values: Record<string, any>;
let history: History;
const call = (tool: ToolName, args = {}): Promise<any> => runTool(env, tool, tools[tool].input.parse(args), history);
const ids = async (args = {}) => (await call("search_settings", args)).results.map((s: any) => s.id);

beforeEach(() => {
  history = [];
  values = { "swade.ammoManagement": false, "swade.wealthType": "currency", "x.apiKey": "abc123", "core.volume": 0.5, "x.internal": 1, "x.table": {} };
  const setting = (id: string, extra = {}) => {
    const [namespace, key] = id.split(".");
    return [id, { namespace, key, name: key, scope: "world", config: true, ...extra }] as const;
  };
  env = {
    game: {
      ready: true, system: { id: "swade" }, user: { isGM: true, can: () => env.game.user.isGM },
      i18n: { localize: (s: string) => (s === "ammoManagement" ? "Ammo Management" : s) },
      settings: {
        settings: new Map([
          setting("swade.ammoManagement", { config: false }), setting("swade.wealthType", { choices: { currency: "Currency", none: "None" } }),
          setting("x.apiKey"), setting("core.volume", { scope: "client" }), setting("x.internal", { config: false }), setting("x.table"),
        ]),
        get: (n: string, k: string) => values[`${n}.${k}`],
        set: async (n: string, k: string, v: any) => (values[`${n}.${k}`] = v),
      },
    },
    foundry: {}, CONFIG: { SWADE: { settingConfig: { settings: ["ammoManagement"] } } }, CONST: {}, canvas: {}, Hooks: {},
  };
});

test("a setting is found by its shown name, changed, and undone", async () => {
  expect(await ids({ query: "ammo man" })).toEqual(["swade.ammoManagement"]);
  expect(await call("update_setting", { id: "swade.ammoManagement", value: true })).toMatchObject({ before: false, after: true });
  await call("undo_last_change");
  expect(values["swade.ammoManagement"]).toBe(false);
});

test("wrong kinds of value are refused", async () => {
  await expect(call("update_setting", { id: "swade.ammoManagement", value: "true" })).rejects.toThrow("needs a boolean");
  await expect(call("update_setting", { id: "swade.wealthType", value: "gold" })).rejects.toThrow("currency, none");
  await expect(call("update_setting", { id: "x.table", value: 1 })).rejects.toThrow("not a simple value");
  await expect(call("update_setting", { id: "x.internal", value: 2 })).rejects.toThrow("no setting");
});

test("secrets stay hidden, and players only get their own settings", async () => {
  expect(JSON.stringify(await call("search_settings"))).not.toContain("abc123");
  await expect(call("update_setting", { id: "x.apiKey", value: "b" })).rejects.toThrow("secret");
  env.game.user.isGM = false;
  expect(await ids()).toEqual(["core.volume"]);
  await expect(call("update_setting", { id: "swade.ammoManagement", value: true })).rejects.toThrow("cannot change it");
});
