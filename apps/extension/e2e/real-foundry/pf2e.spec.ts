import { expect, levelUp, test, type Run } from "./game.ts";

async function find(run: Run, documentName: string, query: string) {
  const { results } = await run("search_compendiums", { query, documentName });
  const found = results.find((r: any) => r.name === query);
  if (!found) throw new Error(`${query}: ${JSON.stringify(results)}`);
  return found.uuid as string;
}

const hitPoints = async (run: Run, uuid: string) =>
  (await run("get_document", { uuid, paths: ["system.attributes.hp.value"] })).data["system.attributes.hp.value"];

test("a fight with the sheet's own strikes, damage and saves", async ({ page, run }) => {
  await run("create_scene", { name: "Arena" });
  const { uuid: hero } = await run("create_document", {
    documentName: "Actor", data: { name: "Hero", type: "character" },
  });
  await run("create_document", { documentName: "Item", parentUuid: hero, data: { name: "Tough", type: "class", system: { hp: 10 } } });
  await run("add_from_compendium", { actorUuid: hero, sourceUuids: [await find(run, "Item", "Dagger")] });
  const { placed } = await run("place_tokens", {
    tokens: [
      { actorUuid: hero, column: 4, row: 4 },
      { actorUuid: await find(run, "Actor", "Goblin Warrior"), column: 5, row: 4 },
    ],
  });
  const [heroToken, goblinToken] = placed.map((t: any) => t.uuid);
  const goblin = (await run("list_tokens")).find((t: any) => t.uuid === goblinToken).actorUuid;

  // Pathfinder asks to confirm every roll unless told not to.
  expect(await page.evaluate("game.user.settings.showCheckDialogs")).toBe(true);
  const fight = await run("start_combat", { tokenUuids: [heroToken, goblinToken] });
  expect(fight).toMatchObject({ started: true, round: 1, waitingForInitiative: [] });
  expect(await run("advance_combat", { action: "next_round" })).toMatchObject({ round: 2 });
  // Both turns, asked for at once: each has to count.
  const turns = [1, 2].map(() => run("advance_combat", { action: "next_turn" }));
  expect((await Promise.all(turns)).at(-1)).toMatchObject({ round: 3 });

  // An ogre fills four squares, so its middle is further away than its edge.
  await run("place_tokens", { tokens: [{ actorUuid: await find(run, "Actor", "Ogre Warrior"), column: 5, row: 5 }] });
  const near = await run("list_tokens", { distanceFrom: heroToken });
  expect(near.find((t: any) => t.name === "Ogre Warrior").distance).toBe("5 ft");

  // A dagger has to be drawn first.
  await expect(run("roll_attack", { actorUuid: hero, attack: "Dagger" })).rejects.toThrow(/not in hand/);
  await page.evaluate(`fromUuidSync("${hero}").itemTypes.weapon[0].update({ "system.equipped": { carryType: "held", handsHeld: 1 } })`);
  await run("target_tokens", { tokenUuids: [goblinToken] });
  const first = await run("roll_attack", { actorUuid: hero, attack: "dagger", rollTwice: "worse", modifiers: [{ label: "Test", value: -1 }] });
  expect(first).toMatchObject({ rolled: "Dagger attack", target: "Goblin Warrior", outcome: expect.stringMatching(/success|failure/) });
  const formula = () => page.evaluate("game.messages.contents.at(-1).rolls[0].formula") as Promise<string>;
  expect(await formula()).toContain("2d20kl");
  // An agile weapon's second attack takes -4.
  await run("roll_attack", { actorUuid: hero, attack: "Dagger", usage: "thrown", attackNumber: 2, visibility: "gm" });
  expect(await formula()).toMatch(/- ?\d/);
  expect(await page.evaluate("game.messages.contents.at(-1).whisper.length")).toBeGreaterThan(0);

  await run("update_document", { uuid: goblin, changes: { "system.attributes.hp.value": 6 } });
  const damage = await run("roll_attack_damage", { actorUuid: hero, attack: "Dagger" });
  expect(damage).toMatchObject({ parts: [{ type: "piercing" }], messageUuid: expect.stringContaining("ChatMessage.") });
  const hit = await run("apply_rolled_damage", { targetUuid: goblinToken, messageUuid: damage.messageUuid });
  expect(hit).toMatchObject({ before: { value: 6 }, after: { value: Math.max(0, 6 - damage.total) } });
  await run("undo_last_change");
  expect(await hitPoints(run, goblin)).toBe(6);

  // Creatures strike too, and a hit that drops a character leaves them dying. Undo clears that.
  await run("target_tokens", { tokenUuids: [heroToken] });
  const { actions } = await page.evaluate(`({ actions: fromUuidSync("${goblin}").system.actions.map((a) => a.label) })`) as any;
  expect(await run("roll_attack", { actorUuid: goblin, attack: actions[0] })).toMatchObject({ target: "Hero" });
  const crit = await run("roll_attack_damage", { actorUuid: goblin, attack: actions[0], critical: true });
  await run("update_document", { uuid: hero, changes: { "system.attributes.hp.value": 1 } });
  await expect(run("roll_check", { actorUuid: hero, kind: "death_save" })).rejects.toThrow(/not dying/);
  const down = await run("apply_rolled_damage", { targetUuid: heroToken, messageUuid: crit.messageUuid });
  expect(down).toMatchObject({ before: { value: 1, max: 10 }, after: { value: 0 }, next: expect.stringContaining("dying") });
  await run("undo_last_change");
  expect(await hitPoints(run, hero)).toBe(1);
  expect(await run("set_status", { actorUuid: goblin, status: "frightened", active: true, value: 2 })).toMatchObject({ statuses: ["frightened 2"] });
  expect(await run("set_status", { actorUuid: goblin, status: "frightened", active: true, value: 1 })).toMatchObject({ statuses: ["frightened 1"] });
  await expect(run("set_status", { actorUuid: goblin, status: "prone", active: true, value: 2 })).rejects.toThrow(/takes no value/);
  expect((await run("list_tokens")).find((t: any) => t.uuid === goblinToken).statuses).toEqual(["frightened 1"]);
  expect((await run("set_status", { actorUuid: hero, status: "dying", active: true, value: 2 })).statuses).toEqual(expect.arrayContaining(["dying 2", "unconscious"]));
  expect(await run("roll_check", { actorUuid: hero, kind: "death_save" })).toMatchObject({ rolled: "Recovery check", outcome: expect.any(String), dying: 2 });
  // Healing does not end dying by itself, so the answer says what to do.
  await run("add_from_compendium", { actorUuid: hero, sourceUuids: [await find(run, "Item", "Heal")] });
  const cleric = await run("create_document", {
    documentName: "Item", parentUuid: hero,
    data: { name: "Font", type: "spellcastingEntry", system: { tradition: { value: "divine" }, prepared: { value: "prepared" }, ability: { value: "wis" } } },
  });
  const heal = await page.evaluate(`(({ id, uuid }) => ({ id, uuid }))(fromUuidSync("${hero}").itemTypes.spell[0])`) as any;
  await run("update_document", { uuid: heal.uuid, changes: { "system.location.value": cleric.uuid.split(".").at(-1) } });
  await run("update_document", { uuid: cleric.uuid, changes: { "system.slots.slot3": { max: 1, prepared: [{ id: heal.id, expended: false }] } } });
  await expect(run("cast_spell", { actorUuid: hero, spell: "Heal", level: 1 })).rejects.toThrow(/still prepared at rank 3/);
  expect(await run("cast_spell", { actorUuid: hero, spell: "Heal" })).toMatchObject({ level: 3, left: "0 rank 3 preparations" });
  const cure = await run("roll_attack_damage", { actorUuid: hero, attack: "Heal" });
  expect(await page.evaluate("game.messages.contents.at(-1).rolls[0].formula")).toContain("3d8");
  const back = await run("apply_rolled_damage", { targetUuid: heroToken, messageUuid: cure.messageUuid, healing: true });
  expect(back.next).toMatch(/turn dying off, and wounded on with value 1/);
});

