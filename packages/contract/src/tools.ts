import { z } from "zod";
import type { MapFile } from "./map-file.ts";
import type { MediaFile } from "./media-file.ts";

const uuid = z.string().describe('Foundry UUID, e.g. "Actor.abc123" or "Actor.abc123.Item.def456"');
const offset = z.number().int().min(0).default(0).describe("For the next page, the nextOffset of the last one");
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

/** What only some games or users have. A tool that names one is offered only while the connected game reports it. */
export type Feature =
  | "map-import"
  | "d20-rules"
  | "savage-worlds"
  | "use-items"
  | "level-up"
  | "game-master"
  | "create-scenes"
  | "place-tokens"
  | "browse-files"
  | "file-upload";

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
      "Find actors, items, journals, roll tables, macros, scenes, playlists or folders in the world that the user can see. Returns UUIDs for the other tools.",
    input: z.object({
      documentName: z.enum(["Actor", "Item", "JournalEntry", "RollTable", "Macro", "Scene", "Playlist", "Folder"]),
      query: z.string().default("").describe("Words from the name, in any order; empty lists everything"),
      type: z.string().optional().describe('Subtype, e.g. "character" or "edge"'),
      ownedOnly: z.boolean().default(false),
      offset,
      limit: z.number().int().min(1).max(200).default(50),
    }),
    annotations: read,
  },
  get_character: {
    description:
      "Read a character's or creature's sheet at a glance, with the numbers that count in play: health, statuses, defences, skills, attacks, spells and slots, gear. Use this before get_document, which has the raw data for edits. In Savage Worlds, D&D 5e and Pathfinder 2e; other systems get a list of what is on the sheet.",
    input: z.object({ actorUuid: uuid.optional().describe("Leave out for the user's own character; for a token, its actorUuid from list_tokens") }),
    annotations: read,
  },
  get_document: {
    description:
      "Read a document's data. Embedded collections (an actor's items, a journal's pages) come back as a uuid/name/type list unless named in `expand`. Use `paths` to read only part of a large document. `data` is what is saved; `calculated` lists what the game works out differently under `system`, such as toughness, and is what counts in play.",
    input: z.object({
      uuid,
      paths: z.array(z.string()).optional().describe('Dot paths to return, e.g. ["system.attributes", "name"]'),
      expand: z.array(z.string()).default([]).describe('Embedded collections to return in full, e.g. ["items"] or ["pages"]'),
      offset: offset.describe("With one path to a long text or list: where to start, to go on from where an answer was cut short"),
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
      "Put back the most recent create, edit, delete, compendium add, journal write, or change to a setting, user, playlist, macro bar or module made with these tools; call again to go further back. Refuses if someone changed the same thing since. Chat, rolls, bennies, statuses, token moves and combat turns cannot be undone. Forgotten when the tab reloads.",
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
      "Search visible compendium packs for edges, hindrances, gear, powers or rules. Matches the words of a name in any order, best match first; set inText to match descriptions and rules text too. When nothing matches, `didYouMean` lists similar names. Look up several things in one call with a list of names. D&D entries can exist for both the 2014 and 2024 rules, which `rules` tells apart. Read a hit with get_document.",
    input: z.object({
      query: z
        .union([z.string(), z.array(z.string().min(1)).min(1).max(20)])
        .default("")
        .describe('One name, or a list such as ["Fire Bolt", "Mage Armor"], answered one by one in `searches`'),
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
      offset,
      limit: z.number().int().min(1).max(200).optional().describe("Default 50, or 10 for each of several names"),
    }),
    annotations: read,
  },
  add_from_compendium: {
    description:
      "Copy items from compendiums (or the world's item list) onto an actor. The normal way to build a character. A spell goes under the class or spellcasting entry it fits; if that isn't clear, the answer lists the choices, so there is no need to look beforehand. In D&D 5e, take a class with level_up instead, which also gives what its level brings.",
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
      "Savage Worlds only: roll a skill or attribute from the character sheet into chat, visible to the table. The game adds wounds, statuses, encumbrance and gear itself, and for a weapon or power also range, cover and its target's modifiers, using the marked target (see target_tokens). Uses ammunition if the game tracks it, and takes a power's points off the sheet. Never reroll without the user asking.",
    input: z.object({
      actorUuid: uuid,
      trait: z.string().optional().describe('Skill or attribute, e.g. "Notice" or "Vigor". Defaults to the skill of the weapon or power'),
      weaponUuid: uuid.optional().describe("Attack with this weapon"),
      powerUuid: uuid.optional().describe("Cast this power. If it does not name its skill, give the arcane skill as `trait`"),
      powerPoints: z.number().int().min(0).optional().describe("All the points the casting costs, with modifiers and extra recipients. Defaults to the power's own cost"),
      unskilled: z.boolean().default(false).describe("Try a skill the character lacks, at d4-2"),
      ...rollOptions,
    }),
    annotations: add,
    feature: "savage-worlds",
  },
  roll_damage: {
    description: "Savage Worlds only: roll a weapon's or power's damage into chat, visible to the table. Set raise if the attack hit with a raise. Follow with apply_damage if the user owns the target.",
    input: z.object({ itemUuid: uuid, raise: z.boolean().default(false), ...rollOptions }),
    annotations: add,
    feature: "savage-worlds",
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
    feature: "savage-worlds",
  },
  reload_weapon: {
    description:
      "Savage Worlds only: reload a weapon the way its sheet button does, using up spare ammunition or power points if the game counts those. Needs the Ammo Management setting. Only when the user asks.",
    input: z.object({ weaponUuid: uuid }),
    annotations: overwrite,
    feature: "savage-worlds",
  },
  spend_benny: {
    description:
      "Savage Worlds only: spend one of the character's bennies, announced in chat. Only when the user asks. To reroll with a benny the user clicks the reroll button on the chat card, which spends it.",
    input: z.object({ actorUuid: uuid }),
    annotations: overwrite,
    feature: "savage-worlds",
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
  use_item: {
    description:
      "Savage Worlds, D&D 5e and Pathfinder 2e only: use a potion or other consumable from the sheet, or in D&D any item with uses, announced in chat. Takes one use or one of the stack, and rolls the healing or damage it has. Nobody is healed or hurt yet: follow with apply_rolled_damage on whoever drank it or was hit, apply_spell_effect if it lists effects, or do what its description says. For weapons use roll_attack; for something thrown that needs an attack roll, roll that and its damage first. Only when the user asks.",
    input: z.object({
      actorUuid: uuid.describe("Who has the item"),
      item: z.string().describe("Name or id of the item on their sheet"),
      usage: z.string().optional().describe("D&D: which way to use it, if it has several"),
    }),
    annotations: overwrite,
    feature: "use-items",
  },
  level_up: {
    description:
      "D&D 5e and Pathfinder 2e only: raise a character by one level, by the game's own rules, with its hit points, features, feats and other choices. In D&D that is in a class they have or a new one, be it their first or a multiclass. In Pathfinder, a character needs a class first, and multiclasses with a dedication feat. Call it straight away with what you know: if something has to be chosen, such as a subclass, nothing changes and the answer lists every open choice with its options. Then call again with `choices`. Choose only what the user left to you, and ask them about the rest.",
    input: z.object({
      actorUuid: uuid,
      class: z
        .string()
        .optional()
        .describe('Name of a class on the sheet, or in D&D of a new one to take, or its compendium UUID. Leave out for a character with one class'),
      hitPoints: z
        .enum(["average", "roll"])
        .optional()
        .describe('D&D only. Defaults to the average. "roll" is visible to the table. A character\'s very first level always gives the maximum'),
      choices: z
        .record(z.string(), z.array(z.string()))
        .default({})
        .describe('By the names the answer gave, e.g. {"Fighter: Subclass": ["Champion"], "Fighter: Ability Score Improvement": ["Strength", "Strength"]} or {"Class feat": ["Sudden Charge"]}. Options go by name or UUID'),
    }),
    annotations: overwrite,
    feature: "level-up",
    timeoutMs: 60_000,
  },
  apply_spell_effect: {
    description:
      "D&D 5e and Pathfinder 2e only: put the effect of a cast spell or used item, such as Bless, on a creature. If the spell allows a save, only on those who failed it. Call once per target, only for actors the user owns.",
    input: z.object({
      targetUuid: uuid.describe("The token affected, or its actor"),
      messageUuid: uuid.describe("messageUuid from cast_spell or use_item"),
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
    feature: "create-scenes",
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
    feature: "place-tokens",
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
    feature: "game-master",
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
  list_users: {
    description:
      "List the people in this game: role, colour, assigned character and who is online. Their ids are the keys of a document's `ownership`, where 2 is Observer and 3 is Owner.",
    input: z.object({}),
    annotations: read,
  },
  save_user: {
    description:
      "Change a user's name, role, colour, pronouns or assigned character, or add a new user when `user` is left out. GMs can do this for others; players only for themselves, without name and role. Assigning a character as GM also makes the user its owner. Confirm with the user before adding someone or changing a role. For passwords use open_password_window.",
    input: z.object({
      user: z.string().optional().describe("Name or id of the user to change"),
      name: z.string().min(1).optional(),
      role: z.enum(["none", "player", "trusted", "assistant", "gamemaster"]).optional().describe('"none" locks them out'),
      color: z.string().regex(/^#[0-9a-f]{6}$/i, "Use a colour like #3366cc").optional(),
      pronouns: z.string().max(40).optional(),
      characterUuid: uuid.nullable().optional().describe("Actor to assign; null releases the current one"),
    }),
    annotations: overwrite,
  },
  open_password_window: {
    description:
      "Open Foundry's window for a user in the user's own tab, where they type or wipe the password themselves, or press Generate for a random one that only they see. Passwords never go through this conversation: do not ask for one, suggest one, or accept one here.",
    input: z.object({ user: z.string().describe("Name or id") }),
    annotations: add,
  },
  list_modules: {
    description: "List the add-on modules installed on the Foundry server, and which are on in this world. Installing new ones is only possible on Foundry's setup screen.",
    input: z.object({ query: z.string().default(""), activeOnly: z.boolean().default(false) }),
    annotations: read,
  },
  set_modules: {
    description:
      "Turn installed modules on or off for this world. Modules they need are turned on too. Takes effect after reload_game, which interrupts everyone, so ask the user when to do that.",
    input: z.object({
      enable: z.array(z.string()).default([]).describe("Module ids or exact titles"),
      disable: z.array(z.string()).default([]),
    }),
    annotations: overwrite,
    feature: "game-master",
  },
  reload_game: {
    description:
      "Reload the Foundry page, as needed after changing modules and some settings. The connection comes back by itself after some seconds. Earlier changes can no longer be undone, and unsaved text in open windows is lost, so ask first.",
    input: z.object({ everyone: z.boolean().default(false).describe("Reload every player's page too. Needed after changing modules; GM only") }),
    annotations: overwrite,
  },
  get_hotbar: {
    description: "See what is on the macro bar at the bottom of the screen: slots 1 to 50, ten to a page.",
    input: z.object({ user: z.string().optional().describe("Name or id of another user; GM only") }),
    annotations: read,
  },
  set_hotbar: {
    description:
      "Fill, move or clear slots of the macro bar. A macro goes in as it is; an item becomes a button that uses it, and an actor, journal or roll table one that opens or rolls it. To move a button, set the new slot and clear the old one.",
    input: z.object({
      user: z.string().optional().describe("Name or id of another user, who can only be given macros; GM only"),
      slots: z
        .array(z.object({ slot: z.number().int().min(1).max(50), uuid: uuid.nullable().describe("null clears the slot") }))
        .min(1)
        .max(50),
    }),
    annotations: overwrite,
  },
  browse_files: {
    description:
      "List folders and media files in Foundry's storage, to use in sounds, portraits, tokens and scenes. Foundry itself offers no way to move, rename or delete files.",
    input: z.object({
      folder: z.string().default("").describe('e.g. "worlds/my-world/audio"; empty lists the top'),
      kind: z.enum(["audio", "image", "video"]).optional(),
      query: z.string().default("").describe("Part of the file name"),
      limit: z.number().int().min(1).max(500).default(100),
    }),
    annotations: read,
    feature: "browse-files",
  },
  upload_files: {
    description:
      "Copy audio, image or video files from the user's computer to Foundry's storage, up to 90 MB each. Only files the user asked for. Missing folders are created (GM only) and nothing is overwritten: a taken name gets a number. Files cannot be deleted from here. Returns the paths for save_playlist, or for `img` and other fields in update_document. For audio from a website, first save it as an mp3 or ogg with a tool the user has, such as yt-dlp.",
    input: z.object({
      paths: z.array(z.string()).min(1).max(50).describe("Full paths on the user's computer"),
      folder: z.string().optional().describe('Folder in Foundry, e.g. "worlds/my-world/audio/tavern". Left out, this world\'s folder for that kind of file'),
    }),
    annotations: add,
    feature: "file-upload",
    timeoutMs: 180_000,
  },
  list_playlists: {
    description: "List playlists with their sounds, volumes and what is playing now. Players only see what is playing, unless they own the playlist.",
    input: z.object({ query: z.string().default("").describe("Part of a playlist or sound name") }),
    annotations: read,
  },
  save_playlist: {
    description:
      "Make a playlist, or change one: its name, how it plays, and its sounds. A sound whose name is already in the playlist is changed, any other is added; remove one with delete_document.",
    input: z.object({
      playlistUuid: uuid.optional().describe("Leave out to make a new playlist"),
      name: z.string().min(1).optional().describe("Required for a new playlist"),
      mode: z
        .enum(["in_order", "shuffle", "all_at_once", "soundboard"])
        .optional()
        .describe("soundboard plays only the sounds picked by hand. New playlists play in_order, as listed in `sounds`"),
      sounds: z
        .array(
          z.object({
            name: z.string().min(1).optional().describe("Left out, taken from the file's name"),
            path: z.string().optional().describe("From browse_files or upload_files, or a web address of an audio file. Required for a new sound"),
            volume: z.number().min(0).max(100).optional().describe("Slider position in percent; new sounds get 50"),
            repeat: z.boolean().optional(),
          }),
        )
        .max(200)
        .default([]),
    }),
    annotations: overwrite,
  },
  play_sound: {
    description: "Play, pause or stop a playlist or one of its sounds, or skip to another track. Everyone at the table hears it, so only when the user asks.",
    input: z.object({
      uuid: uuid.optional().describe("A playlist or sound from list_playlists; leave out to pause or stop everything"),
      action: z.enum(["play", "pause", "stop", "next", "previous"]),
    }),
    annotations: overwrite,
  },
  show_scene: {
    description: "Open an existing scene for the user, and for the players too if they ask. Find it with search_documents.",
    input: z.object({ sceneUuid: uuid, activate: z.boolean().default(false).describe("Also move every player to it. Only when the user asks") }),
    annotations: overwrite,
    feature: "game-master",
  },
  show_to_players: {
    description: "Pop up a journal, one of its pages, or a picture on the players' screens. It cannot be taken back, so only when the user asks.",
    input: z.object({
      journalUuid: uuid.optional().describe("A journal or a page of one"),
      image: z.string().optional().describe("Path of a picture from browse_files or a document's img, in place of a journal"),
      users: z.array(z.string()).default([]).describe("Names or ids; empty means everyone"),
      evenWithoutPermission: z.boolean().default(false).describe("Show a journal also to players who may not open it. Say so to the user first"),
    }),
    annotations: overwrite,
    feature: "game-master",
  },
  pause_game: {
    description: "Pause the game for everyone, or carry on.",
    input: z.object({ paused: z.boolean() }),
    annotations: overwrite,
    feature: "game-master",
  },
  roll_table: {
    description: "Roll on a roll table and post the result to chat, for random encounters, loot and the like. Find tables with search_documents or search_compendiums.",
    input: z.object({ tableUuid: uuid, visibility }),
    annotations: add,
  },
} as const satisfies Record<string, ToolSpec>;

export type ToolName = keyof typeof tools;
export type ToolInput<N extends ToolName> = z.output<(typeof tools)[N]["input"]>;
/** What the server adds to a call before it goes to the browser, which cannot read the user's files. */
type Added = { import_map: { map: MapFile }; upload_files: { file: MediaFile } };
export type ToolHandlers = {
  [N in ToolName]: (args: ToolInput<N> & (N extends keyof Added ? Added[N] : unknown)) => unknown;
};
