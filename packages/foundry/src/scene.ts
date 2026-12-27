import type { FoundryEnv } from "./env.ts";
import type { Part } from "./undo.ts";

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

/**
 * Undoing a new scene would leave a blank screen. Call before it is made; the function it returns gives the part that goes
 * back to the scene before, for the players too if they were moved. A user who has since gone elsewhere stays there.
 */
export function returning(env: FoundryEnv): (made: any) => Part {
  const viewed = env.canvas?.scene;
  const active = env.game.scenes?.active;
  const exists = (scene: any) => scene && env.game.scenes?.get(scene.id);
  return (made) => ({
    conflict: async () => null,
    async revert() {
      const leaving = env.canvas?.scene?.id === made.id;
      if (made.active && exists(active)) await showScene(env, active, true);
      if (leaving && exists(viewed)) await showScene(env, viewed, false);
    },
  });
}

/** Where a square starts, and which square a point is in. A gridless map, Savage Worlds' default, counts pixels otherwise. */
export const topLeftOf = (grid: any, column: number, row: number): { x: number; y: number } =>
  grid.isGridless ? { x: column * grid.sizeX, y: row * grid.sizeY } : grid.getTopLeftPoint({ i: row, j: column });

/** How far apart two tokens are, given their saved positions: between the nearest squares, as large creatures fill several. */
export function distanceBetween(grid: any, a: any, b: any): number {
  if (!grid.isSquare) return grid.measurePath([a, b].map((t) => t.getCenterPoint(t._source))).distance;
  const [from, to] = [a, b].map((t) => {
    const { column, row } = squareAt(grid, t._source);
    const [right, bottom] = [column + Math.max(1, Math.ceil(t.width)) - 1, row + Math.max(1, Math.ceil(t.height)) - 1];
    return { column, row, right, bottom, elevation: t._source.elevation ?? 0 };
  }) as [any, any];
  const nearest = (start: number, end: number, otherStart: number, otherEnd: number) =>
    end < otherStart ? [end, otherStart] : otherEnd < start ? [start, otherEnd] : [start, start];
  const columns = nearest(from.column, from.right, to.column, to.right);
  const rows = nearest(from.row, from.bottom, to.row, to.bottom);
  const point = (i: 0 | 1, { elevation }: any) => ({ ...grid.getCenterPoint({ i: rows[i], j: columns[i] }), elevation });
  return grid.measurePath([point(0, from), point(1, to)]).distance;
}

export function squareAt(grid: any, { x, y }: { x: number; y: number }): { column: number; row: number } {
  if (grid.isGridless) return { column: Math.floor(x / grid.sizeX), row: Math.floor(y / grid.sizeY) };
  const { i, j } = grid.getOffset({ x, y });
  return { column: j, row: i };
}
