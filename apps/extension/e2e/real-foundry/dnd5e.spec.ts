import { expect, test, type Run } from "./game.ts";

/** Copies entries from the system's own compendiums. */
async function add(run: Run, actorUuid: string, ...names: string[]) {
  for (const query of names) {
    const { results } = await run("search_compendiums", { query, documentName: "Item" });
    const found = results.find((r: any) => r.name === query);
    if (!found) throw new Error(`${query}: ${JSON.stringify(results)}`);
    await run("add_from_compendium", { actorUuid, sourceUuids: [found.uuid] });
  }
}

const hitPoints = async (run: Run, uuid: string) =>
  (await run("get_document", { uuid, paths: ["system.attributes.hp.value"] })).data["system.attributes.hp.value"];

test("a fight with the sheet's own attacks, damage and saves", async ({ page, run }) => {
  const hero = await run("create_document", {
    documentName: "Actor",
    data: {
      name: "Hero", type: "character",
      system: {
        abilities: { str: { value: 16 }, dex: { value: 14, proficient: 1 }, wis: { value: 14 } },
        attributes: { hp: { value: 20, max: 20 }, spellcasting: "wis" },
        skills: { ste: { value: 1 } },
      },
    },
  });
  await add(run, hero.uuid, "Longsword", "Longbow", "Arrows", "Fireball", "Cure Wounds");
  await run("create_scene", { name: "Arena" });
  const { results } = await run("search_compendiums", { query: "Bandit", documentName: "Actor" });
  const bandit = results.find((r: any) => r.name === "Bandit");
  const { placed } = await run("place_tokens", { tokens: [{ actorUuid: hero.uuid, column: 4, row: 4 }, { actorUuid: bandit.uuid, column: 5, row: 4 }] });
  const [heroToken, banditToken] = placed.map((t: any) => t.uuid);
  const banditActor = (await run("list_tokens")).find((t: any) => t.uuid === banditToken).actorUuid;
  await run("update_document", { uuid: banditActor, changes: { "system.attributes.hp.max": 200, "system.attributes.hp.value": 100 } });
  await run("target_tokens", { tokenUuids: [banditToken] });

  // Strength 16 and proficiency make +5, and the modifier must land on the right side of the sum.
  const swing = await run("roll_attack", { actorUuid: hero.uuid, attack: "longsword", modifiers: [{ label: "Cover [half]", value: -2 }] });
  expect(swing).toMatchObject({ rolled: "Longsword attack", target: "Bandit", armorClass: 12, outcome: expect.stringMatching(/hit|miss/) });
  const die = await page.evaluate("game.messages.contents.at(-1).rolls[0].dice[0].total") as number;
  expect(swing.total - die).toBeGreaterThanOrEqual(1);
  expect(swing.total - die).toBeLessThanOrEqual(3);
  await run("roll_attack", { actorUuid: hero.uuid, attack: "Longsword", usage: "twoHanded", rollTwice: "better" });
  expect(await page.evaluate("game.messages.contents.at(-1).rolls[0].formula")).toContain("2d20adv");
  // The two-handed grip is remembered, and a critical hit doubles its d10.
  const damage = await run("roll_attack_damage", { actorUuid: hero.uuid, attack: "Longsword", critical: true });
  expect(await page.evaluate("game.messages.contents.at(-1).rolls[0].formula")).toContain("2d10");
  expect(damage.parts).toEqual([{ type: "slashing", total: damage.total }]);

  const hit = await run("apply_rolled_damage", { targetUuid: banditToken, messageUuid: damage.messageUuid });
  expect(hit).toMatchObject({ before: { value: 100 }, after: { value: 100 - damage.total } });
  await run("undo_last_change");
  expect(await hitPoints(run, banditActor)).toBe(100);
  await run("update_document", { uuid: banditActor, changes: { "system.traits.dr.value": ["slashing"] } });
  const resisted = await run("apply_rolled_damage", { targetUuid: banditToken, messageUuid: damage.messageUuid });
  expect(resisted.after.value).toBe(100 - Math.floor(damage.total / 2));

  // Spells: saves, half damage, and healing that heals.
  const fire = await run("roll_attack_damage", { actorUuid: hero.uuid, attack: "Fireball" });
  expect(fire).toMatchObject({ savingThrow: { dc: expect.any(Number), abilities: ["dex"], onSave: "half" }, parts: [{ type: "fire" }] });
  const before = await hitPoints(run, banditActor);
  await run("apply_rolled_damage", { targetUuid: banditToken, messageUuid: fire.messageUuid, portion: "half" });
  expect(await hitPoints(run, banditActor)).toBe(before - Math.floor(fire.total / 2));
  const cure = await run("roll_attack_damage", { actorUuid: hero.uuid, attack: "Cure Wounds" });
  await run("update_document", { uuid: hero.uuid, changes: { "system.attributes.hp.value": 1 } });
  expect((await run("apply_rolled_damage", { targetUuid: heroToken, messageUuid: cure.messageUuid })).after.value).toBe(Math.min(20, 1 + cure.total));

  // A bow uses up arrows, and won't fire without them.
  const { items } = await page.evaluate(`(() => ({ items: fromUuidSync("${hero.uuid}").items.map((i) => ({ name: i.name, uuid: i.uuid, quantity: i.system.quantity })) }))()`) as any;
  const arrows = items.find((i: any) => i.name.startsWith("Arrow"));
  await run("update_document", { uuid: arrows.uuid, changes: { "system.quantity": 1 } });
  expect(await run("roll_attack", { actorUuid: hero.uuid, attack: "Longbow" })).toMatchObject({ ammunition: arrows.name });
  await expect(run("roll_attack", { actorUuid: hero.uuid, attack: "Longbow" })).rejects.toThrow(/no ammunition/);
  await expect(run("roll_attack", { actorUuid: hero.uuid, attack: "Trident" })).rejects.toThrow(/Longsword/);
});

