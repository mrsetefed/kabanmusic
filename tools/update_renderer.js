let lastUpdateResult = null;
let announcedVersion = "";
function showReleaseResult(info, automatic) {
  if (!info.configured || info.error) {
    if (automatic) return;
  } else {
    lastUpdateResult = info;
    document.querySelector(".nav[data-view=settings]")?.classList.toggle("has-update", !!info.available);
    if (info.available && info.latest !== announcedVersion) {
      announcedVersion = info.latest;
      if (automatic) toast(t("Вышла новая версия {0} — Настройки → Обновления", info.latest));
    }
  }
  const status = document.getElementById("updateStatus");
  const install = document.getElementById("installRelease");
  if (!status || !install || install.disabled) return;
  install.hidden = !info.available;
  if (!info.configured) status.textContent = t("Обновления ещё не настроены: нет репозитория с релизами.");
  else if (info.error) status.textContent = t("Не удалось проверить: {0}", info.error);
  else if (!info.available) status.textContent = t("У тебя последняя версия ({0}).", info.current);
  else {
    status.textContent = t("Доступна версия {0} (у тебя {1}).", info.latest, info.current);
    install.textContent = t("Обновить до {0}", info.latest);
  }
}

function initUpdateNotifications() {
  api.onUpdateChecked(info => showReleaseResult(info, true));
  api.onUpdateProgress(({ stage, pct }) => {
    const status = document.getElementById("updateStatus");
    if (!status) return;
    status.textContent = stage === "download" ? t("Скачиваю обновление… {0}%", Math.round(pct))
      : stage === "restart" ? t("Перезапускаюсь с новой версией…") : t("Распаковываю…");
  });
}
