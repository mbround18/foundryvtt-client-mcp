import type { ToolHandlers } from "@foundryvtt-client-mcp/contract";
import { owned, readable } from "./access.ts";
import type { FoundryEnv } from "./env.ts";
import { returning, showScene, topLeftOf } from "./scene.ts";
import type { recorder } from "./undo.ts";

/** Fights waiting for someone to pick an action card in a Foundry window. Drawing again meanwhile would waste cards. */
const waiting = new Set<string>();
const PATIENCE_MS = 3000;
const GRID_SIZE = 100;

type CombatTools = "create_scene" | "place_tokens" | "target_tokens" | "start_combat" | "advance_combat" | "get_combat";

/** Setting up and running a fight. */
export function combatHandlers(env: FoundryEnv, undo: ReturnType<typeof recorder>): Pick<ToolHandlers, CombatTools> {
  const { game, CONFIG, CONST, Hooks } = env;
  const classOf = (documentName: string) => CONFIG[documentName].documentClass;
  const isSwade = () => game.system.id === "swade";

  const viewed = () => {
    if (!env.canvas?.ready || !env.canvas.scene) throw new Error("No scene is being viewed.");
    return env.canvas;
  };
  const gmOnly = (what: string) => {
    if (!game.user.isGM) throw new Error(`Only the GM can ${what}.`);
  };

  /** Combatants still owed initiative. SWADE gives no card to the defeated, those on hold, or followers in a group. */
  const undrawn = (combat: any): any[] =>
    combat.turns.filter(
      (c: any) => c.initiative == null && !c.isDefeated && !(isSwade() && (c.roundHeld || c.turnLost || (c.group && !c.isGroupLeader))),
    );

  /** Wait for `work`, but not for as long as a person may take to answer a window it opened. */
  async function patiently(combat: any, work: () => Promise<unknown>) {
    waiting.add(combat.id);
    const done = work().finally(() => waiting.delete(combat.id));
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([done, new Promise((resolve) => (timer = setTimeout(resolve, PATIENCE_MS)))]);
    clearTimeout(timer);
  }

  async function draw(combat: any) {
    const all = undrawn(combat);
    // Level Headed and Quick let the player choose a card. SWADE's autoPick would hand them the lowest, so leave the window.
    const picks = (c: any) => {
      const edges = c.actor?.system.initiative;
      return isSwade() && !edges?.hasHesitant && (c.cardsToDraw > 1 || !!edges?.hasQuick);
    };
    const ids = (list: any[]) => list.map((c) => c.id);
    const [auto, choosing] = [all.filter((c) => !picks(c)), all.filter(picks)];
    // Pathfinder would open a window to confirm each roll. Other systems ignore the option.
    if (auto.length) await combat.rollInitiative(ids(auto), { skipDialog: true });
    if (choosing.length) await patiently(combat, () => combat.rollInitiative(ids(choosing)));
  }

  /** SWADE asks "start a new round?" in a window. The user has already said so by asking for it here. */
  async function confirmed(work: () => Promise<unknown>, onRoundEnd: () => void) {
    const title = game.i18n.localize("SWADE.Combat.AdvanceRoundTitle");
    const id = Hooks.on("renderDialogV2", (dialog: any) => {
      if (dialog.title !== title) return;
      onRoundEnd();
      dialog.element.querySelector('button[data-action="yes"]')?.click();
    });
    try {
      await work();
    } finally {
      Hooks.off("renderDialogV2", id);
    }
  }

  function view(combat: any) {
    if (!combat) return { active: false };
    // Hidden combatants are sent to every client and only left out of the tracker, so leave them out here too.
    const visible = (c: any) => c.isOwner || !c.hidden;
    return {
      active: true,
      started: combat.started,
      round: combat.round,
      waitingForInitiative: undrawn(combat).filter(visible).map((c) => c.name),
      combatants: combat.turns.filter(visible).map((c: any) => ({
        name: c.name,
        actorUuid: c.actor?.isOwner ? c.actor.uuid : undefined,
        tokenUuid: c.actor?.isOwner ? c.token?.uuid : undefined,
        current: c === combat.combatant || undefined,
        initiative: c.initiative ?? null,
        card: c.cardString || undefined,
        joker: c.hasJoker || undefined,
        onHold: !!c.roundHeld || undefined,
        defeated: c.isDefeated || undefined,
      })),
    };
  }

  return {
    async create_scene({ name, columns, rows, activate }) {
      const cls = classOf("Scene");
      if (!cls.canUserCreate(game.user)) throw new Error("This user may not create scenes.");
      const back = returning(env);
      const scene = await cls.create({
        name,
        width: columns * GRID_SIZE,
        height: rows * GRID_SIZE,
        padding: 0,
        grid: { type: CONST.GRID_TYPES.SQUARE, size: GRID_SIZE },
        tokenVision: false, // An open field without lights would otherwise be black for the players.
      });
      if (!scene) throw new Error("Foundry cancelled the creation.");
      undo.record(`create scene ${name}`, [undo.created(scene), back(scene)]);
      return { uuid: scene.uuid, name: scene.name, columns, rows, ...(await showScene(env, scene, activate)) };
    },

    async place_tokens({ tokens }) {
      const { scene, grid, dimensions } = viewed();
      if (!classOf("Token").canUserCreate(game.user)) throw new Error("This user may not create tokens.");
      const actors = new Map<string, any>();
      const spots = [];
      for (const { actorUuid, column, row, hidden } of tokens) {
        let actor = await readable(env, actorUuid);
        if (actor.documentName !== "Actor") throw new Error(`${actorUuid} is not an actor. Nothing was placed.`);
        if (actor.pack) {
          const copy = [...game.actors].find((a: any) => a.isOwner && a._stats.compendiumSource === actor.uuid);
          if (!copy && !classOf("Actor").canUserCreate(game.user)) {
            throw new Error(`${actor.name} is in a compendium, and this user may not create actors. Nothing was placed.`);
          }
          actor = copy ?? actor;
        }
        if (!actor.pack) await owned(env, actor.uuid);
        actors.set(actorUuid, actor);
        const { x, y } = topLeftOf(grid, column, row);
        const { left, top, right, bottom } = dimensions.sceneRect;
        if (x < left || y < top || x >= right || y >= bottom) {
          throw new Error(`Column ${column}, row ${row} is outside the scene. Nothing was placed.`);
        }
        spots.push({ actorUuid, x, y, hidden });
      }

      const copied: any[] = [];
      const placed: any[] = [];
      try {
        for (const [uuid, actor] of actors) {
          if (!actor.pack) continue;
          const copy = await classOf("Actor").create(game.actors.fromCompendium(actor), { fromCompendium: true });
          if (!copy) throw new Error(`Foundry cancelled copying ${actor.name} into the world.`);
          copied.push(copy);
          actors.set(uuid, copy);
        }
        const data = [];
        for (const { actorUuid, ...spot } of spots) {
          const token = (await actors.get(actorUuid).getTokenDocument(spot, { parent: scene })).toObject();
          data.push({ ...token, _id: env.foundry.utils.randomID() });
        }
        placed.push(...(await scene.createEmbeddedDocuments("Token", data, { keepId: true })));
        // Foundry does not always answer in the order asked, and tokens can share a name.
        const order = data.map((d) => d._id);
        placed.sort((a, b) => order.indexOf(a._id) - order.indexOf(b._id));
      } finally {
        // Undo works backwards, so the tokens go before the actors they stand for.
        const made = [...copied, ...placed];
        undo.record(`place ${(placed.length ? placed : copied).map((d) => d.name).join(", ")}`, made.map(undo.created));
      }
      return {
        scene: scene.name,
        placed: placed.map((t) => ({ uuid: t.uuid, name: t.name })),
        copiedIntoWorld: copied.length ? copied.map((a) => ({ uuid: a.uuid, name: a.name })) : undefined,
      };
    },

    target_tokens({ tokenUuids }) {
      const { scene, tokens } = viewed();
      const targets = tokenUuids.map((uuid) => {
        const token = [...scene.tokens].find((t: any) => t.uuid === uuid && (t.isOwner || t.object?.isVisible));
        if (!token) throw new Error(`${uuid} is not a token this user can see on the scene being viewed.`);
        return token;
      });
      tokens.setTargets(targets.map((t) => t.id));
      return { targeted: targets.map((t) => t.uuid) };
    },

    async start_combat({ tokenUuids, begin }) {
      gmOnly("set up combat");
      const { scene } = viewed();
      const tokens = await Promise.all(tokenUuids.map((uuid) => owned(env, uuid)));
      const wrong = tokens.find((t) => t.documentName !== "Token" || t.parent !== scene);
      if (wrong) throw new Error(`${wrong.name} is not a token on the scene being viewed. Nothing was changed.`);
      if (game.combat && waiting.has(game.combat.id)) throw new Error("Someone still has to pick an action card in Foundry.");

      const combat = game.combat ?? (await classOf("Combat").create({ scene: scene.id, active: true }));
      if (!combat) throw new Error("Foundry cancelled the combat.");
      const present = new Set([...combat.combatants].map((c: any) => c.tokenId));
      const joining = [...new Set(tokens)].filter((t) => !present.has(t.id));
      if (joining.length) {
        await combat.createEmbeddedDocuments(
          "Combatant",
          joining.map((t) => ({ tokenId: t.id, sceneId: scene.id, actorId: t.actorId, hidden: t.hidden })),
        );
      }
      await draw(combat);
      if (begin && !combat.started && !undrawn(combat).length) await combat.startCombat();
      return view(combat);
    },

    async advance_combat({ action }) {
      const { combat } = game;
      if (!combat) throw new Error("There is no combat.");
      if (action === "end") {
        gmOnly("end combat");
        await combat.delete();
        waiting.delete(combat.id);
        return { active: false };
      }
      if (!game.user.isGM && (action !== "next_turn" || !combat.started || !combat.combatant?.isOwner)) {
        throw new Error("Players can only end their own turn.");
      }
      if (waiting.has(combat.id)) throw new Error("Someone still has to pick an action card in Foundry.");

      if (!combat.started) {
        await draw(combat);
        if (!undrawn(combat).length) await combat.startCombat();
        return view(combat);
      }
      const { round } = combat;
      let roundEnds = !!combat.system?.awaitingNextRound;
      if (!roundEnds) {
        const step = () => (action === "next_turn" ? combat.nextTurn() : combat.nextRound());
        await patiently(combat, () => (isSwade() ? confirmed(step, () => (roundEnds = true)) : step()));
      }
      // SWADE holds the new round back until everyone has a card, then starts it by itself.
      // With automatic initiative the cards are already dealt here, but the round may not have started yet.
      if (game.user.isGM && roundEnds && !waiting.has(combat.id)) {
        if (combat.system.awaitingNextRound) await draw(combat);
        for (let i = 0; i < 30 && combat.round === round && !undrawn(combat).length; i++) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      return view(combat);
    },

    get_combat: () => view(game.combat),
  };
}
