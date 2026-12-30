// @vitest-environment happy-dom
import { beforeEach, expect, test, vi } from "vitest";
import { tools, type ToolName } from "@foundryvtt-client-mcp/contract";
import { runTool, type History } from "./index.ts";

const LEVELS: Record<string, number> = { NONE: 0, LIMITED: 1, OBSERVER: 2, OWNER: 3 };
const SECRET = '<p>Known</p><section class="secret" id="s">the duke did it</section>';

function doc(documentName: string, id: string, level: number, source: any = {}, extra: any = {}) {
  const d: any = {
    documentName,
    id,
    uuid: `${documentName}.${id}`,
    source: { name: id, ...source },
    get name() { return d.source.name; },
    get type() { return d.source.type; },
    isOwner: level === 3,
    testUserPermission: (_u: unknown, l: string) => level >= LEVELS[l]!,
    toObject: () => structuredClone(d.source),
    update: vi.fn(async (changes: any) => {
      for (const [path, value] of Object.entries(changes)) {
        const keys = path.split(".");
        const last = keys.pop()!;
        const at = keys.reduce((o: any, k) => (o[k] ??= {}), d.source);
        if (last.startsWith("-=")) delete at[last.slice(2)];
        else at[last] = value;
      }
    }),
    delete: vi.fn(async () => d),
    ...extra,
  };
  return d;
}

let env: any;
let docs: any[];
let history: History;
const call = (tool: ToolName, args: any = {}) => runTool(env, tool, tools[tool].input.parse(args), history);

beforeEach(() => {
  history = [];
  const sword = doc("Item", "sword", 2, { type: "weapon" }, { pack: "core.gear" });
  const relic = doc("Item", "relic", 2, { type: "gear" }, { pack: "gm.secrets" });
  const edge = doc("Item", "quick", 3, { type: "edge" });
  const hero = doc("Actor", "hero", 3, { type: "character", system: { agility: 6, bio: SECRET }, items: [] }, {
    collections: { items: [edge] },
    createEmbeddedDocuments: vi.fn(async (_n: string, data: any[]) => data.map((x, i) => doc("Item", `new${i}`, 3, x))),
    getRollData: () => ({ agility: 6 }),
  });
  const npc = doc("Actor", "npc", 2, { type: "npc", system: { bio: SECRET } });
  const villain = doc("Actor", "villain", 0, { type: "npc" });
  const scene = doc("Scene", "map", 2);
  docs = [sword, relic, edge, hero, npc, villain, scene];

  const packs = [
    { collection: "core.gear", title: "Gear", documentName: "Item", visible: true, index: [], getIndex: async () => [sword] },
    { collection: "gm.secrets", title: "Secrets", documentName: "Item", visible: false, index: [], getIndex: async () => [relic] },
  ];
  const user = { name: "Mo", id: "u1", isGM: false, character: hero };
  const ChatMessage = { getSpeaker: vi.fn((s: any) => ({ alias: s.actor?.name ?? "Mo" })), create: vi.fn(async (d: any) => d) };
  env = {
    game: {
      ready: true,
      paused: false,
      user,
      users: [user, { name: "GM", id: "gm" }],
      collections: new Map([["Actor", [hero, npc, villain]]]),
      packs: Object.assign(packs, { get: (id: string) => packs.find((p) => p.collection === id) }),
      items: { fromCompendium: (i: any) => ({ ...i.toObject(), copied: true }) },
      model: { Item: { base: {}, edge: { rank: 0 } } },
      messages: { contents: [] },
    },
    foundry: { utils: { fromUuid: async (u: string) => docs.find((d) => d.uuid === u) ?? null }, dice: {} },
    CONFIG: {
      ChatMessage: { documentClass: ChatMessage },
      JournalEntry: { documentClass: { canUserCreate: () => false } },
      Item: { dataModels: {} },
      specialStatusEffects: { DEFEATED: "dead" },
    },
    CONST: {
      JOURNAL_ENTRY_PAGE_FORMATS: { HTML: 1 },
      CHAT_MESSAGE_STYLES: { OTHER: 0, OOC: 1, IC: 2, EMOTE: 3 },
      TOKEN_DISPLAY_MODES: { NONE: 0, HOVER: 30, ALWAYS: 50 },
    },
    canvas: { ready: true },
  };
});

