// @vitest-environment happy-dom
import { beforeEach, expect, test, vi } from "vitest";
import { tools, type ToolName } from "@foundryvtt-client-mcp/contract";
import { runTool } from "./index.ts";

let env: any;
let actor: any;
let gun: any;
let built: any;
let sheetMods: any[];
let listeners: Map<string, any>;
const call = (tool: ToolName, args: any = {}): Promise<any> => runTool(env, tool, tools[tool].input.parse(args), []);

/** Reads formulas like Foundry 14: a leading "+" is dropped, and of two values without a sign between them the first is lost. */
class FakeRoll {
  static fromTerms(terms: string[], options = {}) {
    return Object.assign(new FakeRoll("", {}, options), { terms });
  }
  terms: string[];
  applied: string[] = [];
  acing = false;
  isRerollable = true;
  toMessage = vi.fn();
  constructor(formula: string, _data = {}, public options: any = {}) {
    this.terms = formula.replace(/\[[^\]]*\]/g, "").match(/[+-]|[^+-]+/g) ?? [];
    if (this.terms[0] === "+") this.terms.shift();
  }
  set modifiers(mods: any[]) {
    built = this;
    this.applied = mods.filter((m) => !m.ignore).map((m) => m.label);
  }
  setRerollable() {}
  get formula() { return this.terms.join(""); }
  get total() {
    let total = 0;
    let sign = "";
    for (const term of this.terms) {
      if (/^[+-]$/.test(term)) sign = term;
      else (total = sign ? total + Number(sign + parseInt(term)) : parseInt(term)), (sign = "");
    }
    return total;
  }
  get result() { return this.terms.join(" "); }
  get successes() { return Math.floor((this.total - 4) / 4) + 1; }
  async evaluate() {}
}

/** Does what SWADE does with suppressChat: gather, announce, then join on whatever is left in the list. */
const roll = (hook: string, dice: string) =>
  vi.fn(async (options: any) => {
    expect(options.suppressChat).toBe(true);
    const base = new FakeRoll(dice);
    const mods = [...options.additionalMods, ...sheetMods];
    listeners.get(hook)?.({}, {}, base, mods, options);
    return FakeRoll.fromTerms([...base.terms, ...new FakeRoll(mods.map((m) => m.value).join("")).terms]);
  });

beforeEach(() => {
  listeners = new Map();
  sheetMods = [{ label: "Wounds", value: -1 }, { label: "In the dark", value: 2, ignore: true }];
  const base = { isOwner: true, documentName: "Actor" };
  gun = {
    ...base, documentName: "Item", type: "weapon", name: "Gun", uuid: "Item.gun", isMeleeWeapon: false, traitModifiers: [{ label: "Scope", value: "1" }],
    system: { actions: { trait: "Shooting", dmgMod: "1" }, damage: "2d6", ap: 1, bonusDamageDie: 6 },
    canExpendResources: vi.fn(() => true), consume: vi.fn(),
    rollDamage: roll("swadeRollDamage", "8"),
  };
  actor = {
    ...base, name: "Red", uuid: "Actor.red", bennies: 2, statuses: new Set(["prone"]),
    items: [{ type: "skill", id: "s1", name: "Shooting", system: { swid: "shooting" } }],
    system: { attributes: { vigor: {} }, stats: { globalMods: { ap: [{ label: "Edge", value: 2 }] } } },
    rollSkill: vi.fn((id: any, o: any) => roll("swadePreRollSkill", "13")(o)),
    rollAttribute: vi.fn((a: any, o: any) => roll("swadePreRollAttribute", "13")(o)),
    getRollData: () => ({}),
    spendBenny: vi.fn(async () => actor.bennies > 0 && (actor.bennies--, true)),
    toggleStatusEffect: vi.fn(),
  };
  gun.actor = actor;
  env = {
    game: { ready: true, user: { isGM: false }, system: { id: "swade", title: "SWADE" }, packs: [], combat: null },
    foundry: { utils: { fromUuid: async (u: string) => [actor, gun].find((d) => d.uuid === u) } },
    CONFIG: { ChatMessage: { documentClass: { getSpeaker: () => ({}) } }, statusEffects: [{ id: "prone" }, { id: "shaken" }] },
    CONST: {},
    Hooks: { on: (n: string, f: any) => (listeners.set(n, f), 1), off: (n: string) => listeners.delete(n) },
  };
});

