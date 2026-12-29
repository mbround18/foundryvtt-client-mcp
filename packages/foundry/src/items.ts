import type { ToolHandlers } from "@foundryvtt-client-mcp/contract";
import { owned } from "./access.ts";
import { d20Rules, hasD20Rules, sameName, type Used } from "./d20.ts";
import { descriptionText, shorten } from "./data.ts";
import type { FoundryEnv } from "./env.ts";
import type { recorder } from "./undo.ts";

const DESCRIPTION_CHARS = 1000;

export const canUseItems = (env: FoundryEnv) => env.game.system.id === "swade" || hasD20Rules(env);

const left = (item: any) => {
  const { quantity, uses, charges } = item?.system ?? { quantity: 0 };
  return { quantity, uses: uses?.value ?? charges?.default?.value };
};

/** Savage Worlds has no rolls for these; their text says what they do. */
async function useSwade(env: FoundryEnv, actor: any, name: string, usage?: string): Promise<Used> {
  const items = [...actor.items].filter((i: any) => i.type === "consumable");
  const item = items.find((i) => [i.id, i.uuid].includes(name)) ?? items.find((i) => sameName(i.name, name));
  if (!item) throw new Error(`${actor.name} has no consumable "${name}". Choose from: ${items.map((i) => i.name).join(", ") || "nothing"}.`);
  if (usage) throw new Error(`${item.name} has one way to use it, so leave usage out. Nothing was used.`);
  const before = JSON.stringify(left(item));
  if (item.system.quantity < 1) throw new Error(`${actor.name} has no ${item.name} left. Nothing was used.`);

  let message: any;
  const hook = env.Hooks.on("createChatMessage", (m: any, _options: unknown, userId: string) => {
    if (userId === env.game.user.id) message ??= m;
  });
  try {
    await item.consume();
  } finally {
    env.Hooks.off("createChatMessage", hook);
  }
  // The system only shows a notice on screen when it refuses.
  if (JSON.stringify(left(actor.items.get(item.id))) === before) throw new Error(`The game did not use up ${item.name}. It may have no charges left.`);
  return { item, message };
}

export function itemHandlers(env: FoundryEnv, undo: ReturnType<typeof recorder>): Pick<ToolHandlers, "use_item"> {
  return {
    async use_item(args) {
      if (!canUseItems(env)) throw new Error(`This tool does not know how items work in ${env.game.system.title}. Use update_document to change its quantity.`);
      const actor = await owned(env, args.actorUuid);
      const system = hasD20Rules(env) ? d20Rules(env) : undefined;
      const changes = [actor, ...(system?.affectedByCasting?.(actor) ?? [])].map((a) => undo.watch(a));
      let used: Used;
      try {
        used = system ? await system.use(actor, args) : await useSwade(env, actor, args.item, args.usage);
      } finally {
        undo.record(`using ${args.item}`, changes.flatMap((changed) => changed()));
      }

      const { item, message, rolled, facts } = used;
      const { identified, identification, description } = item.system;
      // What an unknown potion does is for the GM to tell.
      const known = identified !== false && (identification?.status ?? "identified") === "identified";
      const effects = known && message ? ((await system?.effects(message)) ?? []).map((e: any) => e.name) : [];
      return {
        used: item.name,
        left: left(actor.items.get(item.id)),
        description: known ? shorten(descriptionText(description), DESCRIPTION_CHARS) || undefined : undefined,
        ...facts,
        ...(rolled && { rolled: { dice: rolled.dice, total: rolled.total, parts: rolled.parts, messageUuid: rolled.message?.uuid } }),
        effects: effects.length ? effects : undefined,
        messageUuid: message?.uuid,
        next: rolled ? "Nobody is healed or hurt yet. Call apply_rolled_damage with rolled.messageUuid." : undefined,
      };
    },
  };
}
