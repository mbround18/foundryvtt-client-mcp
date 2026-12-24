import type { ToolInput } from "@foundryvtt-client-mcp/contract";
import { mustRoll, sameName, type D20Rules } from "./d20.ts";
import type { FoundryEnv } from "./env.ts";

type Labelled = Record<string, { label?: string; fullKey?: string }>;
type RollArgs = Pick<ToolInput<"roll_check">, "rollTwice" | "modifiers">;

const DAMAGING = ["attack", "damage", "save", "heal"];
const NO_DIALOG = { configure: false };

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

  /** An item with an activity of one of these types, such as a sword's attack. */
  function pick(actor: any, name: string, usage: string | undefined, types: string[]) {
    const usable = [...actor.items]
      .map((item: any) => ({ item, activities: [...(item.system.activities ?? [])].filter((a: any) => types.includes(a.type)) }))
      .filter(({ activities }) => activities.length);
    const found = usable.find(({ item }) => [item.id, item.uuid].includes(name)) ?? usable.find(({ item }) => sameName(item.name, name));
    if (!found) {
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
    return { item, activity, attackMode };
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
      const { item, activity, attackMode } = pick(actor, attack, usage, ["attack"]);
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

    async damage(actor, { attack, usage, critical, visibility }) {
      const { item, activity, attackMode } = pick(actor, attack, usage, DAMAGING);
      // Like the button on the attack's chat card, count how the last attack was made.
      const last = item.getFlag("dnd5e", `last.${activity.id}`) ?? {};
      const options = {
        isCritical: critical,
        attackMode: attackMode ?? last.attackMode,
        ability: last.ability,
        ammunition: last.ammunition ? actor.items.get(last.ammunition) : undefined,
      };
      const rolls = mustRoll<any[]>(await activity.rollDamage(options, NO_DIALOG, { rollMode: visibility }));
      const save = activity.save?.dc?.value;
      return {
        rolled: `${item.name} ${activity.type === "heal" ? "healing" : "damage"}`,
        roll: { result: rolls.map((r) => r.result).join(" + ") },
        message: rolls[0].parent,
        total: rolls.reduce((sum, r) => sum + r.total, 0),
        parts: rolls.map((r) => ({ type: r.options.type, total: r.total })),
        facts: { savingThrow: save ? { dc: save, abilities: [...activity.save.ability], onSave: activity.damage?.onSave } : undefined },
      };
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
