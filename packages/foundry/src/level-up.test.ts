// @vitest-environment happy-dom
import { beforeEach, expect, test, vi } from "vitest";
import { tools } from "@foundryvtt-client-mcp/contract";
import { runTool, type History } from "./index.ts";

let env: any;
let hero: any;
let docs: any[];
let settings: Record<string, unknown>;
let history: History;
/** What each kind of advancement was given, in order. */
let applied: any[];
let hooks: Map<string, Set<(...args: any[]) => unknown>>;
const call = (tool: "level_up" | "undo_last_change", args: any = {}): Promise<any> => runTool(env, tool, tools[tool].input.parse(args), history);
const levelUp = (args: any = {}) => call("level_up", { actorUuid: "Actor.hero", ...args });

const callHook = (name: string, ...args: any[]) => [...(hooks.get(name) ?? [])].every((fn) => fn(...args) !== false);

/** Trait options as the system lists them. */
const choices = (...labels: string[]) => ({
  asSet: () => new Set(labels.map((l) => l.toLowerCase())),
  asOptions: () => labels.map((label) => ({ value: label.toLowerCase(), label })),
});

const advancement = (typeName: string, name: string, more: any = {}) => ({
  constructor: { typeName }, name, value: {}, configuration: {}, automaticApplicationValue: async () => false, ...more,
});
const hitPoints = () => advancement("HitPoints", "Hit Points", { average: 6 });
const skills = (count: number, ...labels: string[]) =>
  advancement("Trait", "Skills", {
    unfulfilledChoices: async () => ({ available: Array.from({ length: count }, () => ({ choices: choices(...labels) })), choices: choices(...labels) }),
  });

function classItem(name: string, levels: number, more: any = {}) {
  const item: any = {
    documentName: "Item", id: name.toLowerCase(), uuid: `Actor.hero.Item.${name.toLowerCase()}`, name, type: "class", identifier: name.toLowerCase(), isOwner: true,
    system: { levels, hd: { denomination: "d10" }, primaryAbility: { value: new Set(["str"]), all: true }, source: { rules: "2024" } },
    advancement: { byType: {} }, steps: [], ...more,
  };
  item.toObject = () => ({ _id: item.id, name, type: item.type, system: { levels: item.system.levels } });
  return item;
}

/** Runs its steps the way the system's own does: without a window as long as each has a value, and saving at the end. */
class AdvancementManager {
  steps: any[] = [];
  constructor(public actor: any, public item: any, public isNew: boolean, public options: any) {
    this.steps = item.steps.map((a: any) => ({
      type: "forward",
      flow: { advancement: a, level: item.system.levels + 1, item, getAutomaticApplicationValue: () => a.automaticApplicationValue(item.system.levels + 1) },
    }));
    for (const step of this.steps) step.flow.advancement.actor ??= actor;
  }
  static forLevelChange = (actor: any, id: string, _delta: number, options: any) => new AdvancementManager(actor, actor.items.get(id), false, options);
  static forNewItem = (actor: any, data: any, options: any) => new AdvancementManager(actor, data.item, true, options);
  step: any = null;
  async render() {
    for (this.step of this.steps) {
      if (!callHook("dnd5e.preAdvancementManagerRender", this)) return;
      const value = await this.step.flow.getAutomaticApplicationValue();
      if (!this.options.automaticApplication || value === false) throw new Error("A window opened.");
      applied.push(value);
      if (this.step.flow.advancement.fails) {
        this.step.error = new Error("Not eligible");
        callHook("dnd5e.preAdvancementManagerRender", this);
        return;
      }
    }
    const updates = structuredClone(this.actor._source);
    updates.system.attributes.hp.value += 8;
    if (!callHook("dnd5e.preAdvancementManagerComplete", this, updates, [], [], [])) return;
    this.actor.save(updates, this.item, this.isNew);
    callHook("dnd5e.advancementManagerComplete", this);
  }
}

function character(...classes: any[]) {
  const source = { _id: "hero", system: { attributes: { hp: { value: 12, max: null as number | null } } } };
  const items: any = new Map(classes.map((c) => [c.id, c]));
  items[Symbol.iterator] = () => items.values();
  hero = {
    documentName: "Actor", id: "hero", uuid: "Actor.hero", name: "Hero", type: "character", isOwner: true, effects: [], items, _source: source,
    system: {
      get attributes() { return source.system.attributes; },
      get details() { return { level: [...items.values()].reduce((sum: number, i: any) => sum + (i.type === "class" ? i.system.levels : 0), 0) }; },
      abilities: { str: { value: 16, max: 20 }, dex: { value: 12, max: 20 } },
    },
    toObject: () => structuredClone({ ...source, items: [...items.values()].map((i: any) => i.toObject()), effects: [] }),
    rollClassHitPoints: vi.fn(async () => ({ total: 9 })),
    save(updates: any, item: any, isNew: boolean) {
      Object.assign(source, updates);
      items.set(item.id, item);
      item.system.levels = isNew ? 1 : item.system.levels + 1;
    },
  };
  docs.push(hero, ...classes);
}

