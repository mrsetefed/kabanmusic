"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const load=name=>fs.readFileSync(path.resolve(__dirname,name+".js"),"utf8");
function compile(scope, body) {
  return new Function(...Object.keys(scope),body)(...Object.values(scope));
}
const {sampleMotion,clockIsMoving}=compile({},load("page_motion")+"\nreturn {sampleMotion,clockIsMoving}");
test("a normal media clock must be observed, including a recent movement",()=>{
  const v={currentTime:0};
  let previous=null;
  function sample(now,time) {
    v.currentTime=time;
    previous={id:"A",loadAt:50,v,now,time,samples:sampleMotion(previous,now,time)};
    return clockIsMoving(previous,v,"A",50,now);
  }
  for(let n=0;n<6;n++)assert.equal(sample(n*20,1.1+n*.02),false);
  for(let n=6;n<=20;n++)assert.equal(sample(n*20,1.1+n*.02),true);
  assert.equal(clockIsMoving(previous,v,"A",80,400),false);
  assert.equal(clockIsMoving(previous,v,"B",50,400),false);
  assert.equal(clockIsMoving(previous,{...v},"A",50,400),false);
  assert.equal(clockIsMoving(previous,v,"A",50,650),false);
  for(let n=21;n<=35;n++){
    const moving=sample(n*20,1.5);
    if(n>24)assert.equal(moving,false);
  }
  assert.equal(sample(720,32),false);
  assert.equal(sample(740,0.2),false);
  assert.equal(sample(1200,0.35),false);
});
const never=()=>new Promise(()=>{});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
function harness(sources,yt=async()=>({}),mergeMusicSearch=()=>[]) {
  const events=[],stats=[];
  const code=load("search_main").replace("SEARCH_LIMIT = 8000","SEARCH_LIMIT = 130").replaceAll("6500","85");
  const deps={sources,require,yt,mergeMusicSearch,list:()=>[],rankHits:(_,xs)=>xs,mergeResults:lists=>lists.flat(),
    getStore:()=>({sourcePriority:[]}),send3:(_,ev)=>events.push(ev),capture:info=>stats.push(info)};
  const api=compile(deps,code+"\ntraceSearch=capture;return {searchAll, search, searchScope, searchDeadline}");
  return {...api,events,stats};
}
test("a stuck login check cannot hold back the first result or the next query",async()=>{
  let loginCalls=0;
  const sources=[{id:"local",name:"PC",enabled:()=>true,search:q=>[{title:q}]},
    {id:"vk",name:"VK",enabled:()=>{loginCalls++;return never()},search:()=>assert.fail()}];
  const h=harness(sources);
  const first=h.searchAll("private query",1);
  await wait(20);
  assert.equal(h.events[0].hits[0].title,"private query");
  assert.deepEqual(h.events[0].pending,["VK"]);
  const result=await first;
  assert.deepEqual(result.failed,["VK"]);
  assert.equal(result.hits.length,1);
  assert.equal(loginCalls,1);
  assert.ok(!JSON.stringify(h.stats).includes("private query"));
  const old=h.searchAll("Old",2);
  await wait(10);
  sources[1].enabled=()=>false;
  const newer=h.searchAll("New",3);
  const answers=await Promise.all([old,newer]);
  assert.equal(answers[1].hits[0].title,"New");
  assert.equal(h.stats.length,2);
  assert.ok(!h.events.some(x=>x.id===2 && x.failed.length));
  assert.deepEqual((await h.searchAll(" ",4)).hits,[]);
});
test("two useful YouTube replies survive a missing video reply",async()=>{
  const sources=[{id:"yt",name:"YouTube Music",enabled:()=>true}];
  const yt=async()=>({music:{search:async(q,o)=>o?.type==="video"?never():o?.type||"all"}});
  const h=harness(sources,yt,(...parts)=>parts.filter(x=>x.status==="fulfilled").map(x=>x.value));
  sources[0].search=h.search;
  const done=h.searchAll("Input text",5);
  await wait(15);
  assert.deepEqual(h.events.at(-1).hits,["all","song"]);
  assert.deepEqual((await done).hits,["all","song"]);
  assert.equal(h.stats[0].yt.timings.video.state,"rejected");
  assert.ok(!JSON.stringify(h.stats).includes("Input text"));
});
test("canceling a request aborts its own source operations",async()=>{
  const h=harness([]);
  const outer=new AbortController();
  let signal;
  const run=h.searchDeadline(async()=>{
    signal=h.searchScope.getStore();
    return never();
  },120,outer.signal);
  outer.abort();
  await assert.rejects(run);
  assert.ok(signal.aborted);
});
function profiles(signed=false) {
  const crypto=require("node:crypto");
  const {publicKey,privateKey}=crypto.generateKeyPairSync("ed25519");
  const pem=publicKey.export({format:"pem",type:"spki"});
  const release=signed?"0.18.20":"0.18.19";
  const state={},requests=[],events=[];
  let saved=null,blocked=false,offline=false,version="0.18.19",stops=0;
  const newer=(a,b)=>a.localeCompare(b,undefined,{numeric:true})>0;
  const deps={require,t:s=>s,str:s=>s,newer,getStore:()=>state,saveStore:v=>Object.assign(state,v),send3:(_,p)=>events.push(p),
    encrypt:k=>"enc:"+k,decrypt:k=>k.slice(4),phoneConfig:()=>state.pairing,
    pauseNetworkServices:()=>{stops++},resumeNetworkServices:()=>{},mini:null,trayPanel:null,currentSearch:null,syncWindowsMediaKeys:()=>{},
    import_electron15:{app:{getVersion:()=>release},net:{fetch:async(url,o)=>{
      const endpoint=url.split("/").pop();
      requests.push({endpoint,opts:o});
      assert.equal(o.redirect,"error");
      assert.equal(o.credentials,"omit");
      assert.equal(o.headers["x-kaban-version"],release);
      if(Number.isInteger(offline))return Response.json({error:"test"},{status:offline});
      if(offline)throw Error("unreachable");
      if(endpoint==="version")return Response.json({minimum:version});
      assert.equal(endpoint,"profile");
      if(o.method==="DELETE"){saved=null;return Response.json({blocked})}
      if(newer(version,release))return Response.json({minimum:version},{status:426});
      if(o.method==="POST")saved=JSON.parse(o.body);
      if(!saved&&!blocked)return Response.json({missing:true,blocked:false});
      const id=state.kabanProfile.id;
      const localPermit=signed && !blocked?crypto.sign(null,Buffer.from("kabanmusic-local-v1:"+id),privateKey).toString("base64url"):undefined;
      return Response.json({id,blocked,owned:!!saved?.pair,localPermit});
    }}}};
  const open=()=>compile(deps,load("../pairing/pc/profile_main").replace('"__OFFLINE_PUBLIC_KEY__"',JSON.stringify(pem))+
    "\nreturn {profileInfo,profileDenied,networkDenied,saveKabanProfile,eraseKabanProfile,checkKabanProfile}");
  return {open,state,requests,events,remove:()=>saved=null,setBlock:v=>blocked=v,setOffline:v=>offline=v,setVersion:v=>version=v,stops:()=>stops};
}
test("a signed profile can restart indefinitely offline, then rejoin and observe a new block",async()=>{
  const h=profiles(true),p=h.open();
  await p.saveKabanProfile({label:"Test"});
  assert.ok(h.state.kabanProfile.localPermit);
  assert.ok(!h.events.some(e=>e.localPermit||e.key));
  const restarted=h.open();
  h.setOffline(true);
  assert.equal((await restarted.checkKabanProfile()).offline,true);
  assert.equal(restarted.profileDenied(),false);
  assert.equal(restarted.networkDenied(),true);
  h.setOffline(503);
  assert.equal((await h.open().checkKabanProfile()).offline,true);
  h.setOffline(false);
  assert.equal((await restarted.checkKabanProfile()).offline,false);
  assert.equal(restarted.networkDenied(),false);
  h.setOffline(true);
  assert.equal((await restarted.checkKabanProfile()).offline,true);
  assert.equal(h.stops(),1);
  h.setOffline(false);
  h.setBlock(true);
  assert.equal((await restarted.checkKabanProfile()).phase,"blocked");
  assert.ok(!h.state.kabanProfile.localPermit);
  h.setOffline(true);
  const blocked=h.open();
  await assert.rejects(blocked.checkKabanProfile());
  assert.equal(blocked.profileInfo().phase,"blocked");
  h.setOffline(false);
  h.setBlock(false);
  assert.equal((await blocked.checkKabanProfile()).phase,"ready");
  h.setVersion("0.18.21");
  assert.equal((await blocked.checkKabanProfile()).phase,"update");
  h.setOffline(true);
  const older=h.open();
  assert.equal(older.profileInfo().phase,"update");
  await assert.rejects(older.checkKabanProfile());
  assert.ok(older.profileDenied()&&!h.state.kabanProfile.localPermit);
  h.setOffline(false);
  h.setVersion("0.18.20");
  assert.equal((await older.checkKabanProfile()).phase,"ready");
  assert.ok(h.state.kabanProfile.localPermit);
});
test("no offline grant for unavailable first run, edited receipts, different keys, erased or missing records or refusals",async()=>{
  const h=profiles(true),p=h.open();
  h.setOffline(true);
  await assert.rejects(p.checkKabanProfile());
  h.setOffline(false);
  await p.saveKabanProfile({label:"Test"});
  const saved={...h.state.kabanProfile};
  h.setOffline(true);
  for(const patch of [{localPermit:undefined},{localPermit:"b".repeat(86)},{id:"0".repeat(32)},
    {key:"enc:"+"1".repeat(64)},{key:"bad"},{label:""},{blocked:true},{shared:false}]){
    h.state.kabanProfile={...saved,...patch};
    const cold=h.open();
    await assert.rejects(cold.checkKabanProfile());
    assert.ok(cold.profileDenied());
  }
  for(const status of [401,403,429,400,404]){
    h.state.kabanProfile={...saved};
    h.setOffline(status);
    const cold=h.open();
    await assert.rejects(cold.checkKabanProfile());
    assert.ok(cold.profileDenied());
    if(status===401||status===403)assert.ok(!h.state.kabanProfile.localPermit);
  }
  h.state.kabanProfile={...saved};
  h.setOffline(false);
  h.remove();
  assert.equal((await p.checkKabanProfile()).phase,"register");
  assert.ok(!h.state.kabanProfile.localPermit);
  await p.saveKabanProfile({label:"New"});
  await p.eraseKabanProfile();
  assert.ok(!h.state.kabanProfile.localPermit);
});
test("the local-only API restricts playback and maps playlist entries to indexed files without editing originals",()=>{
  const files=[{id:"a".repeat(16),source:"local",thumbnail:"https://example.org/cover"},
    {id:"b".repeat(16),source:"local",thumbnail:"kaban-local://cover/example"}];
  const playlist={id:"playlist",name:"Mixed",tracks:[{source:"vk",id:"123"},{source:"yt",id:"song"},
    {source:"local",id:files[1].id},{source:"yt",id:"song"}]};
  const lib=compile({all:()=>files,track:id=>files.find(f=>f.id===id),ytIdOf:id=>id===files[0].id?"song":undefined,
    load6:()=>[playlist]},load("../pairing/pc/offline_main")+"\nreturn {localIpc,offlineLibrary,localSession}");
  const data=lib.offlineLibrary();
  assert.deepEqual(data.playlists[0].ids,[files[0].id,files[1].id,files[0].id]);
  assert.equal(playlist.tracks.length,4);
  assert.equal(data.files[0].thumbnail,undefined);
  assert.equal(data.files[1].thumbnail,files[1].thumbnail);
  for(const op of ["search","serverSearch","profileSave","pairBegin","ytLoad","vkStreamUrl","directUrl","status","radio","download","resolve","myPlaylistDelete"])
    assert.ok(!lib.localIpc(op,[]),op);
  assert.ok(!lib.localIpc("ytCommand",["play"]));
  assert.ok(!lib.localIpc("likeToggle",[{source:"yt",id:"song"}]));
  assert.ok(lib.localIpc("likeToggle",[files[0]]));
  const session=lib.localSession({queue:playlist.tracks,index:2,time:40});
  assert.deepEqual(session,{index:0,time:40,queue:[files[1]]});
});
test("mandatory registration, no hidden upload of a legacy local name, no skip or empty name",async()=>{
  const h=profiles(),p=h.open(),first=p.profileInfo();
  assert.match(first.id,/^[a-f0-9]{32}$/);
  assert.ok(!first.key);
  Object.assign(h.state.kabanProfile,{label:"Local",asked:true,shared:false});
  assert.equal((await p.checkKabanProfile()).phase,"register");
  assert.equal(h.requests.length,1);
  assert.equal(h.requests[0].endpoint,"version");
  assert.ok(!JSON.stringify(h.requests).includes("Local"));
  assert.equal(h.requests[0].opts.headers["x-profile-key"],undefined);
  for(const form of [{shared:false,label:"Name"},{label:"\u200b\u2800 "},{label:" \n "},{label:"\u0301"}])
    await assert.rejects(p.saveKabanProfile(form));
  assert.equal(h.requests.length,1);
  h.setOffline(true);await assert.rejects(p.saveKabanProfile({label:"Name"}));
  assert.ok(p.profileDenied());
  h.setOffline(false);
  const user=await p.saveKabanProfile({label:" Alex "});
  assert.equal(user.label,"Alex");
  assert.equal(user.phase,"ready");
  assert.equal(user.shared,true);
  assert.equal(user.id,first.id);
  assert.ok(!p.profileDenied());
  assert.ok(!h.events.some(e=>e.key));
  assert.deepEqual(JSON.parse(h.requests.at(-1).opts.body),{label:"Alex",account:"",version:"0.18.19"});
  const restart=h.open();
  assert.ok(restart.profileDenied());
  h.setOffline(true);await assert.rejects(restart.checkKabanProfile());
  assert.ok(restart.profileDenied());
  h.setOffline(false);
  assert.equal((await restart.checkKabanProfile()).id,first.id);
  assert.ok(!restart.profileDenied());
});
test("legacy pair migrates once and profile deletion returns to registration without lifting a ban",async()=>{
  const h=profiles(),p=h.open();
  const first=p.profileInfo();
  h.state.pairing={protocol:2,pair:"1".repeat(32),key:"2".repeat(64)};
  await p.saveKabanProfile({label:"Test"});
  assert.ok(h.state.pairing.owned);
  assert.equal(h.requests.at(-1).opts.headers["x-pair-key"],h.state.pairing.key);
  h.setBlock(true);
  assert.equal((await p.checkKabanProfile()).phase,"blocked");
  assert.equal(h.stops(),1);
  await assert.rejects(p.saveKabanProfile({label:"Other"}));
  assert.equal((await p.eraseKabanProfile()).phase,"blocked");
  assert.equal(h.state.pairing,undefined);
  assert.equal((await p.checkKabanProfile()).phase,"blocked");
  h.setBlock(false);
  assert.equal((await p.checkKabanProfile()).phase,"register");
  assert.ok(p.profileDenied());
  assert.equal((await p.saveKabanProfile({label:"Return"})).id,first.id);
  assert.equal((await p.eraseKabanProfile()).phase,"register");
  assert.ok(p.profileDenied());
});
test("a version floor stops playback independently of an administrator ban and permits rollback",async()=>{
  const h=profiles(),p=h.open();
  await p.saveKabanProfile({label:"User"});
  h.setVersion("0.18.100");
  const result=await p.checkKabanProfile();
  assert.equal(result.phase,"update");
  assert.equal(result.minimum,"0.18.100");
  assert.equal(result.blocked,false);
  assert.ok(p.profileDenied());
  assert.equal(h.stops(),1);
  h.setVersion("0.18.19");
  assert.equal((await p.checkKabanProfile()).phase,"ready");
  h.setBlock(true);
  assert.equal((await p.checkKabanProfile()).phase,"blocked");
  h.setVersion("0.18.20");
  assert.equal((await p.checkKabanProfile()).phase,"update");
  h.setVersion("0.18.19");
  assert.equal((await p.checkKabanProfile()).phase,"blocked");
  assert.ok(p.profileDenied());
});
test("a lower minimum notifies the first-run screen before a profile exists",async()=>{
  const h=profiles(),p=h.open();
  h.setVersion("0.18.20");
  await p.checkKabanProfile();
  assert.equal(h.events.at(-1).phase,"update");
  h.setVersion("0.18.19");
  await p.checkKabanProfile();
  assert.equal(h.events.at(-1).phase,"register");
  assert.ok(p.profileDenied());
  assert.ok(h.requests.every(r=>r.endpoint==="version"&&!r.opts.headers["x-profile-key"]));
});
test("unreadable and malformed playlist files stay untouched and can be retried",async()=>{
  let raw=Error("read error"),writes=0,lists=null;
  const scope={t:s=>s,file4:()=>"test",import_node_fs9:{readFileSync:()=>{if(raw instanceof Error)throw raw;return raw}},
    ensureDownloads:()=>{if(!api.readPlaylistStore().length)writes++},list3:()=>api.readPlaylistStore()};
  const api=compile(scope,"let lists=null;\n"+load("playlists_main")+"\nplaylistTrace=()=>{};return {readPlaylistStore,playlistSource}");
  for(const data of [raw,"broken",'{"not":"an array"}','[{"id":"broken"}]']){
    raw=data;
    await assert.rejects(api.playlistSource("mine"));
    assert.equal(writes,0);
  }
  raw='[{"id":"saved","tracks":[]}]';
  assert.equal((await api.playlistSource("mine"))[0].id,"saved");
  assert.equal(writes,0);
});
test("playlist sources update independently, keep successful rows on errors and ignore superseded replies",async()=>{
  const replies=[];
  let first,late;
  const scope={api:{myPlaylists:async()=>[{id:"local"}],playlistSource:s=>s==="yt"?new Promise(r=>first=r):never()},
    clearTimeout,setTimeout:(fn,delay)=>{const handle=setTimeout(fn,delay);handle.unref();return handle},
    myProfile:{phase:"ready"},t:s=>s,draw:()=>replies.push(1)};
  const src=load("playlists_renderer").split("function playlistNotices")[0];
  const ui=compile(scope,"let ytPlaylistsCache=null; const renderSidebarPlaylists=draw;\n"+src+
    "\nreturn {loadSidebarPlaylists,sidebarSources,resetPlaylistAccount}");
  await ui.loadSidebarPlaylists();
  assert.equal(ui.sidebarSources.mine.value[0].id,"local");
  assert.ok(ui.sidebarSources.vk.loading&&ui.sidebarSources.yt.loading);
  first([{id:"yt"}]);await ui.sidebarSources.yt.loading;
  scope.api.playlistSource=async()=>{throw Error("offline")};
  await ui.loadSidebarPlaylists("yt");
  assert.equal(ui.sidebarSources.yt.value[0].id,"yt");
  assert.equal(ui.sidebarSources.yt.error,true);
  scope.api.playlistSource=()=>new Promise(r=>late=r);
  const old=ui.loadSidebarPlaylists("yt");
  ui.resetPlaylistAccount("yt");
  scope.api.playlistSource=async()=>[{id:"replaced"}];
  await ui.loadSidebarPlaylists("yt");
  late([{id:"obsolete"}]);await old;
  assert.equal(ui.sidebarSources.yt.value[0].id,"replaced");
  assert.equal(ui.sidebarSources.mine.value[0].id,"local");
  assert.ok(replies.length>2);
});
test("only manual server search sends a query, with no profile or library data",async()=>{
  const calls=[],stats=[];
  const scope={
    require,desktopVersion:()=>"0.18.19",relayBase:"https://test.invalid",getStore:()=>({sourcePriority:["yt"]}),
    sources:[],list:()=>[],rankHits:(_,rows)=>rows,mergeResults:lists=>lists.flat(),
    track2:t=>t,capture:event=>stats.push(event),globalThis:{fetch:async(url,opts)=>{
      calls.push({url,opts});
      return {ok:true,json:async()=>({tracks:[{title:"Song",id:"123456abcde",artist:"Band",streamUrl:"ignored"}]})};
    }}
  };
  const api=compile(scope,load("search_main")+"\ntraceSearch=capture; return {searchAll,searchViaServer}");
  await api.searchAll("local only",1,Date.now());
  assert.equal(calls.length,0);
  await api.searchViaServer("expired",2,Date.now()-20000);
  assert.equal(calls.length,0);
  const result=await api.searchViaServer("manual",3,Date.now());
  assert.equal(result.hits[0].source,"yt");
  assert.equal(result.hits[0].streamUrl,undefined);
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,"https://test.invalid/api/search");
  assert.deepEqual(JSON.parse(calls[0].opts.body),{q:"manual"});
  assert.deepEqual(Object.keys(calls[0].opts.headers).sort(),["content-type","x-kaban-search","x-kaban-version"]);
  assert.equal(calls[0].opts.credentials,"omit");
  assert.equal(calls[0].opts.redirect,"error");
  assert.ok(!JSON.stringify(stats).includes("local only"));
});
test("manual results keep local tracks, append new songs and deduplicate YouTube IDs",()=>{
  const add=compile({songKey:t=>t.title},load("search_renderer")+"\nreturn addManualHits");
  const track=(source,id,title)=>({variants:[{source,id,title,artist:"Band"}]});
  const before=[track("local","1","A"),track("yt","2","B")];
  const after=add(before,[track("yt","3","A"),track("yt","2","Another title"),track("yt","4","C")]);
  assert.equal(before[0].variants.length,1);
  assert.deepEqual(after.map(h=>h.variants.map(t=>t.id)),[["1","3"],["2"],["4"]]);
});
