import type { ToolInput } from "@foundryvtt-client-mcp/contract";
import { mustRoll, sameName, type D20Rules } from "./d20.ts";
import type { FoundryEnv } from "./env.ts";

type Labelled = Record<string, { label?: string; fullKey?: string }>;
type RollArgs = Pick<ToolInput<"roll_check">, "rollTwice" | "modifiers">;

const DAMAGING = ["attack", "damage", "save", "heal"];
/** Attacks and saves need not deal damage. A weapon's own is added only when it is rolled. */
const harmless = (activity: any) =>
  ["attack", "save"].includes(activity.type) && !activity.damage?.parts?.length && !activity.item?.system.offersBaseDamage;
const NO_DIALOG = { configure: false };

/** The class a new spell was filed under. The system chooses it, unless several of the character's classes could have it. Only D&D actors have `spellcastingClasses`. */
export function spellClass(actor: any, { type, system }: any) {
  const classes: Record<string, { name: string; spellcasting?: { type?: string } }> = actor.spellcastingClasses ?? {};
  const options = Object.keys(classes);
  if (type !== "spell" || !options.length) return {};
  const found = classes[system.classIdentifier];
  if (found) return { class: found.name };
  // Filed under something else, such as a feat or a species.
  if (system.sourceItem) return {};
  // Innate spells and ones cast at will stay so. For others the method decides which slots they take.
  if (["innate", "atwill"].includes(system.method)) {
    return { class: null, next: `Set system.sourceItem to the class it belongs to: ${options.map((c) => `class:${c}`).join(", ")}.` };
  }
  const pairs = options.map((c) => `class:${c} with ${classes[c]!.spellcasting?.type ?? "spell"}`);
  return { class: null, next: `Set system.sourceItem and system.method to those of the class it belongs to: ${pairs.join(", ")}.` };
}