test("search leaves out documents the user cannot see", async () => {
  const { results } = await call("search_documents", { documentName: "Actor" }) as any;
  expect(results.map((r: any) => r.name)).toEqual(["hero", "npc"]);
  expect(await call("search_documents", { documentName: "Actor", query: "heros" })).toMatchObject({ total: 0, didYouMean: [{ name: "hero" }] });
  expect(await call("search_documents", { documentName: "Actor", query: "vilain" })).toEqual({ total: 0, results: [] });
});

test("hidden documents, scenes and hidden packs read as missing", async () => {
  for (const uuid of ["Actor.villain", "Actor.missing", "Scene.map", "Item.relic"]) {
    await expect(call("get_document", { uuid })).rejects.toThrow("does not exist, or this user cannot see it");
  }
});

test("secret blocks are stripped unless the user owns the document", async () => {
  expect(await call("get_document", { uuid: "Actor.npc", paths: ["system.bio"] })).toMatchObject({
    data: { "system.bio": "<p>Known</p>" },
  });
  expect(await call("get_document", { uuid: "Actor.hero" })).toMatchObject({ data: { system: { bio: SECRET } } });
});

test("a long text or list can be read on from where it stopped, still without secrets", async () => {
  const npc = docs.find((d) => d.id === "npc");
  npc.source.system = { bio: `0123456789${SECRET}`, tags: ["a", "b", "c"] };
  const from = async (path: string, offset: number) =>
    ((await call("get_document", { uuid: "Actor.npc", paths: [path], offset })) as any).data[path];
  const whole = await from("system.bio", 0);
  expect(await from("system.bio", 4)).toBe(whole.slice(4));
  expect(await from("system.tags", 2)).toEqual(["c"]);
  await expect(call("get_document", { uuid: "Actor.npc", offset: 4 })).rejects.toThrow("exactly one path");
});

test("values the game works out are listed beside the saved ones, without leaking", async () => {
  const [hero, npc] = ["hero", "npc"].map((id) => docs.find((d) => d.id === id));
  hero.system = { agility: 6, bio: SECRET, toughness: { value: 7 }, tags: new Set(["a"]), parent: hero, _x: 1 };
  hero.system.self = hero.system;
  expect(await call("get_document", { uuid: "Actor.hero" })).toMatchObject({ calculated: { "system.toughness.value": 7 } });
  expect(((await call("get_document", { uuid: "Actor.hero" })) as any).calculated).toEqual({ "system.toughness.value": 7 });
  expect(await call("get_document", { uuid: "Actor.hero", paths: ["system.toughness"] })).toMatchObject({ calculated: { "system.toughness.value": 7 } });
  expect(await call("get_document", { uuid: "Actor.hero", paths: ["system.parent.name", "system.agility", "name"] })).not.toHaveProperty("calculated.system");

  npc.system = { bio: SECRET, notes: SECRET };
  expect(((await call("get_document", { uuid: "Actor.npc" })) as any).calculated).toEqual({ "system.notes": "<p>Known</p>" });
});

test("embedded documents are summarised unless expanded", async () => {
  expect(await call("get_document", { uuid: "Actor.hero", paths: ["items"] })).toMatchObject({
    data: { items: [{ uuid: "Item.quick", name: "quick", type: "edge" }] },
  });
  expect(await call("get_document", { uuid: "Actor.hero", expand: ["items"] })).toMatchObject({
    data: { items: [{ name: "quick" }] },
  });
});

test("an update reports what it replaced, and before undoes it", async () => {
  const first = (await call("update_document", { uuid: "Actor.hero", changes: { "system.agility": 8 } })) as any;
  expect(first).toMatchObject({ changed: true, before: { "system.agility": 6 }, after: { "system.agility": 8 } });
  await call("update_document", { uuid: "Actor.hero", changes: first.before });
  expect(docs.find((d) => d.id === "hero").source.system.agility).toBe(6);
});

test("changing someone else's document is refused", async () => {
  await expect(call("update_document", { uuid: "Actor.npc", changes: { name: "x" } })).rejects.toThrow("does not own");
  await expect(call("delete_document", { uuid: "Actor.npc" })).rejects.toThrow("does not own");
  expect(docs.find((d) => d.id === "npc").update).not.toHaveBeenCalled();
});

test("compendium search skips hidden packs", async () => {
  expect(await call("search_compendiums")).toMatchObject({ total: 1, results: [{ name: "sword", pack: "Gear" }] });
});

