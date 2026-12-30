import type { ToolInput } from "@foundryvtt-client-mcp/contract";
import { readable } from "./access.ts";
import { choiceSheet, exactly, find, isUuid, shown, type Option } from "./choices.ts";
import { sameName } from "./d20.ts";
import type { FoundryEnv } from "./env.ts";
import { slugOf } from "./pf2e.ts";
import type { recorder } from "./undo.ts";

type Sheet = ReturnType<typeof choiceSheet>;
/** A feat from the compendium index, which has the fields below, or the whole item. */
type Feat = any;

const MAX_LEVEL = 20;
const RANKS = ["untrained", "trained", "expert", "master", "legendary"];
/** The level from which a skill increase can give the rank. */
const RANK_LEVEL: Record<number, number> = { 3: 7, 4: 15 };
const FEAT_FIELDS = ["category", "level.value", "maxTakable", "onlyLevel1", "prerequisites.value", "publication", "slug", "source", "traits"].map((f) => `system.${f}`);
const SLOT_NAMES: Record<string, string> = {
  ancestry: "Ancestry feat", class: "Class feat", archetype: "Archetype feat", skill: "Skill feat", general: "General feat", mythic: "Mythic feat",
};

const health = ({ system }: any) => ({ value: system.attributes.hp.value, max: system.attributes.hp.max });
const traitsOf = (feat: Feat): string[] => feat.system.traits?.value ?? [];
const isDedication = (feat: Feat) => traitsOf(feat).includes("dedication");
const slugFor = (item: any): string => item.system.slug || slugOf(item.name);
const ownedFeats = (actor: any): any[] => actor.itemTypes.feat;
const prerequisitesOf = (feat: Feat): string[] => (feat.system.prerequisites?.value ?? []).map((p: any) => String(p.value).trim()).filter(Boolean);

/** A copy of the character to try things on. The system would send what it changes on one to the server, so the copy refuses. */
function copyOf(actor: any, changes: object = {}): any {
  const copy = actor.clone(changes, { keepId: true });
  const nothing = async () => [];
  Object.assign(copy, { createEmbeddedDocuments: nothing, updateEmbeddedDocuments: nothing, deleteEmbeddedDocuments: nothing, update: async () => copy });
  // The system works on copies of its own.
  const clone = copy.clone.bind(copy);
  copy.clone = (data: object = {}) => copyOf({ clone }, data);
  return copy;
}

/** Has the system work out what adding items would give, along with all they bring and ask, without saving any of it. */
async function tryAdding({ foundry, CONFIG, Hooks }: FoundryEnv, parent: any, sources: any[]): Promise<any[]> {
  if (!sources.length) return [];
  const made: any[] = [];
  const hook = Hooks.on("preCreateItem", (item: any) => void (item.parent === parent && made.push(item.toObject())));
  try {
    const data = sources.map((s) => ({ ...s, _id: s._id ?? foundry.utils.randomID() }));
    await CONFIG.Item.documentClass.createDocuments(data, { parent, dryRun: true, keepId: true, render: false });
  } finally {
    Hooks.off("preCreateItem", hook);
  }
  return made;
}

/** Answers the windows in which features and feats ask for a choice. Trying out, those without an answer are noted and closed; otherwise they stay for the user. */
function answerPrompts(env: FoundryEnv, actor: any, sheet: Sheet, trying: boolean): () => void {
  const seen = new Set<any>();
  async function answer(app: any) {
    const options: Option[] = app.choices.map((c: any, i: number) => ({ value: typeof c.value === "string" ? c.value : String(i), label: c.label }));
    const { more, ...listed } = shown(options);
    const need = {
      choose: app.allowNoSelection ? "1, or none with []" : 1,
      ...listed,
      more: more ?? (app.allowedDrops ? "Other items that fit can be given by UUID." : undefined),
    };
    const picked = await sheet.settle<{ choice: any }>(`${app.item.name}: ${app.prompt}`, need, async (picks) => {
      if (!picks.length && app.allowNoSelection) return { value: { choice: null }, labels: ["none"] };
      exactly(1, picks);
      const pick = picks[0]!;
      if (app.allowedDrops && isUuid(pick) && !options.some((o) => o.value === pick)) {
        const item = await readable(env, pick);
        if (item.documentName !== "Item" || !app.allowedDrops.predicate.test(item.getRollOptions("item"))) throw new Error(`${item.name} does not fit here.`);
        return { value: { choice: { value: item.uuid, label: item.name } }, labels: [item.name] };
      }
      const option = find(options, pick);
      return { value: { choice: app.choices[options.indexOf(option)] }, labels: [option.label] };
    });
    if (picked) app.selection = picked.choice;
    else if (!trying) return;
    else {
      // Spares the user the system's warning that nothing was selected.
      const rule = app.item.rules?.find((r: any) => r.choices === app.choices);
      if (rule) rule.allowNoSelection = true;
    }
    await app.close();
  }
  const hook = env.Hooks.on("renderPickAThingPrompt", (app: any) => {
    if (app.item?.actor?.id !== actor.id || seen.has(app)) return;
    seen.add(app);
    void answer(app);
  });
  return () => env.Hooks.off("renderPickAThingPrompt", hook);
}

