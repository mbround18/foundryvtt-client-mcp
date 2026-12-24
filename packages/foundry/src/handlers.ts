import type { ToolHandlers } from "@foundryvtt-client-mcp/contract";
import { canRead, owned, readable } from "./access.ts";
import { excerpt, getPath, htmlToText, leafPaths, matchesPartly, stripSecrets } from "./data.ts";
import type { FoundryEnv } from "./env.ts";
import { describeFields } from "./schema.ts";
import { swadeHandlers } from "./swade.ts";
import { recorder, type History } from "./undo.ts";

const ref = (doc: any) => ({ uuid: doc.uuid, name: doc.name, type: doc.type });
const matches = (name: string | undefined, query: string) => (name ?? "").toLowerCase().includes(query.toLowerCase());
const page = <T>(all: T[], limit: number) => ({ total: all.length, results: all.slice(0, limit) });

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
    ...swadeHandlers(env),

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

    search_documents({ documentName, query, type, ownedOnly, limit }) {
      const found = game.collections
        .get(documentName)
        .filter(
          (d: any) =>
            d.testUserPermission(game.user, "LIMITED") &&
            (!ownedOnly || d.isOwner) &&
            (!type || d.type === type) &&
            matches(d.name, query),
        );
      return page(
        found.map((d: any) => ({ ...ref(d), folder: d.folder?.name, owned: d.isOwner })),
        limit,
      );
    },

    async get_document({ uuid, paths, expand }) {
      const doc = await readable(env, uuid);
      const source = doc.toObject();
      for (const name of Object.keys(doc.collections ?? {})) {
        const children = [...doc.collections[name]].filter((child: any) => canRead(env, child));
        source[name] = expand.includes(name) ? children.map((child: any) => child.toObject()) : children.map(ref);
      }
      const shown = doc.isOwner ? source : stripSecrets(source);
      return {
        uuid: doc.uuid,
        owned: doc.isOwner,
        data: paths ? Object.fromEntries(paths.map((p) => [p, getPath(shown, p) ?? null])) : shown,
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
      const deleted = doc.toObject();
      const siblings = (): any[] => (parent ? [...parent.getEmbeddedCollection(documentName)] : [doc]);
      const before = siblings().map((d) => d.toObject());
      if (!(await doc.delete())) throw new Error("Foundry cancelled the deletion.");

      const what = `delete ${name}`;
      let impossible: string | undefined;
      if (documentName === "Folder") impossible = "Foundry moved the folder's contents out of it.";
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

    async search_compendiums({ query, documentName, type, pack, inText, where, fields, limit }) {
      const packs = visiblePacks(documentName).filter((p: any) => !pack || p.collection === pack);
      if (pack && !packs.length) throw new Error(`No visible ${documentName} pack "${pack}".`);
      const journals = documentName === "JournalEntry";
      if (journals && (where || fields.length)) throw new Error("where and fields do not apply to journals; use inText.");
      const extra = [...new Set([...fields, ...Object.keys(where ?? {}), ...(inText && !journals ? ["system.description"] : [])])];

      const found = await Promise.all(
        packs.map(async (p: any) => {
          const entries = [...(await p.getIndex(extra.length ? { fields: extra } : undefined))].filter((e) => !type || e.type === type);
          const hits: any[] = [];
          for (const entry of entries) {
            // Packs can hold secret blocks too, and a filter must not be a way to probe them.
            const e = extra.length ? { ...entry, system: stripSecrets(entry.system) } : entry;
            if (where && !Object.entries(where).every(([path, wanted]) => matchesPartly(getPath(e, path), wanted))) continue;
            const named = matches(e.name, query);
            const text = !named && inText && !journals ? excerpt(getPath(e, "system.description"), query) : undefined;
            if (!named && !text) continue;
            const shown = fields.length ? Object.fromEntries(fields.map((f) => [f, getPath(e, f) ?? null])) : undefined;
            hits.push({ named, hit: { ...ref(e), pack: p.title, text, fields: shown } });
          }
          if (inText && journals && query) {
            // The index has no page text, so this loads the journals themselves.
            for (const journal of await p.getDocuments()) {
              for (const child of journal.pages) {
                if (!canRead(env, child)) continue;
                const content = child.text?.content;
                const text = excerpt(child.isOwner ? content : stripSecrets(content), query);
                const named = matches(child.name, query);
                if (named || text) hits.push({ named, hit: { ...ref(child), journal: journal.name, pack: p.title, text } });
              }
            }
          }
          return hits;
        }),
      );
      // Entries named for the query are nearly always what was meant, so they come before mentions in text.
      const hits = found.flat();
      return page([...hits.filter((h) => h.named), ...hits.filter((h) => !h.named)].map((h) => h.hit), limit);
    },

    async add_from_compendium({ actorUuid, sourceUuids }) {
      const actor = await owned(env, actorUuid);
      if (actor.documentName !== "Actor") throw new Error(`${actorUuid} is not an actor.`);
      const data = await Promise.all(
        sourceUuids.map(async (uuid) => {
          const item = await readable(env, uuid);
          if (item.documentName !== "Item") throw new Error(`${uuid} is not an item. Nothing was added.`);
          return game.items.fromCompendium(item);
        }),
      );
      const added = await actor.createEmbeddedDocuments("Item", data);
      undo.record(`add ${added.map((i: any) => i.name).join(", ")} to ${actor.name}`, added.map(undo.created));
      return { actor: actor.name, added: added.map(ref) };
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
            rolls: m.rolls.length ? m.rolls.map((r: any) => ({ formula: r.formula, total: r.total })) : undefined,
          };
        });
    },

    async set_status({ actorUuid, status, active }) {
      const actor = await owned(env, actorUuid);
      const known = Object.values(CONFIG.statusEffects) as any[];
      if (!known.some((s) => s.id === status)) {
        throw new Error(`No status "${status}". This game has: ${known.map((s) => s.id).join(", ")}`);
      }
      await actor.toggleStatusEffect(status, { active });
      return { actor: actor.name, statuses: [...actor.statuses] };
    },

    get_combat() {
      const { combat } = game;
      if (!combat) return { active: false };
      // Hidden combatants are sent to every client and only left out of the tracker, so leave them out here too.
      const shown = combat.turns.filter((c: any) => c.isOwner || !c.hidden);
      return {
        active: true,
        started: combat.started,
        round: combat.round,
        combatants: shown.map((c: any) => ({
          name: c.name,
          actorUuid: c.actor?.isOwner ? c.actor.uuid : undefined,
          current: c === combat.combatant || undefined,
          initiative: c.initiative ?? null,
          card: c.cardString || undefined,
          joker: c.hasJoker || undefined,
          onHold: !!c.roundHeld || undefined,
          defeated: c.isDefeated || undefined,
        })),
      };
    },

    list_tokens() {
      const { canvas } = env;
      if (!canvas?.ready) throw new Error("No scene is being viewed.");
      const modes = CONST.TOKEN_DISPLAY_MODES;
      return [...canvas.scene.tokens]
        .filter((t: any) => t.isOwner || t.object?.isVisible)
        .map((t: any) => {
          const { i, j } = canvas.grid.getOffset({ x: t.x, y: t.y });
          const named = t.isOwner || t.displayName === modes.HOVER || t.displayName === modes.ALWAYS;
          return { uuid: t.uuid, name: named ? t.name : "(name hidden)", owned: t.isOwner, column: j, row: i };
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
      const { x, y } = token.object.center;
      // Whether API moves respect walls by default is undocumented, so check the way a drag would.
      if (token.object.checkCollision({ x: x + dx, y: y + dy }, { type: "move", mode: "any" })) {
        throw new Error("A wall is in the way. Try a shorter move or go around it.");
      }
      const completed = await token.move({ x: token.x + dx, y: token.y + dy });
      return { completed, x: token.x, y: token.y };
    },
  };
}
