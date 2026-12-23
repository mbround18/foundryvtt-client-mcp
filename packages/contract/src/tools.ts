import { z } from "zod";

const uuid = z.string().describe('Foundry UUID, e.g. "Actor.abc123" or "Actor.abc123.Item.def456"');
const data = z.record(z.string(), z.unknown());

const read = { readOnlyHint: true, openWorldHint: false };
const add = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const overwrite = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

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
      "Read a document's data. Embedded collections (an actor's items, a journal's pages) come back as a uuid/name/type list unless named in `expand`. Use `paths` to read only part of a large document.",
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
      "Change fields on a document. Unmentioned fields stay as they are, but arrays are replaced whole. Returns the previous values of the changed fields, so passing `before` back undoes the edit.",
    input: z.object({
      uuid,
      changes: data.describe('Dot paths or nested objects, e.g. {"system.attributes.agility.die.sides": 8}'),
    }),
    annotations: overwrite,
  },
  delete_document: {
    description: "Permanently delete a document. Confirm with the user first. Returns its full data so it can be recreated.",
    input: z.object({ uuid }),
    annotations: overwrite,
  },
  list_compendiums: {
    description: "List the compendium packs the user can see (rulebooks, modules, world packs).",
    input: z.object({ documentName: z.string().optional().describe('e.g. "Item" or "JournalEntry"') }),
    annotations: read,
  },
  search_compendiums: {
    description: "Search visible compendium packs by name: edges, hindrances, gear, powers, rules text. Read a hit with get_document.",
    input: z.object({
      query: z.string().default(""),
      documentName: z.string().default("Item"),
      type: z.string().optional().describe('Subtype, e.g. "edge", "skill", "weapon"'),
      pack: z.string().optional().describe("Limit to one pack id from list_compendiums"),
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
      visibility: z.enum(["public", "gm", "blind", "self"]).default("public"),
    }),
    annotations: add,
  },
  recent_chat: {
    description: "Read recent chat messages the user can see, oldest first.",
    input: z.object({ limit: z.number().int().min(1).max(100).default(20) }),
    annotations: read,
  },
  list_tokens: {
    description: "List tokens on the scene being viewed that the user can currently see, with grid positions.",
    input: z.object({}),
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
} as const;

export type ToolName = keyof typeof tools;
export type ToolInput<N extends ToolName> = z.output<(typeof tools)[N]["input"]>;
export type ToolHandlers = { [N in ToolName]: (args: ToolInput<N>) => unknown };
