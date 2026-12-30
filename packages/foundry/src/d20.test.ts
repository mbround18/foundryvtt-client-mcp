// @vitest-environment happy-dom
import { beforeEach, expect, test, vi } from "vitest";
import { tools, type ToolName } from "@foundryvtt-client-mcp/contract";
import { listFeatures, runTool, type History } from "./index.ts";

let env: any;
let actor: any;
let message: any;
let history: History;
const call = (tool: ToolName, args: any = {}): Promise<any> => runTool(env, tool, tools[tool].input.parse(args), history);

class DamageRoll {
  constructor(public total: number, public options: any) {}
}

function dnd5e() {
  const sword = {
    id: "sword", uuid: "Actor.a.Item.sword", name: "Longsword", type: "weapon", getFlag: () => undefined,
    system: {
      quantity: 1, attackModes: [{ value: "oneHanded", label: "One-Handed" }], ammunitionOptions: [],
      activities: [{ id: "hit", type: "attack", name: "Attack", rollAttack: vi.fn(async (): Promise<any> => [{ total: 15, result: "10 + 5", options: { target: 14 } }]) }],
    },
  };
  actor.items = [sword];
  env.game.system = { id: "dnd5e", title: "D&D" };
  env.CONFIG = { DND5E: { abilities: { dex: { label: "Dexterity" } }, skills: { ste: { label: "Stealth" } }, tools: {} }, Dice: { DamageRoll } };
  return sword;
}

beforeEach(() => {
  history = [];
  const source = { _id: "a", system: { attributes: { hp: { value: 10, max: 10 } } }, items: [] as any[], effects: [] as any[] };
  actor = {
    documentName: "Actor", isOwner: true, uuid: "Actor.a", name: "Hero", statuses: new Set(), items: [], effects: [],
    system: source.system, toObject: () => structuredClone(source), rollSkill: vi.fn(async () => [{ total: 12, result: "12", options: {} }]),
    applyDamage: vi.fn(async ([{ value }]: any[]) => void (source.system.attributes.hp.value -= value)),
  };
  message = {
    documentName: "ChatMessage", uuid: "ChatMessage.m", visible: true, isContentVisible: true, system: {},
    rolls: [new DamageRoll(4, { type: "fire", properties: ["mgc"] })],
  };
  env = {
    game: { ready: true, user: { isGM: false, targets: new Set([{ name: "Orc" }]) }, settings: { get: () => "none" }, packs: [], modules: new Map(), system: {} },
    foundry: { utils: { fromUuid: async (u: string) => [actor, message].find((d) => d.uuid === u) } },
    CONFIG: {}, CONST: {}, Hooks: { on: vi.fn(() => 1), off: vi.fn() },
  };
});

test("the tools are offered in D&D 5e and Pathfinder 2e only", async () => {
  for (const [id, features] of [["dnd5e", ["d20-rules", "use-items", "level-up"]], ["pf2e", ["d20-rules", "use-items", "level-up"]], ["swade", ["savage-worlds", "use-items"]]] as const) {
    env.game.system = { id, title: id };
    expect(listFeatures(env)).toEqual(features);
  }
  await expect(call("roll_check", { actorUuid: "Actor.a", check: "Stealth" })).rejects.toThrow("this game uses swade");
});

test("a player learns neither the armor class nor the hit when the game hides them", async () => {
  dnd5e();
  const swing = { actorUuid: "Actor.a", attack: "longsword" };
  const hidden = await call("roll_attack", swing);
  expect(hidden).toMatchObject({ total: 15, target: "Orc", outcome: "The GM decides whether this hits." });
  expect(hidden.armorClass).toBeUndefined();
  env.game.settings.get = () => "hideAC";
  const partly = await call("roll_attack", swing);
  expect(partly).toMatchObject({ outcome: "hit" });
  expect(partly.armorClass).toBeUndefined();
  expect(await call("roll_attack", { ...swing, visibility: "blind" })).toEqual({ rolled: "Longsword attack", result: "Only the GM can see this roll." });
});

