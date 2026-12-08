var SCROBBLE_REPEAT_WINDOW = 36e5;
var scrobblesInFlight = new Set();

async function scrobble(track, startedAt) {
  const { sk, user } = creds();
  if (!sk || !user || !Number.isFinite(startedAt) || startedAt <= 0) return false;
  const key = trackKey(track);
  const request = JSON.stringify([user, key]);
  const cutoff = Date.now() - SCROBBLE_REPEAT_WINDOW;
  const last = getStore().lastfmScrobbleWindow;
  const recent = last?.user === user ? last.tracks : {};
  if (recent?.[key] > cutoff) return true;
  if (scrobblesInFlight.has(request)) return false;
  scrobblesInFlight.add(request);
  try {
    const response = await call(
      "track.scrobble",
      { ...trackParams(track), timestamp: String(Math.floor(startedAt / 1000)), sk },
      { signed: true, post: true }
    );
    if (Number(response.scrobbles?.["@attr"]?.accepted) !== 1) {
      throw new Error("Last.fm did not accept the scrobble");
    }
    if (creds().user !== user) return false;
    const current = getStore().lastfmScrobbleWindow;
    const tracks = Object.fromEntries(Object.entries(current?.user === user ? current.tracks ?? {} : {})
      .filter(([, at]) => at > cutoff));
    tracks[key] = Date.now();
    saveStore({ lastfmScrobbleWindow: { user, tracks } });
    return true;
  } finally {
    scrobblesInFlight.delete(request);
  }
}
