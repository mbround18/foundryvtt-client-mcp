import type { ToolHandlers, ToolInput } from "@foundryvtt-client-mcp/contract";
import { owned } from "./access.ts";
import type { FoundryEnv } from "./env.ts";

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
export function swadeHandlers(env: FoundryEnv): Pick<ToolHandlers, "roll_trait" | "roll_damage" | "reload_weapon" | "spend_benny"> {
  const { game, CONFIG, Hooks } = env;

  function requireSwade() {
    if (game.system.id !== "swade") {
      throw new Error(`This tool follows the Savage Worlds (SWADE) rules, and this game uses ${game.system.title}. Use roll_dice.`);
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

  const BLIND = "Only the GM can see this roll.";

  return {
    async roll_trait({ actorUuid, trait, weaponUuid, unskilled, modifiers, include, visibility }) {
      requireSwade();
      const actor = await owned(env, actorUuid);
      const weapon = weaponUuid ? await owned(env, weaponUuid) : undefined;
      if (weapon && weapon.type !== "weapon") throw new Error(`${weapon.name} is not a weapon.`);
      const name = trait ?? weapon?.system.actions?.trait;
      if (!name) throw new Error("Name the skill or attribute to roll.");

      const skills = [...(actor.items ?? [])].filter((i: any) => i.type === "skill");
      const skill = skills.find((s: any) => same(s.name, name) || same(s.system.swid, name));
      const attribute = Object.keys(actor.system.attributes ?? {}).find((a) => same(a, name));
      if (!skill && !attribute && !unskilled) {
        throw new Error(
          `${actor.name} has no "${name}". Skills: ${skills.map((s: any) => s.name).join(", ") || "none"}. Set unskilled to try without the skill.`,
        );
      }
      if (weapon && !weapon.canExpendResources()) throw new Error(`${weapon.name} is out of ammunition. Nothing was rolled.`);

      const mods: Modifier[] = [...modifiers, ...(weapon?.traitModifiers ?? [])];
      const { built, all } = attribute && !skill
        ? await build(actor, "swadePreRollAttribute", include, (o) => actor.rollAttribute(attribute, o), mods)
        : await build(actor, "swadePreRollSkill", include, (o) => actor.rollSkill(skill?.id ?? null, { ...o, item: weapon }), mods);
      const title = skill?.name ?? (attribute ? attribute[0]!.toUpperCase() + attribute.slice(1) : `${name} (unskilled)`);
      const { hidden, report } = await post(built, all, weapon ? `${title}: ${weapon.name}` : title, actor, visibility);
      if (weapon && !weapon.isMeleeWeapon) await weapon.consume();
      if (hidden) return { ...report, result: BLIND };

      const { successes } = built;
      const raises = Math.max(successes - 1, 0);
      const outcome = successes < 0 ? "critical failure" : successes === 0 ? "failure" : raises ? `success with ${raises} raise(s)` : "success";
      return { ...report, dice: built.result, total: built.total, againstTarget4: outcome };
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
