import type { ToolHandlers } from "@foundryvtt-client-mcp/contract";
import { canRead, readable, statusesOf } from "./access.ts";
import { descriptionText, shorten, stripSecrets } from "./data.ts";
import type { FoundryEnv } from "./env.ts";

type Sheet = Record<string, unknown>;
/** Reads the prepared actor, so the numbers are the ones the sheet shows. Anything may be missing: sheets are often half filled. */
type Reader = (actor: any, items: any[], env: FoundryEnv) => Sheet | Promise<Sheet>;

const signed = (n: number | undefined) => (n === undefined ? undefined : n < 0 ? `${n}` : `+${n}`);
/** "3/5", or nothing where the sheet has no such track. */
const track = (t: any) => (Number(t?.max) > 0 ? `${t.value ?? 0}/${t.max}` : undefined);
const some = <T>(list: T[] | undefined) => (list?.length ? list : undefined);
const ofType = (items: any[], ...types: string[]) => items.filter((i) => types.includes(i.type));
const names = (items: any[]) => items.map((i) => i.name);

function mapped(source: any, show: (value: any, key: string) => unknown, label = (_value: any, key: string) => key): Sheet {
  const entries = Object.entries<any>(source ?? {}).map(([key, value]) => [label(value, key), show(value, key)]);
  return Object.fromEntries(entries.filter(([, shown]) => shown !== undefined));
}
const nonZero = (n: any) => n || undefined;
/** One of a thing goes without saying. */
const quantity = (item: any) => (item.system.quantity === 1 ? undefined : item.system.quantity);

const EQUIP_STATUS = ["stored", "carried", "off hand", "equipped", "main hand", "two hands"];

const swade: Reader = ({ system }, items) => {
  const { attributes, stats, wounds, fatigue, bennies, powerPoints, pace, advances, details } = system;
  const die = (t: any) => (t?.die ? `d${t.die.sides}${t.die.modifier ? signed(t.die.modifier) : ""}` : undefined);
  const { value: toughness, armor } = stats?.toughness ?? {};
  const carried = (i: any) => EQUIP_STATUS[i.system.equipStatus];
  return {
    rank: advances?.rank,
    advances: advances?.value,
    wounds: track(wounds),
    fatigue: track(fatigue),
    bennies: bennies?.value,
    powerPoints: mapped(powerPoints, track),
    parry: stats?.parry?.value,
    toughness: armor ? `${toughness} (${armor} from armor)` : toughness,
    pace: mapped(pace, (v, key) => (["ground", "fly", "swim", "burrow"].includes(key) ? nonZero(v) : undefined)),
    currency: details?.currency,
    attributes: mapped(attributes, die),
    skills: Object.fromEntries(ofType(items, "skill").map((i) => [i.name, die(i.system)])),
    edges: names(ofType(items, "edge")),
    hindrances: ofType(items, "hindrance").map((i) => (i.system.isMajor ? `${i.name} (major)` : i.name)),
    abilities: some(names(ofType(items, "ability"))),
    weapons: ofType(items, "weapon").map((i) => ({
      id: i.id,
      name: i.name,
      skill: i.system.actions?.trait || undefined,
      damage: i.system.damage || undefined,
      range: i.system.range || undefined,
      ap: nonZero(i.system.ap),
      shots: i.system.shots ? `${i.system.currentShots ?? 0}/${i.system.shots}` : undefined,
      quantity: quantity(i),
      carried: carried(i),
    })),
    powers: ofType(items, "power").map((i) => ({
      id: i.id,
      name: i.name,
      powerPoints: i.system.pp,
      damage: i.system.damage || undefined,
      range: i.system.range || undefined,
      duration: i.system.duration || undefined,
      trappings: i.system.trapping || undefined,
      description: shorten(descriptionText(i.isOwner ? i.system.description : stripSecrets(i.system.description)), 500) || undefined,
    })),
    gear: items
      .filter((i) => i.type !== "weapon" && i.system.quantity !== undefined)
      .map((i) => ({ id: i.id, name: i.name, armor: nonZero(i.system.armor), quantity: quantity(i), carried: carried(i) })),
  };
};

