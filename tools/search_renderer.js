let searchCounter = 0;
let activeResults = null;
let cancelSearchView = null;
function initSearchResults() {
  api.onSearchProgress(data=>activeResults?.(data,false));
}
function addManualHits(previous,extra) {
  const combined = previous.map(hit=>({...hit,variants:[...hit.variants]}));
  for (const hit of extra) {
    const track=hit.variants[0];
    if (!track) continue;
    const match=combined.find(row=>row.variants.some(v=>
      (v.source===track.source && v.id===track.id) ||
      (v.artist && track.artist && songKey(v)===songKey(track) && (!v.durationSec || !track.durationSec || Math.abs(v.durationSec-track.durationSec)<=3))));
    if (!match) combined.push(hit);
    else if (!match.variants.some(v=>v.source===track.source)) match.variants.push(track);
  }
  return combined;
}
function viewSearch() {
  cancelSearchView?.();
  const input=h("input",{placeholder:t("Что хочешь послушать?"),value:lastQuery,spellcheck:false,maxLength:500});
  const results=h("div");
  const notice=h("div",{class:"sub",role:"status",style:"margin:10px 0",hidden:true});
  const retry=h("button",{class:"btn",onclick:()=>void run(false)},t("Повторить поиск"));
  const server=h("button",{class:"btn",id:"serverSearch",onclick:()=>void run(true)},t("Искать через сервер"));
  const explanation=h("span",{style:"font-size:12px;color:var(--muted);max-width:390px"},
    t("По нажатию сервер KabanMusic получит текст запроса и выполнит поиск в YouTube Music без входа в аккаунт."));
  const actions=h("div",{class:"actions",hidden:true,style:"margin:8px 0 16px;flex-wrap:wrap"},retry,server,explanation);
  const box=h("div",{class:"searchbox"},icon("search"),input);
  main().replaceChildren(h("h1",{},t("Поиск")),h("div",{class:"sub"},t("Ищет сразу во всех подключённых источниках")),box,notice,actions,results);
  let current=0,timer=null,slow=null;
  function controls(allowServer,retryVisible=true) {
    retry.hidden=!retryVisible;
    server.hidden=explanation.hidden=!allowServer || input.value.trim().length>200;
    actions.hidden=retry.hidden&&server.hidden;
  }
  function finish() {
    clearTimeout(timer);
    clearTimeout(slow);
    current=0;
    activeResults=null;
  }
  function cancel() {
    if (current) void api.cancelSearch(current).catch(()=>{});
    finish();
    actions.hidden=notice.hidden=true;
  }
  cancelSearchView=()=>{
    cancel();
    cancelSearchView=null;
  };
  async function run(manual=false) {
    const q=input.value.trim();
    cancel();
    if (!q) {results.replaceChildren();lastHits=[];lastQuery="";return;}
    const existing=manual && lastQuery===q ? lastHits : [];
    const id=current=++searchCounter;
    const active=()=>current===id&&results.isConnected;
    lastQuery=q;
    lastHits=existing;
    if (existing.length) {notice.textContent=t("Ищу через сервер…");notice.hidden=false;}
    else results.replaceChildren(loading(manual?t("Ищу через сервер…"):t("Ищу…")));
    let signature="";
    let pendingYt=!manual;
    function fail(message) {
      if (!active()) return;
      if (!lastHits.length) results.replaceChildren();
      notice.hidden=false;
      notice.textContent=message;
      controls(true);
      void api.cancelSearch(id).catch(()=>{});
      finish();
    }
    // Separate process: even a delayed IPC reply cannot leave the spinner on screen.
    timer=setTimeout(()=>fail(t("Поиск занял больше восьми секунд. Можно повторить запрос.")),8200);
    if (!manual) slow=setTimeout(()=>{if (active()&&pendingYt) controls(true,false);},4500);
    const accept=(data,final)=>{
      if (!data || data.id!==id || !active()) return;
      const {failed,pending}=data;
      const hits=manual?addManualHits(existing,data.hits):data.hits;
      pendingYt=pending.includes("YouTube Music");
      if (!pendingYt && !final) actions.hidden=true;
      const next=JSON.stringify(hits);
      if (signature!==next && (hits.length||final)) {
        const top=$("mainWrap").scrollTop;
        signature=next;
        lastHits=hits;
        if (hits.length||!failed.length) showHits(results,hits);
        else results.replaceChildren();
        $("mainWrap").scrollTop=top;
      }
      if (!final) notice.textContent=pending.length?t("Ещё ищем — {0}",pending.join(", ")):"";
      else if (manual) notice.textContent = failed.length?t("Сервер поиска недоступен. Попробуй позже."):
        t("Поиск через сервер завершён. Найдено — {0}",data.hits.length);
      else notice.textContent = failed.length?t("Не ответили вовремя или недоступны — {0}",failed.join(", ")):"";
      notice.hidden=!notice.textContent;
      if (final) controls((manual&&failed.length>0)||(!manual&&(!hits.length||failed.includes("YouTube Music"))),failed.length>0);
    };
    activeResults=accept;
    try {
      const result=await (manual?api.serverSearch(q,id,Date.now()):api.search(q,id,Date.now()));
      accept(result,true);
    } catch (e) {fail(errMsg(e));}
    finally {if (current===id) finish();}
  }
  input.addEventListener("keydown",e=>{if(e.key==="Enter"&&!e.isComposing) void run(false);});
  input.addEventListener("input",()=>{
    if (current || input.value.trim()!==lastQuery) {
      cancel();results.replaceChildren();lastHits=[];lastQuery="";
    }
  });
  if (lastHits.length) showHits(results,lastHits);
  setTimeout(()=>input.focus());
}
