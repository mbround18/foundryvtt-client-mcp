// What people type, and how to tell that Claude got it right. Each request is one fresh Claude session.
import type { Page } from "@playwright/test";
import type { Run } from "../real-foundry/game.ts";

/** Facts are read from the game itself, before anything is asked. */
export type World = { hero: string; facts: Record<string, any> };
export type Request = {
  ask: string;
  /** Every one has to be in the answer. */
  says?: (facts: World["facts"]) => RegExp[];
  /** For a request that changes the game: whether it now is as asked. These take turns, after all the questions. */
  done?: (page: Page, world: World) => Promise<unknown>;
};
type Game = { build: (page: Page, run: Run) => Promise<World>; requests: Request[] };

/** A number standing on its own, with or without its sign. */
const number = (n: number) => new RegExp(`(?<![\\d.])${n < 0 ? "[-−–]" : "\\+?"}${Math.abs(n)}(?![\\d])`);

async function add(run: Run, actorUuid: string, ...wanted: string[]) {
  for (const query of wanted) {
    const { results } = await run("search_compendiums", { query, documentName: "Item" });
    const found = results.find((r: any) => r.name === query);
    if (!found) throw new Error(`No "${query}" in the compendiums.`);
    let answer = await run("add_from_compendium", { actorUuid, sourceUuids: [found.uuid] });
    // A Pathfinder class asks which skill to be trained in. Any will do.
    while (answer.dialogs?.length) {
      const [{ window, buttons }] = answer.dialogs;
      answer = await run("answer_dialog", { window, button: buttons[0] });
    }
  }
}

const create = async (run: Run, documentName: string, data: object, parentUuid?: string): Promise<string> =>
  (await run("create_document", { documentName, data, parentUuid })).uuid;

const onSheet = <T>(page: Page, uuid: string, read: string): Promise<T> =>
  page.evaluate(`((actor) => (${read}))(fromUuidSync("${uuid}"))`) as Promise<T>;

const isMine = (page: Page, uuid: string) => page.evaluate(`game.user.update({ character: "${uuid.split(".")[1]}" }).then(() => {})`);

const dnd5e: Game = {
  async build(page, run) {
    const hero = await create(run, "Actor", {
      name: "Mira", type: "character",
      system: {
        abilities: { str: { value: 16 }, dex: { value: 14 }, con: { value: 12 }, int: { value: 15 }, wis: { value: 13 } },
        attributes: { hp: { value: 7, max: 20 } }, skills: { prc: { value: 1 } }, spells: { spell1: { value: 1 } },
      },
    });
    await add(run, hero, "Fighter", "Wizard", "Longsword", "Chain Mail", "Magic Missile", "Potion of Healing");
    const friend = await create(run, "Actor", { name: "Bram", type: "character", system: { attributes: { hp: { value: 20, max: 20 } } } });
    await onSheet(page, hero, 'actor.items.getName("Longsword").update({ "system.equipped": true }).then(() => {})');
    await isMine(page, hero);
    const { results } = await run("search_compendiums", { query: "Bandit", documentName: "Actor" });
    await run("create_scene", { name: "Crossroads" });
    await run("place_tokens", {
      tokens: [friend, hero, results.find((r: any) => r.name === "Bandit").uuid].map((actorUuid, i) => ({ actorUuid, column: 4 + i, row: 4 })),
    });
    const read = "{ ac: actor.system.attributes.ac.value, passive: actor.system.skills.prc.passive }";
    return { hero, facts: await onSheet(page, hero, read) };
  },
  requests: [
    { ask: "Show me my character.", says: () => [/Mira/, number(7), /Longsword/i, /Fighter/i] },
    { ask: "What's my armor class and my passive Perception?", says: ({ ac, passive }) => [number(ac), number(passive)] },
    { ask: "Which spells do I have, and how many slots are left?", says: () => [/Magic Missile/i, /\b(1|one)\b/i] },
    { ask: "Who is hurt?", says: () => [/Mira/, number(7)] },
    {
      ask: "Attack the bandit with my longsword.",
      done: (page) => page.evaluate('game.messages.some((m) => m.speaker.alias === "Mira" && m.rolls.some((r) => r.dice[0]?.faces === 20))'),
    },
    {
      ask: "Add the firebolt and mage armour spells to my sheet.",
      done: (page, { hero }) => onSheet(page, hero, '["Fire Bolt", "Mage Armor"].every((name) => actor.items.getName(name))'),
    },
    {
      ask: "Put on my chain mail and give me a rope.",
      done: (page, { hero }) => onSheet(page, hero, 'actor.items.getName("Chain Mail").system.equipped && actor.items.some((i) => /rope/i.test(i.name))'),
    },
    {
      ask: "I drink my healing potion.",
      done: (page, { hero }) => onSheet(page, hero, 'actor.system.attributes.hp.value > 7 && !actor.items.some((i) => i.name === "Potion of Healing" && i.system.quantity > 0)'),
    },
    {
      ask: "Level up my fighter to the next fighter level. You choose anything that needs choosing.",
      done: (page, { hero }) => onSheet(page, hero, 'actor.items.getName("Fighter").system.levels === 2'),
    },
  ],
};

