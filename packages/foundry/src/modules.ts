import type { ToolHandlers } from "@foundryvtt-client-mcp/contract";
import { htmlToText } from "./data.ts";
import type { FoundryEnv } from "./env.ts";
import type { recorder } from "./undo.ts";

const SETTING = ["core", "moduleConfiguration"] as const;
/** Long enough for the answer to leave the page first. */
const RELOAD_MS = 500;

export function moduleHandlers(
  env: FoundryEnv,
  undo: ReturnType<typeof recorder>,
): Pick<ToolHandlers, "list_modules" | "set_modules" | "reload_game"> {
  const { game, foundry } = env;
  const mayChange = () => game.user.can("SETTINGS_MODIFY");
  const all = (): any[] => [...game.modules.values()];
  /** What is saved, which differs from what is loaded until the page reloads. */
  const chosen = (): Record<string, boolean> => ({ ...game.settings.get(...SETTING) });
  const find = (idOrTitle: string) => {
    const wanted = idOrTitle.trim().toLowerCase();
    const module = game.modules.get(idOrTitle) ?? all().find((m) => m.title.toLowerCase() === wanted);
    if (!module) throw new Error(`No module "${idOrTitle}" is installed. New ones are installed on Foundry's setup screen. Nothing was changed.`);
    return module;
  };

  /** Why Foundry's own window would not offer this version, if so. */
  function mismatch({ minimum, maximum }: any = {}, version: string): string | undefined {
    const { isNewerVersion } = foundry.utils;
    if (minimum && isNewerVersion(minimum, version)) return `${minimum} or newer`;
    if (maximum && isNewerVersion(version, maximum, { majorOnly: Number.isInteger(Number(maximum)) })) return `${maximum} or older`;
  }

  return {
    list_modules({ query, activeOnly }) {
      const saved = mayChange() ? chosen() : {};
      const wanted = query.toLowerCase();
      return all()
        .filter((m) => (mayChange() && !activeOnly) || m.active)
        .filter((m) => `${m.id} ${m.title}`.toLowerCase().includes(wanted))
        .map((m) => ({
          id: m.id,
          title: m.title,
          version: m.version,
          active: !!m.active,
          afterReload: mayChange() && !!saved[m.id] !== !!m.active ? !!saved[m.id] : undefined,
          needs: [...(m.relationships?.requires ?? [])].filter((r: any) => r.type === "module").map((r: any) => r.id),
          description: m.description ? htmlToText(m.description).slice(0, 200) : undefined,
        }));
    },

    async set_modules({ enable, disable }) {
      if (!mayChange()) throw new Error("This user may not change modules.");
      const before = chosen();
      const after = { ...before };
      const off = disable.map(find);
      const asked = enable.map(find);
      for (const m of off) after[m.id] = false;

      const queue = [...asked];
      for (const m of queue) {
        after[m.id] = true;
        const system = [...(m.relationships?.systems ?? [])].find((s: any) => s.id === game.system.id);
        const wrong = mismatch(system?.compatibility, game.system.version);
        if (wrong) throw new Error(`${m.title} needs ${game.system.title} ${wrong}. Nothing was changed.`);
        for (const need of m.relationships?.requires ?? []) {
          if (need.type !== "module") continue;
          const other = game.modules.get(need.id);
          if (!other) throw new Error(`${m.title} needs the module "${need.id}", which is not installed. Nothing was changed.`);
          const version = mismatch(need.compatibility, other.version);
          if (version) throw new Error(`${m.title} needs ${other.title} ${version}. Nothing was changed.`);
          if (!queue.includes(other)) queue.push(other);
        }
      }
      for (const m of off) {
        if (after[m.id]) throw new Error(`${m.title} is needed by what you turn on. Nothing was changed.`);
        const users = all().filter((o) => after[o.id] && [...(o.relationships?.requires ?? [])].some((r: any) => r.id === m.id));
        if (users.length) throw new Error(`${users.map((o) => o.title).join(", ")} need ${m.title}. Turn those off too. Nothing was changed.`);
      }

      const changed = all().filter((m) => !!before[m.id] !== !!after[m.id]);
      if (!changed.length) return { changed: [], note: "They already were set that way." };
      await game.settings.set(...SETTING, after);
      const saved = JSON.stringify(chosen());
      undo.record("module changes", [
        {
          conflict: async () => (JSON.stringify(chosen()) === saved ? null : "the modules were changed again since"),
          revert: async () => void (await game.settings.set(...SETTING, before)),
        },
      ]);
      return {
        changed: changed.map((m) => ({ id: m.id, title: m.title, on: !!after[m.id] })),
        alsoTurnedOn: changed.filter((m) => after[m.id] && !asked.includes(m)).map((m) => m.title),
        needsReload: "Nothing happens until reload_game with everyone: true. Ask the user when.",
      };
    },

    reload_game({ everyone }) {
      if (everyone && !mayChange()) throw new Error("This user cannot reload the page for others.");
      setTimeout(() => {
        if (everyone) game.socket.emit("reload");
        foundry.utils.debouncedReload();
      }, RELOAD_MS);
      return { reloading: true, next: "Wait about 15 seconds, then call foundry_status." };
    },
  };
}
