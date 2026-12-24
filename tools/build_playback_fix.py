"""Build a separate patched Windows release from the original 0.18.3 ZIP."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import struct
import zipfile


ROOT = Path(__file__).resolve().parent.parent
ORIGINAL = ROOT / "KabanMusic-0.18.3-win.zip"
OUTPUT = ROOT / "KabanMusic-0.18.3-playback-fix-win.zip"


def replace_once(code, old, new):
    if code.count(old) != 1:
        raise ValueError(f"Expected one match for {old!r}")
    return code.replace(old, new, 1)


def patch_main(code):
    start = code.index("async function load(videoId)")
    end = code.index("async function seek(seconds)", start)
    code = code[:start] + r'''var playbackRevision = 0;
var wantsPageAudio = false;
function mutePage(muted) {
  if (engine && !engine.isDestroyed()) engine.webContents.setAudioMuted(muted);
}
async function load(videoId) {
  if (!/^[\w-]{11}$/.test(videoId)) throw new Error("bad video id");
  const revision = ++playbackRevision;
  expectedId = videoId;
  wantsPageAudio = true;
  loadedAt = Date.now();
  stall = { t: -1, since: 0, heals: 0 };
  stalledReport = false;
  startEngine();
  mutePage(true);
  await engineReady;
  if (revision !== playbackRevision) return;
  await exec(VOLUME_JS());
  if (revision !== playbackRevision) return;
  await exec(HOLD_JS(videoId));
  if (revision !== playbackRevision) return;
  const ok = await exec(
    `(()=>{const p=${PLAYER};if(!p||!p.loadVideoById)return false;
      p.setPlaybackQualityRange&&p.setPlaybackQualityRange('tiny','tiny');
      p.loadVideoById(${JSON.stringify(videoId)});
      p.setPlaybackQualityRange&&p.setPlaybackQualityRange('tiny','tiny');return true})()`
  );
  if (revision !== playbackRevision) return;
  if (!ok && engine) {
    engineReady = engine.loadURL(`${MUSIC}/watch?v=${videoId}`).catch(() => {});
    await engineReady;
    if (revision !== playbackRevision) return;
    await exec(VOLUME_JS());
    if (revision !== playbackRevision) return;
    await exec(HOLD_JS(videoId));
  }
  if (revision === playbackRevision) loadedAt = Date.now();
}
async function command(cmd) {
  if (cmd === "play" && !expectedId) return;
  wantsPageAudio = cmd === "play";
  if (!wantsPageAudio) mutePage(true);
  if (cmd === "stop") {
    ++playbackRevision;
    expectedId = null;
  }
  const fn = cmd === "play" ? "playVideo" : cmd === "pause" ? "pauseVideo" : "stopVideo";
  await exec(`(()=>{const p=${PLAYER};p&&p.${fn}&&p.${fn}()})()`);
}
''' + code[end:]
    code = replace_once(code, "  wc.setUserAgent(ytSession.getUserAgent());",
        '''  wc.setAudioMuted(true);
  wc.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) wc.setAudioMuted(true);
  });
  wc.setUserAgent(ytSession.getUserAgent());''')
    start = code.index("async function heal(videoId")
    end = code.index("var client = null;", start)
    playback = code[start:end]
    playback = replace_once(playback, "  if (!engine) return;", """  if (!engine || !wantsPageAudio) return;
  const revision = playbackRevision;
  mutePage(true);""")
    playback = replace_once(playback, """  await engineReady;
  await exec(VOLUME_JS());
  await exec(HOLD_JS(videoId));""", """  await engineReady;
  if (revision !== playbackRevision || !wantsPageAudio) return;
  await exec(VOLUME_JS());
  if (revision !== playbackRevision || !wantsPageAudio) return;
  await exec(HOLD_JS(videoId));""")
    playback = replace_once(playback, "    const ok = await exec(", """    if (revision !== playbackRevision || !wantsPageAudio) return;
    const ok = await exec(""")
    playback = replace_once(playback, """  await exec(VOLUME_JS());
  loadedAt = Date.now();
}""", """  if (revision === playbackRevision) loadedAt = Date.now();
}""")
    playback = replace_once(playback, """  polling = true;
  try {""", """  polling = true;
  const revision = playbackRevision;
  const ready = engineReady;
  try {
    if (!wantsPageAudio) {
      await exec(`(()=>{const p=${PLAYER};if(p&&p.getPlayerState?.()===1)p.pauseVideo?.()})()`);
      return;
    }""")
    playback = replace_once(playback, "    if (!s || !expectedId) return;", """    if (revision !== playbackRevision || ready !== engineReady || !wantsPageAudio) return;
    mutePage(!s || s.id !== expectedId || s.ad === true);
    if (!s) return;""")
    playback = replace_once(playback, '      await command("pause");\n      state = 0;',
        '      await command("pause");\n      if (revision !== playbackRevision) return;\n      state = 0;')
    return code[:start] + playback + code[end:]


def patch_renderer(code):
    code = replace_once(code, '''      void api.ytCommand("pause");
      this.engine = "audio";''', '''      await api.ytCommand("stop");
      if (seq !== this.loadSeq) return;
      this.engine = "audio";''')
    code = replace_once(code, '''      if (this.engine === "page") void api.ytCommand("pause");
      clearInterval(this.fadeTimer);''', '''      void api.ytCommand("stop");
      clearInterval(this.fadeTimer);''')
    return replace_once(code, '''      if (this.isYt) void api.ytCommand("pause");
      else this.audio.pause();''', '''      void api.ytCommand("pause");
      this.audio.pause();''')


def entries(tree, prefix=""):
    for name, item in tree.items():
        path = prefix + name
        if "files" in item:
            yield from entries(item["files"], path + "/")
        elif "offset" in item:
            yield path, item


def patch_ui_html(code):
    code = replace_once(code, '      <div class="sidebar-section">Плейлисты</div>',
        '''      <div class="sidebar-section">
        <h2>Плейлисты</h2>
        <button class="icon-btn sidebar-playlist-add" id="btnNewSidebarPlaylist" title="Новый плейлист"><span aria-hidden="true">+</span></button>
      </div>''')
    for button in ("btnOpenExt", "btnDownload"):
        line, = (line for line in code.splitlines(keepends=True) if f'id="{button}"' in line)
        code = replace_once(code, line, "")
    more, = (line for line in code.splitlines(keepends=True) if 'id="btnMore"' in line)
    code = replace_once(code, more, "")
    similar, = (line for line in code.splitlines(keepends=True) if 'id="btnSimilar"' in line)
    return replace_once(code, similar, '''        <button class="icon-btn np-ext" id="btnTrackRadio" title="Радио по этому треку" hidden><i data-icon="radio"></i></button>
        <button class="icon-btn np-ext" id="btnMore" title="Действия с треком" aria-haspopup="true" hidden><i data-icon="more"></i></button>
''')


def patch_ui_css(code):
    start = code.index(".sidebar-section {")
    end = code.index("/* main */", start)
    code = code[:start] + """.sidebar-section { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 10px 0 2px; padding: 5px 4px 0 10px; border-top: 1px solid var(--line); }
.sidebar-section h2 { margin: 0; font-size: 15px; font-weight: 650; color: var(--text); }
.sidebar-playlist-add.icon-btn { width: 28px; height: 28px; font-size: 21px; line-height: 1; flex: none; }
.sidebar-playlists { overflow-y: auto; overscroll-behavior: contain; min-height: 0; flex: 1; }
.sidebar-playlist-group + .sidebar-playlist-group { margin-top: 6px; }
.sidebar-playlist-group summary { display: flex; align-items: center; gap: 6px; min-height: 28px; padding: 0 8px; border-radius: 6px; font-size: 12px; font-weight: 600; color: var(--muted); cursor: pointer; }
.sidebar-playlist-group summary::-webkit-details-marker { display: none; }
.sidebar-playlist-group summary svg { width: 14px; height: 14px; flex: none; transform: rotate(-90deg); }
.sidebar-playlist-group[open] summary svg { transform: none; }
.sidebar-playlist-group summary:hover, .sidebar-playlist-row:hover { color: var(--text); background: var(--panel); }
.sidebar-playlist-row { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 32px; padding: 3px 8px 3px 18px; border-radius: 6px; font-size: 13px; color: var(--artist-text); text-align: left; }
.sidebar-playlist-row svg { width: 16px; height: 16px; flex: none; }
.sidebar-playlist-row span { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.sidebar-playlist-row[aria-current="page"] { background: var(--panel-2); color: var(--text); box-shadow: inset 2px 0 var(--accent); }
.sidebar-playlist-row[aria-current="page"] svg { color: var(--accent); }
.sidebar-playlist-add:focus-visible, .sidebar-playlist-group summary:focus-visible, .sidebar-playlist-row:focus-visible { outline: 1px solid var(--accent); outline-offset: -2px; }
.sidebar-playlists-empty { margin: 3px 10px; font-size: 12px; color: var(--muted); }

""" + code[end:]
    code = replace_once(code, ".sidebar-sep { height: 1px; background: var(--line); margin: 6px 12px; }\n", "")
    start = code.index("/* now playing: keep the title readable")
    end = code.index("/* ---- 0.15:", start)
    code = code[:start] + code[end:]
    code = replace_once(code, ".np-text { min-width: 0; }", ".np-text { flex: 1; min-width: 0; }")
    code = replace_once(code, ".np { display: flex; align-items: center; gap: 12px;",
        ".np { display: flex; align-items: center; gap: 6px;")
    code = replace_once(code, ".np-text { flex: 1; min-width: 0; }",
        ".np-text { flex: 1; min-width: 0; margin-inline: 6px; }")
    code = replace_once(code, ".np-like { opacity: .8; }",
        "#npLike { display: flex; flex: none; }\n#npLike:empty { display: none; }\n.np-like { opacity: .8; }")
    code = replace_once(code, ".menu-sep {", """.menu.player-track-menu { max-height: calc(100vh - 16px); overflow-y: auto; overscroll-behavior: contain; }
.player-track-menu .menu-head { color: var(--muted); }
.player-track-menu .menu-sep { margin-block: 6px; }
.menu-sep {""")
    return replace_once(code, ".modal-input:focus { border-color: var(--accent-2); }", """.modal-input:focus { border-color: var(--accent-2); }
.playlist-picker { width: min(440px, calc(100vw - 32px)); color: var(--text); }
.playlist-picker::backdrop { background: #000a; }
.playlist-picker select { color: var(--text); }""")


def group_track_menu(code):
    start = code.index("  function trackMenu(")
    end = code.index("  function mineItems(", start)
    menu = code[start:end]
    menu = replace_once(menu, "    openMenu(e.clientX, e.clientY, [", "    const library = [")
    boundaries = [
        ("      ...originalOf(t2)", "replacement"),
        (r'      [t("\u0418\u0433\u0440\u0430\u0442\u044C \u0441\u043B', "queue"),
        (r'      [t("\u041F\u043E\u0445\u043E\u0436\u0438\u0435 ', "discovery"),
        (r'      [t("\u0420\u0430\u0434\u0438\u043E ', "radio"),
        (r'      [t("\u041F\u0435\u0440\u0435\u0439\u0442\u0438 ', "artist"),
        ('      ...t2.source === "yt"', "files"),
        ("      ...t2.albumId", "album"),
    ]
    for marker, name in boundaries:
        menu = replace_once(menu, marker, f"    ];\n    const {name} = [\n{marker}")
    menu = replace_once(menu, "    ]);\n  }", r'''    ];
    const items = ctx?.nowPlaying ? [
      t("\u041E\u0447\u0435\u0440\u0435\u0434\u044C"), ...queue,
      null, t("\u0411\u0438\u0431\u043B\u0438\u043E\u0442\u0435\u043A\u0430"), ...library,
      null, t("О треке"), ...discovery, ...artist, ...album,
      null, t("Файл и источник"), ...files, ...replacement
    ] : [...library, ...replacement, ...queue, ...discovery, ...radio, ...artist, ...files, ...album];
    openMenu(e.clientX, e.clientY, items, ctx?.nowPlaying);
  }''')
    return code[:start] + menu + code[end:]


def patch_sidebar_renderer(code):
    start = code.index("  async function loadSidebarPlaylists()")
    end = code.index("  var fmtT", start)
    code = code[:start] + r'''  var sidebarPlaylistLoad = 0;
  function vkPlaylistKey(playlist) {
    return playlist === "my" ? "my" : String(playlist.ownerId) + ":" + playlist.id;
  }
  function syncSidebarPlaylistSelection() {
    const source = currentView.vkPlaylist ? "vk" : currentView.myPlaylist != null ? "mine" : "yt";
    const selected = source === "vk" ? vkPlaylistKey(currentView.vkPlaylist) : currentView.myPlaylist ?? currentView.playlist?.id;
    $("sidebarPlaylists").querySelectorAll(".sidebar-playlist-row").forEach((row) => {
      const active = selected != null && row.dataset.source === source && row.dataset.playlistId === String(selected);
      if (active) row.setAttribute("aria-current", "page");
      else row.removeAttribute("aria-current");
    });
  }
  async function loadSidebarPlaylists() {
    const request = ++sidebarPlaylistLoad;
    const root = $("sidebarPlaylists");
    const status = api.status().catch(() => null);
    const [mine, yts, vk] = await Promise.all([
      api.myPlaylists().catch(() => []),
      status.then((st) => st?.google?.loggedIn ? api.playlists() : []).catch(() => []),
      status.then((st) => st?.vk?.loggedIn ? api.vkPlaylists().catch(() => []) : null)
    ]);
    if (request !== sidebarPlaylistLoad) return;
    const scroll = root.scrollTop;
    const focused = document.activeElement;
    const row = (source, id, label, view, glyph) => {
      const button = h("button", { class: "sidebar-playlist-row", title: label, onclick: () => go(view) },
        icon(glyph), h("span", {}, label));
      button.dataset.source = source;
      button.dataset.playlistId = id;
      if (focused?.dataset.source === source && focused.dataset.playlistId === String(id)) focusNext = button;
      return button;
    };
    let focusNext;
    const group = (key, label, rows) => {
      const previous = root.querySelector("#" + key);
      const summary = h("summary", {}, icon("chevron"), label);
      if (previous?.firstElementChild === focused) focusNext = summary;
      return h("details", { id: key, class: "sidebar-playlist-group", open: previous?.open ?? true }, summary, ...rows);
    };
    const groups = [];
    if (mine.length) groups.push(group("sidebarMine", t("\u041C\u043E\u0438 \u043F\u043B\u0435\u0439\u043B\u0438\u0441\u0442\u044B"),
      mine.map((p) => row("mine", p.id, plName(p), { myPlaylist: p.id }, p.system ? "download" : "queue"))));
    if (yts.length) groups.push(group("sidebarYoutube", "YouTube Music",
      yts.map((p) => row("yt", p.id, p.title, { playlist: p }, "queue"))));
    if (vk) groups.push(group("sidebarVk", t("VK Музыка"), [
      row("vk", "my", t("\u041C\u043E\u044F \u043C\u0443\u0437\u044B\u043A\u0430"), { vkPlaylist: "my" }, "library"),
      ...vk.map((p) => row("vk", vkPlaylistKey(p), p.title, { vkPlaylist: p }, "queue"))
    ]));
    root.replaceChildren(...(groups.length ? groups :
      [h("p", { class: "sidebar-playlists-empty" }, t("\u041F\u043B\u0435\u0439\u043B\u0438\u0441\u0442\u043E\u0432 \u043D\u0435\u0442"))]));
    syncSidebarPlaylistSelection();
    root.scrollTop = scroll;
    focusNext?.focus({ preventScroll: true });
  }
''' + code[end:]
    code = replace_once(code, '    currentView = v;\n    document.querySelectorAll(".nav")',
        '    currentView = v;\n    syncSidebarPlaylistSelection();\n    document.querySelectorAll(".nav")')
    code = replace_once(code, '    if ("myPlaylist" in v) return viewMyPlaylist(v.myPlaylist);',
        '''    if ("myPlaylist" in v) return viewMyPlaylist(v.myPlaylist);
    if ("vkPlaylist" in v) {
      const body = h("div", {}, loading());
      main().replaceChildren(body);
      return libVk(body, v.vkPlaylist, true);
    }''')
    code = replace_once(code, '    $("btnBack").onclick = back;',
        '    $("btnBack").onclick = back;\n    $("btnNewSidebarPlaylist").onclick = () => newMyPlaylist();')
    code = replace_once(code, '    renderQueue();\n    void go(currentView, false);\n  }\n  async function init()',
        '    renderQueue();\n    void loadSidebarPlaylists();\n    void go(currentView, false);\n  }\n  async function init()')
    code = replace_once(code, '      if (e.code === "Space" && !typing) {\n        e.preventDefault();',
        '''      if (e.code === "Space" && !typing) {
        if (e.target.closest("#btnNewSidebarPlaylist, .sidebar-playlist-group summary, .sidebar-playlist-row")) return;
        e.preventDefault();''')
    return replace_once(code, 'if (currentView === "settings" || currentView === "library") go(currentView);',
        'if (currentView === "settings" || currentView === "library" || currentView.vkPlaylist) go(currentView, false);')


def patch_vk_transfer(code):
    start = code.index("  async function libVk(body)")
    end = code.index("  var transferCb", start)
    view = code[start:end]
    view = replace_once(view, "async function libVk(body)", "async function libVk(body, selection = vkSel, fromSidebar = false)")
    view = replace_once(view, "    if (vkSel) {\n      const sel = vkSel;", "    if (selection) {\n      const sel = selection;")
    view = replace_once(view, '          h("button", { class: "link back-link",',
        '          !fromSidebar && h("button", { class: "link back-link",')
    old_label = r't("\u041F\u0435\u0440\u0435\u043D\u0435\u0441\u0442\u0438 \u0432 KabanMusic")'
    view = replace_once(view, "    const transferBtn = (pl) => {",
        '    const transferBtn = (pl) => {\n      const label = t("Перенести в мои плейлисты");')
    if view.count(old_label) != 2:
        raise ValueError("Expected the VK import label in the button and error handler")
    view = view.replace(old_label, "label")
    view = replace_once(view, "      b.onclick = async () => {\n        b.disabled = true;",
        '''      b.onclick = async () => {
        if (transferCb) {
          toast(t("Дождись завершения текущего переноса."));
          return;
        }
        b.disabled = true;''')
    view = replace_once(view, '        transferCb = off;\n        try {',
        '        transferCb = off;\n        off({ stage: "load", done: 0 });\n        try {')
    view = replace_once(view, "          go({ myPlaylist: r.playlistId });", "          if (body.isConnected) go({ myPlaylist: r.playlistId });")
    view = replace_once(view, '''          toast(errMsg(e), true);
          b.disabled = false;
          b.textContent = label;
        }
        transferCb = null;''',
        '''          toast(errMsg(e), true);
        } finally {
          transferCb = null;
          b.disabled = false;
          b.textContent = label;
        }''')
    code = code[:start] + view + code[end:]
    return replace_once(code, '    "Действия с треком": "Track actions",',
        '''    "Действия с треком": "Track actions",
    "VK Музыка": "VK Music",
    "Перенести в мои плейлисты": "Import to My playlists",
    "Дождись завершения текущего переноса.": "Wait for the current import to finish.",''')


def patch_youtube_import_main(code):
    code = replace_once(code, '''  if (next && continuations.has(next)) {
    page = await continuations.get(next).getContinuation();''',
        '''  if (next) {
    const previous = continuations.get(next);
    if (!previous) throw new Error(t("Список устарел. Открой плейлист заново."));
    page = await previous.getContinuation();''')
    code = replace_once(code, '''  const raw = page.items ?? page.contents ?? [];
  return {
    items: raw.map(fromListItem).filter((t2) => !!t2),
    next: remember(page)
  };
}''', '''  return { items: youtubePlaylistItems(page), next: remember(page) };
}
function youtubePlaylistItems(page) {
  return (page.items ?? page.contents ?? []).map(fromListItem).filter(Boolean);
}
async function importYoutubePlaylist(id, name) {
  let page = await (await yt()).music.getPlaylist(id.replace(/^VL/, ""));
  const tracks = [];
  // The library's decoder keeps continuation tokens private; bound requests even if a server repeats a page.
  for (let pages = 0; pages < MAX_TRACKS; pages++) {
    tracks.push(...youtubePlaylistItems(page));
    if (tracks.length > MAX_TRACKS) break;
    if (!page.has_continuation) return { playlistId: create(name, tracks), total: tracks.length };
    page = await page.getContinuation();
  }
  throw new Error(t("Плейлист слишком большой для переноса. Максимум: {0} треков.", MAX_TRACKS));
}''')
    code = replace_once(code, '  handle("playlist", (id, next) => playlist(str(id, 200), optStr(next)));',
        '''  handle("playlist", (id, next) => playlist(str(id, 200), optStr(next)));
  handle("importYoutubePlaylist", (id, name) => importYoutubePlaylist(str(id, 200), str(name, 150)));''')
    code = replace_once(code, '''  load6().push(p);
  save3();
  return p.id;''', '''  const playlists = load6();
  playlists.push(p);
  try {
    save3();
  } catch (error) {
    playlists.pop();
    throw error;
  }
  return p.id;''')
    return replace_once(code, 'var EN = {', '''var EN = {
  "Список устарел. Открой плейлист заново.": "This list has expired. Reopen the playlist.",
  "Плейлист слишком большой для переноса. Максимум: {0} треков.": "This playlist is too large to import. Maximum: {0} tracks.",''')


def patch_youtube_import_renderer(code):
    code = replace_once(code, '    "Перенести в мои плейлисты": "Import to My playlists",',
        '''    "Перенести в мои плейлисты": "Import to My playlists",
    "Переношу из YouTube Music…": "Importing from YouTube Music…",
    "Перенесено треков: {0}": "Tracks imported: {0}",''')
    code = replace_once(code, '  async function pagedTracks(root, fetchPage, label, playlistId) {',
        '  async function pagedTracks(root, fetchPage, label, playlistId, importButton) {')
    code = replace_once(code, '''    const load = async () => {
      more.disabled = true;
      const page = await fetchPage(next);
      all.push(...page.items);
      next = page.next;
      listWrap.replaceChildren(trackList(all, label, void 0, playlistId));
      more.hidden = !next;
      more.disabled = false;
      markPlaying();
    };
    more.onclick = () => load().catch((e) => toast(errMsg(e), true));''',
        '''    let loadingPage;
    const load = () => loadingPage ??= (async () => {
      more.disabled = true;
      try {
        const page = await fetchPage(next);
        all.push(...page.items);
        next = page.next;
        listWrap.replaceChildren(trackList(all, label, void 0, playlistId));
        more.hidden = !next;
        markPlaying();
      } finally {
        more.disabled = false;
        loadingPage = null;
      }
    })();
    more.onclick = () => {
      if (!loadingAll) void load().catch((e) => toast(errMsg(e), true));
    };''')
    code = replace_once(code, '''      if (!next) return;
      const label0 = btn.innerHTML;
      btn.disabled = true;''', '''      const label0 = btn.innerHTML;
      btn.disabled = true;
      more.disabled = true;''')
    code = replace_once(code, '''        while (next && all.length < 5e3) {''',
        '''        await loadingPage;
        more.disabled = true;
        while (next && all.length < 5e3) {''')
    code = replace_once(code, '''        btn.disabled = false;
        loadingAll = null;''', '''        btn.disabled = false;
        more.disabled = false;
        loadingAll = null;''')
    code = replace_once(code, '    actions.append(playBtn, shuffleBtn);\n    root.replaceChildren',
        '    actions.append(playBtn, shuffleBtn);\n    if (importButton) actions.append(importButton);\n    root.replaceChildren')
    code = replace_once(code, '  async function viewPlaylist(p) {', r'''  var youtubeImports = new Map();
  function youtubeImportButton(p, body) {
    const key = p.id.replace(/^VL/, "");
    const title = t("Перенести в мои плейлисты");
    const button = h("button", { class: "btn" }, title);
    const showPending = (task) => {
      button.disabled = true;
      button.textContent = t("Переношу из YouTube Music…");
      void task.then(() => {
        button.disabled = false;
        button.textContent = title;
      });
    };
    const pending = youtubeImports.get(key);
    if (pending) showPending(pending);
    button.onclick = () => {
      if (youtubeImports.has(key)) return;
      const task = (async () => {
        try {
          const name = (p.title || t("\u041F\u043B\u0435\u0439\u043B\u0438\u0441\u0442")).slice(0, 150);
          const result = await api.importYoutubePlaylist(p.id, name);
          void loadSidebarPlaylists();
          toast(t("Перенесено треков: {0}", result.total));
          if (body.isConnected) go({ myPlaylist: result.playlistId });
        } catch (error) {
          toast(errMsg(error), true);
        } finally {
          youtubeImports.delete(key);
        }
      })();
      youtubeImports.set(key, task);
      showPending(task);
    };
    return button;
  }
  async function viewPlaylist(p) {''')
    code = replace_once(code, 'await pagedTracks(body, (next) => api.playlist(p.id, next), p.title, p.id);',
        'await pagedTracks(body, (next) => api.playlist(p.id, next), p.title, p.id, youtubeImportButton(p, body));')
    code = replace_once(code, '#btnNewSidebarPlaylist, .sidebar-playlist-group summary, .sidebar-playlist-row',
        '.sidebar button, .sidebar-playlist-group summary, .np button, #menu button')
    return replace_once(code, '      const typing = e.target.matches("input, textarea");',
        '''      const menu = $("menu");
      if (e.key === "Escape" && !menu.hidden) {
        menu.hidden = true;
        if (menu.classList.contains("player-track-menu")) $("btnMore").focus();
        return;
      }
      const typing = e.target.matches("input, textarea");''')


def patch_windows_integration(code):
    code = replace_once(code, 'import_electron15.app.setAppUserModelId("app.kabanmusic");',
        '''var WINDOWS_APP_ID = "app.kabanmusic";
import_electron15.app.setAppUserModelId(WINDOWS_APP_ID);''')
    code = replace_once(code,
        '    ...ACRYLIC ? { backgroundMaterial: "acrylic", backgroundColor: "#00000000" } : { backgroundColor: "#000000" },',
        '''    ...ACRYLIC ? { backgroundMaterial: "acrylic", backgroundColor: "#00000000" } : { backgroundColor: "#000000" },
    ...process.platform === "win32" ? { accentColor: "#161616" } : {},''')
    code = replace_once(code, '''function mediaKey(k) {
  send3("mediaKey", k);
}''', '''var windowsMediaKeys = [
  ["MediaPlayPause", "playpause"],
  ["MediaNextTrack", "next"],
  ["MediaPreviousTrack", "prev"],
  ["MediaStop", "stop"]
];
var windowsMediaKeysActive = false;
var registeredWindowsMediaKeys = new Set();
function syncWindowsMediaKeys(active) {
  if (process.platform !== "win32" || windowsMediaKeysActive === active) return;
  windowsMediaKeysActive = active;
  if (!active) {
    for (const key of registeredWindowsMediaKeys) import_electron15.globalShortcut.unregister(key);
    registeredWindowsMediaKeys.clear();
    return;
  }
  for (const [key, action] of windowsMediaKeys) {
    try {
      if (import_electron15.globalShortcut.register(key, () => mediaKey(action))) registeredWindowsMediaKeys.add(key);
      else console.warn("[media keys] Windows could not register " + key);
    } catch (error) {
      console.warn("[media keys] " + key + ": " + error.message);
    }
  }
}
function mediaKey(k) {
  if (k === "stop") syncWindowsMediaKeys(false);
  send3("mediaKey", k);
}
function ensureStartMenuShortcut() {
  if (process.platform !== "win32" || !import_electron15.app.isPackaged) return;
  const path = import_node_path16;
  const fs = import_node_fs14;
  const { app, shell } = import_electron15;
  const folder = path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs");
  const shortcut = path.join(folder, "KabanMusic.lnk");
  try {
    const exists = fs.existsSync(shortcut);
    if (exists) {
      const existing = shell.readShortcutLink(shortcut);
      const sameTarget = existing.target?.toLowerCase() === process.execPath.toLowerCase();
      if (sameTarget && existing.appUserModelId === WINDOWS_APP_ID) return;
      if (!sameTarget && (existing.appUserModelId !== WINDOWS_APP_ID || fs.existsSync(existing.target))) return;
    }
    fs.mkdirSync(folder, { recursive: true });
    const ok = shell.writeShortcutLink(shortcut, exists ? "update" : "create", {
      target: process.execPath,
      cwd: path.dirname(process.execPath),
      description: "KabanMusic",
      appUserModelId: WINDOWS_APP_ID
    });
    if (!ok) console.warn("[start menu] could not write KabanMusic.lnk");
  } catch (error) {
    console.warn("[start menu] " + error.message);
  }
}''')
    code = replace_once(code, '''    } : null;
    pushMini();
    updateDiscord();
    if (win) win.setTitle''', '''    } : null;
    if (!nowPlaying2 || nowPlaying2.playing) syncWindowsMediaKeys(!!nowPlaying2);
    pushMini();
    updateDiscord();
    if (win) win.setTitle''')
    code = replace_once(code, '  win.webContents.once("did-finish-load", () => {',
        '''  win.webContents.on("render-process-gone", () => syncWindowsMediaKeys(false));
  win.webContents.once("did-finish-load", () => {''')
    code = replace_once(code, '  setupShell();\n  applyAutostart();',
        '  setupShell();\n  ensureStartMenuShortcut();\n  applyAutostart();')
    return replace_once(code, 'a === "previoustrack" ? "prev" : a === "stop" ? "stop" : "playpause"',
        'a === "previoustrack" ? "prev" : a')


def patch_windows_media_renderer(code):
    code = replace_once(code, '''      else if (k === "prev") player.prev();
      else player.stop();''', '''      else if (k === "prev") player.prev();
      else if (k === "play") player.play();
      else if (k === "pause") player.pause();
      else if (k === "stop") player.stop();''')
    return replace_once(code, '''      ["pause", () => player.pause()],
      ["nexttrack",''', '''      ["pause", () => player.pause()],
      ["stop", () => player.stop()],
      ["nexttrack",''')


def patch_playlist_merge_main(code):
    code = replace_once(code, 'async function importYoutubePlaylist(id, name) {',
        'async function readYoutubePlaylistTracks(id) {')
    code = replace_once(code, 'if (!page.has_continuation) return { playlistId: create(name, tracks), total: tracks.length };',
        'if (!page.has_continuation) return tracks;')
    code = replace_once(code, 'async function likedSongs(next) {', '''async function importYoutubePlaylist(id, name) {
  const tracks = await readYoutubePlaylistTracks(id);
  return { playlistId: create(name, tracks), total: tracks.length };
}
async function likedSongs(next) {''')
    code = replace_once(code, 'function removeAt(id, index) {', '''function mergeExternalTracks(id, tracks) {
  const p = get(id);
  if (p.system) throw new Error("system playlist");
  const key = (track) => track.source + ":" + track.id;
  const known = new Set(p.tracks.map(key));
  const additions = [];
  for (const track of tracks) {
    const identity = key(track);
    if (known.has(identity)) continue;
    known.add(identity);
    additions.push(strip(track));
  }
  if (p.tracks.length + additions.length > MAX_TRACKS) {
    throw new Error(t("В плейлисте может быть не больше {0} треков.", MAX_TRACKS));
  }
  if (additions.length) {
    const previous = p.tracks;
    const updated = p.updated;
    p.tracks = [...previous, ...additions];
    p.updated = Date.now();
    try {
      save3();
    } catch (error) {
      p.tracks = previous;
      p.updated = updated;
      throw error;
    }
  }
  return { added: additions.length, skipped: tracks.length - additions.length };
}
function removeAt(id, index) {''')
    code = replace_once(code, '  handle("vkPlaylists", () => playlists2());', '''  handle("mergeExternalPlaylist", async (id, source) => {
    const targetId = str(id, 40);
    if (get(targetId).system) throw new Error("system playlist");
    if (source?.service === "yt") return mergeExternalTracks(targetId, await readYoutubePlaylistTracks(str(source.id, 200)));
    if (source?.service === "vk") {
      const selected = source.playlist === null ? null : vkPl(source.playlist);
      if (source.playlist !== null && (!selected?.id || !selected.ownerId)) throw new Error("bad VK playlist");
      const tracks = await allTracks(selected, (_loaded, total) => {
        if (total > MAX_TRACKS) throw new Error(t("Плейлист слишком большой для переноса. Максимум: {0} треков.", MAX_TRACKS));
      });
      return mergeExternalTracks(targetId, tracks);
    }
    throw new Error("bad playlist source");
  });
  handle("vkPlaylists", () => playlists2());''')
    return replace_once(code, 'var EN = {', '''var EN = {
  "В плейлисте может быть не больше {0} треков.": "A playlist can contain up to {0} tracks.",''')


def patch_playlist_merge_renderer(code):
    code = replace_once(code, '    "Перенесено треков: {0}": "Tracks imported: {0}",',
        '''    "Перенесено треков: {0}": "Tracks imported: {0}",
    "Объединить с…": "Merge with…",
    "Перенести в…": "Add to…",
    "Выбери плейлист": "Choose a playlist",
    "Выбери плейлист YouTube Music или VK": "Choose a YouTube Music or VK playlist",
    "Выбери свой плейлист": "Choose one of your playlists",
    "Нет доступных плейлистов.": "No playlists available.",
    "Создай свой плейлист, чтобы добавить в него треки.": "Create a playlist to add tracks to it.",
    "Добавлено: {0}. Уже в списке или повторяются: {1}.": "Added: {0}. Already in the playlist or repeated: {1}.",
    "Добавляю треки…": "Adding tracks…",''')
    code = replace_once(code, '  async function viewMyPlaylist(id) {', r'''  async function externalPlaylistChoices() {
    const status = await api.status();
    const results = await Promise.allSettled([
      status.google?.loggedIn ? api.playlists() : [],
      status.vk?.loggedIn ? api.vkPlaylists() : []
    ]);
    const [yt, vk] = results;
    return {
      groups: [
        { label: "YouTube Music", entries: (yt.value ?? []).map((p) => ({ title: p.title, value: { service: "yt", id: p.id } })) },
        { label: t("VK Музыка"), entries: (vk.value ?? []).map((p) => ({ title: p.title, value: { service: "vk", playlist: p } })) }
      ],
      errors: results.filter((r) => r.status === "rejected").map((r) => errMsg(r.reason))
    };
  }
  async function ownPlaylistChoices() {
    const playlists = await api.myPlaylists();
    return { groups: [{ label: "", entries: playlists.filter((p) => !p.system)
      .map((p) => ({ title: plName(p), value: p.id })) }], errors: [] };
  }
  function choosePlaylist(title, choices, emptyText) {
    return new Promise((resolve) => {
      const values = [];
      let selected;
      const prompt = t("Выбери плейлист");
      const select = h("select", { class: "modal-input", required: true, ariaLabel: prompt },
        h("option", { value: "", disabled: true, selected: true }, prompt));
      const status = h("p", { class: "muted", role: "status" }, t("\u0417\u0430\u0433\u0440\u0443\u0436\u0430\u044E\u2026"));
      const ok = h("button", { class: "btn primary", type: "submit", disabled: true },
        t("\u0413\u043E\u0442\u043E\u0432\u043E"));
      const cancel = h("button", { class: "btn", type: "button", onclick: () => dialog.close() },
        t("\u041E\u0442\u043C\u0435\u043D\u0430"));
      const form = h("form", { onsubmit: (event) => {
        event.preventDefault();
        if (select.value === "") return;
        selected = values[Number(select.value)];
        dialog.close();
      } }, status, select, h("div", { class: "actions" }, ok, cancel));
      const dialog = h("dialog", { class: "modal playlist-picker", ariaLabel: title }, h("h3", {}, title), form);
      select.disabled = true;
      select.onchange = () => ok.disabled = select.value === "";
      dialog.onclose = () => {
        dialog.remove();
        resolve(selected);
      };
      document.body.append(dialog);
      dialog.showModal();
      void choices().then(({ groups, errors }) => {
        if (!dialog.open) return;
        for (const { label, entries } of groups) {
          if (!entries.length) continue;
          const options = entries.map(({ title: name, value }) => {
            const index = values.push(value) - 1;
            return h("option", { value: String(index) }, name);
          });
          if (label) select.append(h("optgroup", { label }, ...options));
          else select.append(...options);
        }
        select.disabled = !values.length;
        status.textContent = errors.join(" · ") || (values.length ? "" : emptyText);
        status.hidden = !status.textContent;
        if (values.length && document.activeElement === cancel) select.focus();
      }).catch((error) => {
        if (dialog.open) status.textContent = errMsg(error);
      });
    });
  }
  function playlistMergeButton({ target, source }) {
    const fromOwn = target != null;
    const label = t(fromOwn ? "Объединить с…" : "Перенести в…");
    const button = h("button", { class: "btn" }, label);
    button.onclick = async () => {
      if (button.disabled) return;
      button.disabled = true;
      try {
        const selection = await choosePlaylist(
          t(fromOwn ? "Выбери плейлист YouTube Music или VK" : "Выбери свой плейлист"),
          fromOwn ? externalPlaylistChoices : ownPlaylistChoices,
          t(fromOwn ? "Нет доступных плейлистов." : "Создай свой плейлист, чтобы добавить в него треки.")
        );
        if (selection == null) return;
        button.textContent = t("Добавляю треки…");
        const id = fromOwn ? target : selection;
        const result = await api.mergeExternalPlaylist(id, fromOwn ? selection : source);
        myPlaylistsChanged(id);
        toast(t("Добавлено: {0}. Уже в списке или повторяются: {1}.", result.added, result.skipped));
      } catch (error) {
        toast(errMsg(error), true);
      } finally {
        button.disabled = false;
        button.textContent = label;
      }
    };
    return button;
  }
  async function viewMyPlaylist(id) {''')
    code = replace_once(code, '    let extra = [renameBtn, delBtn];',
        '    let extra = [playlistMergeButton({ target: id }), renameBtn, delBtn];')
    code = replace_once(code, 'staticTracks(tracks, title, void 0, transferBtn(sel === "my" ? null : sel))',
        '''staticTracks(tracks, title, void 0,
            playlistMergeButton({ source: { service: "vk", playlist: sel === "my" ? null : sel } }),
            transferBtn(sel === "my" ? null : sel))''')
    code = replace_once(code, 'async function pagedTracks(root, fetchPage, label, playlistId, importButton)',
        'async function pagedTracks(root, fetchPage, label, playlistId, ...playlistActions)')
    code = replace_once(code, '''    actions.append(playBtn, shuffleBtn);
    if (importButton) actions.append(importButton);''',
        '    actions.append(playBtn, shuffleBtn, ...playlistActions);')
    code = replace_once(code, 'await pagedTracks(body, (next) => api.playlist(p.id, next), p.title, p.id, youtubeImportButton(p, body));',
        '''await pagedTracks(body, (next) => api.playlist(p.id, next), p.title, p.id,
        playlistMergeButton({ source: { service: "yt", id: p.id } }), youtubeImportButton(p, body));''')
    return replace_once(code, '    document.addEventListener("keydown", (e) => {\n      if (e.altKey',
        '    document.addEventListener("keydown", (e) => {\n      if (e.target.closest("dialog.playlist-picker")) return;\n      if (e.altKey')


def patch_ui_renderer(code):
    for button in ("btnOpenExt", "btnDownload"):
        lines = [line for line in code.splitlines(keepends=True) if f'$("{button}")' in line]
        if len(lines) != 2:
            raise ValueError(f"Expected a visibility rule and click handler for {button}")
        for line in lines:
            code = replace_once(code, line, "")
    code = replace_once(code, r'''() => openExternal(t2)], [t("\u0421\u043A\u0430\u0447\u0430\u0442\u044C \u0444\u0430\u0439\u043B\u043E\u043C"), () => downloadTrack(t2)]] : [],''',
        r'''() => openExternal(t2)]] : [],
      ...(ctx?.nowPlaying || (t2.source === "yt" && t2.id)) ? [[t("\u0421\u043A\u0430\u0447\u0430\u0442\u044C \u0444\u0430\u0439\u043B\u043E\u043C"), () => downloadTrack(t2)]] : [],''')
    code = replace_once(code, 'clientY: r.top }), player.current);',
        'clientY: r.top }), player.current, { nowPlaying: true });')
    code = replace_once(code, '$("btnSimilar").hidden = !t2;',
        '$("btnTrackRadio").hidden = !t2;\n      $("btnMore").hidden = !t2;')
    code = replace_once(code, '$("btnSimilar").onclick = () => player.current && go({ similar: player.current });',
        '$("btnTrackRadio").onclick = () => player.current && player.startRadio(player.current);')
    code = replace_once(code, 'function openMenu(x, y, items) {\n    const m = $("menu");',
        'function openMenu(x, y, items, playerTrack = false) {\n    const m = $("menu");\n    m.classList.toggle("player-track-menu", playerTrack);')
    code = replace_once(code, '    m.hidden = false;\n    const r = m.getBoundingClientRect();',
        '    m.hidden = false;\n    m.scrollTop = 0;\n    const r = m.getBoundingClientRect();')
    code = replace_once(code, 'Math.min(y, innerHeight - r.height - 8)',
        'Math.max(8, Math.min(y, innerHeight - r.height - 8))')
    code = replace_once(code, r'    "\u0411\u0438\u0431\u043B\u0438\u043E\u0442\u0435\u043A\u0430": "Library",',
        r'''    "\u0411\u0438\u0431\u043B\u0438\u043E\u0442\u0435\u043A\u0430": "Library",
    "О треке": "About the track",
    "Файл и источник": "File and source",
    "Действия с треком": "Track actions",''')
    code = patch_vk_transfer(patch_sidebar_renderer(group_track_menu(code)))
    code = patch_playlist_merge_renderer(patch_windows_media_renderer(patch_youtube_import_renderer(code)))
    return patch_mini_host_renderer(code)


def patch_mini_host_renderer(code):
    code = replace_once(code, '      else if (k === "stop") player.stop();',
        '      else if (k === "stop") player.stop();\n      else if (k === "repeat") player.cycleRepeat();')
    code = replace_once(code, 'const np = t2 ? JSON.stringify([t2.title, t2.artist, this.playing, isLiked(t2), t2.thumbnail]) : "";',
        'const np = JSON.stringify([this.repeat, t2?.source, t2?.id, t2?.title, t2?.artist, this.playing, t2 && isLiked(t2), t2?.thumbnail]);')
    code = replace_once(code, '          durationSec: t2.durationSec,\n          id: t2.id\n        } : null);',
        '          durationSec: t2.durationSec,\n          id: t2.id,\n          trackKey: likeKeyOf(t2)\n        } : null, this.repeat);')
    code = replace_once(code, '''      if (Date.now() - this.lastProgressSent > 900) {
        this.lastProgressSent = Date.now();
        api.setProgress(this.time, this.duration);
      }''', '''      const trackKey = this.current ? likeKeyOf(this.current) : null;
      if (trackKey !== this.lastProgressTrackKey || Date.now() - this.lastProgressSent > 900) {
        this.lastProgressTrackKey = trackKey;
        this.lastProgressSent = Date.now();
        api.setProgress(this.time, this.duration, trackKey);
      }''')
    code = replace_once(code, '    seek(sec) {\n      if (!this.current) return;',
        '    seek(sec) {\n      if (!this.current) return;\n      this.lastProgressSent = 0;')
    return replace_once(code, '    api.onVolumeFromMini((v) => {', '''    api.onMiniSeek((fraction, trackKey) => {
      if (player.current && likeKeyOf(player.current) === trackKey && Number.isFinite(player.duration) && player.duration > 0) {
        player.seek(player.duration * fraction);
      }
    });
    api.onVolumeFromMini((v) => {''')


def patch_mini_main(code):
    code = replace_once(code, 'function miniState() {', 'var miniRepeatMode = "off";\nfunction miniState() {')
    code = replace_once(code, '    liked: nowPlaying2?.liked ?? false,\n    lang:',
        '    liked: nowPlaying2?.liked ?? false,\n    repeat: miniRepeatMode,\n    lang:')
    code = replace_once(code, '    playing: nowPlaying2?.playing ?? false,',
        '    playing: nowPlaying2?.playing ?? false,\n    buffering: nowPlaying2?.buffering ?? false,')
    code = replace_once(code, '      playing: !!info3.playing,',
        '      playing: !!info3.playing,\n      buffering: !!info3.buffering,')
    code = replace_once(code, '''    time: progress.time,
    duration: progress.duration,
    pinned:''', '''    trackKey: nowPlaying2?.trackKey,
    time: nowPlaying2 && progress.trackKey === nowPlaying2.trackKey ? progress.time : 0,
    duration: nowPlaying2 && progress.trackKey === nowPlaying2.trackKey ? progress.duration : 0,
    pinned:''')
    code = replace_once(code, '  const W = 400, H = 112;', '  const W = 424, H = 124;')
    code = replace_once(code, 'function createMini() {', '''function applyMiniPin(window, pinned) {
  if (!window || window.isDestroyed()) return;
  if (process.platform === "win32" && pinned) {
    window.setAlwaysOnTop(true, "screen-saver");
    if (window.isVisible() && !window.isMinimized()) window.moveTop();
  } else {
    window.setAlwaysOnTop(pinned);
  }
}
function createMini() {''')
    code = replace_once(code, '  mini.webContents.on("did-finish-load", pushMini);', '''  const window = mini;
  for (const event of ["show", "focus", "restore"]) {
    window.on(event, () => {
      if (getStore().mini?.pinned ?? true) applyMiniPin(window, true);
    });
  }
  if (process.platform === "win32") window.on("blur", () => {
    setTimeout(() => {
      if (!window.isDestroyed() && window.isVisible() && !window.isMinimized() && (getStore().mini?.pinned ?? true)) {
        applyMiniPin(window, true);
      }
    }, 100);
  });
  mini.webContents.on("did-finish-load", pushMini);''')
    code = replace_once(code, '''    win?.hide();
    mini.showInactive();
    pushMini();''', '''    win?.hide();
    if (mini.isMinimized()) mini.restore();
    mini.showInactive();
    pushMini();''')
    code = replace_once(code, '    mini?.setAlwaysOnTop(!!pinned);', '    applyMiniPin(mini, !!pinned);')
    code = replace_once(code, '''  if (link) void openLink(link);
  if (win) {''', '''  if (link) void openLink(link);
  else if (mini && !mini.isDestroyed() && (mini.isVisible() || mini.isMinimized())) {
    if (mini.isMinimized()) mini.restore();
    mini.show();
    mini.focus();
    return;
  }
  if (win) {''')
    code = replace_once(code, '''  import_electron15.ipcMain.on("setProgress", (e, time, duration) => {''',
        '''  import_electron15.ipcMain.on("miniSeek", (e, fraction, trackKey) => {
    if (e.senderFrame?.url !== MINI_URL || typeof fraction !== "number" || !Number.isFinite(fraction)) return;
    if (typeof trackKey !== "string" || nowPlaying2?.trackKey !== trackKey || progress.trackKey !== trackKey || !(progress.duration > 0)) return;
    send3("miniSeek", Math.max(0, Math.min(1, fraction)), trackKey);
  });
  import_electron15.ipcMain.on("setProgress", (e, time, duration, trackKey) => {''')
    code = replace_once(code, '    progress = { time: Number(time) || 0, duration: Number(duration) || 0 };',
        '    progress = { time: Number(time) || 0, duration: Number(duration) || 0, trackKey: typeof trackKey === "string" ? trackKey : null };')
    code = replace_once(code, '      liked: !!info3.liked,\n      thumbnail:',
        '      liked: !!info3.liked,\n      trackKey: typeof info3.trackKey === "string" ? info3.trackKey : null,\n      thumbnail:')
    code = replace_once(code, '''    if (fromMini(e) && (cmd === "playpause" || cmd === "next" || cmd === "prev")) mediaKey(cmd);''',
        '''    if (!fromMini(e)) return;
    if (cmd === "like") send3("trayLike");
    else if (cmd === "playpause" || cmd === "next" || cmd === "prev" || cmd === "repeat") mediaKey(cmd);''')
    return replace_once(code, '''  import_electron15.ipcMain.on("setNowPlaying", (e, info3) => {
    if (e.senderFrame?.url !== RENDERER_URL) return;''',
        '''  import_electron15.ipcMain.on("setNowPlaying", (e, info3, repeat) => {
    if (e.senderFrame?.url !== RENDERER_URL) return;
    miniRepeatMode = repeat === "one" || repeat === "all" ? repeat : "off";''')


def patch_mini_preload(code):
    code = replace_once(code, 'setNowPlaying: (info) => import_electron.ipcRenderer.send("setNowPlaying", info)',
        'setNowPlaying: (info, repeat) => import_electron.ipcRenderer.send("setNowPlaying", info, repeat)')
    return replace_once(code, 'setProgress: (time, duration) => import_electron.ipcRenderer.send("setProgress", time, duration),',
        '''setProgress: (time, duration, trackKey) => import_electron.ipcRenderer.send("setProgress", time, duration, trackKey),
  miniSeek: (fraction, trackKey) => import_electron.ipcRenderer.send("miniSeek", fraction, trackKey),
  onMiniSeek: (cb) => {
    import_electron.ipcRenderer.on("miniSeek", (_e, fraction, trackKey) => cb(fraction, trackKey));
  },''')


def patch_mini_html(code):
    code = replace_once(code, '        <span class="vol">', '''        <button id="like" title="Нравится" aria-pressed="false" disabled><i data-icon="heart"></i></button>
        <button id="repeat" title="Повтор выключен" aria-pressed="false"><i data-icon="repeat"></i></button>
        <span class="vol">''')
    return replace_once(code, '    <div class="bar"><div class="fill" id="fill"></div></div>',
        '    <input class="mini-seek" type="range" id="seek" min="0" max="1000" value="0" title="Перемотка" disabled />')


def patch_mini_css(code):
    code = replace_once(code, '.controls { display: flex; align-items: center; gap: 10px; }',
        '.controls { display: flex; align-items: center; gap: 6px; }\n.controls button { width: 28px; flex: none; }\n.controls button.play { width: 34px; }\n.controls button:disabled { opacity: .45; cursor: default; }\n.controls button:disabled:hover { color: var(--muted); background: none; }')
    code = replace_once(code, 'gap: 4px; margin-left: 6px; color: var(--muted);',
        'gap: 4px; margin-left: 0; color: var(--muted);')
    code = replace_once(code, 'width: 84px; height: 4px;', 'width: 52px; height: 4px;')
    code = replace_once(code, 'padding: 8px 8px 10px;', 'padding: 8px 8px 20px;')
    return replace_once(code, '''.bar { position: absolute; left: 0; right: 0; bottom: 0; height: 3px; background: #282828; }
.fill { height: 100%; width: 0; background: var(--accent); transition: width .4s linear; }''',
        '''.mini-seek { --progress: 0%; appearance: none; -webkit-appearance: none; -webkit-app-region: no-drag; position: absolute; left: 10px; right: 10px; bottom: 1px; width: calc(100% - 20px); height: 18px; margin: 0; padding: 0; background: transparent; cursor: pointer; }
.mini-seek::-webkit-slider-runnable-track { height: 4px; border-radius: 4px; background: linear-gradient(to right, var(--accent) var(--progress), #282828 var(--progress)); }
.mini-seek::-webkit-slider-thumb { appearance: none; -webkit-appearance: none; width: 10px; height: 10px; margin-top: -3px; border-radius: 50%; background: var(--accent); }
.mini-seek:disabled { opacity: .45; cursor: default; }
.mini-seek:disabled::-webkit-slider-thumb { visibility: hidden; }
.mini-seek:focus-visible { outline: 1px solid var(--accent); border-radius: 4px; }''')


def patch_mini_renderer(code, host_renderer):
    icons = "".join(
        line for line in host_renderer.splitlines(keepends=True)
        if line.startswith(("    heart:", "    heartFull:", "    repeat:", "    repeatOne:"))
    )
    if len(icons.splitlines()) != 4:
        raise ValueError("Expected the four shared like and repeat icons")
    code = replace_once(code, "  var ICONS = {\n", "  var ICONS = {\n" + icons)
    code = replace_once(code, '  $("play").onclick = () => api.miniCommand("playpause");',
        '''  $("play").onclick = () => api.miniCommand("playpause");
  $("like").onclick = () => api.miniCommand("like");
  $("repeat").onclick = () => api.miniCommand("repeat");''')
    code = replace_once(code, '    if (e.code === "Space") {',
        '    if (e.code === "Space" && !e.target.closest("button, input")) {')
    code = replace_once(code, '''    $("play").replaceChildren(icon(s.playing ? "pause" : "play"));
    $("pin").classList''', r'''    $("play").replaceChildren(icon(s.playing ? "pause" : "play"));
    const like = $("like");
    like.disabled = s.title == null;
    like.replaceChildren(icon(s.liked ? "heartFull" : "heart"));
    like.classList.toggle("on", !!s.liked);
    like.setAttribute("aria-pressed", String(!!s.liked));
    like.title = s.liked ? t("\u0423\u0431\u0440\u0430\u0442\u044C \u0438\u0437 \u043B\u044E\u0431\u0438\u043C\u043E\u0433\u043E") : t("\u0414\u043E\u0431\u0430\u0432\u0438\u0442\u044C \u0432 \u043B\u044E\u0431\u0438\u043C\u043E\u0435");
    const repeat = $("repeat");
    const repeating = s.repeat === "all" || s.repeat === "one";
    repeat.replaceChildren(icon(s.repeat === "one" ? "repeatOne" : "repeat"));
    repeat.classList.toggle("on", repeating);
    repeat.setAttribute("aria-pressed", String(repeating));
    repeat.title = s.repeat === "one" ? t("\u041F\u043E\u0432\u0442\u043E\u0440 \u043E\u0434\u043D\u043E\u0433\u043E \u0442\u0440\u0435\u043A\u0430") :
      s.repeat === "all" ? t("\u041F\u043E\u0432\u0442\u043E\u0440 \u043E\u0447\u0435\u0440\u0435\u0434\u0438 / \u043F\u043B\u0435\u0439\u043B\u0438\u0441\u0442\u0430") :
      t("\u041F\u043E\u0432\u0442\u043E\u0440 \u0432\u044B\u043A\u043B\u044E\u0447\u0435\u043D");
    $("pin").classList''')
    code = replace_once(code, '    if (!e.target.closest("button")) api.miniToggle();',
        '    if (!e.target.closest("button, input")) api.miniToggle();')
    code = replace_once(code, '    $("artist").textContent = s.artist ?? "";',
        '''    const artist = s.artist ?? "";
    const loading = s.lang === "en" ? "Buffering…" : "Буферизация…";
    $("artist").textContent = s.buffering ? loading + (artist ? " · " + artist : "") : artist;''')
    code = replace_once(code, '  api.onMiniState((s) => {\n    state = s;', '''  const seek = $("seek");
  let seekTrack = null;
  const clock = (seconds) => {
    const total = Math.floor(Math.max(0, seconds || 0));
    return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");
  };
  const paintSeek = () => {
    const fraction = Number(seek.value) / 1000;
    seek.style.setProperty("--progress", fraction * 100 + "%");
    seek.title = state.lang === "en" ? "Seek" : "Перемотка";
    seek.setAttribute("aria-valuetext", clock(fraction * state.duration) + " / " + clock(state.duration));
  };
  const restoreSeek = () => {
    seek.value = String(!seek.disabled ? Math.round(Math.max(0, Math.min(1, state.time / state.duration)) * 1000) : 0);
    paintSeek();
  };
  seek.addEventListener("input", () => {
    if (seekTrack === null) seekTrack = state.trackKey;
    paintSeek();
  });
  seek.addEventListener("change", () => {
    if (!seek.disabled && seekTrack === state.trackKey) api.miniSeek(Number(seek.value) / 1000, seekTrack);
    else restoreSeek();
    seekTrack = null;
  });
  seek.addEventListener("pointercancel", () => {
    seekTrack = null;
    restoreSeek();
  });
  api.onMiniState((s) => {
    state = s;
    seek.disabled = !s.trackKey || !(s.duration > 0);
    if (seekTrack !== s.trackKey || seek.disabled) {
      // The old drag key is kept until release so a track change cannot seek the new track.
      restoreSeek();
    } else {
      paintSeek();
    }''')
    line, = (line for line in code.splitlines(keepends=True) if '$("fill").style.width' in line)
    return replace_once(code, line, "")


def patch_discord_art(code):
    return replace_once(code, '''      ...cover ? { large_image: cover, large_text: clip(t2.album || t2.title) } : {},
      small_image: "kaban",''',
        '''      ...cover ? { large_image: cover, large_text: clip(t2.album || t2.title) } :
        clientId === BUILTIN_CLIENT_ID ? { large_image: "https://mrsetefed.github.io/kabanmusic/assets/kaban_no_cover.gif", large_text: "KabanMusic" } : {},
      small_image: "kaban",''')


def patch_playback_stutter_main(code):
    code = replace_once(code, '''    await exec(HOLD_JS(videoId));
  }
  if (revision === playbackRevision) loadedAt = Date.now();''',
        '''    await exec(HOLD_JS(videoId, true));
  }
  if (revision === playbackRevision) loadedAt = Date.now();''')
    code = replace_once(code, '''  await exec(HOLD_JS(videoId));
  for (let i2 = 0; i2 < 20; i2++) {''',
        '''  await exec(HOLD_JS(videoId, true));
  for (let i2 = 0; i2 < 20; i2++) {''')
    code = replace_once(code, "var HOLD_JS = (videoId) =>", "var HOLD_JS = (videoId, pinOnNavigation = false) =>")
    code = replace_once(code, "  clearInterval(window.__ptFade);const v=document.querySelector('video');",
        """  if(${pinOnNavigation}){
    try{document.getElementById('movie_player')?.setPlaybackQualityRange?.('tiny','tiny');}catch(error){}
  }
  clearInterval(window.__ptFade);const v=document.querySelector('video');""")
    start = code.index("      // we only need the sound: keep the video at the lowest quality")
    end = code.index("      const vd=", start)
    code = code[:start] + code[end:]
    code = replace_once(code, """      const dg=window.__ptDiagEv?window.__ptDiagEv.splice(0):[];
      return {id:vd?vd.video_id:null, st:p.getPlayerState(),""",
        '''      const media=document.querySelector('video');
      const playerState=p.getPlayerState();
      const waiting=!!media&&!media.paused&&!media.ended&&media.readyState<3;
      ${QUALITY_GUARD_JS};
      const dg=window.__ptDiagEv?window.__ptDiagEv.splice(0):[];
      return {id:vd?vd.video_id:null, st:playerState, waiting,''')
    code = replace_once(code, "      state,\n      time: s.t || 0,", "      state,\n      waiting: s.waiting,\n      time: s.t || 0,")
    code = replace_once(code, "    if (s.dg?.length) logHiccups(s.id, s.dg);",
        '''    const diagnostics = s.dg?.filter((event) => event.id === s.id).map((event) => event.line);
    if (diagnostics?.length) logHiccups(s.id, diagnostics);''')
    start = code.index("var DIAG_JS = ")
    end = code.index("var logBusy", start)
    marker = chr(96)
    quality_guard = r'''(()=>{
  const id=vd?.video_id, loadAt=window.__ptLoadAt;
  if(!id||id!==window.__ptHoldId||!Number.isFinite(loadAt)) return;
  const now=performance.now();
  let drift=window.__ptQualityDrift;
  if(!drift||drift.id!==id||drift.loadAt!==loadAt){
    drift=window.__ptQualityDrift={id,loadAt,quality:null,since:0,lastPin:-Infinity};
  }
  if(ad||window.__ptHold||playerState!==1||!media||media.paused||media.seeking||waiting){
    drift.quality=null;return;
  }
  const quality=p.getPlaybackQuality?.();
  if(!quality||quality==='tiny'||quality==='auto'||quality==='unknown'){
    drift.quality=null;return;
  }
  if(quality!==drift.quality){
    drift.quality=quality;drift.since=now;return;
  }
  // The initial load already pins tiny. Only force another switch after persistent drift.
  if(now-loadAt<3500||now-drift.since<750||now-drift.lastPin<12000||
    !p.setPlaybackQualityRange) return;
  drift.lastPin=now;
  let result='requested';
  try{
    p.setPlaybackQualityRange('tiny','tiny');
    p.setPlaybackQuality?.('tiny');
  }catch(error){result='failed';}
  if(window.__ptDiagEv?.length<50){
    const elapsed=((now-loadAt)/1000).toFixed(2);
    window.__ptDiagEv.push({id,line:'quality pin '+result+' '+quality+' -> tiny at t='+
      media.currentTime.toFixed(2)+'s ('+elapsed+'s after load)'});
  }
})()'''
    diagnostics = r'''(()=>{if(window.__ptDiag)return;window.__ptDiag=true;window.__ptDiagEv=[];
  let previous=null, freeze=null;
  setInterval(()=>{
    const v=document.querySelector('video'),p=document.getElementById('movie_player');
    const id=p?.getVideoData?.()?.video_id, state=p?.getPlayerState?.();
    if(!v||!id||id!==window.__ptHoldId||window.__ptHold||v.paused||v.ended||v.seeking||
      (state!==1&&state!==3)||p.classList.contains('ad-showing')||
      v.currentTime<0.3||(Number.isFinite(v.duration)&&v.duration-v.currentTime<0.25)){
      previous=null;freeze=null;return;
    }
    const now=performance.now(), time=v.currentTime, loadAt=window.__ptLoadAt;
    const same=previous&&previous.id===id&&previous.v===v&&previous.loadAt===loadAt;
    const delta=same?time-previous.time:Infinity;
    if(Math.abs(delta)<0.001){
      if(!freeze){
        let ahead=0, stats='';
        for(let i=0;i<v.buffered.length;i++){
          if(v.buffered.start(i)<=time&&time<v.buffered.end(i)) ahead=v.buffered.end(i)-time;
        }
        try{const info=p.getStatsForNerds();stats=(info.codecs||'')+' '+(info.resolution||'');}catch(e){}
        freeze={since:previous.now,time,after:Math.max(0,previous.now-loadAt),ahead,ready:v.readyState,
          quality:p.getPlaybackQuality?.()||'unknown',stats};
      }
    }else{
      if(same&&delta>0&&delta<0.75&&freeze&&now-freeze.since>=120&&window.__ptDiagEv.length<50){
        const f=freeze;
        const line='freeze '+Math.round(now-f.since)+'ms at t='+f.time.toFixed(2)+'s ('+
          (f.after/1000).toFixed(2)+'s after load) buffer+'+f.ahead.toFixed(1)+'s ready='+f.ready+' q='+f.quality+' '+f.stats;
        window.__ptDiagEv.push({id,line});
      }
      freeze=null;
    }
    previous={id,v,loadAt,now,time};
  },20);})()'''
    scripts = (
        "var QUALITY_GUARD_JS = " + marker + quality_guard + marker + ";\n"
        "var DIAG_JS = " + marker + diagnostics + marker + ";\n"
    )
    return code[:start] + scripts + code[end:]


def patch_youtube_single_pin(code):
    # Keep the tiny range before loading, without reapplying it to the newly loading player.
    code = replace_once(code, """      p.loadVideoById(${JSON.stringify(videoId)});
      p.setPlaybackQualityRange&&p.setPlaybackQualityRange('tiny','tiny');return true})()`""",
        """      p.loadVideoById(${JSON.stringify(videoId)});return true})()`""")
    code = replace_once(code, "  let previous=null, freeze=null;", "  let previous=null, freeze=null, qualitySample=null;")
    return replace_once(code, """    const now=performance.now(), time=v.currentTime, loadAt=window.__ptLoadAt;
    const same=previous""",
        """    const now=performance.now(), time=v.currentTime, loadAt=window.__ptLoadAt;
    if(!qualitySample||qualitySample.id!==id||qualitySample.loadAt!==loadAt||now-qualitySample.at>=100){
      const sameLoad=qualitySample?.id===id&&qualitySample.loadAt===loadAt;
      const last=sameLoad?qualitySample.quality:null;
      const quality=p.getPlaybackQuality?.();
      if(quality&&quality!=='unknown'&&quality!==last&&window.__ptDiagEv.length<50){
        window.__ptDiagEv.push({id,line:'quality '+(last?last+' -> ':'')+quality+' at t='+
          time.toFixed(2)+'s ('+((now-loadAt)/1000).toFixed(2)+'s after load)'});
      }
      qualitySample={id,loadAt,at:now,quality:quality&&quality!=='unknown'?quality:last};
    }
    const same=previous""")


def patch_buffer_trace_main(code):
    code = replace_once(code, "var polling = false;", r'''var pageBufferTrace = null;
function tracePageBuffer(s, revision) {
  if (pageBufferTrace?.revision !== revision) pageBufferTrace = null;
  if (s.id !== expectedId || !s.mediaTrace || s.ad) return;
  const { time, ahead, ready, quality, paused, seeking, held } = s.mediaTrace;
  const waiting = s.st !== 2 && (s.waiting || s.st === 3 || s.st === -1);
  const now = Date.now();
  const previous = pageBufferTrace;
  if (!waiting && !previous) return;
  if (waiting && previous && now - previous.reportedAt < 4000) return;
  const phase = waiting ? (previous ? "ongoing" : "start") : "end";
  const since = previous?.since ?? now;
  logHiccups(expectedId, [`buffer yt-page ${phase} ${now - since}ms at t=${time.toFixed(2)}s buffer+${ahead.toFixed(2)}s ready=${ready} state=${s.st} q=${quality} paused=${paused} seeking=${seeking} held=${held}`]);
  pageBufferTrace = waiting ? { revision, since, reportedAt: now } : null;
}
var polling = false;''')
    code = replace_once(code,
        "      return {id:vd?vd.video_id:null, st:playerState, waiting,",
        r'''      let mediaTrace = null;
      if (media) {
        const time = media.currentTime;
        let ahead = 0;
        for (let i = 0; i < media.buffered.length; i++) {
          if (media.buffered.start(i) <= time && time < media.buffered.end(i)) {
            ahead = media.buffered.end(i) - time;
            break;
          }
        }
        const quality = p.getPlaybackQuality?.();
        mediaTrace = { time, ahead, ready: media.readyState,
          quality: typeof quality === 'string' && /^[a-z0-9]{1,16}$/.test(quality) ? quality : 'unknown',
          paused: media.paused, seeking: media.seeking, held: !!window.__ptHold };
      }
      return {id:vd?vd.video_id:null, st:playerState, waiting, mediaTrace,''')
    code = replace_once(code, "    if (!s) return;\n    const diagnostics",
        "    if (!s) return;\n    tracePageBuffer(s, revision);\n    const diagnostics")
    code = replace_once(code, '        if (stall.heals === 1) void heal(expectedId, s.t);\n        else if (stall.heals === 2) stalledReport = true;',
        r'''        if (stall.heals === 1) {
          logHiccups(expectedId, [`buffer yt-page reload at t=${s.t.toFixed(2)}s`]);
          void heal(expectedId, s.t);
        } else if (stall.heals === 2) {
          logHiccups(expectedId, [`buffer yt-page request-direct at t=${s.t.toFixed(2)}s`]);
          stalledReport = true;
        }''')
    return replace_once(code, '  handle("ytLoad", (id) => load(str(id, 20)));',
        r'''  handle("ytLoad", (id) => load(str(id, 20)));
  handle("bufferTrace", (source, phase, time, ahead, ready) => {
    if (!["yt-direct", "vk", "local", "other"].includes(source) ||
        !["waiting", "playing", "error"].includes(phase) ||
        ![time, ahead, ready].every(Number.isFinite)) return;
    logHiccups(null, [`buffer ${source} ${phase} at t=${time.toFixed(2)}s buffer+${ahead.toFixed(2)}s ready=${ready}`]);
  });''')


def patch_buffer_trace_renderer(code):
    code = replace_once(code, '      this.audio.addEventListener("ended",',
        '''      for (const phase of ["waiting", "playing", "error"]) {
        this.audio.addEventListener(phase, () => {
          if (this.engine !== "audio" || !this.current || !this.audio.currentSrc ||
              (phase === "waiting" && this.audio.paused)) return;
          const audio = this.audio;
          const time = audio.currentTime;
          let ahead = 0;
          for (let i = 0; i < audio.buffered.length; i++) {
            if (audio.buffered.start(i) <= time && time < audio.buffered.end(i)) {
              ahead = audio.buffered.end(i) - time;
              break;
            }
          }
          const source = { yt: "yt-direct", vk: "vk", local: "local" }[this.current.source] ?? "other";
          void api.bufferTrace(source, phase, time, ahead, audio.readyState).catch(() => {});
        });
      }
      this.audio.addEventListener("ended",''')
    return code


def patch_playback_stutter_renderer(code):
    line, = (line for line in code.splitlines(keepends=True) if 'this.audio.addEventListener("waiting",' in line)
    code = replace_once(code, line, line.replace('this.engine === "audio" &&', 'this.engine === "audio" && !this.audio.paused &&'))
    code = replace_once(code, '''    pause() {
      void api.ytCommand("pause");
      this.audio.pause();
      this.playing = false;''', '''    pause() {
      void api.ytCommand("pause");
      this.audio.pause();
      this.playing = false;
      this.buffering = false;''')
    code = replace_once(code, '      this.buffering = s.state === 3 || s.state === -1;',
        '      this.buffering = s.state !== 2 && (s.waiting === true || s.state === 3 || s.state === -1);')
    code = replace_once(code, '''        if (seq !== this.loadSeq) return;
        this.playing = true;
        void api.nowPlaying(t2);''',
        '''        if (seq !== this.loadSeq) return;
        if (this.engine === "audio") this.playing = !this.audio.paused;
        void api.nowPlaying(t2);''')
    code = replace_once(code, '''      } catch (e) {
        if (seq !== this.loadSeq) return;
        toast(errMsg(e), true);
      }
      this.render();
      markPlaying();''', '''      } catch (e) {
        if (seq !== this.loadSeq) return;
        this.buffering = false;
        toast(errMsg(e), true);
      }
      this.render();
      markPlaying();''')
    code = replace_once(code, 'this.playing, t2 && isLiked(t2), t2?.thumbnail]',
        'this.playing, this.buffering, t2 && isLiked(t2), t2?.thumbnail]')
    return replace_once(code, '          playing: this.playing,\n          liked: isLiked(t2),',
        '          playing: this.playing,\n          buffering: this.buffering,\n          liked: isLiked(t2),')


def patch_startup_main(code):
    line, = (line for line in code.splitlines(keepends=True) if line.startswith("var ACRYLIC = "))
    code = replace_once(code, line, "")
    code = replace_once(code, '''    // Windows 11 (22H2+): acrylic behind the black frame — the CSS paints it at 82 % opacity for a slight see-through.
    ...ACRYLIC ? { backgroundMaterial: "acrylic", backgroundColor: "#00000000" } : { backgroundColor: "#000000" },
    ...process.platform === "win32" ? { accentColor: "#161616" } : {},''',
        '''    backgroundColor: "#000000",
    ...process.platform === "win32" ? { backgroundMaterial: "none", accentColor: "#161616" } : {},''')
    code = replace_once(code, 'titleBarOverlay: { color: ACRYLIC ? "#00000000" : "#000000",',
        'titleBarOverlay: { color: "#000000",')
    code = replace_once(code, '''  createEngine();
  setInterval(poll, 500);''',
        '''  setInterval(poll, 500);''')
    code = replace_once(code, 'function startEngine() {\n  startEngineNow();',
        'function startEngine() {\n  if (!engine || engine.isDestroyed()) createEngine();\n  startEngineNow();')
    code = replace_once(code, 'async function login() {\n  if (!engine) return;',
        '''async function login() {
  if (!engine || engine.isDestroyed()) {
    createEngine();
    startEngineNow = () => {};
    engineReady = Promise.resolve();
  }''')
    code = replace_once(code, 'async function load(videoId) {\n',
        'async function load(videoId) {\n  if (isLoginWindow) throw new Error(t("Заверши вход в YouTube Music и попробуй ещё раз."));\n')
    code = replace_once(code, 'var EN = {', '''var EN = {
  "Заверши вход в YouTube Music и попробуй ещё раз.": "Finish signing in to YouTube Music and try again.",''')
    code = replace_once(code, '''  win.webContents.once("did-finish-load", () => {
    mark("ui");
    uiReady = true;
    if (pendingLink) setTimeout(() => (send3("openLink", pendingLink), pendingLink = null), 500);
    setTimeout(writeStartupLog, 50);
  });
  win.once("ready-to-show", () => {
    mark("shown");
    if (saved?.maximized) win?.maximize();
    if (!process.argv.includes("--hidden")) win?.show();
    setTimeout(() => {
      startEngine();
      void refreshAccountInfo().then((changed2) => changed2 && send3("accountChange"));
    }, 600);
  });
  void win.loadFile(RENDERER);''',
        '''  win.webContents.once("did-finish-load", () => mark("document"));
  win.once("ready-to-show", () => mark("paint"));
  void win.loadFile(RENDERER);
  if (!process.argv.includes("--hidden")) {
    if (saved?.maximized) win.maximize();
    win.show();
    mark("shown");
  } else if (saved?.maximized) {
    win.once("show", () => win?.maximize());
  }''')
    code = replace_once(code, '  handle("appVersion", () => import_electron15.app.getVersion());',
        '''  handle("appVersion", () => import_electron15.app.getVersion());
  handle("startupPrefs", () => {
    const { lang, volume, playMode } = getStore();
    return { lang, volume, playMode, version: import_electron15.app.getVersion() };
  });''')
    code = replace_once(code, '  import_electron15.ipcMain.on("miniToggle",',
        '''  import_electron15.ipcMain.on("uiLoaded", (e) => {
    if (!fromUi(e) || uiReady) return;
    uiReady = true;
    mark("interactive");
    if (pendingLink) {
      const link = pendingLink;
      pendingLink = null;
      send3("openLink", link);
    }
    setTimeout(writeStartupLog, 150);
    setTimeout(() => {
      if (quitting2) return;
      if (!isLoginWindow) startEngine();
      void refreshAccountInfo().then((changed2) => changed2 && send3("accountChange"));
    }, 1600);
  });
  import_electron15.ipcMain.on("miniToggle",''')
    code = replace_once(code, '''  const firstLink = process.argv.find((a) => a.startsWith("kabanmusic://"));
  if (firstLink) void openLink(firstLink);
''', "")
    code = replace_once(code, '''  init(() => send3("localChange"));
  ensureDownloads(() => all().filter((t2) => t2.downloaded).sort((a, b) => b.mtime - a.mtime));
  initYt({''', "  initYt({")
    code = replace_once(code, '''  createWindow();
  setupShell();''', '''  createWindow();
  init(() => send3("localChange"));
  ensureDownloads(() => all().filter((t2) => t2.downloaded).sort((a, b) => b.mtime - a.mtime));
  const firstLink = process.argv.find((a) => a.startsWith("kabanmusic://"));
  if (firstLink) void openLink(firstLink);
  setupShell();''')
    code = replace_once(code, '  const loggedIn2 = await isLoggedIn();\n  return {\n    google:',
        '  const [loggedIn2, vkLoggedIn] = await Promise.all([isLoggedIn(), loggedIn()]);\n  return {\n    google:')
    return replace_once(code, '    vk: { loggedIn: await loggedIn() }',
        '    vk: { loggedIn: vkLoggedIn }')


def patch_startup_renderer(code):
    code = replace_once(code, '''    const st0 = await api.status().catch(() => null);
    APP_VERSION = await api.appVersion().catch(() => "");''',
        '''    const prefs = await api.startupPrefs().catch(() => null);
    APP_VERSION = prefs?.version ?? "";''')
    code = replace_once(code, '    if (st0?.lang === "en") {', '    if (prefs?.lang === "en") {')
    code = replace_once(code, '''    void api.status().then((st) => {
      player.volume = st.volume;
      syncVolumeUi();
      player.setPlayMode(st.playMode);
    });
    player.render();''', '''    if (prefs) {
      player.volume = prefs.volume;
      player.setPlayMode(prefs.playMode);
      syncVolumeUi();
    }
    player.render();''')
    code = replace_once(code, '    window.__uiReadyAt = Math.round(performance.now());',
        '    window.__uiReadyAt = Math.round(performance.now());\n    api.uiLoaded();')
    start = code.index("  async function viewHome()")
    end = code.index("  var lastQuery", start)
    home = code[start:end]
    prefix = '      h("div", { class: "sub" }, status2?.google.loggedIn ?'
    line, = (line for line in home.splitlines(keepends=True) if line.startswith(prefix))
    message = line.removeprefix('      h("div", { class: "sub" }, ').removesuffix("),\n")
    home = replace_once(home, "    const status2 = await api.status().catch(() => null);",
        '    const subtitle = h("div", { class: "sub", hidden: true });')
    home = replace_once(home, line, "      subtitle,\n")
    home = replace_once(home, "    void api.historyList(0, 200).then((entries) => {",
        f'''    void api.status().then((status2) => {{
      if (!subtitle.isConnected) return;
      subtitle.textContent = {message};
      subtitle.hidden = false;
    }}).catch(() => {{}});
    void api.historyList(0, 200).then((entries) => {{''')
    return code[:start] + home + code[end:]


def patch_startup_preload(code):
    return replace_once(code, '  appVersion: inv("appVersion"),', '''  appVersion: inv("appVersion"),
  startupPrefs: inv("startupPrefs"),
  uiLoaded: () => import_electron.ipcRenderer.send("uiLoaded"),''')


def patch_window_shell_main(code):
    code = replace_once(code, 'var import_node_os3 = require("node:os");\n', "")
    code = replace_once(code, '''    backgroundColor: "#000000",
    ...process.platform === "win32" ? { backgroundMaterial: "none", accentColor: "#161616" } : {},
    autoHideMenuBar: true,
    // own dark title bar; Windows still draws min/max/close (and snap layouts) on top of it
    titleBarStyle: "hidden",
    titleBarOverlay: { color: "#000000", symbolColor: "#b3b3b3", height: 32 },''',
        '''    backgroundColor: "#000000",
    frame: false,
    ...process.platform === "win32" ? { backgroundMaterial: "none", accentColor: "#000000", roundedCorners: false } : {},
    autoHideMenuBar: true,''')
    code = replace_once(code, '''  win.webContents.once("did-finish-load", () => mark("document"));
  win.once("ready-to-show", () => mark("paint"));
  void win.loadFile(RENDERER);
  if (!process.argv.includes("--hidden")) {
    if (saved?.maximized) win.maximize();
    win.show();
    mark("shown");
  } else if (saved?.maximized) {
    win.once("show", () => win?.maximize());
  }
  updateThumbar();''',
        '''  mark("window-created");
  const window = win;
  const publishBounds = () => send3("windowMaximized", window.isMaximized());
  window.on("maximize", publishBounds);
  window.on("unmaximize", publishBounds);
  window.webContents.once("did-finish-load", () => mark("document"));
  window.once("ready-to-show", () => {
    mark("paint");
    if (process.argv.includes("--hidden") || window.isVisible()) return;
    window.show();
    mark("shown");
    if (uiReady) setTimeout(writeStartupLog, 150);
  });
  if (saved?.maximized) window.once("show", () => window.maximize());
  void window.loadFile(RENDERER);''')
    code = replace_once(code, '    mark("interactive");\n    if (pendingLink) {',
        '    mark("interactive");\n    send3("windowMaximized", win?.isMaximized() ?? false);\n    if (pendingLink) {')
    code = replace_once(code, '''    setTimeout(writeStartupLog, 150);
    setTimeout(() => {''', '''    setTimeout(writeStartupLog, win?.isVisible() || process.argv.includes("--hidden") ? 150 : 4000);
    setTimeout(() => {
      if (!quitting2) finishWindowsStartup();
    }, 600);
    setTimeout(() => {''')
    code = replace_once(code, '  import_electron15.ipcMain.on("uiLoaded",',
        '''  import_electron15.ipcMain.on("windowAction", (e, action) => {
    if (!fromUi(e) || !win || win.isDestroyed()) return;
    if (action === "minimize") win.minimize();
    else if (action === "toggleMaximize") win.isMaximized() ? win.unmaximize() : win.maximize();
    else if (action === "close") win.close();
  });
  import_electron15.ipcMain.on("uiLoaded",''')
    code = replace_once(code, '''  if (!import_electron15.app.isPackaged) import_electron15.app.setAsDefaultProtocolClient("kabanmusic", process.execPath, [(0, import_node_path16.join)(__dirname, "..")]);
  else import_electron15.app.setAsDefaultProtocolClient("kabanmusic");
''', "")
    code = replace_once(code, '''  import_electron15.protocol.handle("kaban-vk", (req) => serve2(req));
  initYt({''',
        '''  import_electron15.protocol.handle("kaban-vk", (req) => serve2(req));
  mark("ipc");
  createWindow();
  initYt({''')
    code = replace_once(code, '''  createWindow();
  init(() => send3("localChange"));''',
        '''  mark("youtube-session");
  init(() => send3("localChange"));''')
    code = replace_once(code, 'function writeStartupLog() {\n  try {',
        '''var startupLogWritten = false;
function writeStartupLog() {
  if (startupLogWritten) return;
  startupLogWritten = true;
  try {''')
    return replace_once(code, '''  setupShell();
  ensureStartMenuShortcut();
  applyAutostart();
});
var wasLoggedIn''',
        '''});
function finishWindowsStartup() {
  setupShell();
  updateThumbar();
  ensureStartMenuShortcut();
  applyAutostart();
  if (!import_electron15.app.isPackaged) import_electron15.app.setAsDefaultProtocolClient("kabanmusic", process.execPath, [(0, import_node_path16.join)(__dirname, "..")]);
  else import_electron15.app.setAsDefaultProtocolClient("kabanmusic");
}
var wasLoggedIn''')


def patch_native_window_startup(code):
    start = code.index("function createWindow() {")
    end = code.index("function send3(", start)
    window = code[start:end]
    window = replace_once(window, '  const saved = getStore().window;\n  win = new',
        '  const saved = getStore().window;\n  mark("before-window");\n  win = new')
    window = replace_once(window, '    icon: asset2("icon.png"),\n', "")
    window = replace_once(window,
        '    ...process.platform === "win32" ? { backgroundMaterial: "none", accentColor: "#000000", roundedCorners: false } : {},',
        '    ...process.platform === "win32" ? { thickFrame: false } : {},')
    window = replace_once(window, '  import_electron15.Menu.setApplicationMenu(null);',
        '  mark("native-window");')
    window = replace_once(window, '  mark("window-created");',
        '  mark("window-hooks");')
    code = code[:start] + window + code[end:]
    return replace_once(code, '''function finishWindowsStartup() {
  setupShell();''', '''function finishWindowsStartup() {
  import_electron15.Menu.setApplicationMenu(null);
  if (process.platform !== "darwin") win?.setIcon(asset2("icon.ico"));
  setupShell();''')


def patch_startup_diagnostics(code):
    code = replace_once(code, '  mark("before-window");\n  win = new',
        '''  import_electron15.app.once("web-contents-created", () => mark("web-contents"));
  import_electron15.app.once("browser-window-created", () => mark("browser-window"));
  const windowCpuStart = process.cpuUsage();
  mark("before-window");
  win = new''')
    code = replace_once(code, '  mark("native-window");',
        '''  mark("native-window");
  const windowCpu = process.cpuUsage(windowCpuStart);
  marks.push(`window-cpu ${Math.round((windowCpu.user + windowCpu.system) / 1e3)}`);''')
    return replace_once(code, '    const old = (0, import_node_fs14.existsSync)(f)',
        '''    const browserProcess = import_electron15.app.getAppMetrics().find((metric) => metric.pid === process.pid);
    if (browserProcess?.creationTime > 0) {
      marks.unshift(`before-js ${Math.max(0, Math.round(T0 - browserProcess.creationTime))}`);
    }
    const old = (0, import_node_fs14.existsSync)(f)''')


def patch_update_copy(code):
    code = replace_once(code, 'var import_node_path = require("node:path");',
        '''var import_node_path = require("node:path");
// The updater copies app.asar itself, not Electron's virtual files inside it.
var updateFs = require("original-fs");''')
    code = replace_once(code, '''        (0, import_node_fs.cpSync)(src, appDir, { recursive: true, force: true });
        log(`copied (attempt ${attempt})`);''',
        '''        let unchanged = 0;
        const fromBuffer = Buffer.alloc(1024 * 1024);
        const toBuffer = Buffer.alloc(fromBuffer.length);
        const fromArchive = import_node_path.join(src, "resources", "app.asar");
        const toArchive = import_node_path.join(appDir, "resources", "app.asar");
        const hasArchive = updateFs.lstatSync(fromArchive, { throwIfNoEntry: false })?.isFile();
        updateFs.cpSync(src, appDir, {
          recursive: true,
          force: true,
          filter(from, to) {
            if (hasArchive && from === fromArchive) return false;
            if (!sameUpdateFile(from, to, fromBuffer, toBuffer)) return true;
            unchanged++;
            return false;
          }
        });
        if (hasArchive) replaceUpdateArchive(fromArchive, toArchive);
        log(`copied (attempt ${attempt}, ${unchanged} files unchanged)`);''')
    return replace_once(code, 'function alive(pid) {', '''function replaceUpdateArchive(from, to) {
  const stagingDir = updateFs.mkdtempSync(import_node_path.join(import_node_path.dirname(to), ".kaban-update-"));
  const stagedArchive = import_node_path.join(stagingDir, "app.asar");
  try {
    updateFs.copyFileSync(from, stagedArchive);
    updateFs.renameSync(stagedArchive, to);
  } finally {
    updateFs.rmSync(stagedArchive, { force: true });
    updateFs.rmdirSync(stagingDir);
  }
}
// Preserve known-good runtime files when an update only changes app.asar.
function sameUpdateFile(from, to, fromBuffer, toBuffer) {
  const source = updateFs.lstatSync(from);
  if (!source.isFile()) return false;
  const target = updateFs.lstatSync(to, { throwIfNoEntry: false });
  if (!target?.isFile() || target.size !== source.size) return false;
  const fromFd = updateFs.openSync(from, "r");
  try {
    const toFd = updateFs.openSync(to, "r");
    try {
      for (let offset = 0; offset < source.size; offset += fromBuffer.length) {
        const length = Math.min(fromBuffer.length, source.size - offset);
        if (updateFs.readSync(fromFd, fromBuffer, 0, length, offset) !== length ||
            updateFs.readSync(toFd, toBuffer, 0, length, offset) !== length ||
            !fromBuffer.subarray(0, length).equals(toBuffer.subarray(0, length))) return false;
      }
      return true;
    } finally {
      updateFs.closeSync(toFd);
    }
  } finally {
    updateFs.closeSync(fromFd);
  }
}
function alive(pid) {''')


def patch_window_shell_html(code):
    return replace_once(code, '  <div class="titlebar"><img src="../assets/icon.png" alt="" /><span id="titleText">KabanMusic</span></div>',
        '''  <div class="titlebar">
    <img src="../assets/icon.png" alt="" /><span id="titleText">KabanMusic</span>
    <div class="window-controls">
      <button id="windowMinimize" title="Свернуть"><span aria-hidden="true"></span></button>
      <button id="windowMaximize" title="Развернуть"><span aria-hidden="true"></span></button>
      <button id="windowClose" title="Закрыть"><span aria-hidden="true"></span></button>
    </div>
  </div>''')


def patch_window_shell_css(code):
    code = replace_once(code, 'user-select: none; padding-right: 150px; }',
        'user-select: none; padding-right: 0; }')
    return replace_once(code, '.titlebar span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
        '''.titlebar #titleText { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.window-controls { display: flex; align-self: stretch; flex: none; -webkit-app-region: no-drag; }
.window-controls button { position: relative; width: 46px; display: grid; place-items: center; color: #b3b3b3; }
.window-controls button:hover { color: #fff; background: #262626; }
.window-controls button:focus-visible { outline: 1px solid var(--accent); outline-offset: -2px; }
.window-controls #windowClose:hover { background: #c42b1c; }
.window-controls span { width: 10px; height: 10px; display: block; }
#windowMinimize span { height: 0; border-top: 1px solid currentColor; }
#windowMaximize span { border: 1px solid currentColor; }
#windowMaximize.is-maximized span { width: 8px; height: 8px; transform: translate(-1px, 1px); box-shadow: 2px -2px #000, 3px -3px currentColor; }
#windowClose span::before, #windowClose span::after { content: ""; position: absolute; width: 12px; height: 1px; left: calc(50% - 6px); top: 50%; background: currentColor; transform: rotate(45deg); }
#windowClose span::after { transform: rotate(-45deg); }''')


def patch_typography_css(code):
    code = replace_once(code, "  --muted: #b3b3b3;", """  --muted: #b3b3b3;
  --artist-text: #c7c7c7;
  --track-meta: #969696;""")
    code = replace_once(code, "h1 { font-size: 32px; margin:",
        "h1 { font-size: 34px; line-height: 1.15; margin:")
    code = replace_once(code, "h2 { font-size: 20px; margin:",
        "h2 { font-size: 22px; line-height: 1.25; font-weight: 650; margin:")
    code = replace_once(code, """.t-title { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 600; }
.t-artist, .t-album, .t-reason { color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 13px; }
.t-reason { color: var(--dim); font-size: 12px; }
.t-dur { color: var(--muted); text-align: right; font-variant-numeric: tabular-nums; }""",
        """.t-title { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 15px; line-height: 20px; font-weight: 650; }
.t-artist, .t-album, .t-reason { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.t-artist { color: var(--artist-text); font-size: 13px; line-height: 18px; }
.t-album, .t-reason, .t-dur, .t-num { color: var(--track-meta); font-size: 12px; }
.t-dur { text-align: right; font-variant-numeric: tabular-nums; }""")
    code = replace_once(code, ".card .c-title { font-weight: 600;",
        ".card .c-title { font-size: 15px; font-weight: 650;")
    code = replace_once(code, ".np-title { font-weight: 600;",
        ".np-title { font-size: 16px; line-height: 22px; font-weight: 650;")
    return replace_once(code,
        ".np-artist { color: var(--muted); font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: flex; gap: 6px; align-items: center; }",
        """.np-artist { color: var(--artist-text); font-size: 13px; display: flex; gap: 6px; align-items: center; }
.np-artist-name { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.np-artist .badge { flex: none; }""")


def patch_window_shell_renderer(code):
    code = replace_once(code, '[badge(t2.source), t2.artist] : []',
        '[h("span", { class: "np-artist-name", title: t2.artist }, t2.artist), badge(t2.source)] : []')
    code = replace_once(code, '    "Переношу из YouTube Music…": "Importing from YouTube Music…",',
        '''    "Переношу из YouTube Music…": "Importing from YouTube Music…",
    "Свернуть": "Minimize",
    "Развернуть": "Maximize",
    "Восстановить окно": "Restore window",''')
    code = replace_once(code, '.sidebar button, .sidebar-playlist-group summary, .np button, #menu button',
        '.sidebar button, .sidebar-playlist-group summary, .np button, #menu button, .window-controls button')
    return replace_once(code, '    hydrateIcons();\n    document.querySelectorAll(".nav")',
        '''    hydrateIcons();
    $("windowMinimize").onclick = () => api.windowAction("minimize");
    $("windowMaximize").onclick = () => api.windowAction("toggleMaximize");
    $("windowClose").onclick = () => api.windowAction("close");
    api.onWindowMaximized((maximized) => {
      const button = $("windowMaximize");
      button.classList.toggle("is-maximized", maximized);
      button.title = t(maximized ? "Восстановить окно" : "Развернуть");
    });
    document.querySelectorAll(".nav")''')


def patch_window_shell_preload(code):
    return replace_once(code, '  uiLoaded: () => import_electron.ipcRenderer.send("uiLoaded"),',
        '''  uiLoaded: () => import_electron.ipcRenderer.send("uiLoaded"),
  windowAction: (action) => import_electron.ipcRenderer.send("windowAction", action),
  onWindowMaximized: (cb) => import_electron.ipcRenderer.on("windowMaximized", (_event, value) => cb(value)),''')


def split_hls(code):
    start = code.index("  // node_modules/.pnpm/hls.js@")
    end = code.index("  // src/renderer/app.ts", start)
    library = '"use strict";\n(() => {\n' + code[start:end] + "  window.KabanHls = Hls;\n})();\n"
    return code[:start] + code[end:], library


def patch_lazy_hls(code):
    code = replace_once(code, '  var api = window.kaban;',
        '''  var api = window.kaban;
  let hlsModule;
  function loadHls() {
    hlsModule ??= new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "./hls.js";
      script.onload = () => {
        if (typeof window.KabanHls === "function") resolve(window.KabanHls);
        else reject(new Error("HLS player could not be initialized"));
      };
      script.onerror = () => reject(new Error("HLS player could not be loaded"));
      document.head.append(script);
    }).catch((error) => {
      hlsModule = null;
      throw error;
    });
    return hlsModule;
  }''')
    return replace_once(code, '    playHls(url) {\n      this.hls?.destroy();',
        '''    async playHls(url) {
      const revision = this.loadSeq;
      const Hls = await loadHls();
      if (revision !== this.loadSeq) return;
      this.hls?.destroy();''')


PAIRING_DIR = ROOT / "pairing"


def patch_pairing_main(code):
    modules = ["profile_main.js", "offline_main.js", "pairing_main.js"]
    fragment = "\n".join((PAIRING_DIR / "pc" / f).read_text(encoding="utf-8") for f in modules)
    pem = (PAIRING_DIR / "pc" / "offline-public.pem").read_text(encoding="ascii")
    fragment = replace_once(fragment, '"__OFFLINE_PUBLIC_KEY__"', json.dumps(pem))
    return replace_once(code, "function registerIpc() {", fragment + "\nfunction registerIpc() {\n  registerProfile();\n  registerPhone();")


def patch_pairing_preload(code):
    return replace_once(
        code,
        '  sessionSave: (s) => import_electron.ipcRenderer.send("sessionSave", s),',
        '  sessionSave: (s) => import_electron.ipcRenderer.send("sessionSave", s),\n'
        '  pairStatus: inv("pairStatus"),\n'
        '  pairBegin: inv("pairBegin"),\n'
        '  pairUnpair: inv("pairUnpair"),\n'
        '  pairSyncNow: inv("pairSyncNow"),\n'
        '  phoneDownload: inv("phoneDownload"),\n'
        '  profileSave: inv("profileSave"),\n'
        '  profileStatus: inv("profileStatus"),\n'
        '  profileCheck: inv("profileCheck"),\n'
        '  profileErase: inv("profileErase"),\n'
        '  profileReleases: inv("profileReleases"),\n'
        '  playerStart: inv("playerStart"),\n'
        '  playlistSource: inv("playlistSource"),\n'
        '  profileExit: inv("profileExit"),\n'
        '  onProfileChanged: cb => { import_electron.ipcRenderer.on("profileChanged", (_e, info) => cb(info)); },\n'
        '  onPhoneUpdates: cb => { import_electron.ipcRenderer.on("phoneUpdates", (_e, info) => cb(info)); },',
    )


def patch_pairing_renderer(code):
    fragment = (PAIRING_DIR / "pc" / "pairing_renderer.js").read_text(encoding="utf-8")
    code = replace_once(
        code,
        "      ...planned.map(",
        "      phoneConn(s),\n      ...planned.map(",
    )
    return replace_once(code, "    function vkConn(st) {", fragment.rstrip("\n") + "\n    function vkConn(st) {")


def patch_pairing_html(code):
    return replace_once(
        code,
        '  <script src="app.js"></script>',
        '  <script src="qrcode.js"></script>\n  <script src="app.js"></script>',
    )


def add_translations(code, entries):
    translations = "".join(
        f"\n    {json.dumps(ru, ensure_ascii=False)}: {json.dumps(en)},"
        for ru, en in entries.items()
    )
    return replace_once(code, "var EN = {", "var EN = {" + translations)


def patch_discovery_main(code):
    start = code.index("async function scrobble(t2, startedAt) {")
    end = code.index("async function similar(t2) {", start)
    modules = ("scrobble_repeat_limit.js", "listenbrainz_recommendations.js")
    fragments = [(Path(__file__).parent / name).read_text(encoding="utf-8") for name in modules]
    code = code[:start] + "\n".join(fragments) + "\n" + code[end:]
    return add_translations(code, {"Похоже на {0} · ListenBrainz": "Similar to {0} · ListenBrainz"})


def patch_discovery_renderer(code):
    start = code.index("  var recsCache = null;")
    end = code.index("  var resolvedCache", start)
    code = code[:start] + r'''  async function viewForYou(force = false) {
    const title = t("\u0414\u043B\u044F \u0442\u0435\u0431\u044F");
    const body = h("div", {}, loading());
    const refresh = h("button", { class: "btn", disabled: true, onclick: () => viewForYou(true) }, icon("refresh"), t("\u041E\u0431\u043D\u043E\u0432\u0438\u0442\u044C"));
    const playAll = h("button", { class: "btn primary", disabled: true }, icon("play"), t("\u0421\u043B\u0443\u0448\u0430\u0442\u044C"));
    main().replaceChildren(
      h("div", { class: "head-row" },
        h("div", {}, h("h1", {}, title), h("div", { class: "sub" }, t("ListenBrainz · по истории и лайкам KabanMusic"))),
        h("div", { class: "actions" }, playAll, refresh)
      ),
      body
    );
    const active = () => currentView === "foryou" && body.isConnected;
    try {
      const { state, items } = await api.recommendations(force);
      if (!active()) return;
      if (!items.length) {
        const message = state === "no-history"
          ? t("Послушай несколько треков или поставь лайки, чтобы собрать первую подборку.")
          : t("ListenBrainz пока не нашёл новых треков по этим исполнителям.");
        body.replaceChildren(h("div", { class: "empty" }, message));
        return;
      }
      const tracks = items.map(({ title, artist, durationSec }) => ({ source: "meta", id: "", title, artist, durationSec }));
      body.replaceChildren(trackList(tracks, title, (_track, i) => ({ reason: items[i].reason })));
      playAll.disabled = false;
      playAll.onclick = () => player.playList(tracks, 0, title);
      void enrichCovers(tracks, body, active);
    } catch {
      if (active()) body.replaceChildren(h("div", { class: "empty" }, t("Не удалось загрузить подборку ListenBrainz. Попробуй обновить.")));
    } finally {
      refresh.disabled = false;
    }
  }
''' + code[end:]
    code = re.sub(r"^ +recsCache = null;\n", "", code, flags=re.MULTILINE)
    code = replace_once(code, "async playIndex(i, skipped = 0) {", "async playIndex(i, skipped = 0, alreadyScrobbled = false) {")
    code = replace_once(code, "    scrobbled = false;", "    scrobbled = false;\n    repeatScrobbleSent = false;")
    code = replace_once(code, "      this.scrobbled = false;",
                        "      this.scrobbled = alreadyScrobbled;\n      this.repeatScrobbleSent = alreadyScrobbled;")
    code = replace_once(code, '      if (this.repeat === "one" && this.index >= 0) {\n        void this.playIndex(this.index);',
                        '      if (this.repeat === "one" && this.index >= 0) {\n        void this.playIndex(this.index, 0, this.repeatScrobbleSent);')
    code = replace_once(code,
                        '        void api.scrobble(this.current, this.startedAt).catch((e) => console.warn("scrobble failed", e));',
                        '''        const seq = this.loadSeq;
        void api.scrobble(this.current, this.startedAt).then((sent) => {
          if (sent && seq === this.loadSeq) this.repeatScrobbleSent = true;
        }).catch((e) => console.warn("scrobble failed", e));''')
    code = replace_once(code, "        void api.nowPlaying(t2);", "        if (!alreadyScrobbled) void api.nowPlaying(t2);")
    messages = {
        r"Last.fm \u2014 \u0438\u0441\u0442\u043E\u0440\u0438\u044F \u0438 \u0440\u0435\u043A\u043E\u043C\u0435\u043D\u0434\u0430\u0446\u0438\u0438": "Last.fm · скробблинг",
        r"\u041D\u0443\u0436\u0435\u043D \u043B\u0438\u0447\u043D\u044B\u0439 API-\u043A\u043B\u044E\u0447 (\u0431\u0435\u0441\u043F\u043B\u0430\u0442\u043D\u043E, 1 \u043C\u0438\u043D\u0443\u0442\u0430): ": "Для создания нового ключа нужен Last.fm Pro. Страница ключей ",
        r"\u041D\u0435 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043D\u043E \u2014 \u043D\u0443\u0436\u043D\u043E \u0434\u043B\u044F \u0440\u0435\u043A\u043E\u043C\u0435\u043D\u0434\u0430\u0446\u0438\u0439": "Скробблинг не подключён",
    }
    for old, new in messages.items():
        code = replace_once(code, 't("' + old + '")', f't("{new}")')
    return add_translations(code, {
        "ListenBrainz · по истории и лайкам KabanMusic": "ListenBrainz · based on your KabanMusic history and likes",
        "Послушай несколько треков или поставь лайки, чтобы собрать первую подборку.": "Play or like a few tracks to get your first mix.",
        "ListenBrainz пока не нашёл новых треков по этим исполнителям.": "ListenBrainz couldn't find new tracks based on these artists yet.",
        "Не удалось загрузить подборку ListenBrainz. Попробуй обновить.": "Couldn't load the ListenBrainz mix. Try refreshing.",
        "Last.fm · скробблинг": "Last.fm · scrobbling",
        "Для создания нового ключа нужен Last.fm Pro. Страница ключей ": "Creating a new key requires Last.fm Pro. Get a key at ",
        "Скробблинг не подключён": "Scrobbling is disconnected",
    })


def fragment(name):
    return (Path(__file__).parent / name).read_text(encoding="utf-8").rstrip() + "\n"


def patch_recovery_main(code):
    # Keep the injected guard on the active video, including when YouTube has
    # left an inactive element in the page during a quality change.
    start = code.index('var PARTITION = "persist:yt";')
    end = code.index("var client = null;", start)
    yt = code[start:end]
    yt = replace_once(yt, "if (!engine || engine.webContents.isLoading() || isLoginWindow) return null;",
                      "if (!engine || engine.isDestroyed() || engine.webContents.isLoading() || isLoginWindow) return null;")
    yt = yt.replace("document.querySelector('video')",
                    "(document.querySelector('#movie_player video.html5-main-video') || document.querySelector('video'))")
    yt = replace_once(yt, "if(ad||window.__ptHold||playerState!==1||!media||media.paused||media.seeking||waiting){",
        "if(ad||window.__ptHold||![1,3].includes(playerState)||!media||media.paused||media.seeking||media.currentTime<0.3){")
    yt = replace_once(yt, "if(now-loadAt<3500||now-drift.since<750||",
                      "if((now-loadAt<3500&&media.currentTime<3.5)||now-drift.since<750||")
    yt = replace_once(yt, """    p.setPlaybackQualityRange('tiny','tiny');
    p.setPlaybackQuality?.('tiny');""",
        """    p.setPlaybackQualityRange('tiny','tiny');""")
    yt = replace_once(yt, "var stall = { t: -1, since: 0, heals: 0 };\nvar stalledReport = false;",
                      fragment("youtube_recovery.js") + "var stall = newPageWatch();")
    yt = replace_once(yt, "  stall = { t: -1, since: 0, heals: 0 };\n  stalledReport = false;",
                      "  stall = newPageWatch();")
    yt = replace_once(yt, '  wantsPageAudio = cmd === "play";',
                      '  stall = newPageWatch(stall.position);\n  wantsPageAudio = cmd === "play";')
    yt = replace_once(yt, "async function seek(seconds) {", """async function seek(seconds) {
  stall = newPageWatch();
  return seekOnPage(seconds);
}
async function seekOnPage(seconds) {""")
    a = yt.index("async function heal(videoId, at)")
    b = yt.index("var pageBufferTrace", a)
    heal = yt[a:b].replace("heal(videoId, at)", "heal(videoId, at, watch)")
    # A navigation promise may resolve while the WebContents is still loading.
    # exec() silently skips the script then. Pin and seek in the same successful call.
    heal = heal[:heal.index("  await exec(VOLUME_JS());")] + heal[heal.index("  for (let i2 = 0;"):]
    heal = replace_once(heal, "        p.seekTo(${at},true);p.playVideo();return true",
        """        if(!p.seekTo||!p.playVideo)return false;
        ${VOLUME_JS()};
        ${HOLD_JS(videoId, true)};
        p.seekTo(${at},true);p.playVideo();return true""")
    heal = replace_once(heal, "    if (ok) break;", """    if (ok) {
      if (at > 3) watch.resetSince = Date.now();
      break;
    }""")
    heal = heal.replace("revision !== playbackRevision || !wantsPageAudio",
                        "revision !== playbackRevision || watch !== stall || !wantsPageAudio")
    yt = yt[:a] + heal + yt[b:]
    yt = replace_once(yt, """    await exec(VOLUME_JS());
    if (revision !== playbackRevision) return;
    await exec(HOLD_JS(videoId, true));""",
        """    for (let attempt = 0; attempt < 20; attempt++) {
      if (revision !== playbackRevision || !wantsPageAudio) return;
      const pinned = await exec(`(()=>{
        const p=${PLAYER};
        if(!p?.setPlaybackQualityRange)return false;
        ${VOLUME_JS()};
        ${HOLD_JS(videoId, true)};
        return true;
      })()`);
      if (pinned) break;
      await new Promise(resolve => setTimeout(resolve, 300));
    }""")
    yt = replace_once(yt, "  if (polling || !expectedId) return;", "  if (polling || !expectedId || stall.healing) return;")
    yt = replace_once(yt, "  const ready = engineReady;", "  const ready = engineReady;\n  const watch = stall;")
    yt = replace_once(yt, "    if (revision !== playbackRevision || ready !== engineReady || !wantsPageAudio) return;",
                      "    if (revision !== playbackRevision || watch !== stall || ready !== engineReady || !wantsPageAudio) return;")
    yt = replace_once(yt, "waiting, mediaTrace, t:p.getCurrentTime()",
                      "waiting, mediaTrace, loginRequired:ps?.status==='LOGIN_REQUIRED'&&(!pr.videoDetails?.videoId||pr.videoDetails.videoId===vd?.video_id), t:p.getCurrentTime()")
    yt = replace_once(yt, """    mutePage(!s || s.id !== expectedId || s.ad === true);
    if (!s) return;
    tracePageBuffer(s, revision);""", """    if (!s) {
      mutePage(true);
      return;
    }
    watchPageProgress(s, Date.now());
    mutePage(s.id !== expectedId || s.ad === true || !!s.restoring || watch.healing);
    if (s.needsLogin || s.cannotResume) {
      await command("pause");
      if (revision === playbackRevision && !wantsPageAudio) {
        onStateCb({ videoId: expectedId, state: 2, needsLogin: !!s.needsLogin,
          cannotResume: !!s.cannotResume, time: s.t || 0, duration: s.d || 0 });
      }
      return;
    }
    tracePageBuffer(s, revision);""")
    a = yt.index("    if ((state === 3 || state === -1) && !s.ad")
    b = yt.index("    onStateCb({", a)
    yt = yt[:a] + yt[b:]
    yt = replace_once(yt, "      ...stalledReport ? { stalled: true } : {}", "      prepareDirect: !!s.prepareDirect")
    yt = replace_once(yt, "    stalledReport = false;\n", "")
    code = code[:start] + yt + code[end:]
    code = replace_once(code, '  handle("directUrl", async (t2) => streamUrl(track2(t2), { cookies: await cookiesNetscape(), proxy: proxyForTools() }));',
        '''  const directRequests = new Map();
  handle("directUrl", (value) => {
    const track = track2(value);
    if (!directRequests.has(track.id)) {
      const request = cookiesNetscape()
        .then(cookies => streamUrl(track, { cookies, proxy: proxyForTools() }))
        .finally(() => directRequests.delete(track.id));
      directRequests.set(track.id, request);
    }
    return directRequests.get(track.id);
  });''')
    a = code.index("async function streamUrl(t2, opts)")
    b = code.index("// src/main/playlists.ts", a)
    stream = replace_once(code[a:b], 'windowsHide: true });', 'windowsHide: true, timeout: 25000 });')
    stream = replace_once(stream, 'p.on("exit",', 'p.on("close",')
    return code[:a] + stream + code[b:]


def patch_recovery_renderer(code):
    code = replace_once(code, "  var Player = class {",
                        fragment("direct_recovery.js") + """  var Player = class {
    recovery = null;
    userPaused = false;
    cancelRecovery() {
      this.recovery?.abort();
      this.recovery = null;
    }""")
    code = replace_once(code, '        if (this.engine !== "audio" || !this.audio.src) return;',
                        '        if (this.engine !== "audio" || this.recovery || this.directStart === this.loadSeq || !this.audio.src) return;')
    code = replace_once(code, '      this.stopEngines();\n      this.current = t2;',
                        '      this.stopEngines();\n      this.userPaused = false;\n      this.current = t2;')
    code = replace_once(code, "    stopEngines() {\n", "    stopEngines() {\n      this.cancelRecovery();\n")
    code = replace_once(code, '    pause() {\n      void api.ytCommand("pause");',
                        '    pause() {\n      this.userPaused = true;\n      this.cancelRecovery();\n      void api.ytCommand("pause");')
    code = replace_once(code, "    play() {\n      if (!this.current) return;",
                        "    play() {\n      if (!this.current) return;\n      this.userPaused = false;")
    code = replace_once(code, "    seek(sec) {\n      if (!this.current) return;",
                        "    seek(sec) {\n      if (!this.current) return;\n      if (this.isYt) this.cancelRecovery();")
    code = replace_once(code, "      if (at > 0) this.audio.currentTime = at;\n      await this.audio.play();",
                        "      if (at > 0) this.audio.currentTime = at;\n      if (!this.userPaused) await this.audio.play();")
    code = replace_once(code, """            await this.playDirect(t2);
          } catch (e) {
            if (seq !== this.loadSeq) return;""",
        """            this.directStart = seq;
            await this.playDirect(t2);
          } catch (e) {
            if (seq !== this.loadSeq) return;
            if (this.userPaused) {
              this.restored = this.time;
              return;
            }
            this.directIds.delete(t2.id);""")
    code = replace_once(code, """            this.applyVolume();
          }
        } else if (t2.source === "yt")""",
        """            this.applyVolume();
          } finally {
            if (this.directStart === seq) this.directStart = null;
          }
        } else if (t2.source === "yt")""")
    a = code.index("    /** The page player stalled twice")
    code = code[:a] + code[code.index("    setPlayMode(m) {", a):]
    code = replace_once(code, '''      if (s.error) return void this.replaceUnplayable(s.error);
      if (s.stalled) return void this.switchToDirect();''',
        '''      if (this.userPaused) return;
      if (!s.waiting || s.error || s.ad || s.state === 2 || s.state === 0) this.cancelRecovery();
      if (s.needsLogin || s.cannotResume) {
        this.playing = this.buffering = false;
        this.restored = s.time || this.time;
        this.render();
        toast(s.needsLogin ? t("YouTube Music просит войти в аккаунт. Открой Настройки → Подключения.")
          : t("Не удалось восстановить позицию. Нажми «Воспроизвести», чтобы повторить."), true);
        return;
      }
      if (s.error) return void this.replaceUnplayable(s.error);''')
    code = replace_once(code, "      this.tick(s.time, s.duration, s.state === 1);",
        """      this.tick(s.time, s.duration, s.state === 1 && !s.waiting);
      if (s.prepareDirect && this.buffering) void recoverDirect(this, s.time);""")
    return code


def patch_stable_main(code):
    code = patch_recovery_main(code)
    code = replace_once(code, "var DISCOVERY_DAY = ", fragment("listenbrainz_account.js") + "var DISCOVERY_DAY = ")
    code = replace_once(code, "    lastfm: status(),", "    lastfm: status(),\n    listenBrainz: listenBrainzStatus(),")
    code = replace_once(code, "function registerIpc() {", "function registerIpc() {\n  registerListenBrainz();")
    code = replace_once(code, '  handle("updateCheck", () => check());\n  handle("updateInstall", () => install2((pct, stage) => send3("updateProgress", { pct, stage })));',
                        '  handle("updateCheck", checkForRelease);\n  handle("updateInstall", installRelease);')
    code = replace_once(code, '    mark("interactive");', '    mark("interactive");\n    startUpdateChecks();')
    start = code.index("async function latestFromSite(r)")
    end = code.index("var psQuote2 =", start)
    checks = code[start:end].replace('{ method: "HEAD" }',
                      '{ method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(12000) }')
    checks = replace_once(checks, '    headers: { Accept: "application/vnd.github+json"',
                          '    cache: "no-store", signal: AbortSignal.timeout(12000),\n    headers: { Accept: "application/vnd.github+json"')
    checks = replace_once(checks, '    asset = found;', '    asset = newer(found.version, current) ? found : null;')
    code = code[:start] + fragment("update_scheduler.js") + checks + code[end:]
    return add_translations(code, {
        "Из твоего профиля ListenBrainz": "From your ListenBrainz profile",
        "Обнови токен ListenBrainz в настройках подключений.": "Update your ListenBrainz token in Connections.",
    })


def patch_stable_preload(code):
    return replace_once(code, '  updateCheck: inv("updateCheck"),', '''  updateCheck: inv("updateCheck"),
  onUpdateChecked: (cb) => {
    import_electron.ipcRenderer.on("updateChecked", (_event, info) => cb(info));
  },
  listenBrainzConnect: inv("listenBrainzConnect"),
  listenBrainzDisconnect: inv("listenBrainzDisconnect"),
  listenBrainzSubmit: inv("listenBrainzSubmit"),
  listenBrainzListen: inv("listenBrainzListen"),''')


def patch_update_renderer(code):
    a = code.index("    updBtn.onclick = async () => {")
    b = code.index("    updInstall.onclick = async () => {", a)
    code = code[:a] + '''    updStatus.id = "updateStatus";
    updInstall.id = "installRelease";
    updBtn.onclick = async () => {
      updBtn.disabled = true;
      updInstall.hidden = true;
      updStatus.replaceChildren(loading(t("Проверяю…")));
      try {
        showReleaseResult(await api.updateCheck(), false);
      } catch (error) {
        updStatus.textContent = errMsg(error);
      } finally {
        if (!updInstall.disabled) updBtn.disabled = false;
      }
    };
''' + code[b:]
    a = code.index("    api.onUpdateProgress((p) => {")
    b = code.index("      updStatus,", a)
    code = code[:a] + '''    const updates = h(
      "div",
      { class: "panel" },
      h("p", {}, t("Проверяем обновления при запуске и каждые два часа, пока плеер открыт. Чтобы установить новую версию, нажми «Обновить».")),
''' + code[b:]
    a = code.index("    if (updateAvailable) updBtn.click();")
    b = code.index("    const sections = [", a)
    code = code[:a] + '''    const about = h(
      "div", { class: "panel" },
      h("p", {}, t("KabanMusic {0} · YouTube Music, VK Музыка и локальные файлы.", APP_VERSION)),
      h("p", {}, t("Управлять подключениями и отправкой прослушиваний можно в разделе «Подключения»."))
    );
''' + code[b:]
    code = replace_once(code, '    const wrap = $("mainWrap");\n    const onScroll = () => {',
                        '    if (lastUpdateResult) showReleaseResult(lastUpdateResult, false);\n    const wrap = $("mainWrap");\n    const onScroll = () => {')
    a = code.index("  var updateAvailable = false;")
    b = code.index("  async function renderZapret(", a)
    code = code[:a] + fragment("update_renderer.js") + code[b:]
    a = code.index("    api.uiLoaded();\n    setTimeout(async () => {")
    b = code.index("  }\n  void init();", a)
    return code[:a] + "    initUpdateNotifications();\n    api.uiLoaded();\n" + code[b:]


def patch_stable_renderer(code):
    code = patch_update_renderer(patch_recovery_renderer(code))
    labels = {
        "Рекомендации по истории Last.fm": "Рекомендации ListenBrainz",
        "Твои лайки в KabanMusic — отдельно от YouTube, для любых источников. Если подключён Last.fm, лайк ставит там ♥, и рекомендации учитывают его.":
            "«Для тебя» учитывает лайки в KabanMusic из всех источников. Если подключён Last.fm, лайки отправляются и туда.",
    }
    for old, new in labels.items():
        escaped = "".join(f"\\u{ord(c):04X}" if ord(c) > 127 else c for c in old)
        code = replace_once(code, f't("{escaped}")', f't("{new}")')
    code = replace_once(code, '  async function viewSettings() {',
                        fragment("listenbrainz_settings.js") + '  async function viewSettings() {')
    planned, = (line for line in code.splitlines(keepends=True) if '["ListenBrainz", "lb",' in line)
    code = replace_once(code, planned, "")
    code = replace_once(code, '      conn(\n        "Last.fm",',
                        '      listenBrainzConnection(s.listenBrainz, conn, logo),\n      conn(\n        "Last.fm",')
    code = replace_once(code, "    repeatScrobbleSent = false;", "    repeatScrobbleSent = false;\n    listenBrainzSent = false;")
    code = replace_once(code, "      this.scrobbled = alreadyScrobbled;",
                        "      this.listenBrainzSent = false;\n      this.scrobbled = alreadyScrobbled;")
    code = replace_once(code, '      if (!this.scrobbled && this.current && this.duration > 30 && this.listened >= Math.min(240, this.duration / 2)) {',
        '''      const counted = this.current && this.duration > 30 && this.listened >= Math.min(240, this.duration / 2);
      if (counted && !this.listenBrainzSent) {
        this.listenBrainzSent = true;
        void api.listenBrainzListen(this.current, this.startedAt).catch(() => {});
      }
      if (counted && !this.scrobbled) {''')
    a = code.index("  async function viewForYou(force = false) {")
    b = code.index("  var resolvedCache", a)
    view = code[a:b]
    view = replace_once(view, '    main().replaceChildren(',
        '''    const subtitle = h("div", { class: "sub" }, t("ListenBrainz · по истории и лайкам KabanMusic"));
    const settings = h("button", { class: "btn", onclick: openListenBrainzSettings }, "ListenBrainz");
    main().replaceChildren(''')
    view = replace_once(view, 'h("h1", {}, title), h("div", { class: "sub" }, t("ListenBrainz · по истории и лайкам KabanMusic"))',
                        'h("h1", {}, title), subtitle')
    view = replace_once(view, 'h("div", { class: "actions" }, playAll, refresh)',
                        'h("div", { class: "actions", style: "flex-wrap:wrap" }, playAll, refresh, settings)')
    view = replace_once(view, '''      const { state, items } = await api.recommendations(force);
      if (!active()) return;''',
        '''      const result = await api.recommendations(force);
      if (!active()) return;
      const { state, items } = result;
      if (result.personalCount && result.savedProfile) subtitle.textContent = t("Сохранённая подборка ListenBrainz");
      else if (result.personalCount) subtitle.textContent = t("Персональная подборка ListenBrainz");
      else if (result.profileUnavailable) subtitle.textContent = t("Профиль ListenBrainz временно недоступен. Используем историю KabanMusic.");
      else if (result.hasRemoteHistory) subtitle.textContent = t("По истории ListenBrainz и KabanMusic");
      else if (result.connected) subtitle.textContent = t("В новом профиле пока мало данных. Используем историю KabanMusic.");''')
    code = code[:a] + view + code[b:]
    return add_translations(code, {
        "Обнови токен": "Refresh your token",
        "Рекомендации ListenBrainz": "ListenBrainz recommendations",
        "«Для тебя» учитывает лайки в KabanMusic из всех источников. Если подключён Last.fm, лайки отправляются и туда.":
            "For You uses your KabanMusic likes from all sources. Likes also go to Last.fm if connected.",
        "Персональные рекомендации и скробблинг": "Personal recommendations and scrobbling",
        "Отправлять новые прослушивания в публичный профиль ListenBrainz": "Send new listens to my public ListenBrainz profile",
        "«Для тебя» учитывает профиль ListenBrainz, историю и лайки KabanMusic.": "For You uses your ListenBrainz profile, KabanMusic history and likes.",
        "Не удалось сохранить настройки.": "Could not save settings.",
        "Последнее прослушивание отправлено.": "Last listen submitted.",
        "Последнее прослушивание отправить не удалось.": "Could not submit the last listen.",
        "Открыть настройки ListenBrainz": "Open ListenBrainz settings",
        " и скопировать User Token. Вставь его в поле ниже.": " and copy your User Token. Paste it below.",
        "Токен ListenBrainz": "ListenBrainz token",
        "Вставь User Token из настроек ListenBrainz.": "Paste your User Token from ListenBrainz settings.",
        "Токен не подошёл. Скопируй User Token ещё раз.": "Invalid token. Copy your User Token again.",
        "Windows не смогла защитить токен. Подключение отменено.": "Windows could not protect the token. Connection cancelled.",
        "ListenBrainz недоступен. Попробуй ещё раз позже.": "ListenBrainz is unavailable. Try again later.",
        "Персональная подборка ListenBrainz": "Your personal ListenBrainz mix",
        "Сохранённая подборка ListenBrainz": "Saved ListenBrainz mix",
        "Профиль ListenBrainz временно недоступен. Используем историю KabanMusic.": "Your ListenBrainz profile is unavailable. Using KabanMusic history.",
        "По истории ListenBrainz и KabanMusic": "Based on ListenBrainz and KabanMusic history",
        "В новом профиле пока мало данных. Используем историю KabanMusic.": "Not enough profile data yet. Using KabanMusic history.",
        "Продолжаю через прямой аудиопоток.": "Continuing via the direct audio stream.",
        "Не удалось восстановить позицию. Нажми «Воспроизвести», чтобы повторить.": "Could not restore your position. Press Play to try again.",
        "YouTube Music просит войти в аккаунт. Открой Настройки → Подключения.": "YouTube Music requires sign-in. Open Settings → Connections.",
        "Проверяем обновления при запуске и каждые два часа, пока плеер открыт. Чтобы установить новую версию, нажми «Обновить».": "KabanMusic checks for updates at startup and every two hours while running. Click Update to install a new version.",
        "KabanMusic {0} · YouTube Music, VK Музыка и локальные файлы.": "KabanMusic {0} · YouTube Music, VK Music and local files.",
        "Управлять подключениями и отправкой прослушиваний можно в разделе «Подключения».": "Manage accounts and listen sharing in Connections.",
    })


def patch_connected_main(code):
    code = add_translations(code, json.loads((PAIRING_DIR / "pc" / "en.json").read_text(encoding="utf-8")))
    # Only correct a buffering flag when the media clock is demonstrably advancing.
    code = replace_once(code, '  let previous=null, freeze=null, qualitySample=null;',
                        fragment("page_motion.js") + """  let previous=null, freeze=null, qualitySample=null;
  window.__ptIsMoving=(media,id,at)=>clockIsMoving(previous,media,id,at,performance.now());""")
    code = replace_once(code, '    previous={id,v,loadAt,now,time};',
                        '    previous={id,v,loadAt,now,time,samples:sampleMotion(same?previous:null,now,time)};')
    code = replace_once(code, '        mediaTrace = { time, ahead, ready: media.readyState,',
        '''        mediaTrace = { time, ahead, ready: media.readyState,
          moving:playerState===3 && window.__ptIsMoving?.(media,vd?.video_id,window.__ptLoadAt)===true,''')
    code = replace_once(code, '    watchPageProgress(s, Date.now());',
        '''    const trace = s.mediaTrace;
    if (s.id === expectedId && s.st === 3 && !s.ad && !s.err && !s.waiting && trace?.moving &&
        trace.ready >= 3 && trace.ahead >= 1 && !trace.paused && !trace.seeking && !trace.held) {
      s.st = 1;
      s.t = trace.time;
    }
    watchPageProgress(s, Date.now());''')
    code = replace_once(code, 'return { lang, volume, playMode, version: import_electron15.app.getVersion() };',
                        'return { lang, volume, playMode, version: import_electron15.app.getVersion(), profile: profileInfo() };')
    code = replace_once(code, '    return fn(...args);\n  });\n}',
        '''    if (profileDenied() && !["profileStatus","profileSave","profileCheck","profileErase","profileReleases","profileExit",
          "startupPrefs","updateCheck","updateInstall","cancelSearch","bufferTrace"].includes(channel) &&
        !(channel === "ytCommand" && ["pause","stop"].includes(args[0]))) throw new Error(t("Доступ ограничен"));
    if (localOnly) {
      if (["nowPlaying","scrobble","listenBrainzListen"].includes(channel)) return false;
      if (!localIpc(channel,args)) throw new Error(t("В автономном режиме доступна только музыка на компьютере."));
    }
    if (channel === "updateInstall" && requiredVersion && (!asset || newer(requiredVersion,asset.version)))
      throw new Error(t("Нужная версия пока недоступна. Попробуй ещё раз."));
    return fn(...args);
  });
}''')
    code = patch_access_main(code)
    start = code.index("async function search(query) {")
    end = code.index("  const out = [];", start)
    code = code[:start] + "function mergeMusicSearch(all2, songs, videos) {\n" + code[end:]
    code = replace_once(code, "fetch: ((input, init2) => ytSession.fetch(input, init2)),", "fetch: musicFetch,")
    code = replace_once(code, '  client = await IT.create({', '''  if (openingMusic?.identity === identity) return openingMusic.promise;
  const pending = { identity };
  openingMusic = pending;
  pending.promise = searchDeadline(async () => {
  const result = await IT.create({''')
    code = replace_once(code, '''  clientCookie = identity;
  return client;
}''', '''  if (openingMusic === pending) { clientCookie = identity; client = result; }
  return result;
  }, 6500).finally(() => { if (openingMusic === pending) openingMusic = null; });
  return pending.promise;
}
var openingMusic = null;''')
    code = replace_once(code, '''  const res = await sess().fetch(`https://api.vk.com/method/${method}?v=${API_V}&client_id=${WEB_APP}`, {''',
        '''  const scopedRequest = method === "audio.search" || method === "audio.getPlaylists";
  const lookupSignal = scopedRequest ? searchScope.getStore() : null;
  lookupSignal?.throwIfAborted();
  const res = await sess().fetch(`https://api.vk.com/method/${method}?v=${API_V}&client_id=${WEB_APP}`, {
    ...(scopedRequest ? { signal: lookupSignal || AbortSignal.timeout(8000) } : {}),''')
    code = replace_once(code, 'const res = await sess().fetch(`https://login.${host}/?act=web_token`, {',
        'const res = await sess().fetch(`https://login.${host}/?act=web_token`, {\n      signal: AbortSignal.timeout(7000),')
    start = code.index("async function searchAll(query)")
    end = code.index("async function resolveAny(", start)
    code = code[:start] + fragment("search_main.js") + code[end:]
    code = replace_once(code, '''    if (!s.resolve || !await s.enabled()) continue;
    const r = await s.resolve(wanted, exclude).catch(() => null);''',
        '''    if (!s.resolve) continue;
    const r = await searchDeadline(async signal => {
      if (!await s.enabled() || signal.aborted) return null;
      return s.resolve(wanted, exclude);
    }, SEARCH_LIMIT).catch(() => null);''')
    start = code.index("  const active = [];",code.index("async function candidates(wanted, query)"))
    end = code.index("  const prio =", start)
    code = code[:start] + '''  const lists2 = await Promise.all(sources.map(s => searchDeadline(async signal => {
    if (!await s.enabled() || signal.aborted) return [];
    return s.search(q);
  }, SEARCH_LIMIT).catch(() => [])));
''' + code[end:]
    code = replace_once(code, '  handle("search", (q) => searchAll(str(q)));',
        '''  handle("search", (q, id, at) => searchAll(str(q), Number(id), Number(at)));
  handle("serverSearch", (q, id, at) => searchViaServer(str(q,200), Number(id), Number(at)));
  handle("cancelSearch", id => { if (currentSearch?.queryId === id) currentSearch.abort(); });''')
    return patch_playlist_sources_main(code)


def patch_access_main(code):
    # The first window only needs settings, access checks and the existing updater.
    # Start media sessions, folder watchers and Discord after admission.
    code = replace_once(code, '  init(() => send3("localChange"));\n  ensureDownloads(() => all().filter((t2) => t2.downloaded).sort((a, b) => b.mtime - a.mtime));', '')
    code = replace_once(code, '  createWindow();\n  initYt({', '''  protectOfflineMedia();
  createWindow();
});
let playerStarted = false;
function startPlayerServices() {
  if (profileDenied()) return;
  if (!localPlayerStarted) {
    localPlayerStarted=true;
    init(() => send3("localChange"));
    ensureDownloads(() => all().filter((t2) => t2.downloaded).sort((a, b) => b.mtime - a.mtime));
  }
  if (playerStarted || localOnly) return;
  playerStarted = true;
  initYt({''')
    code = replace_once(code, '''  if (firstLink) void openLink(firstLink);
});
function finishWindowsStartup()''', '''  if (firstLink || pendingPlayerUrl) void openLink(pendingPlayerUrl || firstLink);
  pendingPlayerUrl = null;
}
function finishWindowsStartup()''')
    code = replace_once(code, 'async function openLink(url) {', '''var pendingPlayerUrl = null;
async function openLink(url) {
  if (localOnly) return;
  if (!playerStarted) { pendingPlayerUrl = url; return; }
  if (networkDenied()) return;''')
    code = replace_once(code, '  if (uiReady) send3("openLink", l);',
                         '  if (networkDenied()) return;\n  if (uiReady) send3("openLink", l);')
    code = replace_once(code, '  handle("startupPrefs", () => {', '''  handle("playerStart", startPlayerServices);
  handle("startupPrefs", () => {''')
    code = replace_once(code,'    if (!fromUi(e) || uiReady) return;', '    if (!fromUi(e) || uiReady || profileDenied()) return;')
    code = replace_once(code,'      if (!isLoginWindow) startEngine();', '      if (networkDenied()) return;\n      if (!isLoginWindow) startEngine();')
    code = replace_once(code,'    if (pendingLink) {','    if (pendingLink && !networkDenied()) {')
    code = replace_once(code,'function startEngine() {','function startEngine() {\n  if (networkDenied()) return;')
    code = replace_once(code,'function updateDiscord() {','function updateDiscord() {\n  if (networkDenied()) return;')
    code = replace_once(code,'    onAccountChange: () => {\n      send3("accountChange");',
                        '    onAccountChange: () => {\n      send3("accountChange");\n      if (networkDenied()) return;')
    code = replace_once(code,'  handle("localTracks", () => all());','  handle("localTracks", () => all());\n  handle("offlineLibrary", offlineLibrary);')
    code = replace_once(code,'    void love(tr, on);','    if (!localOnly) void love(tr, on);')
    code = replace_once(code,'    if (on) void love(tr, false);','    if (on && !localOnly) void love(tr, false);')
    code = replace_once(code,'    if (!fromUi(e)) return;\n    try {\n      const queue = trackList(s?.queue).slice(0, 1e3);',
                        '''    if (!fromUi(e) || profileDenied()) return;
    try {
      const queue = trackList(s?.queue).slice(0, 1e3);
      if (localOnly && queue.some(item=>item.source!=="local")) return;''')
    code = replace_once(code,'      const f = (0, import_node_path16.join)(import_electron15.app.getPath("userData"), "session.json");',
                        '''      const f = (0, import_node_path16.join)(import_electron15.app.getPath("userData"), localOnly ? "session-local.json" : "session.json");''')
    code = replace_once(code,'      const d = JSON.parse((0, import_node_fs14.readFileSync)((0, import_node_path16.join)(import_electron15.app.getPath("userData"), "session.json"), "utf8"));',
                        '''      const base = import_electron15.app.getPath("userData");
      const offline = import_node_path16.join(base, "session-local.json");
      const f = localOnly && import_node_fs14.existsSync(offline) ? offline : import_node_path16.join(base, "session.json");
      const d = JSON.parse(import_node_fs14.readFileSync(f, "utf8"));''')
    code = replace_once(code,'      const queue = d.queue.map((t2) => t2.source === "local" ? track(t2.id) : t2).filter((t2) => !!t2);',
                        '''      if (localOnly) return localSession(d);
      const queue = d.queue.map((t2) => t2.source === "local" ? track(t2.id) : t2).filter((t2) => !!t2);''')
    for protocol, handler in (("kaban-local", "serve"), ("kaban-vk", "serve2")):
        old = f'protocol.handle("{protocol}", (req) => {handler}(req))'
        deny = "profileDenied" if protocol == "kaban-local" else "networkDenied"
        code = replace_once(code, old, f'protocol.handle("{protocol}", (req) => {deny}() ? new Response(null, {{status:403}}) : {handler}(req))')
    code = replace_once(code,'function toggleMini(show) {','''function toggleMini(show) {
  if (profileDenied() && show !== false) return showMain();''')
    code = replace_once(code,'function toggleTrayPanel(show) {','''function toggleTrayPanel(show) {
  if (profileDenied()) return showMain();''')
    code = replace_once(code,'function mediaKey(k) {','function mediaKey(k) {\n  if (profileDenied()) return;')
    code = replace_once(code,'    if (!fromMini(e)) return;\n    if (cmd === "like")',
                         '    if (!fromMini(e) || profileDenied()) return;\n    if (cmd === "like")')
    return code


def patch_playlist_sources_main(code):
    start = code.index("function load6() {")
    end = code.index("function save3() {", start)
    code = code[:start] + fragment("playlists_main.js") + "function load6() { return readPlaylistStore(); }\n" + code[end:]
    code = replace_once(code, '  handle("myPlaylists", () => list3());',
        '''  handle("myPlaylists", () => playlistSource("mine"));
  handle("playlistSource", source => playlistSource(source));''')
    code = replace_once(code, '  handle("playlists", () => playlists());', '  handle("playlists", async () => (await playlistSource("yt")) || []);')
    code = replace_once(code, '  handle("vkPlaylists", () => playlists2());', '  handle("vkPlaylists", async () => (await playlistSource("vk")) || []);')
    code = replace_once(code, '  ensureDownloads(() => all().filter((t2) => t2.downloaded).sort((a, b) => b.mtime - a.mtime));',
        '''  try { ensureDownloadList(); } catch { playlistTrace("mine","initial-read-failed",Date.now()); }''')
    code = replace_once(code, '    send3("accountChange");\n    return b.name;', '    send3("accountChange","vk");\n    return b.name;')
    code = replace_once(code, '    await logout2();\n    send3("accountChange");', '    await logout2();\n    send3("accountChange","vk");')
    code = replace_once(code, '    onAccountChange: () => {\n      send3("accountChange");', '    onAccountChange: () => {\n      send3("accountChange","yt");')
    return code


def patch_playlist_sources_renderer(code):
    code = replace_once(code,"  var sidebarPlaylistLoad = 0;\n","")
    start = code.index("  async function loadSidebarPlaylists()")
    end = code.index("    const scroll = root.scrollTop;",start)
    code = code[:start] + fragment("playlists_renderer.js") + code[end:]
    code = replace_once(code,"    root.replaceChildren(...(groups.length ? groups :",'''    playlistNotices(groups);
    root.replaceChildren(...(groups.length ? groups :''')
    code = replace_once(code, '''    api.onAccountChange(() => {
      void loadSidebarPlaylists();''','''    api.onAccountChange(source => {
      resetPlaylistAccount(source);
      void loadSidebarPlaylists();''')
    code = replace_once(code,"  function myPlaylistsChanged(id) {\n    void loadSidebarPlaylists();",
                         '  function myPlaylistsChanged(id) {\n    void loadSidebarPlaylists("mine");')
    code = replace_once(code,"  async function addToPlaylist(e, t2) {",
                         "  async function addToPlaylist(e, t2, refreshed = false) {")
    code = replace_once(code,'''    const mine = (await api.myPlaylists().catch(() => [])).filter((p) => !p.system);
    if (ytPlaylistsCache === null && (await api.status()).google.loggedIn) ytPlaylistsCache = await api.playlists().catch(() => null);''',
        '''    const mine = (await api.myPlaylists().catch(() => sidebarSources.mine.value || [])).filter((p) => !p.system);
    const ytPending = !refreshed && tracks.length === 1 && !ytPlaylistsCache &&
      (!sidebarSources.yt.done || sidebarSources.yt.error || sidebarSources.yt.loading) ? refreshPlaylistSource("yt") : null;''')
    code = replace_once(code,'''    openMenu(e.clientX, e.clientY, items);
  }
  function askText''','''    if (one && !ytPlaylistsCache && sidebarSources.yt.error)
      items.push(null,[t("Повторить загрузку плейлистов YouTube"),()=>void addToPlaylist(e,t2)]);
    openMenu(e.clientX,e.clientY,items);
    if (ytPending) {
      const menu=$("menu"), first=menu.firstElementChild;
      void ytPending.then(()=>{
        if (!menu.hidden && menu.firstElementChild===first && myProfile.phase==="ready" &&
            (ytPlaylistsCache || sidebarSources.yt.error)) void addToPlaylist(e,t2,true);
      });
    }
  }
  function askText''')
    code = replace_once(code,'          ytPlaylistsCache = null;\n          void loadSidebarPlaylists();',
                         '          resetPlaylistAccount("yt");\n          void loadSidebarPlaylists("yt");')
    code = replace_once(code,'''    const status = await api.status();
    const results = await Promise.allSettled([
      status.google?.loggedIn ? api.playlists() : [],
      status.vk?.loggedIn ? api.vkPlaylists() : []
    ]);''','''    const results = await Promise.allSettled([playlistRequest("yt"),playlistRequest("vk")]);''')
    return code


def patch_connected_renderer(code):
    code = add_translations(code, json.loads((PAIRING_DIR / "pc" / "en.json").read_text(encoding="utf-8")))
    profiles = (PAIRING_DIR / "pc" / "profile_renderer.js").read_text(encoding="utf-8")
    profiles += "\n" + (PAIRING_DIR / "pc" / "offline_renderer.js").read_text(encoding="utf-8")
    code = replace_once(code, "  async function viewHome() {", profiles + "\n  async function viewHome() {")
    code = replace_once(code, '      h("h1", {}, hello),', '      profileGreeting(hello),')
    code = replace_once(code, '    APP_VERSION = prefs?.version ?? "";',
                        '    APP_VERSION = prefs?.version ?? "";\n    myProfile = prefs?.profile || {};')
    code = replace_once(code, '    document.querySelectorAll(".nav").forEach((b) => b.addEventListener("click", () => go(b.dataset.view)));',
        '''    await initProfile();
    await api.playerStart();
    document.querySelectorAll(".nav").forEach((b) => b.addEventListener("click", () => go(b.dataset.view)));''')
    code = replace_once(code, '  void init();\n})();', '''  void init().catch(e=>{
    document.body.dataset.profileLock="";
    profilePage("profileError",t("Не удалось запустить плеер"),h("p",{},errMsg(e)),
      h("button",{class:"btn primary",onclick:()=>location.reload()},t("Перезапустить окно")),
      h("button",{class:"btn",onclick:()=>void api.profileExit()},t("Выйти")));
  });
})();''')
    code = replace_once(code, '      phoneConn(s),\n', '')
    code = replace_once(code, '      listenBrainzConnection(s.listenBrainz, conn, logo),',
                        '      profileConnection(s, conn, logo),\n      phoneConn(s),\n      listenBrainzConnection(s.listenBrainz, conn, logo),')
    for anchor in ('    async playIndex(i, skipped = 0, alreadyScrobbled = false) {', '    play() {'):
        code = replace_once(code, anchor, anchor + '\n      if (myProfile.phase !== "ready") return;')
    code = replace_once(code, '  function go(v, push = true) {',
                        '  function go(v, push = true) {\n    if (myProfile.phase !== "ready") return;\n    if (v !== "search") cancelSearchView?.();')
    for anchor in ('    api.onTrayLike(async () => {','    api.onMediaKey((k) => {','  api.onOpenLink((l) => {',
                   '    document.addEventListener("keydown", (e) => {\n      if (e.target.closest("dialog.playlist-picker")) return;'):
        code = replace_once(code,anchor,anchor+'\n      if (myProfile.phase !== "ready") return;')
    code = patch_playlist_sources_renderer(code)
    code = replace_once(code, '    if (v !== "search") cancelSearchView?.();', '''    if (myProfile.offline) {
      offlineView();
      if (v === "search") $("offlineSearch")?.focus();
      return;
    }
    if (v !== "search") cancelSearchView?.();''')
    code = replace_once(code, '    api.onAccountChange(source => {', '    api.onAccountChange(source => {\n      if (myProfile.offline || myProfile.phase !== "ready") return;')
    code = replace_once(code, '      if (currentView === "settings" && localConnArgs && document.body.contains(localConnArgs[0])) void renderLocalConn(...localConnArgs);',
                        '''      if (myProfile.phase !== "ready") return;
      if (myProfile.offline) return void refreshOfflineLibrary();
      if (currentView === "settings" && localConnArgs && document.body.contains(localConnArgs[0])) void renderLocalConn(...localConnArgs);''')
    code = replace_once(code, '  function artistLink(t2) {', '  function artistLink(t2) {\n    if (myProfile.offline) return document.createTextNode(t2.artist||"");')
    code = replace_once(code, '  function trackList(tracks, label, extra, playlistId) {',
                        '  function trackList(tracks, label, extra, playlistId) {\n    if (myProfile.offline) return offlineRows(tracks,label);')
    code = replace_once(code, '    const items = ctx?.nowPlaying ? [', '''    if (myProfile.offline) {
      if (!diskItem(t2)) return;
      return openMenu(e.clientX,e.clientY,[...queue, null, ...library.slice(0,2), null,
        [t("Показать в папке"),()=>api.localReveal(t2.id).catch(err=>toast(errMsg(err),true))]],ctx?.nowPlaying);
    }
    const items = ctx?.nowPlaying ? [''')
    code = replace_once(code, '    prefetchNext() {', '    prefetchNext() {\n      if (myProfile.offline) return;')
    code = replace_once(code, '      if (i < 0 || i >= this.queue.length) return;',
                        '      if (i < 0 || i >= this.queue.length || (myProfile.offline && !diskItem(this.queue[i]))) return;')
    code = replace_once(code, '      if (!this.current) return;\n      this.userPaused = false;',
                        '      if (!this.current || (myProfile.offline && !diskItem(this.current))) return;\n      this.userPaused = false;')
    code = replace_once(code, '      if (this.radio && this.current) {', '      if (!myProfile.offline && this.radio && this.current) {')
    code = replace_once(code, '        if (!alreadyScrobbled) void api.nowPlaying(t2);', '        if (!myProfile.offline && !alreadyScrobbled) void api.nowPlaying(t2);')
    code = replace_once(code, '    player.pendingSeek = l.at;', '    if (myProfile.offline) return;\n    player.pendingSeek = l.at;')
    code = replace_once(code, '    void api.sessionLoad().then((s) => s && !player.current && player.restore(s.queue, s.index, s.time));',
                        '''    void api.sessionLoad().then(s=>{
      if (s && !player.current && myProfile.phase==="ready" && (!myProfile.offline || s.queue.every(diskItem)))
        player.restore(s.queue,s.index,s.time);
    }).catch(()=>{});''')
    a = code.index("  function viewSearch() {")
    b = code.index("  var PICK_KEY", a)
    code = code[:a] + fragment("search_renderer.js") + code[b:]
    code = replace_once(code, '    initUpdateNotifications();', '    initSearchResults();\n    initUpdateNotifications();')
    return add_translations(code, {"Повторить поиск": "Retry search",
        "Искать через сервер": "Search via server",
        "По нажатию сервер KabanMusic получит текст запроса и выполнит поиск в YouTube Music без входа в аккаунт.": "Clicking sends this query to the KabanMusic server to search YouTube Music without signing in.",
        "Ищу через сервер…": "Searching via server…",
        "Поиск занял больше восьми секунд. Можно повторить запрос.": "The search took over eight seconds. You can try again.",
        "Сервер поиска недоступен. Попробуй позже.": "The search server is unavailable. Try again later.",
        "Поиск через сервер завершён. Найдено — {0}": "Server search complete. Results — {0}",
        "Не ответили вовремя или недоступны — {0}": "Timed out or unavailable — {0}",
        "Ещё ищем — {0}": "Still searching — {0}"})


def patch_connected_preload(code):
    code = replace_once(code, 'import_electron.ipcRenderer.on("accountChange", () => cb());',
                        'import_electron.ipcRenderer.on("accountChange", (_e, source) => cb(source));')
    return replace_once(code, '  search: inv("search"),', '''  search: inv("search"),
  offlineLibrary: inv("offlineLibrary"),
  cancelSearch: inv("cancelSearch"),
  serverSearch: inv("serverSearch"),
  onSearchProgress: cb => { import_electron.ipcRenderer.on("searchProgress", (_event, data) => cb(data)); },''')


def patch_asar(asar, version=None, ui_fix=False, pairing=False, youtube_single_pin=False, listenbrainz=False,
               buffer_trace=False, stable=False, connected=False):
    if connected or pairing or (stable and version and tuple(map(int, version.split("."))) >= (0, 18, 17)):
        connected = pairing = stable = True
    if stable:
        ui_fix = youtube_single_pin = listenbrainz = buffer_trace = True
    base = 8 + struct.unpack_from("<I", asar, 4)[0]
    length = struct.unpack_from("<I", asar, 12)[0]
    header = json.loads(asar[16:16 + length])
    body = bytearray()
    patches = {"dist/main.js": patch_main, "dist/renderer/app.js": patch_renderer}
    hls_library = None
    if ui_fix:
        def read_packed(path):
            item = dict(entries(header["files"]))[path]
            start = base + int(item["offset"])
            return asar[start:start + item["size"]].decode()

        host_renderer = read_packed("dist/renderer/app.js")
        _, hls_library = split_hls(host_renderer)
        patches["dist/boot.js"] = patch_update_copy
        patches["dist/main.js"] = lambda code: patch_startup_diagnostics(patch_native_window_startup(patch_window_shell_main(patch_startup_main(
            patch_playback_stutter_main(patch_discord_art(patch_mini_main(patch_playlist_merge_main(
                patch_windows_integration(patch_youtube_import_main(patch_main(code)))))))))))
        patches["dist/preload.js"] = lambda code: patch_window_shell_preload(patch_startup_preload(patch_mini_preload(replace_once(code, '  playlist: inv("playlist"),',
            '  playlist: inv("playlist"),\n  importYoutubePlaylist: inv("importYoutubePlaylist"),\n  mergeExternalPlaylist: inv("mergeExternalPlaylist"),'))))
        patches["dist/renderer/app.js"] = lambda code: patch_window_shell_renderer(patch_lazy_hls(patch_startup_renderer(
            patch_playback_stutter_renderer(patch_ui_renderer(patch_renderer(split_hls(code)[0]))))))
        patches["dist/renderer/index.html"] = lambda code: patch_window_shell_html(patch_ui_html(code))
        patches["dist/renderer/styles.css"] = lambda code: patch_typography_css(patch_window_shell_css(patch_ui_css(
            replace_once(code, "--chrome: rgba(0, 0, 0, 0.82);", "--chrome: #000;"))))
        patches["dist/renderer/mini.html"] = patch_mini_html
        patches["dist/renderer/mini.css"] = patch_mini_css
        patches["dist/renderer/mini.js"] = lambda code: patch_mini_renderer(code, host_renderer)
    if youtube_single_pin:
        patch_existing_main = patches["dist/main.js"]
        patches["dist/main.js"] = lambda code: patch_youtube_single_pin(patch_existing_main(code))
    if listenbrainz:
        discovery_main_base = patches["dist/main.js"]
        discovery_renderer_base = patches["dist/renderer/app.js"]
        patches["dist/main.js"] = lambda code: patch_discovery_main(discovery_main_base(code))
        patches["dist/renderer/app.js"] = lambda code: patch_discovery_renderer(discovery_renderer_base(code))
    if version:
        patches["package.json"] = lambda code: replace_once(
            code, '"version": "0.18.3"', f'"version": "{version}"'
        )
    qrcode_library = None
    if pairing:
        def chain(path, fn):
            prev = patches.get(path)
            patches[path] = (lambda c: fn(c)) if prev is None else (lambda c: fn(prev(c)))

        chain("dist/main.js", patch_pairing_main)
        chain("dist/preload.js", patch_pairing_preload)
        chain("dist/renderer/app.js", patch_pairing_renderer)
        chain("dist/renderer/index.html", patch_pairing_html)
        qrcode_library = (PAIRING_DIR / "vendor" / "qrcode.js").read_text(encoding="utf-8")
        notice = (PAIRING_DIR / "vendor" / "LICENSE.qrcode.txt").read_text(encoding="utf-8")
        qrcode_library += "\n/*\n" + notice.strip() + "\n*/\n"
    if buffer_trace:
        trace_main_base = patches["dist/main.js"]
        trace_renderer_base = patches["dist/renderer/app.js"]
        trace_preload_base = patches["dist/preload.js"]
        patches["dist/main.js"] = lambda code: patch_buffer_trace_main(trace_main_base(code))
        patches["dist/renderer/app.js"] = lambda code: patch_buffer_trace_renderer(trace_renderer_base(code))
        patches["dist/preload.js"] = lambda code: replace_once(
            trace_preload_base(code), '  ytLoad: inv("ytLoad"),',
            '  ytLoad: inv("ytLoad"),\n  bufferTrace: inv("bufferTrace"),')
    if stable:
        stable_base = patches.copy()
        patches["dist/main.js"] = lambda code: patch_stable_main(stable_base["dist/main.js"](code))
        patches["dist/renderer/app.js"] = lambda code: patch_stable_renderer(stable_base["dist/renderer/app.js"](code))
        patches["dist/preload.js"] = lambda code: patch_stable_preload(stable_base["dist/preload.js"](code))
    if connected:
        chain("dist/main.js", patch_connected_main)
        chain("dist/renderer/app.js", patch_connected_renderer)
        chain("dist/preload.js", patch_connected_preload)
        chain("dist/renderer/index.html", lambda html: replace_once(html, "<body>",
              '<body data-profile-lock>\n  <div id="profileGate"></div>'))
        chain("dist/renderer/styles.css", lambda css: css + "\n" + (PAIRING_DIR / "pc" / "profile.css").read_text(encoding="utf-8"))
    for path, item in sorted(entries(header["files"]), key=lambda entry: int(entry[1]["offset"])):
        start = base + int(item["offset"])
        data = asar[start:start + item["size"]]
        if path in patches:
            data = patches[path](data.decode()).encode()
            integrity = item["integrity"]
            block_size = integrity["blockSize"]
            integrity["hash"] = hashlib.sha256(data).hexdigest()
            integrity["blocks"] = [
                hashlib.sha256(data[i:i + block_size]).hexdigest()
                for i in range(0, len(data), block_size)
            ]
        item["offset"] = str(len(body))
        item["size"] = len(data)
        body.extend(data)
    if hls_library is not None:
        data = hls_library.encode()
        digest = hashlib.sha256(data).hexdigest()
        header["files"]["dist"]["files"]["renderer"]["files"]["hls.js"] = {
            "size": len(data), "offset": str(len(body)),
            "integrity": {"algorithm": "SHA256", "hash": digest, "blockSize": 4194304, "blocks": [digest]},
        }
        body.extend(data)
    if qrcode_library is not None:
        data = qrcode_library.encode()
        digest = hashlib.sha256(data).hexdigest()
        header["files"]["dist"]["files"]["renderer"]["files"]["qrcode.js"] = {
            "size": len(data), "offset": str(len(body)),
            "integrity": {"algorithm": "SHA256", "hash": digest, "blockSize": 4194304, "blocks": [digest]},
        }
        body.extend(data)
    encoded = json.dumps(header, separators=(",", ":"), ensure_ascii=False).encode()
    padded_length = (len(encoded) + 3) & ~3
    prefix = struct.pack("<4I", 4, 8 + padded_length, 4 + padded_length, len(encoded))
    return prefix + encoded.ljust(padded_length, b"\0") + body


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", help="Set the app version and use the updater's ZIP filename")
    parser.add_argument("--ui-fix", action="store_true", help="Include all interface and playback updates")
    parser.add_argument("--pairing", action="store_true", help="Include the phone pairing feature (relay + QR)")
    parser.add_argument("--youtube-single-pin", action="store_true",
                        help="Set tiny once before loading a YouTube track and log quality changes")
    parser.add_argument("--listenbrainz", action="store_true",
                        help="Use ListenBrainz for discovery and limit repeated Last.fm scrobbles")
    parser.add_argument("--buffer-trace", action="store_true",
                        help="Log buffering and recovery for the page and audio engines")
    parser.add_argument("--stable", action="store_true",
                        help="Include the complete stable player, ListenBrainz account, recovery and update checks")
    parser.add_argument("--connected", action="store_true",
                        help="Include the stable player, progressive search, phone pairing and profiles")
    args = parser.parse_args()
    if args.connected and not args.version:
        parser.error("--connected requires --version")
    if args.stable and not args.version:
        parser.error("--stable requires --version")
    version = args.version
    if version and not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        parser.error("--version must have the form major.minor.patch")
    output = ROOT / f"KabanMusic-{version}-win.zip" if version else OUTPUT
    if args.ui_fix and not version:
        parser.error("--ui-fix requires --version")
    if args.pairing and not version:
        parser.error("--pairing requires --version")
    if args.youtube_single_pin and not args.ui_fix:
        parser.error("--youtube-single-pin requires --ui-fix")
    if args.listenbrainz and not args.ui_fix:
        parser.error("--listenbrainz requires --ui-fix")
    if args.buffer_trace and not args.ui_fix:
        parser.error("--buffer-trace requires --ui-fix")
    temporary = output.with_suffix(".tmp")
    with zipfile.ZipFile(ORIGINAL) as source, zipfile.ZipFile(temporary, "x") as target:
        for item in source.infolist():
            if item.filename == "resources/app.asar":
                target.writestr(item, patch_asar(source.read(item), version, args.ui_fix, args.pairing,
                                                 args.youtube_single_pin, args.listenbrainz, args.buffer_trace, args.stable, args.connected))
            else:
                with source.open(item) as src, target.open(item, "w") as dst:
                    shutil.copyfileobj(src, dst)
    temporary.replace(output)


if __name__ == "__main__":
    main()
