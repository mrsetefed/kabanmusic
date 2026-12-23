async function openListenBrainzSettings() {
  await go("settings");
  const card = document.getElementById("listenBrainz");
  if (!card) return;
  card.open = true;
  card.scrollIntoView({ block: "center" });
  card.querySelector("input")?.focus({ preventScroll: true });
}

function listenBrainzConnection(status, conn, logo, expanded = false) {
  const connected = status.connected && !status.needsToken;
  const summary = connected ? t("Подключено: {0}", status.user)
    : status.needsToken ? t("Обнови токен") : t("Персональные рекомендации и скробблинг");
  const body = h("div");
  const card = conn("ListenBrainz", logo("LB", "lb"), connected ? "ok" : "warn", summary, body, expanded);
  card.id = "listenBrainz";
  const submit = h("input", { type: "checkbox", checked: !!status.submit });
  const consent = h("label", { class: "check" }, submit,
    t("Отправлять новые прослушивания в публичный профиль ListenBrainz"));
  const feedback = h("p", { role: "status", hidden: true });
  function message(text) {
    feedback.hidden = false;
    feedback.textContent = text;
  }
  function refresh(next) {
    if (card.isConnected) card.replaceWith(listenBrainzConnection(next, conn, logo, true));
  }
  const actions = h("div", { class: "actions", style: "flex-wrap:wrap" });
  if (connected) {
    body.append(h("p", {}, t("«Для тебя» учитывает профиль ListenBrainz, историю и лайки KabanMusic.")), consent);
    submit.onchange = async () => {
      submit.disabled = true;
      try {
        const next = await api.listenBrainzSubmit(submit.checked);
        submit.checked = !!next.submit;
        if (next.needsToken) refresh(next);
      } catch {
        submit.checked = !submit.checked;
        message(t("Не удалось сохранить настройки."));
      } finally {
        submit.disabled = false;
      }
    };
    if (status.lastSend === "sent") message(t("Последнее прослушивание отправлено."));
    if (status.lastSend === "failed") message(t("Последнее прослушивание отправить не удалось."));
    actions.append(h("button", { class: "btn primary", onclick: () => go("foryou") }, t("Для тебя")));
  } else {
    const field = h("input", { type: "password", autoComplete: "off", spellcheck: false,
      maxLength: 256, placeholder: "User Token", id: "listenBrainzToken" });
    const link = h("a", { href: "https://listenbrainz.org/settings/", target: "_blank", rel: "noreferrer" },
      t("Открыть настройки ListenBrainz"));
    body.append(
      h("p", {}, link, t(" и скопировать User Token. Вставь его в поле ниже.")),
      h("div", { class: "field" }, h("label", { htmlFor: field.id }, t("Токен ListenBrainz")), field),
      consent
    );
    const connect = h("button", { class: "btn primary" }, t("Подключить"));
    connect.onclick = async () => {
      if (!field.value.trim()) {
        message(t("Вставь User Token из настроек ListenBrainz."));
        field.focus();
        return;
      }
      connect.disabled = submit.disabled = field.disabled = true;
      message(t("Проверяю…"));
      try {
        const result = await api.listenBrainzConnect(field.value, submit.checked);
        if (result.connected) {
          refresh(result);
        } else if (result.error === "invalid") {
          message(t("Токен не подошёл. Скопируй User Token ещё раз."));
        } else if (result.error === "storage") {
          message(t("Windows не смогла защитить токен. Подключение отменено."));
        } else if (result.error !== "cancelled") {
          message(t("ListenBrainz недоступен. Попробуй ещё раз позже."));
        }
      } catch {
        message(t("Не удалось сохранить настройки."));
      } finally {
        field.value = "";
        connect.disabled = submit.disabled = field.disabled = false;
      }
    };
    field.onkeydown = (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        connect.click();
      }
    };
    actions.append(connect);
  }
  if (status.connected) {
    const disconnect = h("button", { class: "btn" }, t("Отключить"));
    disconnect.onclick = async () => {
      disconnect.disabled = true;
      try {
        refresh(await api.listenBrainzDisconnect());
      } catch {
        message(t("Не удалось сохранить настройки."));
        disconnect.disabled = false;
      }
    };
    actions.append(disconnect);
  }
  body.append(feedback, actions);
  return card;
}
