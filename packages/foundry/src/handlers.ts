import type { ToolHandlers } from "@foundryvtt-client-mcp/contract";
import { canRead, owned, readable } from "./access.ts";
import { getPath, htmlToText, leafPaths, stripSecrets } from "./data.ts";
import type { FoundryEnv } from "./env.ts";
import { describeFields } from "./schema.ts";

const ref = (doc: any) => ({ uuid: doc.uuid, name: doc.name, type: doc.type });
const matches = (name: string | undefined, query: string) => (name ?? "").toLowerCase().includes(query.toLowerCase());
const page = <T>(all: T[], limit: number) => ({ total: all.length, results: all.slice(0, limit) });

/** One handler per tool, run inside the Foundry page as the logged-in user. */
export function createHandlers(env: FoundryEnv): ToolHandlers {
  const { game, foundry, CONFIG, CONST } = env;
  const classOf = (documentName: string) => CONFIG[documentName].documentClass;
  const visiblePacks = (documentName?: string) =>
    game.packs.filter((p: any) => p.visible && (!documentName || p.documentName === documentName));
  const speakerFor = async (actorUuid?: string) =>
    classOf("ChatMessage").getSpeaker(actorUuid ? { actor: await owned(env, actorUuid) } : {});

  return {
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
      return ref(created);
    },

    async update_document({ uuid, changes }) {
      const doc = await owned(env, uuid);
      const paths = leafPaths(changes);
      const snapshot = () => {
        const source = doc.toObject();
        return Object.fromEntries(paths.map((p) => [p, getPath(source, p) ?? null]));
      };
      const before = snapshot();
      await doc.update(changes);
      const after = snapshot();
      return { ...ref(doc), changed: JSON.stringify(before) !== JSON.stringify(after), before, after };
    },

    async delete_document({ uuid }) {
      const doc = await owned(env, uuid);
      const deleted = doc.toObject();
      if (!(await doc.delete())) throw new Error("Foundry cancelled the deletion.");
      return { deleted };
    },

    list_compendiums({ documentName }) {
      return visiblePacks(documentName).map((p: any) => ({
        pack: p.collection,
        title: p.title,
        documentName: p.documentName,
        entries: p.index.size,
      }));
    },

    async search_compendiums({ query, documentName, type, pack, limit }) {
      const packs = visiblePacks(documentName).filter((p: any) => !pack || p.collection === pack);
      if (pack && !packs.length) throw new Error(`No visible ${documentName} pack "${pack}".`);
      const indexes = await Promise.all(
        packs.map(async (p: any) =>
          [...(await p.getIndex())]
            .filter((e: any) => (!type || e.type === type) && matches(e.name, query))
            .map((e: any) => ({ ...ref(e), pack: p.title })),
        ),
      );
      return page(indexes.flat(), limit);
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
      if (overwritten.length) {
        await journal.updateEmbeddedDocuments(
          "JournalEntryPage",
          overwritten.map(({ page, content }) => ({ _id: page.id, text: text(content) })),
        );
      }
      if (fresh.length) await journal.createEmbeddedDocuments("JournalEntryPage", create(fresh));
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
