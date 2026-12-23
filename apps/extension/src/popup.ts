import { DEFAULT_PORT } from "@foundryvtt-client-mcp/contract/wire";
import type { Status } from "./messages.ts";

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = element<HTMLFormElement>("settings");
const enabled = element<HTMLInputElement>("enabled");
const token = element<HTMLInputElement>("token");
const port = element<HTMLInputElement>("port");

const LABELS: Record<Status["state"], string> = {
  off: "Turned off.",
  "no-token": "Paste your pairing token to get started.",
  "no-tab": "Open your Foundry game in a tab.",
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
  await browser.storage.local.set({ token: token.value.trim(), port: port.valueAsNumber });
  await browser.runtime.sendMessage({ type: "reconnect" });
  await refresh();
});
enabled.addEventListener("change", () => browser.storage.local.set({ enabled: enabled.checked }));

async function load() {
  const saved = await browser.storage.local.get({ token: "", enabled: true, port: DEFAULT_PORT });
  token.value = saved.token;
  enabled.checked = saved.enabled;
  port.valueAsNumber = saved.port;
  await refresh();
}
void load();
setInterval(refresh, 1_000);
