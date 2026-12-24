import { DEFAULT_PORT } from "@foundryvtt-client-mcp/contract/wire";
import type { Status } from "./messages.ts";
import { siteOf } from "./sites.ts";

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = element<HTMLFormElement>("settings");
const enabled = element<HTMLInputElement>("enabled");
const access = element<HTMLFormElement>("access");
const site = element<HTMLInputElement>("site");
const port = element<HTMLInputElement>("port");

const LABELS: Record<Status["state"], string> = {
  off: "Turned off.",
  "no-tab": "Open your Foundry game in a tab, and allow its site below.",
  connecting: "Waiting for Claude. Is a Claude session running?",
  connected: "Connected.",
  refused: "Refused by the server.",
};

async function refresh() {
  const { state, detail } = (await browser.runtime.sendMessage({ type: "status" })) as Status;
  element("status").textContent = detail ? `${LABELS[state]} ${detail}.` : LABELS[state];
  element("status").dataset.state = state;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  await browser.storage.local.set({ port: port.valueAsNumber });
  await browser.runtime.sendMessage({ type: "reconnect" });
  await refresh();
});
access.addEventListener("submit", (event) => {
  event.preventDefault();
  // Must be asked for directly in the click. Firefox may close this popup; the background script takes it from there.
  void browser.permissions.request({ origins: [siteOf(site.value)] });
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
