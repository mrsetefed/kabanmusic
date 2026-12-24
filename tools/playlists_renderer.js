// A slow or unavailable account must not take other playlists off the screen.
const sidebarSources = Object.fromEntries(["mine","yt","vk"].map(source=>[source,{
  value:null,serial:0,loading:null,timer:0,slow:false,error:false,retries:0,done:false
}]));
function playlistRequest(source) {
  let timer;
  const wait=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(t("Не удалось обновить плейлисты"))),8500);});
  return Promise.race([source==="mine"?api.myPlaylists():api.playlistSource(source),wait]).finally(()=>clearTimeout(timer));
}
function refreshPlaylistSource(source,force=false) {
  if (myProfile.offline || myProfile.phase!=="ready") return;
  const slot=sidebarSources[source];
  if (slot.loading && !force) return slot.loading;
  const ticket=++slot.serial;
  clearTimeout(slot.timer);
  slot.slow=slot.error=false;
  if (!slot.done) slot.timer=setTimeout(()=>{
    if (slot.serial!==ticket || myProfile.phase!=="ready") return;
    slot.slow=true;
    renderSidebarPlaylists();
  },500);
  slot.loading=playlistRequest(source).then(value=>{
    if (ticket!==slot.serial) return;
    if (!Array.isArray(value) && !(source!=="mine" && value===null)) throw new Error("invalid playlists");
    clearTimeout(slot.timer);
    slot.value=value;
    slot.retries=0;
    slot.done=true;
    if (source==="yt") ytPlaylistsCache=value;
  }).catch(()=>{
    if (ticket!==slot.serial) return;
    clearTimeout(slot.timer);
    slot.error=true;
    const delay=slot.retries++===0 ? 15000 : 60000;
    slot.timer=setTimeout(()=>{
      if (myProfile.phase==="ready" && ticket===slot.serial) void refreshPlaylistSource(source);
    },delay);
  }).finally(()=>{
    if (ticket!==slot.serial) return;
    slot.loading=null;
    if (myProfile.phase==="ready") renderSidebarPlaylists();
  });
  return slot.loading;
}
function loadSidebarPlaylists(only) {
  if (myProfile.phase!=="ready" || myProfile.offline) return;
  if (only) return refreshPlaylistSource(only,true);
  const mine=refreshPlaylistSource("mine",true);
  void refreshPlaylistSource("yt");
  void refreshPlaylistSource("vk");
  return mine;
}
function resetPlaylistAccount(source) {
  if (!["yt","vk"].includes(source)) return;
  const slot=sidebarSources[source];
  clearTimeout(slot.timer);
  slot.serial++;
  slot.loading=slot.value=null;
  slot.error=slot.done=false;
  if (source==="yt") ytPlaylistsCache=null;
  if (myProfile.phase==="ready") renderSidebarPlaylists();
}
function playlistNotices(groups) {
  for (const [source,slot] of Object.entries(sidebarSources)) {
    const label=source==="mine"?t("Мои плейлисты"):source==="yt"?"YouTube Music":t("VK Музыка");
    if (slot.loading && slot.slow) groups.push(h("p",{class:"sidebar-playlists-empty"},label+" · "+t("Загружаю плейлисты…")));
    if (!slot.error) continue;
    const retry=h("button",{class:"sidebar-playlist-row",title:t("Не удалось обновить плейлисты"),
      onclick:()=>{void refreshPlaylistSource(source);renderSidebarPlaylists();}},
      h("span",{style:"color:var(--muted);font-size:12px;white-space:normal"},label+" · "+t("Повторить загрузку")));
    groups.push(retry);
  }
  if (!groups.length && Object.values(sidebarSources).some(s=>s.loading || !s.done))
    groups.push(h("p",{class:"sidebar-playlists-empty"},t("Загружаю плейлисты…")));
}
function renderSidebarPlaylists() {
  const root=$("sidebarPlaylists");
  const mine=sidebarSources.mine.value || [];
  const yts=sidebarSources.yt.value || [];
  const vk=sidebarSources.vk.value;