test("an attack passes on advantage, labelled modifiers and usage, and names what exists", async () => {
  const sword = dnd5e();
  await call("roll_attack", { actorUuid: "Actor.a", attack: "Longsword", usage: "one-handed", rollTwice: "better", modifiers: [{ label: "Co[v]er", value: -2 }] });
  expect(sword.system.activities[0]!.rollAttack).toHaveBeenCalledWith(
    { advantage: true, attackMode: "oneHanded", rolls: [{ parts: ["@extra0[Cover]"], data: { extra0: -2 }, options: {} }] },
    { configure: false }, { rollMode: "public" },
  );
  await expect(call("roll_attack", { actorUuid: "Actor.a", attack: "Bow" })).rejects.toThrow("Choose from: Longsword");
  await expect(call("roll_attack", { actorUuid: "Actor.a", attack: "Longsword", usage: "thrown" })).rejects.toThrow("oneHanded, Attack");
  sword.system.activities[0]!.rollAttack.mockResolvedValue(null);
  await expect(call("roll_attack", { actorUuid: "Actor.a", attack: "Longsword" })).rejects.toThrow("stopped the roll");
});

test("ammunition that has run out is not used", async () => {
  const bow: any = dnd5e();
  bow.system.ammunitionOptions = [{ value: "old", disabled: true, item: { name: "Old" } }, { value: "new", disabled: false, item: { name: "New" } }];
  bow.getFlag = () => "old";
  expect(await call("roll_attack", { actorUuid: "Actor.a", attack: "Longsword" })).toMatchObject({ ammunition: "New" });
  bow.system.ammunitionOptions.pop();
  await expect(call("roll_attack", { actorUuid: "Actor.a", attack: "Longsword" })).rejects.toThrow("no ammunition left");
});

test("damage is applied by the game, can be undone, and only to actors the user owns", async () => {
  dnd5e();
  const hit = { targetUuid: "Actor.a", messageUuid: "ChatMessage.m", portion: "half" };
  expect(await call("apply_rolled_damage", hit)).toMatchObject({ before: { value: 10 }, after: { value: 6 } });
  expect(actor.applyDamage).toHaveBeenCalledWith(
    [{ value: 4, type: "fire", properties: new Set(["mgc"]) }], { multiplier: 0.5, isDelta: true, originatingMessage: message },
  );
  expect(history).toHaveLength(1);
  message.rolls = [];
  await expect(call("apply_rolled_damage", hit)).rejects.toThrow("not a damage roll");
  message.visible = false;
  await expect(call("apply_rolled_damage", hit)).rejects.toThrow();
  actor.isOwner = false;
  await expect(call("apply_rolled_damage", hit)).rejects.toThrow();
  expect(history).toHaveLength(1);
});

test("Pathfinder takes the named strike and variant, and hides results the GM keeps back", async () => {
  env.game.system = { id: "pf2e", title: "Pathfinder" };
  env.game.pf2e = { settings: { metagame: { results: false } }, Modifier: class { constructor(o: any) { Object.assign(this, o); } } };
  env.game.user.settings = { showCheckDialogs: true };
  const roll = vi.fn(async () => ({ total: 20, result: "20", degreeOfSuccess: 2 }));
  const thrown = { item: { isThrown: true }, label: "Dagger", ready: true, variants: [{}, { roll }, {}] };
  actor.system.actions = [{ type: "strike", slug: "dagger", label: "Dagger", ready: true, item: { id: "d" }, altUsages: [thrown] }];
  actor.itemTypes = { spell: [] };
  const args = { actorUuid: "Actor.a", attack: "dagger", usage: "thrown", attackNumber: 2, rollTwice: "worse", modifiers: [{ label: "Aid", value: 1 }] };
  expect(await call("roll_attack", args)).toMatchObject({ total: 20, target: "Orc", outcome: "The GM decides whether this hits." });
  expect(roll).toHaveBeenCalledWith({ event: expect.objectContaining({ shiftKey: true }), rollTwice: "keep-lower", modifiers: [{ label: "Aid", modifier: 1 }] });
  expect(env.Hooks.off).toHaveBeenCalledTimes(2);
  await expect(call("roll_attack", { ...args, modifiers: [{ label: "Bless", value: "1d4" }] })).rejects.toThrow("whole numbers");
  await expect(call("roll_attack", { ...args, usage: "ranged" })).rejects.toThrow("no ranged attack");
});

/** A level 1 spell on a hero with one level 1 slot, one level 2 slot and no level 3 slots left. */
function spell(activity: any) {
  dnd5e();
  const item: any = { id: "s", uuid: "Actor.a.Item.s", name: "Orb", type: "spell", getFlag: () => undefined, system: { level: 1, method: "spell" } };
  const cast = { id: "cast", name: "Cast", item, requiresSpellSlot: true, consumption: { spellSlot: true }, ...activity };
  cast.use = vi.fn(async () => ({ message }));
  item.system.activities = new Map([["cast", cast]]);
  item.system.activities[Symbol.iterator] = () => [cast][Symbol.iterator]();
  item.clone = vi.fn(() => item);
  item.scaledClone = vi.fn(() => item);
  actor.items.push(item);
  actor.system.spells = { spell1: { value: 1, max: 4, level: 1 }, spell2: { value: 1, max: 2, level: 2 }, spell3: { value: 0, max: 1, level: 3 } };
  env.CONFIG.DND5E.spellcasting = { spell: { getSpellSlotKey: (n: number) => `spell${n}` } };
  env.CONFIG.DND5E.damageTypes = { acid: { label: "Acid" }, cold: { label: "Cold" } };
  return { item, cast };
}

