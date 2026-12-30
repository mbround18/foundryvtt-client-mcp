import type { FoundryEnv } from "./env.ts";

/** What a player can open in the UI at Observer level. Anything else (scenes, tokens, cards) needs ownership. */
const OBSERVABLE = new Set([
  "Actor",
  "Item",
  "JournalEntry",
  "JournalEntryPage",
  "ActiveEffect",
  "RollTable",
  "TableResult",
  "Macro",
]);

/**
 * Foundry sends clients more than the UI shows them, so reading `game` directly would leak GM material.
 * Every read goes through here to keep Claude to what the user could open themselves.
 */
export function canRead(env: FoundryEnv, doc: any): boolean {
  if (doc.documentName === "ChatMessage") return doc.visible && doc.isContentVisible;
  if (doc.pack && !env.game.packs.get(doc.pack)?.visible) return false;
  if (doc.isOwner) return true;
  return OBSERVABLE.has(doc.documentName) && doc.testUserPermission(env.game.user, "OBSERVER");
}

/** Resolve a UUID, answering the same for "missing" and "not allowed" so hidden documents stay hidden. */
export async function readable(env: FoundryEnv, uuid: string): Promise<any> {
  const doc = await env.foundry.utils.fromUuid(uuid);
  // A GM owns these too, but only the settings tools know which hold a secret and which may be changed.
  if (doc?.documentName === "Setting") throw new Error("Use search_settings and update_setting for settings.");
  if (!doc || !canRead(env, doc)) throw new Error(`${uuid} does not exist, or this user cannot see it.`);
  return doc;
}

export async function owned(env: FoundryEnv, uuid: string): Promise<any> {
  const doc = await readable(env, uuid);
  if (!doc.isOwner) throw new Error(`This user can see ${doc.name ?? uuid} but does not own it, so cannot change it.`);
  return doc;
}

/** Everything that ails someone. Pathfinder keeps conditions as items, some with a value such as "frightened 2". */
export function statusesOf(actor: any): string[] {
  const conditions: any[] = actor.conditions?.active ?? [];
  const named = conditions.map((c) => (c.slug === "persistent-damage" ? c.name.toLowerCase() : c.value ? `${c.slug} ${c.value}` : c.slug));
  return [...new Set<string>([...(actor.statuses ?? []), ...named])];
}
