import { beforeEach, expect, test } from "vitest";
import { tools, type ToolName } from "@foundryvtt-client-mcp/contract";
import { reverseChanges } from "./undo.ts";
import { runTool, type History } from "./index.ts";

// A small working model of Foundry's documents, so that undo is checked by its result and not by the calls it makes.
let env: any;
let actor: any;
let world: Map<string, any>;
let history: History;
let mayCreate: boolean;
let nextId: number;
const call = (tool: ToolName, args: any = {}): Promise<any> => runTool(env, tool, tools[tool].input.parse(args), history);

function apply(target: any, changes: any) {
  for (const [path, value] of Object.entries(changes)) {
    const keys = path.split(".");
    const last = keys.pop()!;
    const at = keys.reduce((o: any, k) => (o[k] ??= {}), target);
    const isObject = (v: any) => typeof v === "object" && v !== null && !Array.isArray(v);
    if (last.startsWith("-=")) delete at[last.slice(2)];
    // As in Foundry, an object is merged into the old one and not swapped for it.
    else if (isObject(value) && isObject(at[last])) apply(at[last], value);
    else at[last] = structuredClone(value);
  }
}

function make(documentName: string, source: any, parent: any = null) {
  const children = new Map<string, any>();
  const siblings = parent ? parent.children : world;
  const d: any = {
    documentName, parent, children, isOwner: true, source,
    id: source._id,
    uuid: `${parent ? `${parent.uuid}.` : ""}${documentName}.${source._id}`,
    get name() { return source.name; },
    get type() { return source.type; },
    collections: { items: { [Symbol.iterator]: () => children.values() } },
    getEmbeddedCollection: () => children.values(),
    toObject: () => structuredClone(source),
    update: async (changes: any) => apply(source, changes),
    delete: async () => {
      for (const id of source.granted ?? []) siblings.delete(id);
      return siblings.delete(source._id) && d;
    },
    createEmbeddedDocuments: async (name: string, data: any[], options: any = {}) =>
      data.map((x) => make(name, { ...structuredClone(x), _id: options.keepId ? x._id : `n${nextId++}` }, d)),
  };
  siblings.set(source._id, d);
  return d;
}

beforeEach(() => {
  [world, history, mayCreate, nextId] = [new Map(), [], true, 1];
  actor = make("Actor", { _id: "hero", name: "Hero", system: { agility: 6, notes: { a: 1 } } });
  const cls = {
    canUserCreate: () => mayCreate,
    createDocuments: async (data: any[]) => data.map((x) => make("Item", structuredClone(x))),
    create: async (x: any) => make("Item", { ...x, _id: "made" }),
  };
  const fromUuid = async (uuid: string) => {
    const [, id, , child] = uuid.split(".");
    const top = world.get(id!);
    return (child ? top?.children.get(child) : top) ?? null;
  };
  env = {
    game: { ready: true, user: {}, packs: new Map(), items: { fromCompendium: (i: any) => i.toObject() } },
    foundry: { utils: { fromUuid } },
    CONFIG: { Item: { documentClass: cls }, Folder: { documentClass: cls } },
    CONST: {},
  };
});

test("a reversal restores changed keys and removes added ones", () => {
  const before = { a: 1, deep: { x: [1], gone: 2 }, _stats: { t: 1 } };
  const after = { a: 1, deep: { x: [1, 2], fresh: 3 }, _stats: { t: 2 } };
  expect(reverseChanges(before, after)).toEqual({ "deep.x": [1], "deep.gone": 2, "deep.-=fresh": null });
});

