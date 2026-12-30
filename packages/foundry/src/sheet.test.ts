// @vitest-environment happy-dom
import { beforeEach, expect, test, vi } from "vitest";
import { tools } from "@foundryvtt-client-mcp/contract";
import { runTool } from "./index.ts";

let env: any;
let docs: any[];
const sheet = (args: any = {}): Promise<any> => runTool(env, "get_character", tools.get_character.input.parse(args), []);

const item = (type: string, name: string, system: any = {}, extra: any = {}) =>
  ({ documentName: "Item", id: name.toLowerCase().replace(/\W/g, ""), type, name, system, isOwner: true, ...extra });

function actor(items: any[], system: any, extra: any = {}) {
  const a = {
    documentName: "Actor", id: "hero", uuid: "Actor.hero", name: "Hero", type: "character", isOwner: true, items, system,
    statuses: new Set<string>(), ...extra,
  };
  docs.push(a);
  return a;
}

function game(system: string, character: any = docs[0]) {
  env.game = {
    ready: true, system: { id: system, title: system }, packs: new Map(), settings: { get: (_scope: string, key: string) => (key === "rulesVersion" ? "modern" : undefined) },
    user: { isGM: false, character }, collections: new Map([["Actor", docs]]),
  };
}

beforeEach(() => {
  docs = [];
  env = {
    foundry: { utils: { fromUuid: async (uuid: string) => docs.find((d) => d.uuid === uuid) ?? null } },
    CONFIG: { DND5E: { skills: { ste: { label: "Stealth" }, prc: { label: "Perception" } } } },
  };
});

const die = (sides: number, modifier = 0) => ({ die: { sides, modifier }, "wild-die": { sides: 6 } });

test("a Savage Worlds sheet has dice, wounds, weapons and powers", async () => {
  actor(
    [
      item("skill", "Shooting", die(8, 1)),
      item("edge", "Quick"),
      item("hindrance", "Heroic", { isMajor: true }),
      item("weapon", "Pistol", { damage: "2d6", range: "12/24/48", ap: 1, shots: 6, currentShots: 2, equipStatus: 4, quantity: 1, actions: { trait: "Shooting" } }),
      item("power", "Bolt", { damage: "2d6", range: "8", pp: 1, duration: "Instant", trapping: "Fire, ice", description: "<p>Hurls @UUID[x.y]{bolts}.</p><p>A raise adds 1d6.</p>" }),
      item("power", "Wall", { pp: 2, description: '<p>Long.</p><section class="secret">hush</section>' + "x".repeat(900) }, { isOwner: false, testUserPermission: () => true }),
      item("gear", "Rope", { quantity: 2, equipStatus: 1 }),
    ],
    {
      attributes: { agility: die(8), vigor: die(6) },
      wounds: { value: 1, max: 3 }, fatigue: { value: 0, max: 2 }, bennies: { value: 2, max: 3 },
      stats: { toughness: { value: 7, armor: 2 }, parry: { value: 5 } }, pace: { ground: 6, fly: null, running: { die: 6 } },
      powerPoints: { general: { value: 4, max: 10 }, faith: { value: 0, max: 0 } }, advances: { value: 2, rank: "Novice" }, details: { currency: 500 },
    },
    { statuses: new Set(["shaken"]) },
  );
  game("swade");
  expect(await sheet()).toEqual({
    uuid: "Actor.hero", name: "Hero", type: "character", owned: true, itemUuids: "Actor.hero.Item.<id>",
    statuses: ["shaken"], effects: [],
    rank: "Novice", advances: 2, wounds: "1/3", fatigue: "0/2", bennies: 2, powerPoints: { general: "4/10" },
    parry: 5, toughness: "7 (2 from armor)", pace: { ground: 6 }, currency: 500,
    attributes: { agility: "d8", vigor: "d6" }, skills: { Shooting: "d8+1" },
    edges: ["Quick"], hindrances: ["Heroic (major)"],
    weapons: [{ id: "pistol", name: "Pistol", skill: "Shooting", damage: "2d6", range: "12/24/48", ap: 1, shots: "2/6", carried: "main hand" }],
    powers: [
      { id: "bolt", name: "Bolt", powerPoints: 1, damage: "2d6", range: "8", duration: "Instant", trappings: "Fire, ice", description: "Hurls bolts. A raise adds 1d6." },
      { id: "wall", name: "Wall", powerPoints: 2, description: `Long. ${"x".repeat(494)}…` },
    ],
    gear: [{ id: "rope", name: "Rope", quantity: 2, carried: "carried" }],
  });
});

