// The whole path in a real Firefox: MCP client -> server -> WebSocket -> extension -> page globals and back.
// Uses Selenium because Playwright cannot install extensions in Firefox. The Foundry page here is a stand-in.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import { Builder, By, until } from "selenium-webdriver";
import firefox from "selenium-webdriver/firefox.js";

const UUID = "5b1f8a52-6a0e-4c0b-9d0e-3f6f3c1d2a77";
const PORT = "30199";
const here = import.meta.dirname;

const page = `<!doctype html><title>Fake Foundry</title><script>
  let game = {
    ready: true, paused: false, user: { name: "Mo", isGM: false, character: null }, users: [],
    world: { id: "w", title: "Test World" }, system: { id: "swade", title: "SWADE", version: "6" }, release: { version: "14.371" },
  };
  const documentClass = { canUserCreate: () => true };
  var CONFIG = { Actor: { documentClass }, Item: { documentClass }, JournalEntry: { documentClass } };
  var CONST = {}, canvas = {};

  // The Universal Battlemap Importer module, as far as the map tool uses it. Only switched on at /game?maps.
  var foundry = { applications: { apps: { FilePicker: { implementation: {
    browse: async () => ({ files: [] }), upload: async (_source, folder, file) => ({ path: folder + "/" + file.name + "?" + file.size }),
  } } } } };
  let created;
  var Hooks = { on: (_name, fn) => (created = fn), off() {} };
  class DDImporter {
    async _handleImport({ sceneName }, [{ image }]) {
      const walls = Object.assign([], { size: 0 });
      const scene = { id: "s", uuid: "Scene." + image.length, name: sceneName, walls, lights: { size: 0 } };
      created(Object.assign(scene, { update() {}, toObject: () => ({}), view: () => (canvas.scene = scene) }), {}, "mo");
    }
  }
  CONFIG.Scene = { documentClass };
  Object.assign(game.user, { id: "mo", can: () => location.search === "?maps" });
  Object.assign(game, { modules: new Map([["dd-import", { active: location.search === "?maps" }]]), settings: { get: () => ({}) } });
</script>`;

let tmp, serverPath, site, driver, mcp, base, newServer, oldServer;
/** What GitHub would serve: a newer server, signed with a key made for this test. */
const releases = {};

/** Starts a server the way a Claude session does. */
async function startSession() {
  const env = { ...process.env, FOUNDRY_MCP_PORT: PORT };
  const server = spawn("node", [serverPath], { env, stdio: ["pipe", "pipe", "inherit"] });
  const waiting = new Map();
  let nextId = 1;
  let changes = 0;
  createInterface({ input: server.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    if (message.method === "notifications/tools/list_changed") changes++;
    waiting.get(message.id)?.(message);
  });
  const request = (method, params) =>
    new Promise((resolve) => {
      const id = nextId++;
      waiting.set(id, resolve);
      server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "e2e", version: "0" },
  });
  server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  const toolChanges = () => changes;
  const names = async () => (await request("tools/list", {})).result.tools.map((t) => t.name);
  const status = async () => (await request("tools/call", { name: "foundry_status", arguments: {} })).result;
  return { request, status, names, toolChanges, stop: () => server.kill() };
}

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), "foundry-mcp-"));
  const extension = join(tmp, "extension");
  execFileSync("node", [join(here, "../build.mjs")], {
    env: { ...process.env, EXTENSION_OUT: extension, VERSION: "0.0.10" },
  });
  site = createServer((req, res) => {
    if (!req.url.startsWith("/releases/")) return res.setHeader("content-type", "text/html").end(page);
    const file = releases[req.url.slice("/releases/".length)];
    res.writeHead(file ? 200 : 404).end(file);
  });
  await new Promise((resolve) => site.listen(0, "localhost", resolve));
  base = `http://localhost:${site.address().port}`;

  const key = join(tmp, "key");
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]);
  const source = JSON.stringify({ url: `${base}/releases`, list: `${base}/releases/list`, keys: [readFileSync(`${key}.pub`, "utf8")] });
  const buildServer = (name, version) => {
    const out = join(tmp, name);
    const env = { ...process.env, SERVER_OUT: out, VERSION: version, TEST_SOURCE: source };
    execFileSync("node", [join(here, "../../server/build.mjs")], { env });
    return out;
  };
  serverPath = buildServer("server.mjs", "0.0.9");
  newServer = readFileSync(buildServer("new.mjs", "0.0.10"));
  const name = "foundryvtt-client-mcp.mjs";
  oldServer = readFileSync(buildServer("old.mjs", "0.0.8"));
  const listed = [];
  const publish = (version, server, ...folders) => {
    const files = { [name]: `sha256:${createHash("sha256").update(server).digest("hex")}` };
    const list = join(tmp, `release-${version}.json`);
    writeFileSync(list, JSON.stringify({ repo: "mbround18/foundryvtt-client-mcp", version, date: "2027-01-04", files }));
    execFileSync("ssh-keygen", ["-q", "-Y", "sign", "-f", key, "-n", "release@mbround18", list]);
    for (const folder of [`download/v${version}`, ...folders]) {
      releases[`${folder}/release.json`] = readFileSync(list);
      releases[`${folder}/release.json.sig`] = readFileSync(`${list}.sig`);
    }
    releases[`download/v${version}/${name}`] = server;
    const assets = [name, "release.json", "release.json.sig"].map((name) => ({ name }));
    listed.push({ tag_name: `v${version}`, draft: false, prerelease: false, published_at: "2027-01-04T10:00:00Z", assets });
  };
  publish("0.0.8", oldServer);
  publish("0.0.10", newServer, "latest/download");
  releases.list = JSON.stringify(listed);
  releases[`download/v0.0.10/${name}`] = "swapped by an attacker";

  mcp = await startSession();

  const options = new firefox.Options().addArguments("-headless");
  options.setPreference("extensions.webextensions.uuids", JSON.stringify({ "foundryvtt-client-mcp@mbround18": UUID }));
  // Firefox's own "allow access?" prompt cannot be clicked from WebDriver; this accepts it.
  options.setPreference("extensions.webextOptionalPermissionPrompts", false);
  const service = new firefox.ServiceBuilder().addArguments("--allow-system-access");
  driver = await new Builder().forBrowser("firefox").setFirefoxOptions(options).setFirefoxService(service).build();
  await driver.installAddon(extension, true);
});

