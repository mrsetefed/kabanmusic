// Only the PC talks to the profile route. No hardware identifiers, tokens or library data.
const relayBase = "https://48.102.166.41";
const deviceCrypto = require("node:crypto");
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
  const headers = {Accept:"application/json"};
  if (key) headers[profile ? "x-profile-key" : "x-pair-key"] = key;
  if (profile && pcKey) headers["x-pair-key"] = pcKey;
  if (body) headers["content-type"] = "application/json";
  let res;
  try {
    res = await import_electron15.net.fetch(relayBase + "/api/" + path, {
      method, headers, credentials:"omit", redirect:"error", cache:"no-store",
      body:body ? JSON.stringify(body) : void 0, signal:AbortSignal.timeout(9000)
    });
  } catch {
    throw new Error(t("Нет связи с сервером KabanMusic. Попробуй ещё раз."));
  }
  if (!res.ok) throw Object.assign(new Error(res.status === 403 ? t("Доступ ограничен") :
    res.status === 429 ? t("Слишком много запросов. Попробуй позже.") : t("Сервер KabanMusic вернул ошибку {0}", res.status)), {status:res.status});
  return res.json();
}
function localProfile() {
  let p = getStore().kabanProfile;
  if (!p) {
    const key = deviceCrypto.randomBytes(32).toString("hex");
    p = { key:privateSetting(key), id:relayDigest("kaban-profile:"+key).slice(0,32),
      label:"", account:"", shared:false, asked:false, blocked:false };
    saveStore({kabanProfile:p});
  }
  return p;
}
function profileInfo() {
  const {id,label,account,shared,asked,blocked} = localProfile();
  return {id,label,account,shared,asked,blocked,linkedPhone:!!getStore().pairing?.owned};
}
function profileDenied() {
  return !!getStore().kabanProfile?.blocked;
}
function recordProfile(next, clearPhone = false) {
  saveStore({kabanProfile:next,...(clearPhone ? {pairing:void 0} : {})});
  if (next.blocked) {
    currentSearch?.abort();
    void command("stop").catch(()=>{});
    if (mini && !mini.isDestroyed() && mini.isVisible()) toggleMini(false);
  }
  const info = profileInfo();
  send3("profileChanged", info);
  return info;
}
let savingProfile = false;
let checkingProfile = null;
async function saveKabanProfile(form) {
  if (savingProfile) throw new Error(t("Дождись сохранения профиля"));
  savingProfile = true;
  try {
    const p = localProfile();
    const label = str(form?.label,50).replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g," ").trim();
    if (form?.shared !== true) {
      let blocked = p.blocked;
      if (p.shared) {
        const result = await relayCall("profile","DELETE",null,deviceKey(p.key),true);
        blocked = result.blocked === true;
      }
      return recordProfile({...p,label,account:"",asked:true,shared:false,blocked},p.shared && getStore().pairing?.owned);
    }
    let account = "";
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
    } else if (form.account === "keep") account = p.account;
    const version = import_electron15.app.getVersion();
    const c = getStore().pairing?.protocol === 2 ? phoneConfig() : null;
    const result = await relayCall("profile","POST",{label,account,version,pair:c?.pair},deviceKey(p.key),true,c?.key);
    if (result.id !== p.id || typeof result.blocked !== "boolean") throw new Error(t("Не удалось проверить профиль"));
    if (result.owned && c && getStore().pairing?.pair === c.pair) saveStore({pairing:{...getStore().pairing,owned:true}});
    return recordProfile({...p,label,account,version,asked:true,shared:true,blocked:result.blocked});
  } finally {savingProfile = false;}
}
function checkKabanProfile(manual = false) {
  if (checkingProfile) return checkingProfile;
  const p = getStore().kabanProfile;
  if (!p || savingProfile || (!p.shared && !(manual && p.blocked))) return Promise.resolve(profileInfo());
  checkingProfile = (async()=>{
    const version = import_electron15.app.getVersion();
    const key = deviceKey(p.key);
    const result = await relayCall("profile","GET",null,key,true);
    if (p !== getStore().kabanProfile || savingProfile) return profileInfo();
    let blocked = result.blocked === true;
    if (!blocked && p.shared && (result.missing || version !== p.version)) {
      if (result.missing) return recordProfile({...p,shared:false,account:"",blocked:false,asked:false});
      const updated = await relayCall("profile","POST",{label:p.label,account:p.account,version},key,true);
      blocked = updated.blocked === true;
    }
    if (p === getStore().kabanProfile && !savingProfile && (p.blocked !== blocked || p.version !== version))
      return recordProfile({...p,version,blocked});
    return profileInfo();
  })().finally(()=>{checkingProfile = null;});
  return checkingProfile;
}
function registerProfile() {
  handle("profileStatus", () => profileInfo());
  handle("profileSave", form => saveKabanProfile(form));
  handle("profileCheck", () => checkKabanProfile(true));
  handle("profileExit", () => {setImmediate(()=>import_electron15.app.quit());return true;});
  const ping = () => {
    if (getStore().kabanProfile?.shared) void checkKabanProfile().catch(()=>{});
  };
  setTimeout(ping,3500).unref();
  setInterval(ping,60000).unref();
}
