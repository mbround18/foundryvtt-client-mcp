// Joins the local Foundry as Gamemaster and runs tools through the extension's own page script. Chromium cannot load
// the Firefox extension, so the script is added directly; extension.e2e.mjs covers the way there.
import { join } from "node:path";
import { test as base, type Page } from "@playwright/test";
import { readMap } from "../../../server/src/map-file.ts";
import { uploadAll } from "../../../server/src/media-file.ts";
import { tools, type ToolName } from "../../../../packages/contract/src/tools.ts";

export const pageScript = join(import.meta.dirname, "../../dist/page.js");

export type Run = (tool: ToolName, args?: Record<string, unknown>) => Promise<any>;

export async function joinGame(page: Page): Promise<Run> {
  await page.goto("/join");
  await page.selectOption("select[name=userId]", { label: "Gamemaster" });
  await page.click("button[name=join]");
  await page.waitForURL("**/game");
  await page.waitForFunction("typeof game !== 'undefined' && game.ready", undefined, { timeout: 45_000 });
  // A new world opens with Foundry's own welcome scene and tour.
  await page.waitForFunction("canvas.ready && !canvas.loading");
  await page.evaluate("foundry.nue.Tour.activeTour?.exit(), game.togglePause(false, { broadcast: true })");
  await page.addScriptTag({ path: pageScript });

  const send = async (tool: ToolName, parsed: any) => {
    const answer = await page.evaluate(
      ({ tool, args }) =>
        new Promise<any>((resolve) => {
          const id = crypto.randomUUID();
          const channel = "foundryvtt-client-mcp";
          const done = ({ data }: MessageEvent) => {
            if (data?.channel !== channel || data.kind !== "from-page" || data.message.id !== id) return;
            window.removeEventListener("message", done);
            resolve(data.message);
          };
          window.addEventListener("message", done);
          window.postMessage({ channel, kind: "to-page", message: { id, tool, args } }, location.origin);
        }),
      { tool, args: parsed },
    );
    if (!answer.ok) throw new Error(answer.error);
    return answer.result;
  };
  return async (tool, args = {}) => {
    // The server fills in defaults and loads files this way before a call reaches the page.
    const { paths, ...parsed }: any = tools[tool].input.parse(args);
    if (tool === "import_map") Object.assign(parsed, await readMap(parsed.path));
    if (tool === "upload_files") return uploadAll(paths, (file) => send(tool, { ...parsed, file }));
    return send(tool, paths ? { ...parsed, paths } : parsed);
  };
}

/** Answers open choices with the first options that fit, the way someone would who leaves it all to Claude. */
export async function levelUp(run: Run, args: { actorUuid: string; class?: string; hitPoints?: string }, wanted: Record<string, string[]> = {}) {
  const choices: Record<string, string[]> = {};
  for (let tries = 0; tries < 6; tries++) {
    const answer = await run("level_up", { ...args, choices });
    if (answer.saved) return answer;
    for (const { choice, choose, options, problem } of answer.needs) {
      if (problem) throw new Error(`${choice}: ${problem}`);
      const names = options.map((o: any) => o.uuid ?? o.name ?? o);
      choices[choice] = wanted[choice] ?? names.slice(0, typeof choose === "number" ? choose : 1);
    }
  }
  throw new Error("There were always more choices.");
}

export const test = base.extend<{ run: Run }>({ run: async ({ page }, use) => use(await joinGame(page)) });
export { expect } from "@playwright/test";
