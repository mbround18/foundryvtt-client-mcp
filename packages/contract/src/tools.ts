import { z } from "zod";
import type { MapFile } from "./map-file.ts";

const uuid = z.string().describe('Foundry UUID, e.g. "Actor.abc123" or "Actor.abc123.Item.def456"');
const visibility = z.enum(["public", "gm", "blind", "self"]).default("public");
const rollOptions = {
  modifiers: z
    .array(z.object({ label: z.string(), value: z.union([z.number(), z.string()]) }))
    .default([])
    .describe('Situational extras, e.g. {"label": "Called shot", "value": -4}. Wounds, status and gear are already counted'),
  include: z.array(z.string()).default([]).describe("Labels from an earlier roll's notApplied list that do apply this time"),
  visibility,
};
const d20Options = {
  rollTwice: z
    .enum(["better", "worse"])
    .optional()
    .describe("Roll twice and keep the better or worse: advantage and disadvantage in D&D, fortune and misfortune in Pathfinder"),
  modifiers: z
    .array(z.object({ label: z.string(), value: z.union([z.number(), z.string()]) }))
    .default([])
    .describe('Situational extras, e.g. {"label": "Cover", "value": -2}. What the sheet has is already counted. D&D also takes dice, e.g. "1d4" for Bless'),
  visibility,
};
const attackBy = {
  actorUuid: uuid.describe("Who attacks; for a creature's token, its actorUuid from list_tokens"),
  attack: z.string().describe("Name or id of the weapon, strike, spell or feature on their sheet"),
  usage: z
    .string()
    .optional()
    .describe('Way to use it, if it has several: "thrown", "twoHanded", "offhand" or an activity\'s name in D&D; "melee", "ranged", "thrown" or a spell\'s version, e.g. "2 actions", in Pathfinder'),
};
const level = z.number().int().min(1).max(10).optional();
const data = z.record(z.string(), z.unknown());

const read = { readOnlyHint: true, openWorldHint: false };
const add = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const overwrite = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

/** Things only some games can do. A tool that names one is offered only while the connected game reports it. */
export type Feature = "map-import" | "d20-rules";

export type ToolSpec = {
  description: string;
  input: z.ZodType;
  annotations: ToolAnnotations;
  feature?: Feature;
  /** For work that takes longer than an ordinary call. */
  timeoutMs?: number;
};
type ToolAnnotations = { readOnlyHint: boolean; destructiveHint?: boolean; openWorldHint: boolean };

