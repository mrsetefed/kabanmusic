    function drawPairQr(container, text2) {
      container.innerHTML = "";
      const qr = qrcode(0, "M");
      qr.addData(text2);
      qr.make();
      const n = qr.getModuleCount();
      const scale = 4;
      const border = 4;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = (n + border * 2) * scale;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#000000";
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          if (qr.isDark(r, c)) ctx.fillRect((c + border) * scale, (r + border) * scale, scale, scale);
        }
      }
      canvas.style.borderRadius = "10px";
      container.appendChild(canvas);
    }
    function phoneConn() {
      const statusLine = h("p", {role:"status",style:"margin:12px 0 4px"},t("Проверяю привязку…"));
      const begin = h("button",{class:"btn primary",id:"pairConnect"},t("Привязать телефон"));
      const remove = h("button",{class:"btn",hidden:true},t("Отвязать"));
      const sync = h("button",{class:"btn",hidden:true,id:"pairSync"},t("Синхронизировать"));
      const download = h("button",{class:"btn",id:"pairDownload",onclick:()=>void api.phoneDownload().catch(e=>toast(errMsg(e),true))},
        t("Скачать APK для Android"));
      const canvas = h("div",{id:"pairQr"});
      const invite = h("input",{readOnly:true,class:"modal-input",style:"margin:6px 0 0;font-size:12px",spellcheck:false});
      invite.onclick = ()=>invite.select();
      const timeLeft = h("p",{style:"color:var(--accent);margin:6px 0"});
      const qr = h("div",{hidden:true,style:"margin:14px 0"},canvas,timeLeft,
        h("details",{},h("summary",{style:"cursor:pointer"},t("Ввести ссылку вручную")),invite));
      const body = h("div",{},
        h("p",{},t("На телефоне ищи музыку, ставь лайки и добавляй треки в свои плейлисты. Если ПК выключен, очередь дождётся запуска KabanMusic.")),
        h("p",{},t("Установи APK на Android. Нажми «Привязать телефон» на ПК и отсканируй QR в приложении телефона.")),
        h("p",{style:"font-size:12px"},t("После создания кода на сервер попадут названия и размеры своих плейлистов. Через него пройдут поиск на телефоне и очередь действий. При отключении телефона данные пары удалятся.")),
        h("div",{class:"actions",style:"flex-wrap:wrap"},begin,download,sync,remove),statusLine,qr);
      const card = conn(t("Телефон"),logo("QR","lf"),"warn",t("Привязать телефон"),body);
      card.id = "phoneConnection";
      let expires = 0, working = false, interval = null;
      function clearCode() {canvas.replaceChildren();invite.value="";qr.hidden=true;expires=0;}
      function render(ps) {
        if (expires && (!ps.paired || expires<=Date.now() || !ps.expires)) clearCode();
        if (expires) timeLeft.textContent = t("Одноразовый QR действует ещё {0} с. Не пересылай его.",Math.max(0,Math.ceil((expires-Date.now())/1000)));
        begin.textContent = ps.linked ? t("Сменить телефон") : ps.paired ? t("Новый QR-код") : t("Привязать телефон");
        remove.hidden = !ps.paired;
        sync.hidden = !ps.linked;
        card.querySelector(".dot").className = "dot "+(ps.linked&&!ps.lastError?"ok":"warn");
        const status = ps.linked?t("Телефон подключён"):ps.paired&&ps.expires>Date.now()?t("Ожидаю сканирования QR"):ps.paired?t("Нужен новый QR-код"):t("Телефон не привязан");
        card.querySelector(".conn-status").textContent = ps.lastError || status;
        const lines = [status];
        if (ps.linked && ps.lastSync) lines.push(t("Связь в {0}",new Date(ps.lastSync).toLocaleTimeString()));
        if (ps.pending) lines.push(t("В очереди — {0}",ps.pending));
        if (ps.applied) lines.push(t("Применено — {0}",ps.applied));
        if (ps.lastError) lines.push(ps.lastError);
        statusLine.textContent = lines.join(" · ");
      }
      async function refresh() {
        if (working) return;
        try {
          const ps = await api.pairStatus();
          if (!working) render(ps);
        } catch (e) {statusLine.textContent = errMsg(e);}
      }
      async function job(fn) {
        if (working) return;
        working = begin.disabled = remove.disabled = sync.disabled = true;
        try {await fn();}
        catch(e){toast(errMsg(e),true);}
        finally {working = begin.disabled = remove.disabled = sync.disabled = false;void refresh();}
      }
      begin.onclick = ()=>job(async()=>{
        const ps = await api.pairStatus();
        if (ps.linked && !await confirmBox(t("Сменить телефон?"),t("Прежний телефон отключится, когда новый отсканирует код."))) return;
        clearCode();
        const data = await api.pairBegin();
        expires = data.expires;
        invite.value = "kaban-pair://"+data.payload;
        drawPairQr(canvas,invite.value);
        canvas.firstChild.style.maxWidth = "100%";
        canvas.firstChild.style.height = "auto";
        qr.hidden = false;
        qr.scrollIntoView({block:"nearest"});
      });
      remove.onclick = ()=>job(async()=>{
        if (await confirmBox(t("Отвязать телефон?"),t("Доступ телефона прекратится, а его очередь на сервере удалится."))) {
          await api.pairUnpair();
          clearCode();
        }
      });
      sync.onclick = ()=>job(async()=>render(await api.pairSyncNow()));
      card.ontoggle = ()=>{
        clearInterval(interval);
        if (!card.open) return;
        void refresh();
        interval=setInterval(()=>{
          if (!card.isConnected||!card.open) clearInterval(interval);
          else void refresh();
        },1200);
      };
      void refresh();
      return card;
    }