test("spells, healing and checks", async ({ page, run }) => {
  await run("create_scene", { name: "Temple" });
  const priest = await run("place_tokens", { tokens: [{ actorUuid: await find(run, "Actor", "Acolyte of Nethys"), column: 4, row: 4 }] });
  const token = priest.placed[0].uuid;
  const actorUuid = (await run("list_tokens"))[0].actorUuid;
  // A natural 1 or 20 shifts the outcome a step, so these DCs are far out of reach.
  expect(await run("roll_check", { actorUuid, check: "Perception", dc: -20 })).toMatchObject({ outcome: expect.stringMatching(/success/) });
  expect(await run("roll_check", { actorUuid, kind: "save", check: "Will", dc: 60 })).toMatchObject({ outcome: expect.stringMatching(/failure/) });
  await expect(run("roll_check", { actorUuid, check: "Juggling" })).rejects.toThrow(/perception/);

  const { uuid: hero } = await run("create_document", { documentName: "Actor", data: { name: "Caster", type: "character" } });
  for (const name of ["Fireball", "Heal"]) await run("add_from_compendium", { actorUuid: hero, sourceUuids: [await find(run, "Item", name)] });
  await expect(run("roll_attack_damage", { actorUuid: hero, attack: "Fireball" })).rejects.toThrow(/spellcasting entry/);
  const entry = await run("create_document", {
    documentName: "Item", parentUuid: hero,
    data: { name: "Primal", type: "spellcastingEntry", system: { tradition: { value: "primal" }, prepared: { value: "spontaneous" }, ability: { value: "cha" } } },
  });
  const spells = await page.evaluate(`fromUuidSync("${hero}").itemTypes.spell.map((s) => s.uuid)`) as string[];
  for (const uuid of spells) await run("update_document", { uuid, changes: { "system.location.value": entry.uuid.split(".").at(-1) } });
  const fire = await run("roll_attack_damage", { actorUuid: hero, attack: "Fireball" });
  expect(fire).toMatchObject({ savingThrow: { save: "reflex", basic: true }, parts: [{ type: "fire" }] });
  const heal = await run("roll_attack_damage", { actorUuid: hero, attack: "Heal" });
  await run("update_document", { uuid: actorUuid, changes: { "system.attributes.hp.value": 1 } });
  await expect(run("apply_rolled_damage", { targetUuid: token, messageUuid: heal.messageUuid })).rejects.toThrow(/harm or heal/);
  const healed = await run("apply_rolled_damage", { targetUuid: token, messageUuid: heal.messageUuid, healing: true });
  expect(healed.after.value).toBeGreaterThan(1);
});

