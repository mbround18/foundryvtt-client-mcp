import type { ToolHandlers } from "@foundryvtt-client-mcp/contract";
import { readable } from "./access.ts";
import type { FoundryEnv } from "./env.ts";
import type { recorder } from "./undo.ts";
import { findUser } from "./users.ts";

const BUTTON_MS = 5000;

export function hotbarHandlers(env: FoundryEnv, undo: ReturnType<typeof recorder>): Pick<ToolHandlers, "get_hotbar" | "set_hotbar"> {
  const { game, foundry, CONFIG, Hooks } = env;
  const target = (who?: string) => {
    const user = who === undefined ? game.user : findUser(env, who);
    if (user.id !== game.user.id && !game.user.isGM) throw new Error("Only a GM can see or change another user's macro bar.");
    return user;
  };
  const hotbarOf = (user: any): Record<string, string> => ({ ...user.hotbar });
  const describe = (user: any) =>
    Object.entries(hotbarOf(user)).map(([slot, id]) => {
      const macro = game.macros.get(id);
      return { slot: Number(slot), name: macro?.name ?? "(deleted macro)", uuid: macro?.uuid };
    });

  /** Drop something on the bar as if by hand, so that the game system makes the button its own way. */
  async function drop(doc: any, slot: number) {
    const bar = foundry.ui.hotbar;
    if (Hooks.call("hotbarDrop", bar, doc.toDragData(), String(slot)) !== false) {
      const macro = await (doc.documentName === "RollTable" ? bar._createRollTableRollMacro(doc) : bar._createDocumentSheetToggle(doc));
      return void (await game.user.assignHotbarMacro(macro, slot));
    }
    for (let waited = 0; waited < BUTTON_MS; waited += 100) {
      if (game.user.hotbar[slot]) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`The game system made no button for ${doc.name}.`);
  }

  return {
    get_hotbar: ({ user }) => describe(target(user)),

    async set_hotbar({ user: who, slots }) {
      const user = target(who);
      const isSelf = user.id === game.user.id;
      const docs = await Promise.all(slots.map(({ uuid }) => (uuid ? readable(env, uuid) : null)));
      for (const doc of docs) {
        if (doc && doc.documentName !== "Macro" && !isSelf) throw new Error(`Only macros can go on someone else's bar, and ${doc.name} is not one.`);
        if (doc && !["Macro", "Item", "Actor", "JournalEntry", "RollTable"].includes(doc.documentName)) {
          throw new Error(`A ${doc.documentName} cannot go on the macro bar. Nothing was changed.`);
        }
      }
      const save = (hotbar: object) => user.update({ hotbar }, { diff: false, recursive: false, noHook: true });
      const same = (a: Record<string, string>, b: Record<string, string>) =>
        Object.keys({ ...a, ...b }).every((slot) => a[slot] === b[slot]);
      const before = hotbarOf(user);
      const macrosBefore = new Set([...game.macros].map((m: any) => m.id));
      try {
        for (const [i, { slot }] of slots.entries()) {
          let doc = docs[i];
          // Emptied first, so that a new button can be told from the old one.
          if (hotbarOf(user)[slot] && doc?.id !== hotbarOf(user)[slot]) await user.assignHotbarMacro(null, slot);
          if (!doc) continue;
          if (doc.documentName !== "Macro") await drop(doc, slot);
          else {
            if (doc.pack) doc = await CONFIG.Macro.documentClass.create(game.macros.fromCompendium(doc));
            await user.assignHotbarMacro(doc, slot);
          }
        }
      } catch (error) {
        await save(before);
        throw new Error(`${(error as Error).message} The macro bar is as it was.`);
      } finally {
        const after = hotbarOf(user);
        const made = [...game.macros].filter((m: any) => !macrosBefore.has(m.id));
        if (made.length || !same(before, after)) {
          undo.record(`macro bar of ${user.name}`, [
            ...made.map(undo.created),
            {
              conflict: async () => (same(hotbarOf(user), after) ? null : "the macro bar was changed again since"),
              revert: async () => void (await save(before)),
            },
          ]);
        }
      }
      return { user: user.name, hotbar: describe(user) };
    },
  };
}
