// Puts the requests to Claude, with the test Foundry of scripts/real-foundry.sh, and reports what each one took:
//   FOUNDRY_SYSTEM=swade|dnd5e|pf2e node apps/extension/e2e/usability/measure.ts [path to another server's index.mjs]
// ONLY=<words> puts just the requests with those words in them.
// It uses your own Claude account. Every request is a new session that can use nothing but this server.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium } from "@playwright/test";
import { PROTOCOL_VERSION } from "../../../../packages/contract/src/wire.ts";
import config from "../real-foundry/playwright.config.ts";
import { joinGame, type Run } from "../real-foundry/game.ts";
import setup from "../real-foundry/setup.ts";
import { games, type Request, type World } from "./requests.ts";

const root = join(import.meta.dirname, "../../../..");
const system = (process.env.FOUNDRY_SYSTEM ??= "swade");
const server = resolve(process.argv[2] ?? join(root, "apps/server/dist/index.mjs"));
const model = process.env.MODEL ?? "sonnet";
const AT_ONCE = 4;
const FIRST_PORT = 30210;
const LIMIT_MS = 180_000;
const FEATURES = ["game-master", "create-scenes", "place-tokens", "browse-files", "file-upload", "use-items", system === "swade" ? "savage-worlds" : "d20-rules", ...(system === "dnd5e" ? ["level-up"] : [])];

type Call = { tool: string; args: unknown; chars?: number };
type Result = { ask: string; right: boolean; calls: Call[]; errors: string[]; resultChars: number; tokens: number; seconds: number; answer: string };

/** Stands in for the extension: takes the server's calls to the page. */
function connect(port: number, run: Run, signal: AbortSignal) {
  // Node's WebSocket takes headers, which browsers do not. The server only lets extensions in.
  const options = { headers: { Origin: "moz-extension://usability" } } as unknown as string[];
  const dial = () => {
    if (signal.aborted) return;
    const socket = new WebSocket(`ws://127.0.0.1:${port}`, options);
    signal.addEventListener("abort", () => socket.close());
    const send = (message: object) => socket.send(JSON.stringify(message));
    socket.onopen = () => {
      send({ type: "hello", protocol: PROTOCOL_VERSION, page: "http://localhost:30300/game" });
      send({ type: "features", features: FEATURES, version: "99.0.0" });
    };
    socket.onclose = () => setTimeout(dial, 100);
    socket.onerror = () => {}; // The server is still starting; "close" follows.
    socket.onmessage = async ({ data }) => {
      const { type, id, tool, args } = JSON.parse(String(data));
      if (type !== "request") return;
      await run(tool, args).then(
        (result) => send({ type: "response", id, ok: true, result }),
        (error: Error) => send({ type: "response", id, ok: false, error: error.message }),
      );
    };
  };
  dial();
}

async function put({ ask, says, done }: Request, port: number, run: Run, page: any, world: World): Promise<Result> {
  const stop = new AbortController();
  connect(port, run, stop.signal);
  const env = { FOUNDRY_MCP_PORT: String(port), FOUNDRY_MCP_AUTO_UPDATE: "off" };
  const mcp = { mcpServers: { foundry: { command: "node", args: [server], env } } };
  const claude = spawn(
    "claude",
    ["-p", ask, "--model", model, "--mcp-config", JSON.stringify(mcp), "--strict-mcp-config", "--allowedTools", "mcp__foundry", "--tools", "",
      "--setting-sources", "", "--no-session-persistence", "--output-format", "stream-json", "--verbose"],
    // An empty folder, so no project instructions are read.
    { cwd: mkdtempSync(join(tmpdir(), "usability-")), stdio: ["ignore", "pipe", "inherit"], timeout: LIMIT_MS },
  );
  const result: Result = { ask, right: false, calls: [], errors: [], resultChars: 0, tokens: 0, seconds: 0, answer: "" };
  const asked = new Map<string, Call>();
  for await (const line of createInterface({ input: claude.stdout })) {
    const event = JSON.parse(line);
    for (const part of Array.isArray(event.message?.content) ? event.message.content : []) {
      if (part.type === "tool_use") {
        const call = { tool: part.name.replace("mcp__foundry__", ""), args: part.input };
        asked.set(part.id, call);
        result.calls.push(call);
      }
      if (part.type !== "tool_result") continue;
      const text = typeof part.content === "string" ? part.content : (part.content ?? []).map((c: any) => c.text ?? "").join("");
      result.resultChars += text.length;
      const call = asked.get(part.tool_use_id);
      if (call) call.chars = text.length;
      if (part.is_error) result.errors.push(text.slice(0, 200));
    }
    if (event.type !== "result") continue;
    const { input_tokens = 0, cache_creation_input_tokens = 0, cache_read_input_tokens = 0, output_tokens = 0 } = event.usage ?? {};
    result.tokens = input_tokens + cache_creation_input_tokens + cache_read_input_tokens + output_tokens;
    result.seconds = Math.round(event.duration_ms / 1000);
    result.answer = event.result ?? event.subtype;
  }
  stop.abort();
  const said = (says?.(world.facts) ?? []).every((wanted) => wanted.test(result.answer));
  result.right = said && (!done || !!(await done(page, world)));
  return result;
}

const stopFoundry = setup();
const { baseURL, viewport, launchOptions } = config.use!;
const browser = await chromium.launch(launchOptions);
try {
  const page = await (await browser.newContext({ baseURL, viewport })).newPage();
  const run = await joinGame(page);
  const { build, requests: all } = games[system]!;
  const requests = all.filter((r) => r.ask.includes(process.env.ONLY ?? ""));
  const world = await build(page, run);
  const sheet = await run("get_character");
  const results: Result[] = [];
  const questions = requests.filter((r) => !r.done);
  // Questions change nothing, so several can be asked at once.
  await Promise.all(Array.from({ length: AT_ONCE }, async (_, i) => {
    for (let next; (next = questions.shift()); ) results.push(await put(next, FIRST_PORT + i, run, page, world));
  }));
  for (const request of requests.filter((r) => r.done)) results.push(await put(request, FIRST_PORT, run, page, world));

  console.table(results.map(({ ask, right, calls, errors, resultChars, tokens, seconds }) =>
    ({ ask: ask.slice(0, 48), right, calls: calls.length, errors: errors.length, resultChars, tokens, seconds })));
  mkdirSync(join(root, "dist/usability"), { recursive: true });
  const file = join(root, `dist/usability/${system}-${new Date().toISOString().replace(/\W/g, "-")}.json`);
  writeFileSync(file, JSON.stringify({ system, model, server, results, sheet }, null, 2));
  console.log(file);
} finally {
  await browser.close();
  stopFoundry();
}
