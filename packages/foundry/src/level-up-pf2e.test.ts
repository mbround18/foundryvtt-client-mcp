import { beforeEach, expect, test } from "vitest";
import { tools } from "@foundryvtt-client-mcp/contract";
import { runTool, type History } from "./index.ts";

let env: any;
let hero: any;
let history: History;
let hooks: Map<string, Set<(...args: any[]) => unknown>>;
/** Writes that reached the real character, in order. */
let written: any[];
let docs: any[];
let prompts: any[];
const call = (tool: "level_up" | "undo_last_change", args: any = {}): Promise<any> => runTool(env, tool, tools[tool].input.parse(args), history);
const levelUp = (args: any = {}) => call("level_up", { actorUuid: "Actor.hero", ...args });
const callHook = (name: string, ...args: any[]) => [...(hooks.get(name) ?? [])].forEach((fn) => fn(...args));
const listeners = () => [...hooks.values()].reduce((n, set) => n + set.size, 0);
const merge = (a: any, b: any): any => {
  for (const [k, v] of Object.entries(b)) a[k] = v && typeof v === "object" && !Array.isArray(v) ? merge({ ...a[k] }, v) : v;
  return a;
};

const feat = (name: string, level: number, category: string, traits: string[] = [], more: any = {}) => ({
  documentName: "Item", type: "feat", name, uuid: `Compendium.pf2e.feats.Item.${name}`, isOwner: true,
  system: { category, level: { value: level }, traits: { value: traits, rarity: "common", otherTags: [] }, prerequisites: { value: [] }, maxTakable: 1, ...more },
  getRollOptions: () => [`item:level:${level}`],
});
const needs = (...texts: string[]) => ({ prerequisites: { value: texts.map((value) => ({ value })) } });

class Prompt {
  selection: any = null;
  resolve: (value: any) => void = () => {};
  closed = false;
  constructor(public item: any, public rule: any) {}
  get choices() { return this.rule.choices; }
  get prompt() { return this.rule.prompt; }
  get allowNoSelection() { return !!this.rule.allowNoSelection; }
  get allowedDrops() { return this.rule.allowedDrops ?? null; }
  close() { this.closed = true; this.resolve(this.selection); }
  ask() {
    prompts.push(this);
    return new Promise<any>((resolve) => {
      this.resolve = resolve;
      setTimeout(() => callHook("renderPickAThingPrompt", this));
    });
  }
}

/** Runs the choices of each item and calls the hook, as the system does, and stops there in a dry run. */
class Item {
  static async createDocuments(sources: any[], { parent, dryRun }: any) {
    const made = [];
    for (const source of sources) {
      const data = structuredClone(source);
      const item = { name: data.name, actor: parent.clone({}, { keepId: true }), rules: data.system.rules ?? [] };
      for (const rule of item.rules) {
        const picked = await new Prompt(item, rule).ask();
        if (picked) rule.selection = picked.value;
      }
      callHook("preCreateItem", { parent, toObject: () => structuredClone(data) }, data, {}, "me");
      made.push(data);
    }
    if (dryRun) return [];
    for (const data of made) parent._source.items.push({ _id: `i${parent._source.items.length}`, ...data });
    written.push({ created: made.map((d) => d.name) });
    parent.prepare();
    return made;
  }
}

const SLOTS: Record<string, number[]> = { ancestry: [1, 5], class: [1, 2, 4], skill: [2, 4], general: [3] };
const SUPPORTED: Record<string, string[]> = { ancestry: ["ancestry"], class: ["class"], skill: ["skill"], general: ["general", "skill"] };