beforeEach(() => {
  [docs, history, applied, hooks] = [[], [], [], new Map()];
  settings = { disableAdvancements: false, rulesVersion: "modern" };
  let id = 0;
  const ids = new Map<number, () => void>();
  env = {
    game: {
      ready: true, system: { id: "dnd5e", title: "D&D" }, user: { isGM: false }, packs: new Map(), modules: new Map(),
      settings: { get: (_scope: string, key: string) => settings[key] },
      items: { fromCompendium: (item: any) => ({ item, system: {} }) },
      dnd5e: {
        applications: {
          advancement: { AdvancementManager },
          CompendiumBrowser: { fetch: vi.fn(async (_cls: any, { types }: any) => docs.filter((d) => types.has(d.type) && !d.uuid.startsWith("Actor."))) },
        },
      },
    },
    foundry: { utils: { fromUuid: async (uuid: string) => docs.find((d) => d.uuid === uuid) ?? null }, applications: { instances: new Map() } },
    CONFIG: { Item: { documentClass: class {} }, DND5E: { maxLevel: 20, abilities: { str: { label: "Strength" }, dex: { label: "Dexterity" } } } },
    ui: { windows: {} },
    Hooks: {
      on(name: string, fn: any) {
        hooks.set(name, (hooks.get(name) ?? new Set()).add(fn));
        ids.set(++id, () => hooks.get(name)!.delete(fn));
        return id;
      },
      off: (_name: string, hook: number) => ids.get(hook)?.(),
    },
  };
});
const listeners = () => [...hooks.values()].reduce((sum, set) => sum + set.size, 0);

test("a level without choices is taken at once", async () => {
  character(classItem("Fighter", 1, { steps: [hitPoints()] }));
  expect(await levelUp()).toMatchObject({ saved: true, class: "Fighter", classLevel: 2, characterLevel: 2, hitPoints: { before: { value: 12 }, after: { value: 20 } } });
  expect(applied).toEqual([{ 2: "avg" }]);
  expect(listeners()).toBe(0);
});

test("open choices are listed together and nothing is saved until all are made", async () => {
  character(classItem("Fighter", 1, { steps: [hitPoints(), skills(2, "Stealth", "Arcana", "History")] }));
  const open = await levelUp();
  expect(open).toMatchObject({ saved: false, class: "Fighter", needs: [{ choice: "Fighter: Skills", choose: 2, options: ["Stealth", "Arcana", "History"] }] });
  expect(hero.items.get("fighter").system.levels).toBe(1);
  expect(history).toEqual([]);

  const wrong = await levelUp({ choices: { "Fighter: Skills": ["Stealth", "Cooking"], "Fighter: Hat": ["Red"] } });
  expect(wrong).toMatchObject({ saved: false, needs: [{ problem: expect.stringContaining("Cooking") }], unknownChoices: ["Fighter: Hat"] });
  expect((await levelUp({ choices: { "Fighter: Skills": ["Stealth", "stealth"] } })).saved).toBe(false);
  expect((await levelUp({ choices: { "Fighter: Skills": ["Stealth"] } })).saved).toBe(false);
  expect(hero.items.get("fighter").system.levels).toBe(1);

  applied = [];
  const done = await levelUp({ choices: { "fighter: skills": ["stealth", "Arcana"] } });
  expect(done).toMatchObject({ saved: true, chosen: { "Fighter: Skills": ["Stealth", "Arcana"] } });
  expect(applied[1]).toEqual({ chosen: ["stealth", "arcana"] });
});

test("hit points are rolled once, and only when the level is taken", async () => {
  character(classItem("Fighter", 1, { steps: [hitPoints(), skills(1, "Stealth", "Arcana")] }));
  await levelUp({ hitPoints: "roll" });
  expect(hero.rollClassHitPoints).not.toHaveBeenCalled();
  await levelUp({ hitPoints: "roll", choices: { "Fighter: Skills": ["Arcana"] } });
  expect(hero.rollClassHitPoints).toHaveBeenCalledTimes(1);
  expect(applied.at(-2)).toEqual({ 2: 9 });
});

test("a maximum typed in by hand rises with the level", async () => {
  character(classItem("Fighter", 1, { steps: [hitPoints()] }));
  hero._source.system.attributes.hp.max = 12;
  const { hitPoints: hp, notes } = await levelUp();
  expect(hp).toMatchObject({ after: { value: 20, max: 20 } });
  expect(String(notes)).toContain("by hand");
});

