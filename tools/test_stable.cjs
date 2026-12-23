// Run with Node.js 22+ from a checkout. No accounts, files or network services required.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { readFileSync } = require("node:fs");
const source = file => readFileSync(`${__dirname}/${file}.js`, "utf8");
const compile = (dependencies, body) => new Function(...Object.keys(dependencies), body)(...Object.values(dependencies));

test("update checks run at startup, every two hours and on overdue resume", async () => {
  let now = 1e8;
  let timer;
  let requests = 0;
  let installs = 0;
  const results = [];
  const electron = { powerMonitor: new EventEmitter(), app: new EventEmitter() };
  const updater = compile({
    Date: { now: () => now },
    setTimeout: (fn, ms) => timer = { fn, ms },
    clearTimeout: handle => { if (timer === handle) timer = null; },
    import_electron15: electron,
    check: async () => ({ configured: true, current: "1", available: true, error: ++requests === 2 ? "offline" : "" }),
    install2: async () => { installs++; throw Error("unavailable"); },
    win: { isDestroyed: () => false },
    send3: (key, info) => results.push(key)
  }, `${source("update_scheduler")}\nreturn { startUpdateChecks, checkForRelease, installRelease };`);
  updater.startUpdateChecks();
  updater.startUpdateChecks();
  assert.equal(electron.powerMonitor.listenerCount("resume"), 1);
  assert.equal(timer.ms, 4000);
  now += timer.ms;
  const starting = timer.fn();
  await Promise.all([starting, updater.checkForRelease()]);
  assert.equal(requests, 1);
  assert.equal(timer.ms, 7200000);
  now += 1800000;
  electron.powerMonitor.emit("resume");
  assert.equal(timer.ms, 5400000);
  now += timer.ms;
  await timer.fn();
  assert.equal(requests, 2);
  assert.equal(results.length, 1);
  assert.equal(timer.ms, 7200000);
  now += 5 * 3600000;
  electron.powerMonitor.emit("resume");
  assert.equal(timer.ms, 0);
  await timer.fn();
  assert.equal(requests, 3);
  assert.deepEqual(results, ["updateChecked", "updateChecked"]);
  assert.equal(installs, 0);
  await assert.rejects(updater.installRelease, /unavailable/);
  await timer.fn();
  assert.equal(requests, 4);
  electron.app.emit("will-quit");
  assert.equal(timer, null);
  assert.equal(electron.powerMonitor.listenerCount("resume"), 0);
});

function page() {
  const reloads = [], seeks = [];
  const advance = compile({
    logHiccups: () => {},
    seekOnPage: at => seeks.push(at),
    heal: async (id, at) => reloads.push(at)
  }, `${source("youtube_recovery")}
    const expectedId = "test";
    const stall = newPageWatch();
    return (ms, fields) => {
      const s = {id: expectedId, t: 31, d: 120, st: 1, waiting: false, ...fields};
      watchPageProgress(s, 1e8 + ms);
      return s;
    };`);
  return { advance, reloads, seeks };
}

test("stuck media can still report PLAYING, and a single reload is rate-limited", () => {
  const { advance, reloads } = page();
  const blocked = { waiting: true, mediaTrace: { time: 31 } };
  advance(0);
  advance(500, blocked);
  assert.equal(advance(1500, { ...blocked, t: 33 }).prepareDirect, undefined);
  assert.equal(advance(2000, { ...blocked, t: 33 }).prepareDirect, true);
  assert.equal(advance(4000, blocked).prepareDirect, undefined);
  assert.deepEqual(reloads, []);
  advance(5000, blocked);
  advance(28000, blocked);
  assert.deepEqual(reloads, [31]);
  advance(29000, { t: 32 });
  advance(29500, { t: 32, st: 3 });
  assert.equal(advance(30000, { t: 32, st: 3 }).prepareDirect, true);
});

test("ads, pauses, other tracks and sign-in requests do not trigger a fallback", () => {
  for (const state of [{ ad: true }, { st: 2 }, { id: "next" }, { err: "unavailable" }]) {
    const { advance, reloads } = page();
    for (let ms = 0; ms < 12000; ms += 500)
      assert.equal(advance(ms, { waiting: true, ...state }).prepareDirect, undefined);
    assert.deepEqual(reloads, []);
  }
  const { advance, reloads } = page();
  const login = { st: -1, t: 0, loginRequired: true, err: "login" };
  assert.equal(advance(0, login).needsLogin, undefined);
  assert.equal(advance(2000, login).needsLogin, true);
  assert.deepEqual(reloads, []);
});

