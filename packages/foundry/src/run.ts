import type { ToolName } from "@foundryvtt-client-mcp/contract";
import { untilHeldUp } from "./dialogs.ts";
import type { FoundryEnv } from "./env.ts";
import { createHandlers } from "./handlers.ts";
import type { History } from "./undo.ts";

/** A call that never ends must not block the rest for good. */
const TURN_MS = 20_000;
let last: Promise<unknown> = Promise.resolve();

/** Calls can arrive together, but each builds on the one before: two "next turn" at once would only move on one turn. */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const previous = Promise.race([last, new Promise((resolve) => (timer = setTimeout(resolve, TURN_MS)))]);
  const mine = previous.then(() => (clearTimeout(timer), work()));
  last = mine.catch(() => {});
  return mine;
}

/** Run one tool. Input was already validated by the server; the result is reduced to plain JSON. */
export async function runTool(env: FoundryEnv, tool: ToolName, args: unknown, history: History): Promise<unknown> {
  if (!env.game?.ready) throw new Error("Foundry is still loading. Try again in a few seconds.");
  const handlers = createHandlers(env, history);
  if (!Object.hasOwn(handlers, tool)) throw new Error(`Unknown tool ${tool}; update the extension.`);
  const start = () => (handlers[tool] as (a: unknown) => unknown)(args);
  // An answer has to get through while the call it is for still waits.
  const result = await (tool === "list_dialogs" || tool === "answer_dialog" ? start() : inTurn(() => untilHeldUp(env, tool, start)));
  return JSON.parse(JSON.stringify(result ?? null));
}
