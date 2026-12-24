// Keep this view separate so a late online response cannot replace the local list.
let offlineLibraryRevision=0;
let offlineSelection="";
let offlineRadio=true;
let suspendedQueue=null;
function offlineRows(tracks,label) {
  // Bound the initial DOM even when a folder contains thousands of files.
  const list=h("div",{class:"tracks"});
  let offset=0;
  const more=h("button",{class:"btn"},t("Показать ещё"));
  const append=()=>{
    more.remove();
    const end=Math.min(offset+150,tracks.length);
    for (;offset<end;offset++) {
      const i=offset;
      list.append(trackRow(tracks[i],{index:i,onPlay:()=>player.playList(tracks,i,label)}));
    }
    if (offset<tracks.length) list.append(more);
  };
  more.onclick=()=>{append();markPlaying();};
  append();
  return list;
}
function diskItem(item) {
  return item?.source==="local" && !item.unavailable && /^[a-f0-9]{16}$/.test(item.id) &&
    streamOf(item)==="kaban-local://track/"+item.id;
}
function localQueueOnly() {
  const keep=item=>({...item,thumbnail:item.thumbnail?.startsWith("kaban-local://cover/")?item.thumbnail:undefined,
    replacementFor:undefined,replacedFrom:undefined});
  offlineRadio=player.radio;
  player.radio=false;
  const index=player.queue.slice(0,player.index).filter(diskItem).length;
  const files=player.queue.filter(diskItem).map(keep);
  if (diskItem(player.current)) {
    if (files.length!==player.queue.length) {
      const positions=player.queue.map((item,i)=>diskItem(item)?i:-1).filter(i=>i>=0);
      suspendedQueue={queue:player.queue,positions,files,original:files.slice()};
    }
    player.index=index;
    player.current=files[index]||keep(player.current);
    files[index]=player.current;
  } else {
    if (player.current) suspendedQueue={queue:player.queue,index:player.index,time:player.restored??player.time};
    ++player.loadSeq;
    player.userPaused=true;
    player.stopEngines();
    player.audio.removeAttribute("src");
    player.audio.load();
    player.pendingSeek=player.restored=player.current=null;
    player.time=player.duration=0;
    player.index=-1;
    player.playing=player.buffering=false;
    delete $("npLike").dataset.key;
  }
  player.queue=files;
  player.render();
  renderQueue();
}
function leaveOffline() {
  ++offlineLibraryRevision;
  $("offlineNav")?.remove();
  $("offlineMain")?.remove();
  offlineSelection="";
  player.radio=offlineRadio;
  const held=suspendedQueue;
  if (held?.files && player.queue===held.files && held.original.length===player.queue.length &&
      held.original.every((item,i)=>item===player.queue[i]) && held.positions[player.index]!=null) {
    player.index=held.positions[player.index];
    player.queue=held.queue;
    player.current=player.queue[player.index];
  } else if (!player.current && held && !held.files)
    player.restore(suspendedQueue.queue,suspendedQueue.index,suspendedQueue.time);
  suspendedQueue=null;
  player.render();
  renderQueue();
}
function offlineView() {
  if ($("offlineMain") || !myProfile.offline) return;
  currentView="offline";
  backStack.length=0;
  cancelSearchView?.();
  for (const slot of Object.values(sidebarSources)) {
    clearTimeout(slot.timer);
    slot.serial++;
    slot.loading=null;
  }
  for (const d of document.querySelectorAll("dialog[open]")) d.close();
  document.querySelectorAll(".modal-overlay").forEach(d=>d.remove());
  $("menu").hidden=true;
  $("mainWrap").scrollTop=0;
  localQueueOnly();
  const retry=h("button",{class:"btn",id:"offlineRetry",onclick:async()=>{
    retry.disabled=true;
    retry.textContent=t("Проверяю…");
    await checkAccess();
    if (myProfile.offline) toast(t("Пока нет связи с сервером. Музыка на компьютере доступна."));
    retry.textContent=t("Проверить связь");
    retry.disabled=false;
  }},t("Проверить связь"));
  const nav=h("div",{id:"offlineNav"},
    h("div",{id:"offlineGroups"}),
    h("div",{class:"offline-connection"},
      h("strong",{},t("Автономный режим")),
      h("p",{},t("Когда сервер ответит, онлайн-разделы откроются автоматически.")),retry));
  document.querySelector(".sidebar").append(nav);
  const input=h("input",{type:"search",id:"offlineSearch",class:"modal-input",autocomplete:"off",spellcheck:false,
    placeholder:t("Поиск по файлам на ПК")});
  input.setAttribute("aria-label",input.placeholder);
  const action=async (button,fn)=>{
    button.disabled=true;
    try {await fn();await refreshOfflineLibrary();}
    catch(e){toast(errMsg(e),true);}
    finally{button.disabled=false;}
  };
  const add=h("button",{class:"btn",id:"offlineAdd",onclick:()=>action(add,()=>api.localAddFolders())},t("Добавить папку…"));
  const scan=h("button",{class:"btn",id:"offlineScan",title:t("Пересканировать"),onclick:()=>action(scan,()=>api.localRescan())},icon("refresh"));
  scan.setAttribute("aria-label",scan.title);
  $("mainWrap").append(h("div",{id:"offlineMain"},
    h("div",{class:"head-row"},h("h1",{id:"offlineTitle"},t("На компьютере")),h("div",{class:"actions"},add,scan)),
    h("div",{class:"offline-filter"},input,h("span",{class:"muted",id:"offlineCount",role:"status"})),
    h("div",{id:"offlineResults"},loading())));
  void refreshOfflineLibrary();
}
async function refreshOfflineLibrary() {
  const revision=++offlineLibraryRevision;
  const input=$("offlineSearch"),results=$("offlineResults"),nav=$("offlineGroups");
  if (!myProfile.offline || !input) return;
  try {
    const [{files,playlists,unreadable},status]=await Promise.all([api.offlineLibrary(),api.localStatus()]);
    if (!myProfile.offline || revision!==offlineLibraryRevision || !input.isConnected) return;
    const byId=new Map(files.filter(diskItem).map(f=>[f.id,f]));
    const all=[...byId.values()].sort((a,b)=>a.artist.localeCompare(b.artist)||byTitle(a,b));
    const downloads=all.filter(f=>f.downloaded).sort((a,b)=>b.mtime-a.mtime);
    const sections=[
      {id:"downloads",name:t("Скачанное"),icon:"download",items:downloads},
      {id:"all",name:t("На компьютере"),icon:"library",items:all},
      ...playlists.map(p=>({id:"list-"+p.id,name:p.name,icon:"queue",items:p.ids.map(id=>byId.get(id)).filter(Boolean)}))
    ];
    let active=sections.find(s=>s.id===offlineSelection)||sections[downloads.length?0:1];
    if (all.length) offlineSelection=active.id;
    const normalize=s=>s.toLowerCase().replace(/ё/g,"е");
    const redraw=()=>{
      const terms=normalize(input.value).trim().split(/\s+/).filter(Boolean);
      const rows=terms.length?active.items.filter(f=>{
        const key=normalize([f.title,f.artist,f.album,f.folder].join(" "));
        return terms.every(term=>key.includes(term));
      }):active.items;
      $("offlineTitle").textContent=active.name;
      $("offlineCount").textContent=status.scanning?t("Обновляю… треков: {0}",rows.length):t("Треков: {0}",rows.length);
      results.replaceChildren(rows.length?staticTracks(rows,active.name):
        h("div",{class:"empty"},terms.length?t("Совпадений в этом разделе нет."):status.scanning?t("Читаю папки…"):
          active.id==="downloads"?t("Здесь появятся треки, скачанные в KabanMusic."):t("Добавь папку с музыкой, чтобы слушать её без интернета.")));
    };
    const buttons=sections.map(section=>{
      const button=h("button",{class:"nav",title:section.name},icon(section.icon),h("span",{},section.name),h("small",{},String(section.items.length)));
      button.dataset.localSection=section.id;
      button.classList.toggle("active",section===active);
      button.onclick=()=>{
        active=section;
        offlineSelection=section.id;
        input.value="";
        $("mainWrap").scrollTop=0;
        buttons.forEach(b=>b.classList.toggle("active",b===button));
        redraw();
      };
      return button;
    });
    nav.replaceChildren(...buttons.slice(0,2));
    if (playlists.length) nav.append(h("h2",{},t("Мои плейлисты")),...buttons.slice(2));
    if (unreadable) nav.append(h("p",{class:"muted"},t("Не удалось прочитать свои плейлисты. Файл сохранён без изменений.")));
    input.oninput=redraw;
    redraw();
  } catch(e) {
    if (revision===offlineLibraryRevision) results.replaceChildren(h("div",{class:"empty"},errMsg(e)));
  }
}