/** The whole surface Claude sees. The server registers it; the browser side must implement every entry. */
export const tools = {
  foundry_status: {
    description:
      "Start here. Reports the logged-in user, their assigned character, world, game system and version, active scene, and what this user is allowed to create.",
    input: z.object({}),
    annotations: read,
  },
  search_documents: {
    description:
      "Find actors, items, journals, roll tables or macros in the world that the user can see. Returns UUIDs for the other tools.",
    input: z.object({
      documentName: z.enum(["Actor", "Item", "JournalEntry", "RollTable", "Macro"]),
      query: z.string().default("").describe("Case-insensitive part of the name; empty lists everything"),
      type: z.string().optional().describe('Subtype, e.g. "character" or "edge"'),
      ownedOnly: z.boolean().default(false),
      limit: z.number().int().min(1).max(200).default(50),
    }),
    annotations: read,
  },
  get_document: {
    description:
      "Read a document's data. Embedded collections (an actor's items, a journal's pages) come back as a uuid/name/type list unless named in `expand`. Use `paths` to read only part of a large document. `data` is what is saved; `calculated` lists what the game works out differently under `system`, such as toughness, and is what counts in play.",
    input: z.object({
      uuid,
      paths: z.array(z.string()).optional().describe('Dot paths to return, e.g. ["system.attributes", "name"]'),
      expand: z.array(z.string()).default([]).describe('Embedded collections to return in full, e.g. ["items"] or ["pages"]'),
    }),
    annotations: read,
  },
  describe_type: {
    description:
      "Learn the data shape this game system expects before creating or editing. Without `type`, lists the subtypes; with it, returns default data and a field list with allowed choices.",
    input: z.object({
      documentName: z.enum(["Actor", "Item", "JournalEntryPage", "ActiveEffect"]),
      type: z.string().optional(),
    }),
    annotations: read,
  },
  create_document: {
    description:
      "Create a document. Set `parentUuid` to embed it, e.g. an Item or ActiveEffect on an Actor. Prefer add_from_compendium for anything the rulebooks already define. Call describe_type first when unsure of `system` data.",
    input: z.object({
      documentName: z.enum(["Actor", "Item", "JournalEntry", "JournalEntryPage", "ActiveEffect", "RollTable", "Macro", "Folder"]),
      data: data.describe("Creation data: name, type, img, system, ..."),
      parentUuid: uuid.optional(),
    }),
    annotations: add,
  },
  update_document: {
    description:
      "Change fields on a document. Unmentioned fields stay as they are, but arrays are replaced whole. Returns the previous values of the changed fields; undo_last_change puts them back.",
    input: z.object({
      uuid,
      changes: data.describe('Dot paths or nested objects, e.g. {"system.attributes.agility.die.sides": 8}'),
    }),
    annotations: overwrite,
  },
  delete_document: {
    description: "Permanently delete a document. Confirm with the user first. Returns its full data, and whether undo_last_change can restore it.",
    input: z.object({ uuid }),
    annotations: overwrite,
  },
  undo_last_change: {
    description:
      "Put back the most recent create, edit, delete, compendium add, journal write or setting change made with these tools; call again to go further back. Refuses if someone changed the same thing since. Chat, rolls, bennies, statuses, token moves and combat turns cannot be undone. Forgotten when the tab reloads.",
    input: z.object({
      overwrite: z.boolean().default(false).describe("Undo even though it was changed since, losing that newer change. Ask the user first"),
    }),
    annotations: overwrite,
  },
  list_compendiums: {
    description: "List the compendium packs the user can see (rulebooks, modules, world packs).",
    input: z.object({ documentName: z.string().optional().describe('e.g. "Item" or "JournalEntry"') }),
    annotations: read,
  },
  search_compendiums: {
    description:
      "Search visible compendium packs for edges, hindrances, gear, powers or rules. Matches names; set inText to match descriptions and rules text too. Read a hit with get_document.",
    input: z.object({
      query: z.string().default(""),
      documentName: z.string().default("Item"),
      type: z.string().optional().describe('Subtype, e.g. "edge", "skill", "weapon"'),
      pack: z.string().optional().describe("Limit to one pack id from list_compendiums"),
      inText: z.boolean().default(false).describe('Also search descriptions, or journal pages with documentName "JournalEntry". Slower'),
      where: data
        .optional()
        .describe(
          'Field filters by dot path; a list matches if any entry does. SWADE Novice edges: {"system.requirements": {"type": "rank", "value": 0}} (1 Seasoned, 2 Veteran, 3 Heroic, 4 Legendary)',
        ),
      fields: z.array(z.string()).default([]).describe('Fields to return with each hit, e.g. ["system.requirements"], to compare many at once'),
      limit: z.number().int().min(1).max(200).default(50),
    }),
    annotations: read,
  },
  add_from_compendium: {
    description: "Copy items from compendiums (or the world's item list) onto an actor. The normal way to build a character.",
    input: z.object({ actorUuid: uuid, sourceUuids: z.array(uuid).min(1).max(50) }),
    annotations: add,
  },
  write_journal: {
    description:
      "Write lore. Creates a journal, or with `journalUuid` adds pages to one; a page whose name already exists is overwritten and its old content returned.",
    input: z
      .object({
        journalUuid: uuid.optional(),
        name: z.string().optional().describe("Title for a new journal"),
        pages: z
          .array(
            z.object({
              name: z.string(),
              content: z.string().describe("HTML. Link documents with @UUID[Actor.abc123]{Name}"),
            }),
          )
          .min(1),
      })
      .refine((v) => v.journalUuid || v.name, "Give journalUuid to add to a journal, or name to create one"),
    annotations: overwrite,
  },
  send_chat: {
    description: "Post to the game chat, where other players will see it. Set whisperTo to keep it private.",
    input: z.object({
      content: z.string().describe("Text or HTML"),
      style: z.enum(["ooc", "ic", "emote"]).default("ooc"),
      actorUuid: uuid.optional().describe("Speak as this actor; the user must own it"),
      whisperTo: z.array(z.string()).default([]).describe("User names"),
    }),
    annotations: add,
  },
  roll_dice: {
    description:
      'Roll dice into the game chat with Foundry\'s own dice, visible to the table. Never reroll without the user asking. In Savage Worlds a Wild Card\'s d8 trait roll is "{1d8x,1d6x}kh".',
    input: z.object({
      formula: z.string(),
      flavor: z.string().default("").describe("What the roll is for"),
      actorUuid: uuid.optional().describe("Resolve @paths in the formula from this actor, and roll as them"),
      visibility,
    }),
    annotations: add,
  },
  roll_trait: {
    description:
      "Savage Worlds only: roll a skill or attribute from the character sheet into chat, visible to the table. The game adds wounds, statuses, encumbrance and gear itself, and for a weapon also range, cover and its target's modifiers, using the marked target (see target_tokens). Uses ammunition if the game tracks it. Never reroll without the user asking.",
    input: z.object({
      actorUuid: uuid,
      trait: z.string().optional().describe('Skill or attribute, e.g. "Notice" or "Vigor". Defaults to the weapon\'s skill'),
      weaponUuid: uuid.optional().describe("Attack with this weapon"),
      unskilled: z.boolean().default(false).describe("Try a skill the character lacks, at d4-2"),
      ...rollOptions,
    }),
    annotations: add,
  },
  roll_damage: {
    description: "Savage Worlds only: roll a weapon's or power's damage into chat, visible to the table. Set raise if the attack hit with a raise. Follow with apply_damage if the user owns the target.",
    input: z.object({ itemUuid: uuid, raise: z.boolean().default(false), ...rollOptions }),
    annotations: add,
  },
  apply_damage: {
    description:
      "Savage Worlds only: compare damage with a target's toughness and armour, then set Shaken and wounds, or take it out of the fight, and announce it in chat. If a character who has a benny would be wounded, nothing changes until you ask the user whether to soak and call again with `soak`. Only for actors the user owns, and not for vehicles.",
    input: z.object({
      targetUuid: uuid.describe("The token hit, or its actor"),
      damage: z.number().int().min(0).describe("Total from roll_damage"),
      ap: z.number().int().min(0).default(0).describe("Armour piercing from roll_damage"),
      soak: z.enum(["no", "benny", "gm_benny"]).optional().describe("Spend a benny on a Vigor roll to avoid wounds: the character's own, or the GM's"),
    }),
    annotations: overwrite,
  },
  reload_weapon: {
    description:
      "Savage Worlds only: reload a weapon the way its sheet button does, using up spare ammunition or power points if the game counts those. Needs the Ammo Management setting. Only when the user asks.",
    input: z.object({ weaponUuid: uuid }),
    annotations: overwrite,
  },
  spend_benny: {
    description:
      "Savage Worlds only: spend one of the character's bennies, announced in chat. Only when the user asks. To reroll with a benny the user clicks the reroll button on the chat card, which spends it.",
    input: z.object({ actorUuid: uuid }),
    annotations: overwrite,
  },
  roll_check: {
    description:
      "D&D 5e and Pathfinder 2e only: roll a skill, ability, tool, perception or saving throw from the sheet into chat, visible to the table. A death save updates the sheet in D&D; in Pathfinder it is the recovery check. D&D does not count conditions such as poisoned or restrained by itself, so set rollTwice when one applies. Never reroll without the user asking.",
    input: z.object({
      actorUuid: uuid,
      kind: z.enum(["check", "save", "death_save"]).default("check"),
      check: z.string().optional().describe('e.g. "Stealth", "dex", "Warfare Lore", or "Fortitude" for a save. Not needed for a death save'),
      dc: z.number().int().optional().describe("Number to reach, if known, to learn the outcome"),
      ...d20Options,
    }),
    annotations: add,
    feature: "d20-rules",
  },
  roll_attack: {
    description:
      "D&D 5e and Pathfinder 2e only: make an attack roll from the sheet into chat, visible to the table, against the marked target (see target_tokens). Uses up ammunition. For a spell, cast it first with cast_spell. D&D does not count range, cover or conditions such as prone by itself, so set rollTwice or a modifier when one applies. Never reroll without the user asking.",
    input: z.object({
      ...attackBy,
      attackNumber: z.number().int().min(1).max(3).default(1).describe("Pathfinder: which attack this turn, for the multiple attack penalty"),
      ...d20Options,
    }),
    annotations: add,
    feature: "d20-rules",
  },
  roll_attack_damage: {
    description:
      "D&D 5e and Pathfinder 2e only: roll the damage or healing of a weapon, spell or feature into chat, visible to the table. Uses nothing up, so cast a spell first with cast_spell. A spell that only calls for a save is answered with its DC. Set critical after a critical hit. Follow with apply_rolled_damage if the user owns the target.",
    input: z.object({
      ...attackBy,
      critical: z.boolean().default(false),
      level: level.describe("Spells: the level or rank it was cast at, as cast_spell reported. Defaults to the spell's own"),
      damageType: z.string().optional().describe('D&D: for a spell or weapon with a choice, such as Chromatic Orb, e.g. "cold"'),
      visibility,
    }),
    annotations: add,
    feature: "d20-rules",
  },
  cast_spell: {
    description:
      "D&D 5e and Pathfinder 2e only: cast a spell from the sheet into chat, visible to the table. Uses up the slot, focus points or daily use, starts concentration in D&D, which ends any earlier one, and returns the save DC and the effects the spell can put on someone. Then, as the spell needs, use roll_attack, roll_attack_damage at the same level, or apply_spell_effect. Areas and summoned creatures are not placed. Only when the user asks.",
    input: z.object({
      actorUuid: uuid.describe("Who casts; for a creature's token, its actorUuid from list_tokens"),
      spell: z.string().describe("Name or id of the spell on their sheet"),
      level: level.describe("Slot level or rank, to cast it stronger than usual. Defaults to the spell's own"),
      usage: z.string().optional().describe("Version of the spell, if it has several"),
      visibility,
    }),
    annotations: overwrite,
    feature: "d20-rules",
  },
  apply_spell_effect: {
    description:
      "D&D 5e and Pathfinder 2e only: put a cast spell's effect, such as Bless, on a creature. If the spell allows a save, only on those who failed it. Call once per target, only for actors the user owns.",
    input: z.object({
      targetUuid: uuid.describe("The token affected, or its actor"),
      messageUuid: uuid.describe("messageUuid from cast_spell"),
      effect: z.string().optional().describe("Which one, if cast_spell listed several"),
    }),
    annotations: overwrite,
    feature: "d20-rules",
  },
  apply_rolled_damage: {
    description:
      "D&D 5e and Pathfinder 2e only: apply a damage or healing roll to a token. The game counts resistances, weaknesses, immunities and temporary hit points. Call once per target, only for actors the user owns.",
    input: z.object({
      targetUuid: uuid.describe("The token hit, or its actor"),
      messageUuid: uuid.describe("messageUuid from roll_attack_damage, or the uuid of a damage roll in recent_chat"),
      portion: z.enum(["half", "full", "double"]).default("full").describe('"half" for a successful save against half damage'),
      healing: z.boolean().optional().describe("Only for Pathfinder rolls that can either harm or heal"),
    }),
    annotations: overwrite,
    feature: "d20-rules",
  },
  set_status: {
    description: "Turn a status such as prone, shaken or stunned on or off for an actor the user owns. An unknown status is answered with the list this game has. \"dead\" takes someone out of a fight in most systems.",
    input: z.object({
      actorUuid: uuid,
      status: z.string().describe("Status id"),
      active: z.boolean(),
      value: z.number().int().min(1).max(10).optional().describe("Pathfinder: for a condition that has one, e.g. 2 for frightened 2"),
    }),
    annotations: overwrite,
  },
  search_settings: {
    description:
      "Find game settings the user could change in Foundry's settings window, with current values and choices, e.g. \"ammo\". World settings are listed only for users allowed to change them.",
    input: z.object({
      query: z.string().default("").describe("Part of the id, name or explanation; empty lists everything"),
      limit: z.number().int().min(1).max(200).default(30),
    }),
    annotations: read,
  },
  update_setting: {
    description:
      'Change one setting found with search_settings. Scope "world" changes the game for everyone, so only when the user asks. If needsReload comes back, it takes effect after the tab is refreshed.',
    input: z.object({ id: z.string().describe('e.g. "swade.ammoManagement"'), value: z.union([z.boolean(), z.number(), z.string()]) }),
    annotations: overwrite,
  },
  create_scene: {
    description:
      "Create a plain, open battle map with a square grid and show it to the user. Usually GM only. For a map with artwork use import_map if you have it; otherwise the user makes the scene in Foundry.",
    input: z.object({
      name: z.string().min(1),
      columns: z.number().int().min(5).max(100).default(24),
      rows: z.number().int().min(5).max(100).default(16),
      activate: z.boolean().default(false).describe("Also move every player to it. Only when the user asks"),
    }),
    annotations: add,
  },
  import_map: {
    description:
      "Make a battle map from a Universal VTT file on the user's computer (Dungeondraft, DungeonFog and others), with its artwork, walls, doors and lights, and show it to the user. Uploads the artwork to their Foundry server. Uses the game's Universal Battlemap Importer module. Can take a minute.",
    input: z.object({
      path: z.string().describe("Full path of a .dd2vtt, .df2vtt or .uvtt file"),
      name: z.string().min(1).optional().describe("Scene name; the file's name if left out"),
      activate: z.boolean().default(false).describe("Also move every player to it. Only when the user asks"),
    }),
    annotations: add,
    feature: "map-import",
    timeoutMs: 180_000,
  },
  place_tokens: {
    description: "Put actors on the scene being viewed, by grid square counted from 0 at the top left. Place the same actor several times for a group of extras. An actor from a compendium is copied into the world first, unless a copy is already there.",
    input: z.object({
      tokens: z
        .array(
          z.object({
            actorUuid: uuid,
            column: z.number().int().min(0),
            row: z.number().int().min(0),
            hidden: z.boolean().default(false).describe("Players cannot see it, e.g. for an ambush"),
          }),
        )
        .min(1)
        .max(50),
    }),
    annotations: add,
  },
  target_tokens: {
    description: "Mark tokens as the user's targets, replacing the current ones; an empty list clears them. Attack rolls count the target's range, cover and defences.",
    input: z.object({ tokenUuids: z.array(uuid).max(50) }),
    annotations: add,
  },
  start_combat: {
    description:
      "GM only. Add tokens to the current fight, or to a new one, roll their initiative (action cards in Savage Worlds) and begin. Anyone in waitingForInitiative picks a card in a Foundry window first; then use advance_combat.",
    input: z.object({
      tokenUuids: z.array(uuid).min(1).max(50).describe("From place_tokens or list_tokens"),
      begin: z.boolean().default(true).describe("False to set up and roll initiative without starting round 1"),
    }),
    annotations: add,
  },
  advance_combat: {
    description:
      "Go to the next turn or round, or begin a fight that is only set up. New rounds get new action cards in Savage Worlds. A player can only end their own turn. \"end\" deletes the fight for everyone, so only when the user asks.",
    input: z.object({ action: z.enum(["next_turn", "next_round", "end"]) }),
    annotations: overwrite,
  },
  get_combat: {
    description: "See the fight as the combat tracker shows it: round, turn order, initiative (and action cards), who is up, on hold or defeated.",
    input: z.object({}),
    annotations: read,
  },
  list_dialogs: {
    description:
      "See the pop-up windows open in the user's tab that want an answer: their text, fields and buttons. Also gives the result of an earlier call that a window held up.",
    input: z.object({}),
    annotations: read,
  },
  answer_dialog: {
    description:
      "Fill in a pop-up window and press one of its buttons, or close it. Answer windows your own calls opened as the user's request implies. Ask the user first if the choice is theirs, if it deletes something, or if you did not open the window. Effects cannot always be undone.",
    input: z.object({
      window: z.string().optional().describe("From list_dialogs; may be left out when only one is open"),
      fields: z
        .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]))
        .default({})
        .describe('New values by field label, e.g. {"Situational Bonus": "1d4"}. Fields left out keep their value'),
      button: z.string().optional().describe("Label of the button to press"),
      close: z.boolean().default(false).describe("Close the window without answering, which usually cancels"),
    }),
    annotations: overwrite,
  },
  recent_chat: {
    description: "Read recent chat messages the user can see, oldest first.",
    input: z.object({ limit: z.number().int().min(1).max(100).default(20) }),
    annotations: read,
  },
  list_tokens: {
    description: "List tokens on the scene being viewed that the user can currently see, with grid positions and who is defeated. The user's own also show their actor, statuses and resources such as wounds or hit points.",
    input: z.object({
      distanceFrom: uuid.optional().describe("A listed token to measure the distance to every other from, e.g. whoever is about to shoot"),
    }),
    annotations: read,
  },
  move_token: {
    description: "Move a token the user owns by a number of grid squares. Refuses to pass through walls or move while the game is paused.",
    input: z.object({
      tokenUuid: uuid,
      right: z.number().int().default(0).describe("Squares right; negative is left"),
      down: z.number().int().default(0).describe("Squares down; negative is up"),
    }),
    annotations: overwrite,
  },
} as const satisfies Record<string, ToolSpec>;

export type ToolName = keyof typeof tools;
export type ToolInput<N extends ToolName> = z.output<(typeof tools)[N]["input"]>;
/** What the server adds to a call before it goes to the browser, which cannot read the user's files. */
type Added = { import_map: { map: MapFile } };
export type ToolHandlers = {
  [N in ToolName]: (args: ToolInput<N> & (N extends keyof Added ? Added[N] : unknown)) => unknown;
};
