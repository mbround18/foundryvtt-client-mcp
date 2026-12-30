import type { ToolHandlers, ToolInput } from "@foundryvtt-client-mcp/contract";
import { owned, readable, statusesOf } from "./access.ts";
import { dnd5e } from "./dnd5e.ts";
import type { FoundryEnv } from "./env.ts";
import { pf2e } from "./pf2e.ts";
import type { recorder } from "./undo.ts";

/** What a roll came to, and anything the game system says about it that this user may know. */
export type Rolled = { rolled: string; roll: any; facts?: Record<string, unknown> };
/** The save a spell calls for. */
export type SavingThrow = { dc?: number; [detail: string]: unknown };
export type Cast = {
  name: string;
  message: any;
  level: number;
  savingThrow?: SavingThrow;
  facts?: Record<string, unknown>;
};
export type Used = {
  item: any;
  message: any;
  rolled?: { dice: string; total: number; parts: DamagePart[]; message: any };
  facts?: Record<string, unknown>;
};
export type DamagePart = { type?: string; total: number; persistent?: boolean };

/** The parts of the rules that differ between games. Each game system does its own arithmetic. */
export type D20Rules = {
  check(actor: any, args: ToolInput<"roll_check">): Promise<Rolled>;
  attack(actor: any, args: ToolInput<"roll_attack">): Promise<Rolled>;
  /** Without a roll when there is only a save to make. */
  damage(
    actor: any,
    args: ToolInput<"roll_attack_damage">,
  ): Promise<(Rolled & { message: any; total: number; parts: DamagePart[] }) | { savingThrow: SavingThrow }>;
  cast(actor: any, args: ToolInput<"cast_spell">): Promise<Cast>;
  /** Takes one use of an item, and rolls what healing or damage it has. */
  use(actor: any, args: ToolInput<"use_item">): Promise<Used>;
  /** What a cast spell or used item can put on someone. */
  effects(message: any): Promise<any[]>;
  applyEffect(target: any, actor: any, message: any, effect: any): Promise<unknown>;
  /** Other actors that casting may change, because an earlier spell on them ends. */
  affectedByCasting?(actor: any): any[];
  /** `target` is a token or an actor, `actor` the one that is hurt. */
  apply(target: any, actor: any, message: any, multiplier: number, healing?: boolean): Promise<{ next?: string } | void>;
};

const RULES: Record<string, (env: FoundryEnv) => D20Rules> = { dnd5e, pf2e };
const PORTIONS = { half: 0.5, full: 1, double: 2 };

export const hasD20Rules = ({ game }: FoundryEnv) => Object.hasOwn(RULES, game.system.id);

export function d20Rules(env: FoundryEnv): D20Rules {
  const { id, title } = env.game.system;
  if (!hasD20Rules(env)) throw new Error(`This tool is for D&D 5e and Pathfinder 2e, and this game uses ${title}.`);
  return RULES[id]!(env);
}

export const sameName = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();

/** The systems answer nothing when they or a module stop a roll, and tell the user why on screen. */
export function mustRoll<T>(roll: T | null | undefined): T {
  if (!roll) throw new Error("The game stopped the roll. A notice in the Foundry window may say why.");
  return roll;
}

export function d20Handlers(
  env: FoundryEnv,
  undo: ReturnType<typeof recorder>,
): Pick<ToolHandlers, "roll_check" | "roll_attack" | "roll_attack_damage" | "apply_rolled_damage" | "cast_spell" | "apply_spell_effect"> {
  const { game } = env;

  const rules = () => d20Rules(env);

  function report({ rolled, roll, facts }: Rolled, visibility: string) {
    if (visibility === "blind" && !game.user.isGM) return { rolled, result: "Only the GM can see this roll." };
    return { rolled, dice: roll.result, total: roll.total, ...facts };
  }

  return {
    async roll_check(args) {
      const system = rules();
      return report(await system.check(await owned(env, args.actorUuid), args), args.visibility);
    },

    async roll_attack(args) {
      const system = rules();
      return report(await system.attack(await owned(env, args.actorUuid), args), args.visibility);
    },

    async roll_attack_damage(args) {
      const system = rules();
      const damage = await system.damage(await owned(env, args.actorUuid), args);
      if (!("roll" in damage)) return { rolled: "Nothing. It deals no damage and only calls for a save.", ...damage };
      const { message, total, parts, ...rolled } = damage;
      const result = report(rolled, args.visibility);
      return { ...result, ...("result" in result ? {} : { total, parts }), messageUuid: message?.uuid };
    },

    async cast_spell(args) {
      const system = rules();
      const actor = await owned(env, args.actorUuid);
      const changes = [actor, ...(system.affectedByCasting?.(actor) ?? [])].map((a) => undo.watch(a));
      let cast;
      try {
        cast = await system.cast(actor, args);
      } finally {
        undo.record(`casting ${args.spell}`, changes.flatMap((changed) => changed()));
      }
      const { name, message, level, savingThrow, facts } = cast;
      const effects = (await system.effects(message)).map((e) => e.name);
      return { cast: name, level, savingThrow, ...facts, effects: effects.length ? effects : undefined, messageUuid: message.uuid };
    },

    async apply_spell_effect({ targetUuid, messageUuid, effect }) {
      const system = rules();
      const target = await owned(env, targetUuid);
      const actor = target.documentName === "Token" ? target.actor : target;
      const message = await readable(env, messageUuid);
      if (message.documentName !== "ChatMessage") throw new Error("messageUuid must name a cast spell or used item in chat.");
      const effects = await system.effects(message);
      if (!effects.length) throw new Error("That has no effect to apply. For a condition such as prone, use set_status.");
      const chosen = effect ? effects.find((e) => sameName(e.name, effect)) : effects.length === 1 && effects[0];
      if (!chosen) throw new Error(`Say which effect. Choose from: ${effects.map((e) => e.name).join(", ")}.`);

      const changes = undo.watch(actor);
      try {
        await system.applyEffect(target, actor, message, chosen);
      } finally {
        undo.record(`${chosen.name} on ${target.name}`, changes());
      }
      return { target: target.name, applied: chosen.name };
    },

    async apply_rolled_damage({ targetUuid, messageUuid, portion, healing }) {
      const system = rules();
      const target = await owned(env, targetUuid);
      const actor = target.documentName === "Token" ? target.actor : target;
      const hp = () => {
        const { value, max, temp } = actor.system.attributes.hp;
        return { value, max, temp: temp || undefined };
      };
      if (!actor?.system.attributes?.hp) throw new Error(`${target.name} has no hit points.`);
      const message = await readable(env, messageUuid);
      if (message.documentName !== "ChatMessage") throw new Error("messageUuid must name a damage roll in chat.");

      const before = hp();
      const changes = undo.watch(actor);
      let advice;
      try {
        advice = await system.apply(target, actor, message, PORTIONS[portion], healing);
      } finally {
        undo.record(`damage to ${target.name}`, changes());
      }
      return { target: target.name, before, after: hp(), statuses: statusesOf(actor), ...advice };
    },
  };
}