test("a skill roll applies the sheet's modifiers but not situational ones, and lists both", async () => {
  const result = await call("roll_trait", { actorUuid: "Actor.red", trait: "shooting" });
  expect(built.applied).toEqual(["Wounds"]);
  expect(result).toMatchObject({
    rolled: "Shooting", total: 12, dice: "13 - 1", againstTarget4: "success with 2 raise(s)",
    modifiers: [{ label: "Wounds" }], notApplied: [{ label: "In the dark" }],
  });
  expect(built.toMessage).toHaveBeenCalledWith(expect.anything(), { messageMode: "public" });
  expect(listeners.size).toBe(0);

  await call("roll_trait", { actorUuid: "Actor.red", trait: "Shooting", include: ["in the dark"] });
  expect(built.applied).toEqual(["Wounds", "In the dark"]);
});

test("an attack uses the weapon's skill, modifiers and ammunition", async () => {
  await call("roll_trait", { actorUuid: "Actor.red", weaponUuid: "Item.gun" });
  expect(actor.rollSkill).toHaveBeenCalledWith("s1", expect.objectContaining({ item: gun }));
  expect(built.applied).toContain("Scope");
  expect(built.total).toBe(13);
  expect(gun.consume).toHaveBeenCalledTimes(1);

  gun.canExpendResources.mockReturnValue(false);
  await expect(call("roll_trait", { actorUuid: "Actor.red", weaponUuid: "Item.gun" })).rejects.toThrow("Nothing was rolled");
  expect(actor.rollSkill).toHaveBeenCalledTimes(1);
});

test("a weapon reloads as the sheet does, and says why when it cannot", async () => {
  const reload = () => call("reload_weapon", { weaponUuid: "Item.gun" });
  let managed = false;
  env.game.settings = { get: () => managed };
  Object.assign(gun.system, { hasReloadButton: true, currentShots: 0, shots: 6, ammo: "Bullets" });
  gun.reload = vi.fn(async () => ((gun.system.currentShots = 6), true));
  await expect(reload()).rejects.toThrow("Ammo Management is off");
  managed = true;
  expect(await reload()).toEqual({ reloaded: true, shots: 6, of: 6 });
  await expect(reload()).rejects.toThrow("already full");
  gun.system.currentShots = 1;
  gun.reload = async () => false;
  await expect(reload()).rejects.toThrow('no "Bullets"');
  vi.useFakeTimers();
  gun.reload = () => new Promise(() => {});
  const asked = reload();
  await vi.advanceTimersByTimeAsync(3000);
  vi.useRealTimers();
  expect(await asked).toMatchObject({ reloaded: false, waiting: expect.stringContaining("magazine") });
});

test("a power is cast with its arcane skill and costs power points, fewer if it fails", async () => {
  const points = () => actor.system.powerPoints.general.value;
  const bolt: any = {
    isOwner: true, documentName: "Item", type: "power", name: "Bolt", uuid: "Item.bolt", actor, traitModifiers: [],
    system: { actions: { trait: "" }, pp: 1, arcane: "", ppModifiers: { cost: 2 } },
  };
  env.foundry.utils.fromUuid = async (u: string) => [actor, gun, bolt].find((d) => d.uuid === u);
  const settings: any = { noPowerPoints: false };
  env.game.settings = { get: (_: string, key: string) => settings[key] };
  actor.id = "red";
  actor.system.powerPoints = { general: { value: 10, max: 10 } };
  actor.toObject = () => structuredClone({ system: { powerPoints: actor.system.powerPoints } });
  actor.update = vi.fn(async (changes: any) => { actor.system.powerPoints.general.value = changes["system.powerPoints.general.value"]; });
  actor.items.push({ type: "skill", id: "s2", name: "Spellcasting", system: { swid: "spellcasting" } });
  const cast = (args: any = {}) => call("roll_trait", { actorUuid: "Actor.red", powerUuid: "Item.bolt", trait: "Spellcasting", ...args });

  // Powers from the compendiums do not say which skill casts them.
  await expect(call("roll_trait", { actorUuid: "Actor.red", powerUuid: "Item.bolt" })).rejects.toThrow(/arcane skill.*Spellcasting/i);
  await expect(cast({ powerUuid: "Item.gun" })).rejects.toThrow("not a power");
  await expect(cast({ powerPoints: 11 })).rejects.toThrow(/11.*10.*Nothing was rolled/);
  expect(actor.rollSkill).not.toHaveBeenCalled();

  expect(await cast()).toMatchObject({ rolled: "Spellcasting: Bolt", powerPoints: { spent: 2, left: 8 } });
  expect(actor.rollSkill).toHaveBeenCalledWith("s2", expect.objectContaining({ item: bolt }));
  expect(await cast({ powerPoints: 4 })).toMatchObject({ powerPoints: { spent: 4, left: 4 } });
  const failed = await cast({ powerPoints: 3, modifiers: [{ label: "Dark", value: -10 }] });
  expect(failed).toMatchObject({ againstTarget4: "failure", powerPoints: { spent: 1, left: 3 }, next: expect.stringMatching(/reroll.*2 more/) });

  // A player must not learn from the points how a blind roll went.
  expect(await cast({ visibility: "blind" })).toMatchObject({ powerPoints: expect.stringContaining("not taken off") });
  bolt.system.innate = true;
  expect(await cast()).not.toHaveProperty("powerPoints");
  bolt.system.innate = false;
  settings.noPowerPoints = true;
  const free = await cast({ powerPoints: 3 });
  expect(free.modifiers).toContainEqual({ label: "Bolt", value: -2 });
  expect(free).not.toHaveProperty("powerPoints");
  expect(points()).toBe(3);
});

