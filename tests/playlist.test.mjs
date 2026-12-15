import assert from "node:assert/strict";
import { test } from "node:test";
import { FFPlaylist, TRACKS_PER_PLAYER } from "../module/game/playlist.mjs";

test("la playlist nasce dal primo brano prima della partita e Foundry riproduce i file", { timeout: 10000 }, async (t) => {
  const settings = new Map([["playlistTavolo", null], ["partita", { players: [{ userId: "anna" }] }]]);
  const callbacks = new Map();
  const events = [];
  const gm = { id: "gm", isSelf: true, isGM: true };
  const anna = { id: "anna", isSelf: false };
  const observer = { id: "observer", isSelf: false };
  const players = new Map([gm, anna, observer].map((user) => [user.id, user]));
  const playlists = new Map();
  const sounds = [];
  sounds.size = 0;
  const mockPlaylist = {
    id: "native-playlist", playing: false, sounds,
    async createEmbeddedDocuments(kind, docs) {
      assert.equal(kind, "PlaylistSound");
      docs.forEach((doc) => sounds.push({ ...doc, id: doc.flags["friends-forever"].playlistTrack.id, getFlag: (scope, key) => doc.flags[scope][key] }));
      sounds.size = sounds.length;
    },
    async deleteEmbeddedDocuments(kind, ids) {
      assert.equal(kind, "PlaylistSound");
      for (const id of ids) sounds.splice(sounds.findIndex((sound) => sound.id === id), 1);
      sounds.size = sounds.length;
    },
    async playAll() { this.playing = true; },
    async stopAll() { this.playing = false; },
  };
  let notify;
  const broadcasts = [];
  Object.assign(globalThis, {
    CONST: { PLAYLIST_MODES: { SHUFFLE: 1 } },
    Hooks: { on: (hook, fn) => callbacks.set(hook, fn) },
    foundry: { utils: { escapeHTML: (message) => message } },
    Playlist: { async create(data) { Object.assign(mockPlaylist, data); playlists.set(mockPlaylist.id, mockPlaylist); return mockPlaylist; } },
    ChatMessage: { async create(doc) { broadcasts.push(doc); notify?.(); } },
    game: { user: gm, users: Object.assign(players, { activeGM: gm }), playlists,
      settings: { get: (_system, key) => settings.get(key), async set(_system, key, value) { settings.set(key, value); events.shift()?.(); } },
    },
  });
  const stateChange = () => new Promise((complete) => events.push(complete));
  const request = (who, op, id, extra = {}) => callbacks.get("createChatMessage")({
    whisper: [gm.id], getFlag: () => ({ op, id, playlist: mockPlaylist.id, ...extra }),
  }, {}, who.id);

  FFPlaylist.ready();
  const denied = new Promise((resolve) => { notify = resolve; });
  request(observer, "add", "link", { playlist: null, kind: "link", url: "https://example.org/track.mp3", userId: anna.id });
  await denied;
  assert.deepEqual(broadcasts[0].whisper, [observer.id]);
  assert.equal(FFPlaylist.native, undefined);
  settings.set("partita", null);

  const sourcePath = "https://upload.wikimedia.org/wikipedia/commons/transcoded/a/ab/Brano.oga/Brano.oga.mp3";
  const wikiPage = {
    pageid: 42, title: "File:Brano.oga",
    videoinfo: [{
      mediatype: "AUDIO", url: "https://upload.wikimedia.org/wikipedia/commons/a/ab/Brano.oga",
      derivatives: [{ src: sourcePath.replace("https:", ""), type: "audio/mpeg" }],
    }],
  };
  const wikiCalls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const endpoint = new URL(url);
    assert.equal(endpoint.hostname, "commons.wikimedia.org");
    assert.equal(options.credentials, "omit");
    assert.equal(endpoint.searchParams.get("origin"), "*");
    assert.equal(endpoint.searchParams.get("prop"), "videoinfo");
    wikiCalls.push(endpoint.searchParams);
    return Response.json({ query: { pages: [wikiPage] } });
  });
  const { tracks: results } = await FFPlaylist.search("Brano");
  assert.equal(wikiCalls[0].get("gsrsearch"), "Brano filetype:audio");
  assert.deepEqual(results.map(({ id, title, path }) => ({ id, title, path })), [{ id: "commons-42", title: "Brano", path: sourcePath }]);

  const added = Promise.all([stateChange(), stateChange()]);
  request(anna, "add", "commons-42", { playlist: null, kind: "commons" });
  await added;
  assert.equal(wikiCalls[1].get("pageids"), "42");
  assert.equal(FFPlaylist.state.tracks[0].userId, anna.id);
  assert.equal(sounds[0].path, sourcePath);
  assert.match(sounds[0].description, /commons\.wikimedia\.org/);

  const linked = stateChange();
  request(anna, "add", "my-link", { kind: "link", url: "https://example.org/alternate.mp3", title: "Versione alternativa" });
  await linked;
  assert.equal(sounds[1].name, "Versione alternativa");
  assert.equal(sounds[1].path, "https://example.org/alternate.mp3");
  request(anna, "add", "duplicate", { kind: "link", url: "https://example.org/alternate.mp3" });
  await FFPlaylist.request("add", "existing-file", { kind: "file", path: "audio/Brano%20caricato.ogg" });
  assert.equal(sounds.length, 3);
  assert.equal(sounds[2].path, "audio/Brano%20caricato.ogg");
  await assert.rejects(FFPlaylist.request("add", "video-page", { kind: "link", url: "https://www.youtube.com/watch?v=123" }), /link HTTPS diretto/);
  await FFPlaylist.playback(true);
  assert.equal(mockPlaylist.playing, true);
  await FFPlaylist.playback(false);
  assert.equal(mockPlaylist.playing, false);

  const saved = settings.get("playlistTavolo");
  saved.tracks[0].job = "completed-before-upgrade";
  delete saved.tracks[0].path;
  saved.tracks.push(...Array.from({ length: TRACKS_PER_PLAYER }, (_, i) => ({
    id: `pending-${i}`, userId: anna.id, job: `job-${i}`, failed: i % 2 === 0,
  })));
  assert.equal(FFPlaylist.state.tracks.length, 3);
  assert.equal(sounds.length, 3);
  const removed = stateChange();
  request(anna, "remove", "commons-42");
  await removed;
  assert.deepEqual(FFPlaylist.state.tracks.map((track) => track.id), ["my-link", "existing-file"]);
  assert.deepEqual(sounds.map((sound) => sound.id), ["my-link", "existing-file"]);

  FFPlaylist.state.tracks.push(...Array.from({ length: TRACKS_PER_PLAYER - 1 }, (_, i) => ({ id: `slot-${i}`, userId: anna.id })));
  const full = new Promise((resolve) => { notify = resolve; });
  request(anna, "add", "extra-link", { kind: "link", url: "https://example.org/track.mp3" });
  await full;
  assert.match(broadcasts.at(-1).content, /20 brani/);
});
