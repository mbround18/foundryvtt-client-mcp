import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { tools, type ToolName } from "@foundryvtt-client-mcp/contract";
import { runTool } from "./run.ts";
import type { History } from "./undo.ts";

let env: any;
let combat: any;
let history: History;
let nextId = 0;
let dialogs: Map<string, (...args: any[]) => void>;
const documents = new Map<string, any>();

const call = (tool: ToolName, args = {}): Promise<any> => runTool(env, tool, tools[tool].input.parse(args), history);

const doc = (documentName: string, id: string, extra = {}) => {
  const made = { documentName, id, uuid: `${documentName}.${id}`, name: id, isOwner: true, toObject: () => ({ _id: id }), ...extra };
  documents.set(made.uuid, made);
  return made as any;
};

/** Behaves like SWADE: a new round needs a confirmation and new cards, and starts itself once everyone has one. */
function fakeCombat() {
  const c: any = {
    id: "c1", round: 0, turn: 0, turns: [] as any[], system: { awaitingNextRound: false },
    get started() { return this.round > 0; },
    get combatants() { return this.turns; },
    get combatant() { return this.turns[this.turn]; },
    createEmbeddedDocuments: vi.fn(async (_: string, data: any[]) => {
      for (const d of data) {
        const token = documents.get(`Token.${d.tokenId}`);
        c.turns.push({ ...d, id: d.tokenId, name: d.tokenId, initiative: null, isOwner: true, cardsToDraw: 1, actor: token.actor });
      }
    }),
    rollInitiative: vi.fn(async (ids: string[]) => {
      for (const t of c.turns) if (ids.includes(t.id)) t.initiative = 10;
      if (c.system.awaitingNextRound && c.turns.every((t: any) => t.initiative !== null)) {
        c.system.awaitingNextRound = false;
        setTimeout(() => (c.round++, (c.turn = 0)), 5);
      }
    }),
    startCombat: vi.fn(async () => void (c.round = 1)),
    nextTurn: vi.fn(async () => (c.turn + 1 < c.turns.length ? c.turn++ : c.nextRound())),
    nextRound: vi.fn(async () => {
      let yes = false;
      const element = { querySelector: () => ({ click: () => (yes = true) }) };
      dialogs.get("renderDialogV2")?.({ title: "Something else", element });
      expect(yes).toBe(false);
      dialogs.get("renderDialogV2")?.({ title: "SWADE.Combat.AdvanceRoundTitle", element });
      if (!yes) return;
      for (const t of c.turns) t.initiative = null;
      c.system.awaitingNextRound = true;
      if (c.autoInit) await c.rollInitiative(c.turns.map((t: any) => t.id));
    }),
    delete: vi.fn(async () => void (env.game.combat = null)),
  };
  return c;
}

beforeEach(() => {
  documents.clear();
  history = [];
  dialogs = new Map();
  combat = fakeCombat();
  const scene = doc("Scene", "field", {
    tokens: [] as any[],
    createEmbeddedDocuments: vi.fn(async (_: string, data: any[]) =>
      data.map((d) => {
        const token = doc("Token", d.name, { ...d, parent: scene, actorId: d.actorId, actor: documents.get(`Actor.${d.actorId}`) });
        scene.tokens.push(token);
        return token;
      }).reverse(), // Foundry does not promise to keep the order.
    ),
    activate: vi.fn(),
    view: vi.fn(),
  });
  for (const id of ["red", "thug"]) {
    doc("Actor", id, {
      system: { initiative: {} },
      getTokenDocument: async (data: any) => ({ toObject: () => ({ ...data, name: `${id}${scene.tokens.length}${data.x}`, actorId: id }) }),
    });
  }
  const creates = (made: any) => ({ documentClass: { canUserCreate: () => true, create: vi.fn(async () => made) } });
  env = {
    game: { ready: true, user: { isGM: true }, system: { id: "swade" }, combat: null, i18n: { localize: (k: string) => k }, packs: new Map() },
    foundry: { utils: { fromUuid: async (uuid: string) => documents.get(uuid), randomID: () => `id${nextId++}` } },
    CONFIG: { Scene: creates(scene), Token: creates(null), Combat: { documentClass: { create: vi.fn(async () => (env.game.combat = combat)) } } },
    CONST: { GRID_TYPES: { SQUARE: 1 } },
    Hooks: { on: (name: string, fn: any) => (dialogs.set(name, fn), 1), off: (name: string) => dialogs.delete(name) },
    canvas: {
      ready: true, scene, tokens: { setTargets: vi.fn() },
      grid: { getTopLeftPoint: ({ i, j }: any) => ({ x: j * 100, y: i * 100 }) },
      dimensions: { sceneRect: { left: 0, top: 0, right: 1000, bottom: 1000 } },
    },
  };
});
afterEach(() => vi.useRealTimers());

