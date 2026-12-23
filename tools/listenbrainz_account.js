const LB_API = "https://api.listenbrainz.org/1/";
let listenBrainzGeneration = 0;
let listenBrainzProfile = null;
let listenBrainzSendStatus = null;
const listenBrainzInFlight = new Set();

function listenBrainzStatus() {
  const account = getStore().listenBrainz;
  if (!account?.user) return { connected: false };
  return {
    connected: true,
    user: account.user,
    submit: account.submit === true,
    needsToken: account.needsToken === true,
    lastSend: listenBrainzSendStatus
  };
}

async function listenBrainzRequest(endpoint, token, payload) {
  const headers = {
    Accept: "application/json",
    Authorization: `Token ${token}`,
    "User-Agent": `KabanMusic/${import_electron15.app.getVersion()} (https://github.com/mrsetefed/kabanmusic)`
  };
  if (payload) headers["Content-Type"] = "application/json";
  return fetch(LB_API + endpoint, {
    method: payload ? "POST" : "GET",
    body: payload ? JSON.stringify(payload) : undefined,
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(18000)
  });
}

function resetListenBrainzAccount(account) {
  listenBrainzGeneration++;
  listenBrainzProfile = null;
  listenBrainzSendStatus = null;
  saveStore({ listenBrainz: account, listenBrainzMix: undefined });
  return listenBrainzStatus();
}

async function connectListenBrainz(input, submit) {
  const token = typeof input === "string" ? input.trim() : "";
  if (!token || token.length > 256 || /[^\x21-\x7e]/.test(token)) return { error: "invalid" };
  if (!import_electron2.safeStorage.isEncryptionAvailable()) return { error: "storage" };
  const revision = ++listenBrainzGeneration;
  let result;
  try {
    const response = await listenBrainzRequest("validate-token", token);
    if ([400, 401, 403].includes(response.status)) return { error: "invalid" };
    if (!response.ok) return { error: "network" };
    result = await response.json();
  } catch {
    return { error: "network" };
  }
  if (revision !== listenBrainzGeneration) return { error: "cancelled" };
  if (result?.valid !== true || typeof result.user_name !== "string" || !result.user_name.trim()) {
    return { error: "invalid" };
  }
  let tokenEnc;
  try {
    tokenEnc = encrypt(token);
  } catch {
    return { error: "storage" };
  }
  if (!tokenEnc.startsWith("enc:")) return { error: "storage" };
  return resetListenBrainzAccount({ user: result.user_name, tokenEnc, submit: submit === true });
}

function setListenBrainzSubmission(enabled) {
  const account = getStore().listenBrainz;
  if (account?.user && !account.needsToken) {
    saveStore({ listenBrainz: { ...account, submit: enabled === true } });
  }
  return listenBrainzStatus();
}

async function submitListenBrainz(track, startedAt) {
  const account = getStore().listenBrainz;
  if (account?.submit !== true || !track.artist.trim() || !track.title.trim() ||
      !Number.isFinite(startedAt) || startedAt <= 0 || startedAt > Date.now()) return;
  const listenedAt = Math.floor(startedAt / 1000);
  const key = JSON.stringify([account.user, listenedAt, trackKey(track)]);
  if (listenBrainzInFlight.has(key) || account.lastListen === key) return;
  listenBrainzInFlight.add(key);
  try {
    let token;
    try {
      if (account.tokenEnc?.startsWith("enc:")) token = decrypt(account.tokenEnc);
    } catch {
      // Moving the application profile to another Windows account invalidates the encryption key.
    }
    if (!token) return invalidateListenBrainzToken(account);
    const info = { media_player: "KabanMusic", media_player_version: import_electron15.app.getVersion() };
    if (track.durationSec > 0 && Number.isFinite(track.durationSec)) info.duration_ms = Math.round(track.durationSec * 1000);
    const response = await listenBrainzRequest("submit-listens", token, {
      listen_type: "single",
      payload: [{
        listened_at: listenedAt,
        track_metadata: { artist_name: track.artist, track_name: track.title, additional_info: info }
      }]
    });
    if (getStore().listenBrainz !== account) return;
    if (response.status === 401 || response.status === 403) {
      return invalidateListenBrainzToken(account);
    }
    if (!response.ok) throw new Error("ListenBrainz unavailable");
    saveStore({ listenBrainz: { ...account, lastListen: key } });
    listenBrainzSendStatus = "sent";
    if (listenBrainzProfile) listenBrainzProfile.expires = 0;
  } catch {
    if (getStore().listenBrainz === account) listenBrainzSendStatus = "failed";
  } finally {
    listenBrainzInFlight.delete(key);
  }
}

