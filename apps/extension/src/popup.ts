import { DEFAULT_PORT } from "@foundryvtt-client-mcp/contract/wire";
import { POPUP_PORT, type FromPopup, type Report, type Status } from "./messages.ts";
import { siteOf } from "./sites.ts";

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = element<HTMLFormElement>("settings");
const enabled = element<HTMLInputElement>("enabled");
const access = element<HTMLFormElement>("access");
const site = element<HTMLInputElement>("site");
const port = element<HTMLInputElement>("port");

const version = element<HTMLSelectElement>("version");
const install = element<HTMLButtonElement>("install");
const RELEASES = "https://github.com/mbround18/foundryvtt-client-mcp/releases";

const LABELS: Record<Status["state"], string> = {
  off: "Turned off.",
  "no-tab": "Log in to your Foundry game in a tab, and allow its site below.",
  login: "You are on Foundry's login page. Join the game there to connect.",
  reload: "Reload your Foundry tab to connect.",
  connecting: "Waiting for Claude. Is a Claude session running?",
  connected: "Connected.",
  refused: "Refused by the server.",
};

const ask = (message: FromPopup): Promise<Report> => browser.runtime.sendMessage(message);

/** Only on a change, so screen readers are not told every second. */
function setText(id: string, text: string) {
  if (element(id).textContent !== text) element(id).textContent = text;
}

const isRelease = (v: string) => /^\d+\.\d+\.\d+$/.test(v);
const isNewer = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true }) > 0;
const day = (date: string) => new Date(`${date}T12:00`).toLocaleDateString(undefined, { dateStyle: "medium" });

/** Fill the version menu, leaving it alone while nothing changed, as the user may have it open. */
let listed = "";
function fillVersions({ server }: Report) {
  const update = server?.update;
  const offer = update?.state === "available" ? update : undefined;
  const choices = [...(server?.versions?.list ?? [])];
  // Known before the list arrives, and all that servers up to 0.1.2 can do.
  if (offer && !choices.some((c) => c.version === offer.version)) choices.unshift({ version: offer.version, date: offer.date });
  const installed = update?.state === "installed" ? update.version : undefined;
  const empty = !server ? "Not connected" : !server.versions ? "Not available" : server.versions.problem ? "No list" : "Looking for versions…";
  const now = JSON.stringify([choices, server?.version, installed, empty]);
  if (now === listed) return;
  listed = now;
  const kept = version.dataset.chosen;
  version.replaceChildren(
    ...choices.map(({ version: v, date }) => {
      const option = document.createElement("option");
      option.value = v;
      option.textContent = `${v} · ${day(date)}${v === server?.version ? " (running)" : ""}`;
      return option;
    }),
  );
  // The newest comes first, so it is the default until the user chooses.
  const wanted = [kept, installed, choices[0]?.version].find((v) => choices.some((c) => c.version === v));
  if (wanted) version.value = wanted;
  else version.add(Object.assign(document.createElement("option"), { value: "", textContent: empty }));
}

function showServer(report: Report) {
  const { server } = report;
  fillVersions(report);
  const update = server?.update;
  const running = server?.version;
  const chosen = version.value;
  const verified = update?.state === "available" && update.version === chosen;

  let title = running ? `Server ${running}` : "Server: not connected";
  if (update?.state === "available") title = `Server update: ${running} → ${update.version}`;
  if (update?.state === "installing") title = `Installing server ${update.version}…`;
  if (update?.state === "installed") title = `Server ${update.version} is installed`;
  if (update?.state === "blocked") title = `Server ${running}: update refused`;
  setText("update-title", title);
  setText("update-problem", server?.versions?.problem ?? update?.problem ?? "");
  element("update-next").hidden = update?.state !== "installed";
  element("update-about").hidden = !chosen;
  setText("update-trust", verified ? "✓ Signed by the developer" : "Signature is checked first");
  element<HTMLAnchorElement>("update-notes").href = `${RELEASES}/tag/v${chosen}`;

  let hint = "";
  if (!running && ["no-tab", "login", "reload"].includes(report.state)) hint = "Start a Claude session to see its server here.";
  else if (running && !server.versions && !chosen)
    hint = isRelease(running)
      ? "This server is too old for the menu. A newer version appears here once it finds one."
      : "This session runs an older build. Reconnect it with /mcp in Claude Code to start the current one, then choose a version here.";
  else if (running && chosen && !isRelease(running)) hint = "This server was built from source. Installing a release replaces that build.";
  else if (running && chosen && isNewer(running, chosen)) hint = "Older than the one running, so newer tools and fixes will be missing.";
  setText("update-hint", hint);

  const busy = update?.state === "installing";
  version.disabled = busy || !chosen;
  install.disabled = busy || !chosen;
  const latest = chosen === version.options[0]?.value;
  let action = chosen || !running ? "Update server" : "Install latest";
  if (verified && update.problem) action = "Try again";
  else if (chosen && chosen === (update?.state === "installed" ? update.version : running)) action = `Reinstall ${chosen}`;
  else if (chosen && running && latest && !isRelease(running)) action = `Install latest (${chosen})`;
  else if (chosen && running && !(isRelease(running) && isNewer(chosen, running))) action = `Switch to ${chosen}`;
  setText("install", action);
}

/** Ask each server once for its versions, also when another one connects while the popup is open. */
let asked: string | undefined;
function askVersions({ server }: Report) {
  if (server && server.version !== asked) void ask({ type: "list_versions" });
  asked = server?.version;
}

async function refresh() {
  const report = await ask({ type: "status" });
  const { state, detail } = report;
  askVersions(report);
  showServer(report);
  element("status").textContent = detail ? `${LABELS[state]} ${detail}.` : LABELS[state];
  element("status").dataset.state = state;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  await browser.storage.local.set({ port: port.valueAsNumber });
  await ask({ type: "reconnect" });
  await refresh();
});
access.addEventListener("submit", (event) => {
  event.preventDefault();
  // Must be asked for directly in the click. Firefox may close this popup; the background script takes it from there.
  void browser.permissions.request({ origins: [siteOf(site.value)] });
});
version.addEventListener("change", () => {
  version.dataset.chosen = version.value;
  void refresh();
});
install.addEventListener("click", async () => {
  await ask({ type: "install_update", version: version.value });
  await refresh();
});
enabled.addEventListener("change", () => browser.storage.local.set({ enabled: enabled.checked }));

async function load() {
  // Has the background script reach the server for as long as this is open, even without a game.
  browser.runtime.connect({ name: POPUP_PORT });
  const saved = await browser.storage.local.get({ enabled: true, port: DEFAULT_PORT });
  enabled.checked = saved.enabled;
  port.valueAsNumber = saved.port;
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (tab?.url?.startsWith("http")) site.value = new URL(tab.url).origin;
  await refresh();
}
void load();
setInterval(refresh, 1_000);
