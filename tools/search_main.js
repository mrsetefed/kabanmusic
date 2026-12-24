const SEARCH_LIMIT = 8000;
const searchScope = new (require("node:async_hooks").AsyncLocalStorage)();
let currentSearch = null;
function searchDeadline(task, ms, parent) {
  const ctl = new AbortController();
  const signal = parent ? AbortSignal.any([parent,ctl.signal]) : ctl.signal;
  const timer = setTimeout(() => ctl.abort(), ms);
  return new Promise((resolve, reject) => {
    const stop = () => reject(new Error("Search timed out"));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    searchScope.run(signal, async () => {
      try { resolve(await task(signal)); } catch (e) { reject(e); }
      finally { signal.removeEventListener("abort", stop); }
    });
  }).finally(() => clearTimeout(timer));
}
function musicFetch(input, init) {
  let path;
  try { path = new URL(input.url ?? input).pathname; } catch {}
  const boot = path === "/sw.js_data" || path === "/youtubei/v1/config";
  const lookup = path === "/youtubei/v1/search" ||
    (path === "/youtubei/v1/browse" && !!searchScope.getStore());
  if (!boot && !lookup) return ytSession.fetch(input, init);
  const signals = [AbortSignal.timeout(boot ? 2300 : 6500), init?.signal, input?.signal, lookup && searchScope.getStore()].filter(Boolean);
  return ytSession.fetch(input, { ...init, signal: AbortSignal.any(signals) });
}
async function search(query, partial, timings) {
  const started = Date.now();
  const c = await yt();
  if (timings) timings.session = Date.now()-started;
  const parts = [{},{},{}];
  const parent = searchScope.getStore();
  parent?.throwIfAborted();
  await Promise.all([undefined,"song","video"].map(async (type,i) => {
    const at = Date.now();
    const key = type||"all";
    if (timings) timings[key]={state:"pending"};
    try {
      const value = await searchDeadline(() => type ? c.music.search(query,{type}) : c.music.search(query), 6500, parent);
      parts[i] = {status:"fulfilled",value};
      if (partial && !parent?.aborted) partial(mergeMusicSearch(...parts));
    } catch { parts[i] = {status:"rejected"}; }
    if (timings) timings[key]={state:parts[i].status,ms:Date.now()-at};
  }));
  if (!parts.some(p=>p.status==="fulfilled")) throw new Error("YouTube Music unavailable");
  return mergeMusicSearch(...parts);
}
function traceSearch(info) {
  // Never include search text, IDs, account data or raw service errors.
  const fs = require("node:fs/promises");
  const file = require("node:path").join(import_electron15.app.getPath("userData"), "search.log");
  void (async()=>{
    const st = await fs.stat(file).catch(()=>null);
    if (st?.size > 256 * 1024) await fs.rename(file,file+".old");
    await fs.appendFile(file, `${new Date().toISOString()} ${JSON.stringify(info)}\n`);
  })().catch(()=>{});
}
// This route is used only by the explicit server retry button in the search view.
// Node's independent HTTP client needs no Chromium cookie store or account data.
async function searchViaServer(query,id,askedAt) {
  const q = query.trim();
  currentSearch?.abort();
  if (!q || q.length > 200 || Date.now()-askedAt > SEARCH_LIMIT) return {id,hits:[],failed:["YouTube Music"],pending:[]};
  const controller = currentSearch = new AbortController();
  controller.queryId = id;
  const started = Date.now();
  try {
    const tracks = await searchDeadline(async signal=>{
      const res = await globalThis.fetch(relayBase+"/api/search",{
        method:"POST", redirect:"error", credentials:"omit", signal,
        headers:{"content-type":"application/json","x-kaban-search":"manual","x-kaban-version":desktopVersion()},
        body:JSON.stringify({q})
      });
      if (res.status === 426) {
        const info = await res.json();
        if (isOutdated(info.minimum)) setRequiredVersion(info.minimum);
      }
      if (!res.ok) throw Error("server unavailable");
      const data = await res.json();
      if (!Array.isArray(data.tracks)) throw Error("invalid results");
      return data.tracks.slice(0,20).filter(tr=>typeof tr?.title==="string" && tr.title && /^[\w-]{11}$/.test(tr.id)).map(tr=>
        track2({source:"yt",id:tr.id,title:tr.title.slice(0,500),artist:String(tr.artist||"").slice(0,500),
          album:typeof tr.album==="string"?tr.album.slice(0,500):undefined,durationSec:tr.durationSec,
          thumbnail:typeof tr.thumbnail==="string" && tr.thumbnail.length<=500 &&
            /^https:\/\/(?:[\w-]+\.)*(?:ytimg\.com|googleusercontent\.com|ggpht\.com)\//.test(tr.thumbnail)?tr.thumbnail:undefined}));
    }, SEARCH_LIMIT,controller.signal);
    const hits = mergeResults([tracks],getStore().sourcePriority);
    if (!controller.signal.aborted) traceSearch({manual:true,ms:Date.now()-started,count:hits.length});
    return {id,hits,failed:[],pending:[]};
  } catch {
    if (!controller.signal.aborted) traceSearch({manual:true,ms:Date.now()-started,failed:true});
    return {id,hits:[],failed:["YouTube Music"],pending:[]};
  } finally {
    if (currentSearch === controller) currentSearch = null;
  }
}
async function searchAll(query, id, askedAt) {
  const q = query.trim();
  currentSearch?.abort();
  currentSearch = null;
  if (!q) return {id, hits:[], failed:[], pending:[]};
  if (Date.now()-askedAt > SEARCH_LIMIT) return {id,hits:[],failed:sources.map(s=>s.name),pending:[]};
  const controller = currentSearch = new AbortController();
  controller.queryId = id;
  const started = Date.now();
  const lists = sources.map(()=>[]);
  const liked = new Set(list().map(e=>trackKey(e.track)));
  const failed = [];
  const stats = {};
  const pending = new Set(sources.map(s=>s.name));
  let first = null;
  const make = () => ({
    id, failed: [...failed], pending: [...pending],
    hits: rankHits(q, mergeResults(lists, getStore().sourcePriority), h=>liked.has(trackKey(h))?2:0)
  });
  await Promise.all(sources.map(async (src,i)=>{
    let state = "check";
    let enabledAt = 0;
    const timings = src.id==="yt"?{}:undefined;
    let complete = false;
    const progress = rows => {
      if (complete || controller.signal.aborted || !rows.length) return;
      lists[i] = rows;
      first ??= Date.now()-started;
      send3("searchProgress",make());
    };
    try {
      const rows = await searchDeadline(async signal=>{
        const enabled = await src.enabled();
        if (signal.aborted) return [];
        enabledAt = Date.now()-started;
        if (!enabled) { state="off"; return []; }
        state="query";
        return src.id==="yt"?src.search(q,progress,timings):src.search(q);
      },SEARCH_LIMIT,controller.signal);
      lists[i]=rows;
      if (state==="query") state="ok";
    } catch {
      state += "-failed";
      failed.push(src.name);
    } finally {
      complete=true;
      pending.delete(src.name);
      if (lists[i].length) first ??= Date.now()-started;
      stats[src.id] = {state,enabledAt,ms:Date.now()-started,count:lists[i].length,timings};
      if (pending.size && !controller.signal.aborted && lists.some(rows=>rows.length)) send3("searchProgress",make());
    }
  }));
  if (!controller.signal.aborted) {
    traceSearch({first,ms:Date.now()-started,...stats});
  }
  if (currentSearch===controller) currentSearch=null;
  return make();
}
