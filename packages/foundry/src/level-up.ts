import type { ToolHandlers, ToolInput } from "@foundryvtt-client-mcp/contract";
import { owned, readable } from "./access.ts";
import { sameName } from "./d20.ts";
import type { FoundryEnv } from "./env.ts";
import type { recorder } from "./undo.ts";

type Args = ToolInput<"level_up">;
/** A choice still to be made. `options` holds names, or more where a name alone is not enough. */
type Need = { choice: string; choose: number | string; options?: unknown[]; more?: string; problem?: string };
type Option = { value: string; label: string };

/** For a game that has stopped answering, say because a module holds the level up. The whole call gets a minute. */
const PASS_MS = 25_000;
const MAX_OPTIONS = 80;
const MULTICLASS_MINIMUM = 13;

export const canLevelUp = ({ game }: FoundryEnv) => game.system.id === "dnd5e";

const rulesOf = (item: any): string | undefined => item.system?.source?.rules || undefined;
const isUuid = (text: string) => text.includes(".");
const list = (names: string[]) => names.join(", ") || "none";

/** All items of a type in the compendiums this table has switched on. */
const browse = (env: FoundryEnv, type: string, filters: Record<string, unknown> = {}): Promise<any[]> =>
  env.game.dnd5e.applications.CompendiumBrowser.fetch(env.CONFIG.Item.documentClass, {
    types: new Set([type]),
    filters: Object.entries(filters).map(([k, v]) => ({ k, v })),
    index: false,
  });

/** Books of both editions often hold the same thing. Those of the character's own come first, and the others only by UUID. */
function sameRules(docs: any[], rules: string | undefined): any[] {
  const matching = docs.filter((d) => !rules || !rulesOf(d) || rulesOf(d) === rules);
  return matching.length ? matching : docs;
}

const asOptions = (docs: any[]): Option[] => docs.map((d) => ({ value: d.uuid, label: d.name }));

function shown(options: Option[]) {
  const twice = (label: string) => options.filter((o) => sameName(o.label, label)).length > 1;
  return {
    options: options.slice(0, MAX_OPTIONS).map((o) => (twice(o.label) ? { name: o.label, uuid: o.value } : o.label)),
    more: options.length > MAX_OPTIONS ? `${options.length - MAX_OPTIONS} more. Find them with search_compendiums and give the UUID.` : undefined,
  };
}

/** Finds a class by what the caller calls it: on the sheet, or in the compendiums to take as a new one. */
async function findClass(env: FoundryEnv, actor: any, wanted?: string): Promise<{ item: any; isNew: boolean }> {
  const classes = [...actor.items].filter((i: any) => i.type === "class");
  const names = classes.map((c) => `${c.name} ${c.system.levels}`).join(", ");
  if (!wanted) {
    if (classes.length === 1) return { item: classes[0], isNew: false };
    if (classes.length) throw new Error(`${actor.name} has several classes: ${names}. Say in \`class\` which goes up.`);
    throw new Error(`${actor.name} has no class yet. Say in \`class\` which one to take.`);
  }
  const has = classes.find((c) => [c.id, c.uuid].includes(wanted)) ?? classes.find((c) => sameName(c.name, wanted));
  if (has) return { item: has, isNew: false };

  let item: any;
  if (isUuid(wanted)) {
    item = await readable(env, wanted);
    if (item.documentName !== "Item" || item.type !== "class") throw new Error(`${item.name} is not a class.`);
  } else {
    const all = await browse(env, "class");
    const named = all.filter((c) => sameName(c.name, wanted));
    const found = sameRules(named, env.game.settings.get("dnd5e", "rulesVersion") === "modern" ? "2024" : "2014");
    if (!found.length) {
      const known = [...new Set(all.map((c) => c.name))];
      throw new Error(`No class "${wanted}". On the sheet: ${names || "none"}. New ones to take: ${list(known)}.`);
    }
    if (found.length > 1) throw new Error(`Several classes are called ${wanted}. Give the UUID of one: ${found.map((c) => c.uuid).join(", ")}.`);
    item = found[0];
  }
  const same = classes.find((c) => c.identifier === item.identifier);
  return same ? { item: same, isNew: false } : { item, isNew: true };
}

