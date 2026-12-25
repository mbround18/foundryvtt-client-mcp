import type { ToolName } from "@foundryvtt-client-mcp/contract";
import { untilHeldUp } from "./dialogs.ts";
import type { FoundryEnv } from "./env.ts";
import { createHandlers } from "./handlers.ts";
import type { History } from "./undo.ts";

/** Run one tool. Input was already validated by the server; the result is reduced to plain JSON. */
export async function runTool(env: FoundryEnv, tool: ToolName, args: unknown, history: History): Promise<unknown> {
  if (!env.game?.ready) throw new Error("Foundry is still loading. Try again in a few seconds.");
  const handlers = createHandlers(env, history);
  if (!Object.hasOwn(handlers, tool)) throw new Error(`Unknown tool ${tool}; update the extension.`);
  const start = () => (handlers[tool] as (a: unknown) => unknown)(args);
  const result = await (tool === "list_dialogs" || tool === "answer_dialog" ? start() : untilHeldUp(env, tool, start));
  return JSON.parse(JSON.stringify(result ?? null));
}