test("compendium items are copied onto the actor, all or nothing", async () => {
  expect(await call("add_from_compendium", { actorUuid: "Actor.hero", sourceUuids: ["Item.sword"] })).toMatchObject({
    added: [{ name: "sword" }],
  });
  const hero = docs.find((d) => d.id === "hero");
  hero.createEmbeddedDocuments.mockClear();
  await expect(
    call("add_from_compendium", { actorUuid: "Actor.hero", sourceUuids: ["Item.sword", "Actor.npc"] }),
  ).rejects.toThrow("Nothing was added");
  expect(hero.createEmbeddedDocuments).not.toHaveBeenCalled();
});

test("a D&D spell comes with the class it went to, or the ones to choose from", async () => {
  const hero = docs.find((d) => d.id === "hero");
  const add = async (system: object, ...classes: string[]) => {
    hero.spellcastingClasses = Object.fromEntries(classes.map((c) => [c, { name: c.toUpperCase(), spellcasting: { type: c === "warlock" ? "pact" : "spell" } }]));
    hero.createEmbeddedDocuments.mockResolvedValue([doc("Item", "bolt", 3, { type: "spell" }, { system })]);
    const { added } = (await call("add_from_compendium", { actorUuid: "Actor.hero", sourceUuids: ["Item.sword"] })) as any;
    return added[0];
  };
  expect(await add({ classIdentifier: "wizard" }, "wizard", "cleric")).toMatchObject({ name: "bolt", class: "WIZARD" });
  // The method decides which slots it takes, and the system only sets it along with a class it chose itself.
  const unsure = await add({ classIdentifier: "", method: "spell" }, "wizard", "warlock");
  expect(unsure.class).toBeNull();
  expect(unsure.next).toMatch(/system\.sourceItem and system\.method.*class:wizard with spell, class:warlock with pact/);
  expect((await add({ classIdentifier: "", method: "innate" }, "wizard", "warlock")).next).not.toContain("method");
  // Without a class that casts, or with a feat's own spell, there is nothing to say.
  const plain = { uuid: "Item.bolt", name: "bolt", type: "spell" };
  expect(await add({})).toEqual(plain);
  expect(await add({ classIdentifier: "", sourceItem: "feat:magic-initiate" }, "wizard")).toEqual(plain);
});

test("a Pathfinder spell goes into the spellcasting entry it fits, or comes with the ones to choose from", async () => {
  const hero = docs.find((d) => d.id === "hero");
  const learn = async (spell: { traditions?: string[]; isFocusSpell?: boolean; isRitual?: boolean; at?: string }, ...entries: [id: string, tradition: string, focus?: boolean][]) => {
    hero.itemTypes = { spellcastingEntry: entries.map(([id, tradition, isFocusPool = false]) => ({ id, name: id.toUpperCase(), tradition, isFocusPool })) };
    const { traditions = [], at = null, ...kind } = spell;
    docs.push(doc("Item", "spell", 2, { type: "spell", system: { location: { value: at, signature: true } } }, { traditions: new Set(traditions), ...kind }));
    hero.createEmbeddedDocuments.mockImplementation(async (_n: string, data: any[]) => data.map((d) => doc("Item", "new", 3, d, { system: d.system, ...kind })));
    const { added } = (await call("add_from_compendium", { actorUuid: "Actor.hero", sourceUuids: ["Item.spell"] })) as any;
    docs.pop();
    const [sent] = hero.createEmbeddedDocuments.mock.lastCall[1];
    return { at: sent.system.location, entry: added[0].entry, next: added[0].next };
  };
  const both: [string, string][] = [["arc", "arcane"], ["div", "divine"]];
  expect(await learn({ traditions: ["divine", "primal"] }, ...both, ["pool", "divine", true])).toEqual({ at: { value: "div", signature: true }, entry: "DIV" });
  expect(await learn({ isFocusSpell: true }, ...both, ["pool", "divine", true])).toMatchObject({ at: { value: "pool" }, entry: "POOL" });
  // A place it already has on this character stays; one on another character means nothing here.
  expect(await learn({ traditions: ["divine"], at: "arc" }, ...both)).toMatchObject({ at: { value: "arc" }, entry: "ARC" });
  expect(await learn({ traditions: ["divine"], at: "gone" }, ...both)).toMatchObject({ at: { value: "div" } });

  const unsure = await learn({ traditions: ["arcane", "divine"] }, ...both, ["pool", "divine", true]);
  expect(unsure).toMatchObject({ at: { value: null }, entry: null, next: expect.stringMatching(/system\.location\.value.*arc \(ARC, arcane\), div \(DIV, divine\)\.$/) });
  // Some classes and deities grant spells from outside their tradition, so that is for the player to say.
  expect(await learn({ traditions: ["primal"] }, ...both)).toMatchObject({ entry: null, next: expect.stringContaining("arc (ARC, arcane)") });
  expect(await learn({ isFocusSpell: true }, ...both)).toMatchObject({ entry: null, next: expect.stringMatching(/no spellcasting entry for focus spells.*create_document/) });
  expect(await learn({ traditions: ["arcane"] })).toMatchObject({ entry: null, next: expect.stringMatching(/no spellcasting entry.*create_document/) });
  // The sheet lists rituals by themselves.
  expect(await learn({ isRitual: true }, ...both)).toEqual({ at: { value: null, signature: true } });
});

