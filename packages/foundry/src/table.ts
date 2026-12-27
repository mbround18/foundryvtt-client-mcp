import type { ToolHandlers } from "@foundryvtt-client-mcp/contract";
import { owned, readable } from "./access.ts";
import { htmlToText } from "./data.ts";
import type { FoundryEnv } from "./env.ts";
import { showScene } from "./scene.ts";
import { findUser } from "./users.ts";

/** Running the table: what everyone sees. */
export function tableHandlers(env: FoundryEnv): Pick<ToolHandlers, "show_scene" | "show_to_players" | "pause_game" | "roll_table"> {
  const { game, foundry } = env;
  const gmOnly = (what: string) => {
    if (!game.user.isGM) throw new Error(`Only the GM can ${what}.`);
  };

  return {
    async show_scene({ sceneUuid, activate }) {
      gmOnly("open scenes this way");
      const scene = await owned(env, sceneUuid);
      if (scene.documentName !== "Scene" || scene.pack) throw new Error(`${sceneUuid} is not a scene in this world.`);
      return { uuid: scene.uuid, name: scene.name, ...(await showScene(env, scene, activate)) };
    },

    async show_to_players({ journalUuid, image, users, evenWithoutPermission }) {
      gmOnly("show things to the players");
      if (!journalUuid === !image) throw new Error("Give either a journal or a picture.");
      const ids = users.map((u) => findUser(env, u).id);
      const online = game.users.filter((u: any) => u.active && u.id !== game.user.id && (!ids.length || ids.includes(u.id)));
      if (!online.length) throw new Error("None of them is online. Nothing was shown.");
      const { Journal } = foundry.documents.collections;
      if (image) Journal.showImage(image, { users: ids });
      else {
        const doc = await owned(env, journalUuid!);
        if (!["JournalEntry", "JournalEntryPage"].includes(doc.documentName)) throw new Error(`${journalUuid} is not a journal.`);
        await Journal.show(doc, { force: evenWithoutPermission, users: ids });
        const page = doc.documentName === "JournalEntryPage" ? doc : undefined;
        const blind = evenWithoutPermission ? [] : online.filter((u: any) => !(page ?? doc).testUserPermission(u, "OBSERVER"));
        if (blind.length) {
          return {
            shownTo: online.filter((u: any) => !blind.includes(u)).map((u: any) => u.name),
            mayNotOpenIt: blind.map((u: any) => u.name),
          };
        }
      }
      return { shownTo: online.map((u: any) => u.name) };
    },

    pause_game({ paused }) {
      gmOnly("pause the game");
      game.togglePause(paused, { broadcast: true });
      return { paused: !!game.paused };
    },

    async roll_table({ tableUuid, visibility }) {
      const table = await readable(env, tableUuid);
      if (table.documentName !== "RollTable") throw new Error(`${tableUuid} is not a roll table.`);
      if (!table.replacement && !table.pack && !table.isOwner) throw new Error("This table crosses off what was drawn, so only its owner can roll on it.");
      const { roll, results } = await table.draw({ messageMode: visibility });
      if (!results.length) throw new Error(`${table.name} has nothing left to draw. Reset it in Foundry.`);
      if (visibility === "blind" && !game.user.isGM) return { table: table.name, result: "Only the GM can see this roll." };
      return {
        table: table.name,
        total: roll?.total,
        results: results.map((r: any) => ({
          name: r.name || undefined,
          text: r.description ? htmlToText(r.description) : undefined,
          uuid: r.documentUuid || undefined,
        })),
        crossedOff: (!table.replacement && !table.pack) || undefined,
      };
    },
  };
}
