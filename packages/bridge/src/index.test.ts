import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { afterEach, expect, test, vi } from "vitest";
import { CloseCode, PROTOCOL_VERSION } from "@foundryvtt-client-mcp/contract";
import { WebSocket } from "ws";
import { Bridge } from "./index.ts";

const bridges: Bridge[] = [];
async function bridge(options = {}) {
  const b = new Bridge({ port: 0, connectWaitMs: 0, ...options });
  bridges.push(b);
  await b.start();
  return b;
}
afterEach(async () => {
  await Promise.all(bridges.splice(0).map((b) => b.stop()));
});

const dial = (b: Bridge, origin = "moz-extension://abc") => new WebSocket(`ws://127.0.0.1:${b.port}`, { origin });
const hello = (protocol = PROTOCOL_VERSION, page = "x") =>
  JSON.stringify({ type: "hello", protocol, page });

async function pair(b: Bridge, onRequest: (m: any, ws: WebSocket) => void = () => {}) {
  const ws = dial(b);
  await new Promise<void>((resolve) => {
    ws.on("open", () => ws.send(hello()));
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === "welcome") resolve();
      else onRequest(m, ws);
    });
  });
  return ws;
}
const closed = (ws: WebSocket) => new Promise<number>((resolve) => ws.on("close", resolve));

test("relays a call and its result", async () => {
  const b = await bridge();
  await pair(b, (m, ws) => ws.send(JSON.stringify({ type: "response", id: m.id, ok: true, result: { got: m.args } })));
  expect(await b.call("foundry_status", { a: 1 })).toEqual({ got: { a: 1 } });
});

test("passes the browser's error through", async () => {
  const b = await bridge();
  await pair(b, (m, ws) => ws.send(JSON.stringify({ type: "response", id: m.id, ok: false, error: "nope" })));
  await expect(b.call("foundry_status", {})).rejects.toThrow("nope");
});

test("refuses web page origins", async () => {
  const b = await bridge();
  const ws = dial(b, "https://evil.example");
  await new Promise<void>((resolve) => ws.on("error", () => resolve()));
  await expect(b.call("foundry_status", {})).rejects.toThrow("No Foundry tab");
});

test("refuses a stale protocol", async () => {
  const b = await bridge();
  const stale = dial(b);
  stale.on("open", () => stale.send(hello(0)));
  expect(await closed(stale)).toBe(CloseCode.badProtocol);
});

test("fails calls in flight when the tab goes away", async () => {
  const b = await bridge();
  await pair(b, (_m, ws) => ws.close());
  await expect(b.call("foundry_status", {})).rejects.toThrow("disconnected");
});

test("times out and warns the change may have landed", async () => {
  const b = await bridge({ timeoutMs: 20 });
  await pair(b);
  await expect(b.call("update_document", {})).rejects.toThrow("may still have been applied");
});

test("a newer browser replaces the older one", async () => {
  const b = await bridge();
  const first = closed(await pair(b));
  await pair(b);
  expect(await first).toBe(CloseCode.replaced);
});

test("a browser without a game does not take over from one with a game", async () => {
  const b = await bridge();
  const idle = () => {
    const ws = dial(b);
    ws.on("open", () => ws.send(hello(PROTOCOL_VERSION, "")));
    return ws;
  };
  const welcome = (ws: WebSocket) => new Promise((resolve) => ws.once("message", resolve));
  const first = idle();
  await welcome(first);
  const second = idle();
  expect(await closed(first)).toBe(CloseCode.replaced);
  // It joins a game later, over the same connection.
  second.on("message", (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.type === "request") echo(m, second);
  });
  const learned = vi.waitFor(() => expect(b.call("foundry_status", {})).resolves.toEqual({}));
  second.send(JSON.stringify({ type: "features", features: [] }));
  await learned;
  expect(await closed(idle())).toBe(CloseCode.replaced);
  expect(await b.call("foundry_status", { a: 1 })).toEqual({ a: 1 });
});

const echo = (m: any, ws: WebSocket) =>
  ws.send(JSON.stringify({ type: "response", id: m.id, ok: true, result: m.args }));

test("waits for a tab that is still connecting", async () => {
  const b = await bridge({ connectWaitMs: 2_000 });
  const call = b.call("foundry_status", { a: 1 });
  await pair(b, echo);
  expect(await call).toEqual({ a: 1 });
});