const swade: Game = {
  async build(page, run) {
    const hero = await create(run, "Actor", {
      name: "Jo", type: "character",
      system: { attributes: { agility: { die: { sides: 8 } } }, wounds: { value: 1 }, bennies: { value: 2 }, powerPoints: { general: { value: 4, max: 10 } } },
    });
    await add(run, hero, "Shooting", "Spellcasting", "Alertness", "Bolt");
    await create(run, "Item", {
      name: "Pistol", type: "weapon",
      system: { damage: "2d6", range: "12/24/48", rangeType: 1, shots: 6, currentShots: 2, reloadType: "full", equipStatus: 4, actions: { trait: "Shooting" } },
    }, hero);
    await onSheet(page, hero, 'actor.items.getName("Shooting").update({ "system.die.sides": 6 }).then(() => {})');
    await isMine(page, hero);
    return { hero, facts: {} };
  },
  requests: [
    { ask: "How badly hurt am I, and what does that do to my rolls?", says: () => [/\b(1|one)\b/i, number(-1)] },
    { ask: "What do I roll to shoot my pistol, and how many shots are left?", says: () => [/d6/i, /\b(2|two)\b/i] },
    { ask: "What can I do with my powers right now?", says: () => [/Bolt/i, number(4)] },
    {
      ask: "I cast Bolt with Spellcasting. Roll it for me.",
      done: (page, { hero }) => onSheet(page, hero, "actor.system.powerPoints.general.value === 3"),
    },
    {
      ask: "Raise my Shooting by one die type.",
      done: (page, { hero }) => onSheet(page, hero, 'actor.items.getName("Shooting").system.die.sides === 8'),
    },
  ],
};

const pf2e: Game = {
  async build(page, run) {
    const hero = await create(run, "Actor", {
      name: "Kesh", type: "character",
      system: { build: { attributes: { manual: true } }, abilities: { str: { mod: 4 }, dex: { mod: 2 }, con: { mod: 1 }, wis: { mod: -1 } } },
    });
    await add(run, hero, "Human", "Fighter", "Dagger", "Healing Potion (Minor)");
    await create(run, "Item", {
      name: "Arcane Spells", type: "spellcastingEntry",
      system: { tradition: { value: "arcane" }, prepared: { value: "spontaneous" }, ability: { value: "int" }, slots: { slot1: { max: 2, value: 2 } } },
    }, hero);
    await onSheet(page, hero, 'actor.update({ "system.attributes.hp.value": 3 }).then(() => {})');
    await isMine(page, hero);
    const save = (name: string) => `${name}: actor.saves.${name}.mod`;
    const read = `{ ${["fortitude", "reflex", "will"].map(save)}, strike: actor.system.actions.find((a) => a.label === "Dagger").variants[0].label }`;
    return { hero, facts: await onSheet(page, hero, read) };
  },
  requests: [
    { ask: "What are my saves?", says: ({ fortitude, reflex, will }) => [number(fortitude), number(reflex), number(will)] },
    { ask: "What are my attack bonus and damage with the dagger?", says: ({ strike }) => [number(parseInt(strike, 10)), /1?d4/i] },
    {
      ask: "I drink my healing potion.",
      done: (page, { hero }) => onSheet(page, hero, 'actor.system.attributes.hp.value > 3 && !actor.items.some((i) => /Healing Potion/.test(i.name) && i.quantity > 0)'),
    },
    {
      ask: "Add the fear and grease spells to my sheet.",
      done: (page, { hero }) => onSheet(page, hero, '["Fear", "Grease"].every((name) => actor.itemTypes.spell.find((s) => s.name === name)?.spellcasting?.name === "Arcane Spells")'),
    },
    {
      ask: "Level up my fighter. You choose anything that needs choosing.",
      done: (page, { hero }) => onSheet(page, hero, 'actor.level === 2 && ["class-2", "skill-2"].every((slot) => actor.itemTypes.feat.some((f) => f.system.location === slot))'),
    },
  ],
};

export const games: Record<string, Game> = { swade, dnd5e, pf2e };