test("describe_type lists subtypes, then defaults", async () => {
  expect(await call("describe_type", { documentName: "Item" })).toEqual({ types: ["edge"] });
  expect(await call("describe_type", { documentName: "Item", type: "edge" })).toMatchObject({ defaults: { rank: 0 } });
});

test("a whisper to an unknown user is not sent publicly", async () => {
  const { create, getSpeaker } = env.CONFIG.ChatMessage.documentClass;
  await expect(call("send_chat", { content: "psst", whisperTo: ["Nobody"] })).rejects.toThrow("Nothing was sent");
  expect(create).not.toHaveBeenCalled();
  await call("send_chat", { content: "psst", whisperTo: ["gm"] });
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ whisper: ["gm"], style: 1 }));
  // Foundry's own default would speak as the character.
  expect(getSpeaker).not.toHaveBeenCalled();
});

test("a blind roll does not reveal its total", async () => {
  const toMessage = vi.fn();
  env.foundry.dice.Roll = class {
    total = 17;
    result = "17";
    constructor(public formula: string) {}
    async evaluate() {}
    toMessage = toMessage;
  };
  expect(JSON.stringify(await call("roll_dice", { formula: "1d20", visibility: "blind" }))).not.toContain("17");
  expect(toMessage).toHaveBeenCalledWith(expect.anything(), { messageMode: "blind" });
  expect(await call("roll_dice", { formula: "1d20" })).toMatchObject({ total: 17 });
});

test("private rolls in chat stay private", async () => {
  const message = { visible: true, timestamp: 0, author: { name: "GM" }, whisper: [], content: "42", rolls: [{ total: 42 }] };
  env.game.messages.contents = [{ ...message, isContentVisible: false }, { ...message, visible: false }];
  const chat = await call("recent_chat");
  expect(chat).toHaveLength(1);
  expect(JSON.stringify(chat)).not.toContain("42");
});

test("journals: creation needs permission, and overwriting returns the old text", async () => {
  await expect(call("write_journal", { name: "Lore", pages: [{ name: "a", content: "b" }] })).rejects.toThrow("may not create journals");
  const old = doc("JournalEntryPage", "Origins", 3, { type: "text" }, { text: { content: "old" } });
  const journal = doc("JournalEntry", "lore", 3, {}, {
    pages: [old],
    updateEmbeddedDocuments: vi.fn(),
    createEmbeddedDocuments: vi.fn(async (_n: string, data: any[]) => data.map((x, i) => doc("JournalEntryPage", `page${i}`, 3, x))),
  });
  docs.push(journal);
  const pages = [{ name: "Origins", content: "new" }, { name: "Allies", content: "few" }];
  expect(await call("write_journal", { journalUuid: journal.uuid, pages })).toMatchObject({ overwritten: [{ content: "old" }] });
  expect(journal.updateEmbeddedDocuments).toHaveBeenCalledWith("JournalEntryPage", [
    { _id: "Origins", text: { content: "new", format: 1 } },
  ]);
  expect(journal.createEmbeddedDocuments.mock.calls[0][1]).toHaveLength(1);
});

