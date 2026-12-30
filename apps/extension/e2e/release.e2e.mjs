// What a player goes through on an update: signed releases from GitHub, in a real Firefox, at a real Foundry.
//   pnpm test:release                the previous release's server, and the last release's extension updated to this checkout
//   PUBLISHED=1 pnpm test:release    the same after publishing: from the release before to the newest one
// Runs on your own computer only, like test:foundry, because it needs your Foundry licence.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import { By, until } from "selenium-webdriver";
import { openPopupInTab, popupShows, popupText, PORT, startFirefox } from "./firefox.mjs";

const FOUNDRY = "http://localhost:30300";
const SERVER = "foundryvtt-client-mcp.mjs";
const EXTENSION = "claude-for-foundry.xpi";
const here = import.meta.dirname;
const foundry = (action) => execFileSync(join(here, "../../../scripts/real-foundry.sh"), [action], { stdio: "inherit" });

let tmp, newest, previous, driver, session, serverPath;

async function download(release, name, as) {
  const { browser_download_url: url, digest } = release.assets.find((asset) => asset.name === name);
  const response = await fetch(url);
  assert.ok(response.ok, `${url}: ${response.status}`);
  const file = Buffer.from(await response.arrayBuffer());
  assert.equal(`sha256:${createHash("sha256").update(file).digest("hex")}`, digest);
  writeFileSync(join(tmp, as), file);
  return join(tmp, as);
}

/** Starts the installed server the way a Claude session does. */
async function startSession() {
  const server = spawn("node", [serverPath], { env: { ...process.env, FOUNDRY_MCP_PORT: PORT }, stdio: ["pipe", "pipe", "inherit"] });
  const waiting = new Map();
  createInterface({ input: server.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message.result);
  });
  const send = (message) => server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  let id = 0;
  const request = (method, params) => new Promise((resolve) => (waiting.set(++id, resolve), send({ id, method, params })));
  await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "0" } });
  send({ method: "notifications/initialized" });
  return {
    status: () => request("tools/call", { name: "foundry_status", arguments: {} }),
    stop: () => new Promise((resolve) => (server.once("exit", resolve), server.kill())),
  };
}

async function joinGame() {
  await driver.get(`${FOUNDRY}/join`);
  await driver.wait(until.elementLocated(By.xpath("//select[@name='userId']/option[normalize-space()='Gamemaster']")), 15_000).click();
  await driver.findElement(By.css("button[name=join]")).click();
  await driver.wait(until.urlMatches(/\/game$/), 15_000);
  await driver.wait(() => driver.executeScript("return typeof game !== 'undefined' && !!game.ready"), 60_000);
}

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), "foundry-mcp-release-"));
  const response = await fetch("https://api.github.com/repos/mbround18/foundryvtt-client-mcp/releases?per_page=10");
  assert.ok(response.ok, `GitHub's list of releases: ${response.status}`);
  [newest, previous] = (await response.json()).filter((r) => !r.draft && !r.prerelease && r.assets.some((a) => a.name === "release.json"));
  serverPath = await download(previous, SERVER, "server.mjs");
  foundry("start");
  driver = await startFirefox();
});

after(async () => {
  await driver?.quit();
  await session?.stop();
  foundry("stop");
  rmSync(tmp, { recursive: true, force: true });
});

test("an update keeps the game connected, and the server can be updated from the login page", { timeout: 240_000 }, async () => {
  const published = !!process.env.PUBLISHED;
  const from = published ? previous : newest;
  await driver.installAddon(await download(from, EXTENSION, "from.xpi"), false);
  session = await startSession();

  await joinGame();
  const gameTab = await driver.getWindowHandle();
  const popup = async (use) => {
    await openPopupInTab(driver, gameTab);
    try {
      return await use(await driver.executeScript("return browser.runtime.getManifest().version"));
    } finally {
      await driver.close().catch(() => {});
      await driver.switchTo().window(gameTab);
    }
  };
  const type = async (id, text) => {
    const input = driver.findElement(By.id(id));
    await input.clear();
    await input.sendKeys(text);
  };
  await popup(async (version) => {
    assert.equal(`v${version}`, from.tag_name);
    await type("port", PORT);
    await driver.findElement(By.css("#settings button")).click();
    await type("site", FOUNDRY);
    await driver.findElement(By.css("#access button")).click();
    await popupShows(driver, "connected");
  });

  // Update the extension around the open game, as Firefox does. It must not need a reload.
  if (published) await driver.installAddon(await download(newest, EXTENSION, "to.xpi"), false);
  else {
    const extension = join(tmp, "extension");
    execFileSync("node", [join(here, "../build.mjs")], { env: { ...process.env, EXTENSION_OUT: extension, VERSION: "999.0.0" } });
    await driver.installAddon(extension, true);
  }
  await popup(async (version) => {
    assert.equal(version, published ? newest.tag_name.slice(1) : "999.0.0");
    await popupShows(driver, "connected");
  });
  const status = await session.status();
  assert.equal(status.isError, undefined, status.content[0].text);
  assert.match(status.content[0].text, /The Rusty Lantern/);

  // Back on the login page, as after a restart of Foundry: the popup says so, and the server can still be updated.
  await driver.get(`${FOUNDRY}/join`);
  const wanted = newest.tag_name.slice(1);
  await popup(async () => {
    await popupShows(driver, "login");
    await popupText(driver, "update-title", previous.tag_name.slice(1));
    await driver.wait(until.elementLocated(By.css(`#version option[value="${wanted}"]`)), 20_000).click();
    await driver.wait(until.elementIsEnabled(driver.findElement(By.id("install"))), 10_000).click();
    await popupText(driver, "update-title", `${wanted} is installed`);
  });
  const asset = newest.assets.find((a) => a.name === SERVER);
  assert.equal(`sha256:${createHash("sha256").update(readFileSync(serverPath)).digest("hex")}`, asset.digest);

  // The new server, after the /mcp the popup asks for.
  await session.stop();
  session = await startSession();
  await joinGame();
  await popup(async () => {
    await popupShows(driver, "connected");
    await popupText(driver, "update-title", `Server ${wanted}`);
  });
  const after = await session.status();
  assert.equal(after.isError, undefined, after.content[0].text);
});
