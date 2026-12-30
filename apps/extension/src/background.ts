// Owns the WebSocket to the local MCP server, and routes requests to the Foundry tab in use.
import {
  CloseCode,
  DEFAULT_PORT,
  PROTOCOL_VERSION,
  isFeatureList,
  type Features,
  type FeaturesRequest,
  type FromBrowser,
  type FromServer,
  type Response,
  type ServerInfo,
} from "@foundryvtt-client-mcp/contract/wire";
import type { FromPopup, Report, Status } from "./messages.ts";
import { gamePages, siteOf } from "./sites.ts";

const RETRY_MS = 3_000;

type Port = browser.runtime.Port;
const tabs = new Map<number, Port>();
const inFlight = new Map<string, Port>();
const featuresOf = new Map<Port, Features["features"]>();
let activeTab: number | undefined;
let socket: WebSocket | undefined;
let retry: ReturnType<typeof setTimeout> | undefined;
let settings = { enabled: true, port: DEFAULT_PORT };
let status: Status = { state: "no-tab" };
let server: ServerInfo | undefined;

function setStatus(next: Status) {
  status = next;
  if (next.state !== "connected") server = undefined;
  const update = server?.update?.state === "available";
  const connected = next.state === "connected";
  void browser.browserAction.setBadgeBackgroundColor({ color: update ? "#1565c0" : connected ? "#2e7d32" : "#b3261e" });
  void browser.browserAction.setBadgeText({ text: update ? "new" : connected ? "on" : next.state === "refused" ? "!" : "" });
  void browser.browserAction.setTitle({ title: update ? "Claude for Foundry VTT: a server update is available" : null });
}

/**
 * Rebuild an answer from the parts it may have. Any script in the game page can write one, and the server
 * takes other kinds of message from here, such as "install_update", as the user's own choice in the popup.
 */
function cleanAnswer(id: string, answer: Partial<Record<string, unknown>>): Response {
  if (answer.type === "response" && answer.ok === true) return { type: "response", id, ok: true, result: answer.result };
  const error = answer.type === "response" && typeof answer.error === "string" ? answer.error : "The Foundry tab gave an answer that could not be read.";
  return { type: "response", id, ok: false, error };
}

const send = (message: FromBrowser) => {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
};

/** Tell the server what the game in use can do, once that game has said so. */
function announce() {
  const features = featuresOf.get(tabs.get(activeTab ?? -1)!);
  if (features && status.state === "connected") send({ type: "features", features, version: browser.runtime.getManifest().version });
}

/** Drop any connection and, if everything needed is in place, dial again. */
function reconnect() {
  clearTimeout(retry);
  const old = socket;
  socket = undefined;
  old?.close();
  if (!settings.enabled) return setStatus({ state: "off" });
  if (!tabs.size) return setStatus({ state: "no-tab" });

  setStatus({ state: "connecting" });
  const ws = new WebSocket(`ws://127.0.0.1:${settings.port}`);
  socket = ws;
  ws.onopen = () => {
    const page = tabs.get(activeTab ?? -1)?.sender?.url ?? "";
    send({ type: "hello", protocol: PROTOCOL_VERSION, page });
  };
  ws.onmessage = ({ data }) => {
    if (ws !== socket) return;
    const message = JSON.parse(data) as FromServer;
    if (message.type === "welcome") {
      setStatus({ state: "connected" });
      return announce();
    }
    if (message.type === "server") {
      server = message;
      return setStatus(status);
    }
    if (message.type !== "request") return;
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

  const question: FeaturesRequest = { type: "request", id: `features-${tabId}`, tool: "list_features", args: null };
  port.onMessage.addListener((message) => {
    const answer = (message ?? {}) as Partial<Record<string, unknown>>;
    if (answer.id === question.id) {
      if (answer.ok !== true || !isFeatureList(answer.result)) return;
      featuresOf.set(port, answer.result);
      return announce();
    }
    // Only the tab that was asked may answer, and only once.
    const id = answer.id as string;
    if (inFlight.get(id) !== port) return;
    inFlight.delete(id);
    send(cleanAnswer(id, answer));
  });
  port.onDisconnect.addListener(() => forget(tabId, port));
  port.postMessage(question);
  announce();
});

function forget(tabId: number, port: Port) {
  featuresOf.delete(port);
  for (const [id, owner] of inFlight) {
    if (owner !== port) continue;
    inFlight.delete(id);
    send({
      type: "response",
      id,
      ok: false,
      error: "The Foundry tab closed or reloaded before answering. If this was a change, check whether it was applied.",
    });
  }
  if (tabs.get(tabId) !== port) return;
  tabs.delete(tabId);
  if (activeTab === tabId) activeTab = [...tabs.keys()].at(-1);
  announce();
  if (!tabs.size) reconnect();
}

/** Run on exactly the sites the user has allowed. Firefox's own permission list is the only record of them. */
async function syncSites() {
  const { origins = [] } = await browser.permissions.getAll();
  const matches = origins.flatMap(gamePages);

  await browser.scripting.unregisterContentScripts();
  if (matches.length) {
    const common = { matches, runAt: "document_idle", persistAcrossSessions: false } as const;
    await browser.scripting.registerContentScripts([
      { ...common, id: "page", js: ["page.js"], world: "MAIN" },
      { ...common, id: "content", js: ["content.js"] },
    ]);
  }

  for (const [tabId, port] of tabs) {
    if (await browser.permissions.contains({ origins: [siteOf(port.sender?.url ?? "")] })) continue;
    port.disconnect();
    forget(tabId, port);
  }
  // Registration only affects later page loads; reach games that are already open.
  for (const { id } of matches.length ? await browser.tabs.query({ url: matches }) : []) {
    if (id === undefined || tabs.has(id)) continue;
    try {
      await browser.scripting.executeScript({ target: { tabId: id }, files: ["page.js"], world: "MAIN" });
      await browser.scripting.executeScript({ target: { tabId: id }, files: ["content.js"] });
    } catch (error) {
      console.warn("Could not reach an open tab; reload it.", error);
    }
  }
}
let syncing = Promise.resolve();
const queueSync = () => {
  syncing = syncing.then(syncSites).catch(console.error);
};
browser.permissions.onAdded.addListener(queueSync);
browser.permissions.onRemoved.addListener(queueSync);
queueSync();

browser.tabs.onActivated.addListener(({ tabId }) => {
  if (!tabs.has(tabId) || tabId === activeTab) return;
  activeTab = tabId;
  announce();
});

browser.runtime.onMessage.addListener((message: FromPopup, sender: browser.runtime.MessageSender) => {
  // Scripts in game tabs can send messages here too; only the popup may speak for the user.
  if (sender.url !== browser.runtime.getURL("popup.html")) return;
  if (message.type === "reconnect") reconnect();
  if (message.type === "list_versions" || message.type === "install_update") send(message as FromBrowser);
  return Promise.resolve<Report>({ ...status, server });
});

async function loadSettings() {
  settings = { ...settings, ...(await browser.storage.local.get(["enabled", "port"])) };
  reconnect();
}
browser.storage.onChanged.addListener(loadSettings);
void loadSettings();
