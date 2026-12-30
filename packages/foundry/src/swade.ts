import type { ToolHandlers, ToolInput } from "@foundryvtt-client-mcp/contract";
import { owned } from "./access.ts";
import type { FoundryEnv } from "./env.ts";
import type { recorder } from "./undo.ts";

type Modifier = { label: string; value: string | number; ignore?: boolean };
type Visibility = ToolInput<"roll_trait">["visibility"];

const same = (a: string | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();

/** A modifier as roll formula text. Sheets hold numbers, "+1", "1" and "@str" alike, so the sign may need adding. */
function asFormula({ label, value }: Modifier): string {
  const text = String(value).trim();
  if (!text) return "";
  if (text.startsWith("@")) return `+${text}`;
  return `${/^[+-]/.test(text) ? "" : "+"}${text}[${label}]`;
}

/** Savage Worlds rolls. The system works out wounds, status, range and cover, so nothing here repeats its rules. */
export function swadeHandlers(
  env: FoundryEnv,
  undo: ReturnType<typeof recorder>,
): Pick<ToolHandlers, "roll_trait" | "roll_damage" | "apply_damage" | "reload_weapon" | "spend_benny"> {
  const { game, CONFIG, Hooks } = env;

  function requireSwade() {
    if (game.system.id !== "swade") {
      throw new Error(`This tool follows the Savage Worlds (SWADE) rules, and this game uses ${game.system.title}. Use roll_check, roll_attack and roll_attack_damage if you have them, otherwise roll_dice.`);
    }
  }

  /**
   * SWADE normally opens a dialog and waits for a click. `suppressChat` skips it, but then applies the situational
   * modifiers the dialog leaves unticked, and joins them on without a "+", which makes Foundry 14 drop the dice.
   * So the modifiers are taken over as the system announces the roll, and added the way its dialog does.
   */
  async function build(actor: any, hook: string, include: string[], roll: (options: any) => Promise<any>, additionalMods: Modifier[]) {
    let all: Modifier[] = [];
    let base: any;
    const listener = (...args: any[]) => {
      base = args[2];
      const live = args[3] as Modifier[];
      all = live.map((m) => ({ ...m, ignore: !!m.ignore && !include.some((label) => same(m.label, label)) }));
      live.length = 0;
    };
    const id = Hooks.on(hook, listener);
    try {
      if (!(await roll({ suppressChat: true, additionalMods })) || !base) {
        throw new Error("The game system or a module cancelled the roll.");
      }
      const Roll = base.constructor;
      const formula = base.formula + all.filter((m) => !m.ignore).map(asFormula).join("");
      const { terms } = new Roll(formula, actor.getRollData(false));
      terms.splice(0, base.terms.length, ...base.terms); // The originals know which die is the wild die.
      const built = Roll.fromTerms(terms);
      built.modifiers = all; // The chat card lists them, and rerolls with a benny need them.
      if (hook === "swadeRollDamage") built.acing = true;
      built.setRerollable(base.isRerollable);
      return { built, all };
    } finally {
      Hooks.off(hook, id);
    }
  }

  async function post(built: any, all: Modifier[], flavor: string, actor: any, visibility: Visibility) {
    await built.evaluate({ allowInteractive: false });
    const speaker = CONFIG.ChatMessage.documentClass.getSpeaker({ actor });
    await built.toMessage({ flavor, speaker }, { messageMode: visibility });
    const list = (ignored: boolean) => all.filter((m) => !!m.ignore === ignored).map(({ label, value }) => ({ label, value }));
    const situational = list(true);
    return {
      hidden: visibility === "blind" && !game.user.isGM,
      report: { rolled: flavor, modifiers: list(false), notApplied: situational.length ? situational : undefined },
    };
  }

  /** The Vigor roll SWADE makes when "Spend a Benny to Soak" is clicked. Each success and raise saves a wound. */
  async function rollSoak(actor: any): Promise<number> {
    const mods: Modifier[] = [];
    const { soakBonus } = actor.system.attributes.vigor;
    if (soakBonus) mods.push({ label: game.i18n.localize("SWADE.DamageApplicator.SoakModifier"), value: soakBonus });
    if (game.settings.get("swade", "unarmoredHero") && actor.isUnarmored) {
      mods.push({ label: game.i18n.localize("SWADE.Settings.UnarmoredHero.Name"), value: 2 });
    }
    const { built, all } = await build(actor, "swadePreRollAttribute", [], (o) => actor.rollAttribute("vigor", o), mods);
    built.setRerollable(false); // A reroll from the chat card would not change the wounds.
    await post(built, all, game.i18n.localize("SWADE.DamageApplicator.SoakDialog.SoakRoll"), actor, "public");
    return Math.max(built.successes, 0);
  }

  const BLIND = "Only the GM can see this roll.";

  return {
    async roll_trait({ actorUuid, trait, weaponUuid, powerUuid, powerPoints, unskilled, modifiers, include, visibility }) {
      requireSwade();
      const actor = await owned(env, actorUuid);
      const weapon = weaponUuid ? await owned(env, weaponUuid) : undefined;
      if (weapon && weapon.type !== "weapon") throw new Error(`${weapon.name} is not a weapon.`);
      const power = powerUuid ? await owned(env, powerUuid) : undefined;
      if (power && power.type !== "power") throw new Error(`${power.name} is not a power.`);
      if (weapon && power) throw new Error("Give a weapon or a power, not both.");
      const item = weapon ?? power;

      const skills = [...(actor.items ?? [])].filter((i: any) => i.type === "skill");
      const name = trait || item?.system.actions?.trait;
      if (!name) {
        throw new Error(power
          ? `${power.name} does not say which arcane skill casts it. Give it as trait. Skills: ${skills.map((s: any) => s.name).join(", ") || "none"}.`
          : "Name the skill or attribute to roll.");
      }
      const skill = skills.find((s: any) => same(s.name, name) || same(s.system.swid, name));
      const attribute = Object.keys(actor.system.attributes ?? {}).find((a) => same(a, name));
      if (!skill && !attribute && !unskilled) {
        throw new Error(
          `${actor.name} has no "${name}". Skills: ${skills.map((s: any) => s.name).join(", ") || "none"}. Set unskilled to try without the skill.`,
        );
      }
      if (weapon && !weapon.canExpendResources()) throw new Error(`${weapon.name} is out of ammunition. Nothing was rolled.`);
      const cost = power && !power.system.innate ? (powerPoints ?? power.system.ppModifiers?.cost ?? power.system.pp ?? 0) : 0;
      const withoutPoints = !!cost && game.settings.get("swade", "noPowerPoints");
      const pool = power?.system.arcane || "general";
      const points = cost && !withoutPoints ? Number(actor.system.powerPoints?.[pool]?.value ?? 0) : 0;
      if (cost && !withoutPoints && points < cost) {
        throw new Error(`${power.name} costs ${cost} power points, and ${actor.name} has ${points}${pool === "general" ? "" : ` for ${pool}`}. Nothing was rolled.`);
      }

      const mods: Modifier[] = [...modifiers, ...(item?.traitModifiers ?? [])];
      // With the No Power Points rule, the cost makes the roll harder instead.
      if (withoutPoints) mods.push({ label: power.name, value: -Math.ceil(cost / 2) });
      const { built, all } = attribute && !skill
        ? await build(actor, "swadePreRollAttribute", include, (o) => actor.rollAttribute(attribute, o), mods)
        : await build(actor, "swadePreRollSkill", include, (o) => actor.rollSkill(skill?.id ?? null, { ...o, item }), mods);
      const title = skill?.name ?? (attribute ? attribute[0]!.toUpperCase() + attribute.slice(1) : `${name} (unskilled)`);
      const { hidden, report } = await post(built, all, item ? `${title}: ${item.name}` : title, actor, visibility);
      if (weapon && !weapon.isMeleeWeapon) await weapon.consume();
      const pays = cost > 0 && !withoutPoints;
      if (hidden) {
        return { ...report, result: BLIND, powerPoints: pays ? `${cost} on a success and 1 on a failure, not taken off yet: ask the GM how it went.` : undefined };
      }

      const { successes } = built;
      let spent: { spent: number; left: number } | undefined;
      if (pays) {
        // By the rules a power that fails costs one point.
        const due = successes > 0 ? cost : 1;
        const before = actor.toObject();
        await actor.update({ [`system.powerPoints.${pool}.value`]: points - due });
        undo.record(`power points for ${power.name}`, [undo.updated(actor, before)]);
        spent = { spent: due, left: points - due };
      }
      const next = [
        pays && successes <= 0 && cost > 1 && `If a reroll with a benny makes it succeed, ${cost - 1} more power points are due.`,
        power && successes < 0 && "Backlash: by the rules the caster takes a level of Fatigue and their active powers end.",
      ].filter(Boolean).join(" ");
      const raises = Math.max(successes - 1, 0);
      const outcome = successes < 0 ? "critical failure" : successes === 0 ? "failure" : raises ? `success with ${raises} raise(s)` : "success";
      return { ...report, dice: built.result, total: built.total, againstTarget4: outcome, powerPoints: spent, next: next || undefined };
    },

    async roll_damage({ itemUuid, raise, modifiers, include, visibility }) {
      requireSwade();
      const item = await owned(env, itemUuid);
      const { system, actor } = item;
      if (!actor) throw new Error(`${item.name} is not carried by an actor.`);
      if (!system.damage) throw new Error(`${item.name} has no damage of its own. Use roll_dice.`);
      const mods: Modifier[] = [...modifiers];
      if (system.actions?.dmgMod) mods.push({ label: item.name, value: system.actions.dmgMod });
      if (raise) mods.push({ label: "Raise", value: `+${system.bonusDamageDice ?? 1}d${system.bonusDamageDie ?? 6}x` });

      const { built, all } = await build(actor, "swadeRollDamage", include, (o) => item.rollDamage(o), mods);
      const extraAp = (actor.system.stats?.globalMods?.ap ?? []).reduce((sum: number, m: Modifier) => sum + Number(m.value), 0);
      built.ap = Number(system.ap ?? 0) + extraAp;
      built.isHeavyWeapon = !!system.isHeavyWeapon;
      const { hidden, report } = await post(built, all, `${item.name} damage - AP ${built.ap}`, actor, visibility);
      return hidden ? { ...report, result: BLIND } : { ...report, dice: built.result, total: built.total, ap: built.ap };
    },

    /** SWADE's own version asks in a window, which only the user can click, so this follows the same steps without one. */
    async apply_damage({ targetUuid, damage, ap, soak }) {
      requireSwade();
      const target = await owned(env, targetUuid);
      const actor = target.documentName === "Token" ? target.actor : target;
      const { toughness } = actor?.system.stats ?? {};
      if (!toughness || !actor.system.wounds) throw new Error(`${target.name} is not a character or creature that takes wounds this way.`);
      if (actor.statuses.has(CONFIG.specialStatusEffects.DEFEATED)) throw new Error(`${target.name} is already out of the fight.`);

      const against = Number(toughness.value) - Math.min(ap, Number(toughness.armor));
      const over = damage - against;
      let wounds = Math.max(Math.floor(over / 4), 0);
      if (game.settings.get("swade", "woundCap")) wounds = Math.min(wounds, 4);
      const wasShaken = actor.statuses.has("shaken");
      const doubleShaken = over >= 0 && !wounds && wasShaken && !actor.getFlag("swade", "hardy");
      if (doubleShaken) wounds = 1;

      const facts = { target: target.name, damage, toughness: against };
      if (wounds && !soak && actor.isWildcard && actor.bennies > 0) {
        return { ...facts, applied: false, wouldTake: wounds, bennies: actor.bennies, ask: "Spend a benny to try to soak? Then call again with soak set." };
      }
      if (wounds && soak === "gm_benny" && !game.user.isGM) throw new Error("Only the GM has GM bennies. Nothing was applied.");

      const context = {
        status: 0, damage: { total: damage, ap }, wounds: { applied: 0, taken: 0, soaked: 0 }, isHeavyWeapon: false, doubleShaken,
      };
      const severity = over < 0 ? 0 : wounds ? 2 : 1;
      if (env.Hooks.call("swadePreCalcWounds", actor, context, wounds, severity) === false) {
        throw new Error("A module or script in this game handles damage itself and stopped this. Nothing was applied.");
      }

      let soaked: number | undefined;
      if (wounds && soak && soak !== "no") {
        const spender = soak === "benny" ? actor : game.user;
        if (!(await spender.spendBenny())) throw new Error(`${spender.name} has no bennies left. Nothing was applied.`);
        soaked = Math.min(await rollSoak(actor), wounds);
      }
      const taken = wounds - (soaked ?? 0);
      const soakedAll = wounds > 0 && !taken;

      const { value: had, max } = actor.system.wounds;
      const out = taken > 0 && had + taken > max;
      const before = actor.toObject();
      const effects = new Map<string, any>([...actor.effects].map((e: any) => [e.id, e.toObject()]));
      if (taken) await actor.update({ "system.wounds.value": Math.min(had + taken, max) });
      const woundsPart = undo.updated(actor, before);
      if (out) {
        // SWADE does not count an incapacitated Extra as out of the fight, and would keep dealing it cards.
        const status = actor.isWildcard ? CONFIG.specialStatusEffects.INCAPACITATED : CONFIG.specialStatusEffects.DEFEATED;
        await actor.toggleStatusEffect(status, { active: true, overlay: true });
      } else if (soakedAll) {
        if (wasShaken) await actor.toggleStatusEffect("shaken", { active: false });
      } else if (over >= 0) await actor.toggleStatusEffect("shaken", { active: true });

      const now = new Set([...actor.effects].map((e: any) => e.id));
      const removed = [...effects].filter(([id]) => !now.has(id)).map(([, source]) => source);
      undo.record(`damage to ${target.name}`, [
        woundsPart,
        ...[...actor.effects].filter((e: any) => !effects.has(e.id)).map(undo.created),
        removed.length ? undo.deleted("ActiveEffect", actor, removed) : null,
      ]);

      const ChatMessage = CONFIG.ChatMessage.documentClass;
      const speaker = ChatMessage.getSpeaker({ actor });
      const text = out ? "IsIncapacitated" : soakedAll ? "SoakedAll" : taken ? "IsShakenWithWounds" : over >= 0 ? "IsShaken" : "NoSignificantDamage";
      const amount = `${taken} ${game.i18n.localize(taken === 1 ? "SWADE.Wound" : "SWADE.Wounds")}`;
      await ChatMessage.create({ content: game.i18n.format(`SWADE.DamageApplicator.Result.${text}`, { name: target.name, wounds: amount }), speaker });
      Object.assign(context, { status: soakedAll ? 0 : severity, wounds: { applied: taken, taken, soaked: soaked ?? 0 } });
      env.Hooks.call("swadeTakeDamage", actor, context);

      const next = [
        out && actor.isWildcard && "Incapacitated: the rules call for a Vigor roll (roll_trait), then the injury table.",
        !out && taken > 0 && actor.isWildcard && !doubleShaken && game.settings.get("swade", "grittyDamage") && "Gritty Damage is on: roll on the injury table.",
      ].filter(Boolean);
      return {
        ...facts,
        applied: true,
        soaked,
        woundsTaken: taken,
        wounds: { value: actor.system.wounds.value, max },
        outOfFight: out || undefined,
        statuses: [...actor.statuses],
        next: next.length ? next : undefined,
      };
    },

    async reload_weapon({ weaponUuid }) {
      requireSwade();
      const weapon = await owned(env, weaponUuid);
      const { system } = weapon;
      if (!game.settings.get("swade", "ammoManagement")) throw new Error("Ammo Management is off in this game (setting swade.ammoManagement).");
      if (weapon.type !== "weapon" || !system.hasReloadButton) throw new Error(`${weapon.name} is not something to reload.`);
      if (system.currentShots >= system.shots) throw new Error(`${weapon.name} is already full.`);

      // With several magazines SWADE asks which one in a window, and only the user can answer that.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const patience = new Promise<"asking">((resolve) => (timer = setTimeout(resolve, 3000, "asking")));
      const done = await Promise.race([weapon.reload(), patience]);
      clearTimeout(timer);
      if (done === "asking") return { reloaded: false, waiting: "The user has to choose a magazine in the Foundry window." };
      if (!done) throw new Error(`${weapon.name} was not reloaded: ${weapon.actor?.name} has no "${system.ammo || "ammunition set for it"}" left.`);
      return { reloaded: true, shots: weapon.system.currentShots, of: weapon.system.shots };
    },

    async spend_benny({ actorUuid }) {
      requireSwade();
      const actor = await owned(env, actorUuid);
      if (!(await actor.spendBenny())) throw new Error(`${actor.name} has no bennies left.`);
      return { spent: 1, left: actor.bennies };
    },
  };
}