test("edits are undone newest first, including added and removed fields", async () => {
  const original = actor.toObject();
  await call("update_document", { uuid: "Actor.hero", changes: { "system.agility": 8, "system.extra": "x" } });
  await call("update_document", { uuid: "Actor.hero", changes: { "system.notes.-=a": null } });
  expect(await call("undo_last_change")).toEqual({ undone: "edit Hero", next: "edit Hero" });
  expect(actor.source.system).toEqual({ agility: 8, extra: "x", notes: { a: 1 } });
  expect(await call("undo_last_change")).toEqual({ undone: "edit Hero", next: null });
  expect(actor.toObject()).toEqual(original);
  await expect(call("undo_last_change")).rejects.toThrow("Nothing to undo");
});

test("a field added to an empty object is removed again", async () => {
  actor.source.flags = {};
  await call("update_document", { uuid: "Actor.hero", changes: { "flags.world.mark": { a: 1 } } });
  expect(await call("undo_last_change")).toEqual({ undone: "edit Hero", next: null });
  expect(actor.source.flags).toEqual({});
});

test("undo admits what the game did not let it restore", async () => {
  await call("update_document", { uuid: "Actor.hero", changes: { "system.agility": 8 } });
  actor.update = async () => {};
  expect(await call("undo_last_change")).toMatchObject({ notRestored: ["Hero: system.agility"] });
});

test("removing a field reports what it held", async () => {
  expect(await call("update_document", { uuid: "Actor.hero", changes: { "system.-=agility": null } })).toMatchObject({
    changed: true, before: { "system.agility": 6 }, after: { "system.agility": null },
  });
});

test("someone else's newer change is kept unless overwriting was asked for", async () => {
  await call("update_document", { uuid: "Actor.hero", changes: { "system.agility": 8 } });
  actor.source.system.other = "unrelated edits do not matter";
  actor.source.system.agility = 10;
  await expect(call("undo_last_change")).rejects.toThrow("changed again since (system.agility)");
  expect(actor.source.system.agility).toBe(10);
  await call("undo_last_change", { overwrite: true });
  expect(actor.source.system).toMatchObject({ agility: 6, other: "unrelated edits do not matter" });
});

test("a deleted item comes back with its id, along with items it had granted", async () => {
  make("Item", { _id: "edge", name: "Edge", granted: ["gift"] }, actor);
  make("Item", { _id: "gift", name: "Gift" }, actor);
  make("Item", { _id: "other", name: "Other" }, actor);
  expect(await call("delete_document", { uuid: "Actor.hero.Item.edge" })).toMatchObject({ canUndo: true });
  expect([...actor.children.keys()]).toEqual(["other"]);
  await call("undo_last_change");
  expect([...actor.children.keys()].sort()).toEqual(["edge", "gift", "other"]);
});

test("added items are removed again, unless they were edited meanwhile", async () => {
  make("Item", { _id: "sword", name: "Sword", system: { equipped: false } });
  await call("add_from_compendium", { actorUuid: "Actor.hero", sourceUuids: ["Item.sword"] });
  const [copy] = actor.children.values();
  copy.source.system.equipped = true;
  await expect(call("undo_last_change")).rejects.toThrow("Sword was edited after it was added");
  copy.source.system.equipped = false;
  await call("undo_last_change");
  expect(actor.children.size).toBe(0);
});

test("a change that cannot be undone says so instead of undoing an older one", async () => {
  await call("update_document", { uuid: "Actor.hero", changes: { "system.agility": 8 } });
  make("Item", { _id: "sword", name: "Sword" });
  mayCreate = false;
  expect(await call("delete_document", { uuid: "Item.sword" })).toMatchObject({ canUndo: false });
  await expect(call("undo_last_change")).rejects.toThrow('Cannot undo "delete Sword"');
  expect(actor.source.system.agility).toBe(8);
  await call("undo_last_change");
  expect(actor.source.system.agility).toBe(6);
});

test("edits that change nothing are not recorded, and embedded lists are refused", async () => {
  await call("update_document", { uuid: "Actor.hero", changes: { "system.agility": 6 } });
  expect(history).toHaveLength(0);
  await expect(call("update_document", { uuid: "Actor.hero", changes: { items: [] } })).rejects.toThrow("by their own UUID");
});