test("attributes roll, and a missing skill is only tried unskilled when asked", async () => {
  await call("roll_trait", { actorUuid: "Actor.red", trait: "Vigor" });
  expect(actor.rollAttribute).toHaveBeenCalledWith("vigor", expect.anything());
  await expect(call("roll_trait", { actorUuid: "Actor.red", trait: "Hacking" })).rejects.toThrow("Skills: Shooting");
  expect(actor.rollSkill).not.toHaveBeenCalled();
  await call("roll_trait", { actorUuid: "Actor.red", trait: "Hacking", unskilled: true });
  expect(actor.rollSkill).toHaveBeenCalledWith(null, expect.anything());
});

test("damage counts armour piercing from the sheet and the raise die", async () => {
  expect(await call("roll_damage", { itemUuid: "Item.gun", raise: true })).toMatchObject({ total: 9, dice: "8 + 1 + 1d6x - 1", ap: 3 });
  expect(built.applied).toEqual(["Gun", "Raise", "Wounds"]);
  expect(built.acing).toBe(true);
});

test("applied damage sets Shaken and wounds, offers a soak, and can be undone", async () => {
  const settings: Record<string, boolean> = { woundCap: true };
  const history: any[] = [];
  const apply = (args: any) => runTool(env, "apply_damage", tools.apply_damage.input.parse({ targetUuid: "Token.red", ...args }), history) as Promise<any>;
  const effect = (id: string) => ({ id, name: id, uuid: `Effect.${id}`, toObject: () => ({ _id: id }), delete: async () => drop(id) });
  const drop = (id: string) => (actor.effects = actor.effects.filter((e: any) => e.id !== id));
  const reset = (wounds: number, ...statuses: string[]) => {
    actor.system.wounds = { value: wounds, max: actor.isWildcard ? 3 : 0 };
    actor.effects = statuses.map(effect);
  };
  Object.assign(actor, {
    isWildcard: true, isUnarmored: false, getFlag: () => undefined,
    toObject: () => structuredClone({ system: { wounds: actor.system.wounds } }),
    update: vi.fn(async (changes: any) => void (actor.system.wounds.value = changes["system.wounds.value"])),
    toggleStatusEffect: vi.fn(async (id: string, { active }: any) => (drop(id), active && actor.effects.push(effect(id)))),
  });
  Object.defineProperty(actor, "statuses", { get: () => new Set(actor.effects.map((e: any) => e.id)) });
  actor.system.stats.toughness = { value: 7, armor: 2 };
  const token = { documentName: "Token", isOwner: true, uuid: "Token.red", name: "Red", actor };
  env.foundry.utils.fromUuid = async (u: string) => [token, actor, ...actor.effects].find((d: any) => d.uuid === u);
  env.game.settings = { get: (_: string, key: string) => settings[key] ?? false };
  env.game.i18n = { localize: (k: string) => k, format: (k: string) => k.split(".").at(-1) };
  env.CONFIG.specialStatusEffects = { DEFEATED: "dead", INCAPACITATED: "incapacitated" };
  const said = (env.CONFIG.ChatMessage.documentClass.create = vi.fn());
  env.Hooks.call = vi.fn(() => true);

  reset(0);
  expect(await apply({ damage: 6 })).toMatchObject({ applied: true, toughness: 7, woundsTaken: 0, statuses: [] });
  expect(await apply({ damage: 6, ap: 5 })).toMatchObject({ toughness: 5, woundsTaken: 0, statuses: ["shaken"] });
  // Shaken twice is a wound, which could be soaked, so the user decides.
  expect(await apply({ damage: 7 })).toMatchObject({ applied: false, wouldTake: 1, bennies: 2 });
  expect(actor.update).not.toHaveBeenCalled();
  expect(await apply({ damage: 7, soak: "no" })).toMatchObject({ wounds: { value: 1, max: 3 }, statuses: ["shaken"] });

  // The Vigor roll is 13 - 1: a success and two raises, against the four wounds the cap allows.
  reset(0);
  expect(await apply({ damage: 60, soak: "benny" })).toMatchObject({ soaked: 3, woundsTaken: 1, wounds: { value: 1 } });
  expect(actor.bennies).toBe(1);
  await runTool(env, "undo_last_change", { overwrite: false }, history);
  expect([actor.system.wounds.value, actor.effects]).toEqual([0, []]);
  reset(1, "shaken");
  expect(await apply({ damage: 15, soak: "benny" })).toMatchObject({ soaked: 2, woundsTaken: 0, wounds: { value: 1 }, statuses: [] });
  expect(said).toHaveBeenLastCalledWith(expect.objectContaining({ content: "SoakedAll" }));
  await expect(apply({ damage: 15, soak: "benny" })).rejects.toThrow("no bennies left");
  await expect(apply({ damage: 15, soak: "gm_benny" })).rejects.toThrow("Only the GM");

  reset(3);
  expect(await apply({ damage: 11 })).toMatchObject({ outOfFight: true, wounds: { value: 3 }, statuses: ["incapacitated"], next: [expect.stringContaining("Vigor")] });
  actor.isWildcard = false;
  reset(0);
  expect(await apply({ damage: 11 })).toMatchObject({ outOfFight: true, statuses: ["dead"] });
  await expect(apply({ damage: 11 })).rejects.toThrow("already out");

  reset(0);
  env.Hooks.call.mockReturnValue(false);
  await expect(apply({ damage: 11 })).rejects.toThrow("Nothing was applied");
  expect(actor.effects).toEqual([]);
});

