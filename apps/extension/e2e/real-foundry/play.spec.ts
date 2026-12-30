import { writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, joinGame, test, type Run } from "./game.ts";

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

  const [near, far] = await run("list_tokens", { distanceFrom: heroToken });
  expect(near.resources.wounds).toEqual({ value: 0, max: 3 });
  expect(far).toMatchObject({ uuid: thugToken, distance: "15 in" });
  const sheet = await run("get_document", { uuid: far.actorUuid, paths: ["system.stats.toughness"] });
  const toughness = sheet.calculated["system.stats.toughness.value"];
  expect(toughness).toBeGreaterThan(0);

  // An Extra goes down with one wound and gets no card next round. Undo brings it back.
  expect(await run("apply_damage", { targetUuid: thugToken, damage: toughness })).toMatchObject({ statuses: ["shaken"] });
  expect(await run("apply_damage", { targetUuid: thugToken, damage: toughness + 4 })).toMatchObject({ outOfFight: true });
  await run("undo_last_change");
  expect((await run("list_tokens"))[1]).not.toHaveProperty("defeated");
  await run("apply_damage", { targetUuid: thugToken, damage: toughness + 4 });
  expect((await run("list_tokens"))[1]).toMatchObject({ defeated: true });

  // A Wild Card may soak, so nothing happens until that is settled.
  await run("update_document", { uuid: hero.actor, changes: { "system.bennies.value": 3 } });
  const { calculated } = await run("get_document", { uuid: hero.actor, paths: ["system.stats.toughness"] });
  const heroHit = { targetUuid: heroToken, damage: calculated["system.stats.toughness.value"] + 4 };
  expect(await run("apply_damage", heroHit)).toMatchObject({ applied: false, wouldTake: 1, bennies: 3 });
  const soak = await run("apply_damage", { ...heroHit, soak: "benny" });
  expect(soak.woundsTaken).toBe(1 - soak.soaked);
  expect((await run("get_document", { uuid: hero.actor, paths: ["system.bennies.value"] })).data["system.bennies.value"]).toBe(2);
  const { woundsTaken } = await run("apply_damage", { ...heroHit, soak: "no" });
  expect(woundsTaken).toBe(1);

  expect(await run("advance_combat", { action: "next_round" })).toMatchObject({
    round: 2, waitingForInitiative: [], combatants: expect.arrayContaining([expect.objectContaining({ tokenUuid: thugToken, initiative: null, defeated: true })]),
  });
  expect(await run("move_token", { tokenUuid: heroToken, right: 2 })).toMatchObject({ column: 4, row: 5 });
  await run("advance_combat", { action: "end" });
});

/** Every die shows its middle: no aces, and no critical failure at random. */
const evenDice = (page: Page) => page.evaluate("void (CONFIG.Dice.randomUniform = () => 0.5)");

test("powers cost points, hit with a raise, and can be cast without points", async ({ page, run }) => {
  await evenDice(page);
  const { uuid: mage } = await create(run, "Actor", {
    name: "Mage", type: "character",
    system: { attributes: { smarts: { die: { sides: 12 } } }, powerPoints: { general: { value: 10, max: 10 } } },
  });
  for (const [query, type] of [["Spellcasting", "skill"], ["Bolt", "power"]]) {
    const { results } = await run("search_compendiums", { query, type });
    await run("add_from_compendium", { actorUuid: mage, sourceUuids: [results.find((r: any) => r.name === query).uuid] });
  }
  const bolt = (await page.evaluate(`fromUuidSync("${mage}").items.getName("Bolt").uuid`)) as string;
  const points = () => page.evaluate(`fromUuidSync("${mage}").system.powerPoints.general.value`);
  const cast = (args: object = {}) => run("roll_trait", { actorUuid: mage, powerUuid: bolt, trait: "Spellcasting", ...args });

  const hit = await cast({ powerPoints: 3, modifiers: [{ label: "Sure", value: 20 }] });
  expect(hit).toMatchObject({ rolled: "Spellcasting: Bolt", againstTarget4: expect.stringContaining("raise"), powerPoints: { spent: 3, left: 7 } });
  expect(await points()).toBe(7);
  await run("undo_last_change");
  expect(await points()).toBe(10);
  const missed = await cast({ powerPoints: 3, modifiers: [{ label: "Hopeless", value: -200 }] });
  expect(missed).toMatchObject({ againstTarget4: expect.stringContaining("failure"), powerPoints: { spent: 1, left: 9 } });
  await expect(cast({ powerPoints: 10 })).rejects.toThrow(/has 9/);

  await run("update_document", { uuid: bolt, changes: { "system.damage": "2d6" } });
  expect((await run("roll_damage", { itemUuid: bolt, raise: true })).total).toBeGreaterThanOrEqual(3);

  await run("update_setting", { id: "swade.noPowerPoints", value: true });
  const free = await cast({ powerPoints: 3 });
  expect(free.modifiers).toContainEqual({ label: "Bolt", value: -2 });
  expect(await points()).toBe(9);
  await run("update_setting", { id: "swade.noPowerPoints", value: false });
});

