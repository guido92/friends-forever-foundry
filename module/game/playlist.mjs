import { FFGame, SYSTEM_ID } from "./ff-game.mjs";
import { commonsTrack, fileTrack, linkTrack, searchCommons } from "./playlist-sources.mjs";

export const TRACKS_PER_PLAYER = 20;
const STATE = "playlistTavolo";
const REQUEST = "playlistRequest";
const SOURCE_ID = /^[a-z0-9_-]{1,64}$/;
const activeGM = () => game.users.activeGM?.isSelf;

export class FFPlaylist {
  static #work = Promise.resolve();

  static get state() {
    const state = game.settings.get(SYSTEM_ID, STATE);
    if (!state?.tracks.some((track) => track.job)) return state;
    // Le vecchie richieste senza un audio associato non contano come brani.
    const playlist = game.playlists.get(state.id);
    return {
      ...state,
      tracks: state.tracks.filter((track) => !track.job || track.path || (playlist && FFPlaylist.#findSound(playlist, track))),
    };
  }

  static get native() { return game.playlists.get(game.settings.get(SYSTEM_ID, STATE)?.id); }

  static register() {
    const fields = foundry.data.fields;
    game.settings.register(SYSTEM_ID, STATE, {
      scope: "world", config: false, type: new fields.ObjectField({ nullable: true, initial: null }),
      onChange: () => Hooks.callAll("ffPlaylistChanged"),
    });
  }

  static ready() {
    Hooks.on("createChatMessage", (message, _options, userId) => {
      const request = message.getFlag(SYSTEM_ID, REQUEST);
      if (!activeGM() || !request || !message.whisper.includes(game.user.id)) return;
      const user = game.users.get(userId);
      if (!user) return;
      void FFPlaylist.#dispatch(user, request).catch((error) => FFPlaylist.#report(user, error));
    });
    const refresh = (playlist) => {
      if (playlist?.id === FFPlaylist.state?.id) Hooks.callAll("ffPlaylistChanged");
    };
    Hooks.on("updatePlaylist", refresh);
    Hooks.on("deletePlaylist", refresh);
    Hooks.on("updatePlaylistSound", (sound) => refresh(sound.parent));
    Hooks.on("deletePlaylistSound", (sound) => refresh(sound.parent));
  }

  static canContribute(user = game.user) {
    const players = FFGame.state?.players;
    return !!user && (!players?.length || players.some((player) => player.userId === user.id));
  }

  static search(query) {
    return searchCommons(query);
  }

  static async request(op, id, source = {}) {
    const gm = game.users.activeGM;
    if (!gm) throw new Error("Serve un GM connesso per modificare la playlist.");
    const request = { ...source, op, id, playlist: FFPlaylist.native?.id ?? null };
    if (gm.isSelf) return FFPlaylist.#dispatch(game.user, request);
    await ChatMessage.create({
      content: "Richiesta di modifica alla playlist del Tavolo.",
      whisper: [gm.id],
      flags: { [SYSTEM_ID]: { [REQUEST]: request } },
    });
  }

  static #serial(task) {
    const run = FFPlaylist.#work.then(() => {
      if (!activeGM()) throw new Error("Serve il GM attivo per gestire la playlist.");
      return task();
    });
    FFPlaylist.#work = run.catch(() => {});
    return run;
  }

  static #dispatch(user, request) {
    return FFPlaylist.#serial(async () => {
      let playlist = FFPlaylist.native;
      if (request.playlist != null && playlist?.id !== request.playlist) throw new Error("La playlist è cambiata. Riapri il pannello Playlists.");
      if (!playlist && request.op !== "add") return;
      if (typeof request.id !== "string" || !SOURCE_ID.test(request.id)) throw new Error("Seleziona un brano tra i risultati.");
      const state = playlist ? structuredClone(FFPlaylist.state) : { id: null, tracks: [] };
      const tracks = state.tracks;
      const idx = tracks.findIndex((track) => track.userId === user.id && track.id === request.id);
      const existing = tracks[idx];
      if (request.op === "remove") {
        if (!existing) return;
        const sound = FFPlaylist.#findSound(playlist, existing);
        if (sound) await playlist.deleteEmbeddedDocuments("PlaylistSound", [sound.id]);
        tracks.splice(idx, 1);
      } else if (request.op === "add") {
        if (existing) return;
        if (!FFPlaylist.canContribute(user)) throw new Error("Devi sederti a questo Tavolo per aggiungere brani.");
        if (tracks.filter((track) => track.userId === user.id).length >= TRACKS_PER_PLAYER) throw new Error("Hai già scelto 20 brani.");
        if (tracks.length >= 200) throw new Error("La playlist del Tavolo è piena.");
        const { id, title, artist, path, creditUrl, license } = await FFPlaylist.#resolveTrack(user, request);
        if (tracks.some((track) => track.userId === user.id && track.path === path)) return;
        const track = { id, title, artist, path, creditUrl, license, userId: user.id };
        if (!playlist) {
          playlist = await FFPlaylist.#createNative();
          state.id = playlist.id;
          // Conserva la playlist appena creata anche se il primo allegato non va a buon fine.
          await game.settings.set(SYSTEM_ID, STATE, { id: state.id, tracks: [] });
        }
        await FFPlaylist.#addSound(playlist, track);
        tracks.push(track);
      } else return;
      await game.settings.set(SYSTEM_ID, STATE, state);
    });
  }

  static #resolveTrack(user, request) {
    if (request.kind === "commons") return commonsTrack(request.id);
    if (request.kind === "link") return linkTrack(request.id, request.url, request.title);
    if (request.kind === "file") {
      if (!user.isGM) throw new Error("I file del mondo si scelgono dal profilo GM.");
      return fileTrack(request.id, request.path);
    }
    throw new Error("Scegli un brano da Wikimedia Commons, un link audio o un file.");
  }

  static async #report(user, error) {
    try {
      if (user.isSelf) ui.notifications.warn(error.message);
      else await ChatMessage.create({
        content: foundry.utils.escapeHTML(error.message),
        whisper: [user.id],
      });
    } catch (failure) {
      console.error("Friends Forever | notifica playlist", failure);
    }
  }

  static #findSound(playlist, track) {
    return playlist.sounds.find((sound) => {
      const origin = sound.getFlag(SYSTEM_ID, "playlistTrack");
      return origin?.id === track.id && origin?.userId === track.userId;
    });
  }

  static async #addSound(playlist, track) {
    if (!FFPlaylist.#findSound(playlist, track)) await playlist.createEmbeddedDocuments("PlaylistSound", [{
      name: track.artist ? `${track.title} — ${track.artist}` : track.title,
      ...(track.creditUrl ? { description: [track.artist, track.license, track.creditUrl].filter(Boolean).join(" · ") } : {}),
      path: track.path,
      volume: 0.5,
      flags: { [SYSTEM_ID]: { playlistTrack: { id: track.id, userId: track.userId } } },
    }]);
  }

  static newPlaylist() {
    return FFPlaylist.#serial(async () => {
      const old = FFPlaylist.native;
      if (old?.playing) await old.stopAll();
      const playlist = await FFPlaylist.#createNative();
      await game.settings.set(SYSTEM_ID, STATE, { id: playlist.id, tracks: [] });
    });
  }

  static #createNative() {
    return Playlist.create({
      name: `Friends Forever · ${new Intl.DateTimeFormat("it-IT", { dateStyle: "short", timeStyle: "short" }).format(new Date())}`,
      mode: CONST.PLAYLIST_MODES.SHUFFLE,
    });
  }

  static playback(start) {
    return FFPlaylist.#serial(async () => {
      const playlist = FFPlaylist.native;
      if (!playlist) throw new Error("Crea prima una playlist per il Tavolo.");
      if (!start) return playlist.stopAll();
      if (!playlist.sounds.size) throw new Error("Non ci sono ancora brani pronti.");
      if (playlist.mode !== CONST.PLAYLIST_MODES.SHUFFLE) await playlist.update({ mode: CONST.PLAYLIST_MODES.SHUFFLE });
      return playlist.playAll();
    });
  }
}
