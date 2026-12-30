// Running the game as its master: people, sounds, files, the macro bar and modules. Nothing here depends on the game system.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, pageScript, test } from "./game.ts";

/** A second of near silence, small enough to make here. */
function wav(): Buffer {
  const samples = Buffer.alloc(8000, 128);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + samples.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(8000, 24);
  head.writeUInt32LE(8000, 28);
  head.writeUInt16LE(1, 32);
  head.writeUInt16LE(8, 34);
  head.write("data", 36);
  head.writeUInt32LE(samples.length, 40);
  return Buffer.concat([head, samples]);
}
const unique = () => Date.now().toString(36);

test("adds a player with a colour and a character, and takes it back", async ({ page, run }) => {
  const name = `Player ${unique()}`;
  const type = await page.evaluate("Object.keys(CONFIG.Actor.dataModels)[0]");
  const actor = await run("create_document", { documentName: "Actor", data: { name: `Hero of ${name}`, type } });
  const added = await run("save_user", { name, role: "player", color: "#3366cc" });
  expect(added).toMatchObject({ name, role: "player", color: "#3366cc", character: null, online: false });
  await expect(run("save_user", { name })).rejects.toThrow("already is a user");

  const changed = await run("save_user", { user: name, role: "trusted", color: "#cc3366", characterUuid: actor.uuid });
  expect(changed).toMatchObject({ role: "trusted", color: "#cc3366", character: { uuid: actor.uuid }, nowOwns: actor.name });
  expect(await run("list_users")).toContainEqual(expect.objectContaining({ name, role: "trusted" }));

  await run("undo_last_change");
  expect((await run("list_users")).find((u: any) => u.name === name)).toMatchObject({ role: "player", color: "#3366cc", character: null });
  await run("undo_last_change");
  expect((await run("list_users")).some((u: any) => u.name === name)).toBe(false);
  await run("delete_document", { uuid: actor.uuid });
});

test("reaches settings only through the settings tools", async ({ page, run }) => {
  const uuid = await page.evaluate("[...game.collections.get('Setting')][0].uuid");
  expect(await page.evaluate(`fromUuid("${uuid}").then((s) => s.isOwner)`)).toBe(true);
  await expect(run("get_document", { uuid })).rejects.toThrow("search_settings");
  await expect(run("update_document", { uuid, changes: { value: "x" } })).rejects.toThrow("search_settings");
});

test("leaves passwords to the user", async ({ browser, page, run }) => {
  await page.addStyleTag({ content: ".tour-overlay, .tour { display: none !important }" }); // A new world starts one late.
  const { id, name } = await run("save_user", { name: `Secret ${unique()}`, role: "player" });
  await expect(run("update_document", { uuid: `User.${id}`, changes: { password: "x" } })).rejects.toThrow("open_password_window");
  expect(await run("open_password_window", { user: name })).toMatchObject({ opened: name });
  const field = page.locator("input[name=password]");
  await expect(field).toBeVisible();
  await page.locator("input[id$=-wipePassword]").check();
  await page.getByRole("button", { name: "Generate" }).click();
  const password = await field.inputValue();
  expect(password).toMatch(/^([A-Z][a-z]+-){5}\d{3}$/);
  const shown = page.locator(".user-config [role=status]");
  await expect(shown).toContainText(password);
  await expect(shown).toBeInViewport({ ratio: 0.9 });
  if (process.env.SHOT) await page.locator(".user-config").screenshot({ path: process.env.SHOT });
  await page.locator(".user-config button[type=submit]").click();
  await expect(field).toBeHidden();
  expect(JSON.stringify(await run("get_document", { uuid: `User.${id}` }))).not.toContain(password);

  // The one that was shown is the one that logs in.
  const context = await browser.newContext();
  try {
    const player = await context.newPage();
    await player.goto("/join");
    await player.selectOption("select[name=userId]", { label: name });
    await player.fill("input[name=password]", password);
    await player.click("button[name=join]");
    await player.waitForURL("**/game");
  } finally {
    await context.close();
  }
  await run("delete_document", { uuid: `User.${id}` });
});