const place = async () =>
  (await call("place_tokens", { tokens: [{ actorUuid: "Actor.red", column: 1, row: 2 }, { actorUuid: "Actor.thug", column: 5, row: 2, hidden: true }] }))
    .placed.map((t: any) => t.uuid) as string[];

test("a scene is shown to the user, and to the players only when asked", async () => {
  const { scene } = env.canvas;
  await call("create_scene", { name: "Field", columns: 20, rows: 10 });
  expect(env.CONFIG.Scene.documentClass.create.mock.calls[0][0]).toMatchObject({ width: 2000, height: 1000 });
  expect(scene.view).toHaveBeenCalled();
  expect(scene.activate).not.toHaveBeenCalled();
  await call("create_scene", { name: "Field", activate: true });
  expect(scene.activate).toHaveBeenCalled();
});

test("a new scene waits for the one still loading, and says so if Foundry does not switch", async () => {
  vi.useFakeTimers();
  const { canvas } = env;
  const { scene } = canvas;
  canvas.loading = true;
  const made = call("create_scene", { name: "Field" });
  await vi.advanceTimersByTimeAsync(1000);
  expect(scene.view).not.toHaveBeenCalled();
  canvas.loading = false;
  await vi.advanceTimersByTimeAsync(200);
  expect(await made).toMatchObject({ shown: true });

  canvas.scene = { id: "other" };
  expect(await call("create_scene", { name: "Field" })).toMatchObject({ shown: false, note: expect.stringContaining("did not switch") });
});

test("tokens go on their square, and none are placed if one is off the map", async () => {
  expect((await place()).map((uuid) => documents.get(uuid).actorId)).toEqual(["red", "thug"]);
  const { scene } = env.canvas;
  expect(scene.createEmbeddedDocuments.mock.calls[0][1]).toMatchObject([{ x: 100, y: 200, hidden: false }, { x: 500, y: 200, hidden: true }]);
  expect(history).toHaveLength(1);
  await expect(call("place_tokens", { tokens: [{ actorUuid: "Actor.red", column: 1, row: 1 }, { actorUuid: "Actor.red", column: 10, row: 1 }] }))
    .rejects.toThrow("outside the scene");
  expect(scene.createEmbeddedDocuments).toHaveBeenCalledTimes(1);
});

test("a compendium actor is copied into the world once, and undo removes the copy after its tokens", async () => {
  const monster = doc("Actor", "wolf", { pack: "dnd5e.monsters", uuid: "Compendium.wolf" });
  documents.set(monster.uuid, monster);
  env.game.packs.set(monster.pack, { visible: true });
  const gone: string[] = [];
  const { getTokenDocument } = documents.get("Actor.thug");
  const create = vi.fn(async () => {
    const copy = doc("Actor", "copy", { getTokenDocument, _stats: { compendiumSource: monster.uuid }, delete: async () => gone.push("actor") });
    env.game.actors.push(copy);
    return copy;
  });
  env.game.actors = Object.assign([] as any[], { fromCompendium: () => ({}) });
  env.CONFIG.Actor = { documentClass: { canUserCreate: () => true, create } };
  const wolf = (column: number) => ({ actorUuid: monster.uuid, column, row: 1 });

  await expect(call("place_tokens", { tokens: [wolf(1), wolf(99)] })).rejects.toThrow("outside the scene");
  expect(create).not.toHaveBeenCalled();
  const { placed, copiedIntoWorld } = await call("place_tokens", { tokens: [wolf(1), wolf(2)] });
  expect([placed.length, copiedIntoWorld]).toEqual([2, [{ uuid: "Actor.copy", name: "copy" }]]);
  for (const { uuid } of placed) documents.get(uuid).delete = async () => gone.push("token");
  await call("undo_last_change");
  expect(gone).toEqual(["token", "token", "actor"]);
  expect(await call("place_tokens", { tokens: [wolf(3)] })).not.toHaveProperty("copiedIntoWorld.0");
  expect(create).toHaveBeenCalledTimes(1);

  env.game.actors.length = 0;
  env.CONFIG.Actor.documentClass.canUserCreate = () => false;
  await expect(call("place_tokens", { tokens: [wolf(1)] })).rejects.toThrow("may not create actors");
});