test("a blind trait roll keeps its result from the player", async () => {
  const result = await call("roll_trait", { actorUuid: "Actor.red", trait: "Vigor", visibility: "blind" });
  expect(JSON.stringify(result)).not.toMatch(/1[23]|raise/);
});

test("Savage Worlds tools refuse other systems", async () => {
  env.game.system = { id: "dnd5e", title: "D&D" };
  await expect(call("roll_trait", { actorUuid: "Actor.red", trait: "Vigor" })).rejects.toThrow("otherwise roll_dice");
  await expect(call("spend_benny", { actorUuid: "Actor.red" })).rejects.toThrow("Savage Worlds");
});

test("bennies run out, and statuses must exist", async () => {
  expect(await call("spend_benny", { actorUuid: "Actor.red" })).toEqual({ spent: 1, left: 1 });
  actor.bennies = 0;
  await expect(call("spend_benny", { actorUuid: "Actor.red" })).rejects.toThrow("no bennies left");
  await call("set_status", { actorUuid: "Actor.red", status: "prone", active: true });
  expect(actor.toggleStatusEffect).toHaveBeenCalledWith("prone", { active: true });
  await expect(call("set_status", { actorUuid: "Actor.red", status: "sleepy", active: true })).rejects.toThrow("prone, shaken");
  await expect(call("set_status", { actorUuid: "Actor.red", status: "prone", active: true, value: 2 })).rejects.toThrow("takes no value");
});

test("combat leaves out hidden combatants, even on their turn", async () => {
  expect(await call("get_combat")).toEqual({ active: false });
  const ambusher = { name: "Ambusher", hidden: true, isOwner: false };
  const red = { name: "Red", isOwner: true, actor, initiative: 12, cardString: "Q♥" };
  env.game.combat = { started: true, round: 2, turns: [ambusher, red], combatant: ambusher };
  const combat = await call("get_combat");
  expect(combat.combatants).toEqual([{ name: "Red", actorUuid: "Actor.red", initiative: 12, card: "Q♥" }]);
  expect(JSON.stringify(combat)).not.toContain("Ambusher");
});

