// Runs in the page's own world, the only place Foundry's `game` object is reachable. Knows nothing of the token.
import { runTool, type FoundryEnv } from "@foundryvtt-client-mcp/foundry";
import { listen, post, type ToPage } from "./messages.ts";

declare const game: unknown, foundry: unknown, CONFIG: unknown, CONST: unknown, canvas: unknown;

// By name rather than through `window`, which would miss a global declared with `let`.
const foundryEnv = () => {
  if (typeof game === "undefined") throw new Error("This tab is not showing a Foundry game.");
  return { game, foundry, CONFIG, CONST, canvas: typeof canvas === "undefined" ? undefined : canvas } as FoundryEnv;
};

listen<ToPage>("to-page", async ({ id, tool, args }) => {
  try {
    const result = await runTool(foundryEnv(), tool, args);
    post({ kind: "from-page", message: { type: "response", id, ok: true, result } });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    post({ kind: "from-page", message: { type: "response", id, ok: false, error: reason } });
  }
});