const dnd5e: Reader = ({ system, spellcastingClasses }, items, { CONFIG, game }) => {
  const rules = game.settings.get("dnd5e", "rulesVersion") === "legacy" ? "2014" : "2024";
  /** Named only where it is not the edition this game plays by. */
  const otherRules = (i: any) => (i.system.source?.rules && i.system.source.rules !== rules ? i.system.source.rules : undefined);
  const { abilities, attributes: at = {}, skills, spells: slots, details, currency } = system;
  const uses = (i: any) => track(i.system.uses);
  const effect = (i: any) => ({
    damage: some(i.labels?.damages?.map((d: any) => d.label)),
    range: i.labels?.range || i.labels?.reach || undefined,
    uses: uses(i),
  });
  const isAttack = (i: any) => i.type === "weapon" || (i.type !== "spell" && !!i.labels?.toHit);
  const spells = ofType(items, "spell");
  const proficiency = (value: number) => ({ 0.5: " half proficient", 1: " proficient", 2: " expertise" })[value] ?? "";
  return {
    rules,
    level: details?.level,
    challenge: details?.cr,
    species: details?.race?.name,
    background: details?.background?.name,
    classes: some(ofType(items, "class").map((i) => `${i.name} ${i.system.levels}${otherRules(i) ? ` (${otherRules(i)} rules)` : ""}`)),
    subclasses: some(names(ofType(items, "subclass"))),
    hp: track(at.hp),
    tempHp: nonZero(at.hp?.temp),
    armorClass: at.ac?.value,
    initiative: signed(at.init?.total),
    // How far someone jumps follows from their strength.
    speed: mapped(at.movement?.speeds, (v, key) => (v && key !== "jump" ? `${v} ${at.movement.units}` : undefined)),
    proficiency: signed(at.prof),
    inspiration: at.inspiration || undefined,
    exhaustion: nonZero(at.exhaustion),
    hitDice: track(at.hd),
    deathSaves: at.death?.success || at.death?.failure ? { successes: at.death.success, failures: at.death.failure } : undefined,
    currency: mapped(currency, nonZero),
    abilities: mapped(abilities, (a) => `${a.value} (${signed(a.mod)}), save ${signed(a.save?.value)}`),
    skills: mapped(skills, (s) => `${signed(s.total)}${proficiency(s.value)}`, (_s, key) => CONFIG.DND5E.skills[key]?.label ?? key),
    passivePerception: skills?.prc?.passive,
    attacks: items.filter(isAttack).map((i) => ({
      id: i.id, name: i.name, toHit: i.labels?.toHit, ...effect(i), quantity: quantity(i), equipped: i.system.equipped,
    })),
    spellcasting: spells.length
      ? {
          attack: signed(at.spell?.attack),
          saveDc: at.spell?.dc,
          slots: mapped(slots, track, (s, key) => (key === "pact" ? `pact, level ${s.level}` : `level ${s.level}`)),
        }
      : undefined,
    spells: some(spells.map((i) => ({
      id: i.id,
      name: i.name,
      level: i.system.level,
      class: spellcastingClasses?.[i.system.classIdentifier]?.name,
      rules: otherRules(i),
      // Only these are prepared; pact magic, innate spells and cantrips are always at hand.
      prepared: i.system.method === "spell" && i.system.level > 0 ? !!i.system.prepared : undefined,
      ...effect(i),
    }))),
    features: ofType(items, "feat").filter((i) => !isAttack(i)).map((i) => ({ id: i.id, name: i.name, ...effect(i) })),
    gear: items
      .filter((i) => !isAttack(i) && i.system.quantity !== undefined)
      .map((i) => ({ id: i.id, name: i.name, quantity: quantity(i), equipped: i.system.equipped, uses: uses(i) })),
  };
};

const RANKS = ["", " trained", " expert", " master", " legendary"];

