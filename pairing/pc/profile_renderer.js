let myProfile = {};
let homeHello = "";
let onProfileReady = null;
let profileChecking = false;
function profileGreeting(hello) {
  homeHello = hello;
  return h("h1",{id:"kabanGreeting",style:"overflow-wrap:anywhere"},hello+(myProfile.label?", "+myProfile.label:""));
}
function profilePage(id,title,...children) {
  const screen = $("profileGate");
  const card = h("section",{id,class:"profile-card",role:"region"},
    h("div",{class:"profile-brand"},h("img",{src:"../assets/icon.png",alt:""}),"KabanMusic"),
    h("h1",{id:"profileHeading"},title),...children);
  card.setAttribute("aria-labelledby","profileHeading");
  screen.replaceChildren(card);
  return card;
}
function profileEraseButton() {
  const button = h("button",{class:"link profile-erase"},t("Удалить данные профиля с сервера"));
  const note = h("p",{role:"status",hidden:true});
  const back = h("button",{class:"link",hidden:true},t("Отмена"));
  back.onclick = ()=>{
    note.hidden=back.hidden=true;
    button.textContent=t("Удалить данные профиля с сервера");
  };
  button.onclick = async()=>{
    if (note.hidden) {
      note.textContent=t("Имя, привязка аккаунта, телефон и его очередь будут удалены с сервера. Плеер закроет доступ до регистрации. Плейлисты на ПК сохранятся, блокировка останется в силе.");
      note.hidden=back.hidden=false;
      button.textContent=t("Удалить профиль");
      return;
    }
    button.disabled=back.disabled=true;
    try {
      const next=await api.profileErase();
      syncProfile(next);
      if (!next.shared) button.parentElement.hidden=true;
    } catch(e) {note.textContent=errMsg(e);}
    finally {button.disabled=back.disabled=false;}
  };
  return h("div",{class:"profile-erase-box"},note,button,back);
}
function profileForm(first,state,done) {
  const initial = myProfile;
  const name = h("input",{id:"kabanName",class:"modal-input",type:"text",maxLength:50,
    value:initial.label||"",placeholder:first?t("Например, Саша"):t("Имя или ник"),spellcheck:false,autocomplete:"off",required:true});
  const submit = h("button",{class:"btn primary",id:"kabanProfileSave"},first?t("Продолжить"):t("Сохранить"));
  const error = h("div",{class:"profile-error",role:"alert",hidden:true});
  const select = !first && h("select",{id:"kabanAccount",class:"modal-input"},
    initial.account && h("option",{value:"keep"},t("Оставить {0}",initial.account)),
    h("option",{value:""},t("Без аккаунта")),
    state?.vk?.loggedIn && h("option",{value:"vk"},t("ID подключённого аккаунта VK")),
    state?.listenBrainz?.connected && h("option",{value:"lb"},"ListenBrainz · "+state.listenBrainz.user));
  const explanation = first ?
    t("Для работы KabanMusic нужен профиль. Администратор увидит имя, случайный ID, версию приложения, время последней связи и наличие привязанного телефона. Он может ограничить доступ к плееру.") :
    t("Администратору будут видны имя, случайный ID профиля, версия, время связи, наличие привязанного телефона и выбранный аккаунт. Он сможет ограничить доступ к плееру.");
  const validate = () => {
    submit.disabled = !/[^\p{C}\p{Z}\p{M}\u2800\u3164\uffa0]/u.test(name.value);
    error.hidden = true;
  };
  name.oninput=validate;
  validate();
  const save = async()=>{
    if (submit.disabled || name.disabled) return;
    submit.disabled = name.disabled = true;
    if (select) select.disabled = true;
    const label = submit.textContent;
    submit.textContent = t("Сохраняю…");
    error.hidden=true;
    try {
      const next = await api.profileSave({label:name.value.trim(),account:first?"keep":select.value});
      syncProfile(next);
      if (next.phase==="ready") done?.();
    } catch(e) {error.textContent=errMsg(e); error.hidden=false;}
    finally {
      submit.textContent=label;
      submit.disabled=name.disabled=false;
      if (select) select.disabled=false;
    }
  };
  name.onkeydown = e=>{if (e.key==="Enter"&&!e.isComposing) {e.preventDefault();void save();}};
  submit.onclick = ()=>void save();
  return h("div",{class:"profile-form"},
    h("label",{},first?t("Имя или ник"):t("Как к тебе обращаться?"),name),
    !first && h("label",{},t("Дополнительно указать аккаунт"),select),
    h("p",{class:"profile-info"},explanation),
    first && initial.account && h("p",{},t("Уже привязан аккаунт {0}",initial.account)),
    error,h("div",{class:"actions"},submit));
}
function profileConnection(state,conn,logo,open=false) {
  const body = h("div",{},profileForm(false,state,()=>{
    if (card.isConnected) card.replaceWith(profileConnection(state,conn,logo,true));
    toast(t("Профиль сохранён"));
  }),h("p",{class:"profile-id"},"ID · "+(myProfile.id||"—")),profileEraseButton());
  const card=conn(t("Профиль"),logo("ID","lf"),"ok",myProfile.label,body,open);
  card.id="kabanProfile";
  return card;
}
async function checkAccess() {
  if (profileChecking) return;
  profileChecking=true;
  const retry=$("profileRetry"),status=$("profileStatus");
  if (retry) retry.disabled=true;
  if (status) status.textContent=t("Проверяю…");
  try {
    const next=await api.profileCheck();
    syncProfile(next);
    if (status) status.textContent=next.phase==="blocked"?t("Ограничение пока действует."):
      next.phase==="update"?t("Обнови KabanMusic, чтобы продолжить."):"";
  } catch(e) {
    if (status) status.textContent=errMsg(e);
  } finally {
    if (retry) retry.disabled=false;
    profileChecking=false;
  }
}
function showProfileRestriction(p) {
  const update=p.phase==="update",blocked=p.phase==="blocked";
  const id=update?"profileVersion":blocked?"profileRestricted":"profileChecking";
  if ($(id)) return;
  const retry=h("button",{id:"profileRetry",class:update?"btn":"btn primary",onclick:()=>void checkAccess()},t("Проверить снова"));
  const quit=h("button",{class:"btn",onclick:()=>void api.profileExit()},t("Выйти"));
  const status=h("p",{id:"profileStatus",role:"status"});
  const install=h("button",{id:"profileUpdate",class:"btn primary"},t("Обновить"));
  install.onclick=async()=>{
    if (install.disabled) return;
    install.disabled=retry.disabled=true;
    status.textContent=t("Проверяю…");
    try {
      const result=await api.updateCheck();
      if (!result.available) throw new Error(result.error||t("Попробуй позже или открой страницу загрузки."));
      await api.updateInstall();
    } catch(e) {
      status.textContent=errMsg(e);
      install.disabled=retry.disabled=false;
    }
  };
  profilePage(id,update?t("Нужно обновление"):blocked?t("Кабан ушёл на антракт"):t("Проверяем доступ"),
    update && h("p",{},t("Установлена версия {0}. Для работы нужна версия {1} или новее.",APP_VERSION,p.minimum)),
    blocked && h("p",{},t("Администратор ограничил доступ к KabanMusic для этого профиля или аккаунта. Свяжись с ним и назови ID профиля.")),
    blocked && h("p",{class:"profile-id"},p.id),
    !blocked && !update && h("p",{},t("Проверяем профиль на сервере. После первого подтверждения на этом ПК скачанное и локальные файлы доступны без интернета.")),
    status,h("div",{class:"actions"},update&&install,retry,quit),
    !blocked && h("button",{class:"link",onclick:()=>void api.profileReleases()},t("Открыть страницу загрузки")),
    blocked && p.shared && profileEraseButton());
}
function syncProfile(p) {
  const wasOpen=myProfile.phase==="ready";
  const wasBlocked=myProfile.phase==="blocked";
  const wasOffline=!!myProfile.offline;
  myProfile=p;
  const greeting=$("kabanGreeting");
  if (greeting) greeting.textContent=homeHello+(p.label?", "+p.label:"");
  if (p.phase==="ready") {
    document.body.toggleAttribute("data-offline",!!p.offline);
    $("profileGate").replaceChildren();
    delete document.body.dataset.profileLock;
    if (onProfileReady) {
      const resolve=onProfileReady;
      onProfileReady=null;
      resolve();
    } else if (p.offline) {
      offlineView();
    } else if (wasOffline || $("offlineMain")) {
      leaveOffline();
      void loadSidebarPlaylists();
      void go("home",false);
      toast(t("Связь восстановлена"));
    } else if (!wasOpen) {
      void loadSidebarPlaylists();
      if (currentView==="settings") void go(currentView,false);
      if (wasBlocked) toast(t("Доступ восстановлен"));
    }
    return;
  }
  document.body.dataset.profileLock="";
  if (wasOpen) {
    cancelSearchView?.();
    player.loadSeq++;
    player.userPaused=true;
    player.stopEngines();
    player.playing=player.buffering=false;
    if (player.current) player.restored=Math.max(0,player.time||0);
    player.render();
    for (const d of document.querySelectorAll("dialog[open]")) d.close();
    $("menu").hidden=true;
  }
  if (p.phase==="register") {
    if (!$("profileWelcome")) {
      const card=profilePage("profileWelcome",t("Как к тебе обращаться?"),profileForm(true));
      card.querySelector("input").focus();
    }
  } else showProfileRestriction(p);
}
function initProfile() {
  return new Promise(resolve=>{
    onProfileReady=resolve;
    api.onProfileChanged(syncProfile);
    const recheck=()=>{if (myProfile.shared || myProfile.blocked || myProfile.phase==="update") void checkAccess();};
    window.addEventListener("online",recheck);
    window.addEventListener("offline",recheck);
    api.onUpdateProgress(({stage,pct})=>{
      const status=$("profileVersion")?.querySelector("#profileStatus");
      if (status) status.textContent=stage==="download"?t("Скачиваю обновление… {0}%",Math.round(pct)):
        stage==="restart"?t("Перезапускаюсь с новой версией…"):t("Распаковываю…");
    });
    $("profileGate").addEventListener("keydown",e=>e.stopPropagation());
    api.onPhoneUpdates(({count})=>{
      if (myProfile.phase!=="ready" || myProfile.offline) return;
      void refreshLikes();
      void loadSidebarPlaylists();
      if (currentView==="liked" || currentView?.myPlaylist || currentView==="library") go(currentView,false);
      toast(t("Применено действий с телефона — {0}",count));
    });
    syncProfile(myProfile);
    if (myProfile.phase!=="ready") void checkAccess();
  });
}