test("spells take slots, scale, and leave their effects", async ({ page, run }) => {
  const caster = await run("create_document", {
    documentName: "Actor",
    data: {
      name: "Caster", type: "character",
      system: {
        abilities: { wis: { value: 16 } }, attributes: { hp: { value: 20, max: 20 }, spellcasting: "wis" },
        spells: { spell1: { override: 4, value: 4 }, spell2: { override: 1, value: 1 }, spell3: { override: 1, value: 0 } },
      },
    },
  });
  const friend = await run("create_document", { documentName: "Actor", data: { name: "Friend", type: "character" } });
  await add(run, caster.uuid, "Bless", "Command", "Chromatic Orb", "Fireball", "Fly", "Hold Person", "Fire Bolt");
  const cast = (spell: string, more = {}) => run("cast_spell", { actorUuid: caster.uuid, spell, ...more });
  const slots = (n: number) => page.evaluate(`fromUuidSync("${caster.uuid}").system.spells.spell${n}.value`);
  const effects = (uuid: string) => page.evaluate(`fromUuidSync("${uuid}").effects.map((e) => e.name)`);

  // Bless lands on a friend, tied to concentration, which the next such spell ends.
  const bless = await cast("Bless");
  expect(bless).toMatchObject({ level: 1, slotsLeft: 3, concentrating: true, effects: ["Bless"] });
  await run("apply_spell_effect", { targetUuid: friend.uuid, messageUuid: bless.messageUuid });
  expect(await effects(friend.uuid)).toEqual(["Bless"]);
  await expect(cast("Fly")).rejects.toThrow(/level 3: 0 of 1/);
  const hold = await cast("Hold Person", { visibility: "gm" });
  expect(hold).toMatchObject({ level: 2, slotsLeft: 0, savingThrow: { dc: expect.any(Number), abilities: ["wis"] }, ended: expect.stringContaining("Bless") });
  expect(await page.evaluate("game.messages.contents.at(-1).whisper.length")).toBeGreaterThan(0);
  expect(await effects(friend.uuid)).toEqual([]);

  // Undo gives back the slot, the concentration and the blessing that went with it.
  await run("undo_last_change");
  expect(await slots(2)).toBe(1);
  expect(await effects(friend.uuid)).toEqual(["Bless"]);
  expect(await effects(caster.uuid)).toEqual([expect.stringContaining("Bless")]);

  // A feat's free casting works with no slots left, and only once.
  const { id, uuid } = await page.evaluate(`(({ id, uuid }) => ({ id, uuid }))(fromUuidSync("${caster.uuid}").items.getName("Fireball"))`) as any;
  const main = await page.evaluate(`fromUuidSync("${caster.uuid}").items.get("${id}").system.activities.contents[0].id`);
  await run("update_document", {
    uuid,
    changes: {
      "system.uses": { max: "1", spent: 0 },
      "system.activities.freecasting00000": {
        _id: "freecasting00000", type: "forward", name: "Free casting", activity: { id: main },
        consumption: { targets: [{ type: "itemUses", target: "", value: "1" }] },
      },
    },
  });
  expect(await cast("Fireball", { usage: "Free casting" })).toMatchObject({ level: 3, usesLeft: 0, savingThrow: { abilities: ["dex"] } });
  await expect(cast("Fireball", { usage: "Free casting" })).rejects.toThrow();

  expect(await cast("Fire Bolt")).toMatchObject({ level: 0 });
  expect(await cast("Command", { level: 2 })).toMatchObject({ level: 2, savingThrow: { abilities: ["wis"] } });
  expect(await slots(1)).toBe(3);
  expect(await run("roll_attack_damage", { actorUuid: caster.uuid, attack: "Command" })).toMatchObject({ savingThrow: { dc: expect.any(Number) } });
  const orb = await run("roll_attack_damage", { actorUuid: caster.uuid, attack: "Chromatic Orb", level: 3, damageType: "cold" });
  expect(orb.parts).toEqual([{ type: "cold", total: orb.total }]);
  const formula = await page.evaluate("game.messages.contents.at(-1).rolls[0].formula");
  expect(formula).toContain("5d8");
  await expect(run("roll_attack_damage", { actorUuid: caster.uuid, attack: "Chromatic Orb", damageType: "radiant" })).rejects.toThrow(/acid.*cold/);
  await expect(run("roll_attack", { actorUuid: caster.uuid, attack: "Fireball" })).rejects.toThrow(/Fireball has no attack roll/);
  await expect(run("roll_attack_damage", { actorUuid: caster.uuid, attack: "Fly" })).rejects.toThrow(/Fly rolls no damage/);
});

