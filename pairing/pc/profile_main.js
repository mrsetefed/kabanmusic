// Only the PC talks to the profile route. No hardware identifiers, tokens or library data.
const relayBase = "https://48.102.166.41";
const deviceCrypto = require("node:crypto");
const offlinePublicKey = "__OFFLINE_PUBLIC_KEY__";
const relayDigest = s => deviceCrypto.createHash("sha256").update(s).digest("hex");
const validRelayKey = s => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
function privateSetting(secret) {
  const value = encrypt(secret);
  if (!value.startsWith("enc:")) throw new Error(t("Windows не смогла защитить ключ. Попробуй ещё раз."));
  return value;
}
function deviceKey(value) {
  if (value?.startsWith("enc:")) {
    try {
      const key = decrypt(value);
      if (validRelayKey(key)) return key;
    } catch {}
  }
  throw new Error(t("Windows не смогла открыть сохранённый ключ."));
}
async function relayCall(path, method = "GET", body, key, profile = false, pcKey = null) {
  const headers = {Accept:"application/json","x-kaban-version":desktopVersion()};
  if (key) headers[profile ? "x-profile-key" : "x-pair-key"] = key;
  if (profile && pcKey) headers["x-pair-key"] = pcKey;
  if (body) headers["content-type"] = "application/json";
  let res;
  try {
    res = await import_electron15.net.fetch(relayBase + "/api/" + path, {
      method, headers, credentials:"omit", redirect:"error", cache:"no-store",
      body:body ? JSON.stringify(body) : void 0, signal:AbortSignal.timeout(
        path === "profile" && method === "GET" && getStore().kabanProfile?.localPermit ? 4000 : 9000)
    });
  } catch {
    throw Object.assign(new Error(t("Нет связи с сервером KabanMusic. Попробуй ещё раз.")),{unreachable:true});
  }
  if (res.status === 426) {
    const result = await res.json();
    if (isOutdated(result?.minimum)) {
      setRequiredVersion(result.minimum);
      if (path === "profile") return {update:true};
    }
    throw new Error(t("Обнови KabanMusic, чтобы продолжить."));
  }
  if (!res.ok) throw Object.assign(new Error(res.status === 403 ? t("Доступ ограничен") :
    res.status === 429 ? t("Слишком много запросов. Попробуй позже.") : t("Сервер KabanMusic вернул ошибку {0}", res.status)), {status:res.status,unreachable:res.status>=500});
  try {return await res.json();}
  catch(err) {
    if (err.name==="AbortError" || err.name==="TimeoutError" || err.name==="TypeError")
      throw Object.assign(new Error(t("Нет связи с сервером KabanMusic. Попробуй ещё раз.")),{unreachable:true});
    throw err;
  }
}
function localProfile() {
  let p = getStore().kabanProfile;
  if (!p) {
    const key = deviceCrypto.randomBytes(32).toString("hex");
    p = { key:privateSetting(key), id:relayDigest("kaban-profile:"+key).slice(0,32),
      label:"", account:"", shared:false, asked:false, blocked:false };
    saveStore({kabanProfile:p});
  }
  if (!requiredVersion && isOutdated(p.minimum)) requiredVersion=p.minimum;
  return p;
}
const desktopVersion = () => import_electron15.app.getVersion();
const isOutdated = minimum => typeof minimum === "string" && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(minimum) && newer(minimum,desktopVersion());
const visibleName = label => typeof label === "string" && /[^\p{C}\p{Z}\p{M}\u2800\u3164\uffa0]/u.test(label);
let verifiedProfile = "";
let localOnly = false;
let requiredVersion = "";
let savingProfile = false;
let checkingProfile = null;
function profileDenied() {
  const p = getStore().kabanProfile;
  return !!requiredVersion || !verifiedProfile || p?.id !== verifiedProfile || !p.shared || p.blocked || !visibleName(p.label);
}
function networkDenied() {
  return localOnly || profileDenied();
}
function validLocalPermit(p,permit) {
  if (!p || typeof permit!=="string" || !/^[A-Za-z0-9_-]{86}$/.test(permit)) return false;
  try {
    const id=relayDigest("kaban-profile:"+deviceKey(p.key)).slice(0,32);
    return p.id===id && deviceCrypto.verify(null,Buffer.from("kabanmusic-local-v1:"+id),
      offlinePublicKey,Buffer.from(permit,"base64url"));
  } catch {return false;}
}
function mayPlayLocally(p) {
  return !requiredVersion && !p.blocked && p.shared && visibleName(p.label) && validLocalPermit(p,p.localPermit);
}
function profileInfo() {
  const {id,label,account,shared,blocked} = localProfile();
  const phase = requiredVersion ? "update" : blocked ? "blocked" :
    !shared || !visibleName(label) ? "register" : profileDenied() ? "checking" : "ready";
  return {id,label,account,shared,blocked,phase,offline:phase==="ready"&&localOnly,
    minimum:requiredVersion,linkedPhone:!!getStore().pairing?.owned};
}
function publishProfile(wasOpen) {
  const info = profileInfo();
  if (wasOpen && profileDenied()) {
    pauseNetworkServices();
    syncWindowsMediaKeys(false);
    if (trayPanel && !trayPanel.isDestroyed()) trayPanel.hide();
    if (mini && !mini.isDestroyed() && mini.isVisible()) toggleMini(false);
  }
  send3("profileChanged",info);
  return info;
}
function setRequiredVersion(value) {
  if (value === requiredVersion) return;
  const wasOpen = !profileDenied();
  requiredVersion = value;
  verifiedProfile = "";
  localOnly = false;
  const p=getStore().kabanProfile;
  if (p) saveStore({kabanProfile:{...p,minimum:value||undefined,localPermit:undefined}});
  publishProfile(wasOpen);
}
function recordProfile(next, clearPhone = false) {
  const wasOpen = !profileDenied();
  const wasOffline = localOnly;
  const prev = getStore().kabanProfile;
  if (!next.shared || next.blocked || !visibleName(next.label)) next.localPermit=undefined;
  if (clearPhone || Object.keys(next).some(k=>next[k]!==prev?.[k])) {
    saveStore({kabanProfile:next,...(clearPhone ? {pairing:void 0} : {})});
  }
  verifiedProfile = next.shared && !next.blocked && visibleName(next.label) ? next.id : "";
  localOnly = false;
  if ((wasOffline || !wasOpen) && !profileDenied()) resumeNetworkServices();
  return publishProfile(wasOpen);
}
function validProfileResponse(result,p) {
  if (!result || result.id !== p.id || typeof result.blocked !== "boolean")
    throw new Error(t("Не удалось проверить профиль"));
}
async function sendKabanProfile(p,label,account) {
  const version = desktopVersion();
  const c = getStore().pairing?.protocol === 2 ? phoneConfig() : null;
  const result = await relayCall("profile","POST",{label,account,version,pair:c?.pair},deviceKey(p.key),true,c?.key);
  if (result.update || requiredVersion) return profileInfo();
  validProfileResponse(result,p);
  if (result.owned && c && getStore().pairing?.pair === c.pair) saveStore({pairing:{...getStore().pairing,owned:true}});
  return recordProfile({...p,label,account,version,asked:true,shared:true,blocked:result.blocked,
    localPermit:validLocalPermit(p,result.localPermit)?result.localPermit:undefined});
}
async function saveKabanProfile(form) {
  if (savingProfile) throw new Error(t("Дождись сохранения профиля"));
  if (localOnly || requiredVersion || localProfile().blocked || form?.shared === false) throw new Error(t("Доступ ограничен"));
  savingProfile = true;
  try {
    const p = localProfile();
    const label = str(form?.label,50).replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g," ").trim();
    if (!visibleName(label)) throw new Error(t("Введи имя или ник."));
    let account = p.shared ? p.account : "";
    if (!profileDenied()) {
      if (form.account === "vk") {
        const uid = await searchDeadline(async()=>{
          if (!await loggedIn()) return null;
          await getToken();
          return token?.userId;
        },8000).catch(()=>null);
        if (!Number.isSafeInteger(uid) || uid<=0) throw new Error(t("Сначала подключи VK Музыку в настройках."));
        account = "vk:"+uid;
      } else if (form.account === "lb") {
        const name = getStore().listenBrainz?.user;
        if (!name || getStore().listenBrainz.needsToken) throw new Error(t("Сначала подключи ListenBrainz в настройках."));
        account = "lb:"+name;
      } else if (form.account === "") account = "";
    }
    return await sendKabanProfile(p,label,account);
  } finally {savingProfile = false;}
}
async function eraseKabanProfile() {
  if (savingProfile) throw new Error(t("Дождись сохранения профиля"));
  savingProfile = true;
  try {
    const p = localProfile();
    if (!p.shared) return profileInfo();
    const result = await relayCall("profile","DELETE",null,deviceKey(p.key),true);
    if (typeof result.blocked !== "boolean") throw new Error(t("Не удалось проверить профиль"));
    return recordProfile({...p,label:"",account:"",asked:false,shared:false,blocked:result.blocked},!!getStore().pairing?.owned);
  } finally {savingProfile = false;}
}
function checkKabanProfile() {
  if (checkingProfile) return checkingProfile;
  if (savingProfile) return Promise.resolve(profileInfo());
  let p = localProfile();
  checkingProfile = (async()=>{
    if (requiredVersion || (!p.shared && !p.blocked)) {
      const status = await relayCall("version");
      if (savingProfile || p !== getStore().kabanProfile) return profileInfo();
      if (!/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(status?.minimum)) throw new Error(t("Не удалось проверить профиль"));
      setRequiredVersion(isOutdated(status.minimum) ? status.minimum : "");
      p = localProfile();
      if (requiredVersion || (!p.shared && !p.blocked)) return profileInfo();
    }
    const result = await relayCall("profile","GET",null,deviceKey(p.key),true);
    if (p !== getStore().kabanProfile || savingProfile || result.update || requiredVersion) return profileInfo();
    if (result.missing === true && result.blocked === false)
      return recordProfile({...p,shared:false,account:"",blocked:false,asked:false},!!getStore().pairing?.owned);
    validProfileResponse(result,p);
    if (!result.blocked && p.shared && visibleName(p.label) && (p.version !== desktopVersion() ||
        (getStore().pairing?.protocol === 2 && !getStore().pairing.owned))) {
      savingProfile = true;
      try {return await sendKabanProfile(p,p.label,p.account);}
      finally {savingProfile = false;}
    }
    const localPermit=validLocalPermit(p,result.localPermit)?result.localPermit:undefined;
    if (!localOnly && verifiedProfile === p.id && !result.blocked && !p.blocked && p.localPermit===localPermit) return profileInfo();
    if (result.blocked && p.blocked) return profileInfo();
    return recordProfile({...p,blocked:result.blocked,localPermit});
  })().catch(err=>{
    if (savingProfile || p !== getStore().kabanProfile) return profileInfo();
    if (err.unreachable && mayPlayLocally(p)) {
      if (localOnly) return profileInfo();
      const wasOpen=!profileDenied();
      localOnly=true;
      verifiedProfile=p.id;
      if (wasOpen) pauseNetworkServices();
      return publishProfile(wasOpen);
    }
    if (err.status===401 || err.status===403) {
      const wasOpen=!profileDenied();
      verifiedProfile="";
      localOnly=false;
      saveStore({kabanProfile:{...p,localPermit:undefined}});
      publishProfile(wasOpen);
    }
    throw err;
  }).finally(()=>{checkingProfile = null;});
  return checkingProfile;
}
function registerProfile() {
  handle("profileStatus", () => profileInfo());
  handle("profileSave", form => saveKabanProfile(form));
  handle("profileCheck", checkKabanProfile);
  handle("profileErase", eraseKabanProfile);
  handle("profileExit", () => {setImmediate(()=>import_electron15.app.quit());return true;});
  handle("profileReleases", () => import_electron15.shell.openExternal("https://github.com/mrsetefed/kabanmusic/releases/latest"));
  const ping = () => {
    const p = getStore().kabanProfile;
    if (p && (p.shared || p.blocked || requiredVersion)) void checkKabanProfile().catch(()=>{});
  };
  setInterval(ping,60000).unref();
  import_electron15.powerMonitor.on("resume",ping);
}
