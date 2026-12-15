import { FFPlaylist, TRACKS_PER_PLAYER } from "../game/playlist.mjs";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;
const { FilePicker } = foundry.applications.apps;

export class FFPlaylistApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static instance;

  static DEFAULT_OPTIONS = {
    id: "friends-forever-playlist",
    classes: ["friends-forever", "ff-playlist"],
    window: { title: "Playlist del Tavolo", icon: "fa-solid fa-music", resizable: true, minimizable: true },
    position: { width: 550, height: 620 },
    actions: {
      addTrack: FFPlaylistApp.onTrack,
      removeTrack: FFPlaylistApp.onTrack,
      addLink: FFPlaylistApp.onLink,
      addFile: FFPlaylistApp.onFile,
      newPlaylist: FFPlaylistApp.onNew,
      togglePlayback: FFPlaylistApp.onPlayback,
    },
  };

  static PARTS = {
    body: { template: "systems/friends-forever/templates/tavolo/playlist.hbs", scrollable: [".ff-playlist-body"] },
  };

  query = "";
  results = [];
  searchMessage = "";
  searching = false;
  busy = false;

  static open() {
    const app = FFPlaylistApp.instance ??= new FFPlaylistApp();
    app.render({ force: true });
    app.bringToFront?.();
    return app;
  }

  static refresh() {
    if (FFPlaylistApp.instance?.rendered) FFPlaylistApp.instance.render();
  }

  async _prepareContext() {
    const playlist = FFPlaylist.native;
    const state = FFPlaylist.state;
    const mine = playlist ? state.tracks.filter((track) => track.userId === game.user.id) : [];
    const isManager = !!game.users.activeGM?.isSelf;
    return {
      isManager,
      hasPlaylist: !!playlist, playing: !!playlist?.playing, ready: playlist?.sounds.size ?? 0,
      name: playlist?.name, cap: TRACKS_PER_PLAYER, count: mine.length,
      canAdd: FFPlaylist.canContribute() && mine.length < TRACKS_PER_PLAYER,
      mine,
      query: this.query, searchMessage: this.searchMessage, busy: this.busy, searching: this.searching,
      results: this.results.map((track) => ({ ...track, added: mine.some((chosen) => chosen.id === track.id) })),
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const form = this.element.querySelector(".ff-playlist-search");
    form?.elements.q.addEventListener("input", (event) => { this.query = event.target.value; });
    form?.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (this.searching) return;
      const query = this.query.trim();
      if (query.length < 2) return;
      this.searching = true;
      this.results = [];
      this.searchMessage = "Ricerca in corso…";
      this.render();
      try {
        const { tracks } = await FFPlaylist.search(query);
        this.results = tracks;
        this.searchMessage = tracks.length ? "" : "Nessun brano trovato. Prova con un altro titolo o artista.";
      } catch (error) {
        this.searchMessage = error.message;
      } finally {
        this.searching = false;
        FFPlaylistApp.refresh();
      }
    });
  }

  async #perform(task) {
    if (this.busy) return;
    this.busy = true;
    this.render();
    try { await task(); }
    catch (error) { ui.notifications.warn(error.message); }
    finally {
      this.busy = false;
      FFPlaylistApp.refresh();
    }
  }

  static async onTrack(_event, target) {
    const operation = target.dataset.action === "addTrack" ? "add" : "remove";
    const id = target.dataset.track;
    await this.#perform(() => FFPlaylist.request(operation, id, { kind: target.dataset.kind }));
  }

  static async onLink() {
    const data = await DialogV2.prompt({
      window: { title: "Aggiungi link audio" },
      content: '<label>Link diretto al file audio <input type="url" name="url" required maxlength="2048" placeholder="https://…/brano.mp3"></label><label>Titolo (facoltativo) <input type="text" name="title" maxlength="180"></label>',
      ok: { label: "Aggiungi", callback: (_event, button) => ({ url: button.form.elements.url.value, title: button.form.elements.title.value }) },
      rejectClose: false,
    });
    if (data) await this.#perform(() => FFPlaylist.request("add", foundry.utils.randomID(24).toLowerCase(), { kind: "link", ...data }));
  }

  static onFile() {
    const picker = new FilePicker({
      type: "audio",
      activeSource: "data",
      callback: (path) => this.#perform(() => FFPlaylist.request("add", foundry.utils.randomID(24).toLowerCase(), { kind: "file", path })),
    });
    picker.render({ force: true });
  }

  static async onNew() {
    if (FFPlaylist.native && !await DialogV2.confirm({
      window: { title: "Nuova playlist del Tavolo" },
      content: "<p>La playlist attuale resterà nella scheda Playlist di Foundry. Il Tavolo passerà a una nuova lista con i contatori a zero.</p>",
      rejectClose: false,
    })) return;
    await this.#perform(FFPlaylist.newPlaylist);
  }

  static async onPlayback() {
    await this.#perform(() => FFPlaylist.playback(!FFPlaylist.native?.playing));
  }
}