/** The feats in the compendiums this table has switched on, without the books the GM has filtered out. */
async function allFeats({ game }: FoundryEnv): Promise<Feat[]> {
  const { compendiumBrowser } = game.pf2e;
  const packs = compendiumBrowser.loadedPacks("feat").filter((id: string) => game.packs.get(id)?.visible);
  const feats: Feat[] = [];
  for await (const { index } of compendiumBrowser.packLoader.loadPacks("Item", packs, FEAT_FIELDS)) {
    for (const entry of index) if (entry.type === "feat") feats.push(entry);
  }
  return feats;
}

/** Prerequisites are written for people. True or false where the sheet can tell, undefined where it takes a person. */
function meets({ CONFIG, game }: FoundryEnv, actor: any, known: Set<string>): (text: string) => boolean | undefined {
  const has = new Set([...actor.items].flatMap((i: any) => [i.name.toLowerCase(), slugFor(i)]));
  const rankOf = (name: string): number | undefined => {
    const slug = slugOf(name);
    if (slug === "perception") return actor.system.perception?.rank;
    const save = actor.system.saves?.[slug];
    if (save) return save.rank;
    return actor.system.skills[slug]?.rank ?? actor.system.skills[slug.replace(/-lore$/, "")]?.rank;
  };
  return (text) => {
    const ranked = /^(trained|expert|master|legendary) in (.+)$/i.exec(text);
    if (ranked) {
      const wanted = RANKS.indexOf(ranked[1]!.toLowerCase());
      const names = ranked[2]!.split(/,\s*(?:or |and )?| or | and /i).filter(Boolean);
      const met = names.map(rankOf).map((rank) => (rank === undefined ? undefined : rank >= wanted));
      if (/ or /i.test(ranked[2]!)) return met.includes(true) || (met.includes(undefined) ? undefined : false);
      return met.includes(undefined) ? undefined : !met.includes(false);
    }
    const scored = /^(\w+) \+(\d)$/.exec(text);
    const ability = scored && Object.entries<string>(CONFIG.PF2E.abilities).find(([, label]) => sameName(game.i18n.localize(label), scored[1]!));
    if (ability) return (actor.system.abilities[ability[0]]?.mod ?? 0) >= Number(scored![2]);
    if (has.has(text.toLowerCase()) || has.has(slugOf(text))) return true;
    return known.has(text.toLowerCase()) ? false : undefined;
  };
}

/** Why a feat cannot go in a slot, or nothing if it can. Goes by the filter the sheet's own feat browser opens with. */
function misfit(feat: Feat, group: any, slot: any): string | undefined {
  const { name, system } = feat;
  const filter = slot.filter ?? group.filter ?? {};
  const categories: string[] = filter.categories ?? group.supported ?? [];
  const category = isDedication(feat) ? "class" : system.category;
  if (categories.length && !categories.includes(category)) return `${name} is a ${category} feat, which does not go there.`;
  if (system.level.value > slot.level) return `${name} is a level ${system.level.value} feat.`;
  const has = traitsOf(feat);
  const wanted: string[] = filter.traits ?? [];
  const not: string[] = filter.omitTraits ?? [];
  const universal = group.id === "ancestry" && system.traits?.otherTags?.includes("universal");
  const fits = !wanted.length || universal || (filter.conjunction === "and" ? wanted.every((t) => has.includes(t)) : wanted.some((t) => has.includes(t)));
  if (!fits || not.some((t) => has.includes(t))) return `${name} does not fit there, which takes feats with the trait ${wanted.join(filter.conjunction === "and" ? " and " : " or ")}.`;
}

