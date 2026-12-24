let myProfile = {};
let profileWelcome = null;
let profileBlock = null;
let homeHello = "";
function profileGreeting(hello) {
  homeHello = hello;
  return h("h1",{id:"kabanGreeting",style:"overflow-wrap:anywhere"},hello+(myProfile.label?", "+myProfile.label:""));
}
function profileDialog(title, ...children) {
  const box = h("dialog",{class:"modal",style:"color:var(--text);width:min(452px,93vw);padding:26px;max-height:92vh;border-radius:18px"},
    h("div",{style:"color:var(--accent);font-size:13px;font-weight:700;margin-bottom:8px"},"KabanMusic"),
    h("h2",{style:"margin:0 0 16px;font-size:23px;line-height:1.25"},title),...children);
  box.addEventListener("keydown",e=>e.stopPropagation());
  box.addEventListener("close",()=>box.remove(),{once:true});
  document.body.append(box);
  box.showModal();
  return box;
}
function syncProfile(p) {
  myProfile = p;
  const greeting = $("kabanGreeting");
  if (greeting) greeting.textContent = homeHello+(p.label?", "+p.label:"");
  if (p.asked && profileWelcome) {profileWelcome.close();profileWelcome = null;}
  if (!p.blocked) {
    if (profileBlock) {
      profileBlock.close();
      profileBlock = null;
      toast(t("Доступ восстановлен"));
    }
    return;
  }
  if (profileBlock) return;
  cancelSearchView?.();
  player.loadSeq++;
  player.userPaused = true;
  player.stopEngines();
  player.playing = false;
  player.buffering = false;
  if (player.current) player.restored = Math.max(0,player.time || 0);
  player.render();
  const status = h("p",{role:"status",style:"color:var(--muted)"});
  const retry = h("button",{class:"btn primary"},t("Проверить снова"));
  const quit = h("button",{class:"btn",onclick:()=>void api.profileExit()},t("Выйти"));
  const erase = h("button",{class:"btn small",hidden:!p.shared,style:"margin-top:18px"},t("Удалить данные профиля с сервера"));
  let confirm = false;
  retry.onclick = async()=>{
    retry.disabled = true;
    try {
      const next = await api.profileCheck();
      syncProfile(next);
      status.textContent = next.blocked?t("Ограничение пока действует."):"";
    } catch (e) {status.textContent = errMsg(e);}
    finally {retry.disabled=false;}
  };
  erase.onclick = async()=>{
    if (!confirm) {
      status.textContent = t("Имя, связь с аккаунтом и привязка телефона будут удалены. При ограничении останется запись о блокировке. Нажми ещё раз для подтверждения.");
      confirm = true;
      return;
    }
    try {
      syncProfile(await api.profileSave({label:"",shared:false}));
      erase.hidden = true;
      status.textContent = t("Данные удалены. Проверить доступ можно вручную.");
    } catch (e) {status.textContent = errMsg(e);}
  };
  profileBlock = profileDialog(t("Кабан ушёл на антракт"),
    h("p",{},t("Администратор ограничил доступ к KabanMusic для этого профиля или аккаунта. Свяжись с ним и назови ID профиля.")),
    h("p",{style:"font:14px Consolas,monospace;color:var(--accent);user-select:text;overflow-wrap:anywhere"},p.id),
    h("div",{class:"actions",style:"flex-wrap:wrap"},retry,quit),erase,status);
  profileBlock.id = "profileRestricted";
  profileBlock.oncancel = e=>e.preventDefault();
}
function profileForm(first, state, done) {
  const initial = myProfile;
  const name = h("input",{id:"kabanName",class:"modal-input",type:"text",maxLength:50,
    value:initial.label||"",placeholder:t("Имя или ник"),spellcheck:false,autocomplete:"off",style:"margin:5px 0 12px"});
  const share = h("input",{type:"checkbox",checked:!!initial.shared,id:"kabanShare",style:"margin:3px 0;accent-color:var(--accent)"});
  const select = h("select",{id:"kabanAccount",class:"modal-input",style:"font:inherit;margin-top:6px"},
    initial.account && h("option",{value:"keep"},t("Оставить {0}",initial.account)),
    h("option",{value:""},t("Без аккаунта")),
    state?.vk?.loggedIn && h("option",{value:"vk"},t("ID подключённого аккаунта VK")),
    state?.listenBrainz?.connected && h("option",{value:"lb"},"ListenBrainz · "+state.listenBrainz.user));
  const account = h("label",{style:"display:block;margin-top:14px;color:var(--text)"},t("Дополнительно указать аккаунт"),select);
  const info = h("p",{style:"font-size:13px;color:var(--muted);margin:8px 0 0"});
  const submit = h("button",{class:"btn primary",id:"kabanProfileSave"},first?t("Готово"):t("Сохранить"));
  const skip = h("button",{class:"btn",hidden:!first},t("Пропустить"));
  const error = h("div",{role:"status",style:"color:var(--danger);font-size:13px;margin-top:6px",hidden:true});
  const explain = ()=>{
    account.hidden = first || !share.checked;
    info.textContent = share.checked ?
      t("Администратору будут видны имя, случайный ID профиля, версия, время связи, наличие привязанного телефона и выбранный аккаунт. Он сможет ограничить доступ к плееру.") :
      initial.shared ? t("При сохранении удалим данные профиля с сервера и отключим связанный с ним телефон.") :
      t("Имя и случайный ID сохранятся только на этом компьютере. Настройку можно изменить позже в разделе «Подключения».");
    submit.textContent = !share.checked && initial.shared ? t("Убрать профиль с сервера") : first?t("Готово"):t("Сохранить");
  };
  explain();
  share.onchange = explain;
  const save = async(ignore)=>{
    if (submit.disabled) return;
    if (!share.checked && initial.shared && !await confirmBox(t("Удалить профиль с сервера?"),
      t("Связанный с профилем телефон будет отключён, его очередь удалится. Музыка и плейлисты на ПК сохранятся."))) return;
    submit.disabled = skip.disabled = true;
    error.hidden = true;
    try {
      const next = await api.profileSave({label:ignore?"":name.value.trim(),shared:!ignore&&share.checked,account:first?"":select.value});
      syncProfile(next);
      done?.(next);
    } catch(e) {error.textContent = errMsg(e);error.hidden=false;}
    finally {submit.disabled = skip.disabled = false;}
  };
  name.onkeydown = e=>{if (e.key==="Enter" && !e.isComposing){e.preventDefault();void save(false);}};
  submit.onclick = ()=>void save(false);
  skip.onclick = ()=>void save(true);
  return h("div",{},
    h("label",{style:"display:block;color:var(--muted)"},first?t("Для приветствия на главной. Можно оставить пустым."):t("Как к тебе обращаться?"),name),
    h("label",{style:"display:flex;gap:9px;align-items:flex-start;cursor:pointer;color:var(--text)"},share,
      h("span",{},t("Поделиться профилем с администратором"))),
    info,account,error,
    h("div",{class:"actions",style:"margin-top:18px;flex-wrap:wrap"},submit,skip));
}
function profileConnection(state,conn,logo,open = false) {
  const body = h("div",{},profileForm(false,state,next=>{
    if (card.isConnected) card.replaceWith(profileConnection(state,conn,logo,true));
    if (!next.blocked) toast(t("Профиль сохранён"));
  }),h("p",{style:"font-size:12px;margin-top:14px;overflow-wrap:anywhere;user-select:text"},"ID · "+(myProfile.id||"—")));
  const card = conn(t("Профиль"),logo("ID","lf"),"ok",
    (myProfile.label?myProfile.label+" · ":"")+(myProfile.shared?t("Виден администратору"):t("Только на ПК")),body,open);
  card.id = "kabanProfile";
  return card;
}
function initProfile() {
  api.onProfileChanged(syncProfile);
  api.onPhoneUpdates(({count})=>{
    void refreshLikes();
    void loadSidebarPlaylists();
    if (currentView === "liked" || currentView?.myPlaylist || currentView === "library") go(currentView,false);
    toast(t("Применено действий с телефона — {0}",count));
  });
  if (myProfile.blocked) syncProfile(myProfile);
  else if (myProfile.id && !myProfile.asked) {
    profileWelcome = profileDialog(t("Как к тебе обращаться?"),profileForm(true));
    profileWelcome.id = "profileWelcome";
    profileWelcome.oncancel = e=>{e.preventDefault();profileWelcome.querySelector(".actions button:last-child").click();};
    $("kabanName").focus();
  }
  void api.profileStatus().then(p=>{if (p.blocked !== myProfile.blocked) syncProfile(p);}).catch(()=>{});
}
