// Runs in the page's own world, the only place Foundry's `game` object is reachable.
import { addPasswordButton, listFeatures, runTool, watchFeatures, type FoundryEnv, type History } from "@foundryvtt-client-mcp/foundry";
import { listen, post, type ToPage } from "./messages.ts";

declare const game: unknown, foundry: unknown, CONFIG: unknown, CONST: unknown, canvas: unknown, Hooks: unknown, DDImporter: unknown;

// By name rather than through `window`, which would miss a global declared with `let`.
const foundryEnv = () => {
  if (typeof game === "undefined") throw new Error("This tab is not showing a Foundry game.");
  return {
    game,
    foundry,
    CONFIG,
    CONST,
    canvas: typeof canvas === "undefined" ? undefined : canvas,
    Hooks: typeof Hooks === "undefined" ? undefined : Hooks,
    DDImporter: typeof DDImporter === "undefined" ? undefined : DDImporter,
  } as FoundryEnv;
};

// This script outlives the extension that injected it, so after an update or reload an older copy may still be
// listening. Retire it, or every change would be made twice.
const COPY = Symbol.for("foundryvtt-client-mcp");
const page = window as unknown as Record<symbol, AbortController | undefined>;
page[COPY]?.abort();
const { signal } = (page[COPY] = new AbortController());

const history: History = [];

/** Modules are only in place once the game has loaded, which can take a while. */
async function ready() {
  while (typeof game === "undefined" || !foundryEnv().game?.ready) await new Promise((resolve) => setTimeout(resolve, 250));
}
void ready().then(() => {
  if (signal.aborted) return;
  addPasswordButton(foundryEnv(), signal);
  // The extension asks once and takes any later answer to the same question as news.
  watchFeatures(foundryEnv(), signal, (result) => {
    if (asked) post({ kind: "from-page", message: { type: "response", id: asked, ok: true, result } });
  });
});
let asked: string | undefined;

async function features() {
  await ready();
  return listFeatures(foundryEnv());
}

listen<ToPage>("to-page", async ({ id, tool, args }) => {
  if (tool === "list_features") asked = id;
  try {
    const result = tool === "list_features" ? await features() : await runTool(foundryEnv(), tool, args, history);
    post({ kind: "from-page", message: { type: "response", id, ok: true, result } });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    post({ kind: "from-page", message: { type: "response", id, ok: false, error: reason } });
  }
}, signal);
