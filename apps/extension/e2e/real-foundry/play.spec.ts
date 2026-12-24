import { expect, test, type Run } from "./game.ts";

const create = (run: Run, documentName: string, data: object, parentUuid?: string) =>
  run("create_document", { documentName, data, parentUuid });

async function gunslinger(run: Run, name: string, gun: object = {}) {
  const actor = await create(run, "Actor", { name, type: "character", system: { attributes: { agility: { die: { sides: 8 } } } } });
  const { results } = await run("search_compendiums", { query: "Shooting", type: "skill" });
  await run("add_from_compendium", { actorUuid: actor.uuid, sourceUuids: [results[0].uuid] });
  const weapon = await create(run, "Item", {
    name: "Pistol",
    type: "weapon",
    system: {
      damage: "2d6", range: "12/24/48", rangeType: 1, shots: 6, currentShots: 6, reloadType: "full", equipStatus: 4,
      actions: { trait: "Shooting" }, ...gun,
    },
  }, actor.uuid);
  return { actor: actor.uuid as string, weapon: weapon.uuid as string };
}

const shotsIn = async (run: Run, uuid: string) =>
  (await run("get_document", { uuid, paths: ["system.currentShots"] })).data["system.currentShots"];

test("edits can be undone, but not over someone else's newer change", async ({ page, run }) => {
  const { uuid } = await create(run, "Actor", { name: "First", type: "character" });
  await run("update_document", { uuid, changes: { name: "Second" } });
  await run("undo_last_change");
  expect((await run("get_document", { uuid, paths: ["name"] })).data.name).toBe("First");

  await run("update_document", { uuid, changes: { name: "Third" } });
  await page.evaluate(`fromUuidSync("${uuid}").update({ name: "Renamed by hand" })`);
  await expect(run("undo_last_change")).rejects.toThrow(/changed/);
  await run("undo_last_change", { overwrite: true });
  expect((await run("get_document", { uuid, paths: ["name"] })).data.name).toBe("First");
});

test("a new map is shown even while another is loading", async ({ page, run }) => {
  // Without a slow picture the first map is ready before the second is even created.
  const picture = "icons/environment/people/cavalry.webp";
  await page.route(`**/${picture}*`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await route.continue();
  });
  await page.evaluate(async (src) => {
    const { Scene } = globalThis as any;
    const slow = await Scene.create({ name: "Slow", width: 1000, height: 1000 });
    await slow.updateEmbeddedDocuments("Level", slow.levels.map((level: any) => ({ _id: level.id, background: { src } })));
    void slow.view();
  }, picture);
  await page.waitForFunction("canvas.loading");
  expect(await run("create_scene", { name: "After" })).toMatchObject({ shown: true });
  const { actor } = await gunslinger(run, "Scout");
  expect(await run("place_tokens", { tokens: [{ actorUuid: actor, column: 3, row: 4 }] })).toMatchObject({ scene: "After" });
});

test("a fight runs from set-up to the second round", async ({ run }) => {
  const hero = await gunslinger(run, "Hero");
  const thug = await create(run, "Actor", { name: "Thug", type: "npc" });
  await run("create_scene", { name: "Arena" });
  const { placed } = await run("place_tokens", {
    tokens: [{ actorUuid: hero.actor, column: 2, row: 5 }, { actorUuid: thug.uuid, column: 17, row: 5 }],
  });
  const [heroToken, thugToken] = placed.map((t: any) => t.uuid);
  expect(await run("start_combat", { tokenUuids: [heroToken, thugToken] })).toMatchObject({ started: true, round: 1, waitingForInitiative: [] });

  // 15 squares is medium range, which costs 2.
  await run("target_tokens", { tokenUuids: [thugToken] });
  const shot = await run("roll_trait", { actorUuid: hero.actor, weaponUuid: hero.weapon });
  expect(shot.modifiers).toContainEqual({ label: "Medium Range", value: -2 });
  expect((await run("roll_damage", { itemUuid: hero.weapon })).total).toBeGreaterThanOrEqual(2);

  expect(await run("advance_combat", { action: "next_round" })).toMatchObject({ round: 2, waitingForInitiative: [] });
  expect(await run("move_token", { tokenUuid: heroToken, right: 2 })).toMatchObject({ column: 4, row: 5 });
  await run("advance_combat", { action: "end" });
});

test("reloading uses up spare ammunition, and waits while a magazine is chosen", async ({ page, run }) => {
  for (const id of ["swade.ammoManagement", "swade.ammoFromInventory"]) await run("update_setting", { id, value: true });

  const loose = await gunslinger(run, "Loose rounds", { currentShots: 0, ammo: "Bullets" });
  await create(run, "Item", { name: "Bullets", type: "gear", system: { quantity: 4, isAmmo: true } }, loose.actor);
  expect(await run("reload_weapon", { weaponUuid: loose.weapon })).toMatchObject({ reloaded: true, shots: 4, of: 6 });
  await expect(run("reload_weapon", { weaponUuid: loose.weapon })).rejects.toThrow(/no "Bullets" left/);

  const mags = await gunslinger(run, "Magazines", { currentShots: 0, ammo: "Magazine", reloadType: "magazine" });
  await create(run, "Item", {
    name: "Magazine",
    type: "consumable",
    system: { subtype: "magazine", quantity: 2, equipStatus: 1, charges: { hasCharges: true, charges: [{ id: "default1", name: "Charges", value: 6, max: 6 }] } },
  }, mags.actor);
  expect(await run("reload_weapon", { weaponUuid: mags.weapon })).toMatchObject({ reloaded: false, waiting: expect.stringContaining("choose a magazine") });
  await page.click(".magazine-manager [data-action=selectMag]");
  await expect.poll(() => shotsIn(run, mags.weapon)).toBe(6);
});