test("unexpected time reset preserves position, normal initial startup is left alone", () => {
  const { advance, seeks } = page();
  advance(0, { t: 0, st: -1 });
  advance(500, { t: 0.5 });
  advance(31000);
  assert.equal(advance(31500, { t: 0, waiting: true }).t, 31);
  assert.equal(advance(32000, { t: 0.3 }).prepareDirect, undefined);
  advance(32500, { t: 0.8 });
  assert.deepEqual(seeks, [31]);
  assert.equal(advance(33000, { t: 31.25 }).waiting, false);
});

test("a pause or a new track cancels a pending direct URL without stopping the new engine", async () => {
  for (const action of ["pause", "seek", "next"]) {
    let resolveUrl;
    const commands = [];
    const recover = compile({ api: {
      directUrl: () => new Promise(resolve => { resolveUrl = resolve; }),
      ytCommand: cmd => commands.push(cmd)
    } }, `${source("direct_recovery")}\nreturn recoverDirect;`);
    const player = { current: { source: "yt" }, isYt: true, loadSeq: 1, buffering: true };
    const pending = recover(player, 31);
    if (action === "pause") player.userPaused = true;
    if (action === "next") player.loadSeq++;
    player.recovery.abort();
    resolveUrl("test");
    await pending;
    assert.deepEqual(commands, []);
    assert.equal(player.recovery, null);
  }
});

test("a stream that ignores seeks cannot restart the song from zero", () => {
  const { advance, reloads } = page();
  advance(0);
  advance(500, { waiting: true });
  advance(5000, { waiting: true });
  assert.deepEqual(reloads, [31]);
  for (let i = 0; i <= 15; i++) {
    const state = advance(5500 + 1000 * i, { t: i });
    assert.equal(state.restoring, true);
    assert.equal(state.t, 31);
  }
  assert.equal(advance(21500, { t: 16 }).cannotResume, true);
});

function radio(store, fetch, history = []) {
  return compile({
    getStore: () => store, saveStore: patch => Object.assign(store, patch),
    encrypt: () => "enc:dummy", decrypt: () => "dummy",
    import_electron2: { safeStorage: { isEncryptionAvailable: () => true } },
    import_electron15: { app: { getVersion: () => "1.0" } },
    t: x => x, send3() {}, fetch, setTimeout: fn => fn(),
    load4: () => history, list: () => [], load6: () => [],
    normalize: name => name.toLowerCase(), primaryArtist: name => name.toLowerCase(),
    trackKey: track => [track.artist, track.title].join("-").toLowerCase(),
    dislikeFilter: () => ({ artists: new Set(), tracks: new Set() })
  }, `${source("listenbrainz_account")}
      ${source("listenbrainz_recommendations")}
      return { connectListenBrainz, resetListenBrainzAccount, listenBrainzStatus,
        submitListenBrainz, setListenBrainzSubmission, recommendations };`);
}
const json = value => new Response(JSON.stringify(value), { status: 200 });
const mbid = "01234567-89ab-cdef-1234-56789abcdef0";
const metadata = { [mbid]: { artist: { name: "Someone" }, recording: { name: "New", length: 180000 } } };

test("a new profile with no ListenBrainz recommendations still uses local listening history", async () => {
  const store = { listenBrainz: { user: "new" } };
  let lookups = 0;
  const api = radio(store, async (url, options) => {
    assert.equal(options.headers.Authorization, undefined);
    if (url.pathname.endsWith("/listens")) return json({ payload: { listens: [] } });
    if (url.pathname.includes("/cf/")) return new Response(null, { status: 204 });
    if (url.host === "musicbrainz.org") {
      lookups++;
      if (url.searchParams.get("query").includes("Busy")) return new Response("", { status: 503 });
      return json({ artists: [{ name: "Artist", id: mbid }] });
    }
    if (url.pathname.includes("/lb-radio/")) return json({ similar: [{ recording_mbid: mbid }] });
    if (url.pathname.includes("/metadata/")) return json(metadata);
    throw Error("unexpected API");
  }, ["Artist", "Busy", "Artist"].map(artist => ({ track: { title: "Old", artist }, at: Date.now() })));
  const first = await api.recommendations(false);
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].title, "New");
  assert.equal(first.items[0].durationSec, 180);
  assert.equal(first.personalCount, 0);
  assert.equal(first.connected, true);
  assert.equal(lookups, 3);
  assert.deepEqual(await api.recommendations(false), first);
  assert.equal(lookups, 3);
  await api.recommendations(true);
  assert.equal(lookups, 6);
});