/**
 * Runs the system's own level up without its window. `answer` gives the value for each step, and `finish` sees the
 * result just before it is saved and says whether it may be.
 */
function drive(env: FoundryEnv, manager: any, answer: (step: any) => Promise<unknown>, finish: (updates: any) => boolean): Promise<void> {
  const { Hooks } = env;
  const hooks: [string, number][] = [];
  let over = false;
  let saving = false;
  return new Promise<void>((resolve, reject) => {
    const end = (settle: () => void) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      for (const [name, id] of hooks) Hooks.off(name, id);
      settle();
    };
    const timer = setTimeout(() => {
      // The hooks stay, so that a late manager still cannot save or open its window.
      over = true;
      reject(
        new Error(
          saving
            ? "Foundry has not confirmed the new level. It may still have been saved, so read the sheet before trying again."
            : "The game did not finish working out the level. Nothing was changed. A notice in the Foundry window may say why.",
        ),
      );
    }, PASS_MS);
    const on = (name: string, listener: (updates: any) => boolean | void) =>
      hooks.push([name, Hooks.on(name, (which: any, updates: any) => (which === manager ? listener(updates) : undefined))]);

    on("dnd5e.preAdvancementManagerRender", () => {
      if (over) return false;
      const { step } = manager;
      if (step?.error) {
        end(() => reject(new Error(`${step.error.message} Nothing was changed.`)));
        return false;
      }
      if (!step?.flow) return;
      step.flow.getAutomaticApplicationValue = async () => {
        try {
          const value = await answer(step);
          if (!over) return value;
        } catch (error) {
          end(() => reject(error));
        }
        // Any answer would make the manager go on.
        return new Promise(() => {});
      };
    });
    on("dnd5e.preAdvancementManagerComplete", (updates) => {
      if (over) return false;
      try {
        saving = finish(updates);
      } catch (error) {
        end(() => reject(error));
      }
      if (!saving) end(resolve);
      return saving;
    });
    on("dnd5e.advancementManagerComplete", () => end(resolve));
    Promise.resolve(manager.render({ force: true })).catch((error) => end(() => reject(error)));
  });
}