/** Whether they have the feat as often as it can be taken. */
function used(feat: Feat, items: any[]): string | undefined {
  if (feat.system.onlyLevel1) return `${feat.name} can only be taken at level 1.`;
  const most = feat.system.maxTakable === undefined ? 1 : (feat.system.maxTakable ?? Infinity);
  const times = items.filter((i) => slugFor(i) === slugFor(feat)).length;
  if (times >= most) return `They already have ${feat.name}.`;
}

/** Adds the choices of attribute boosts, and of a skill to raise. Returns what changes on the sheet. */
async function growth({ CONFIG, game }: FoundryEnv, actor: any, level: number, sheet: Sheet) {
  const system: any = { details: { level: { value: level } } };
  let lore: { _id: string; system: { proficient: { value: number } } } | undefined;

  const { manual, boosts, allowedBoosts } = actor.system.build.attributes;
  const then = copyOf(actor, { system }).system.build.attributes.allowedBoosts;
  const set = Object.keys(then).find((s) => then[s] > (allowedBoosts[s] ?? 0));
  if (set) {
    const had: string[] = boosts[set] ?? [];
    const count = Math.min(then[set] - (allowedBoosts[set] ?? 0), then[set] - had.length);
    const labels = Object.entries<string>(CONFIG.PF2E.abilities).map(([value, label]) => ({ value, label: game.i18n.localize(label) }));
    const options = labels.filter((o) => !had.includes(o.value));
    if (manual) sheet.notes.push(`The attribute modifiers were typed in by hand, so this level's ${count} attribute boosts have to be too.`);
    else if (count > 0) {
      const picked = await sheet.settle("Attribute boosts", { choose: count, ...shown(options) }, async (picks) => {
        exactly(count, picks);
        const found = picks.map((p) => find(options, p));
        if (new Set(found).size < found.length) throw new Error("Each attribute can be boosted once.");
        return { value: found.map((o) => o.value), labels: found.map((o) => o.label) };
      });
      if (picked) {
        const build = actor.toObject().system.build ?? {};
        system.build = { ...build, attributes: { ...build.attributes, boosts: { ...build.attributes?.boosts, [set]: [...had, ...picked] } } };
      }
    }
  }

  if (actor.class.system.skillIncreaseLevels?.value.includes(level)) {
    // Lore that a feat or background grants has no item of its own to raise.
    const skills = Object.entries<any>(actor.system.skills).filter(([, s]) => !s.lore || s.itemId);
    const label = (s: any) => game.i18n.localize(s.label);
    const open = (s: any) => s.rank < 4 && level >= (RANK_LEVEL[s.rank + 1] ?? 0);
    const all = skills.map(([value, s]) => ({ value, label: label(s) }));
    const options = all.filter((o) => open(actor.system.skills[o.value]));
    const picked = await sheet.settle("Skill increase", { choose: 1, ...shown(options) }, async (picks) => {
      exactly(1, picks);
      const { value, label } = find(all, picks[0]!);
      const { rank, itemId } = actor.system.skills[value];
      if (rank === 4) throw new Error(`${label} is legendary already.`);
      if (!open({ rank })) throw new Error(`${label} can become ${RANKS[rank + 1]} from level ${RANK_LEVEL[rank + 1]}.`);
      return { value: { key: value, rank: rank + 1, itemId }, labels: [`${label} (${RANKS[rank + 1]})`] };
    });
    if (picked?.itemId) lore = { _id: picked.itemId, system: { proficient: { value: picked.rank } } };
    else if (picked) system.skills = { [picked.key]: { rank: picked.rank } };
  }
  return { system, lore };
}

