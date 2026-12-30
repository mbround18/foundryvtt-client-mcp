import type { ToolInput } from "@foundryvtt-client-mcp/contract";
import { mustRoll, sameName, type D20Rules } from "./d20.ts";
import type { FoundryEnv } from "./env.ts";

const DEGREES = ["critical failure", "failure", "success", "critical success"];
export const slugOf = (name: string) => name.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-");
const outcomeOf = (roll: any) => DEGREES[roll.degreeOfSuccess ?? -1];

/** The character's spellcasting entries that hold this kind of spell. Undefined for anything that needs none, and in other systems. */
function entriesFor(actor: any, spell: any): any[] | undefined {
  const entries: any[] | undefined = actor.itemTypes?.spellcastingEntry;
  if (!entries || spell.type !== "spell" || spell.isRitual) return undefined;
  return entries.filter((e) => !!e.isFocusPool === !!spell.isFocusSpell);
}

/** Puts a spell about to be added into the only entry it fits, as the system leaves it out of all of them, where it can't be cast. */
export function fileSpell(actor: any, spell: any, data: any) {
  const entries = entriesFor(actor, spell);
  if (!entries || entries.some((e) => e.id === data.system.location?.value)) return data;
  const fitting = entries.filter((e) => spell.isFocusSpell || spell.traditions.has(e.tradition));
  const value = fitting.length === 1 ? fitting[0].id : null;
  return { ...data, system: { ...data.system, location: { ...data.system.location, value } } };
}

/** The entry a new spell is in, or what to do if it is in none. */
export function spellEntry(actor: any, spell: any) {
  const entries = entriesFor(actor, spell);
  if (!entries) return {};
  const found = entries.find((e) => e.id === spell.system.location?.value);
  if (found) return { entry: found.name };
  if (entries.length) {
    const options = entries.map((e) => `${e.id} (${[e.name, e.tradition].filter(Boolean).join(", ")})`);
    return { entry: null, next: `Can't be cast until system.location.value is set to the id of the spellcasting entry it belongs to: ${options.join(", ")}.` };
  }
  const kind = spell.isFocusSpell ? " for focus spells" : "";
  return {
    entry: null,
    next: `Can't be cast yet: ${actor.name} has no spellcasting entry${kind}. Make one with create_document (an Item of type spellcastingEntry on the actor), then set the spell's system.location.value to its id.`,
  };
}