test("a spell takes a slot it fits, and nothing is cast without one", async () => {
  const { cast } = spell({ type: "utility" });
  const at = (level?: number) => call("cast_spell", { actorUuid: "Actor.a", spell: "orb", level });
  expect(await at()).toMatchObject({ cast: "Orb", level: 1, messageUuid: "ChatMessage.m" });
  expect(await at(2)).toMatchObject({ level: 2 });
  expect(cast.use.mock.calls.map(([usage]: any[]) => usage.spell.slot)).toEqual(["spell1", "spell2"]);
  await expect(at(3)).rejects.toThrow("no level 3 slot left for Orb. Nothing was cast. Slots left: level 1: 1 of 4, level 2: 1 of 2, level 3: 0 of 1");
  actor.items.at(-1).system.level = 2;
  await expect(at(1)).rejects.toThrow("can't be cast at level 1");
  // A free casting needs no slot, even with none left.
  cast.type = "forward";
  actor.items.at(-1).system.level = 3;
  expect(await at()).toMatchObject({ level: 3 });
  expect(cast.use.mock.calls.pop()[0]).not.toHaveProperty("spell");
  cast.type = "utility";
  actor.items.at(-1).system.level = 2;
  cast.requiresSpellSlot = false;
  await expect(at(3)).rejects.toThrow("takes no spell slot");
  await expect(call("cast_spell", { actorUuid: "Actor.a", spell: "Longsword" })).rejects.toThrow("is not a spell");
  expect(cast.use).toHaveBeenCalledTimes(2);
});

test("damage takes the level and type asked for, and names the types there are", async () => {
  const { item, cast } = spell({ type: "attack", damage: { parts: [{}] } });
  cast.getDamageConfig = () => ({ rolls: [{ options: { types: ["acid", "cold"] } }] });
  cast.rollDamage = vi.fn(async () => [{ result: "9", total: 9, options: { type: "cold" }, parent: message }]);
  const orb = { actorUuid: "Actor.a", attack: "Orb", level: 3 };
  expect(await call("roll_attack_damage", { ...orb, damageType: "Cold" })).toMatchObject({ total: 9, parts: [{ type: "cold" }] });
  expect(item.scaledClone).toHaveBeenCalledWith(2);
  expect(item.clone).toHaveBeenCalledWith({ "flags.dnd5e.last": { cast: { damageType: { 0: "cold" } } } }, { keepId: true });
  await expect(call("roll_attack_damage", { ...orb, damageType: "fire" })).rejects.toThrow("Choose from: acid, cold");
});

test("a spell without the roll asked for says so, and gives its save", async () => {
  const { cast } = spell({ type: "save", damage: { parts: [] }, save: { dc: { value: 15 }, ability: new Set(["wis"]) } });
  await expect(call("roll_attack", { actorUuid: "Actor.a", attack: "Orb" })).rejects.toThrow("Orb has no attack roll");
  expect(await call("roll_attack_damage", { actorUuid: "Actor.a", attack: "Orb" })).toMatchObject({ savingThrow: { dc: 15, abilities: ["wis"] } });
  cast.type = "utility";
  await expect(call("roll_attack_damage", { actorUuid: "Actor.a", attack: "Orb" })).rejects.toThrow("Orb rolls no damage or healing");
});

/** The last of the hero's potions. Using it takes it off the sheet, as the systems do. */
function potion(system: object) {
  const item: any = { id: "p", uuid: "Actor.a.Item.p", name: "Potion", type: "consumable", system: { quantity: 1, description: { value: "<p>Heals.</p>" }, ...system } };
  item.gone = () => (actor.items = Object.assign([], { get: () => undefined }));
  actor.items = Object.assign([item], { get: () => item });
  actor.itemTypes = { consumable: [item] };
  return item;
}