/** Asks for a feat for each slot the level opens. Returns them ready to add. */
async function pickFeats(env: FoundryEnv, actor: any, level: number, sheet: Sheet): Promise<any[]> {
  const { game } = env;
  const slots = [...actor.feats].flatMap((group: any) => Object.values<any>(group.slots ?? {}).map((slot) => ({ group, slot }))).filter(({ slot }) => !slot.feat);
  const nameOf = (group: any) => SLOT_NAMES[group.id] ?? game.i18n.localize(group.label);
  const earlier = slots.filter(({ slot }) => slot.level < level).map(({ group, slot }) => `${nameOf(group)} ${slot.level}`);
  if (earlier.length) sheet.notes.push(`Feat slots of earlier levels are still empty: ${earlier.join(", ")}. Fill them on the sheet.`);
  const open = slots.filter(({ slot }) => slot.level === level);
  if (!open.length) return [];

  const feats = await allFeats(env);
  const check = meets(env, actor, new Set(feats.map((f) => f.name.toLowerCase())));
  const items = ownedFeats(actor).slice();
  const picked: any[] = [];
  for (const { group, slot } of open) {
    const doubt = (feat: Feat) => prerequisitesOf(feat).filter((p) => check(p) === undefined);
    const fitting = feats.filter((f) => !misfit(f, group, slot) && !used(f, items));
    // There are some two hundred dedications, and as many skill feats for a general slot, so those go by name.
    const own = fitting.filter((f) => !(group.id === "general" && f.system.category === "skill") && (group.id === "archetype" || !isDedication(f)));
    const listed = own
      .filter((f) => (f.system.traits?.rarity ?? "common") === "common" && prerequisitesOf(f).every((p) => check(p) !== false))
      .sort((a, b) => b.system.level.value - a.system.level.value || a.name.localeCompare(b.name));
    const { options, more } = shown(listed.map((f) => ({ value: f.uuid, label: f.name, prerequisites: doubt(f).join("; ") || undefined })));
    const also = [
      group.id === "class" && fitting.some(isDedication) && "An archetype's dedication feat, which is how to multiclass, goes here too: give its name.",
      group.id === "general" && "A skill feat goes here too: give its name.",
    ];
    const need = { choose: 1, options, more: [more, ...also].filter(Boolean).join(" ") || undefined };

    const feat = await sheet.settle<{ doc?: any }>(nameOf(group), need, async (picks) => {
      if (!picks.length) return { value: {}, labels: ["none yet"] };
      exactly(1, picks);
      const pick = picks[0]!;
      const named = feats.filter((f) => f.uuid === pick || sameName(f.name, pick));
      const fits = named.filter((f) => !misfit(f, group, slot));
      if (fits.length > 1) throw new Error(`Several feats are called ${pick}. Give the UUID of one: ${fits.map((f) => f.uuid).join(", ")}.`);
      if (!named.length && !isUuid(pick)) throw new Error(`No feat "${pick}" in the compendiums this game uses.`);
      const doc = await readable(env, (fits[0] ?? named[0])?.uuid ?? pick);
      if (doc.documentName !== "Item" || doc.type !== "feat") throw new Error(`${doc.name} is not a feat.`);
      const wrong = misfit(doc, group, slot) ?? used(doc, items);
      if (wrong) throw new Error(wrong);
      return { value: { doc }, labels: [doc.name] };
    });
    if (feat && !feat.doc) sheet.notes.push(`The ${nameOf(group)} of level ${level} is still to be chosen, on the sheet.`);
    if (!feat?.doc) continue;

    const { doc } = feat;
    const unmet = prerequisitesOf(doc).filter((p) => check(p) === false);
    if (unmet.length) sheet.notes.push(`By the rules ${doc.name} needs ${unmet.join(" and ")}, which ${actor.name} does not have. The game does not enforce this; tell the user.`);
    if (doubt(doc).length) sheet.notes.push(`${doc.name} asks for this, which the sheet cannot tell: ${doubt(doc).join("; ")}.`);
    const rarity = doc.system.traits.rarity;
    if (rarity && rarity !== "common") sheet.notes.push(`${doc.name} is ${rarity}, so the GM has to allow it.`);
    if (isDedication(doc) && items.some(isDedication)) {
      sheet.notes.push("By the rules, a second dedication usually needs two other feats of the first archetype. The game does not enforce this; tell the user.");
    }
    items.push(doc);
    const data = game.items.fromCompendium(doc);
    picked.push({ ...data, system: { ...data.system, location: slot.id, level: { ...data.system.level, taken: slot.level } } });
  }
  return picked;
}

