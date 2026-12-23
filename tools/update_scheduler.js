const UPDATE_PERIOD_MS = 2 * 60 * 60 * 1000;
let updateCheckInFlight = null;
let updateTimer = null;
let nextUpdateCheckAt = 0;
let downloadedUpdateInProgress = false;

function checkForRelease() {
  if (!updateCheckInFlight) {
    updateCheckInFlight = check().finally(() => { updateCheckInFlight = null; });
  }
  return updateCheckInFlight;
}

function planUpdateCheck() {
  clearTimeout(updateTimer);
  const delay = Math.max(0, Math.min(UPDATE_PERIOD_MS, nextUpdateCheckAt - Date.now()));
  updateTimer = setTimeout(runUpdateCheck, delay);
  updateTimer.unref?.();
}

async function runUpdateCheck() {
  nextUpdateCheckAt = Date.now() + UPDATE_PERIOD_MS;
  planUpdateCheck();
  if (downloadedUpdateInProgress) return;
  const info = await checkForRelease();
  if (info.configured && !info.error && !downloadedUpdateInProgress && win && !win.isDestroyed()) {
    send3("updateChecked", info);
  }
}

function startUpdateChecks() {
  if (updateTimer) return;
  nextUpdateCheckAt = Date.now() + 4000;
  planUpdateCheck();
  // Windows sleep can leave a Node timer with its full pre-sleep delay.
  import_electron15.powerMonitor.on("resume", planUpdateCheck);
  import_electron15.app.once("will-quit", () => {
    clearTimeout(updateTimer);
    import_electron15.powerMonitor.removeListener("resume", planUpdateCheck);
  });
}

async function installRelease() {
  if (downloadedUpdateInProgress) return;
  downloadedUpdateInProgress = true;
  try {
    if (updateCheckInFlight) await updateCheckInFlight;
    return await install2((pct, stage) => send3("updateProgress", { pct, stage }));
  } catch (error) {
    downloadedUpdateInProgress = false;
    throw error;
  }
}
