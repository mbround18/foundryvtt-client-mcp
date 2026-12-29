import { beforeEach, expect, test, vi } from "vitest";

type Listener = (...args: any[]) => unknown;
const event = () => {
  const listeners: Listener[] = [];
  return { addListener: (listener: Listener) => void listeners.push(listener), fire: (...args: any[]) => listeners.map((l) => l(...args)) };
};

class FakeSocket {
  static readonly OPEN = 1;
  static last: FakeSocket;
  readonly readyState = 1;
  readonly sent: any[] = [];
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  constructor() {
    FakeSocket.last = this;
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {}
  receive(message: object) {
    this.onmessage!({ data: JSON.stringify(message) });
  }
}

let onConnect: ReturnType<typeof event>;

beforeEach(async () => {
  vi.resetModules();
  onConnect = event();
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("browser", {
    browserAction: { setBadgeBackgroundColor: async () => {}, setBadgeText: async () => {}, setTitle: async () => {} },
    permissions: { getAll: async () => ({ origins: [] }), contains: async () => true, onAdded: event(), onRemoved: event() },
    runtime: { onConnect, onMessage: event(), getManifest: () => ({ version: "1.2.3" }), getURL: (path: string) => `moz-extension://id/${path}` },
    scripting: { unregisterContentScripts: async () => {} },
    storage: { local: { get: async () => ({}) }, onChanged: event() },
    tabs: { query: async () => [], onActivated: event() },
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