test("a new spell says which class it went to", async ({ run }) => {
  const { uuid } = await run("create_document", { documentName: "Actor", data: { name: "Scholar", type: "character" } });
  const learn = async (name: string) => {
    const { results } = await run("search_compendiums", { query: name, documentName: "Item" });
    return (await run("add_from_compendium", { actorUuid: uuid, sourceUuids: [results.find((r: any) => r.name === name).uuid] })).added[0];
  };
  const filed = async (spell: any) => (await run("get_document", { uuid: spell.uuid, paths: ["system.sourceItem"] })).data["system.sourceItem"];
  await learn("Fighter");
  expect(await learn("Fire Bolt")).not.toHaveProperty("class");
  await learn("Wizard");
  const armor = await learn("Mage Armor");
  expect(armor).toMatchObject({ class: "Wizard" });
  expect(await filed(armor)).toBe("class:wizard");

  // One search for several names, and both editions of each can be told apart from the sheet's.
  const { searches } = await run("search_compendiums", { query: ["Fire Bolt", "Mage Armor"], documentName: "Item", type: "spell" });
  expect(searches.map((s: any) => [s.query, s.results[0].name])).toEqual([["Fire Bolt", "Fire Bolt"], ["Mage Armor", "Mage Armor"]]);
  expect(new Set(searches[0].results.map((r: any) => r.rules))).toEqual(new Set(["2014", "2024"]));
  const sheet = await run("get_character", { actorUuid: uuid });
  expect(sheet.rules).toBe("2024");
  expect(sheet.spells.find((s: any) => s.name === "Mage Armor")).toMatchObject({ class: "Wizard" });

  // Both classes have Light, so someone has to choose.
  await learn("Cleric");
  const light = await learn("Light");
  expect(light).toMatchObject({ class: null, next: expect.stringMatching(/class:wizard.*class:cleric|class:cleric.*class:wizard/) });
  expect(await filed(light)).toBeFalsy();
});