class Actor {
  documentName = "Actor"; type = "character"; id = "hero"; uuid = "Actor.hero"; isOwner = true; effects = new Map();
  name: string; system: any; items: any; itemTypes: any; feats: any; class: any; level = 0;
  constructor(public _source: any) { this.name = _source.name; this.prepare(); }
  toObject() { return structuredClone(this._source); }
  prepare() {
    const source = this._source;
    const list = source.items.map((data: any) => ({
      ...data, id: data._id, uuid: `Actor.hero.Item.${data._id}`, sourceId: data._stats?.compendiumSource, category: data.system.category, toObject: () => structuredClone(data),
      delete: async () => { this._source.items = this._source.items.filter((i: any) => i._id !== data._id); this.prepare(); },
    }));
    this.items = Object.assign(new Map(list.map((i: any) => [i.id, i])), { [Symbol.iterator]: () => list[Symbol.iterator](), filter: (fn: any) => list.filter(fn) });
    const of = (type: string) => list.filter((i: any) => i.type === type);
    this.itemTypes = { feat: of("feat"), lore: of("lore"), spellcastingEntry: of("spellcastingEntry") };
    this.class = of("class")[0];
    if (this.class) this.class.createGrantedItems = async ({ level }: any) => source.features.filter((f: any) => f.system.level.value <= level).map((f: any) => ({ ...f, toObject: () => structuredClone(f) }));
    this.level = source.system.details.level.value;
    this.system = structuredClone(source.system);
    this.system.attributes.hp.max = 10 * this.level;
    for (const skill of Object.values<any>(this.system.skills)) skill.itemId = null;
    for (const lore of of("lore")) this.system.skills[lore.name] = { label: lore.name, lore: true, itemId: lore.id, rank: lore.system.proficient.value };
    this.system.build.attributes.allowedBoosts = Object.fromEntries([1, 5].map((l) => [l, this.level >= l ? 4 : 0]));
    const groups = Object.entries(SLOTS).map(([id, levels]) => [id, {
      id, slotted: true, supported: SUPPORTED[id], filter: { traits: id === "class" ? ["fighter", "dedication"] : id === "ancestry" ? ["human", "ancestry"] : undefined },
      slots: Object.fromEntries(levels.filter((l) => l <= this.level).map((l) => [`${id}-${l}`, { id: `${id}-${l}`, level: l, feat: list.find((i: any) => i.system.location === `${id}-${l}`) }])),
    }] as const);
    this.feats = new Map(groups);
    this.feats[Symbol.iterator] = () => groups.map(([, g]) => g)[Symbol.iterator]();
  }
  clone(data: any = {}, _context?: any) { return new Actor(merge(this.toObject(), structuredClone(data))); }
  async update(changes: any) {
    if (this !== hero) throw new Error("A copy was written to.");
    const level = changes.system?.details?.level?.value;
    if (level > this.level) {
      const fresh = (await this.class.createGrantedItems({ level })).filter((f: any) => f.system.level.value > this.level).map((f: any) => f.toObject());
      await Item.createDocuments(fresh, { parent: this });
    }
    written.push(changes);
    for (const [path, value] of Object.entries<any>(changes)) {
      if (path.includes(".")) {
        const keys = path.split(".");
        const last = keys.pop()!;
        const at = keys.reduce((o: any, k) => o[k], this._source);
        if (last.startsWith("-=")) delete at[last.slice(2)]; else at[last] = value;
      } else merge(this._source, { [path]: value });
    }
    this.prepare();
  }
  async createEmbeddedDocuments(_type: string, sources: any[]) {
    if (this !== hero) throw new Error("A copy was written to.");
    return Item.createDocuments(sources, { parent: this });
  }
  async updateEmbeddedDocuments(_type: string, updates: any[]) {
    if (this !== hero) throw new Error("A copy was written to.");
    written.push(updates);
    for (const { _id, ...change } of updates) merge(this._source.items.find((i: any) => i._id === _id), change);
    this.prepare();
  }
}

function character(level = 1, more: any = {}) {
  hero = new Actor({
    name: "Kesh", features: more.features ?? [],
    system: {
      details: { level: { value: level }, xp: { value: 0, max: 1000 } }, attributes: { hp: { value: 10 } },
      abilities: { str: { mod: 4 }, int: { mod: 0 } },
      build: { attributes: { manual: false, boosts: { 1: ["str", "dex", "con", "wis"], 5: [] }, ...more.attributes } },
      skills: { athletics: { rank: 1, label: "Athletics" }, stealth: { rank: 0, label: "Stealth" }, arcana: { rank: 2, label: "Arcana" } },
    },
    items: [
      { _id: "cls", type: "class", name: "Fighter", system: { skillIncreaseLevels: { value: [3, 5, 7] } } },
      ...(more.items ?? []),
    ],
  });
}

