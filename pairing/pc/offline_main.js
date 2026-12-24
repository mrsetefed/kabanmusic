// A verified offline profile gets the local library, never general network IPC.
const localChannels = new Set([
  "profileStatus","profileCheck","profileExit","profileReleases","startupPrefs",
  "updateCheck","updateInstall","playerStart","sessionLoad","offlineLibrary",
  "localStatus","localAddFolders","localRescan","localOpenFolder","localReveal",
  "likeKeys","dislikeKeys","likeToggle","dislikeToggle","historyAdd",
  "ytVolume","cancelSearch","bufferTrace"
]);
function localIpc(channel,args) {
  if (channel==="ytCommand") return ["stop","pause"].includes(args[0]);
  if (!localChannels.has(channel)) return false;
  if (["likeToggle","dislikeToggle","historyAdd"].includes(channel)) {
    const item=args[0];
    if (item?.source!=="local") return false;
    const known=localTrack(item.id);
    if (!known) return false;
    args[0]=known;
  }
  return true;
}
function localCoverOnly(item) {
  if (!item || item.source!=="local") return null;
  return {...item,thumbnail:item.thumbnail?.startsWith("kaban-local://cover/")?item.thumbnail:undefined};
}
function localTrack(id) {
  return typeof id==="string" && /^[0-9a-f]{16}$/.test(id) ? localCoverOnly(track(id)) : null;
}
function offlineLibrary() {
  const files=all().map(localCoverOnly).filter(Boolean);
  const linked=new Map();
  for (const f of files) {
    linked.set("local:"+f.id,f.id);
    const yt=ytIdOf(f.id);
    if (yt && !linked.has("yt:"+yt)) linked.set("yt:"+yt,f.id);
  }
  const playlists=[];
  let unreadable=false;
  try {
    for (const p of load6()) {
      if (p.system) continue;
      const ids=p.tracks.map(tr=>linked.get(tr?.source+":"+tr?.id)).filter(Boolean);
      if (ids.length) playlists.push({id:p.id,name:p.name,ids});
    }
  } catch {unreadable=true;}
  return {files,playlists,unreadable};
}
function localSession(d) {
  const pos=Number(d.index)||0;
  const queue=[];
  let index=-1;
  d.queue.forEach((item,i)=>{
    const tr=item?.source==="local" && localTrack(item.id);
    if (!tr) return;
    if (pos===i) index=queue.length;
    queue.push(tr);
  });
  return queue.length?{queue,index:Math.max(0,index),time:index<0?0:Number(d.time)||0}:null;
}
let localPlayerStarted=false;
function pauseNetworkServices() {
  currentSearch?.abort();
  void command("stop").catch(()=>{});
  if (engine && !engine.isDestroyed()) {
    if (isLoginWindow) endLoginMode();
    engine.destroy();
    engine=null;
    engineReady=Promise.resolve();
  }
  setTrack(null);
}
function resumeNetworkServices() {
  if (!localPlayerStarted || networkDenied()) return;
  startPlayerServices();
  if (uiReady && !quitting2 && !isLoginWindow) {
    startEngine();
    void refreshAccountInfo().then(changed=>changed && !networkDenied() && send3("accountChange")).catch(()=>{});
  }
}
function protectOfflineMedia() {
  import_electron15.session.defaultSession.webRequest.onBeforeRequest(
    {urls:["http://*/*","https://*/*"]},(request,done)=>{
      // Leave the updater and profile verification in the main process available.
      done({cancel:!!request.webContentsId && networkDenied()});
    });
}
