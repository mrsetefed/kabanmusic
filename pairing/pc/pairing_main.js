// The invite is a short-lived single-use code. The permanent PC key never goes into a QR.
const phoneState = {sync:0, error:"", applied:0, catalog:"", expires:0, pending:0};
let phoneBusy = null;
let phoneNext = 0;
function phoneConfig() {
  const c = getStore().pairing;
  if (!c || c.protocol !== 2 || !/^[0-9a-f]{32}$/.test(c.pair)) return null;
  return {...c,key:deviceKey(c.key)};
}
function phoneStatus() {
  const c = getStore().pairing;
  const paired = c?.protocol === 2;
  return {paired, linked:paired && c.linked === true, busy:!!phoneBusy, lastSync:paired ? phoneState.sync : 0,
    lastError:phoneState.error, applied:phoneState.applied, pending:phoneState.pending, expires:paired ? phoneState.expires : 0};
}
function phoneClear() {
  saveStore({pairing:void 0});
  Object.assign(phoneState,{sync:0,error:"",applied:0,catalog:"",expires:0,pending:0});
}
const phoneCall = (c,endpoint,body) => relayCall(c.pair+"/"+endpoint,body ? "POST" : "GET",body,c.key);
async function phoneCatalog(c) {
  const playlists = list3().filter(p=>!p.system).map(({id,name,count})=>({id,name,count}));
  const encoded = JSON.stringify({playlists});
  if (playlists.length > 500 || Buffer.byteLength(encoded) > 65536) throw new Error(t("Список плейлистов слишком большой для телефона."));
  const hash = relayDigest(c.pair+encoded);
  if (hash === phoneState.catalog) return;
  await phoneCall(c,"catalog",{playlists});
  phoneState.catalog = hash;
}
function phoneApply(action) {
  if (!/^[a-f0-9]{32}$/.test(action?.id) || !/^[\w-]{11}$/.test(action?.track?.id)) throw new Error("bad action");
  const thumbnail = action.track.thumbnail;
  const tr = track2({...action.track,source:"yt",thumbnail:typeof thumbnail === "string" && thumbnail.length<=500 ? thumbnail : void 0});
  if (!tr.title) throw new Error("bad track");
  if (action.type === "like") {
    const known = new Set(keys());
    if (known.has(likeKey(tr)) || known.has(`meta:${songKey(tr)}`)) return false;
    const previous = load3().slice();
    try {
      if (!toggle(tr)) throw new Error("like changed");
    } catch (err) {
      load3().splice(0,load3().length,...previous);
      throw err;
    }
    void love(tr,true).catch(()=>{});
    return true;
  }
  if (action.type === "add") {
    const id = str(action.playlistId,40);
    if (!list3().some(p=>p.id===id&&!p.system)) return "missing";
    return mergeExternalTracks(id,[tr]).added === 1;
  }
  throw new Error("bad action");
}
async function phoneSync() {
  const c = phoneConfig();
  if (!c || networkDenied()) return;
  let changes = 0, missing = 0, failed = 0;
  try {
    const res = await phoneCall(c,"pull");
    if (getStore().pairing?.pair !== c.pair || networkDenied()) return;
    if (res.linked !== c.linked) saveStore({pairing:{...getStore().pairing,linked:!!res.linked}});
    phoneState.expires = res.expires || 0;
    phoneState.pending = res.pending;
    const ids = [];
    for (const action of res.actions) {
      try {
        const applied = phoneApply(action);
        if (applied === "missing") missing++;
        else if (applied) changes++;
        ids.push(action.id);
      } catch {failed++;}
    }
    if (changes) {
      phoneState.applied += changes;
      send3("phoneUpdates",{count:changes});
    }
    if (missing) send3("notice",{text:t("Не удалось добавить трек с телефона. Плейлист уже удалён."),error:true});
    if (ids.length) phoneState.pending = (await phoneCall(c,"ack",{ids})).pending;
    if (getStore().pairing?.pair !== c.pair || networkDenied()) return;
    await phoneCatalog(c);
    phoneState.sync = Date.now();
    phoneState.error = failed ? t("Не все действия сохранены. Повторим автоматически.") : "";
    if (phoneState.pending && !failed) phoneNext = Date.now()+1000;
  } catch (err) {
    if (err.status === 404 && getStore().pairing?.pair === c.pair) {
      phoneClear();
      phoneState.error = t("Привязка удалена. Создай новый QR-код.");
    } else phoneState.error = err.message;
  }
}
async function phoneStart() {
  let c = phoneConfig(), invite;
  if (!c) {
    const p = localProfile();
    if (networkDenied()) throw new Error(t("Доступ ограничен"));
    const owner = deviceKey(p.key);
    invite = await relayCall("pair","POST",{},owner,true);
    if (!validRelayKey(invite.key) || !/^[a-f0-9]{32}$/.test(invite.pair)) throw new Error(t("Ошибка привязки телефона"));
    try {
      if (networkDenied() || localProfile().id !== p.id) throw new Error(t("Профиль изменён. Повтори привязку."));
      saveStore({pairing:{protocol:2,pair:invite.pair,key:privateSetting(invite.key),linked:false,owned:true}});
    } catch (e) {
      await relayCall(invite.pair,"DELETE",null,invite.key).catch(()=>{});
      throw e;
    }
    c = phoneConfig();
  } else invite = await phoneCall(c,"code",{});
  if (!validRelayKey(invite.code)) throw new Error(t("Ошибка привязки телефона"));
  await phoneCatalog(c);
  phoneState.expires = invite.expires;
  phoneState.error = "";
  phoneNext = Date.now()+1500;
  const payload = Buffer.from(JSON.stringify({relay:relayBase,pair:c.pair,code:invite.code}),"utf8").toString("base64url");
  return {payload,expires:invite.expires};
}
async function phoneRemove() {
  const c = phoneConfig();
  if (c) {
    try { await relayCall(c.pair,"DELETE",null,c.key); }
    catch(e) { if (e.status !== 404) throw e; }
  }
  phoneClear();
  return true;
}
function phoneJob(job) {
  if (phoneBusy) return phoneBusy.catch(()=>{}).then(()=>phoneJob(job));
  return phoneBusy = Promise.resolve().then(job).finally(()=>{phoneBusy = null;});
}
function registerPhone() {
  handle("pairStatus", () => phoneStatus());
  handle("pairBegin", () => phoneJob(phoneStart));
  handle("pairUnpair", () => phoneJob(phoneRemove));
  handle("pairSyncNow", async () => {
    if (phoneBusy) await phoneBusy.catch(()=>{});
    await phoneJob(phoneSync);
    return phoneStatus();
  });
  handle("phoneDownload", () => {
    const version = import_electron15.app.getVersion();
    return import_electron15.shell.openExternal(`https://github.com/mrsetefed/kabanmusic/releases/download/v${version}/KabanMusic-Phone-0.1.1-android.apk`);
  });
  phoneNext = Date.now()+4000;
  setInterval(()=>{
    if (!getStore().pairing || phoneBusy || networkDenied() || Date.now() < phoneNext) return;
    phoneNext = Date.now()+(phoneState.expires>Date.now()?2000:20000);
    void phoneJob(phoneSync).catch(e=>{phoneState.error=e.message;});
  },1000).unref();
}
