import { afterEach, expect, test } from "vitest";
import { CloseCode, PROTOCOL_VERSION } from "@foundryvtt-client-mcp/contract";
import { WebSocket } from "ws";
import { Bridge } from "./index.ts";

const bridges: Bridge[] = [];
async function bridge(options = {}) {
  const b = new Bridge({ port: 0, token: "secret", ...options });
  bridges.push(b);
  await b.start();
  return b;
}
afterEach(async () => {
  await Promise.all(bridges.splice(0).map((b) => b.stop()));
});

const dial = (b: Bridge, origin = "moz-extension://abc") => new WebSocket(`ws://127.0.0.1:${b.port}`, { origin });
const hello = (token = "secret", protocol = PROTOCOL_VERSION) =>
  JSON.stringify({ type: "hello", token, protocol, page: "x" });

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

test("refuses a wrong token and a stale protocol", async () => {
  const b = await bridge();
  const wrong = dial(b);
  wrong.on("open", () => wrong.send(hello("guess")));
  expect(await closed(wrong)).toBe(CloseCode.badToken);
  const stale = dial(b);
  stale.on("open", () => stale.send(hello("secret", 0)));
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

test("takes the port over once the other session ends", async () => {
  const first = await bridge();
  const second = new Bridge({ port: first.port, token: "secret" });
  bridges.push(second);
  await expect(second.start()).rejects.toThrow("already in use");
  await first.stop();
  await second.start();
});
