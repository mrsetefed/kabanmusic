var DISCOVERY_DAY = 864e5;
var DISCOVERY_CACHE_AGE = 3 * DISCOVERY_DAY;
var DISCOVERY_ARTISTS = 8;
var DISCOVERY_PER_SEED = 8;
var DISCOVERY_MBID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
var discoveryRequestSlots = new Map();
var discoveryBackoff = new Map();
var discoveryRefresh = null;

function discoveryProfile(now) {
  const disliked = dislikeFilter();
  const known = new Set();
  const tracks = new Map();
  const addTrack = (track, weight) => {
    if (typeof track?.artist !== "string" || typeof track.title !== "string") return;
    const song = trackKey(track);
    const artist = normalize(track.artist);
    known.add(song);
    if (!artist || !normalize(track.title) || disliked.artists.has(primaryArtist(track.artist)) ||
        disliked.tracks.has(song)) return;
    if ((tracks.get(song)?.weight ?? 0) < weight) {
      tracks.set(song, { artist, name: track.artist, weight });
    }
  };
  for (const { track, at } of load4()) {
    const age = Math.max(0, (now - (at || 0)) / DISCOVERY_DAY);
    addTrack(track, 1 + Math.max(0, 1 - age / 90));
  }
  for (const { track } of list()) addTrack(track, 2.5);
  if (!tracks.size) {
    for (const playlist of load6().filter((p) => !p.system)) {
      for (const track of playlist.tracks) addTrack(track, 1);
    }
  }

  // Each song contributes once. Several different songs can raise an artist's weight.
  const artists = new Map();
  for (const track of tracks.values()) {
    const artist = artists.get(track.artist) ?? { name: track.name, weights: [] };
    artist.weights.push(track.weight);
    artists.set(track.artist, artist);
  }
  const seeds = [...artists].map(([artist, { name, weights }]) => ({
    artist,
    name,
    weight: weights.sort((a, b) => b - a).slice(0, 4).reduce((sum, n) => sum + n, 0)
  })).sort((a, b) => b.weight - a.weight).slice(0, DISCOVERY_ARTISTS);
  return { seeds, known, disliked };
}

async function discoveryFetch(url) {
  const host = url.hostname;
  const slot = Math.max(Date.now(), discoveryRequestSlots.get(host) ?? 0);
  discoveryRequestSlots.set(host, slot + (host === "musicbrainz.org" ? 1600 : 1150));
  const wait = slot - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  if (Date.now() < (discoveryBackoff.get(host) ?? 0)) throw new Error(`${host}: HTTP 429`);
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": `KabanMusic/${import_electron15.app.getVersion()} (https://github.com/mrsetefed/kabanmusic)`
    },
    signal: AbortSignal.timeout(6500)
  });
  if (response.status === 429) {
    const seconds = Number(response.headers.get("X-RateLimit-Reset-In") || response.headers.get("Retry-After"));
    discoveryBackoff.set(host, Date.now() + (seconds > 0 ? seconds : 60) * 1000);
  }
  return response;
}

async function discoveryJson(url, params) {
  if (params) url.search = new URLSearchParams(params);
  let response = await discoveryFetch(url);
  if ([502, 503, 504].includes(response.status)) response = await discoveryFetch(url);
  if (!response.ok) throw new Error(`${url.hostname}: HTTP ${response.status}`);
  return response.json();
}