test("an ability score improvement takes abilities or a feat", async () => {
  const feat = (name: string, valid: true | string[] = true) => ({
    documentName: "Item", type: "feat", name, uuid: `Compendium.x.Item.${name}`, isOwner: true,
    system: { type: { value: "feat" }, source: { rules: "2024" }, assertPrerequisites: () => valid },
  });
  docs.push(feat("Grappler"), feat("Boon", ["Needs level 19"]));
  const asi = advancement("AbilityScoreImprovement", "Ability Score Improvement", {
    allowFeat: true, canImprove: () => true, configuration: { points: 2, cap: 2, fixed: {}, locked: new Set() },
  });
  character(classItem("Fighter", 3, { steps: [asi] }));
  const title = "Fighter: Ability Score Improvement";
  const { needs } = await levelUp();
  expect(needs).toMatchObject([{ choice: title, options: ["Strength", "Dexterity", "Grappler"] }]);
  for (const picks of [["Strength"], ["Boon"], ["Grappler", "Strength"], ["Strength", "Strength", "Strength"]]) {
    expect((await levelUp({ choices: { [title]: picks } })).needs, String(picks)).toHaveLength(1);
  }
  hero.system.abilities.str.value = 19;
  expect((await levelUp({ choices: { [title]: ["Strength", "Strength"] } })).needs).toHaveLength(1);
  applied = [];
  await levelUp({ choices: { [title]: ["str", "Dexterity"] } });
  await levelUp({ choices: { [title]: ["Grappler"] } });
  expect(applied).toEqual([{ type: "asi", assignments: { str: 1, dex: 1 } }, { type: "feat", uuid: "Compendium.x.Item.Grappler" }]);
});

test("a subclass or feature is chosen from the compendiums", async () => {
  const entry = (type: string, name: string, system: any = {}) => ({ documentName: "Item", type, name, uuid: `Compendium.x.Item.${name}`, isOwner: true, system });
  docs.push(
    entry("subclass", "Champion", { classIdentifier: "fighter", source: { rules: "2024" } }),
    entry("subclass", "Old Champion", { classIdentifier: "fighter", source: { rules: "2014" } }),
    entry("subclass", "Thief", { classIdentifier: "rogue", source: { rules: "2024" } }),
    entry("feat", "Defense"), entry("feat", "Archery"),
  );
  const style = advancement("ItemChoice", "Fighting Style", {
    value: { added: {} }, _validateItemType: () => true,
    configuration: { choices: { 3: { count: 1 } }, pool: [{ uuid: "Compendium.x.Item.Defense" }, { uuid: "Compendium.x.Item.Archery" }], restriction: {} },
  });
  character(classItem("Fighter", 2, { steps: [advancement("Subclass", "Subclass"), style] }));
  expect((await levelUp()).needs).toMatchObject([
    { choice: "Fighter: Subclass", choose: 1, options: ["Champion"] },
    { choice: "Fighter: Fighting Style", choose: 1, options: ["Defense", "Archery"] },
  ]);
  expect((await levelUp({ choices: { "Fighter: Subclass": ["Compendium.x.Item.Thief"], "Fighter: Fighting Style": ["Archery"] } })).needs).toMatchObject([
    { choice: "Fighter: Subclass", problem: expect.stringContaining("Thief") },
  ]);
  applied = [];
  await levelUp({ choices: { "Fighter: Subclass": ["Compendium.x.Item.Old Champion"], "Fighter: Fighting Style": ["Archery"] } });
  expect(applied).toMatchObject([{ uuid: "Compendium.x.Item.Old Champion" }, { selected: ["Compendium.x.Item.Archery"] }]);
});

test("a new class makes a multiclass character, with a word about its ability scores", async () => {
  const rogue = classItem("Rogue", 0, { uuid: "Compendium.x.Item.rogue", steps: [hitPoints()] });
  rogue.system.primaryAbility.value = new Set(["dex"]);
  docs.push(rogue);
  character(classItem("Fighter", 1));
  const done = await levelUp({ class: "rogue" });
  expect(done).toMatchObject({ saved: true, class: "Rogue", newClass: true, classLevel: 1, characterLevel: 2 });
  expect(String(done.notes)).toMatch(/Rogue.*Dexterity.*13/);
  await expect(levelUp()).rejects.toThrow(/Fighter.*Rogue/);
  await expect(levelUp({ class: "Bard" })).rejects.toThrow("Bard");
  // Whatever the edition, a class they have goes up instead of being taken twice.
  docs.push(classItem("Fighter", 0, { uuid: "Compendium.old.Item.fighter" }));
  expect(await levelUp({ class: "Compendium.old.Item.fighter" })).toMatchObject({ classLevel: 2, characterLevel: 3 });
});

test("it refuses what it cannot do, and says when the game does", async () => {
  character();
  await expect(levelUp()).rejects.toThrow("no class");
  character(classItem("Fighter", 20));
  docs.shift();
  await expect(levelUp()).rejects.toThrow("20");
  docs = [];
  character(classItem("Fighter", 1, { steps: [{ ...hitPoints(), fails: true }] }));
  await expect(levelUp()).rejects.toThrow("Not eligible");
  expect(hero.items.get("fighter").system.levels).toBe(1);
  expect(listeners()).toBe(0);
  settings.disableAdvancements = true;
  await expect(levelUp()).rejects.toThrow("system.levels");
  env.game.system.id = "swade";
  await expect(levelUp()).rejects.toThrow("D&D");
});
