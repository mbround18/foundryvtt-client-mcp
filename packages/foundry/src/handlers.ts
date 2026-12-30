import type { ToolHandlers } from "@foundryvtt-client-mcp/contract";
import { canRead, owned, readable, statusesOf } from "./access.ts";
import { combatHandlers } from "./combat.ts";
import { d20Handlers } from "./d20.ts";
import { calculated, descriptionText, excerpt, getPath, htmlToText, leafPaths, matchesPartly, stripSecrets } from "./data.ts";
import { dialogHandlers } from "./dialogs.ts";
import { spellClass } from "./dnd5e.ts";
import type { FoundryEnv } from "./env.ts";
import { fileHandlers } from "./files.ts";
import { hotbarHandlers } from "./hotbar.ts";
import { itemHandlers } from "./items.ts";
import { levelHandlers } from "./level-up.ts";
import { mapImportHandlers } from "./map-import.ts";
import { moduleHandlers } from "./modules.ts";
import { fileSpell, spellEntry } from "./pf2e.ts";
import { describeFields } from "./schema.ts";
import { near, rank } from "./search.ts";
import { distanceBetween, squareAt } from "./scene.ts";
import { settingsHandlers } from "./settings.ts";
import { sheetHandlers } from "./sheet.ts";
import { soundHandlers } from "./sounds.ts";
import { swadeHandlers } from "./swade.ts";
import { tableHandlers } from "./table.ts";
import { recorder, type History } from "./undo.ts";
import { userHandlers } from "./users.ts";

const ref = (doc: any) => ({ uuid: doc.uuid, name: doc.name, type: doc.type });
type Hit<T> = { rank: number; hit: T };
/** The part asked for, best first, and where the next one starts. */
const page = <T>(all: Hit<T>[], offset: number, limit: number) => ({
  total: all.length,
  results: all.sort((a, b) => a.rank - b.rank).slice(offset, offset + limit).map(({ hit }) => hit),
  nextOffset: offset + limit < all.length ? offset + limit : undefined,
});
/** What to say besides nothing when nothing was found. */
const suggest = <T extends { name?: string }, S>(things: T[], query: string, show: (thing: T) => S) => {
  const close = near(things, query);
  return close.length ? { didYouMean: close.map(show) } : {};
};

/** Where a token really is: its own x and y lag behind while Foundry animates a move. */
const savedPosition = (token: any): { x: number; y: number } => ({ x: token._source.x, y: token._source.y });

/** SWADE sets up no token bars, so its wounds would go unseen. Ignored where an actor has no such value. */
const ALWAYS_TRACKED = ["wounds", "fatigue"];

/** Entries named for the query are nearly always what was meant, so they come before mentions in text. */
const IN_TEXT = 9;

const GM_NAMED = new Set(["Scene", "Playlist", "Folder"]);