const pf2e: Reader = async (actor, items) => {
  const { abilities, attributes: at = {}, saves, perception, skills, resources, movement, details, actions } = actor.system;
  const modifier = (s: any) => (s ? `${signed(s.totalModifier ?? s.value ?? 0)}${RANKS[s.rank] ?? ""}` : undefined);
  const labelled = (s: any, key: string) => s.label ?? key;
  const strikes = (actions ?? []).filter((a: any) => a.type === "strike");
  const nameOf = (id: string | null) => items.find((i) => i.id === id)?.name ?? "(empty)";

  function casting(entry: any) {
    const spells = [...(entry.spells ?? [])];
    // An empty one still has slots to fill, but rituals are listed for everyone.
    if (!spells.length && !items.some((i) => i.id === entry.id)) return [];
    const byRank = (show: (slot: any) => unknown) => mapped(entry.system?.slots, show, (_s, key) => key.replace("slot", "rank "));
    const listed = entry.isPrepared && !entry.isFlexible;
    return [{
      id: entry.id,
      name: entry.name,
      attack: signed(entry.statistic?.mod),
      saveDc: entry.statistic?.dc?.value,
      prepared: listed ? byRank((s) => some(s.prepared?.map((p: any) => `${nameOf(p.id)}${p.id && p.expended ? " (used)" : ""}`))) : undefined,
      slots: listed || entry.isInnate ? undefined : byRank(track),
      spells: spells.map((s: any) => ({ id: s.id, name: s.name, rank: s.rank, uses: entry.isInnate ? track(s.system.location?.uses) : undefined })),
    }];
  }

  const entries: any[] = actor.spellcasting?.contents ?? [];
  const filed = new Set(entries.flatMap((e) => [...(e.spells ?? [])].map((s: any) => s.id)));
  return {
    level: details?.level?.value,
    ancestry: ofType(items, "ancestry")[0]?.name,
    heritage: ofType(items, "heritage")[0]?.name,
    background: ofType(items, "background")[0]?.name,
    class: ofType(items, "class")[0]?.name,
    hp: track(at.hp),
    tempHp: nonZero(at.hp?.temp),
    armorClass: at.ac?.value,
    dying: nonZero(at.dying?.value),
    wounded: nonZero(at.wounded?.value),
    doomed: nonZero(at.doomed?.value),
    heroPoints: track(resources?.heroPoints),
    focusPoints: track(resources?.focus),
    speed: mapped(movement?.speeds, (s, key) => (key === "travel" ? undefined : nonZero(s?.value))),
    currency: mapped(actor.inventory?.coins, (n) => (typeof n === "number" ? nonZero(n) : undefined)),
    abilities: mapped(abilities, (a) => signed(a.mod)),
    saves: mapped(saves, modifier, labelled),
    perception: modifier(perception),
    skills: mapped(skills, modifier, labelled),
    strikes: await Promise.all(strikes.map(async (s: any) => ({
      id: s.item?.id,
      name: s.label,
      toHit: s.variants?.map((v: any) => v.label),
      // Without getFormula this would roll the damage in chat.
      damage: await Promise.resolve(s.damage?.({ getFormula: true })).catch(() => undefined),
      ready: s.ready,
      traits: some(s.item?.system?.traits?.value),
    }))),
    spellcasting: some(entries.flatMap(casting)),
    // These can't be cast until system.location.value names an entry.
    spellsWithoutEntry: some(ofType(items, "spell").filter((i) => !i.isRitual && !filed.has(i.id)).map((i) => ({ id: i.id, name: i.name, rank: i.rank }))),
    feats: names(ofType(items, "feat")),
    actions: some(names(ofType(items, "action"))),
    gear: items
      .filter((i) => i.system.quantity !== undefined)
      .map((i) => ({ id: i.id, name: i.name, quantity: quantity(i), carried: i.system.equipped?.carryType, uses: track(i.system.uses) })),
  };
};

const other: Reader = (_actor, items) => {
  const byType: Record<string, string[]> = {};
  for (const { type, name } of items) (byType[type] ??= []).push(name);
  return { items: byType, next: "This game system has no summary yet. Read its numbers with get_document and paths." };
};

const READERS: Record<string, Reader> = { swade, dnd5e, pf2e };

/** What someone is under for now. Pathfinder keeps these as items, and hides the ones a GM left unidentified. */
function effectsOn(actor: any, items: any[], isGM: boolean): string[] {
  const active = [...(actor.allApplicableEffects?.() ?? [])].filter((e: any) => e.active && e.isTemporary);
  return [...new Set(names([...active, ...ofType(items, "effect").filter((i) => isGM || !i.system.unidentified)]))];
}

export function sheetHandlers(env: FoundryEnv): Pick<ToolHandlers, "get_character"> {
  const { game } = env;
  return {
    async get_character({ actorUuid }) {
      const uuid = actorUuid ?? game.user.character?.uuid;
      if (!uuid) throw new Error("This user has no character assigned. Find one with search_documents (documentName Actor, ownedOnly) and pass its actorUuid.");
      const actor = await readable(env, uuid);
      if (actor.documentName !== "Actor") throw new Error(`${uuid} is not an actor. For a token, pass its actorUuid from list_tokens.`);
      const items = [...actor.items].filter((i: any) => canRead(env, i));
      const read = Object.hasOwn(READERS, game.system.id) ? READERS[game.system.id]! : other;
      return {
        uuid: actor.uuid,
        name: actor.name,
        type: actor.type,
        owned: actor.isOwner,
        itemUuids: `${actor.uuid}.Item.<id>`,
        statuses: statusesOf(actor),
        effects: effectsOn(actor, items, game.user.isGM),
        ...(await read(actor, items, env)),
      };
    },
  };
}