function invalidateListenBrainzToken(account) {
  if (getStore().listenBrainz !== account) return;
  saveStore({ listenBrainz: { user: account.user, needsToken: true, submit: false } });
  listenBrainzSendStatus = "invalid";
  send3("notice", { text: t("Обнови токен ListenBrainz в настройках подключений."), error: true });
}

function registerListenBrainz() {
  handle("listenBrainzConnect", connectListenBrainz);
  handle("listenBrainzDisconnect", () => resetListenBrainzAccount(undefined));
  handle("listenBrainzSubmit", setListenBrainzSubmission);
  handle("listenBrainzListen", (track, at) => submitListenBrainz(track2(track), Number(at)));
}

async function fetchListenBrainzProfile(user) {
  const name = encodeURIComponent(user);
  const [listens, suggestions] = await Promise.allSettled([
    discoveryJson(new URL(`${LB_API}user/${name}/listens`), { count: 75 }),
    discoveryJson(new URL(`${LB_API}cf/recommendation/user/${name}/recording`), { count: 40 })
  ]);
  const history = (listens.value?.payload?.listens ?? []).flatMap((entry) => {
    const artist = entry.track_metadata?.artist_name;
    const title = entry.track_metadata?.track_name;
    const artistId = entry.track_metadata?.mbid_mapping?.artist_mbids?.[0];
    return typeof artist === "string" && typeof title === "string" ?
      [{ artist, title, artistMbid: DISCOVERY_MBID.test(artistId) ? artistId : undefined }] : [];
  });
  const ids = (suggestions.value?.payload?.mbids ?? []).map(row => row.recording_mbid)
    .filter(id => DISCOVERY_MBID.test(id));
  const tracks = [];
  let unavailable = listens.status === "rejected" || suggestions.status === "rejected";
  if (ids.length) {
    const metadata = await discoveryMetadata(ids).catch(() => null);
    if (!metadata) unavailable = true;
    for (const id of ids) {
      const track = discoveryTrack(metadata?.[id]);
      if (track) tracks.push(track);
    }
  }
  return { history, tracks, unavailable };
}

async function getListenBrainzProfile(force) {
  const user = getStore().listenBrainz?.user;
  if (!user) return null;
  let cached = listenBrainzProfile?.user === user ? listenBrainzProfile : null;
  const saved = getStore().listenBrainzMix;
  if (!cached && saved?.user === user && Array.isArray(saved.tracks) && saved.tracks.length &&
      Date.now() - saved.at < DISCOVERY_CACHE_AGE) {
    cached = { user, expires: saved.at + 900000,
      result: { history: [], tracks: saved.tracks, saved: true } };
  }
  if (cached && !force && Date.now() < cached.expires) return cached.result;
  const generation = listenBrainzGeneration;
  const result = await fetchListenBrainzProfile(user);
  if (generation !== listenBrainzGeneration || getStore().listenBrainz?.user !== user) return null;
  if (result.unavailable && cached) {
    if (!result.history.length) result.history = cached.result.history;
    if (!result.tracks.length) {
      result.tracks = cached.result.tracks;
      result.saved = result.tracks.length > 0;
    }
  }
  if (result.tracks.length && !result.saved) {
    // Only retain suggested titles. Remote listening history stays in memory.
    const heard = new Set(result.history.map(trackKey));
    const tracks = result.tracks.filter(track => !heard.has(trackKey(track)));
    saveStore({ listenBrainzMix: { user, tracks, at: Date.now() } });
  } else if (!result.unavailable && saved) {
    saveStore({ listenBrainzMix: undefined });
  }
  listenBrainzProfile = { user, result, expires: Date.now() + (result.unavailable ? 60000 : 900000) };
  return result;
}