test("a second session shares the first one's tab, errors included", async () => {
  const first = await bridge();
  const second = await bridge({ port: first.port });
  await expect(second.call("foundry_status", {})).rejects.toThrow("No Foundry tab");
  await pair(first, echo);
  expect(await Promise.all([first.call("foundry_status", { n: 1 }), second.call("foundry_status", { n: 2 })])).toEqual([
    { n: 1 },
    { n: 2 },
  ]);
});

test("a waiting session takes the port over when the first one ends", async () => {
  const first = await bridge();
  const { port } = first;
  const second = await bridge({ port, connectWaitMs: 2_000 });
  const third = await bridge({ port, connectWaitMs: 2_000 });
  await first.stop();
  await expect
    .poll(async () => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}`, { origin: "moz-extension://abc" });
      return new Promise((resolve) => {
        ws.on("error", () => resolve(false));
        ws.on("open", () => ws.send(hello()));
        ws.on("message", (raw) => {
          const m = JSON.parse(raw.toString());
          if (m.type === "welcome") resolve(true);
          else echo(m, ws);
        });
      });
    })
    .toBe(true);
  expect(await second.call("foundry_status", { n: 2 })).toEqual({ n: 2 });
  expect(await third.call("foundry_status", { n: 3 })).toEqual({ n: 3 });
});

test("explains a port held by another program", async () => {
  const other = createServer((socket) => socket.end("nope")).listen(0, "127.0.0.1");
  await once(other, "listening");
  const b = new Bridge({ port: (other.address() as AddressInfo).port });
  await expect(b.start()).rejects.toThrow("in use by another program");
  other.close();
});

test("tells every session what the game can do, and remembers it while the tab reloads", async () => {
  const first = vi.fn();
  const owner = await bridge({ onFeatures: first });
  const ws = await pair(owner);
  ws.send(JSON.stringify({ type: "features", features: ["map-import"], version: "0.2.0" }));
  await vi.waitFor(() => expect(first).toHaveBeenCalledWith(["map-import"], "0.2.0"));
  ws.close();
  await closed(ws);
  expect(first).toHaveBeenCalledTimes(1);

  const later = vi.fn();
  await bridge({ port: owner.port, onFeatures: later });
  await vi.waitFor(() => expect(later).toHaveBeenCalledWith(["map-import"], "0.2.0"));
  const back = await pair(owner);
  back.send(JSON.stringify({ type: "features", features: [] }));
  await vi.waitFor(() => expect(later).toHaveBeenLastCalledWith([], undefined));
});

test("tells the browser about the server, and passes on the user's wish to update", async () => {
  const onInstallUpdate = vi.fn();
  const onListVersions = vi.fn();
  const b = await bridge({ onInstallUpdate, onListVersions });
  b.describe({ type: "server", version: "1.0.0" });
  const seen: unknown[] = [];
  const ws = await pair(b, (m) => seen.push(m));
  await vi.waitFor(() => expect(seen).toEqual([{ type: "server", version: "1.0.0" }]));
  b.describe({ type: "server", version: "1.0.0", update: { state: "available", version: "1.1.0", date: "2027-01-04" } });
  await vi.waitFor(() => expect(seen).toHaveLength(2));
  ws.send(JSON.stringify({ type: "list_versions" }));
  ws.send(JSON.stringify({ type: "install_update", version: "1.1.0" }));
  await vi.waitFor(() => expect(onInstallUpdate).toHaveBeenCalledWith("1.1.0"));
  expect(onListVersions).toHaveBeenCalledOnce();
});

test("ignores a feature list that is not a list of names, and keeps working", async () => {
  const onFeatures = vi.fn();
  const b = await bridge({ onFeatures });
  const ws = await pair(b, (m, ws) => ws.send(JSON.stringify({ type: "response", id: m.id, ok: true, result: 1 })));
  for (const features of [null, "dice", { a: 1 }, [1]]) ws.send(JSON.stringify({ type: "features", features, version: "1.0.0" }));
  ws.send(JSON.stringify({ type: "features", features: ["dice"], version: 5 }));
  expect(await b.call("foundry_status", {})).toBe(1);
  expect(onFeatures).not.toHaveBeenCalled();
});
