function newPageWatch(at = 0) {
  return {
    position: at, since: 0, interrupted: 0, lastInterruption: 0,
    directRequested: false, reloadAt: 0, healing: false, loginSince: 0, resetAt: 0, resetSince: 0
  };
}

// YouTube can report PLAYING while its media element is waiting for data.
function watchPageProgress(s, now) {
  const raw = s.waiting && Number.isFinite(s.mediaTrace?.time) ? s.mediaTrace.time :
    Number.isFinite(s.t) ? s.t : 0;
  s.t = raw;
  const starting = stall.position < 0.3 && raw < 0.3;
  if (s.id === expectedId && !s.ad && s.loginRequired && starting && s.st !== 1) {
    s.err = null;
    stall.loginSince ||= now;
    if (now - stall.loginSince >= 2000) s.needsLogin = true;
    return;
  }
  stall.loginSince = 0;
  if (s.id !== expectedId || s.ad || s.err || ![1, 3, -1].includes(s.st)) {
    stall.since = stall.interrupted = 0;
    stall.directRequested = false;
    return;
  }
  const reset = stall.position > 3 && (!s.d || stall.position < s.d - 1) &&
    (raw < 1.5 || (stall.resetSince && raw < stall.position - 1.5));
  if (reset) {
    // Protect the last position during a rendition switch. Explicit seeks
    // reset the watch first, so a real rewind still goes to the requested time.
    s.t = stall.position;
    s.restoring = true;
    stall.resetSince ||= now;
    if (stall.reloadAt && now - Math.max(stall.resetSince, stall.reloadAt) > 15000) {
      s.cannotResume = true;
      return;
    }
    if (s.st === 1 && !s.waiting && raw > 0.15 && !s.mediaTrace?.seeking && now - stall.resetAt > 2000) {
      stall.resetAt = now;
      logHiccups(expectedId, [`buffer yt-page resume-position at t=${stall.position.toFixed(2)}s`]);
      void seekOnPage(stall.position);
    }
  } else {
    stall.resetSince = 0;
  }
  if (!stall.since || Math.abs(s.t - stall.position) > 0.05) {
    if (stall.position > 0.3 && stall.interrupted && now - stall.interrupted >= 500) stall.lastInterruption = now;
    stall.position = s.t;
    stall.since = now;
    stall.interrupted = 0;
    stall.directRequested = false;
  }
  const idle = now - stall.since;
  const waiting = s.waiting || s.st === 3 || s.st === -1 || reset ||
    (s.st === 1 && idle >= 2000 && !s.mediaTrace?.paused && !s.mediaTrace?.seeking);
  if (!waiting) {
    stall.interrupted = 0;
    stall.directRequested = false;
    return;
  }
  s.waiting = true;
  stall.interrupted ||= now;
  const elapsed = now - stall.interrupted;
  const recent = stall.lastInterruption && now - stall.lastInterruption < 60000;
  const prepareAfter = starting ? 4500 : recent ? 500 : 1500;
  if (!stall.directRequested && elapsed >= prepareAfter && !s.mediaTrace?.seeking) {
    stall.directRequested = true;
    s.prepareDirect = true;
    logHiccups(expectedId, [`buffer yt-page prepare-direct at t=${stall.position.toFixed(2)}s`]);
  }
  // Only reload if the page is still stuck and the alternate stream has
  // not taken over. A slow service must not cause a rapid reload loop.
  if (elapsed < (starting ? 7500 : 4500) || (stall.reloadAt && now - stall.reloadAt < 45000)) return;
  const watch = stall;
  watch.reloadAt = now;
  watch.healing = true;
  logHiccups(expectedId, [`buffer yt-page reload at t=${watch.position.toFixed(2)}s`]);
  void heal(expectedId, watch.position, watch).finally(() => { watch.healing = false; });
}