beforeEach(() => {
  [history, hooks, written, prompts] = [[], new Map(), [], []];
  docs = [
    feat("Sudden Charge", 1, "class", ["fighter"]), feat("Aggressive Block", 2, "class", ["fighter"]), feat("Swipe", 4, "class", ["fighter"]),
    feat("Wizard Dedication", 2, "class", ["archetype", "dedication"], needs("Intelligence +2")), feat("Basic Arcana", 2, "class", ["archetype"], needs("Wizard Dedication")),
    feat("Quick Jump", 1, "skill", ["general", "skill"], needs("trained in Athletics")), feat("Terrain Stalker", 1, "skill", ["general", "skill"], needs("trained in Stealth")),
    feat("Odd Trick", 2, "skill", ["general", "skill"], needs("a strange past")), feat("Rare Trick", 1, "skill", ["general", "skill"], { traits: { value: [], rarity: "rare" } }),
    feat("Toughness", 1, "general", ["general"]),
  ];
  character();
  let n = 0;
  env = {
    game: {
      ready: true, user: { id: "me", isGM: false }, system: { id: "pf2e", title: "Pathfinder" }, i18n: { localize: (s: string) => s },
      packs: { get: () => ({ visible: true }) }, items: { fromCompendium: (d: any) => ({ type: d.type, name: d.name, system: structuredClone(d.system), _stats: { compendiumSource: d.uuid } }) },
      pf2e: { compendiumBrowser: { loadedPacks: () => ["pf2e.feats"], packLoader: { async *loadPacks() { yield { index: docs }; } } } },
    },
    foundry: { utils: {
      randomID: () => `r${++n}`,
      fromUuid: async (u: string) => (u === "Actor.hero" ? hero : (docs.find((d) => d.uuid === u) ?? hero.items.get(u.split(".").at(-1)))),
    } },
    CONFIG: { Item: { documentClass: Item }, PF2E: { abilities: { str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma" } } },
    CONST: {},
    Hooks: {
      on: (name: string, fn: any) => { if (!hooks.has(name)) hooks.set(name, new Set()); hooks.get(name)!.add(fn); return fn; },
      off: (name: string, fn: any) => hooks.get(name)?.delete(fn),
    },
  };
});

test("the first call lists feats that fit and changes nothing", async () => {
  const answer = await levelUp();
  expect(answer).toMatchObject({
    saved: false, class: "Fighter",
    needs: [
      { choice: "Class feat", choose: 1, options: ["Aggressive Block", "Sudden Charge"], more: expect.stringContaining("dedication") },
      { choice: "Skill feat", choose: 1, options: [{ name: "Odd Trick", prerequisites: "a strange past" }, "Quick Jump"] },
    ],
  });
  expect(written).toEqual([]);
  expect(listeners()).toBe(0);
});

test("with every choice made the level is saved, and undo takes it back", async () => {
  const before = JSON.stringify(hero._source);
  const done = await levelUp({ choices: { "class feat": ["Aggressive Block"], "Skill feat": ["Quick Jump"] } });
  expect(done).toMatchObject({
    saved: true, class: "Fighter", characterLevel: 2, hitPoints: { before: { max: 10 }, after: { max: 20 } },
    chosen: { "Class feat": ["Aggressive Block"], "Skill feat": ["Quick Jump"] },
  });
  expect(done.gained.map((g: any) => g.name)).toEqual(["Aggressive Block", "Quick Jump"]);
  expect(hero.itemTypes.feat[0]).toMatchObject({ system: { location: "class-2", level: { taken: 2 } }, _stats: { compendiumSource: expect.stringContaining("Aggressive") } });
  // The first level's class and ancestry slots were never filled.
  expect(String(done.notes)).toMatch(/earlier levels.*Ancestry feat 1.*Class feat 1/);
  await call("undo_last_change");
  expect(JSON.stringify(hero._source)).toBe(before);
});

test("a feat has to fit its slot, and unmet prerequisites are pointed out", async () => {
  const pick = async (name: string) => (await levelUp({ choices: { "Class feat": [name] } })).needs.find((n: any) => n.choice === "Class feat")?.problem;
  expect(await pick("Swipe")).toContain("level 4");
  expect(await pick("Toughness")).toContain("Toughness");
  expect(await pick("Basic Arcana")).toContain("dedication");
  expect(await pick("Nonsense")).toContain("Nonsense");
  const done = await levelUp({ choices: { "Class feat": ["Compendium.pf2e.feats.Item.Wizard Dedication"], "Skill feat": ["Rare Trick"] } });
  expect(done.saved).toBe(true);
  expect(String(done.notes)).toMatch(/Wizard Dedication needs Intelligence \+2/);
  expect(String(done.notes)).toMatch(/Rare Trick is rare/);
});

test("a feat can be left for later, but not taken twice", async () => {
  character(3, { items: [{ _id: "had", type: "feat", name: "Quick Jump", system: { category: "skill", location: "skill-2" } }] });
  const { needs: open } = await levelUp({ choices: { "Skill feat": ["Quick Jump"] } });
  expect(open.find((n: any) => n.choice === "Skill feat")).toMatchObject({ problem: expect.stringContaining("already"), options: expect.not.arrayContaining(["Quick Jump"]) });
  const done = await levelUp({ choices: { "Class feat": [], "Skill feat": [] } });
  expect(done).toMatchObject({ saved: true, gained: [] });
  expect(String(done.notes)).toContain("Class feat");
});

test("skill increases follow the rank limits and count for feats at once", async () => {
  const lore = { items: [{ _id: "lore", type: "lore", name: "Tavern Lore", system: { proficient: { value: 1 } } }] };
  character(2, lore);
  const { needs: open } = await levelUp();
  expect(open[0]).toMatchObject({ choice: "Skill increase", choose: 1, options: ["Athletics", "Stealth", "Tavern Lore"] });
  expect((await levelUp({ choices: { "Skill increase": ["Arcana"] } })).needs[0].problem).toContain("level 7");
  const stalker = (skill: string) => levelUp({ choices: { "Skill increase": [skill], "General feat": ["Terrain Stalker"] } });
  expect(String((await stalker("Stealth")).notes)).not.toContain("trained in Stealth");
  character(2, lore);
  expect(String((await stalker("Athletics")).notes)).toContain("needs trained in Stealth");
  character(2, lore);
  await levelUp({ choices: { "Skill increase": ["Tavern Lore"], "General feat": ["Toughness"] } });
  expect(hero.system.skills["Tavern Lore"].rank).toBe(2);
});

test("attribute boosts go to different attributes, unless the scores are typed in", async () => {
  character(4);
  const rest = { "Skill increase": ["athletics"], "Ancestry feat": [] };
  const boost = (...names: string[]) => levelUp({ choices: { ...rest, "Attribute boosts": names } });
  expect((await levelUp()).needs[0]).toMatchObject({ choice: "Attribute boosts", choose: 4 });
  expect((await boost("Strength", "Strength", "Dexterity", "Wisdom")).needs[0].problem).toContain("once");
  expect((await boost("Strength", "dex", "Wisdom", "Intelligence")).saved).toBe(true);
  expect(hero._source.system.build.attributes.boosts).toEqual({ 1: ["str", "dex", "con", "wis"], 5: ["str", "dex", "wis", "int"] });

  character(4, { attributes: { manual: true } });
  const typed = await levelUp({ choices: rest });
  expect(typed.saved).toBe(true);
  expect(String(typed.notes)).toContain("by hand");
});

test("choices inside features and feats are found first, then answered without a window", async () => {
  const rule = { prompt: "Select a weapon group.", choices: [{ value: "sword", label: "Sword" }, { value: "axe", label: "Axe" }] };
  character(1, { features: [{ ...feat("Weapon Mastery", 2, "classfeature"), getRollOptions: undefined, system: { category: "classfeature", level: { value: 2 }, rules: [rule] } }] });
  docs[1]!.system.rules = [{ prompt: "Pick a style.", choices: [{ value: "a", label: "Any" }], allowNoSelection: true }];
  const feats = { "Class feat": ["Aggressive Block"], "Skill feat": ["Quick Jump"] };
  const { needs: open } = await levelUp({ choices: feats });
  expect(open).toMatchObject([
    { choice: "Weapon Mastery: Select a weapon group.", choose: 1, options: ["Sword", "Axe"] },
    { choice: "Aggressive Block: Pick a style.", options: ["Any"] },
  ]);
  expect(written).toEqual([]);
  const done = await levelUp({ choices: { ...feats, "Weapon Mastery: Select a weapon group.": ["axe"], "Aggressive Block: Pick a style.": [] } });
  expect(done.saved).toBe(true);
  expect(hero._source.items.find((i: any) => i.name === "Weapon Mastery").system.rules[0].selection).toBe("axe");
  expect(prompts.every((p) => p.closed)).toBe(true);
  expect(listeners()).toBe(0);
});

test("it refuses what Pathfinder does not have, and unknown choices", async () => {
  await expect(levelUp({ class: "Wizard" })).rejects.toThrow(/dedication/);
  await expect(levelUp({ hitPoints: "roll" })).rejects.toThrow(/fixed/);
  const choices = { "Class feat": ["Sudden Charge"], "Skill feat": ["Quick Jump"], Subclass: ["Champion"] };
  expect(await levelUp({ choices })).toMatchObject({ saved: false, unknownChoices: ["Subclass"] });
  character(20);
  await expect(levelUp()).rejects.toThrow("20");
  hero._source.items = [];
  hero.prepare();
  await expect(levelUp()).rejects.toThrow(/no class/);
  expect(written).toEqual([]);
});

test("if a feat cannot be added, the answer says what was saved", async () => {
  hero.createEmbeddedDocuments = async () => { throw new Error("A module said no."); };
  await expect(levelUp({ choices: { "Class feat": ["Sudden Charge"], "Skill feat": [] } })).rejects.toThrow(/level 2 was saved.*Sudden Charge.*A module said no.*undo_last_change/i);
  await call("undo_last_change");
  expect(hero.level).toBe(1);
});
