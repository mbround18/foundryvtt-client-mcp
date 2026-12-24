import type { ToolInput } from "@foundryvtt-client-mcp/contract";
import { mustRoll, sameName, type D20Rules } from "./d20.ts";
import type { FoundryEnv } from "./env.ts";

const DEGREES = ["critical failure", "failure", "success", "critical success"];
const slugOf = (name: string) => name.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-");
const outcomeOf = (roll: any) => DEGREES[roll.degreeOfSuccess ?? -1];

/** Pathfinder Second Edition, by way of the pf2e system's own rolls. */
export function pf2e({ game, Hooks }: FoundryEnv): D20Rules {
  /** Strikes have no option to skip their window. They read it from the click, where Shift means "not my usual setting". */
  const click = (kind: "Check" | "Damage") => ({ ctrlKey: false, metaKey: false, shiftKey: !!game.user.settings[`show${kind}Dialogs`] });

  /** Nor can they be told who may see the roll, so that is set on the message as it is made. */
  async function posting<T>(visibility: string, roll: () => Promise<T>) {
    let message: any;
    const before = Hooks.on("preCreateChatMessage", (m: any) => void (m.rolls.length && m.applyMode(visibility)));
    const after = Hooks.on("createChatMessage", (m: any, _options: unknown, userId: string) => {
      if (userId === game.user.id && m.rolls.length) message = m;
    });
    try {
      const result = await roll();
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

  /** A strike from the actor's sheet, or one of its spells. */
  function pick(actor: any, name: string, usage?: string): { strike?: any; spell?: any; label: string } {
    const strikes = ((actor.system.actions ?? []) as any[]).filter((a) => a.type === "strike");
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
    if (spell) return { spell, label: spell.name };
    const names = [...strikes.map((s) => s.label), ...spells.map((s) => s.name)];
    throw new Error(`${actor.name} has no strike or spell "${name}". Choose from: ${names.join(", ") || "nothing"}.`);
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
          next: "The sheet is unchanged. The dying value goes down 2 on a critical success and 1 on a success, up 1 on a failure and 2 on a critical failure.",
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
      if (spell && !spell.isAttack) throw new Error(`${label} has no attack roll. Use roll_attack_damage, and roll_check for the targets' saves.`);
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

    async damage(actor, { attack, usage, critical, visibility }) {
      const { strike, spell, label } = pick(actor, attack, usage);
      if (spell && critical) throw new Error("Spell damage is rolled once. Apply it with portion \"double\" for a critical hit or a critically failed save.");
      if (spell && !spell.spellcasting?.statistic) {
        throw new Error(`${label} is not in a spellcasting entry. Set its system.location.value to the id of one of ${actor.name}'s.`);
      }
      const { roll, message } = await posting(visibility, () =>
        strike ? strike[critical ? "critical" : "damage"]({ event: click("Damage") }) : spell.rollDamage(click("Damage")),
      );
      const { total, instances } = mustRoll<any>(roll);
      const save = spell?.system.defense?.save;
      return {
        rolled: `${label} ${critical ? "critical damage" : "damage"}`,
        roll,
        message,
        total,
        parts: instances.map((i: any) => ({ type: i.type, total: i.total, persistent: i.persistent || undefined })),
        facts: { savingThrow: save ? { dc: spell.spellcasting?.statistic?.dc.value, save: save.statistic, basic: save.basic } : undefined },
      };
    },

    /** Follows the damage buttons on the system's chat card, which only work on tokens selected by hand. */
    async apply(target, actor, message, multiplier, healing) {
      const roll = message.rolls.find((r: any) => r.kinds && r.instances);
      if (!roll) throw new Error("That message is not a damage roll.");
      if (roll.kinds.size > 1 && healing === undefined) throw new Error("This roll can harm or heal. Set healing to say which. Nothing was applied.");
      const heal = healing ?? roll.kinds.has("healing");
      if (!roll.kinds.has(heal ? "healing" : "damage")) throw new Error(`That roll is not ${heal ? "healing" : "damage"}. Nothing was applied.`);
      const token = target.documentName === "Token" ? target : (actor.token ?? actor.getActiveTokens(true, true)[0]);
      if (!token) throw new Error(`Put ${actor.name} on the scene first. Nothing was applied.`);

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
      const { hp, dying } = actor.system.attributes;
      if (heal || actor.type !== "character" || hp.value > 0 || dying?.value) return;
      return { next: "The sheet does not mark them as dying by itself. Unless the damage was nonlethal, turn on the status dying, which starts at 1. It is 2 after a critical hit or critically failed save, plus their wounded value: set system.value.value on the condition item." };
    },
  };
}