test("compendium search reads text and fields without exposing secrets", async () => {
  const edge = (name: string, rank: number, description: string) => ({
    name, uuid: name, type: "edge", system: { description, requirements: [{ type: "rank", value: rank }] },
  });
  const index = [
    edge("Brawny", 0, "<p>Very @UUID[x.y]{Large} and strong</p>"),
    edge("Large Ears", 2, "Hears well"),
    edge("Odd", 0, '<section class="secret">secretly large</section>'),
  ];
  const getIndex = vi.fn(async () => index);
  const pages = [{ name: "Ambush", documentName: "JournalEntryPage", isOwner: false, uuid: "p0", testUserPermission: () => true, text: { content: "<p>Stay low.</p><p>Hide, &amp;Reference[prone apply=false]</p>" } },
    { name: "Hide", documentName: "JournalEntryPage", isOwner: false, uuid: "p3", testUserPermission: () => true, text: { content: "How to hide" } },
    { name: "Cover", documentName: "JournalEntryPage", isOwner: false, uuid: "p1", testUserPermission: () => true, text: { content: "Hide behind it" } },
    { name: "GM", documentName: "JournalEntryPage", isOwner: false, uuid: "p2", testUserPermission: () => false, text: { content: "hide this" } }];
  env.game.packs = [
    { collection: "e", title: "Edges", documentName: "Item", visible: true, getIndex },
    { collection: "r", title: "Rules", documentName: "JournalEntry", visible: true, getIndex: async () => [], getDocuments: async () => [{ name: "Combat", pages }] },
  ];
  const names = async (args: any) => (await call("search_compendiums", args)).results.map((r: any) => r.name);
  expect(await names({ query: "large" })).toEqual(["Large Ears"]);
  expect(getIndex).toHaveBeenLastCalledWith(undefined);
  expect(await names({ query: "large", inText: true })).toEqual(["Large Ears", "Brawny"]);
  expect((await call("search_compendiums", { query: "strong", inText: true })).results[0].text).toBe("Very Large and strong");
  expect(await names({ where: { "system.requirements": { type: "rank", value: 0 } } })).toEqual(["Brawny", "Odd"]);
  const secret = await call("search_compendiums", { query: "odd", fields: ["system.description"] });
  expect(JSON.stringify(secret)).not.toContain("secretly");
  expect((await call("search_compendiums", { query: "strong large", inText: true })).results[0].text).toBe("Very Large and strong");
  expect(await call("search_compendiums", { query: "Brawney" })).toEqual({
    total: 0, results: [], didYouMean: [{ uuid: "Brawny", name: "Brawny", type: "edge", pack: "Edges" }],
  });
  expect(await call("search_compendiums", { limit: 2 })).toMatchObject({ total: 3, nextOffset: 2, results: [{ name: "Brawny" }, { name: "Large Ears" }] });
  expect(await call("search_compendiums", { limit: 2, offset: 2 })).toEqual({ total: 3, results: [expect.objectContaining({ name: "Odd" })] });
  // D&D and Pathfinder keep a description as { value }, which is read once however many names are looked for.
  let reads = 0;
  const potion = { name: "Potion", uuid: "potion", type: "consumable", system: { description: { get value() { reads++; return "<p>Regains hit points</p>"; } } } };
  getIndex.mockResolvedValueOnce([potion] as any);
  expect(await call("search_compendiums", { query: ["hit points", "regains", "object"], inText: true })).toMatchObject({
    searches: [{ results: [{ name: "Potion", text: "Regains hit points" }] }, { total: 1 }, { total: 0 }],
  });
  expect(reads).toBeLessThan(4);
  // Several names are looked for in one go, each with its own answer.
  getIndex.mockClear();
  expect(await call("search_compendiums", { query: ["Large Ears", "Brawney"], fields: ["type"] })).toEqual({
    searches: [
      { query: "Large Ears", total: 1, results: [expect.objectContaining({ name: "Large Ears" })] },
      { query: "Brawney", total: 0, results: [], didYouMean: [expect.objectContaining({ name: "Brawny" })] },
    ],
  });
  expect(getIndex).toHaveBeenCalledTimes(1);
  // D&D has the same name for two editions.
  getIndex.mockResolvedValueOnce(["2014", "2024"].map((rules) => ({ name: "Light", uuid: rules, type: "spell", system: { source: { rules } } })) as any);
  expect((await call("search_compendiums", { query: "light" })).results.map((r: any) => r.rules)).toEqual(["2014", "2024"]);
  // Foundry fails on a path below one that it already looks up.
  env.game.packs[0].indexFields = new Set(["name", "system.source"]);
  await call("search_compendiums", { fields: ["system.source.rules", "system.price", "system.price.value", "system.sourceful"] });
  expect(getIndex).toHaveBeenLastCalledWith({ fields: ["system.price", "system.sourceful"] });
  expect(await names({ query: "strong large", inText: true })).toEqual(["Brawny"]);
  expect(await call("search_compendiums", { query: "hide", inText: true, documentName: "JournalEntry" })).toMatchObject({
    total: 3,
    results: [{ name: "Hide" }, { name: "Ambush", text: "Stay low. Hide, prone" }, { name: "Cover", journal: "Combat", text: "Hide behind it" }],
  });
});
