import type { FoundryEnv } from "./env.ts";

const LOADING_MS = 15_000;

/** Open a scene for this user, and for the players too if `activate`. */
export async function showScene({ canvas }: FoundryEnv, scene: any, activate: boolean) {
  // Foundry ignores a request to switch while another scene is loading, with only a warning on screen.
  for (let waited = 0; canvas?.loading && waited < LOADING_MS; waited += 100) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (activate) await scene.activate();
  await scene.view();
  const shown = canvas?.scene?.id === scene.id;
  return {
    active: scene.active, shown,
    ...(!shown && { note: "Foundry did not switch to it. The user has to open it before tokens are placed." }),
  };
}

/** Where a square starts, and which square a point is in. A gridless map, Savage Worlds' default, counts pixels otherwise. */
export const topLeftOf = (grid: any, column: number, row: number): { x: number; y: number } =>
  grid.isGridless ? { x: column * grid.sizeX, y: row * grid.sizeY } : grid.getTopLeftPoint({ i: row, j: column });

export function squareAt(grid: any, { x, y }: { x: number; y: number }): { column: number; row: number } {
  if (grid.isGridless) return { column: Math.floor(x / grid.sizeX), row: Math.floor(y / grid.sizeY) };
  const { i, j } = grid.getOffset({ x, y });
  return { column: j, row: i };
}