test("offers a player only the tools they may use, and follows a new permission", async ({ browser, page, run }) => {
  const { id, name } = await run("save_user", { name: `Limited ${unique()}`, role: "player" });
  const context = await browser.newContext();
  try {
    const player = await context.newPage();
    await player.goto("/join");
    await player.selectOption("select[name=userId]", { label: name });
    await player.click("button[name=join]");
    await player.waitForURL("**/game");
    await player.waitForFunction("typeof game !== 'undefined' && game.ready", undefined, { timeout: 45_000 });
    await player.addScriptTag({ path: pageScript });
    await player.evaluate(() => {
      const channel = "foundryvtt-client-mcp";
      const heard: string[][] = ((window as any).heard = []);
      window.addEventListener("message", ({ data }) => {
        if (data?.channel === channel && data.kind === "from-page" && data.message.id === "f") heard.push(data.message.result);
      });
      window.postMessage({ channel, kind: "to-page", message: { id: "f", tool: "list_features", args: null } }, location.origin);
    });
    const latest = () => player.evaluate(() => (window as any).heard.at(-1));
    await expect.poll(latest).toBeTruthy();
    for (const hidden of ["game-master", "create-scenes", "place-tokens", "browse-files", "file-upload", "map-import"]) {
      expect(await latest()).not.toContain(hidden);
    }
    await page.evaluate(`game.users.get("${id}").update({ permissions: { FILES_BROWSE: true } })`);
    await expect.poll(latest).toContain("browse-files");
  } finally {
    await context.close();
  }
  await run("delete_document", { uuid: `User.${id}` });
});