test("casting takes slots and focus points, and leaves effects", async ({ page, run }) => {
  await run("create_scene", { name: "Chapel" });
  const { uuid: hero } = await run("create_document", { documentName: "Actor", data: { name: "Bard", type: "character" } });
  const { uuid: friend } = await run("create_document", { documentName: "Actor", data: { name: "Friend", type: "character" } });
  const entry = await run("create_document", {
    documentName: "Item", parentUuid: hero,
    data: {
      name: "Occult", type: "spellcastingEntry",
      system: {
        tradition: { value: "occult" }, prepared: { value: "spontaneous" }, ability: { value: "cha" },
        slots: { slot1: { max: 2, value: 2 }, slot3: { max: 1, value: 1 }, slot4: { max: 1, value: 1 }, slot5: { max: 1, value: 0 } },
      },
    },
  });
  for (const name of ["Bless", "Command", "Fireball", "Heal", "Haste"]) await run("add_from_compendium", { actorUuid: hero, sourceUuids: [await find(run, "Item", name)] });
  const spells = await page.evaluate(`fromUuidSync("${hero}").itemTypes.spell.map((s) => ({ uuid: s.uuid, name: s.name }))`) as any[];
  for (const { uuid, name } of spells) {
    await run("update_document", { uuid, changes: { "system.location.value": entry.uuid.split(".").at(-1), "system.location.signature": name === "Fireball" } });
  }
  const cast = (spell: string, more = {}) => run("cast_spell", { actorUuid: hero, spell, ...more });

  const bless = await cast("Bless", { visibility: "gm" });
  expect(bless).toMatchObject({ level: 1, left: "1 rank 1 slots", effects: ["Spell Effect: Bless"] });
  expect(await page.evaluate("game.messages.contents.at(-1).whisper.length")).toBeGreaterThan(0);
  await run("apply_spell_effect", { targetUuid: friend, messageUuid: bless.messageUuid });
  const onFriend = () => page.evaluate(`fromUuidSync("${friend}").itemTypes.effect.map((e) => [e.name, e.level, e.origin?.name])`);
  expect(await onFriend()).toEqual([["Spell Effect: Bless", 1, "Bard"]]);
  await run("undo_last_change");
  expect(await onFriend()).toEqual([]);

  expect(await cast("Command")).toMatchObject({ savingThrow: { save: "will", dc: expect.any(Number) }, left: "0 rank 1 slots" });
  await expect(cast("Command")).rejects.toThrow(/has no rank 1 slots left/);
  await run("undo_last_change");
  await expect(cast("Command", { level: 3 })).rejects.toThrow(/not a signature spell/);
  expect(await cast("Fireball", { level: 4 })).toMatchObject({ level: 4, savingThrow: { save: "reflex", basic: true } });
  await expect(cast("Fireball", { level: 5 })).rejects.toThrow(/no rank 5 slots/);
  await expect(cast("Fireball", { level: 2 })).rejects.toThrow(/rank 3 spell/);
  await run("roll_attack_damage", { actorUuid: hero, attack: "Fireball", level: 4 });
  expect(await page.evaluate("game.messages.contents.at(-1).rolls[0].formula")).toContain("8d6");

  expect(await run("roll_attack_damage", { actorUuid: hero, attack: "Command" })).toMatchObject({ savingThrow: { save: "will" } });
  await expect(run("roll_attack_damage", { actorUuid: hero, attack: "Haste" })).rejects.toThrow(/rolls no damage/);
  await expect(run("roll_attack", { actorUuid: hero, attack: "Fireball" })).rejects.toThrow(/no attack roll/);
  // Heal's two-action version adds 8.
  const heal = await cast("Heal");
  expect(heal.usages).toEqual(expect.arrayContaining(["Heal (vs. Living)", "1 action"]));
  await run("roll_attack_damage", { actorUuid: hero, attack: "Heal", usage: "Heal (vs. Living)" });
  expect(await page.evaluate("game.messages.contents.at(-1).rolls[0].formula")).toMatch(/1d8 \+ 8/);

  // A prepared spell is spent on its own, and focus spells take points.
  const make = async (name: string, spell: string, prepared: string) => {
    const made = await run("create_document", {
      documentName: "Item", parentUuid: hero,
      data: { name, type: "spellcastingEntry", system: { tradition: { value: "divine" }, prepared: { value: prepared }, ability: { value: "cha" } } },
    });
    await run("add_from_compendium", { actorUuid: hero, sourceUuids: [await find(run, "Item", spell)] });
    const { id, uuid } = await page.evaluate(`(({ id, uuid }) => ({ id, uuid }))(fromUuidSync("${hero}").itemTypes.spell.find((s) => s.name === "${spell}"))`) as any;
    await run("update_document", { uuid, changes: { "system.location.value": made.uuid.split(".").at(-1) } });
    return { entry: made.uuid, id };
  };
  const fear = await make("Prepared", "Fear", "prepared");
  await expect(cast("Fear")).rejects.toThrow(/no rank 1 preparations/);
  await run("update_document", { uuid: fear.entry, changes: { "system.slots.slot1": { max: 1, prepared: [{ id: fear.id, expended: false }] } } });
  expect(await cast("Fear")).toMatchObject({ left: "0 rank 1 preparations" });
  await expect(cast("Fear")).rejects.toThrow(/no rank 1 preparations/);
  await make("Focus", "Lay on Hands", "focus");
  await run("update_document", { uuid: hero, changes: { "system.resources.focus.value": 1 } });
  expect(await cast("Lay on Hands")).toMatchObject({ left: "0 focus points" });
  await expect(cast("Lay on Hands")).rejects.toThrow(/no focus points/);
});