test("squares are counted on a gridless map too", async () => {
  Object.assign(env.canvas.grid, { isGridless: true, sizeX: 50, sizeY: 50 });
  await place();
  expect(env.canvas.scene.createEmbeddedDocuments.mock.calls[0][1]).toMatchObject([{ x: 50, y: 100 }, { x: 250, y: 100 }]);
});

test("a fight is set up, begun, and carried into a second round", async () => {
  const tokens = await place();
  expect(await call("start_combat", { tokenUuids: tokens })).toMatchObject({ started: true, round: 1, waitingForInitiative: [] });
  expect(combat.turns.map((t: any) => t.hidden)).toEqual([false, true]);
  await call("start_combat", { tokenUuids: tokens });
  expect(combat.turns).toHaveLength(2);
  expect(combat.startCombat).toHaveBeenCalledTimes(1);
  expect(combat.rollInitiative).toHaveBeenCalledWith(expect.any(Array), { skipDialog: true });
  expect((await call("advance_combat", { action: "next_turn" })).combatants[1].current).toBe(true);
  expect(await call("advance_combat", { action: "next_turn" })).toMatchObject({ round: 2, waitingForInitiative: [] });
  expect(dialogs.size).toBe(0);
  expect(await call("advance_combat", { action: "end" })).toEqual({ active: false });
  expect(combat.delete).toHaveBeenCalled();
});

test("a round that SWADE deals by itself has begun when the answer comes", async () => {
  await call("start_combat", { tokenUuids: await place() });
  combat.autoInit = true;
  expect(await call("advance_combat", { action: "next_round" })).toMatchObject({ round: 2 });
  expect(combat.rollInitiative).toHaveBeenCalledTimes(2);
});

test("a player who may choose a card is waited for", async () => {
  vi.useFakeTimers();
  const tokens = await place();
  documents.get("Actor.red").system.initiative.hasQuick = true;
  const draw = combat.rollInitiative.getMockImplementation();
  let pick = () => {};
  combat.rollInitiative.mockImplementation(async (ids: string[], options: any) => {
    expect(options?.autoPick).toBeUndefined();
    if (combat.turns.find((t: any) => t.id === ids[0]).actor.id === "red") await new Promise<void>((resolve) => (pick = resolve));
    return draw(ids);
  });
  const started = call("start_combat", { tokenUuids: tokens });
  await vi.advanceTimersByTimeAsync(3000);
  expect(await started).toMatchObject({ started: false, waitingForInitiative: [combat.turns[0].name] });
  await expect(call("advance_combat", { action: "next_turn" })).rejects.toThrow("pick an action card");
  pick();
  await vi.advanceTimersByTimeAsync(0);
  expect(await call("advance_combat", { action: "next_turn" })).toMatchObject({ started: true, round: 1 });
});

test("players cannot run the fight, only end their own turn", async () => {
  const tokens = await place();
  await call("start_combat", { tokenUuids: tokens });
  env.game.user.isGM = false;
  await expect(call("start_combat", { tokenUuids: tokens })).rejects.toThrow("Only the GM");
  await expect(call("advance_combat", { action: "end" })).rejects.toThrow("Only the GM");
  await expect(call("advance_combat", { action: "next_round" })).rejects.toThrow("their own turn");
  await call("advance_combat", { action: "next_turn" });
  combat.turns[1].isOwner = false;
  await expect(call("advance_combat", { action: "next_turn" })).rejects.toThrow("their own turn");
});

test("only visible tokens can be targeted", async () => {
  const [red, thug] = await place();
  expect(await call("target_tokens", { tokenUuids: [thug] })).toEqual({ targeted: [thug] });
  expect(env.canvas.tokens.setTargets).toHaveBeenCalledWith([documents.get(thug!).id]);
  documents.get(thug!).isOwner = false;
  await expect(call("target_tokens", { tokenUuids: [red, thug] })).rejects.toThrow("can see");
});

test("calls that arrive together run one after the other, also after one that fails", async () => {
  env.game.system.id = "pf2e";
  combat.round = 1;
  combat.turns = ["a", "b", "c"].map((id) => ({ id, name: id, initiative: 1, isOwner: true }));
  combat.nextTurn = async () => {
    const next = combat.turn + 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
    combat.turn = next;
  };
  env.game.combat = combat;
  const [one, failed, two] = await Promise.allSettled([
    call("advance_combat", { action: "next_turn" }),
    call("target_tokens", { tokenUuids: ["Token.nobody"] }),
    call("advance_combat", { action: "next_turn" }),
  ]);
  expect([one.status, failed.status, two.status]).toEqual(["fulfilled", "rejected", "fulfilled"]);
  expect(combat.turn).toBe(2);
});