test("checks, saves and death saves", async ({ page, run }) => {
  const { uuid } = await run("create_document", {
    documentName: "Actor",
    data: { name: "Faller", type: "character", system: { abilities: { dex: { value: 14 } }, attributes: { hp: { value: 10, max: 10 } } } },
  });
  expect(await run("roll_check", { actorUuid: uuid, check: "stealth", dc: 1 })).toMatchObject({ rolled: "Stealth check", outcome: "success" });
  expect(await run("roll_check", { actorUuid: uuid, check: "dex" })).toMatchObject({ rolled: "Dexterity check" });
  expect(await run("roll_check", { actorUuid: uuid, check: "Thieves' Tools" })).toMatchObject({ rolled: "Thieves' Tools check" });
  const save = await run("roll_check", { actorUuid: uuid, kind: "save", check: "Dexterity", dc: 40, modifiers: [{ label: "Bless", value: "1d4" }], visibility: "gm" });
  expect(save).toMatchObject({ rolled: "Dexterity saving throw", outcome: "failure" });
  expect(await page.evaluate("game.messages.contents.at(-1).whisper.length")).toBeGreaterThan(0);

  await expect(run("roll_check", { actorUuid: uuid, kind: "death_save" })).rejects.toThrow(/not at 0/);
  await run("update_document", { uuid, changes: { "system.attributes.hp.value": 0 } });
  const death = await run("roll_check", { actorUuid: uuid, kind: "death_save", modifiers: [{ label: "Test", value: 9 }] });
  expect(death.successes + death.failures + death.hitPoints).toBeGreaterThan(0);
});

test("the roll window can be filled in and answered", async ({ page, run }) => {
  const { uuid } = await run("create_document", { documentName: "Actor", data: { name: "Asked", type: "character" } });
  await page.evaluate(`void fromUuidSync("${uuid}").rollAbilityCheck({ ability: "str" })`);
  await page.waitForSelector("dialog.roll-configuration, .roll-configuration");
  // A new world also shows the system's own welcome window.
  const { dialogs } = await run("list_dialogs");
  const ask = dialogs.find((d: any) => d.title === "Strength Ability Check");
  expect(ask).toMatchObject({ fields: [{ label: "Situational Bonus?" }, { label: "Roll Mode" }], buttons: ["Advantage", "Normal", "Disadvantage"] });
  const answer = await run("answer_dialog", { window: ask.window, fields: { "Situational Bonus?": "7" }, button: "Advantage" });
  expect(answer.stillOpen).toBeUndefined();
  expect(await page.evaluate("game.messages.contents.at(-1).rolls[0].formula")).toMatch(/2d20.*7/);
});

test("the last potion leaves the sheet and still heals, and undo brings it back", async ({ page, run }) => {
  const { uuid } = await run("create_document", {
    documentName: "Actor", data: { name: "Drinker", type: "character", system: { attributes: { hp: { value: 1, max: 30 } } } },
  });
  await add(run, uuid, "Potion of Healing", "Longsword");
  const potions = () => page.evaluate(`fromUuidSync("${uuid}").items.filter((i) => i.name === "Potion of Healing").reduce((n, i) => n + i.system.quantity, 0)`);
  const item = await page.evaluate(`fromUuidSync("${uuid}").items.getName("Potion of Healing").uuid`);
  await run("update_document", { uuid: item, changes: { "system.quantity": 2 } });

  const first = await run("use_item", { actorUuid: uuid, item: "Potion of Healing" });
  expect(first).toMatchObject({ used: "Potion of Healing", left: { quantity: 1 }, rolled: { parts: [{ type: "healing" }] } });
  expect(await hitPoints(run, uuid)).toBe(1);
  const last = await run("use_item", { actorUuid: uuid, item: "potion of healing" });
  expect(last).toMatchObject({ left: { quantity: 0 }, rolled: { total: expect.any(Number), messageUuid: expect.any(String) } });
  expect(await potions()).toBe(0);
  await run("apply_rolled_damage", { targetUuid: uuid, messageUuid: last.rolled.messageUuid });
  expect(await hitPoints(run, uuid)).toBe(1 + last.rolled.total);
  await expect(run("use_item", { actorUuid: uuid, item: "Potion of Healing" })).rejects.toThrow(/no such/);
  await expect(run("use_item", { actorUuid: uuid, item: "Longsword" })).rejects.toThrow(/roll_attack/);

  await run("undo_last_change");
  await run("undo_last_change");
  expect(await hitPoints(run, uuid)).toBe(1);
  expect(await potions()).toBe(1);
});

/** Answers open choices with the first options that fit, the way someone would who leaves it all to Claude. */
async function levelUp(run: Run, args: { actorUuid: string; class?: string; hitPoints?: string }, wanted: Record<string, string[]> = {}) {
  const choices: Record<string, string[]> = {};
  for (let tries = 0; tries < 6; tries++) {
    const answer = await run("level_up", { ...args, choices });
    if (answer.saved) return answer;
    for (const { choice, choose, options, problem } of answer.needs) {
      if (problem) throw new Error(`${choice}: ${problem}`);
      const names = options.map((o: any) => o.uuid ?? o);
      choices[choice] = wanted[choice] ?? names.slice(0, typeof choose === "number" ? choose : 1);
    }
  }
  throw new Error("There were always more choices.");
}