test("personal recommendations survive an outage and disappear on disconnect", async () => {
  const store = { listenBrainz: { user: "test" } };
  const profile = radio(store, async (url, options) => {
    assert.equal(options.headers.Authorization, undefined);
    if (url.pathname.endsWith("/listens")) return json({ payload: { listens: [] } });
    if (url.pathname.includes("/cf/")) return json({ payload: { mbids: [{ recording_mbid: mbid }] } });
    return json(metadata);
  });
  const first = await profile.recommendations(false);
  assert.equal(first.personalCount, 1);
  assert.equal(store.listenBrainzMix.tracks.length, 1);
  const restart = radio(store, async () => { throw Error("offline"); });
  const cached = await restart.recommendations(true);
  assert.equal(cached.personalCount, 1);
  assert.equal(cached.savedProfile, true);
  assert.equal(cached.profileUnavailable, true);
  restart.resetListenBrainzAccount(undefined);
  assert.equal(store.listenBrainzMix, undefined);
  assert.equal((await restart.recommendations(false)).items.length, 0);
});

test("the account has to opt in, only one listen is sent, and invalidation stops submissions", async () => {
  let count = 0;
  const store = {};
  const api = radio(store, async (url, opts) => {
    assert.equal(new URL(url).origin, "https://api.listenbrainz.org");
    assert.equal(opts.redirect, "error");
    if (url.endsWith("/validate-token")) return json({ valid: true, user_name: "new" });
    assert(url.endsWith("/submit-listens"));
    const submitted = JSON.parse(opts.body);
    assert.equal(submitted.listen_type, "single");
    assert.equal(submitted.payload.length, 1);
    assert.equal(submitted.payload[0].track_metadata.artist_name, "Artist");
    assert(!opts.body.includes("private-path"));
    return ++count === 1 ? json({ status: "ok" }) : new Response("", { status: 401 });
  });
  const track = { artist: "Artist", title: "Music", streamUrl: "private-path" };
  const start = Date.now() - 500000;
  const status = await api.connectListenBrainz("demo", false);
  assert.deepEqual(status, { connected: true, user: "new", submit: false, needsToken: false, lastSend: null });
  assert.equal(store.listenBrainz.tokenEnc, "enc:dummy");
  await api.submitListenBrainz(track, start);
  assert.equal(count, 0);
  api.setListenBrainzSubmission(true);
  await Promise.all([api.submitListenBrainz(track, start), api.submitListenBrainz(track, start)]);
  await api.submitListenBrainz(track, start);
  assert.equal(count, 1);
  await api.submitListenBrainz(track, start + 90000);
  assert.equal(api.listenBrainzStatus().needsToken, true);
  assert.equal(api.listenBrainzStatus().submit, false);
  assert.equal(store.listenBrainz.tokenEnc, undefined);
  await api.submitListenBrainz(track, start + 180000);
  assert.equal(count, 2);
});

test("Last.fm remains independent and suppresses repeated submissions within one hour", async () => {
  let now = 1e8;
  const store = {};
  let accepted = 0;
  const scrobble = compile({
    getStore: () => store, saveStore: data => Object.assign(store, data), trackParams: x => x,
    trackKey: track => track.title, creds: () => ({ sk: "test", user: "listener" }),
    Date: { now: () => now },
    call: async () => { accepted++; return { scrobbles: { "@attr": { accepted: 1 } } }; }
  }, `${source("scrobble_repeat_limit")}\nreturn scrobble;`);
  const track = { title: "Song", artist: "Artist" };
  for (let i = 0; i < 110; i++) {
    await scrobble(track, now - 30000);
    now += 30000;
  }
  assert.equal(accepted, 1);
  await scrobble({ ...track, title: "Other" }, now - 30000);
  assert.equal(accepted, 2);
  now += 300000;
  await scrobble(track, now - 30000);
  assert.equal(accepted, 3);
});