/** Pathfinder Second Edition, by way of the pf2e system's own rolls. */
export function pf2e({ game, foundry, Hooks }: FoundryEnv): D20Rules {
  /** Strikes have no option to skip their window. They read it from the click, where Shift means "not my usual setting". */
  const click = (kind: "Check" | "Damage") => ({ ctrlKey: false, metaKey: false, shiftKey: !!game.user.settings[`show${kind}Dialogs`] });

  /** Nor can they be told who may see the roll, so that is set on the message as it is made. */
  async function posting<T>(visibility: string, roll: () => Promise<T>, ours = (m: any): boolean => m.rolls.length > 0, waitMs = 0) {
    let message: any;
    let posted = () => {};
    const late = new Promise<void>((resolve) => (posted = resolve));
    const before = Hooks.on("preCreateChatMessage", (m: any) => void (ours(m) && m.applyMode(visibility)));
    const after = Hooks.on("createChatMessage", (m: any, _options: unknown, userId: string) => {
      if (userId !== game.user.id || !ours(m)) return;
      message = m;
      posted();
    });
    try {
      const result = await roll();
      if (waitMs && !message) await Promise.race([late, new Promise((resolve) => setTimeout(resolve, waitMs))]);
      return { roll: result, message };
    } finally {
      Hooks.off("preCreateChatMessage", before);
      Hooks.off("createChatMessage", after);
    }
  }

  const extras = ({ rollTwice, modifiers }: Pick<ToolInput<"roll_check">, "rollTwice" | "modifiers">) => ({
    ...(rollTwice && { rollTwice: rollTwice === "better" ? "keep-higher" : "keep-lower" }),
    modifiers: modifiers.map(({ label, value }) => {
      const modifier = Number(value);
      if (!Number.isInteger(modifier)) throw new Error(`Pathfinder modifiers are whole numbers, and "${label}" is ${value}.`);
      return new game.pf2e.Modifier({ label, modifier });
    }),
  });

  const versions = (spell: any): any[] => spell.overlays?.overrideVariants ?? [];
  const versionName = (spell: any, v: any) => (v.name === spell.name ? `${v.system.time.value} action${v.system.time.value === "1" ? "" : "s"}` : v.name);

  /** Some spells differ by the actions spent on them, such as Heal. */
  function version(spell: any, usage: string) {
    const found = versions(spell).find((v) => sameName(versionName(spell, v), usage) || v.system.time.value === usage.replace(/ actions?$/i, ""));
    if (!found) throw new Error(`${spell.name} has no usage "${usage}". Choose from: ${versions(spell).map((v) => versionName(spell, v)).join(", ") || "none, so leave it out"}.`);
    return found;
  }

  /** The ranks a spell is prepared at, spent or not. A cleric's divine font, for one, holds Heal at their highest rank only. */
  function preparedAt(spell: any, unspent = false): number[] {
    const { spellcasting: entry } = spell;
    if (!entry?.isPrepared || entry.isFlexible || spell.isCantrip || spell.isFocusSpell) return [];
    const { id } = spell.original ?? spell;
    const holds = (rank: number) => entry.system.slots?.[`slot${rank}`]?.prepared?.some((p: any) => p.id === id && !(unspent && p.expended));
    return [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].filter(holds);
  }

  function usualRank(spell: any): number {
    const ranks = preparedAt(spell);
    return ranks.length && !ranks.includes(spell.rank) ? ranks[0]! : spell.rank;
  }

  /** The rank a spell is cast at. The sheet offers the same ones, though the system would take any. */
  function rankOf(spell: any, level = usualRank(spell)) {
    if (level === spell.rank) return level;
    const { name, baseRank, rank, spellcasting } = spell;
    if (level < baseRank) throw new Error(`${name} is a rank ${baseRank} spell, so it can't be cast at rank ${level}.`);
    if (spell.isCantrip || spell.isFocusSpell || spellcasting.isInnate) throw new Error(`${name} is always cast at rank ${rank}.`);
    if (spellcasting.isSpontaneous && !spell.system.location.signature) {
      throw new Error(`${name} is not a signature spell, so it is always cast at rank ${rank}.`);
    }
    return level;
  }

  const atRank = (spell: any, castRank: number) => spell.loadVariant({ castRank }) ?? spell;

  /** What casting uses up, counted beforehand because the system only shows a notice on screen when there is none left. */
  function cost(spell: any, rank: number): { needs: number; what: string; left: () => number } | undefined {
    const { actor, spellcasting: entry } = spell;
    const original = spell.original ?? spell;
    const points = spell.system.cast.focusPoints;
    if (points > 0) return { needs: points, what: "focus points", left: () => actor.system.resources.focus?.value ?? 0 };
    if (spell.atWill || entry.isRitual || spell.isFocusSpell) return undefined;
    if (entry.isPrepared && !entry.isFlexible) {
      const left = () => (entry.system.slots?.[`slot${rank}`]?.prepared ?? []).filter((p: any) => p.id === original.id && !p.expended).length;
      return { needs: 1, what: `rank ${rank} preparations`, left };
    }
    if (entry.isInnate) return { needs: 1, what: "uses today", left: () => original.system.location.uses?.value ?? 0 };
    return { needs: 1, what: `rank ${rank} slots`, left: () => entry.system.slots?.[`slot${rank}`]?.value ?? 0 };
  }

  function mustHaveEntry(actor: any, spell: any, label: string) {
    if (spell.spellcasting?.statistic) return;
    throw new Error(`${label} is not in a spellcasting entry. Set its system.location.value to the id of one of ${actor.name}'s.`);
  }

  /** What a chat card is about. The last potion is gone once drunk, so then its compendium entry. */
  const sourceOf = async (message: any) => {
    const sourceId = message.flags?.pf2e?.origin?.sourceId;
    return message.item ?? (sourceId ? await foundry.utils.fromUuid(sourceId) : undefined);
  };

  const saveOf = (spell: any) => {
    const save = spell?.system.defense?.save;
    return save ? { dc: spell.spellcasting?.statistic?.dc.value, save: save.statistic, basic: save.basic } : undefined;
  };

  /** A strike from the actor's sheet, or one of its spells. */
  function pick(actor: any, name: string, usage?: string, withStrikes = true): { strike?: any; spell?: any; label: string } {
    const strikes = ((withStrikes && actor.system.actions) || []).filter((a: any) => a.type === "strike") as any[];
    const spells: any[] = actor.itemTypes.spell ?? [];
    const byId = (item: any) => [item?.id, item?.uuid].includes(name);
    const strike = strikes.find((s) => byId(s.item)) ?? strikes.find((s) => sameName(s.label, name) || s.slug === slugOf(name));
    if (strike) {
      const is = { melee: "isMelee", ranged: "isRanged", thrown: "isThrown" }[usage?.toLowerCase() ?? ""];
      if (usage && !is) throw new Error(`No usage "${usage}". Choose from: melee, ranged, thrown.`);
      const chosen = is ? [strike, ...(strike.altUsages ?? [])].find((s) => s.item[is]) : strike;
      if (!chosen) throw new Error(`${strike.label} has no ${usage} attack.`);
      return { strike: chosen, label: strike.label };
    }
    const spell = spells.find(byId) ?? spells.find((s) => sameName(s.name, name));
    if (spell) return { spell: usage ? version(spell, usage) : spell, label: spell.name };
    const names = [...strikes.map((s) => s.label), ...spells.map((s) => s.name)];
    throw new Error(`${actor.name} has no ${withStrikes ? "strike or " : ""}spell "${name}". Choose from: ${names.join(", ") || "nothing"}.`);
  }

  return {
    async check(actor, { kind, check, dc, visibility, ...args }) {
      if (kind === "death_save") {
        if (!actor.system.attributes.dying?.value) throw new Error(`${actor.name} is not dying.`);
        if (args.modifiers.length || args.rollTwice || dc !== undefined) throw new Error("A recovery check takes no modifiers, DC or second roll.");
        const { roll } = await posting(visibility, () => actor.rollRecovery(click("Check")));
        const facts = {
          outcome: outcomeOf(mustRoll(roll)),
          dying: actor.system.attributes.dying.value,
          next: "The sheet is unchanged. The dying value goes down 2 on a critical success and 1 on a success, up 1 on a failure and 2 on a critical failure. Use set_status: a new value, or off at 0, which also raises wounded by 1.",
        };
        return { rolled: "Recovery check", roll, facts };
      }
      if (!check) throw new Error("Name the skill, save or perception to roll.");
      const statistic = actor.getStatistic(slugOf(check));
      if (!statistic) {
        const names = ["perception", "fortitude", "reflex", "will", ...Object.keys(actor.skills ?? {})];
        throw new Error(`${actor.name} has no "${check}". Choose from: ${names.join(", ")}.`);
      }
      const options = { ...extras(args), ...(dc !== undefined && { dc: { value: dc } }), skipDialog: true, messageMode: visibility };
      const roll = mustRoll<any>(await statistic.roll(options));
      return { rolled: statistic.label, roll, facts: { outcome: outcomeOf(roll) } };
    },

    async attack(actor, { attack, usage, attackNumber, visibility, ...args }) {
      const { strike, spell, label } = pick(actor, attack, usage);
      if (strike?.ready === false) throw new Error(`${label} is not in hand. Nothing was rolled.`);
      if (spell && !spell.isAttack) throw new Error(`${label} has no attack roll. Use cast_spell or roll_attack_damage, and roll_check for the targets' saves.`);
      const options = extras(args);
      const { roll } = await posting(visibility, () =>
        strike
          ? strike.variants[attackNumber - 1].roll({ ...options, event: click("Check") })
          : spell.rollAttack(click("Check"), attackNumber, options),
      );
      const [target] = game.user.targets;
      const shown = game.user.isGM || game.pf2e.settings.metagame.results;
      const outcome = outcomeOf(mustRoll(roll));
      return {
        rolled: `${label} attack`,
        roll,
        facts: { target: target?.name ?? "none marked", outcome: outcome && (shown ? outcome : "The GM decides whether this hits.") },
      };
    },

    async damage(actor, { attack, usage, critical, level, damageType, visibility }) {
      const { strike, spell: picked, label } = pick(actor, attack, usage);
      if (damageType) throw new Error(`Pathfinder sets the damage type on the weapon or spell itself, so leave damageType out. Nothing was rolled.`);
      if (strike && level) throw new Error(`${label} is not a spell, so it has no level.`);
      if (picked) mustHaveEntry(actor, picked, label);
      const spell = picked && atRank(picked, rankOf(picked, level));
      const savingThrow = saveOf(spell);
      if (spell && !Object.keys(spell.system.damage).length) {
        if (savingThrow) return { savingThrow };
        throw new Error(`${label} rolls no damage or healing. Use cast_spell.`);
      }
      if (spell && critical) throw new Error("Spell damage is rolled once. Apply it with portion \"double\" for a critical hit or a critically failed save.");
      const { roll, message } = await posting(visibility, () =>
        strike ? strike[critical ? "critical" : "damage"]({ event: click("Damage") }) : spell.rollDamage(click("Damage")),
      );
      const { total, instances } = mustRoll<any>(roll);
      return {
        rolled: `${label} ${critical ? "critical damage" : "damage"}`,
        roll,
        message,
        total,
        parts: instances.map((i: any) => ({ type: i.type, total: i.total, persistent: i.persistent || undefined })),
        facts: { savingThrow },
      };
    },

    async cast(actor, { spell: name, level, usage, visibility }) {
      const { spell, label } = pick(actor, name, usage, false);
      mustHaveEntry(actor, spell, label);
      const rank = rankOf(spell, level);
      const price = cost(spell, rank);
      if (price && price.left() < price.needs) {
        const others = preparedAt(spell, true);
        const instead = others.length ? ` It is still prepared at rank ${others.join(" and ")}.` : "";
        throw new Error(`${actor.name} has ${price.left() || "no"} ${price.what} left for ${label}, and needs ${price.needs}.${instead} Nothing was cast.`);
      }
      const { message } = await posting(
        visibility,
        () => spell.spellcasting.cast(spell, { rank, messageMode: visibility }),
        (m) => m.flags.pf2e?.origin?.type === "spell",
      );
      mustRoll(message);
      const cast = atRank(spell, rank);
      return {
        name: label,
        message,
        level: rank,
        savingThrow: saveOf(cast),
        facts: {
          left: price && `${price.left()} ${price.what}`,
          sustained: cast.system.duration?.sustained || undefined,
          usages: !usage && versions(spell).length ? versions(spell).map((v) => versionName(spell, v)) : undefined,
        },
      };
    },

    async use(actor, { item: name, usage }) {
      const items: any[] = actor.itemTypes.consumable ?? [];
      const item = items.find((i) => [i.id, i.uuid].includes(name)) ?? items.find((i) => sameName(i.name, name));
      if (!item) throw new Error(`${actor.name} has no consumable "${name}". Choose from: ${items.map((i) => i.name).join(", ") || "nothing"}.`);
      if (usage) throw new Error(`${item.name} has one way to use it, so leave usage out. Nothing was used.`);
      if (item.system.spell) throw new Error(`${item.name} holds a spell. Ask the user to cast it from the sheet. Nothing was used.`);
      const { quantity, uses } = item.system;
      if (quantity < 1 || (uses?.max && uses.value < 1)) throw new Error(`${actor.name} has no ${item.name} left. Nothing was used.`);

      const { uuid } = item;
      // The system does not wait for its own chat message.
      const { message } = await posting("public", () => item.consume(), (m) => m.flags.pf2e?.origin?.uuid === uuid, 5_000);
      const roll = message?.rolls[0];
      return {
        item,
        message,
        rolled: roll && {
          dice: roll.result,
          total: roll.total,
          parts: (roll.instances ?? []).map((i: any) => ({ type: i.type, total: i.total, persistent: i.persistent || undefined })),
          message,
        },
      };
    },

    /** Pathfinder links them in the text of the spell or item, for the GM to drag onto a token. */
    async effects(message) {
      const source = await sourceOf(message);
      const text: string = ["spell", "consumable"].includes(source?.type) ? source.system.description.value : "";
      const uuids = new Set([...text.matchAll(/@UUID\[([^\]]+)\]/g)].map(([, uuid]) => uuid!));
      const linked = await Promise.all([...uuids].map((uuid) => foundry.utils.fromUuid(uuid)));
      return linked.filter((doc: any) => doc?.type === "effect");
    },

    /** Fills in what the system does when the link is dragged. */
    async applyEffect(target, actor, message, effect) {
      const source = effect.toObject();
      if (source.system.rules.some((r: any) => r.key === "ChoiceSet")) {
        throw new Error(`${effect.name} asks for a choice on screen. Ask the user to drag it from the chat card onto ${target.name}.`);
      }
      delete source._id;
      const { actor: caster, token } = message;
      const spell = await sourceOf(message);
      const origin = message.flags.pf2e.origin;
      source._stats.compendiumSource = effect.uuid;
      source.system.level.value = origin?.castRank ?? spell.rank ?? spell.level;
      source.system.context = {
        origin: {
          actor: caster?.uuid ?? null,
          token: token?.uuid ?? null,
          item: origin?.uuid ?? spell.uuid,
          spellcasting: spell.type !== "spell" ? null : { attribute: { type: spell.attribute, mod: spell.spellcasting?.statistic?.attributeModifier?.value ?? 0 }, tradition: spell.spellcasting?.tradition ?? null },
          rollOptions: origin?.rollOptions ?? [],
        },
        target: { actor: actor.uuid, token: target.documentName === "Token" ? target.uuid : null },
        roll: null,
      };
      await actor.createEmbeddedDocuments("Item", [source]);
    },

    /** Follows the damage buttons on the system's chat card, which only work on tokens selected by hand. */
    async apply(target, actor, message, multiplier, healing) {
      const roll = message.rolls.find((r: any) => r.kinds && r.instances);
      if (!roll) throw new Error("That message is not a damage roll.");
      if (roll.kinds.size > 1 && healing === undefined) throw new Error("This roll can harm or heal. Set healing to say which. Nothing was applied.");
      const heal = healing ?? roll.kinds.has("healing");
      if (!roll.kinds.has(heal ? "healing" : "damage")) throw new Error(`That roll is not ${heal ? "healing" : "damage"}. Nothing was applied.`);
      // The system wants a token for its name and place in the turn order. Off the map, one that is never saved will do.
      const token = target.documentName === "Token" ? target : (actor.token ?? actor.getActiveTokens(true, true)[0] ?? (await actor.getTokenDocument()));

      const context = message.flags.pf2e?.context;
      const rolled: string[] = [...(context?.options ?? [])];
      if (actor.alliance && message.actor) rolled.push(`origin:${actor.alliance === message.actor.alliance ? "ally" : "enemy"}`);
      const origin = rolled.filter((o) => o.startsWith("self:")).map((o) => o.replace(/^self/, "origin"));
      const hurt = actor.getContextualClone(origin, []);
      await hurt.applyDamage({
        damage: heal ? -Math.floor(roll.total * multiplier) : roll.alter(multiplier, 0),
        token,
        item: message.item,
        skipIWR: heal,
        rollOptions: new Set([...rolled.filter((o) => !/^(?:self|target)(?::|$)/.test(o)), ...origin, ...hurt.getSelfRollOptions()]),
        outcome: context?.outcome,
      });
      const { hp, dying, wounded } = actor.system.attributes;
      if (actor.type !== "character") return;
      const hurtBefore = wounded?.value ?? 0;
      if (hp.value > 0 && dying?.value) {
        return { next: `They are no longer dying, but the sheet does not change that by itself. Use set_status to turn dying off, and wounded on with value ${hurtBefore + 1}.` };
      }
      if (heal || hp.value > 0 || dying?.value) return;
      return { next: `The sheet does not mark them as dying by itself. Unless the damage was nonlethal, use set_status to turn dying on with value ${1 + hurtBefore}, or ${2 + hurtBefore} after a critical hit or critically failed save.` };
    },
  };
}
