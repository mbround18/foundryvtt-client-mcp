// The whole path in a real Firefox: MCP client -> server -> WebSocket -> extension -> page globals and back.
// Uses Selenium because Playwright cannot install extensions in Firefox. The Foundry page here is a stand-in.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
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
const serverPath = join(here, "../../server/dist/index.mjs");

const page = `<!doctype html><title>Fake Foundry</title><script>
  let game = {
    ready: true, paused: false, user: { name: "Mo", isGM: false, character: null }, users: [],
    world: { title: "Test World" }, system: { id: "swade", title: "SWADE", version: "6" }, release: { version: "14.371" },
  };
  const documentClass = { canUserCreate: () => true };
  var CONFIG = { Actor: { documentClass }, Item: { documentClass }, JournalEntry: { documentClass } };
  var CONST = {}, foundry = {}, canvas = {};
</script>`;

let tmp, site, driver, mcp, base, env;
let nextId = 1;
const waiting = new Map();

const request = (method, params) =>
  new Promise((resolve) => {
    const id = nextId++;
    waiting.set(id, resolve);
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
const status = async () => (await request("tools/call", { name: "foundry_status", arguments: {} })).result;

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), "foundry-mcp-"));
  const extension = join(tmp, "extension");
  execFileSync("node", [join(here, "../build.mjs")], {
    env: { ...process.env, FOUNDRY_SITES: "http://localhost/game", EXTENSION_OUT: extension },
  });

  site = createServer((_req, res) => res.setHeader("content-type", "text/html").end(page));
  await new Promise((resolve) => site.listen(0, "localhost", resolve));
  base = `http://localhost:${site.address().port}`;

  env = { ...process.env, XDG_CONFIG_HOME: tmp, FOUNDRY_MCP_PORT: PORT };
  mcp = spawn("node", [serverPath], { env, stdio: ["pipe", "pipe", "inherit"] });
  createInterface({ input: mcp.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message);
  });
  await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "e2e", version: "0" },
  });
  mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);

  const options = new firefox.Options().addArguments("-headless");
  options.setPreference("extensions.webextensions.uuids", JSON.stringify({ "foundryvtt-client-mcp@mbround18": UUID }));
  const service = new firefox.ServiceBuilder().addArguments("--allow-system-access");
  driver = await new Builder().forBrowser("firefox").setFirefoxOptions(options).setFirefoxService(service).build();
  await driver.installAddon(extension, true);
});

after(async () => {
  await driver?.quit();
  mcp?.kill();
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
  const { result } = await request("tools/list", {});
  assert.ok(result.tools.length >= 15);
  assert.equal(result.tools.find((t) => t.name === "delete_document").annotations.destructiveHint, true);
});

test("pairs, reaches the page's game object, and follows the tab away and back", async () => {
  assert.match((await status()).content[0].text, /No Foundry tab is connected/);

  await driver.get(`${base}/game?x=1`);
  const gameTab = await driver.getWindowHandle();
  await openPopupInTab(gameTab);
  await popupShows("no-token");

  await driver.findElement(By.id("port")).clear();
  await driver.findElement(By.id("port")).sendKeys(PORT);
  await driver.findElement(By.id("token")).sendKeys("wrong");
  await driver.findElement(By.css("button")).click();
  await popupShows("refused");

  const token = execFileSync("node", [serverPath, "token"], { env, encoding: "utf8" }).trim();
  await driver.findElement(By.id("token")).clear();
  await driver.findElement(By.id("token")).sendKeys(token);
  await driver.findElement(By.css("button")).click();
  await popupShows("connected");

  const result = await status();
  assert.equal(result.isError, undefined, result.content[0].text);
  const report = JSON.parse(result.content[0].text);
  assert.equal(report.user.name, "Mo");
  assert.equal(report.system.id, "swade");

  const popupTab = await driver.getWindowHandle();
  await driver.switchTo().window(gameTab);
  await driver.get(`${base}/elsewhere`);
  await driver.switchTo().window(popupTab);
  await popupShows("no-tab");
  assert.match((await status()).content[0].text, /No Foundry tab is connected/);

  await driver.switchTo().window(gameTab);
  await driver.navigate().back();
  await driver.switchTo().window(popupTab);
  await popupShows("connected");
  assert.equal((await status()).isError, undefined);
});