test("a new spell goes into the entry it fits", async ({ run }) => {
  const { uuid: hero } = await run("create_document", { documentName: "Actor", data: { name: "Learner", type: "character" } });
  const learn = async (name: string) => (await run("add_from_compendium", { actorUuid: hero, sourceUuids: [await find(run, "Item", name)] })).added[0];
  const entry = async (name: string, tradition: string, prepared: string) =>
    (await run("create_document", {
      documentName: "Item", parentUuid: hero,
      data: { name, type: "spellcastingEntry", system: { tradition: { value: tradition }, prepared: { value: prepared }, ability: { value: "cha" } } },
    })).uuid.split(".").at(-1);
  expect(await learn("Fear")).toMatchObject({ entry: null, next: expect.stringContaining("no spellcasting entry") });
  const arcane = await entry("Studies", "arcane", "spontaneous");
  expect(await learn("Fireball")).toMatchObject({ entry: "Studies" });
  expect(await run("get_character", { actorUuid: hero })).toMatchObject({
    spellcasting: [{ id: arcane, name: "Studies", spells: [{ name: "Fireball" }] }], spellsWithoutEntry: [{ name: "Fear" }],
  });
  expect(await learn("Bless")).toMatchObject({ entry: null, next: expect.stringContaining(arcane) });
  expect(await learn("Lay on Hands")).toMatchObject({ entry: null, next: expect.stringContaining("focus") });
  await entry("Devotion", "divine", "focus");
  expect(await learn("Lay on Hands")).toMatchObject({ entry: "Devotion" });
  const divine = await entry("Faith", "divine", "prepared");
  expect(await learn("Bless")).toMatchObject({ entry: "Faith" });
  // Fear is on both lists.
  const fear = await learn("Fear");
  expect(fear).toMatchObject({ entry: null, next: expect.stringContaining(divine) });
  expect(fear.next).toContain(arcane);
});

