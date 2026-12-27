import type { ToolHandlers } from "@foundryvtt-client-mcp/contract";
import { owned } from "./access.ts";
import type { FoundryEnv } from "./env.ts";
import type { recorder } from "./undo.ts";

const MODES = { soundboard: "DISABLED", in_order: "SEQUENTIAL", shuffle: "SHUFFLE", all_at_once: "SIMULTANEOUS" } as const;

export function soundHandlers(
  env: FoundryEnv,
  undo: ReturnType<typeof recorder>,
): Pick<ToolHandlers, "list_playlists" | "save_playlist" | "play_sound"> {
  const { game, foundry, CONFIG, CONST } = env;
  // Sliders in Foundry are curved, as hearing is.
  const toVolume = (percent: number) => foundry.audio.AudioHelper.inputToVolume(percent / 100);
  const toPercent = (volume: number) => Math.round(foundry.audio.AudioHelper.volumeToInput(volume) * 100);
  const modeName = (mode: number) => Object.entries(MODES).find(([, key]) => CONST.PLAYLIST_MODES[key] === mode)?.[0];

  const describe = (playlist: any) => ({
    uuid: playlist.uuid,
    name: playlist.name,
    folder: playlist.folder?.name,
    mode: modeName(playlist.mode),
    playing: !!playlist.playing,
    // In the order they play, which is by name unless the playlist is sorted by hand.
    sounds: [...playlist.sounds]
      .sort((a: any, b: any) => playlist._sortSounds(a, b))
      .filter((s: any) => playlist.isOwner || s.playing)
      .map((s: any) => ({
        uuid: s.uuid,
        name: s.name,
        path: playlist.isOwner ? s.path : undefined,
        volume: toPercent(s.volume),
        repeat: s.repeat || undefined,
        playing: s.playing || undefined,
        paused: (!s.playing && !!s.pausedTime) || undefined,
      })),
  });
  /** What everyone hears. */
  const nowPlaying = () => ({
    nowPlaying: game.playlists
      .filter((p: any) => p.playing)
      .flatMap((p: any) => [...p.sounds].filter((s: any) => s.playing).map((s: any) => `${p.name}: ${s.name}`)),
    note: game.audio?.locked ? "The browser keeps this tab silent until the user clicks somewhere in it." : undefined,
  });
  const pause = (playlist: any) =>
    playlist.update({
      playing: false,
      sounds: [...playlist.sounds]
        .filter((s: any) => s.playing)
        .map((s: any) => ({ _id: s.id, playing: false, pausedTime: s.sound?.currentTime ?? null })),
    });

  return {
    list_playlists({ query }) {
      const wanted = query.toLowerCase();
      const has = (name: string) => name.toLowerCase().includes(wanted);
      return game.playlists
        .filter((p: any) => p.visible)
        .map(describe)
        .filter((p: any) => has(p.name) || p.sounds.some((s: any) => has(s.name)));
    },

    async save_playlist({ playlistUuid, name, mode, sounds }) {
      const { hasAudioExtension, getDefaultSoundName } = foundry.audio.AudioHelper;
      const cls = CONFIG.Playlist.documentClass;
      let playlist = playlistUuid ? await owned(env, playlistUuid) : undefined;
      if (playlist && playlist.documentName !== "Playlist") throw new Error(`${playlistUuid} is not a playlist.`);
      if (!playlist && !name) throw new Error("A new playlist needs a name.");
      if (!playlist && !cls.canUserCreate(game.user)) throw new Error("This user may not make playlists.");

      const added: object[] = [];
      const last = Math.max(0, ...[...(playlist?.sounds ?? [])].map((s: any) => s.sort));
      const changed: any[] = [];
      for (const { path, volume, name: given, ...rest } of sounds) {
        if (path !== undefined && !hasAudioExtension(path)) throw new Error(`"${path}" is not an audio file. Nothing was saved.`);
        const title = given ?? (path && getDefaultSoundName(path));
        if (!title) throw new Error("Each sound needs a name or a path. Nothing was saved.");
        const existing = [...(playlist?.sounds ?? [])].find((s: any) => s.name.toLowerCase() === title.toLowerCase());
        const fields = {
          ...(path !== undefined && { path }),
          ...(volume !== undefined && { volume: toVolume(volume) }),
          ...(rest.repeat !== undefined && { repeat: rest.repeat }),
        };
        if (existing) changed.push({ doc: existing, before: existing.toObject(), fields });
        else if (path === undefined) throw new Error(`"${title}" is not in the playlist, and a new sound needs a path. Nothing was saved.`);
        else added.push({ name: title, volume: toVolume(50), sort: last + (added.length + 1) * CONST.SORT_INTEGER_DENSITY, ...fields });
      }
      const own = {
        ...(name && { name }),
        ...(mode && { mode: CONST.PLAYLIST_MODES[MODES[mode]] }),
      };

      if (!playlist) {
        playlist = await cls.create({ mode: CONST.PLAYLIST_MODES.SEQUENTIAL, sorting: CONST.PLAYLIST_SORT_MODES.MANUAL, ...own, sounds: added });
        if (!playlist) throw new Error("Foundry cancelled the creation.");
        undo.record(`create playlist ${playlist.name}`, [undo.created(playlist)]);
        return describe(playlist);
      }
      const withoutSounds = () => {
        const { sounds: _, ...rest } = playlist.toObject();
        return rest;
      };
      const before = withoutSounds();
      let made: any[] = [];
      try {
        if (Object.keys(own).length) await playlist.update(own);
        if (changed.length) await playlist.updateEmbeddedDocuments("PlaylistSound", changed.map(({ doc, fields }) => ({ _id: doc.id, ...fields })));
        if (added.length) made = await playlist.createEmbeddedDocuments("PlaylistSound", added);
      } finally {
        undo.record(`edit playlist ${playlist.name}`, [
          undo.updated(playlist, before, withoutSounds()),
          ...changed.map(({ doc, before }) => undo.updated(doc, before)),
          ...made.map(undo.created),
        ]);
      }
      return describe(playlist);
    },

    async play_sound({ uuid, action }) {
      if (!uuid) {
        if (action !== "stop" && action !== "pause") throw new Error(`Say what to ${action === "play" ? "play" : "skip in"}.`);
        for (const p of game.playlists.filter((p: any) => p.isOwner && p.playing)) await (action === "stop" ? p.stopAll() : pause(p));
        return nowPlaying();
      }
      const doc = await owned(env, uuid);
      const sound = doc.documentName === "PlaylistSound" ? doc : undefined;
      const playlist = sound ? doc.parent : doc;
      if (playlist.documentName !== "Playlist") throw new Error(`${uuid} is not a playlist or a sound in one.`);

      if (action === "next" || action === "previous") {
        if (!playlist.playing) throw new Error(`${playlist.name} is not playing.`);
        if (!(await playlist.playNext(undefined, { direction: action === "next" ? 1 : -1 }))) {
          throw new Error(`${playlist.name} plays its sounds side by side, so there is no ${action} one.`);
        }
      } else if (sound) {
        if (action === "play") await playlist.playSound(sound);
        else if (action === "stop") await playlist.stopSound(sound);
        else if (sound.playing) await sound.update({ playing: false, pausedTime: sound.sound?.currentTime ?? null });
      } else if (action === "play") {
        if (!playlist.sounds.size) throw new Error(`${playlist.name} has no sounds.`);
        if (playlist.mode === CONST.PLAYLIST_MODES.DISABLED) throw new Error(`${playlist.name} is a soundboard. Choose one of its sounds to play.`);
        await playlist.playAll();
      } else await (action === "stop" ? playlist.stopAll() : pause(playlist));
      return nowPlaying();
    },
  };
}
