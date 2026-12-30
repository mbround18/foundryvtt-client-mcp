import { beforeEach, expect, test, vi } from "vitest";

type Listener = (...args: any[]) => unknown;
const event = () => {
  const listeners: Listener[] = [];
  return { addListener: (listener: Listener) => void listeners.push(listener), fire: (...args: any[]) => listeners.map((l) => l(...args)) };
};

class FakeSocket {
  static readonly OPEN = 1;
  static last: FakeSocket;
  static count = 0;
  closed = false;
  readonly readyState = 1;
  readonly sent: any[] = [];
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  constructor() {
    FakeSocket.last = this;
    FakeSocket.count++;
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
  }
  receive(message: object) {
    this.onmessage!({ data: JSON.stringify(message) });
  }
}

let onConnect: ReturnType<typeof event>;
let onMessage: ReturnType<typeof event>;
let openTabs: { url: string; status: string }[];

beforeEach(async () => {
  vi.resetModules();
  onConnect = event();
  onMessage = event();
  openTabs = [];
  FakeSocket.count = 0;
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("browser", {
    browserAction: { setBadgeBackgroundColor: async () => {}, setBadgeText: async () => {}, setTitle: async () => {} },
    permissions: { getAll: async () => ({ origins: ["https://game.test/*"] }), contains: async () => true, onAdded: event(), onRemoved: event() },
    runtime: { onConnect, onMessage, getManifest: () => ({ version: "1.2.3" }), getURL: (path: string) => `moz-extension://id/${path}` },
    scripting: { unregisterContentScripts: async () => {}, registerContentScripts: async () => {} },
    storage: { local: { get: async () => ({}) }, onChanged: event() },
    tabs: { query: async () => openTabs, onActivated: event() },
  });
  await import("./background.ts");
  await new Promise((resolve) => setTimeout(resolve));
});

/** A game tab connected to a server that has welcomed the extension. */
function game() {
  const onMessage = event();
  const asked: any[] = [];
  const port = { name: "foundry", sender: { url: "https://game.test/game", tab: { id: 7 } }, onMessage, onDisconnect: event(), postMessage: (m: any) => asked.push(m), disconnect() {} };
  onConnect.fire(port);
  const socket = FakeSocket.last;
  socket.onopen!();
  socket.receive({ type: "welcome" });
  socket.sent.length = 0;
  return { socket, asked, answer: (message: unknown) => onMessage.fire(message) };
}

const request = { type: "request", id: "r1", tool: "get_document", args: {} };

test("passes on an answer from the game once", () => {
  const { socket, answer } = game();
  socket.receive(request);
  answer({ type: "response", id: "r1", ok: true, result: { a: 1 } });
  answer({ type: "response", id: "r1", ok: true, result: { a: 2 } });
  expect(socket.sent).toEqual([{ type: "response", id: "r1", ok: true, result: { a: 1 } }]);
});

test("a game page cannot pass off another kind of message as its answer", () => {
  for (const forged of [{ type: "install_update", version: "0.1.0" }, { type: "list_versions" }, { type: "features", features: ["x"] }]) {
    const { socket, answer } = game();
    socket.receive(request);
    answer({ id: "r1", ...forged });
    expect(socket.sent).toEqual([{ type: "response", id: "r1", ok: false, error: expect.any(String) }]);
  }
});

test("a failed answer carries only its error text", () => {
  const { socket, answer } = game();
  socket.receive(request);
  answer({ type: "response", id: "r1", ok: false, error: "No such document.", version: "0.1.0" });
  expect(socket.sent).toEqual([{ type: "response", id: "r1", ok: false, error: "No such document." }]);
});

test("reports features only when the page gave a list of names", () => {
  const { socket, asked, answer } = game();
  const { id } = asked[0];
  for (const result of [null, "dice", { includes: 1 }, [1], undefined]) answer({ type: "response", id, ok: true, result });
  answer(null);
  expect(socket.sent).toEqual([]);
  answer({ type: "response", id, ok: true, result: ["dice"] });
  expect(socket.sent).toEqual([{ type: "features", features: ["dice"], version: "1.2.3" }]);
});

const POPUP = "moz-extension://id/popup.html";
function openPopup(url = POPUP) {
  const onDisconnect = event();
  onConnect.fire({ name: "popup", sender: { url }, onDisconnect, disconnect() {} });
  return () => onDisconnect.fire();
}
const status = async () => (await onMessage.fire({ type: "status" }, { url: POPUP })[0]) as any;
const info = { type: "server", version: "0.1.3" };

test("reaches the server without a game, but only while the popup is open", async () => {
  expect(FakeSocket.count).toBe(0);
  const close = openPopup();
  const socket = FakeSocket.last;
  socket.onopen!();
  expect(socket.sent).toEqual([{ type: "hello", protocol: 2, page: "" }]);
  socket.receive({ type: "welcome" });
  socket.receive(info);
  expect(await status()).toEqual({ state: "no-tab", server: info });
  onMessage.fire({ type: "install_update", version: "0.1.4" }, { url: POPUP });
  expect(socket.sent.at(-1)).toEqual({ type: "install_update", version: "0.1.4" });
  close();
  expect(socket.closed).toBe(true);
  expect(await status()).toEqual({ state: "no-tab", server: undefined });
});

test("a web page cannot pose as the popup to open a connection", () => {
  openPopup("https://game.test/game");
  expect(FakeSocket.count).toBe(0);
});

test("a game joined while the popup is open uses its connection, and keeps it when the popup closes", async () => {
  const close = openPopup();
  const { socket } = game();
  close();
  expect([FakeSocket.count, socket.closed]).toEqual([1, false]);
  expect((await status()).state).toBe("connected");
});

test("says what is missing: joining the game, or reloading its tab", async () => {
  const at = async (url: string, loading = "complete") => {
    openTabs = [{ url, status: loading }];
    return (await status()).state;
  };
  expect(await at("https://game.test/join")).toBe("login");
  expect(await at("https://game.test/prefix/join?x=1")).toBe("login");
  expect(await at("https://game.test/game")).toBe("reload");
  expect(await at("https://game.test/game", "loading")).toBe("no-tab");
  expect(await at("https://game.test/games")).toBe("no-tab");
});

test("a call without a game waits for one, then says why there is none", async () => {
  vi.useFakeTimers();
  try {
    openPopup();
    const socket = FakeSocket.last;
    socket.onopen!();
    socket.receive({ type: "welcome" });
    openTabs = [{ url: "https://game.test/join", status: "complete" }];
    socket.receive(request);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(socket.sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(socket.sent.at(-1)).toMatchObject({ id: "r1", ok: false, error: expect.stringContaining("login page") });
    socket.receive({ ...request, id: "r2" });
    await vi.advanceTimersByTimeAsync(1_000);
    const { asked } = game();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(asked.at(-1)).toMatchObject({ id: "r2" });
  } finally {
    vi.useRealTimers();
  }
});
