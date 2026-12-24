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
test("local-only profile uses no network requests, exposes no key and survives restart",async()=>{
  const state={}, network=[];
  const deps={require,t:s=>s,str:s=>s,getStore:()=>state,saveStore:v=>Object.assign(state,v),send3:()=>{},
    encrypt:k=>"enc:"+k,decrypt:k=>k.slice(4),import_electron15:{net:{fetch:async()=>{network.push(1);throw Error("unexpected")}}}};
  const init=()=>compile(deps,load("../pairing/pc/profile_main")+"\nreturn {profileInfo,saveKabanProfile,checkKabanProfile}");
  const a=init();
  const first=a.profileInfo();
  assert.match(first.id,/^[a-f0-9]{32}$/);
  assert.equal(first.shared,false);
  assert.ok(!first.key);
  await a.saveKabanProfile({label:"Local",shared:false,account:"vk"});
  const updated=await init().checkKabanProfile();
  assert.equal(updated.id,first.id);
  assert.equal(updated.label,"Local");
  assert.equal(updated.account,"");
  assert.equal(network.length,0);
});
test("only manual server search sends a query, with no profile or library data",async()=>{
  const calls=[],stats=[];
  const scope={
    require,relayBase:"https://test.invalid",getStore:()=>({sourcePriority:["yt"]}),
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
  assert.deepEqual(Object.keys(calls[0].opts.headers).sort(),["content-type","x-kaban-search"]);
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
