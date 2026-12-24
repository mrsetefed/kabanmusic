// Each source has an independent IPC request. Never record playlist names or account IDs.
let playlistLogWrite = Promise.resolve();
function playlistTrace(source,state,start,count) {
  const fs = require("node:fs/promises");
  const f = require("node:path").join(import_electron15.app.getPath("userData"),"playlists.log");
  const line = [new Date().toISOString(),source,state,Math.max(0,Date.now()-start)+"ms",count ?? "-"].join(" ")+"\n";
  playlistLogWrite = playlistLogWrite.then(async()=>{
    const st = await fs.stat(f).catch(()=>null);
    if (st?.size>131072) await fs.rename(f,f+".old");
    await fs.appendFile(f,line);
  }).catch(()=>{});
}
function readPlaylistStore() {
  if (lists) return lists;
  try {
    const raw=JSON.parse(import_node_fs9.readFileSync(file4(),"utf8"));
    if (!Array.isArray(raw) || raw.some(p=>!p || typeof p.id!=="string" || !Array.isArray(p.tracks)))
      throw new Error("invalid playlist file");
    return lists=raw;
  } catch(e) {
    if (e.code==="ENOENT") return lists=[];
    // A failed first read must not be cached as an empty library or overwritten by ensureDownloads.
    throw new Error(t("Не удалось прочитать свои плейлисты. Файл сохранён без изменений."));
  }
}
function ensureDownloadList() {
  ensureDownloads(()=>all().filter(tr=>tr.downloaded).sort((a,b)=>b.mtime-a.mtime));
}
async function playlistSource(source) {
  if (!["mine","yt","vk"].includes(source)) throw new Error("bad playlist source");
  const start=Date.now();
  let stage="read";
  try {
    let result;
    if (source==="mine") {
      ensureDownloadList();
      result=list3();
    } else {
      result=await searchDeadline(async signal=>{
        stage="login";
        const connected=await (source==="yt"?isLoggedIn():loggedIn());
        signal.throwIfAborted();
        if (!connected) return null;
        stage="list";
        return source==="yt"?playlists():playlists2();
      },8000);
    }
    playlistTrace(source,result===null?"off":"ok",start,result?.length);
    return result;
  } catch(e) {
    playlistTrace(source,stage+"-failed",start);
    throw e;
  }
}