test("a D&D sheet has armor class, attacks, slots and prepared spells", async () => {
  actor(
    [
      item("class", "Fighter", { levels: 3, source: { rules: "2014" } }),
      item("weapon", "Longsword", { equipped: true, quantity: 1, uses: { max: "" } }, { labels: { toHit: "+5", reach: "reach 5 ft", damages: [{ label: "1d8 + 3 Slashing" }] } }),
      item("spell", "Light", { level: 0, method: "spell", prepared: 0, source: { rules: "2024" } }),
      item("spell", "Fireball", { level: 3, method: "spell", prepared: 1, classIdentifier: "wizard", source: { rules: "2014" } }, { labels: { range: "150 ft", damages: [{ label: "8d6 Fire" }] } }),
      item("feat", "Second Wind", { uses: { value: 1, max: 2 } }),
      item("consumable", "Potion", { quantity: 2, equipped: false }),
    ],
    {
      abilities: { str: { value: 16, mod: 3, save: { value: 5 } } },
      attributes: {
        hp: { value: 7, max: 20, temp: 3 }, ac: { value: 17 }, init: { total: 2 }, prof: 2, exhaustion: 0, inspiration: true,
        movement: { speeds: { walk: 30, fly: 0, jump: 16 }, units: "ft" }, spell: { attack: 5, dc: 13 }, hd: { value: 2, max: 3 }, death: { success: 0, failure: 0 },
      },
      skills: { ste: { total: 4, value: 1, passive: 14 }, prc: { total: 1, value: 0, passive: 11 } },
      spells: { spell1: { value: 1, max: 2, level: 1 }, spell9: { value: 0, max: 0, level: 9 }, pact: { value: 0 } },
      details: { level: 3 }, currency: { gp: 12, cp: 0 },
    },
    { spellcastingClasses: { wizard: { name: "Wizard" } }, allApplicableEffects: () => [{ name: "Bless", active: true, isTemporary: true }, { name: "Defense", active: true, isTemporary: false }] },
  );
  game("dnd5e");
  expect(await sheet()).toEqual({
    uuid: "Actor.hero", name: "Hero", type: "character", owned: true, itemUuids: "Actor.hero.Item.<id>",
    statuses: [], effects: ["Bless"],
    rules: "2024", level: 3, classes: ["Fighter 3 (2014 rules)"], hp: "7/20", tempHp: 3, armorClass: 17, initiative: "+2", speed: { walk: "30 ft" }, proficiency: "+2",
    inspiration: true, hitDice: "2/3", currency: { gp: 12 },
    abilities: { str: "16 (+3), save +5" }, skills: { Stealth: "+4 proficient", Perception: "+1" }, passivePerception: 11,
    attacks: [{ id: "longsword", name: "Longsword", toHit: "+5", damage: ["1d8 + 3 Slashing"], range: "reach 5 ft", equipped: true }],
    spellcasting: { attack: "+5", saveDc: 13, slots: { "level 1": "1/2" } },
    spells: [
      { id: "light", name: "Light", level: 0 },
      { id: "fireball", name: "Fireball", level: 3, class: "Wizard", rules: "2014", prepared: true, damage: ["8d6 Fire"], range: "150 ft" },
    ],
    features: [{ id: "secondwind", name: "Second Wind", uses: "1/2" }],
    gear: [{ id: "potion", name: "Potion", quantity: 2, equipped: false }],
  });
});

