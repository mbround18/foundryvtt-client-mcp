import { DEFAULT_PORT } from "@foundryvtt-client-mcp/contract/wire";
import type { FromPopup, Report, Status } from "./messages.ts";
import { siteOf } from "./sites.ts";

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = element<HTMLFormElement>("settings");
const enabled = element<HTMLInputElement>("enabled");
const access = element<HTMLFormElement>("access");
const site = element<HTMLInputElement>("site");
const port = element<HTMLInputElement>("port");

const install = element<HTMLButtonElement>("install");
const RELEASES = "https://github.com/mbround18/foundryvtt-client-mcp/releases";

const LABELS: Record<Status["state"], string> = {
  off: "Turned off.",
  "no-tab": "Open your Foundry game in a tab, and allow its site below.",
  connecting: "Waiting for Claude. Is a Claude session running?",
  connected: "Connected.",
  refused: "Refused by the server.",
};

const ask = (message: FromPopup): Promise<Report> => browser.runtime.sendMessage(message);

function showUpdate({ server }: Report) {
  const update = server?.update;
  element("update").hidden = !update;
  if (!server || !update) return;
  const version = update.state === "blocked" ? undefined : update.version;
  const title = {
    available: `Server update: ${server.version} → ${version}`,
    installing: `Installing server ${version}…`,
    installed: `Server ${version} is installed`,
    blocked: "Server update refused",
  }[update.state];
  // Only on a change, so screen readers are not told every second.
  if (element("update-title").textContent !== title) element("update-title").textContent = title;
  element("update-problem").textContent = update.problem ?? "";
  element("update-next").hidden = update.state !== "installed";
  element("update-about").hidden = !version;
  if (update.state !== "blocked") {
    element("update-date").textContent = new Date(`${update.date}T12:00`).toLocaleDateString(undefined, { dateStyle: "medium" });
  }
  element<HTMLAnchorElement>("update-notes").href = `${RELEASES}/tag/v${version}`;
  install.hidden = update.state !== "available";
  install.textContent = update.problem ? "Try again" : "Update server";
  install.value = version ?? "";
}

async function refresh() {
  const report = await ask({ type: "status" });
  const { state, detail } = report;
  showUpdate(report);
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
install.addEventListener("click", async () => {
  await ask({ type: "install_update", version: install.value });
  await refresh();
});
enabled.addEventListener("change", () => browser.storage.local.set({ enabled: enabled.checked }));

async function load() {
  const saved = await browser.storage.local.get({ enabled: true, port: DEFAULT_PORT });
  enabled.checked = saved.enabled;
  port.valueAsNumber = saved.port;
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (tab?.url?.startsWith("http")) site.value = new URL(tab.url).origin;
  await refresh();
}
void load();
setInterval(refresh, 1_000);