after(async () => {
  await driver?.quit();
  mcp?.stop();
  site?.close();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

/** WebDriver may not navigate to extension pages, so the browser itself opens the tab. */
async function openPopupInTab(gameTab) {
  await driver.setContext(firefox.Context.CHROME);
  await driver.executeScript(
    `gBrowser.selectedTab = gBrowser.addTab(arguments[0], {
       triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });`,
    `moz-extension://${UUID}/popup.html`,
  );
  await driver.setContext(firefox.Context.CONTENT);
  const handles = await driver.wait(async () => {
    const all = await driver.getAllWindowHandles();
    return all.length > 1 && all;
  }, 10_000);
  await driver.switchTo().window(handles.find((h) => h !== gameTab));
}

const popupShows = async (state) =>
  driver.wait(until.elementLocated(By.css(`#status[data-state="${state}"]`)), 10_000);

test("lists the tools", async () => {
  const { result } = await mcp.request("tools/list", {});
  assert.ok(result.tools.length >= 30);
  assert.equal(result.tools.find((t) => t.name === "delete_document").annotations.destructiveHint, true);
});

test("reaches only an allowed site, follows the tab, and serves two sessions", async () => {
  assert.match((await mcp.status()).content[0].text, /No Foundry tab is connected/);

  await driver.get(`${base}/game?x=1`);
  const gameTab = await driver.getWindowHandle();
  await openPopupInTab(gameTab);
  await popupShows("no-tab");
  await driver.findElement(By.id("port")).clear();
  await driver.findElement(By.id("port")).sendKeys(PORT);
  await driver.findElement(By.css("#settings button")).click();
  await popupShows("no-tab");

  // The game is already open: allowing its site must reach it without a reload.
  await driver.findElement(By.id("site")).sendKeys(base);
  await driver.findElement(By.css("#access button")).click();
  await popupShows("connected");

  const result = await mcp.status();
  assert.equal(result.isError, undefined, result.content[0].text);
  const report = JSON.parse(result.content[0].text);
  assert.equal(report.user.name, "Mo");
  assert.equal(report.system.id, "swade");

  // A newer server is offered to the user, who alone can install it. A file that was swapped is refused.
  await driver.wait(async () => /version 0\.0\.10 .* is available/.test((await mcp.status()).content[1]?.text), 5_000);
  const popupText = (id, text) => driver.wait(until.elementTextContains(driver.findElement(By.id(id)), text), 10_000);
  await popupText("update-title", "0.0.9 → 0.0.10");
  await popupText("update-about", "Signed by the developer");
  if (process.env.POPUP_SHOT) writeFileSync(process.env.POPUP_SHOT, await driver.takeScreenshot(), "base64");
  const old = readFileSync(serverPath);
  await driver.findElement(By.id("install")).click();
  await popupText("update-problem", "does not match its signed checksum");
  assert.ok(readFileSync(serverPath).equals(old));
  releases["download/v0.0.10/foundryvtt-client-mcp.mjs"] = newServer;
  await driver.findElement(By.id("install")).click();
  await popupText("update-title", "0.0.10 is installed");
  assert.ok(readFileSync(serverPath).equals(newServer));

  // Any other signed version can be chosen as well.
  const pick = async (version) => {
    await driver.wait(until.elementLocated(By.css(`#version option[value="${version}"]`)), 10_000);
    await driver.wait(until.elementIsEnabled(driver.findElement(By.id("version"))), 10_000);
    await driver.findElement(By.css(`#version option[value="${version}"]`)).click();
  };
  await pick("0.0.8");
  await popupText("install", "Switch to 0.0.8");
  await popupText("update-hint", "Older than the one running");
  if (process.env.POPUP_SHOT) writeFileSync(`${process.env.POPUP_SHOT}.pick.png`, await driver.takeScreenshot(), "base64");
  await driver.findElement(By.id("install")).click();
  await popupText("update-title", "0.0.8 is installed");
  assert.ok(readFileSync(serverPath).equals(oldServer));
  await pick("0.0.10");
  await popupText("install", "Update server");
  await driver.findElement(By.id("install")).click();
  await popupText("update-title", "0.0.10 is installed");
  assert.ok(readFileSync(serverPath).equals(newServer));
  assert.match((await mcp.status()).content[1].text, /0\.0\.10.*is installed.*reconnect/);

  const popupTab = await driver.getWindowHandle();
  await driver.switchTo().window(gameTab);
  await driver.get(`${base}/elsewhere`);
  await driver.switchTo().window(popupTab);
  await popupShows("no-tab");
  assert.match((await mcp.status()).content[0].text, /No Foundry tab is connected/);

  await driver.switchTo().window(gameTab);
  await driver.navigate().back();
  await driver.switchTo().window(popupTab);
  await popupShows("connected");
  assert.equal((await mcp.status()).isError, undefined);

  // A tool that needs a module comes and goes with the game that has it, and Claude is told.
  assert.ok(!(await mcp.names()).includes("import_map"));
  assert.ok((await mcp.names()).includes("roll_trait"));
  assert.ok(!(await mcp.names()).includes("start_combat"), "only a GM can start a combat");
  assert.equal(mcp.toolChanges(), 1);
  const second = await startSession();
  await driver.switchTo().window(gameTab);
  await driver.get(`${base}/game?maps`);
  for (const session of [mcp, second]) {
    await driver.wait(async () => (await session.names()).includes("import_map"), 10_000);
    await driver.wait(async () => (await session.names()).includes("upload_files"), 10_000);
    assert.ok((await session.names()).includes("browse_files"));
    assert.equal(session.toolChanges(), 2);
  }
  // As large as real maps get, and through both sessions.
  const path = join(tmp, "Camp.dd2vtt");
  const image = "A".repeat(50_000_000);
  writeFileSync(path, JSON.stringify({ resolution: { map_size: { x: 9, y: 9 }, pixels_per_grid: 50 }, image }));
  const imported = (await second.request("tools/call", { name: "import_map", arguments: { path } })).result;
  assert.equal(imported.isError, undefined, imported.content[0].text);
  assert.equal(JSON.parse(imported.content[0].text).uuid, `Scene.${image.length}`);
  rmSync(path);
  // The largest upload the server lets through.
  const size = 90 * 1024 * 1024;
  const song = join(tmp, "Long.mp3");
  writeFileSync(song, Buffer.alloc(size, 1));
  const uploaded = (await second.request("tools/call", { name: "upload_files", arguments: { paths: [song] } })).result;
  assert.equal(uploaded.isError, undefined, uploaded.content[0].text);
  assert.equal(JSON.parse(uploaded.content[0].text).uploaded[0].path, `worlds/w/audio/Long.mp3?${size}`);
  rmSync(song);
  await driver.get(`${base}/game?x=1`);
  await driver.wait(async () => !(await mcp.names()).includes("import_map"), 10_000);

  try {
    const shared = await second.status();
    assert.equal(shared.isError, undefined);
    assert.equal(shared.content.length, 1, "the second session started on the new version, so there is nothing to say");
    mcp.stop();
    // The extension redials within a few seconds, and the second session has the port by then.
    await driver.wait(async () => !(await second.status()).isError, 15_000);
  } finally {
    second.stop();
  }
});
