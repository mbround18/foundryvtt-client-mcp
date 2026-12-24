import type { ToolHandlers } from "@foundryvtt-client-mcp/contract";
import { htmlToText } from "./data.ts";
import type { FoundryEnv } from "./env.ts";
import type { recorder } from "./undo.ts";

const SECRET = /api.?key|token|secret|passw|credential|licen[cs]e/i;
const isSimple = (value: unknown) => ["boolean", "number", "string"].includes(typeof value);

/** The settings window, for the same settings the user would find there. */
export function settingsHandlers(
  env: FoundryEnv,
  undo: ReturnType<typeof recorder>,
): Pick<ToolHandlers, "search_settings" | "update_setting"> {
  const { game } = env;
  const text = (key: unknown) => (typeof key === "string" && key ? htmlToText(game.i18n.localize(key)) : undefined);

  /** Settings without `config` are internal, except those SWADE shows in its own window (ammunition, setting rules). */
  const isShown = (id: string, s: any) =>
    s.config || (s.namespace === "swade" && !!env.CONFIG.SWADE?.settingConfig?.settings?.includes(id.slice("swade.".length)));
  /** World settings are only offered to users who may change them. */
  const offered = (): [string, any][] =>
    [...game.settings.settings].filter(
      ([id, s]) => isShown(id, s) && (s.scope !== "world" || game.user.can("SETTINGS_MODIFY")),
    );
  // Modules keep service keys in settings, and those have no business in a conversation.
  const isSecret = (id: string, s: any) => SECRET.test(`${id} ${text(s.name) ?? ""}`);

  function choicesOf(s: any): Record<string, string | undefined> | undefined {
    const raw = s.choices ?? s.type?.choices;
    const choices = typeof raw === "function" ? raw() : raw;
    if (!choices) return undefined;
    if (Array.isArray(choices)) return Object.fromEntries(choices.map((c) => [c, undefined]));
    return Object.fromEntries(Object.entries<any>(choices).map(([k, v]) => [k, text(v?.label ?? v)]));
  }

  return {
    search_settings({ query, limit }) {
      const wanted = query.toLowerCase();
      const found = offered()
        .map(([id, s]) => {
          const value = game.settings.get(s.namespace, s.key);
          return {
            id,
            name: text(s.name),
            hint: text(s.hint),
            scope: s.scope,
            value: isSecret(id, s) ? "(hidden: looks like a secret)" : isSimple(value) ? value : "(change this one in Foundry)",
            choices: choicesOf(s),
          };
        })
        .filter((s) => `${s.id} ${s.name} ${s.hint}`.toLowerCase().includes(wanted));
      return { total: found.length, results: found.slice(0, limit) };
    },

    async update_setting({ id, value }) {
      const setting = offered().find(([key]) => key === id)?.[1];
      if (!setting) throw new Error(`There is no setting "${id}", or this user cannot change it.`);
      if (isSecret(id, setting)) throw new Error(`"${id}" looks like a secret. Ask the user to change it in Foundry.`);
      const { namespace, key } = setting;
      const read = () => game.settings.get(namespace, key);
      const before = read();
      if (!isSimple(before)) throw new Error(`"${id}" is not a simple value. Ask the user to change it in Foundry.`);
      if (typeof value !== typeof before) throw new Error(`"${id}" needs a ${typeof before}.`);
      const choices = choicesOf(setting);
      if (choices && !Object.hasOwn(choices, String(value))) {
        throw new Error(`"${id}" must be one of: ${Object.keys(choices).join(", ")}`);
      }
      await game.settings.set(namespace, key, value);
      const after = read();
      if (after !== before) {
        undo.record(`setting ${text(setting.name) ?? id}`, [
          {
            conflict: async () => (read() === after ? null : `${id} was changed again since`),
            revert: async () => void (await game.settings.set(namespace, key, before)),
          },
        ]);
      }
      return { id, before, after, needsReload: !!setting.requiresReload || undefined };
    },
  };
}