/** One handler per tool, run inside the Foundry page as the logged-in user. */
export function createHandlers(env: FoundryEnv, history: History): ToolHandlers {
  const { game, foundry, CONFIG, CONST } = env;
  const undo = recorder(env, history);
  const classOf = (documentName: string) => CONFIG[documentName].documentClass;
  const visiblePacks = (documentName?: string) =>
    game.packs.filter((p: any) => p.visible && (!documentName || p.documentName === documentName));
  const speakerFor = async (actorUuid?: string) =>
    classOf("ChatMessage").getSpeaker(actorUuid ? { actor: await owned(env, actorUuid) } : {});

  return {
    ...swadeHandlers(env, undo),
    ...d20Handlers(env, undo),
    ...itemHandlers(env, undo),
    ...levelHandlers(env, undo),
    ...combatHandlers(env, undo),
    ...mapImportHandlers(env, undo),
    ...settingsHandlers(env, undo),
    ...dialogHandlers(env, undo),
    ...userHandlers(env, undo),
    ...moduleHandlers(env, undo),
    ...hotbarHandlers(env, undo),
    ...fileHandlers(env),
    ...soundHandlers(env, undo),
    ...tableHandlers(env),
    ...sheetHandlers(env),

    foundry_status() {
      const { user } = game;
      return {
        user: { name: user.name, isGM: user.isGM, character: user.character ? ref(user.character) : null },
        world: game.world.title,
        system: { id: game.system.id, title: game.system.title, version: game.system.version },
        foundry: game.release.version,
        paused: game.paused,
        scene: env.canvas?.scene ? (env.canvas.scene.navName || env.canvas.scene.name) : null,
        canCreate: Object.fromEntries(
          ["Actor", "Item", "JournalEntry"].map((name) => [name, classOf(name).canUserCreate(user)]),
        ),
        usersOnline: game.users.filter((u: any) => u.active).map((u: any) => u.name),
      };
    },

    search_documents({ documentName, query, type, ownedOnly, offset = 0, limit }) {
      const visible = game.collections
        .get(documentName)
        .filter(
          (d: any) =>
            // The names of scenes, playlists and folders can give things away; players see some of them only by other names.
            (GM_NAMED.has(documentName) ? d.isOwner : d.testUserPermission(game.user, "LIMITED")) &&
            (!ownedOnly || d.isOwner) &&
            (!type || d.type === type),
        );
      const show = (d: any) => ({ ...ref(d), folder: d.folder?.name, owned: d.isOwner });
      const hits = visible.flatMap((d: any) => {
        const fit = rank(d.name, query);
        return fit === undefined ? [] : [{ rank: fit, hit: show(d) }];
      });
      return { ...page(hits, offset, limit), ...(hits.length ? {} : suggest(visible, query, show)) };
    },

    async get_document({ uuid, paths, expand, offset = 0 }) {
      if (offset && paths?.length !== 1) throw new Error("offset goes with exactly one path.");
      const doc = await readable(env, uuid);
      const source = doc.toObject();
      for (const name of Object.keys(doc.collections ?? {})) {
        const children = [...doc.collections[name]].filter((child: any) => canRead(env, child));
        source[name] = expand.includes(name) ? children.map((child: any) => child.toObject()) : children.map(ref);
      }
      const shown = doc.isOwner ? source : stripSecrets(source);
      const clean = doc.isOwner ? <T>(value: T) => value : stripSecrets;
      const inSystem = (paths ?? ["system"]).filter((p) => p === "system" || p.startsWith("system."));
      const worked = Object.assign({}, ...inSystem.map((p) => calculated(doc, shown, p, clean)));
      const part = (path: string) => {
        const value = getPath(shown, path) ?? null;
        return offset && (typeof value === "string" || Array.isArray(value)) ? value.slice(offset) : value;
      };
      return {
        uuid: doc.uuid,
        owned: doc.isOwner,
        data: paths ? Object.fromEntries(paths.map((p) => [p, part(p)])) : shown,
        calculated: Object.keys(worked).length ? worked : undefined,
      };
    },

    describe_type({ documentName, type }) {
      const models = CONFIG[documentName].dataModels ?? {};
      const templates = game.model?.[documentName] ?? {};
      const types = [...new Set([...Object.keys(templates), ...Object.keys(models)])].filter((t) => t !== "base");
      if (!type) return { types };
      if (!types.includes(type)) throw new Error(`No ${documentName} type "${type}". Types: ${types.join(", ")}`);
      const model = models[type];
      let defaults = templates[type];
      try {
        defaults = model?.cleanData?.({}) ?? defaults;
      } catch {
        // Some systems' models cannot be cleaned from nothing; the template defaults still describe the shape.
      }
      return { type, defaults, fields: model ? describeFields(model.schema) : undefined };
    },

    async create_document({ documentName, data, parentUuid }) {
      let created: any;
      if (parentUuid) {
        const parent = await owned(env, parentUuid);
        [created] = await parent.createEmbeddedDocuments(documentName, [data]);
      } else {
        const cls = classOf(documentName);
        if (!cls.canUserCreate(game.user)) {
          throw new Error(`This user may not create ${documentName} documents. The GM can allow it under Configure Permissions.`);
        }
        created = await cls.create(data);
      }
      if (!created) throw new Error("Foundry cancelled the creation; the game system or a module blocked it.");
      undo.record(`create ${created.name}`, [undo.created(created)]);
      return ref(created);
    },

    async update_document({ uuid, changes }) {
      const doc = await owned(env, uuid);
      // A password must not pass through here, and Foundry has rules of its own for the rest.
      if (doc.documentName === "User") throw new Error("Use save_user, set_hotbar or open_password_window for users.");
      // "-=name" removes a field, which is reported under its plain name.
      const paths = leafPaths(changes).map((p) => p.replace("-=", ""));
      const embedded = paths.map((p) => p.split(".")[0]!).find((key) => key in (doc.collections ?? {}));
      if (embedded) throw new Error(`Change the ${embedded} of ${doc.name} one at a time by their own UUID, so that it can be undone.`);
      const pick = (source: any) => Object.fromEntries(paths.map((p) => [p, getPath(source, p) ?? null]));
      const original = doc.toObject();
      await doc.update(changes);
      undo.record(`edit ${doc.name}`, [undo.updated(doc, original)]);
      const [before, after] = [pick(original), pick(doc.toObject())];
      return { ...ref(doc), changed: JSON.stringify(before) !== JSON.stringify(after), before, after };
    },

    async delete_document({ uuid }) {
      const doc = await owned(env, uuid);
      const { documentName, name, parent } = doc;
      if (doc === game.user) throw new Error("That is the user themselves.");
      const deleted = doc.toObject();
      const siblings = (): any[] => (parent ? [...parent.getEmbeddedCollection(documentName)] : [doc]);
      const before = siblings().map((d) => d.toObject());
      if (!(await doc.delete())) throw new Error("Foundry cancelled the deletion.");

      const what = `delete ${name}`;
      let impossible: string | undefined;
      if (documentName === "Folder") impossible = "Foundry moved the folder's contents out of it.";
      else if (documentName === "User") impossible = "their password is gone. Add them again and set a new one.";
      else if (!parent && !classOf(documentName).canUserCreate(game.user)) {
        impossible = `this user may not create ${documentName} documents.`;
      }
      if (impossible) undo.recordImpossible(what, impossible);
      else {
        const left = new Set(parent ? siblings().map((d) => d.id) : []);
        undo.record(what, [undo.deleted(documentName, parent, before.filter((d) => !left.has(d._id)))]);
      }
      return { deleted, canUndo: !impossible };
    },

    undo_last_change: ({ overwrite }) => undo.undo(overwrite),

    list_compendiums({ documentName }) {
      return visiblePacks(documentName).map((p: any) => ({
        pack: p.collection,
        title: p.title,
        documentName: p.documentName,
        entries: p.index.size,
      }));
    },

    async search_compendiums({ query, documentName, type, pack, inText, where, fields, offset = 0, limit }) {
      const packs = visiblePacks(documentName).filter((p: any) => !pack || p.collection === pack);
      if (pack && !packs.length) throw new Error(`No visible ${documentName} pack "${pack}".`);
      const journals = documentName === "JournalEntry";
      if (journals && (where || fields.length)) throw new Error("where and fields do not apply to journals; use inText.");
      const extra = [...new Set([...fields, ...Object.keys(where ?? {}), ...(inText && !journals ? ["system.description"] : [])])];

      /** Everything a name or text could match, read once however many names are looked for. */
      type Entry = { name: string; text?: string; hit: object };
      const found = await Promise.all(
        packs.map(async (p: any) => {
          const entries: Entry[] = [];
          // Foundry fails on a path below one that it already looks up, such as D&D's system.source.
          const asked = extra.filter((path) => ![...(p.indexFields ?? []), ...extra].some((above) => path.startsWith(`${above}.`)));
          const index = await p.getIndex(asked.length ? { fields: asked } : undefined);
          for (const entry of index) {
            if (type && entry.type !== type) continue;
            // Packs can hold secret blocks too, and a filter must not be a way to probe them.
            const e = extra.length ? { ...entry, system: stripSecrets(entry.system) } : entry;
            if (where && !Object.entries(where).every(([path, wanted]) => matchesPartly(getPath(e, path), wanted))) continue;
            const shown = fields.length ? Object.fromEntries(fields.map((f) => [f, getPath(e, f) ?? null])) : undefined;
            entries.push({
              name: e.name,
              text: inText && !journals && query ? descriptionText(getPath(e, "system.description")) : undefined,
              hit: { ...ref(e), pack: p.title, rules: e.system?.source?.rules || undefined, fields: shown },
            });
          }
          if (inText && journals && query) {
            // The index has no page text, so this loads the journals themselves.
            for (const journal of await p.getDocuments()) {
              for (const child of journal.pages) {
                if (!canRead(env, child)) continue;
                const content = child.text?.content;
                entries.push({
                  name: child.name,
                  text: descriptionText(child.isOwner ? content : stripSecrets(content)),
                  hit: { ...ref(child), journal: journal.name, pack: p.title },
                });
              }
            }
          }
          return entries;
        }),
      );
      const all = found.flat();

      const search = (wanted: string, most: number) => {
        const hits: Hit<object>[] = [];
        for (const { name, text, hit } of all) {
          const named = rank(name, wanted);
          const mention = text !== undefined && (named === undefined || journals) ? excerpt(text, wanted) : undefined;
          // Mentions of the very words asked for come before ones with the words apart.
          const fit = named ?? (mention ? IN_TEXT + (mention.toLowerCase().includes(wanted.toLowerCase()) ? 0 : 1) : undefined);
          if (fit !== undefined) hits.push({ rank: fit, hit: { ...hit, text: mention } });
        }
        return { ...page(hits, offset, most), ...(hits.length ? {} : suggest(all, wanted, (e) => e.hit)) };
      };
      if (typeof query === "string") return search(query, limit ?? 50);
      return { searches: query.map((wanted) => ({ query: wanted, ...search(wanted, limit ?? 10) })) };
    },

    async add_from_compendium({ actorUuid, sourceUuids }) {
      const actor = await owned(env, actorUuid);
      if (actor.documentName !== "Actor") throw new Error(`${actorUuid} is not an actor.`);
      const data = await Promise.all(
        sourceUuids.map(async (uuid) => {
          const item = await readable(env, uuid);
          if (item.documentName !== "Item") throw new Error(`${uuid} is not an item. Nothing was added.`);
          return fileSpell(actor, item, game.items.fromCompendium(item));
        }),
      );
      const added = await actor.createEmbeddedDocuments("Item", data);
      undo.record(`add ${added.map((i: any) => i.name).join(", ")} to ${actor.name}`, added.map(undo.created));
      return { actor: actor.name, added: added.map((i: any) => ({ ...ref(i), ...spellClass(actor, i), ...spellEntry(actor, i) })) };
    },

    async write_journal({ journalUuid, name, pages }) {
      const text = (content: string) => ({ content, format: CONST.JOURNAL_ENTRY_PAGE_FORMATS.HTML });
      const create = (list: typeof pages) => list.map((p) => ({ name: p.name, type: "text", text: text(p.content) }));

      if (!journalUuid) {
        const cls = classOf("JournalEntry");
        if (!cls.canUserCreate(game.user)) {
          throw new Error(
            "This user may not create journals. The GM can allow it under Configure Permissions, or share a journal this user owns.",
          );
        }
        const journal = await cls.create({ name, pages: create(pages) });
        if (!journal) throw new Error("Foundry cancelled the creation.");
        undo.record(`create journal ${journal.name}`, [undo.created(journal)]);
        return { ...ref(journal), pages: [...journal.pages].map(ref) };
      }

      const journal = await owned(env, journalUuid);
      if (journal.documentName !== "JournalEntry") throw new Error(`${journalUuid} is not a journal.`);
      const existing = new Map<string, any>([...journal.pages].map((p: any) => [p.name, p]));
      const overwritten = pages.filter((p) => existing.has(p.name)).map((p) => ({ page: existing.get(p.name), content: p.content }));
      for (const { page } of overwritten) {
        if (page.type !== "text") throw new Error(`Page "${page.name}" is a ${page.type} page, not text. Nothing was written.`);
        if (!page.isOwner) throw new Error(`This user does not own page "${page.name}". Nothing was written.`);
      }
      const previous = overwritten.map(({ page }) => ({ ...ref(page), content: page.text.content }));
      const fresh = pages.filter((p) => !existing.has(p.name));
      const originals = overwritten.map(({ page }) => ({ page, source: page.toObject() }));
      let added: any[] = [];
      try {
        if (overwritten.length) {
          await journal.updateEmbeddedDocuments(
            "JournalEntryPage",
            overwritten.map(({ page, content }) => ({ _id: page.id, text: text(content) })),
          );
        }
        if (fresh.length) added = await journal.createEmbeddedDocuments("JournalEntryPage", create(fresh));
      } finally {
        // Even if the second half failed, the first can still be undone.
        undo.record(`write in ${journal.name}`, [
          ...originals.map(({ page, source }) => undo.updated(page, source)),
          ...added.map(undo.created),
        ]);
      }
      return { ...ref(journal), pages: [...journal.pages].map(ref), overwritten: previous };
    },

    async send_chat({ content, style, actorUuid, whisperTo }) {
      const whisper = whisperTo.map((name) => {
        const user = game.users.find((u: any) => u.name.toLowerCase() === name.toLowerCase());
        if (!user) throw new Error(`No user named "${name}". Nothing was sent.`);
        return user.id;
      });
      const message = await classOf("ChatMessage").create({
        content,
        style: CONST.CHAT_MESSAGE_STYLES[style.toUpperCase()],
        // Without an actor Foundry would speak as the user's character, even out of character.
        speaker: style === "ooc" && !actorUuid ? { alias: game.user.name } : await speakerFor(actorUuid),
        whisper,
      });
      if (!message) throw new Error("Foundry cancelled the message.");
      return { sent: true, private: whisper.length > 0 };
    },

    async roll_dice({ formula, flavor, actorUuid, visibility }) {
      const actor = actorUuid ? await owned(env, actorUuid) : undefined;
      const roll = new foundry.dice.Roll(formula, actor?.getRollData() ?? {});
      await roll.evaluate({ allowInteractive: false });
      await roll.toMessage({ flavor, speaker: await speakerFor(actorUuid) }, { messageMode: visibility });
      if (visibility === "blind" && !game.user.isGM) return { formula: roll.formula, result: "Only the GM can see this roll." };
      return { formula: roll.formula, dice: roll.result, total: roll.total };
    },

    recent_chat({ limit }) {
      return game.messages.contents
        .filter((m: any) => m.visible)
        .slice(-limit)
        .map((m: any) => {
          const head = { time: new Date(m.timestamp).toISOString(), from: m.speaker?.alias || m.author?.name };
          if (!m.isContentVisible) return { ...head, text: "(private roll)" };
          const visible = (html: string) => htmlToText(m.isOwner ? html : stripSecrets(html));
          return {
            ...head,
            flavor: m.flavor ? visible(m.flavor) : undefined,
            text: visible(m.content),
            whisper: m.whisper.length > 0 || undefined,
            uuid: m.rolls.length ? m.uuid : undefined,
            rolls: m.rolls.length ? m.rolls.map((r: any) => ({ formula: r.formula, total: r.total })) : undefined,
          };
        });
    },

    async set_status({ actorUuid, status, active, value }) {
      const actor = await owned(env, actorUuid);
      const known = Object.values(CONFIG.statusEffects) as any[];
      if (!known.some((s) => s.id === status)) {
        throw new Error(`No status "${status}". This game has: ${known.map((s) => s.id).join(", ")}`);
      }
      const conditions = game.system.id === "pf2e" && game.pf2e.ConditionManager;
      if (value !== undefined && !(active && conditions && conditions.getCondition(status)?.value)) {
        throw new Error(`${status} takes no value here. Nothing was changed.`);
      }
      await actor.toggleStatusEffect(status, { active });
      if (value !== undefined) await conditions.updateConditionValue(actor.getCondition(status).id, actor, value);
      return { actor: actor.name, statuses: statusesOf(actor) };
    },

    list_tokens({ distanceFrom }) {
      const { canvas } = env;
      if (!canvas?.ready) throw new Error("No scene is being viewed.");
      const modes = CONST.TOKEN_DISPLAY_MODES;
      const seen: any[] = [...canvas.scene.tokens].filter((t: any) => t.isOwner || t.object?.isVisible);
      const from = seen.find((t) => t.uuid === distanceFrom);
      if (distanceFrom && !from) throw new Error(`${distanceFrom} is not a token the user can see on this scene.`);
      const distance = (t: any) => `${Math.round(distanceBetween(canvas.grid, from, t) * 10) / 10} ${canvas.scene.grid.units}`.trim();
      return seen.map((t) => {
        const named = t.isOwner || t.displayName === modes.HOVER || t.displayName === modes.ALWAYS;
        const statuses = t.actor ? statusesOf(t.actor) : [];
        const tracked = new Set([t.bar1?.attribute, t.bar2?.attribute, ...ALWAYS_TRACKED].filter(Boolean));
        const resources = t.isOwner ? [...tracked].map((alternative) => t.getBarAttribute("bar1", { alternative })).filter(Boolean) : [];
        return {
          uuid: t.uuid,
          name: named ? t.name : "(name hidden)",
          owned: t.isOwner,
          ...squareAt(canvas.grid, savedPosition(t)),
          distance: from && from !== t ? distance(t) : undefined,
          defeated: statuses.includes(CONFIG.specialStatusEffects.DEFEATED) || undefined,
          actorUuid: t.isOwner ? t.actor?.uuid : undefined,
          statuses: t.isOwner && statuses.length ? statuses : undefined,
          resources: resources.length ? Object.fromEntries(resources.map((r: any) => [r.attribute, { value: r.value, max: r.max }])) : undefined,
        };
      });
    },

    async move_token({ tokenUuid, right, down }) {
      const { canvas } = env;
      const token = await owned(env, tokenUuid);
      if (token.documentName !== "Token") throw new Error(`${tokenUuid} is not a token; get one from list_tokens.`);
      if (!token.object || token.parent !== canvas.scene) throw new Error("That token is not on the scene being viewed.");
      if (game.paused && !game.user.isGM) throw new Error("The game is paused.");
      const dx = right * canvas.grid.sizeX;
      const dy = down * canvas.grid.sizeY;
      const from = savedPosition(token);
      const x = token.object.center.x + from.x - token.x;
      const y = token.object.center.y + from.y - token.y;
      // Whether API moves respect walls by default is undocumented, so check the way a drag would.
      if (token.object.checkCollision({ x: x + dx, y: y + dy }, { type: "move", mode: "any" })) {
        throw new Error("A wall is in the way. Try a shorter move or go around it.");
      }
      const completed = await token.move({ x: from.x + dx, y: from.y + dy });
      return { completed, ...squareAt(canvas.grid, savedPosition(token)) };
    },
  };
}
