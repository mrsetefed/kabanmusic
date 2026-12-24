let searchCounter = 0;
let activeResults = null;
let cancelSearchView = null;
function initSearchResults() {
  api.onSearchProgress(data=>activeResults?.(data,false));
}
function viewSearch() {
  cancelSearchView?.();
  const input=h("input",{placeholder:t("Что хочешь послушать?"),value:lastQuery,spellcheck:false});
  const results=h("div");
  const notice=h("div",{class:"sub",role:"status",style:"margin:10px 0",hidden:true});
  const box=h("div",{class:"searchbox"},icon("search"),input);
  main().replaceChildren(h("h1",{},t("Поиск")),h("div",{class:"sub"},t("Ищет сразу во всех подключённых источниках")),box,notice,results);
  let current = 0;
  function cancel() {
    if (current) void api.cancelSearch(current).catch(()=>{});
    current = 0;
    activeResults=null;
    notice.hidden=true;
  }
  cancelSearchView=()=>{
    cancel();
    cancelSearchView=null;
  };
  async function run() {
    const q=input.value.trim();
    if (!q) {cancel();results.replaceChildren();lastHits=[];lastQuery="";return;}
    const id=current=++searchCounter;
    lastQuery=q;
    lastHits=[];
    notice.hidden=true;
    results.replaceChildren(loading(t("Ищу…")));
    let signature="";
    const accept=(data,final)=>{
      if (!data || data.id!==id || current!==id || !results.isConnected) return;
      const {hits,failed,pending}=data;
      const next=JSON.stringify(hits);
      if (signature!==next && (hits.length||final)) {
        const top=$("mainWrap").scrollTop;
        signature=next;
        lastHits=hits;
        if (hits.length||!failed.length) showHits(results,hits);
        else results.replaceChildren(h("button",{class:"btn",onclick:run},t("Повторить поиск")));
        $("mainWrap").scrollTop=top;
      }
      notice.textContent = final ? (failed.length?t("Не ответили вовремя или недоступны — {0}",failed.join(", ")):"")
        : (pending.length?t("Ещё ищем — {0}",pending.join(", ")):"");
      notice.hidden=!notice.textContent;
    };
    activeResults=accept;
    try { accept(await api.search(q,id),true); }
    catch(e){
      if (current===id&&results.isConnected) notice.hidden=false,notice.textContent=errMsg(e),!lastHits.length&&results.replaceChildren();
    } finally { if (current===id) {current=0;if(activeResults===accept)activeResults=null;} }
  }
  input.addEventListener("keydown",e=>{if(e.key==="Enter"&&!e.isComposing) void run();});
  input.addEventListener("input",()=>{
    if (current) {cancel();results.replaceChildren();lastHits=[];}
    if (!input.value.trim()){lastQuery="";lastHits=[];results.replaceChildren();notice.hidden=true;}
  });
  if (lastHits.length) showHits(results,lastHits);
  setTimeout(()=>input.focus());
}