test("pop-up windows can be read and answered", async ({ page, run }) => {
  const assurance = await find(run, "Item", "Assurance");
  const trained = (...skills: string[]) =>
    run("create_document", {
      documentName: "Actor",
      data: { name: "Asked", type: "character", system: { skills: Object.fromEntries(skills.map((s) => [s, { rank: 1 }])) } },
    });
  // This feat asks for a skill before it is added: with buttons for a few, in a searchable list for many.
  const { uuid: hero } = await trained("acrobatics", "arcana");
  const few = await run("add_from_compendium", { actorUuid: hero, sourceUuids: [assurance] });
  expect(few).toMatchObject({ unfinished: expect.any(String), dialogs: [{ title: "Assurance", fields: [], buttons: ["Acrobatics", "Arcana"] }] });
  expect(await run("answer_dialog", { button: "Arcana" })).toMatchObject({ dialogs: [], finished: [{ tool: "add_from_compendium" }] });
  expect(await page.evaluate(`fromUuidSync("${hero}").itemTypes.feat[0].name`)).toBe("Assurance (Arcana)");
  await run("undo_last_change");

  const { uuid: expert } = await trained(
    "acrobatics", "arcana", "athletics", "crafting", "deception", "diplomacy", "intimidation", "medicine", "nature", "occultism", "stealth",
  );
  const { dialogs: [many] } = await run("add_from_compendium", { actorUuid: expert, sourceUuids: [assurance] });
  expect(many).toMatchObject({ fields: [{ label: "Select", value: null, options: expect.arrayContaining(["Acrobatics", "Stealth"]) }], buttons: ["Save"] });
  await expect(run("answer_dialog", { fields: { Select: "Juggling" }, button: "Save" })).rejects.toThrow(/Occultism/);
  expect(await run("answer_dialog", { fields: { Select: "Stealth" }, button: "Save" })).toMatchObject({ dialogs: [], finished: [{}] });
  expect(await page.evaluate(`fromUuidSync("${expert}").itemTypes.feat[0].name`)).toBe("Assurance (Stealth)");

  await page.evaluate(`void fromUuidSync("${hero}").perception.roll({ skipDialog: false })`);
  await page.waitForSelector(".check-modifiers-content");
  const { dialogs: [check] } = await run("list_dialogs");
  expect(check.fields).toContainEqual({ label: "Untrained Proficiency +0", type: "checkbox", value: true });
  const messages = await page.evaluate("game.messages.size") as number;
  await run("answer_dialog", { button: check.buttons.at(-1) });
  expect(await page.evaluate("game.messages.size")).toBe(messages + 1);
});