/** Pathfinder saves a level at once, so everything is tried on a copy of the character first. */
export async function levelUpPathfinder(env: FoundryEnv, undo: ReturnType<typeof recorder>, actor: any, args: ToolInput<"level_up">) {
  const { class: cls } = actor;
  if (!cls) throw new Error(`${actor.name} has no class yet. Add an ancestry, heritage, background and class with add_from_compendium first.`);
  if (args.class && ![cls.id, cls.uuid, cls.sourceId].includes(args.class) && !sameName(cls.name, args.class)) {
    throw new Error(`${actor.name} is a ${cls.name}, and a Pathfinder character keeps one class. To multiclass, take the other class's dedication feat as a "Class feat".`);
  }
  if (args.hitPoints === "roll") throw new Error("Hit points are fixed in Pathfinder, so leave hitPoints out.");
  if (actor.level >= MAX_LEVEL) throw new Error(`${actor.name} is at level ${actor.level}, the highest.`);
  const level = actor.level + 1;

  const sheet = choiceSheet(args.choices);
  const { system, lore } = await growth(env, actor, level, sheet);
  const sources: any[] = actor.toObject().items;
  let feats: any[];
  const stop = answerPrompts(env, actor, sheet, true);
  try {
    // The same features the system adds by itself when the level goes up.
    const had = ownedFeats(actor).filter((f) => f.category === "classfeature").map((f) => f.sourceId);
    const features = (await cls.createGrantedItems({ level })).filter((f: any) => f.system.level.value > actor.level && !had.includes(f.sourceId));
    const gained = await tryAdding(env, copyOf(actor), features.map((f: any) => f.toObject()));
    const items = sources.map((i) => (lore && i._id === lore._id ? { ...i, system: { ...i.system, ...lore.system } } : i));
    const raised = copyOf(actor, { system, items: [...items, ...gained] });
    feats = await pickFeats(env, raised, level, sheet);
    await tryAdding(env, raised, feats);
    const { mod } = actor.system.abilities.int;
    if (raised.system.abilities.int.mod > mod) sheet.notes.push("Intelligence went up, which gives one more trained skill and one more language. Choose those on the sheet.");
  } finally {
    stop();
  }

  const unknownChoices = sheet.unknown();
  if (sheet.needs.length || unknownChoices.length) {
    return {
      saved: false,
      actor: actor.name,
      class: cls.name,
      needs: sheet.needs,
      unknownChoices: unknownChoices.length ? unknownChoices : undefined,
      chosen: sheet.chosen,
      next: "Nothing was changed. Call level_up again with all of `choices`. A feat can bring further choices, and [] leaves a feat for later.",
    };
  }

  const before = health(actor);
  const had = new Set(sources.map((i) => i._id));
  const changes = undo.watch(actor);
  const release = answerPrompts(env, actor, choiceSheet(args.choices), false);
  try {
    await actor.update({ system });
    if (actor.level !== level) throw new Error("Foundry did not save the new level.");
    try {
      if (lore) await actor.updateEmbeddedDocuments("Item", [lore]);
      if (feats.length) await actor.createEmbeddedDocuments("Item", feats);
    } catch (error) {
      const names = feats.map((f) => f.name).join(", ");
      throw new Error(`Level ${level} was saved, but not everything chosen${names ? ` (${names})` : ""}: ${(error as Error).message} Check the sheet, or use undo_last_change to go back.`);
    }
  } finally {
    release();
    undo.record(`level up ${actor.name} (${cls.name})`, changes());
  }

  const { notes } = sheet;
  if (actor.itemTypes.spellcastingEntry.length) {
    notes.push("Spells and spell slots are not changed. Add spells with add_from_compendium, and set the entry's system.slots by the class's table.");
  }
  const { xp } = actor.system.details;
  if (xp?.max && xp.value >= xp.max) notes.push(`Experience is still ${xp.value}. Usually ${xp.max} comes off at a new level.`);
  return {
    saved: true,
    actor: actor.name,
    class: cls.name,
    characterLevel: actor.level,
    hitPoints: { before, after: health(actor) },
    chosen: sheet.chosen,
    gained: [...actor.items].filter((i: any) => !had.has(i.id)).map((i: any) => ({ uuid: i.uuid, name: i.name, type: i.type })),
    notes: notes.length ? notes : undefined,
  };
}