test("drinking the last D&D potion rolls its healing, though it is off the sheet by then", async () => {
  dnd5e();
  const item = potion({ identified: true, uses: { max: 1, value: 1 } });
  const drink: any = { id: "d", type: "heal", name: "Drink", item, consumption: { targets: [{ type: "itemUses", target: "" }] } };
  drink.use = vi.fn(async () => (item.gone(), { message }));
  drink.rollDamage = vi.fn(async () => (expect(drink.use).toHaveBeenCalled(), [{ total: 7, result: "5 + 2", options: { type: "healing" }, parent: { uuid: "ChatMessage.r" } }]));
  item.system.activities = [drink];
  const args = { actorUuid: "Actor.a", item: "potion" };
  expect(await call("use_item", args)).toMatchObject({
    used: "Potion", left: { quantity: 0 }, description: "Heals.", rolled: { total: 7, messageUuid: "ChatMessage.r" }, messageUuid: "ChatMessage.m",
  });
  await expect(call("use_item", args)).rejects.toThrow('no such "potion"');
  actor.items = Object.assign([item], { get: () => item });
  drink.rollDamage.mockResolvedValueOnce(null);
  expect(await call("use_item", args)).toMatchObject({ used: "Potion", notRolled: expect.stringContaining("Don't use another") });
  actor.items = Object.assign([item], { get: () => item });
  drink.rollDamage.mockRejectedValueOnce(new Error("Unresolved term"));
  expect(await call("use_item", args)).toMatchObject({ used: "Potion", notRolled: expect.stringMatching(/Unresolved term.*Don't use another/) });

  actor.items = [item];
  item.system.uses.value = 0;
  await expect(call("use_item", args)).rejects.toThrow("Nothing was used");
  item.system.uses.value = 1;
  drink.type = "summon";
  await expect(call("use_item", args)).rejects.toThrow("from the sheet");
  expect(drink.use).toHaveBeenCalledTimes(3);
});

test("an unidentified item is used without telling what it is", async () => {
  dnd5e();
  const item = potion({ identified: false });
  item.system.activities = [{ id: "d", type: "utility", name: "Drink", item, use: async () => ({ message }) }];
  message.getAssociatedActivity = () => ({ type: "utility", getApplicableEffects: async () => [{ name: "Poisoned" }] });
  const used = await call("use_item", { actorUuid: "Actor.a", item: "p" });
  expect(used).toMatchObject({ used: "Potion" });
  expect(used).not.toHaveProperty("description");
  expect(used).not.toHaveProperty("effects");
});

test("Pathfinder's own chat message is waited for, and items holding a spell are left to the user", async () => {
  env.game.system = { id: "pf2e", title: "Pathfinder" };
  env.game.user.id = "me";
  const hooks: Record<string, any> = {};
  env.Hooks.on = (name: string, listener: any) => (hooks[name] = listener);
  const item = potion({ uses: { max: 1, value: 1 } });
  Object.assign(message, { applyMode: vi.fn(), flags: { pf2e: { origin: { uuid: item.uuid } } }, rolls: [{ total: 6, result: "6", instances: [{ type: "healing", total: 6 }] }] });
  item.consume = vi.fn(async () => {
    item.gone();
    setTimeout(() => (hooks.preCreateChatMessage(message), hooks.createChatMessage(message, {}, "me")), 20);
  });
  const args = { actorUuid: "Actor.a", item: "Potion" };
  expect(await call("use_item", args)).toMatchObject({ rolled: { total: 6, messageUuid: "ChatMessage.m" }, left: { quantity: 0 } });
  item.system.spell = {};
  await expect(call("use_item", args)).rejects.toThrow("holds a spell");
  item.system = { quantity: 0 };
  await expect(call("use_item", args)).rejects.toThrow("no Potion left");
  expect(item.consume).toHaveBeenCalledTimes(1);
});

test("Savage Worlds says so when it used nothing up", async () => {
  env.game.system = { id: "swade", title: "Savage Worlds" };
  const item = potion({ quantity: 2, description: "<p>Heals a wound.</p>", charges: { default: { value: 1, max: 1 } } });
  item.consume = vi.fn(async () => void item.system.quantity--);
  const args = { actorUuid: "Actor.a", item: "Potion" };
  expect(await call("use_item", args)).toMatchObject({ used: "Potion", left: { quantity: 1, uses: 1 }, description: "Heals a wound." });
  item.consume = async () => {};
  await expect(call("use_item", args)).rejects.toThrow("did not use up");
  env.game.system = { id: "dsa5", title: "The Dark Eye" };
  await expect(call("use_item", args)).rejects.toThrow("The Dark Eye");
});
