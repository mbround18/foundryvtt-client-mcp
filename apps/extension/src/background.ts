// Owns the pairing token and the WebSocket to the local MCP server, and routes requests to the Foundry tab in use.
import {
  CloseCode,
  DEFAULT_PORT,
  PROTOCOL_VERSION,
  type FromBrowser,
  type FromServer,
  type Response,
} from "@foundryvtt-client-mcp/contract/wire";
import type { Status } from "./messages.ts";

const RETRY_MS = 3_000;

type Port = browser.runtime.Port;
const tabs = new Map<number, Port>();
const inFlight = new Map<string, Port>();
let activeTab: number | undefined;
let socket: WebSocket | undefined;
let retry: ReturnType<typeof setTimeout> | undefined;
let settings = { token: "", enabled: true, port: DEFAULT_PORT };
let status: Status = { state: "no-tab" };

function setStatus(next: Status) {
  status = next;
  void browser.browserAction.setBadgeBackgroundColor({ color: next.state === "connected" ? "#2e7d32" : "#b3261e" });
  void browser.browserAction.setBadgeText({ text: next.state === "connected" ? "on" : next.state === "refused" ? "!" : "" });
}

const send = (message: FromBrowser) => {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
};

/** Drop any connection and, if everything needed is in place, dial again. */
function reconnect() {
  clearTimeout(retry);
  const old = socket;
  socket = undefined;
  old?.close();
  if (!settings.enabled) return setStatus({ state: "off" });
  if (!settings.token) return setStatus({ state: "no-token" });
  if (!tabs.size) return setStatus({ state: "no-tab" });

  setStatus({ state: "connecting" });
  const ws = new WebSocket(`ws://127.0.0.1:${settings.port}`);
  socket = ws;
  ws.onopen = () => {
    const page = tabs.get(activeTab ?? -1)?.sender?.url ?? "";
    send({ type: "hello", protocol: PROTOCOL_VERSION, token: settings.token, page });
  };
  ws.onmessage = ({ data }) => {
    if (ws !== socket) return;
    const message = JSON.parse(data) as FromServer;
    if (message.type === "welcome") return setStatus({ state: "connected" });
    const port = tabs.get(activeTab ?? -1);
    if (!port) return send({ type: "response", id: message.id, ok: false, error: "The Foundry tab was closed." });
    inFlight.set(message.id, port);
    port.postMessage(message);
  };
  ws.onclose = ({ code, reason }) => {
    if (ws !== socket) return;
    socket = undefined;
    // Retrying cannot fix these, and two browsers would otherwise keep evicting each other.
    if (Object.values(CloseCode).includes(code as never)) return setStatus({ state: "refused", detail: reason });
    setStatus({ state: "connecting" });
    retry = setTimeout(reconnect, RETRY_MS);
  };
}

browser.runtime.onConnect.addListener((port) => {
  const tabId = port.sender?.tab?.id;
  if (port.name !== "foundry" || tabId === undefined) return;
  tabs.set(tabId, port);
  activeTab = tabId;
  if (!socket) reconnect();

  port.onMessage.addListener((message) => {
    const response = message as Response;
    // Only the tab that was asked may answer, and only once.
    if (inFlight.get(response.id) !== port) return;
    inFlight.delete(response.id);
    send(response);
  });
  port.onDisconnect.addListener(() => {
    for (const [id, owner] of inFlight) {
      if (owner !== port) continue;
      inFlight.delete(id);
      send({ type: "response", id, ok: false, error: "The Foundry tab closed or reloaded before answering." });
    }
    if (tabs.get(tabId) !== port) return;
    tabs.delete(tabId);
    if (activeTab === tabId) activeTab = [...tabs.keys()].at(-1);
    if (!tabs.size) reconnect();
  });
});

browser.tabs.onActivated.addListener(({ tabId }) => {
  if (tabs.has(tabId)) activeTab = tabId;
});

browser.runtime.onMessage.addListener((message: { type: "status" | "reconnect" }) => {
  if (message.type === "reconnect") reconnect();
  return Promise.resolve(status);
});

async function loadSettings() {
  settings = { ...settings, ...(await browser.storage.local.get(["token", "enabled", "port"])) };
  reconnect();
}
browser.storage.onChanged.addListener(loadSettings);
void loadSettings();