const character = (run: Run, name: string, hp: object = {}) =>
  run("create_document", {
    documentName: "Actor",
    data: { name, type: "character", system: { abilities: { str: { value: 16 }, dex: { value: 10 }, con: { value: 14 } }, attributes: { hp } } },
  });

test("a character takes a first class, levels, a subclass and a second class", async ({ page, run }) => {
  test.setTimeout(180_000);
  const { uuid: actorUuid } = await character(run, "Climber");
  const sheet = () =>
    page.evaluate(`(() => {
      const actor = fromUuidSync("${actorUuid}");
      return {
        classes: Object.fromEntries(actor.items.filter(i => i.type === "class").map(i => [i.name, i.system.levels])),
        subclasses: actor.items.filter(i => i.type === "subclass").map(i => i.name),
        items: actor.items.size, level: actor.system.details.level, max: actor.system.attributes.hp.max,
        str: actor.system.abilities.str.value, windows: foundry.applications.instances.values().filter(a => /advancement/i.test(a.constructor.name)).toArray().length,
      };
    })()`) as Promise<any>;

  const open = await run("level_up", { actorUuid, class: "Fighter" });
  expect(open).toMatchObject({ saved: false, class: "Fighter", newClass: true });
  expect(open.needs.length).toBeGreaterThan(0);
  expect(await sheet()).toMatchObject({ classes: {}, items: 0, level: 0, windows: 0 });

  // The first level gives the whole hit die: 10 and 2 for Constitution.
  const first = await levelUp(run, { actorUuid, class: "Fighter" });
  expect(first).toMatchObject({ saved: true, newClass: true, classLevel: 1, characterLevel: 1, hitPoints: { after: { max: 12 } } });
  expect(first.gained.map((i: any) => i.name)).toContain("Second Wind");

  const second = await levelUp(run, { actorUuid });
  expect(second).toMatchObject({ classLevel: 2, hitPoints: { after: { value: 20, max: 20 } } });
  expect(second.gained.map((i: any) => i.name)).toEqual(expect.arrayContaining([expect.stringContaining("Action Surge")]));

  const third = await levelUp(run, { actorUuid, hitPoints: "roll" }, { "Fighter: Subclass": ["Champion"] });
  expect(third.hitPoints.after.max).toBeGreaterThanOrEqual(23);
  expect(third.hitPoints.after.max).toBeLessThanOrEqual(32);
  expect(await sheet()).toMatchObject({ classes: { Fighter: 3 }, subclasses: ["Champion"], level: 3, windows: 0 });

  const asi = "Fighter: Ability Score Improvement";
  await levelUp(run, { actorUuid }, { [asi]: ["Strength", "Strength"] });
  const before = await sheet();
  expect(before).toMatchObject({ classes: { Fighter: 4 }, str: 18 });

  const multi = await levelUp(run, { actorUuid, class: "Rogue" });
  expect(multi).toMatchObject({ newClass: true, classLevel: 1, characterLevel: 5 });
  expect(String(multi.notes)).toMatch(/Rogue.*Dexterity.*13/);
  expect(await sheet()).toMatchObject({ classes: { Fighter: 4, Rogue: 1 }, level: 5, windows: 0 });

  // Undo takes the class away, along with all that came with it.
  await run("undo_last_change");
  expect(await sheet()).toEqual(before);
});

test("a level raises a hit point maximum typed in by hand, and undo lowers it", async ({ page, run }) => {
  test.setTimeout(120_000);
  const { uuid: actorUuid } = await character(run, "Typed", { value: 12, max: 12 });
  await levelUp(run, { actorUuid, class: "Wizard" });
  const hp = () => page.evaluate(`(({ value, max }) => ({ value, max }))(fromUuidSync("${actorUuid}").system.attributes.hp)`) as Promise<any>;
  const before = await hp();
  const result = await levelUp(run, { actorUuid });
  // Average of a d6 is 4, and 2 for Constitution.
  expect(await hp()).toEqual({ value: before.value + 6, max: before.max + 6 });
  expect(String(result.notes)).toMatch(/by hand/);
  expect(String(result.notes)).toMatch(/spells/);
  await run("undo_last_change");
  expect(await hp()).toEqual(before);
});