test("consumables are used up, heal, and leave their effects", async ({ page, run }) => {
  const { uuid } = await run("create_document", { documentName: "Actor", data: { name: "Drinker", type: "character" } });
  await run("create_document", { documentName: "Item", parentUuid: uuid, data: { name: "Tough", type: "class", system: { hp: 40 } } });
  await run("update_document", { uuid, changes: { "system.attributes.hp.value": 1 } });
  for (const name of ["Healing Potion (Minor)", "Cheetah's Elixir (Lesser)"]) {
    await run("add_from_compendium", { actorUuid: uuid, sourceUuids: [await find(run, "Item", name)] });
  }
  const has = (name: string) => page.evaluate(`fromUuidSync("${uuid}").items.some((i) => i.name === "${name}")`);

  const drunk = await run("use_item", { actorUuid: uuid, item: "healing potion (minor)" });
  expect(drunk).toMatchObject({ left: { quantity: 0 }, rolled: { total: expect.any(Number), messageUuid: expect.any(String) } });
  expect(await has("Healing Potion (Minor)")).toBe(false);
  await run("apply_rolled_damage", { targetUuid: uuid, messageUuid: drunk.rolled.messageUuid });
  expect(await hitPoints(run, uuid)).toBe(1 + drunk.rolled.total);
  // Nobody put them on a map, and the healing was still announced.
  expect(await page.evaluate("game.messages.contents.at(-1).content")).toContain("Drinker");
  await run("undo_last_change");
  await run("undo_last_change");
  expect(await hitPoints(run, uuid)).toBe(1);
  expect(await has("Healing Potion (Minor)")).toBe(true);

  // Used up too, so its effect is found through the compendium.
  const elixir = await run("use_item", { actorUuid: uuid, item: "Cheetah's Elixir (Lesser)" });
  expect(elixir).toMatchObject({ effects: [expect.stringContaining("Cheetah")], messageUuid: expect.any(String) });
  await run("apply_spell_effect", { targetUuid: uuid, messageUuid: elixir.messageUuid });
  expect(await page.evaluate(`fromUuidSync("${uuid}").itemTypes.effect.map((e) => e.name).join()`)).toContain("Cheetah");
});