test("tokens: unseen ones are left out, walls and pause stop movement", async () => {
  const token = (id: string, level: number, isVisible: boolean, extra = {}) =>
    doc("Token", id, level, {}, { x: 80, y: 200, _source: { x: 100, y: 200 }, object: { isVisible, center: { x: 130, y: 250 }, checkCollision: vi.fn(() => false) }, parent: null, displayName: 0,
      actor: { uuid: `Actor.${id}`, statuses: new Set(["shaken", ...(id === "orc" ? ["dead"] : [])]) },
      bar1: { attribute: "hp" }, bar2: { attribute: null },
      getBarAttribute: (_: string, { alternative: attribute }: any) => (attribute === "fatigue" ? null : { attribute, value: 1, max: 3 }),
      getCenterPoint: ({ x, y }: any) => ({ x: x + 50, y: y + 50 }), ...extra });
  const mine = token("mine", 3, true, { move: vi.fn(async (to: any) => (Object.assign(mine._source, to), true)) });
  const scene = { grid: { units: "in" }, tokens: [mine, token("orc", 0, true, { _source: { x: 400, y: 200 } }), token("lurker", 0, false)] };
  mine.parent = scene;
  docs.push(...scene.tokens);
  env.canvas = { ready: true, scene, grid: { sizeX: 100, sizeY: 100, measurePath: ([a, b]: any) => ({ distance: Math.abs(a.x - b.x) / 100 }), getOffset: ({ x, y }: any) => ({ i: y / 100, j: x / 100 }) } };

  expect(await call("list_tokens")).toEqual([
    { uuid: "Token.mine", name: "mine", owned: true, column: 1, row: 2, actorUuid: "Actor.mine", statuses: ["shaken"], resources: { hp: { value: 1, max: 3 }, wounds: { value: 1, max: 3 } } },
    { uuid: "Token.orc", name: "(name hidden)", owned: false, column: 4, row: 2, defeated: true },
  ]);
  expect(await call("list_tokens", { distanceFrom: "Token.mine" })).toMatchObject([{ name: "mine" }, { distance: "3 in" }]);
  await expect(call("list_tokens", { distanceFrom: "Token.lurker" })).rejects.toThrow("not a token the user can see");
  // On squares, a creature two squares wide is next to whoever stands beside it.
  const [, orc] = scene.tokens as any[];
  Object.assign(mine, { width: 1, height: 1 });
  Object.assign(orc, { width: 2, height: 2 });
  Object.assign(orc._source, { x: 200, y: 100 });
  Object.assign(env.canvas.grid, { isSquare: true, getCenterPoint: ({ i, j }: any) => ({ x: j * 100 + 50, y: i * 100 + 50 }) });
  expect(await call("list_tokens", { distanceFrom: "Token.mine" })).toMatchObject([{}, { distance: "1 in" }]);
  expect(await call("list_tokens", { distanceFrom: "Token.orc" })).toMatchObject([{ distance: "1 in" }, {}]);
  // The token is still sliding into place from an earlier move, so its x and centre are 20 behind.
  expect(await call("move_token", { tokenUuid: "Token.mine", right: 2 })).toEqual({ completed: true, column: 3, row: 2 });
  expect(mine.object.checkCollision.mock.calls[0]![0]).toEqual({ x: 350, y: 250 });
  expect(mine.move).toHaveBeenCalledWith({ x: 300, y: 200 });

  mine.object.checkCollision.mockReturnValue(true);
  await expect(call("move_token", { tokenUuid: "Token.mine", right: 1 })).rejects.toThrow("wall");
  env.game.paused = true;
  await expect(call("move_token", { tokenUuid: "Token.mine", right: 1 })).rejects.toThrow("paused");
  expect(mine.move).toHaveBeenCalledTimes(1);
});

test("nothing runs before the game is ready", async () => {
  env.game.ready = false;
  await expect(call("foundry_status")).rejects.toThrow("still loading");
});

test("settings are reached only through the settings tools, which know what to hide", async () => {
  const setting = doc("Setting", "k", LEVELS.OWNER!, { key: "x.apiKey", value: "hunter2" });
  docs.push(setting);
  await expect(call("get_document", { uuid: setting.uuid })).rejects.toThrow("search_settings");
  await expect(call("update_document", { uuid: setting.uuid, changes: { value: "b" } })).rejects.toThrow("search_settings");
  await expect(call("delete_document", { uuid: setting.uuid })).rejects.toThrow("search_settings");
});
