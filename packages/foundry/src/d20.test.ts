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
  for (const [id, features] of [["dnd5e", ["d20-rules"]], ["pf2e", ["d20-rules"]], ["swade", []]] as const) {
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