/** Answers the steps of one level up from the caller's choices, and notes what is missing. */
function chooser(env: FoundryEnv, args: Args, rollHitPoints?: (item: any) => Promise<number>) {
  const needs: Need[] = [];
  const chosen: Record<string, string[]> = {};
  const notes: string[] = [];
  const given = Object.keys(args.choices);
  const asked = new Set<string>();
  const { abilities } = env.CONFIG.DND5E;

  /** The caller's picks for a choice. Each is named after its item, and numbered if that item has several alike. */
  function ask(item: any, name: string): { title: string; picks?: string[] } {
    let title = `${item.name}: ${name}`;
    for (let n = 2; asked.has(title.toLowerCase()); n++) title = `${item.name}: ${name} ${n}`;
    asked.add(title.toLowerCase());
    const key = given.find((k) => sameName(k, title));
    return { title, picks: key === undefined ? undefined : args.choices[key] };
  }

  const labelled = (keys: Iterable<string>): Option[] => [...keys].map((k) => ({ value: k, label: abilities[k]?.label ?? k }));
  const find = (options: Option[], pick: string): Option => {
    const found = options.filter((o) => sameName(o.value, pick));
    if (!found.length) found.push(...options.filter((o) => sameName(o.label, pick)));
    if (found.length > 1) throw new Error(`Several are called ${pick}. Give the UUID.`);
    if (!found.length) throw new Error(`${pick} is not one of the options.`);
    return found[0]!;
  };

  /** Settles one choice. `read` throws what is wrong with the picks; without good ones it goes on the list. */
  async function settle<T>(item: any, name: string, need: Omit<Need, "choice" | "problem">, read: (picks: string[]) => Promise<{ value: T; labels: string[] }>): Promise<T | undefined> {
    const { title, picks } = ask(item, name);
    let problem: string | undefined;
    if (picks) {
      try {
        const { value, labels } = await read(picks);
        chosen[title] = labels;
        return value;
      } catch (error) {
        problem = (error as Error).message;
      }
    }
    needs.push({ choice: title, ...need, problem });
  }
  const exactly = (count: number, picks: string[]) => {
    if (picks.length !== count) throw new Error(`Choose ${count}, not ${picks.length}.`);
  };

  /** Finds a document among the options or by UUID. `check` answers true, or why it cannot be taken. */
  async function document(docs: any[], pick: string, check: (doc: any) => true | string): Promise<any> {
    const listed = isUuid(pick) && !docs.some((d) => d.uuid === pick) ? undefined : find(asOptions(docs), pick);
    const doc = listed ? docs.find((d) => d.uuid === listed.value) : await readable(env, pick);
    const allowed = check(doc);
    if (allowed !== true) throw new Error(allowed);
    return doc;
  }
  /** Whether the character meets what a feat or feature asks for. */
  const eligible = (doc: any, actor: any, level?: number): true | string => {
    const answer = doc.system.assertPrerequisites?.(actor, level === undefined ? {} : { level }) ?? true;
    return answer === true ? true : `${doc.name} cannot be taken: ${answer.join(" ")}`;
  };

  const kinds: Record<string, (advancement: any, step: any) => Promise<unknown>> = {
    async HitPoints(advancement, { flow }) {
      const level = flow.level;
      const usual = await advancement.automaticApplicationValue(level);
      const value = usual && usual[level] === "max" ? "max" : args.hitPoints === "roll" ? ((await rollHitPoints?.(flow.item)) ?? "avg") : "avg";
      chosen[`${flow.item.name}: ${advancement.name}`] = [value === "max" ? "maximum" : value === "avg" ? "average" : `rolled ${value}`];
      return { [level]: value };
    },

    async Trait(advancement, { flow }) {
      const { available } = await advancement.unfulfilledChoices();
      const sets: Set<string>[] = available.map((a: any) => a.choices.asSet());
      const labels = new Map<string, string>(available.flatMap((a: any) => a.choices.asOptions().map((o: any) => [o.value, o.label])));
      const fixed = sets.filter((s) => s.size === 1).flatMap((s) => [...s]);
      const open = sets.filter((s) => s.size > 1);
      const name = (key: string) => labels.get(key) ?? key;
      if (!open.length) {
        if (fixed.length) chosen[`${flow.item.name}: ${advancement.name}`] = fixed.map(name);
        return { chosen: fixed };
      }
      const options = [...new Set(open.flatMap((s) => [...s]))].filter((k) => !fixed.includes(k)).map((k) => ({ value: k, label: name(k) }));
      const picked = await settle(flow.item, advancement.name, { choose: open.length, ...shown(options) }, async (picks) => {
        exactly(open.length, picks);
        const keys = picks.map((p) => find(options, p).value);
        if (new Set(keys).size < keys.length) throw new Error("Each can be chosen once.");
        // Some places take less than others, and the system lists those first.
        const places = [...open];
        for (const key of keys) {
          const place = places.findIndex((s) => s.has(key));
          if (place < 0) throw new Error(`${name(key)} does not go with the others. ${open.map((s) => `One of: ${[...s].map(name).join(", ")}`).join(". ")}.`);
          places.splice(place, 1);
        }
        return { value: keys, labels: keys.map(name) };
      });
      return { chosen: [...fixed, ...(picked ?? [])] };
    },

    async AbilityScoreImprovement(advancement, { flow }) {
      const { actor, configuration } = advancement;
      const { points, cap, locked } = configuration;
      const fixed = Object.fromEntries(Object.entries<number>(configuration.fixed).filter(([, n]) => n));
      const base = Object.keys(fixed).length ? { type: "asi", assignments: fixed } : {};
      const room = (key: string) => {
        const { value, max = 20 } = actor.system.abilities[key];
        const now = actor.system._source?.abilities?.[key]?.value ?? value;
        return Math.min(cap ?? points, Math.max(max, configuration.max ?? 0) - now - (fixed[key] ?? 0));
      };
      const open = Object.keys(abilities).filter((k) => actor.system.abilities[k] && !locked.has(k) && advancement.canImprove(k) && room(k) > 0);
      const count = Math.min(points, open.reduce((sum, k) => sum + room(k), 0));
      if (!count && !advancement.allowFeat) return base;

      const allowed = (doc: any): true | string =>
        doc.type === "feat" && doc.system.type?.value === "feat" ? eligible(doc, actor) : `${doc.name} is not a feat.`;
      const feats = advancement.allowFeat
        ? sameRules(await browse(env, "feat", { "system.type.value": "feat" }), rulesOf(flow.item)).filter((d) => allowed(d) === true)
        : [];
      const scores = labelled(open);
      const what = [
        count && `${count} for ability scores${count > 1 ? `, the same one up to ${cap ?? count} times` : ""}`,
        advancement.allowFeat && "1 feat",
      ].filter(Boolean);
      const need = { choose: what.join(", or "), ...shown([...scores, ...asOptions(feats)]) };
      const value = await settle<unknown>(flow.item, advancement.name, need, async (picks) => {
        const isAbility = (p: string) => scores.some((s) => sameName(s.value, p) || sameName(s.label, p));
        if (advancement.allowFeat && picks.length === 1 && !isAbility(picks[0]!)) {
          const feat = await document(feats, picks[0]!, allowed);
          return { value: { type: "feat", uuid: feat.uuid }, labels: [feat.name] };
        }
        exactly(count, picks);
        const assignments: Record<string, number> = { ...fixed };
        const added: Record<string, number> = {};
        for (const pick of picks) {
          const { value: key, label } = find(scores, pick);
          added[key] = (added[key] ?? 0) + 1;
          assignments[key] = (assignments[key] ?? 0) + 1;
          if (added[key] > room(key)) throw new Error(`${label} can only go up by ${room(key)}.`);
        }
        return { value: { type: "asi", assignments }, labels: Object.entries(assignments).map(([k, n]) => `${abilities[k]?.label ?? k} +${n}`) };
      });
      return value ?? base;
    },

    async ItemGrant(advancement, step) {
      const usual = await advancement.automaticApplicationValue(step.flow.level);
      if (usual !== false) return usual;
      const { item } = step.flow;
      const { items, optional } = advancement.configuration;
      const free = items.filter((i: any) => optional && i.optional);
      const selected = items.filter((i: any) => !free.includes(i)).map((i: any) => i.uuid);
      if (free.length) {
        const docs = await Promise.all(free.map((i: any) => env.foundry.utils.fromUuid(i.uuid)));
        const options = asOptions(docs.filter(Boolean));
        const taken = await settle(item, advancement.name, { choose: "any, or none with []", ...shown(options) }, async (picks) => {
          const found = [...new Set(picks.map((p) => find(options, p)))];
          return { value: found.map((o) => o.value), labels: found.map((o) => o.label) };
        });
        selected.push(...(taken ?? []));
      }
      return { ability: await spellAbility(advancement, item), selected };
    },

    async ItemChoice(advancement, { flow }) {
      const { configuration, actor } = advancement;
      const { count = 0, replacement } = configuration.choices[flow.level] ?? {};
      if (replacement) notes.push(`${flow.item.name}: ${advancement.name} also lets one earlier pick be swapped. That is done on the sheet.`);
      if (!count) return {};
      const { type, restriction = {}, allowDrops } = configuration;
      const level = flow.featureLevel;
      const had = new Set(Object.values<any>(advancement.value.added ?? {}).flatMap((picks) => Object.values(picks ?? {})));
      const allowed = (doc: any): true | string => {
        if (had.has(doc.uuid) && !doc.system.prerequisites?.repeatable) return `${doc.name} was chosen before.`;
        try {
          advancement._validateItemType(doc);
        } catch (error) {
          return `${doc.name}: ${(error as Error).message}`;
        }
        if (doc.type === "spell" && ["available", "availableNoCantrips"].includes(restriction.level)) {
          const [least, most] = [restriction.level === "available" ? 0 : 1, flow._maxSpellSlotLevel()];
          if (doc.system.level < least || doc.system.level > most) return `${doc.name} is not of level ${least} to ${most}.`;
        }
        return eligible(doc, actor, level);
      };

      let docs: any[] = (await Promise.all((configuration.pool ?? []).map(({ uuid }: any) => env.foundry.utils.fromUuid(uuid)))).filter(Boolean);
      const poolOnly = docs.length > 0 && !allowDrops;
      if (!docs.length && type) {
        const filters: Record<string, unknown> = {};
        if (type === "feat" && restriction.type) filters["system.type.value"] = restriction.type;
        if (type === "feat" && restriction.subtype) filters["system.type.subtype"] = restriction.subtype;
        if (type === "spell" && /^\d+$/.test(restriction.level ?? "")) filters["system.level"] = Number(restriction.level);
        docs = sameRules(await browse(env, type, filters), rulesOf(flow.item));
      }
      docs = docs.filter((d) => allowed(d) === true);
      const repeatable = docs.some((d) => d.system.prerequisites?.repeatable);
      const choose = poolOnly && !repeatable ? Math.min(count, docs.length) : count;
      if (!choose) return {};
      const selected = await settle(flow.item, advancement.name, { choose, ...shown(asOptions(docs)) }, async (picks) => {
        exactly(choose, picks);
        const found: any[] = [];
        for (const pick of picks) {
          const doc = await document(docs, pick, allowed);
          if (poolOnly && !docs.some((d) => d.uuid === doc.uuid)) throw new Error(`${doc.name} is not one of the options.`);
          if (found.some((d) => d.uuid === doc.uuid) && !doc.system.prerequisites?.repeatable) throw new Error(`${doc.name} can be chosen once.`);
          found.push(doc);
        }
        return { value: found.map((d) => d.uuid), labels: found.map((d) => d.name) };
      });
      return { ability: await spellAbility(advancement, flow.item), selected: selected ?? [] };
    },

    async Subclass(advancement, { flow }) {
      const none = { uuid: null };
      // Giving one would take away the one that is there.
      if (flow.item.subclass) return none;
      const { identifier } = flow.item;
      const allowed = (doc: any): true | string =>
        doc.type === "subclass" && doc.system.classIdentifier === identifier ? true : `${doc.name} is not a subclass of ${flow.item.name}.`;
      const { suggested } = advancement.configuration;
      if (suggested?.fixed && suggested.uuid) return { uuid: suggested.uuid };
      const all = (await browse(env, "subclass", { "system.classIdentifier": identifier })).filter((d) => allowed(d) === true);
      const docs = sameRules(all, rulesOf(flow.item));
      const uuid = await settle(flow.item, advancement.name, { choose: 1, ...shown(asOptions(docs)) }, async (picks) => {
        exactly(1, picks);
        const doc = await document(docs, picks[0]!, allowed);
        return { value: doc.uuid, labels: [doc.name] };
      });
      return uuid ? { uuid } : none;
    },
  };

  /** Some spells let the player say which ability they are cast with, once. */
  async function spellAbility(advancement: any, item: any): Promise<string | undefined> {
    const options = labelled(advancement.configuration.spell?.ability ?? []);
    if (advancement.value.ability) return advancement.value.ability;
    if (options.length < 2) return options[0]?.value;
    return settle(item, `${advancement.name} (spellcasting ability)`, { choose: 1, ...shown(options) }, async (picks) => {
      exactly(1, picks);
      const { value, label } = find(options, picks[0]!);
      return { value, labels: [label] };
    });
  }

  return {
    needs,
    chosen,
    notes,
    unknown: () => given.filter((k) => !asked.has(k.toLowerCase())),
    async answer(step: any): Promise<unknown> {
      const { advancement } = step.flow;
      const kind = kinds[advancement.constructor.typeName];
      if (kind) return kind(advancement, step);
      const usual = await advancement.automaticApplicationValue(step.flow.level);
      if (usual !== false) return usual;
      notes.push(`${step.flow.item.name}: ${advancement.name} has to be chosen on the sheet.`);
      return {};
    },
  };
}

