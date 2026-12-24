import { expect, test, type Run } from "./game.ts";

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
  await run("set_status", { actorUuid: hero, status: "dying", active: true });
  expect(await run("roll_check", { actorUuid: hero, kind: "death_save" })).toMatchObject({ rolled: "Recovery check", outcome: expect.any(String), dying: expect.any(Number) });
});

test("spells, healing and checks", async ({ page, run }) => {
  await run("create_scene", { name: "Temple" });
  const priest = await run("place_tokens", { tokens: [{ actorUuid: await find(run, "Actor", "Acolyte of Nethys"), column: 4, row: 4 }] });
  const token = priest.placed[0].uuid;
  const actorUuid = (await run("list_tokens"))[0].actorUuid;
  expect(await run("roll_check", { actorUuid, check: "Perception", dc: 1 })).toMatchObject({ outcome: expect.stringMatching(/success/) });
  expect(await run("roll_check", { actorUuid, kind: "save", check: "Will", dc: 60 })).toMatchObject({ outcome: "critical failure" });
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