/** D&D Fifth Edition, by way of the dnd5e system's own rolls. */
export function dnd5e({ game, CONFIG }: FoundryEnv): D20Rules {
  const { abilities, skills, tools } = CONFIG.DND5E as { abilities: Labelled; skills: Labelled; tools: Labelled };
  const toolLabel = (key: string) => game.dnd5e?.documents?.Trait?.keyLabel?.(key, { trait: "tool" });

  const find = (options: Labelled, name: string) =>
    Object.keys(options).find((key) => [key, options[key]!.label, options[key]!.fullKey].some((n) => sameName(n, name)));

  /** Extras go in as roll data, which copes with negative numbers. */
  const config = ({ rollTwice, modifiers }: RollArgs) => ({
    ...(rollTwice === "better" && { advantage: true }),
    ...(rollTwice === "worse" && { disadvantage: true }),
    ...(modifiers.length && {
      rolls: [{
        parts: modifiers.map(({ label }, i) => `@extra${i}[${label.replace(/[[\]]/g, "")}]`),
        data: Object.fromEntries(modifiers.map(({ value }, i) => [`extra${i}`, value])),
        options: {},
      }],
    }),
  });

  const named = (item: any, name: string) => [item.id, item.uuid].includes(name) || sameName(item.name, name);

  /** An item with an activity that `can` do this, such as a sword's attack. `otherwise` is for an item that has none. */
  function pick(actor: any, name: string, usage: string | undefined, can: (activity: any) => boolean, otherwise: string) {
    const usable = [...actor.items]
      .map((item: any) => ({ item, activities: [...(item.system.activities ?? [])].filter(can) }))
      .filter(({ activities }) => activities.length);
    const found = usable.find(({ item }) => [item.id, item.uuid].includes(name)) ?? usable.find(({ item }) => sameName(item.name, name));
    if (!found) {
      const item = [...actor.items].find((i: any) => named(i, name));
      if (item) throw new Error(`${item.name} ${otherwise}`);
      throw new Error(`${actor.name} has no such "${name}". Choose from: ${usable.map(({ item }) => item.name).join(", ") || "nothing"}.`);
    }
    const { item, activities } = found;
    const modes = ((item.system.attackModes ?? []) as any[]).filter((m) => m.value);
    const attackMode = usage && modes.find((m) => sameName(m.value, usage) || sameName(m.label, usage))?.value;
    const activity = usage && !attackMode ? activities.find((a: any) => sameName(a.name, usage) || a.id === usage) : activities[0];
    if (!activity) {
      const options = [...modes.map((m) => m.value), ...activities.map((a: any) => a.name)];
      throw new Error(`${item.name} has no usage "${usage}". Choose from: ${options.join(", ")}.`);
    }
    return { item, activity, activities, attackMode };
  }

  const saveOf = ({ save, damage }: any) =>
    save?.dc?.value ? { dc: save.dc.value, abilities: [...save.ability], onSave: damage?.parts?.length ? damage.onSave : undefined } : undefined;

  /** The slot a spell takes, or nothing for cantrips and spells cast at will. The system would go ahead with one too low. */
  function slotFor(actor: any, item: any, activity: any, level?: number) {
    const own = item.system.level;
    // "Forward" is a free casting, such as a feat's once a day. It only looks as if it takes a slot.
    if (activity.type === "forward" || !activity.requiresSpellSlot || !activity.consumption.spellSlot) {
      if (level !== undefined && level !== own) throw new Error(`${item.name} takes no spell slot, so it can't be cast at another level.`);
      return undefined;
    }
    if (level !== undefined && level < own) throw new Error(`${item.name} is a level ${own} spell, so it can't be cast at level ${level}.`);
    const slots = Object.entries(actor.system.spells as Record<string, any>)
      .map(([key, { value, max, level: at }]) => ({ key, value: value ?? 0, max: max ?? 0, level: at ?? 0 }))
      .filter((s) => s.level && (s.max || s.value));
    const usual = CONFIG.DND5E.spellcasting[item.system.method]?.getSpellSlotKey(level ?? own);
    const fits = slots.filter((s) => s.value > 0 && s.level >= own && (level === undefined ? s.key === usual || s.level === own : s.level === level));
    const slot = fits.find((s) => s.key === usual) ?? fits[0];
    if (!slot) {
      const left = slots.map((s) => `level ${s.level}: ${s.value} of ${s.max}`).join(", ") || "none";
      throw new Error(`${actor.name} has no ${level === undefined ? "" : `level ${level} `}slot left for ${item.name}. Nothing was cast. Slots left: ${left}.`);
    }
    return slot;
  }

  /** The activity as cast at a level, with the damage type chosen, the way the buttons on its chat card make it. */
  function prepared(item: any, activity: any, options: object, level?: number, damageType?: string) {
    let ready = activity;
    const own = item.system.level;
    if (level !== undefined && level !== own) {
      if (item.type !== "spell" || !own) throw new Error(`${item.name} has no levels to choose from.`);
      if (level < own) throw new Error(`${item.name} is a level ${own} spell, so it can't be cast at level ${level}.`);
      ready = item.scaledClone(level - own).system.activities.get(activity.id);
    }
    if (damageType) {
      const types: Labelled = { ...CONFIG.DND5E.damageTypes, ...CONFIG.DND5E.healingTypes };
      const key = find(types, damageType);
      const choices: string[][] = ready.getDamageConfig(options).rolls.map((r: any) => r.options.types ?? []);
      const chosen = Object.fromEntries(choices.flatMap((of, i) => (key && of.includes(key) ? [[i, key]] : [])));
      if (!Object.keys(chosen).length) {
        throw new Error(`${item.name} can't deal "${damageType}". Choose from: ${[...new Set(choices.flat())].join(", ") || "nothing"}.`);
      }
      // The system rolls the type used last.
      const last = { [activity.id]: { damageType: chosen } };
      ready = ready.item.clone({ "flags.dnd5e.last": last }, { keepId: true }).system.activities.get(activity.id);
    }
    return ready;
  }

  return {
    async check(actor, { kind, check, dc, visibility, ...args }) {
      const options = { ...config(args), ...(dc !== undefined && { target: dc }) };
      const message = { rollMode: visibility };
      const { attributes } = actor.system;

      if (kind === "death_save") {
        if (!attributes.death) throw new Error(`${actor.name} does not make death saving throws.`);
        if (attributes.hp.value > 0) throw new Error(`${actor.name} is not at 0 hit points.`);
        const [roll] = mustRoll<any[]>(await actor.rollDeathSave(options, NO_DIALOG, message));
        const { success, failure } = actor.system.attributes.death;
        return { rolled: "Death saving throw", roll, facts: { successes: success, failures: failure, hitPoints: actor.system.attributes.hp.value } };
      }
      if (!check) throw new Error("Name the ability, skill or tool to roll.");

      const ability = find(abilities, check);
      let rolls: any[] | null;
      let rolled: string;
      if (kind === "save") {
        if (!ability) throw new Error(`No saving throw "${check}". Choose from: ${Object.keys(abilities).join(", ")}.`);
        rolls = await actor.rollSavingThrow({ ...options, ability }, NO_DIALOG, message);
        rolled = `${abilities[ability]!.label} saving throw`;
      } else {
        const skill = find(skills, check);
        const tool = Object.keys(tools).find((key) => sameName(key, check) || sameName(toolLabel(key), check));
        if (skill) rolls = await actor.rollSkill({ ...options, skill }, NO_DIALOG, message);
        else if (ability) rolls = await actor.rollAbilityCheck({ ...options, ability }, NO_DIALOG, message);
        else if (tool) rolls = await actor.rollToolCheck({ ...options, tool }, NO_DIALOG, message);
        else {
          const names = [...Object.values(skills), ...Object.values(abilities)].map((o) => o.label);
          throw new Error(`No check "${check}". Choose from: ${names.join(", ")}, or a tool.`);
        }
        rolled = `${skill ? skills[skill]!.label : ability ? abilities[ability]!.label : (toolLabel(tool!) ?? tool)} check`;
      }
      const roll = mustRoll(rolls)[0];
      return { rolled, roll, facts: { outcome: dc === undefined ? undefined : roll.total >= dc ? "success" : "failure" } };
    },

    async attack(actor, { attack, usage, visibility, ...args }) {
      const { item, activity, attackMode } = pick(
        actor, attack, usage, (a) => a.type === "attack",
        "has no attack roll. Use cast_spell or roll_attack_damage, and roll_check for any saves.",
      );
      if (item.type === "weapon" && item.system.quantity === 0) throw new Error(`${actor.name} has no ${item.name} left. Nothing was rolled.`);
      // The system would roll without ammunition, and keeps to the last kind used even when that has run out.
      const ammunition: any[] = item.system.ammunitionOptions ?? [];
      const loaded = ammunition.filter((a) => !a.disabled);
      if (ammunition.length && !loaded.length) throw new Error(`${actor.name} has no ammunition left for ${item.name}. Nothing was rolled.`);
      const last = item.getFlag("dnd5e", `last.${activity.id}.ammunition`);
      const chosen = loaded.find((a) => a.value === last) ?? loaded[0];

      const options = { ...config(args), ...(attackMode && { attackMode }), ...(chosen && { ammunition: chosen.value }) };
      const [roll] = mustRoll<any[]>(await activity.rollAttack(options, NO_DIALOG, { rollMode: visibility }));

      const targets = [...game.user.targets];
      const armorClass = targets.length === 1 ? roll.options.target : undefined;
      const shown = game.user.isGM ? "all" : game.settings.get("dnd5e", "attackRollVisibility");
      const hits = roll.isCritical || (!roll.isFumble && roll.total >= armorClass);
      return {
        rolled: `${item.name} attack`,
        roll,
        facts: {
          critical: roll.isCritical || undefined,
          fumble: roll.isFumble || undefined,
          target: targets.map((t: any) => t.name).join(", ") || "none marked",
          armorClass: shown === "all" ? armorClass : undefined,
          outcome: armorClass === undefined ? undefined : shown === "none" ? "The GM decides whether this hits." : hits ? "hit" : "miss",
          ammunition: chosen?.item.name,
        },
      };
    },

    async damage(actor, { attack, usage, critical, level, damageType, visibility }) {
      const picked = pick(actor, attack, usage, (a) => DAMAGING.includes(a.type), "rolls no damage or healing. If it is a spell, use cast_spell.");
      const { item, activities, attackMode } = picked;
      const activity = usage && !attackMode ? picked.activity : (activities.find((a) => !harmless(a)) ?? picked.activity);
      const savingThrow = saveOf(activity);
      if (harmless(activity)) {
        if (savingThrow) return { savingThrow };
        throw new Error(`${item.name} rolls no damage or healing.`);
      }
      // Like the button on the attack's chat card, count how the last attack was made.
      const last = item.getFlag("dnd5e", `last.${activity.id}`) ?? {};
      const options = {
        isCritical: critical,
        attackMode: attackMode ?? last.attackMode,
        ability: last.ability,
        ammunition: last.ammunition ? actor.items.get(last.ammunition) : undefined,
      };
      const rolls = mustRoll<any[]>(await prepared(item, activity, options, level, damageType).rollDamage(options, NO_DIALOG, { rollMode: visibility }));
      return {
        rolled: `${item.name} ${activity.type === "heal" ? "healing" : "damage"}`,
        roll: { result: rolls.map((r) => r.result).join(" + ") },
        message: rolls[0].parent,
        total: rolls.reduce((sum, r) => sum + r.total, 0),
        parts: rolls.map((r) => ({ type: r.options.type, total: r.total })),
        facts: { savingThrow },
      };
    },

    async cast(actor, { spell, level, usage, visibility }) {
      const picked = pick(actor, spell, usage, (a) => a.item?.type === "spell", "is not a spell that can be cast.");
      const { item, activities } = picked;
      const activity = usage ? picked.activity : (activities.find((a) => a.consumption?.spellSlot) ?? picked.activity);
      if (item.system.linkedActivity) throw new Error(`${item.name} comes from an item. Ask the user to use that item from the sheet.`);
      if (activity.type === "transform") throw new Error(`${item.name} asks for a new form on screen. Ask the user to cast it from the sheet.`);
      const slot = slotFor(actor, item, activity, level);
      const savingThrow = saveOf(activity) ?? [...item.system.activities].map(saveOf).find(Boolean);

      const ended = [...(actor.concentration?.effects ?? [])];
      const result = await activity.use(
        { ...(slot && { spell: { slot: slot.key } }), create: false, subsequentActions: false },
        NO_DIALOG,
        { rollMode: visibility },
      );
      const { message } = mustRoll<any>(result);
      return {
        name: item.name,
        message,
        level: slot?.level ?? item.system.level,
        savingThrow,
        facts: {
          usage: activities.length > 1 ? activity.name : undefined,
          otherUsages: activities.length > 1 ? activities.filter((a) => a !== activity).map((a) => a.name) : undefined,
          usesLeft: activity.type === "forward" && item.system.uses?.max ? item.system.uses.value : undefined,
          slotsLeft: slot && actor.system.spells[slot.key].value,
          concentrating: message.system.concentration ? true : undefined,
          ended: ended.filter((e) => !actor.effects.get(e.id)).map((e) => e.name).join(", ") || undefined,
        },
      };
    },

    async use(actor, { item: name, usage }) {
      const otherwise = "can't be used this way. Use roll_attack for a weapon and cast_spell for a spell.";
      const { item, activity, activities } = pick(actor, name, usage, (a) => !["spell", "weapon"].includes(a.item?.type), otherwise);
      if (["cast", "summon", "transform", "enchant"].includes(activity.type)) {
        throw new Error(`${item.name} asks for more on screen. Ask the user to use it from the sheet. Nothing was used.`);
      }
      const { quantity, uses } = item.system;
      const takesUse = [...(activity.consumption?.targets ?? [])].some((t: any) => t.type === "itemUses" && !t.target);
      if (quantity === 0 || (takesUse && uses?.max && uses.value < 1)) throw new Error(`${actor.name} has no use of ${item.name} left. Nothing was used.`);

      const message = { rollMode: "public" };
      const result = mustRoll<any>(await activity.use({ create: false, subsequentActions: false }, NO_DIALOG, message));
      const facts = { savingThrow: saveOf(activity), otherUsages: activities.length > 1 ? activities.filter((a) => a !== activity).map((a) => a.name) : undefined };
      const used = { item, message: result.message, facts };
      // The last one is gone from the sheet by now, so roll_attack_damage would not find it.
      if (!["heal", "damage", "save"].includes(activity.type) || harmless(activity)) return used;
      const notRolled = (why: string) => ({ ...used, facts: { ...facts, notRolled: `It was used, but ${why}. Don't use another.` } });
      let rolls: any[] | undefined;
      try {
        rolls = await activity.rollDamage({}, NO_DIALOG, message);
      } catch (error) {
        return notRolled(`its roll failed: ${(error as Error).message}`);
      }
      if (!rolls?.length) return notRolled("a module or setting stopped its roll");
      return {
        ...used,
        rolled: {
          dice: rolls.map((r) => r.result).join(" + "),
          total: rolls.reduce((sum, r) => sum + r.total, 0),
          parts: rolls.map((r) => ({ type: r.options.type, total: r.total })),
          message: rolls[0].parent,
        },
      };
    },

    async effects(message) {
      const activity = message.getAssociatedActivity?.({ scaled: true });
      // Enchantments go on items.
      return activity && activity.type !== "enchant" ? ((await activity.getApplicableEffects()) ?? []) : [];
    },

    async applyEffect(_target, actor, message, effect) {
      // The chat card's own list of effects does this, and ties the effect to the caster's concentration.
      const tray = new game.dnd5e.applications.components.EffectApplicationElement();
      tray.chatMessage = message;
      await tray._applyEffectToActor(effect, actor);
    },

    affectedByCasting(actor) {
      const effects = [...(actor.concentration?.effects ?? [])].flatMap((e: any) => e.getDependents());
      return [...new Set(effects.map((e: any) => e.parent))].filter((a: any) => a?.documentName === "Actor" && a !== actor);
    },

    async apply(_target, actor, message, multiplier) {
      const rolls = message.rolls.filter((r: any) => r instanceof CONFIG.Dice.DamageRoll);
      if (!rolls.length) throw new Error("That message is not a damage roll.");
      const damages = rolls.map((r: any) => ({
        value: Math.max(0, r.total),
        type: r.options.type, // The system turns "healing" round itself.
        properties: new Set(r.options.properties ?? []),
      }));
      const options = message.system.getDamageApplicationOptions?.({ multiplier }) ?? { multiplier };
      await actor.applyDamage(damages, { ...options, isDelta: true, originatingMessage: message });
    },
  };
}
