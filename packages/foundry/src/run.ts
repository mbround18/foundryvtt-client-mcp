import type { ToolName } from "@foundryvtt-client-mcp/contract";
import type { FoundryEnv } from "./env.ts";
import { createHandlers } from "./handlers.ts";

/** Run one tool. Input was already validated by the server; the result is reduced to plain JSON. */
export async function runTool(env: FoundryEnv, tool: ToolName, args: unknown): Promise<unknown> {
  if (!env.game?.ready) throw new Error("Foundry is still loading. Try again in a few seconds.");
  const handlers = createHandlers(env);
  if (!Object.hasOwn(handlers, tool)) throw new Error(`Unknown tool ${tool}; rebuild the extension.`);
  const result = await (handlers[tool] as (a: unknown) => unknown)(args);
  return JSON.parse(JSON.stringify(result ?? null));
}