test("a Pathfinder sheet has strikes with their damage, saves and what is left to cast", async () => {
  const heal = item("spell", "Heal", {}, { rank: 1 });
  const damage = vi.fn(async (_options: any) => "1d4 + 1 piercing");
  const entry = {
    id: "divine", name: "Divine", spells: [heal], statistic: { mod: 7, dc: { value: 17 } }, isPrepared: true,
    system: { slots: { slot1: { max: 3, prepared: [{ id: "heal", expended: true }, { id: "heal", expended: false }, { id: null }] }, slot2: { max: 0, prepared: [] } } },
  };
  const oracle = { ...entry, id: "occult", name: "Occult", isPrepared: false, system: { slots: { slot1: { value: 2, max: 3 } } } };
  actor(
    [
      heal, item("spell", "Fear", {}, { rank: 1 }), item("spell", "Raise Dead", {}, { rank: 5, isRitual: true }),
      item("spellcastingEntry", "Divine"), item("spellcastingEntry", "Occult"), item("spellcastingEntry", "Arcane"), item("class", "Cleric"), item("feat", "Toughness"),
      item("weapon", "Dagger", { quantity: 1, equipped: { carryType: "held" } }),
      item("effect", "Cursed", { unidentified: true }), item("effect", "Blessed", {}),
    ],
    {
      abilities: { str: { mod: 1 } }, attributes: { hp: { value: 9, max: 17, temp: 0 }, ac: { value: 15 }, dying: { value: 0, max: 4 }, wounded: { value: 1, max: 3 } },
      saves: { fortitude: { label: "Fortitude", totalModifier: 5, rank: 1 } }, perception: { totalModifier: 7, rank: 2 },
      skills: { stealth: { label: "Stealth", totalModifier: 0, rank: 0 } }, resources: { heroPoints: { value: 1, max: 3 }, focus: { value: 0, max: 0 } },
      movement: { speeds: { land: { value: 25 }, fly: null } }, details: { level: { value: 1 } },
      actions: [{ type: "strike", label: "Dagger", ready: true, item: { id: "dagger", system: { traits: { value: ["agile"] } } }, variants: [{ label: "+5" }, { label: "+1 (MAP -4)" }], damage }],
    },
    { spellcasting: { contents: [entry, oracle, { ...oracle, id: "arcane", name: "Arcane", spells: [] }, { id: "rituals", name: "Rituals", spells: [] }] }, inventory: { coins: { gp: 15, sp: 0 } } },
  );
  game("pf2e");
  const found = await sheet();
  expect(found).toMatchObject({
    level: 1, class: "Cleric", hp: "9/17", armorClass: 15, wounded: 1, heroPoints: "1/3", speed: { land: 25 }, currency: { gp: 15 },
    abilities: { str: "+1" }, saves: { Fortitude: "+5 trained" }, perception: "+7 expert", skills: { Stealth: "+0" },
    effects: ["Blessed"], feats: ["Toughness"],
    strikes: [{ id: "dagger", name: "Dagger", toHit: ["+5", "+1 (MAP -4)"], damage: "1d4 + 1 piercing", ready: true, traits: ["agile"] }],
    spellcasting: [
      { id: "divine", name: "Divine", attack: "+7", saveDc: 17, prepared: { "rank 1": ["Heal (used)", "Heal", "(empty)"] }, spells: [{ id: "heal", name: "Heal", rank: 1 }] },
      { name: "Occult", slots: { "rank 1": "2/3" } },
      { id: "arcane", name: "Arcane", slots: { "rank 1": "2/3" }, spells: [] },
    ],
    spellsWithoutEntry: [{ id: "fear", name: "Fear", rank: 1 }],
    gear: [{ id: "dagger", name: "Dagger", carried: "held" }],
  });
  expect(found).not.toHaveProperty("dying");
  expect(found).not.toHaveProperty("focusPoints");
  // Anything else would roll the damage in front of the whole table.
  expect(damage).toHaveBeenCalledWith({ getFormula: true });
  env.game.user.isGM = true;
  expect((await sheet()).effects).toEqual(["Cursed", "Blessed"]);
});

test("other systems get what every sheet has, and where to find the rest", async () => {
  actor([item("spell", "Hex"), item("spell", "Ward"), item("talent", "Lucky")], {});
  game("other");
  expect(await sheet()).toMatchObject({ name: "Hero", items: { spell: ["Hex", "Ward"], talent: ["Lucky"] }, next: expect.stringContaining("get_document") });
});

test("a half-filled sheet still reads", async () => {
  actor([item("weapon", "Stick"), item("spell", "Hex")], {});
  for (const system of ["swade", "dnd5e", "pf2e"]) {
    game(system);
    expect(await sheet()).toMatchObject({ name: "Hero" });
  }
});

test("whose sheet it is: the one asked for, else the user's own, and never a hidden one", async () => {
  actor([], {});
  const hidden = actor([], {}, { uuid: "Actor.villain", name: "Villain", isOwner: false, testUserPermission: () => false });
  docs.push({ documentName: "Item", uuid: "Item.sword", name: "Sword", isOwner: true });
  game("swade");
  expect(await sheet({ actorUuid: "Actor.hero" })).toMatchObject({ name: "Hero" });
  await expect(sheet({ actorUuid: hidden.uuid })).rejects.toThrow("cannot see it");
  await expect(sheet({ actorUuid: "Item.sword" })).rejects.toThrow("not an actor");
  game("swade", null);
  await expect(sheet()).rejects.toThrow("search_documents");
});