test("uploads sounds without replacing any, and plays them", async ({ run }) => {
  const dir = mkdtempSync(join(tmpdir(), "foundry-mcp-e2e-"));
  try {
    const song = join(dir, "Tavern Song.wav");
    writeFileSync(song, wav());
    writeFileSync(join(dir, "secret.txt"), "no");
    const { id: world } = (await run("foundry_status")).world;
    const folder = `worlds/${world}/audio/test-${unique()}/deep`;
    const first = await run("upload_files", { folder, paths: [song, join(dir, "secret.txt")] });
    expect(first).toMatchObject({ uploaded: [{ path: `${folder}/Tavern-Song.wav`, kind: "audio" }], failed: [{ name: "secret.txt" }] });
    const second = await run("upload_files", { folder, paths: [song] });
    expect(second.uploaded[0].path).toBe(`${folder}/Tavern-Song-2.wav`);
    expect((await run("browse_files", { folder, kind: "audio" })).files).toHaveLength(2);
    await expect(run("upload_files", { folder: "modules/x", paths: [song] })).rejects.toThrow("another folder");
    await expect(run("browse_files", { folder: "../.." })).rejects.toThrow("not a folder");

    const name = `Tavern ${unique()}`;
    const list = await run("save_playlist", { name, sounds: [{ path: first.uploaded[0].path, repeat: true }, { name: "Bell", path: second.uploaded[0].path, volume: 20 }] });
    expect(list).toMatchObject({ name, mode: "in_order", sounds: [{ volume: 50, repeat: true }, { name: "Bell", volume: 20 }] });
    const louder = await run("save_playlist", { playlistUuid: list.uuid, mode: "shuffle", sounds: [{ name: "bell", volume: 80 }] });
    expect(louder).toMatchObject({ mode: "shuffle", sounds: [{}, { volume: 80 }] });
    await run("undo_last_change");
    expect(await run("list_playlists", { query: name })).toMatchObject([{ mode: "in_order", sounds: [{}, { volume: 20 }] }]);

    // They play as listed, not by name as Foundry would.
    const loop = list.sounds[0];
    expect((await run("play_sound", { uuid: list.uuid, action: "play" })).nowPlaying).toEqual([`${name}: ${loop.name}`]);
    expect((await run("play_sound", { uuid: list.uuid, action: "next" })).nowPlaying).toEqual([`${name}: Bell`]);
    expect((await run("play_sound", { action: "stop" })).nowPlaying).toEqual([]);
    const longer = await run("save_playlist", { playlistUuid: list.uuid, sounds: [{ name: "Alarm", path: second.uploaded[0].path }] });
    expect(longer.sounds.map((s: any) => s.name)).toEqual([loop.name, "Bell", "Alarm"]);
    await run("undo_last_change");
    await run("undo_last_change"); // The playlist itself; having been played does not count as an edit.
    expect(await run("list_playlists", { query: name })).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("fills the macro bar and puts it back", async ({ page, run }) => {
  const before = await run("get_hotbar");
  const free = [41, 42, 43].filter((slot) => !before.some((b: any) => b.slot === slot));
  const macro = await run("create_document", { documentName: "Macro", data: { name: "Say hi", type: "chat", command: "hi" } });
  const itemType = await page.evaluate(`({ dnd5e: "weapon", pf2e: "weapon", swade: "weapon" })[game.system.id]`);
  const actorType = await page.evaluate("Object.keys(CONFIG.Actor.dataModels)[0]");
  const actor = await run("create_document", { documentName: "Actor", data: { name: "Bar test", type: actorType, items: [{ name: "Test blade", type: itemType }] } });
  const item = await page.evaluate(`fromUuidSync("${actor.uuid}").items.contents[0].uuid`);
  const journal = await run("write_journal", { name: "Bar notes", pages: [{ name: "One", html: "<p>Hi</p>" }] }).catch(() => null);

  const slots = [{ slot: free[0], uuid: macro.uuid }, { slot: free[1], uuid: item }, { slot: free[2], uuid: actor.uuid }];
  const { hotbar } = await run("set_hotbar", { slots });
  const names = Object.fromEntries(hotbar.map((b: any) => [b.slot, b.name]));
  expect(names[free[0]!]).toBe("Say hi");
  expect(names[free[1]!]).toContain("Test blade");
  expect(names[free[2]!]).toContain("Bar test");
  await run("undo_last_change");
  expect(await run("get_hotbar")).toEqual(before);
  for (const doc of [macro, actor, journal]) if (doc?.uuid) await run("delete_document", { uuid: doc.uuid });
});

test("runs the table: pause, scenes and roll tables", async ({ page, run }) => {
  expect(await run("pause_game", { paused: true })).toEqual({ paused: true });
  expect(await run("pause_game", { paused: false })).toEqual({ paused: false });

  const welcome = await page.evaluate("game.scenes.active.uuid");
  const scene = await run("create_scene", { name: `Camp ${unique()}` });
  const other = await run("create_scene", { name: `Cave ${unique()}` });
  expect((await run("search_documents", { documentName: "Scene", query: scene.name })).results.map((s: any) => s.uuid)).toEqual([scene.uuid]);
  expect(await run("show_scene", { sceneUuid: scene.uuid })).toMatchObject({ shown: true });

  // Undoing a new scene goes back to the one before, for the players too.
  const showing = () => page.evaluate("[canvas.scene?.id, game.scenes.active?.id]");
  await run("show_scene", { sceneUuid: other.uuid, activate: true });
  await run("show_scene", { sceneUuid: scene.uuid });
  const before = await showing();
  await run("create_scene", { name: `Mistake ${unique()}`, activate: true });
  expect(await showing()).not.toEqual(before);
  await run("undo_last_change");
  expect(await showing()).toEqual(before);

  const table = await run("create_document", {
    documentName: "RollTable",
    data: { name: "Weather", formula: "1d1", results: [{ type: "text", description: "<p>Heavy rain</p>", range: [1, 1] }] },
  });
  expect(await run("roll_table", { tableUuid: table.uuid })).toMatchObject({ table: "Weather", total: 1, results: [{ text: "Heavy rain" }] });
  await expect(run("show_to_players", { image: "icons/svg/book.svg" })).rejects.toThrow("online");
  await run("show_scene", { sceneUuid: welcome, activate: true }); // Without an active scene the next login has no map.
  for (const { uuid } of [table, other, scene]) await run("delete_document", { uuid });
  expect(await page.evaluate("game.paused")).toBe(false);
});

test("lists modules and refuses unknown ones", async ({ run }) => {
  expect(Array.isArray(await run("list_modules"))).toBe(true);
  await expect(run("set_modules", { enable: ["no-such-module"] })).rejects.toThrow("is installed");
});

test("switches a module, which holds after a reload", async ({ page, run }) => {
  const importer = async (run: any) => (await run("list_modules", { query: "dd-import" }))[0];
  const { active } = await importer(run);
  const change = { [active ? "disable" : "enable"]: ["dd-import"] };
  expect(await run("set_modules", change)).toMatchObject({ changed: [{ id: "dd-import", on: !active }] });
  expect(await importer(run)).toMatchObject({ active, afterReload: !active });
  await run("undo_last_change");
  expect((await importer(run)).afterReload).toBeUndefined();

  await run("set_modules", change);
  const reloaded = page.waitForEvent("load");
  await run("reload_game", { everyone: true });
  await reloaded;
  await page.waitForFunction("typeof game !== 'undefined' && game.ready");
  expect(await page.evaluate("game.modules.get('dd-import').active")).toBe(!active);
  await page.evaluate(`game.settings.set("core", "moduleConfiguration", { ...game.settings.get("core", "moduleConfiguration"), "dd-import": ${active} })`);
});
