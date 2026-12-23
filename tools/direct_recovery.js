// The player owns one audio element. It stays paused while a replacement
// buffers. An abort must release the old URL before another source takes it.
function prepareDirectAudio(audio, url, at, signal) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => finish(false), 12000);
    function finish(ready) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      audio.removeEventListener("loadedmetadata", position);
      audio.removeEventListener("canplay", check);
      audio.removeEventListener("seeked", check);
      audio.removeEventListener("error", failed);
      signal.removeEventListener("abort", failed);
      if (ready) resolve();
      else {
        audio.removeAttribute("src");
        audio.load();
        reject(new Error("Direct stream was not ready"));
      }
    }
    function position() {
      try {
        if (at > 0) audio.currentTime = at;
      } catch {
        return failed();
      }
      check();
    }
    function check() {
      if (!audio.seeking && audio.readyState >= 3 && Math.abs(audio.currentTime - at) < 1) finish(true);
    }
    function failed() {
      finish(false);
    }
    audio.addEventListener("loadedmetadata", position);
    audio.addEventListener("canplay", check);
    audio.addEventListener("seeked", check);
    audio.addEventListener("error", failed);
    signal.addEventListener("abort", failed, { once: true });
    audio.pause();
    audio.volume = 0;
    audio.src = url;
    audio.load();
  });
}

async function recoverDirect(player, at) {
  if (player.recovery || player.userPaused || !player.isYt || player.current?.source !== "yt") return;
  const track = player.current;
  const seq = player.loadSeq;
  const job = new AbortController();
  player.recovery = job;
  try {
    const url = await api.directUrl(track);
    if (job.signal.aborted || seq !== player.loadSeq || player.userPaused || !player.isYt) return;
    await prepareDirectAudio(player.audio, url, at, job.signal);
    if (job.signal.aborted || seq !== player.loadSeq || player.userPaused || !player.isYt || !player.buffering) return;
    player.engine = "audio";
    await api.ytCommand("stop");
    if (job.signal.aborted || seq !== player.loadSeq || player.userPaused) return;
    await player.audio.play();
    if (job.signal.aborted || seq !== player.loadSeq || player.userPaused) return;
    player.directIds.add(track.id);
    player.playing = true;
    player.buffering = false;
    player.render();
    toast(t("Продолжаю через прямой аудиопоток."));
  } catch {
    if (job.signal.aborted || seq !== player.loadSeq) return;
    player.directIds.delete(track.id);
    void api.bufferTrace("yt-direct", "error", at, 0, 0).catch(() => {});
    if (player.engine === "audio" && !player.userPaused) {
      player.audio.pause();
      player.engine = "page";
      player.pendingSeek = at;
      await api.ytLoad(track.id).catch(() => {});
      if (seq === player.loadSeq) player.applyVolume();
    }
  } finally {
    if (player.recovery === job) player.recovery = null;
  }
}