const health = ({ system }: any) => ({ value: system.attributes.hp.value, max: system.attributes.hp.max });

/** The rules ask for these to take or leave a class, but the system does not check. */
function multiclassNotes({ CONFIG }: FoundryEnv, actor: any, classes: any[]): string[] {
  return classes.flatMap(({ name, system }) => {
    const { value, all } = system.primaryAbility ?? {};
    const keys: string[] = [...(value ?? [])];
    const enough = (key: string) => (actor.system.abilities[key]?.value ?? 0) >= MULTICLASS_MINIMUM;
    if (!keys.length || (all ? keys.every(enough) : keys.some(enough))) return [];
    const wanted = keys.map((k) => CONFIG.DND5E.abilities[k]?.label ?? k).join(all ? " and " : " or ");
    return [`By the multiclass rules ${name} needs ${wanted} ${MULTICLASS_MINIMUM}, which ${actor.name} does not have. The game does not enforce this; tell the user.`];
  });
}

export function levelHandlers(env: FoundryEnv, undo: ReturnType<typeof recorder>): Pick<ToolHandlers, "level_up"> {
  const { game, CONFIG } = env;
  return {
    async level_up(args) {
      if (!canLevelUp(env)) throw new Error("level_up knows D&D 5e only. In other systems, edit the sheet.");
      const actor = await owned(env, args.actorUuid);
      if (actor.documentName !== "Actor" || actor.type !== "character") throw new Error(`${actor.name} is not a player character.`);
      if (game.settings.get("dnd5e", "disableAdvancements")) {
        throw new Error("This game has the system's level advancement switched off. Raise system.levels of the class with update_document and add what it gives by hand.");
      }
      const { maxLevel } = CONFIG.DND5E;
      if (actor.system.details.level >= maxLevel) throw new Error(`${actor.name} is at level ${maxLevel}, the highest.`);
      const { item, isNew } = await findClass(env, actor, args.class);

      const { AdvancementManager } = game.dnd5e.applications.advancement;
      const options = { automaticApplication: true };
      const others = [...actor.items].filter((i: any) => i.type === "class");
      const had = new Set([...actor.items].map((i: any) => i.id));
      const before = health(actor);
      const typedMax = actor._source.system.attributes.hp.max;
      const className = item.name;

      const attempt = async (save: boolean) => {
        const picker = chooser(env, args, save ? async (cls) => (await actor.rollClassHitPoints(cls)).total : undefined);
        const manager = isNew
          ? AdvancementManager.forNewItem(actor, game.items.fromCompendium(item), options)
          : AdvancementManager.forLevelChange(actor, item.id, 1, options);
        let complete = false;
        await drive(env, manager, picker.answer, (updates) => {
          complete = !picker.needs.length && !picker.unknown().length;
          // The system adds a level's hit points only to a maximum it works out itself.
          const hp = updates.system.attributes.hp;
          if (typedMax !== null && typedMax !== undefined) hp.max = typedMax + (hp.value - before.value);
          return save && complete;
        });
        return { ...picker, complete };
      };

      const changes = undo.watch(actor);
      let done: Awaited<ReturnType<typeof attempt>>;
      try {
        // A roll is for everyone to see, so first make sure that the level can be taken.
        done = await attempt(args.hitPoints !== "roll");
        if (done.complete && args.hitPoints === "roll") done = await attempt(true);
      } finally {
        undo.record(`level up ${actor.name} (${className})`, changes());
      }

      if (!done.complete) {
        const unknownChoices = done.unknown();
        return {
          saved: false,
          actor: actor.name,
          class: className,
          newClass: isNew || undefined,
          needs: done.needs,
          unknownChoices: unknownChoices.length ? unknownChoices : undefined,
          chosen: done.chosen,
          next: "Nothing was changed. Call level_up again with all of `choices`. A subclass or feat can bring further choices.",
        };
      }

      const now = [...actor.items].find((i: any) => i.type === "class" && i.identifier === item.identifier);
      const notes = [...done.notes];
      if (typedMax !== null && typedMax !== undefined) {
        notes.push("The hit point maximum was typed in by hand, so this level's hit points were added to it. It will not follow Constitution.");
      }
      if (isNew && others.length) notes.push(...multiclassNotes(env, actor, [...others, item]));
      const casts = now.system.spellcasting?.progression;
      if (casts && casts !== "none") notes.push("New spells are not chosen here. Find them with search_compendiums and add them with add_from_compendium.");
      return {
        saved: true,
        actor: actor.name,
        class: className,
        newClass: isNew || undefined,
        classLevel: now.system.levels,
        characterLevel: actor.system.details.level,
        hitPoints: { before, after: health(actor) },
        chosen: done.chosen,
        gained: [...actor.items].filter((i: any) => !had.has(i.id)).map((i: any) => ({ uuid: i.uuid, name: i.name, type: i.type })),
        notes: notes.length ? notes : undefined,
      };
    },
  };
}