async function discoveryRadio(seed) {
  const search = new URL("https://musicbrainz.org/ws/2/artist");
  const literal = seed.name.replace(/[\\"]/g, "\\$&");
  search.search = new URLSearchParams({ query: `artist:"${literal}" OR alias:"${literal}"`, fmt: "json", limit: "12" });
  const { artists } = await discoveryJson(search);
  const exact = artists.find((a) => normalize(a.name) === seed.artist);
  const match = exact ?? artists.find((a) => a.aliases?.some((alias) => normalize(alias.name) === seed.artist));
  if (!DISCOVERY_MBID.test(match?.id ?? "")) return [];
  const url = new URL(`https://api.listenbrainz.org/1/lb-radio/artist/${match.id}`);
  url.search = new URLSearchParams({
    mode: "easy", max_similar_artists: "6", max_recordings_per_artist: "3", pop_begin: "55", pop_end: "100"
  });
  const radio = await discoveryJson(url);
  const similar = Object.entries(radio).flatMap(([artist, recordings]) =>
    artist === match.id || !Array.isArray(recordings) ? [] : [
      recordings.filter((r) => DISCOVERY_MBID.test(r.recording_mbid))
        .sort((a, b) => b.total_listen_count - a.total_listen_count)
    ]
  );
  const tracks = [];
  for (let index = 0; index < 3; index++) {
    for (const recordings of similar) {
      if (recordings[index]) tracks.push(recordings[index]);
    }
  }
  return tracks;
}

async function refreshDiscovery(seeds, force) {
  const now = Date.now();
  const cache = new Map(Object.entries(getStore().listenBrainzArtists ?? {}));
  const pending = seeds.filter(({ artist }) => force || !(now - cache.get(artist)?.at < DISCOVERY_CACHE_AGE));
  if (!pending.length) return cache;
  const radio = await Promise.allSettled(pending.map(discoveryRadio));
  const ids = [...new Set(radio.flatMap((result) => result.status === "fulfilled"
    ? result.value.map((r) => r.recording_mbid) : []))];
  let metadata = {};
  if (ids.length) {
    metadata = await discoveryJson(new URL("https://api.listenbrainz.org/1/metadata/recording/"), {
      recording_mbids: ids, inc: "artist"
    }).catch((error) => {
      if (!seeds.some(({ artist }) => cache.get(artist)?.tracks.length)) throw error;
      return null;
    });
  }
  for (const [i, result] of radio.entries()) {
    if (result.status !== "fulfilled" || (result.value.length && !metadata)) continue;
    const tracks = result.value.flatMap((row) => {
      const entry = metadata[row.recording_mbid];
      const title = entry?.recording?.name;
      const artist = entry?.artist?.name || row.similar_artist_name;
      const length = entry?.recording?.length;
      return title && artist ? [{ title, artist, durationSec: length > 0 ? length / 1000 : undefined }] : [];
    });
    cache.set(pending[i].artist, { at: now, tracks });
  }
  const failure = radio.find((result) => result.status === "rejected");
  if (!seeds.some(({ artist }) => cache.get(artist)?.tracks.length) && failure) throw failure.reason;
  const recent = [...cache].sort((a, b) => b[1].at - a[1].at).slice(0, 64);
  saveStore({ listenBrainzArtists: Object.fromEntries(recent) });
  return cache;
}

function mixDiscovery(profile, cache) {
  const seen = new Set(profile.known);
  const perArtist = new Map();
  const alternate = (track) => /\b(live|demo|instrumental|karaoke|slowed|sped[ -]up)\b/i.test(track.title);
  const queues = profile.seeds.map((seed) => ({
    seed,
    tracks: [...(cache.get(seed.artist)?.tracks ?? [])].sort((a, b) => Number(alternate(a)) - Number(alternate(b))),
    index: 0
  }));
  const items = [];
  // Alternate between taste seeds, so one artist's neighborhood can't fill the list.
  for (let round = 0; round < DISCOVERY_PER_SEED; round++) {
    for (const queue of queues) {
      while (queue.index < queue.tracks.length) {
        const track = queue.tracks[queue.index++];
        const key = trackKey(track);
        const artist = primaryArtist(track.artist);
        const count = perArtist.get(artist) ?? 0;
        if (count >= 2 || seen.has(key) || profile.disliked.tracks.has(key) ||
            profile.disliked.artists.has(artist)) continue;
        seen.add(key);
        perArtist.set(artist, count + 1);
        items.push({ ...track, reason: t("Похоже на {0} · ListenBrainz", queue.seed.name) });
        break;
      }
    }
  }
  return items;
}

async function recommendations(force) {
  const profile = discoveryProfile(Date.now());
  if (!profile.seeds.length) return { state: "no-history", items: [] };
  if (!discoveryRefresh) {
    discoveryRefresh = refreshDiscovery(profile.seeds, force).finally(() => { discoveryRefresh = null; });
  }
  const cache = await discoveryRefresh;
  return { state: "ready", items: mixDiscovery(profile, cache) };
}