test("a fighter takes levels with feats, boosts and skills, and can go back", async ({ page, run }) => {
  test.setTimeout(180_000);
  const { uuid: actorUuid } = await run("create_document", {
    documentName: "Actor", data: { name: "Climber", type: "character", system: { skills: { arcana: { rank: 1 }, medicine: { rank: 1 } } } },
  });
  await expect(run("level_up", { actorUuid })).rejects.toThrow(/no class/);
  for (const name of ["Human", "Fighter"]) {
    let answer = await run("add_from_compendium", { actorUuid, sourceUuids: [await find(run, "Item", name)] });
    while (answer.dialogs?.length) answer = await run("answer_dialog", { button: answer.dialogs[0].buttons[0] });
  }
  /** All that is saved, but for when it was. */
  const sheet = () =>
    page.evaluate(`(() => {
      const { _stats, items, ...actor } = fromUuidSync("${actorUuid}").toObject();
      return { ...actor, items: items.map(({ _stats, sort, ...i }) => i).sort((a, b) => a._id.localeCompare(b._id)) };
    })()`) as Promise<any>;
  const state = () =>
    page.evaluate(`(() => {
      const actor = fromUuidSync("${actorUuid}");
      return {
        level: actor.level, hp: actor.system.attributes.hp.value, max: actor.system.attributes.hp.max, str: actor.system.abilities.str.mod,
        slots: Object.fromEntries(actor.itemTypes.feat.filter((f) => /-\\d+$/.test(f.system.location ?? "")).map((f) => [f.system.location, f.name])),
        windows: Object.values(ui.windows).length + [...foundry.applications.instances.values()].filter((a) => /PickAThing|ChoiceSet/.test(a.constructor.name)).length,
        warnings: document.querySelectorAll("#notifications .warning, #notifications .error").length,
      };
    })()`) as Promise<any>;

  const start = await sheet();
  const { warnings } = await state();
  const open = await run("level_up", { actorUuid });
  expect(open.needs.map((n: any) => n.choice)).toEqual(expect.arrayContaining(["Class feat", "Skill feat"]));
  const offered = JSON.stringify(open.needs.find((n: any) => n.choice === "Class feat").options);
  expect(offered).toContain("Aggressive Block");
  expect(offered).not.toMatch(/Dedication|Reactive Shield Master/);
  // Assurance asks for a skill, which has to come up before anything is saved.
  const some = await run("level_up", { actorUuid, choices: { "Class feat": ["Wizard Dedication"], "Skill feat": ["Assurance"] } });
  expect(some.needs).toContainEqual(expect.objectContaining({ choice: expect.stringMatching(/^Assurance: /) }));
  expect(await sheet()).toEqual(start);
  expect(await state()).toMatchObject({ level: 1, windows: 0, warnings });

  const second = await levelUp(run, { actorUuid }, { "Class feat": ["Wizard Dedication"], "Skill feat": ["Assurance"] });
  expect(second).toMatchObject({ saved: true, class: "Fighter", characterLevel: 2 });
  expect(String(second.notes)).toMatch(/Wizard Dedication needs Intelligence \+2/);
  const at2 = await state();
  // A fighter's 10 hit points, without Constitution.
  expect(at2).toMatchObject({ level: 2, windows: 0, slots: { "class-2": "Wizard Dedication", "skill-2": expect.stringContaining("Assurance (") } });
  expect(second.hitPoints.after.max - second.hitPoints.before.max).toBe(10);
  expect(at2.hp).toBe(second.hitPoints.before.value + 10);

  const third = await levelUp(run, { actorUuid }, { "Skill increase": ["Stealth"], "General feat": ["Toughness"] });
  expect(third.chosen).toMatchObject({ "Skill increase": [expect.stringContaining("Stealth")], "General feat": ["Toughness"] });
  await levelUp(run, { actorUuid });
  const before = await sheet();
  const { str } = await state();

  const fifth = await levelUp(run, { actorUuid }, { "Attribute boosts": ["Strength", "Dexterity", "Constitution", "Wisdom"] });
  expect(Object.keys(fifth.chosen)).toEqual(expect.arrayContaining(["Attribute boosts", "Skill increase", "Ancestry feat"]));
  expect(fifth.gained.map((i: any) => i.name).join()).toContain("Weapon Mastery");
  expect(await state()).toMatchObject({ level: 5, windows: 0, warnings, slots: { "ancestry-5": expect.any(String), "general-3": "Toughness" } });
  expect((await state()).str).toBeGreaterThan(str);

  // Undo takes away the feats, the class features and the hit points.
  await run("undo_last_change");
  expect(await sheet()).toEqual(before);
});