test("a melee hit adds Strength, and a raise adds a die", async ({ page, run }) => {
  await evenDice(page);
  const { actor: hero } = await gunslinger(run, "Fencer");
  const { results } = await run("search_compendiums", { query: "Fighting", type: "skill" });
  await run("add_from_compendium", { actorUuid: hero, sourceUuids: [results.find((r: any) => r.name === "Fighting").uuid] });
  await run("update_document", { uuid: hero, changes: { "system.attributes.strength.die.sides": 10 } });
  const { uuid: sword } = await create(run, "Item", {
    name: "Sword", type: "weapon",
    system: { damage: "@str+1d8", ap: 1, rangeType: 0, equipStatus: 4, actions: { trait: "Fighting" } },
  }, hero);
  expect(await run("roll_trait", { actorUuid: hero, weaponUuid: sword })).toMatchObject({ rolled: "Fighting: Sword" });
  // Half of d10 Strength and of the sword's d8, then half of the raise's d6.
  expect(await run("roll_damage", { itemUuid: sword })).toMatchObject({ dice: "5 + 4", total: 9, ap: 1 });
  expect(await run("roll_damage", { itemUuid: sword, raise: true })).toMatchObject({ total: 12 });
});

test("a hero is hurt, shakes it off, rerolls with a benny and goes down", async ({ page, run }) => {
  await evenDice(page);
  const { actor: hero } = await gunslinger(run, "Hurt");
  const sheet = () => page.evaluate(`(({ system, statuses, bennies }) => ({ wounds: system.wounds.value, statuses: [...statuses].sort(), bennies }))(fromUuidSync("${hero}"))`) as Promise<any>;
  await run("update_document", { uuid: hero, changes: { "system.bennies.value": 3 } });
  const { calculated } = await run("get_document", { uuid: hero, paths: ["system.stats.toughness"] });
  const toughness = calculated["system.stats.toughness.value"];
  const hurt = (over: number) => run("apply_damage", { targetUuid: hero, damage: toughness + over, soak: "no" });

  // Shaken twice is a wound, and undo leaves the first one standing.
  expect(await hurt(0)).toMatchObject({ woundsTaken: 0, statuses: ["shaken"] });
  expect(await hurt(0)).toMatchObject({ woundsTaken: 1 });
  await run("undo_last_change");
  expect(await sheet()).toMatchObject({ wounds: 0, statuses: ["shaken"] });
  await run("roll_trait", { actorUuid: hero, trait: "Spirit" });
  await run("set_status", { actorUuid: hero, status: "shaken", active: false });
  expect((await sheet()).statuses).toEqual([]);

  // Wounds and Fatigue count against every roll without being asked for.
  expect(await hurt(8)).toMatchObject({ woundsTaken: 2, wounds: { value: 2 } });
  await run("update_document", { uuid: hero, changes: { "system.fatigue.value": 1 } });
  const { modifiers } = await run("roll_trait", { actorUuid: hero, trait: "Shooting", modifiers: [{ label: "Aim", value: 2 }] });
  const sum = modifiers.reduce((total: number, m: any) => total + Number(m.value), 0);
  expect(sum).toBe(2 - 2 - 1);

  // The reroll button on the card of a roll made here works as on the system's own.
  await page.evaluate(`document.querySelector('[data-message-id="' + game.messages.contents.at(-1).id + '"] button.benny-reroll:not([data-gm-benny])').click()`);
  await expect.poll(async () => (await sheet()).bennies, { timeout: 10_000 }).toBe(2);
  // The reroll keeps the same penalties.
  await expect.poll(() => page.evaluate("game.messages.contents.at(-1).rolls[0]?.rerollMode")).toBe("benny");
  const again = (await page.evaluate("game.messages.contents.at(-1).rolls[0].modifiers.map((m) => [m.label, Number(m.value), !!m.ignore])")) as any[];
  expect(again.filter(([, , ignored]) => !ignored).reduce((total, [, value]) => total + value, 0)).toBe(sum);
  expect(await run("spend_benny", { actorUuid: hero })).toEqual({ spent: 1, left: 1 });

  const before = await sheet();
  const down = await hurt(8);
  expect(down).toMatchObject({ outOfFight: true, wounds: { value: 3, max: 3 }, next: [expect.stringContaining("Incapacitated")] });
  expect((await sheet()).statuses).toContain("incapacitated");
  await run("undo_last_change");
  expect(await sheet()).toEqual(before);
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

test("a map file becomes a lit scene with walls and doors, and undo removes it", async ({ page, run }, info) => {
  const path = process.env.FOUNDRY_E2E_MAP ?? info.outputPath("Two Rooms.dd2vtt");
  if (!process.env.FOUNDRY_E2E_MAP) {
    const image = await page.evaluate(() => {
      const canvas = Object.assign(document.createElement("canvas"), { width: 1000, height: 500 });
      canvas.getContext("2d")!.fillRect(0, 0, 500, 500);
      return canvas.toDataURL("image/png").split(",")[1];
    });
    const at = (x: number, y: number) => ({ x, y });
    writeFileSync(path, JSON.stringify({
      resolution: { map_origin: at(0, 0), map_size: at(20, 10), pixels_per_grid: 50 },
      line_of_sight: [[at(10, 0), at(10, 4)], [at(10, 5), at(10, 10)]],
      portals: [{ position: at(10, 4.5), bounds: [at(10, 4), at(10, 5)], closed: true }],
      image,
    }));
  }
  await expect(run("import_map", { path })).rejects.toThrow("Universal Battlemap Importer");

  await page.evaluate("game.settings.set('core', 'moduleConfiguration', { 'dd-import': true })");
  run = await joinGame(page);
  const map = await run("import_map", { path });
  if (process.env.FOUNDRY_E2E_MAP) return void console.log(map, await page.screenshot({ path: "dist/imported-map.png" }));
  expect(map).toMatchObject({ name: "Two Rooms", columns: 20, rows: 10, walls: 2, doors: 1, lights: 0, shown: true });
  const { data } = await run("get_document", { uuid: map.uuid, paths: ["environment.globalLight.enabled", "thumb"] });
  expect(data["environment.globalLight.enabled"]).toBe(true);

  const artwork = () => page.evaluate("canvas.scene.levels.contents[0].background.src") as Promise<string>;
  const first = await artwork();
  expect((await page.request.get(`/${first}`)).ok()).toBe(true);

  await run("undo_last_change");
  await expect(run("get_document", { uuid: map.uuid })).rejects.toThrow();

  // The first picture is still on the server, where another scene could be using it.
  expect(await run("import_map", { path, name: "Again" })).toMatchObject({ name: "Again", shown: true });
  expect(await artwork()).not.toBe(first);
  // Squares count from the corner of the artwork, and its walls stop tokens.
  const scout = await gunslinger(run, "Scout");
  const { placed } = await run("place_tokens", { tokens: [{ actorUuid: scout.actor, column: 9, row: 3 }] });
  await expect(run("move_token", { tokenUuid: placed[0].uuid, right: 1 })).rejects.toThrow(/wall/i);
  expect(await run("move_token", { tokenUuid: placed[0].uuid, down: 2 })).toMatchObject({ column: 9, row: 5 });
  expect(await run("list_tokens")).toMatchObject([{ column: 9, row: 5 }]);
});

test("windows of both kinds can be answered", async ({ page, run }) => {
  const { uuid } = await create(run, "Actor", { name: "Asked", type: "character" });
  await page.evaluate(`void fromUuidSync("${uuid}").rollAttribute("agility")`);
  await page.waitForSelector(".roll-dialog");
  const messages = await page.evaluate("game.messages.size") as number;
  expect(await run("answer_dialog", { fields: { "Multi-Action Penalty": "-2" }, button: "Roll" })).toMatchObject({ dialogs: [] });
  expect(await page.evaluate("game.messages.size")).toBe(messages + 1);
  expect(await page.evaluate("game.messages.contents.at(-1).rolls[0].formula")).toMatch(/-\s*2/);

  // Many modules still use the older kind.
  await page.evaluate(`void new foundry.appv1.api.Dialog({
    title: "Old", content: "<p>Sure?</p><label>Why <input name='why'></label>",
    buttons: { ok: { label: "OK", callback: (html) => { globalThis.why = html.find("[name=why]").val(); } } },
  }).render(true)`);
  await page.waitForSelector(".dialog-button");
  expect(await run("list_dialogs")).toMatchObject({ dialogs: [{ title: "Old", text: expect.stringContaining("Sure?"), buttons: ["OK"] }] });
  await run("answer_dialog", { fields: { Why: "because" }, button: "OK" });
  expect(await page.evaluate("globalThis.why")).toBe("because");
});

test("a consumable loses a charge and then one of its number, and undo gives it back", async ({ run }) => {
  const { uuid: actorUuid } = await create(run, "Actor", { name: "Drinker", type: "character" });
  const { uuid } = await create(run, "Item", {
    name: "Tonic", type: "consumable", system: { quantity: 2, description: "<p>Removes a level of Fatigue.</p>", charges: { default: { value: 1, max: 1 } } },
  }, actorUuid);
  const quantity = async () => (await run("get_document", { uuid, paths: ["system.quantity"] })).data["system.quantity"];
  const used = await run("use_item", { actorUuid, item: "tonic" });
  expect(used).toMatchObject({ used: "Tonic", left: { quantity: 1 }, description: "Removes a level of Fatigue." });
  expect(await quantity()).toBe(1);
  await run("use_item", { actorUuid, item: "Tonic" });
  await expect(run("use_item", { actorUuid, item: "Tonic" })).rejects.toThrow(/left|did not use up/);
  await run("undo_last_change");
  expect(await quantity()).toBe(1);
});
