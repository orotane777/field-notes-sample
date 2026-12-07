import {
  newRecord,
  newEntry,
  ensureEntry,
  defaultTitle,
  getRecord,
  listRecords,
  updateRecord,
  addFiles,
  replacePhoto,
  addMarkedPhoto,
  getBlob,
  syncPending,
  deliveryState,
  purgeRecords,
  onDelivered,
  mirrorServer,
} from "./store.js";
import { openCamera, originalsSummary, clearOriginals, releaseOriginals, cameraSettings, setPhoneCopy, setPhotoQuality } from "./capture.js";
import { chooseMediaHandles } from "./gallery.js";
import { apiPath, installOfflineShell, staticSample, storageKey } from "./runtime.js";
import "./agent-requests.js";
import { icon } from "./icons.js";
import {
  el,
  button,
  dayOf,
  shortTime,
  longDate,
  emptyState,
  recordRow,
  dialog,
  mediaTiles,
  pairingForm,
  mediaLabel,
} from "./shared.js";
import { dayHeading, daysLeft, expired, lastAt, matches, mediaSummary, readStamp, subjectMark } from "./records-view.js";

// The PC runs the same screens as the phone in a wide layout, without the camera.
// "?mobile" shows the phone layout on a PC.
const wideWindow = matchMedia("(min-width: 860px) and (pointer: fine)");
const phoneLayout = new URLSearchParams(location.search).has("mobile");
let desktop = wideWindow.matches && !phoneLayout;
// Only a phone clears its trash after thirty days. A PC keeps it, also in a narrow window or with "?mobile".
const clearsTrash = matchMedia("(pointer: coarse)").matches;
document.body.classList.toggle("wide", desktop);
start().catch((err) => {
  document.querySelector("#app").textContent =
    "기록 화면을 열 수 없습니다. " + err.message;
});

async function start() {
  for (const slot of document.querySelectorAll("[data-icon]")) slot.append(icon(slot.dataset.icon));
  if (!window.isSecureContext)
    throw Error(
      "신뢰된 HTTPS 주소로 접속해 주세요. PC 시험은 localhost를 사용할 수 있습니다.",
    );
  const app = document.querySelector("#app"),
    banner = document.querySelector("#banner");
  const connectionLabel = document.querySelector("#connectionLabel");
  connectionLabel.textContent = staticSample ? "샘플 · 이 브라우저에만 저장" : "기기 저장 모드";
  const savedLabel = staticSample ? "이 브라우저에 저장됨" : "이 기기에 저장됨";
  // The PC saves the same way and says so in fewer words.
  const savedNow = () => desktop ? "자동 저장됨" : savedLabel;
  const urls = new Map();
  const routeDrafts = new Map();
  let routeKey = crypto.randomUUID();
  let page = "write",
    editor = null,
    listQuery = "",
    listScroll = 0,
    draft = null,
    generation = 0,
    queue = Promise.resolve(),
    syncTimer,
    retryTimer,
    retryDelay = 5000,
    hideTimer,
    detailId = null,
    detailMode = "read",
    noticeText = "",
    dismissedNotice = "",
    applyUpdate = null,
    staleView = false,
    refreshList = null,
    listTimer,
    selection = null,
    showSelection = null,
    applyQuery = null,
    paneTrash = false,
    trashQuery = "",
    top = null,
    topSearch = null,
    offlineMark = null,
    linked = true,
    offline = false,
    skipClick = false,
    openId = null,
    camera = null,
    cameraFailed = false,
    homeCtx = null;
  // The phone's first screen: the camera, or a memo box where no camera can be used.
  // The note being written lives here, and the camera stays on from one note to the next.
  const home = el("section", "home");
  home.hidden = true;
  home.dataset.mode = "plain";
  const homeCam = el("div", "home-cam");
  const homeTools = el("div", "home-tools");
  const homeBanner = el("div", "home-banner");
  homeBanner.dataset.homeBanner = "";
  homeBanner.setAttribute("role", "status");
  homeBanner.hidden = true;
  // Why there is no camera, said quietly above the memo box.
  const homeHint = el("p", "home-hint");
  const homeNote = el("div", "home-note");
  // The note's storage: what is attached to it, and where more is brought in.
  const homeStore = el("div", "home-store");
  home.append(homeCam, homeTools, homeBanner, homeHint, homeNote, homeStore);
  app.before(home);
  const updateNotice = "새 버전이 있습니다.";
  const noticeMessage = el("span", "notice-text");
  const noticeAction = button("", () => {}, "notice-action");
  const noticeClose = button(icon("x"), () => {
    // A dismissed sync warning stays away until its wording changes. A dismissed update offer returns on the next launch.
    if (noticeText === updateNotice) applyUpdate = null;
    else dismissedNotice = noticeText;
    notice("");
  }, "notice-close");
  noticeClose.setAttribute("aria-label", "알림 닫기");
  banner.append(noticeMessage, noticeAction, noticeClose);
  function notice(message, hold = false, action = null) {
    clearTimeout(hideTimer);
    if (!message && applyUpdate) {
      // The update offer returns after other notices until it is used or closed.
      message = updateNotice;
      hold = true;
      // Saves in progress finish before the page reloads.
      action = { label: "새로 고침", run: () => {
        notice("새 버전으로 바꾸는 중…", true);
        return queue.then(applyUpdate);
      } };
    }
    noticeText = message || "";
    noticeMessage.textContent = noticeText;
    noticeAction.hidden = !action;
    if (action) {
      noticeAction.textContent = action.label;
      noticeAction.onclick = () => { notice(""); Promise.resolve().then(action.run).catch(problem); };
    }
    banner.hidden = !message;
    if (!hold && message)
      hideTimer = setTimeout(() => notice(""), 6000);
  }
  // Repeating background warnings respect an earlier dismissal of the same message.
  function warn(message, action) {
    if (message !== dismissedNotice) notice(message, true, action);
  }
  function problem(err) {
    // The browser words its own errors in English. Only messages written for this app are shown.
    const own = /[가-힣]/.test(err?.message || "");
    if (err && !own) console.error(err);
    notice(own ? err.message : "작업을 마치지 못했습니다. 다시 시도해 주세요.", true);
  }
  // When this device and the server last held the same records.
  let matchedAt = 0;
  function matchedLabel() {
    const minutes = Math.floor((Date.now() - matchedAt) / 60000);
    if (minutes < 1) return "방금 맞춤";
    return minutes < 60 ? minutes + "분 전 맞춤" : Math.floor(minutes / 60) + "시간 전 맞춤";
  }
  function onSync(s) {
    if (["complete", "idle"].includes(s.state) && !s.pending) matchedAt = Date.now();
    connectionLabel.textContent = ["offline", "error"].includes(s.state)
      ? "서버 연결 대기"
      : "서버 연결됨";
    if (s.state === "uploading")
      connectionLabel.textContent = "서버 저장 중 · " + s.pending + "건";
    offline = ["offline", "error"].includes(s.state);
    linked = !offline && s.state !== "unpaired";
    if (offlineMark) offlineMark.hidden = !offline;
    if (s.state === "error")
      warn("기기에 보관 중 · " + (s.message || "연결되면 다시 올립니다."));
    if (s.state === "offline" && s.pending)
      connectionLabel.textContent = "기기에 보관 중 · 전송 대기 " + s.pending + "건";
    if (s.state === "unpaired") {
      connectionLabel.textContent = "기기 연결 필요";
      warn("서버와 기기 연결이 필요합니다. 기록은 이 기기에 보관 중입니다." +
        (s.pending ? " (전송 대기 " + s.pending + "건)" : ""),
        { label: "연결하기", run: () => go("settings") });
    } else if (noticeText.startsWith("서버와 기기 연결이 필요합니다.")) notice("");
    if (["complete", "idle"].includes(s.state) && noticeText.startsWith("기기에 보관 중 · ")) notice("");
    if (s.pulled) {
      notice("다른 기기에서 바뀐 기록 " + s.pulled + "건을 받았습니다.");
      staleView = true;
    }
    // Show the changes where the user is reading. Redrawing would interrupt someone who is typing,
    // so the screen catches up at the first sync after they stop.
    // The list is redrawn in place, so its search box keeps the cursor and is not counted as typing.
    const active = document.activeElement;
    const typing = app.contains(active) && /^(TEXTAREA|INPUT)$/.test(active.tagName) && !active.closest(".pane-list");
    if (!staleView) return;
    if (page === "list" || typing) refreshList?.().catch(problem);
    if (page !== "list" && typing) return;
    staleView = false;
    if (page === "detail" && detailId)
      go("detail", { refresh: true, record: { id: detailId }, mode: detailMode }).catch(problem);
  }
  function planRetry(s) {
    clearTimeout(retryTimer);
    const waiting = !s || s.pending > 0 || ["offline", "error"].includes(s.state);
    // Undelivered records are retried soon and then less often. A quiet connection is checked once a minute.
    // The PC asks every few seconds, so what the phone just sent shows up while the screen is open.
    retryDelay = waiting && s?.state !== "unpaired" ? Math.min(retryDelay * 2, 60000) : 5000;
    retryTimer = setTimeout(() => {
      if (!document.hidden) synchronize();
    }, waiting && s?.state !== "unpaired" ? retryDelay : desktop ? 5000 : 60000);
  }
  const synchronize = () => syncPending(onSync).then(planRetry, (err) => { planRetry(); problem(err); });
  function scheduleSync() {
    if (staticSample) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(synchronize, 1000);
  }
  mirrorServer();
  // Once the server holds a capture, the separate camera original on this phone is no longer the only copy.
  onDelivered((record) => releaseOriginals(record.entries.flatMap((entry) => entry.media)
    .filter((item) => !item.marked).map((item) => item.name)));
  function listChanged() {
    clearTimeout(listTimer);
    listTimer = setTimeout(() => refreshList?.().catch(problem), 300);
  }
  function queued(action) {
    const operation = queue.then(action);
    queue = operation.catch(problem);
    return operation;
  }
  function remember(record) {
    try {
      const last = pref("field.last");
      if (last && last !== record.id) localStorage.setItem(storageKey("field.previous"), last);
      localStorage.setItem(storageKey("field.last"), record.id);
    } catch {}
  }
  function setPref(key, value) {
    try {
      if (value) localStorage.setItem(storageKey(key), value);
      else localStorage.removeItem(storageKey(key));
    } catch {}
  }
  function pref(key, fallback = "") {
    try {
      return localStorage.getItem(storageKey(key)) || fallback;
    } catch {
      return fallback;
    }
  }
  async function previousRecord(currentId) {
    for (const id of [pref("field.last"), pref("field.previous")]) {
      if (!id || id === currentId) continue;
      const record = await getRecord(id);
      if (record && !record.deletedAt) return record;
    }
    // Older installations only remembered one ID. Use the most recent remaining entry.
    let previous = null, latest = "";
    for (const record of await listRecords()) {
      if (record.id === currentId || record.deletedAt) continue;
      const stamp = record.entries.reduce((at, entry) => entry.at > at ? entry.at : at, record.recordedAt);
      if (stamp > latest) { previous = record; latest = stamp; }
    }
    return previous;
  }
  function releaseURLs() {
    for (const url of urls.values()) URL.revokeObjectURL(url);
    urls.clear();
  }
  async function loadImage(node, item) {
    try {
      let url = urls.get(item.id);
      if (!url) {
        const blob = await getBlob(item.id);
        if (!node.isConnected) return;
        if (!blob) {
          // An attachment from another device is read from the server.
          if (!staticSample) node[node.tagName === "A" ? "href" : "src"] = apiPath("media/" + encodeURIComponent(item.id));
          return;
        }
        url = urls.get(item.id);
        if (!url) {
          url = URL.createObjectURL(blob);
          urls.set(item.id, url);
        }
      }
      if (node.tagName === "A") node.href = url;
      else node.src = url;
    } catch (err) {
      problem(err);
    }
  }
  async function go(name, options = {}) {
    const token = ++generation;
    await queue;
    if (token !== generation) return;
    if (editor?.unsaved) {
      notice(
        "저장하지 못한 메모가 있습니다. 다시 저장하거나 메모를 복사해 두세요.",
        true,
      );
      editor.retryBox.hidden = false;
      return;
    }
    // On the phone a note is written on the first screen, whether it is new or added to a record.
    const toHome = !desktop && (name === "write" || (name === "detail" && options.mode === "append"));
    if (camera) {
      // What was shot is saved into its note first. The camera stays only while the same note is redrawn:
      // another note starts with a camera that holds none of the last note's pictures.
      if (!(toHome && options.refresh ? await camera.settle() : await camera.close())) return;
      await queue;
      if (token !== generation) return;
    }
    const fromHome = !home.hidden;
    const listPane = app.querySelector(".pane-list");
    if (listPane) listScroll = listPane.scrollTop;
    else if (page === "list") listScroll = window.scrollY;
    if (editor?.draftable && (page === "write" || page === "detail")) {
      const field = document.querySelector("#memo");
      const state = { record: editor.record, existing: editor.existing, entryId: editor.entry.id,
        customMetadata: editor.customMetadata,
        activeEntry: editor.entry, started: editor.started, scroll: window.scrollY,
        cursor: field?.selectionStart || 0, end: field?.selectionEnd || 0 };
      routeDrafts.set(routeKey, state);
      // The write tab only ever returns to the new memo that was being written there.
      if (page === "write") draft = state;
    }
    // A memo that is opened as a record is continued there. The write tab starts a new one.
    if (options.fresh || (name === "detail" && draft?.record.id === options.record?.id)) draft = null;
    if (options.fromHistory) {
      routeKey = options.routeKey;
    } else if (!options.refresh) {
      // Selecting added a step to the history. Leaving the list another way uses that step up,
      // so going back afterwards is not one press longer.
      const selecting = !!history.state?.selecting;
      if (selecting && name === page && !options.record && !options.fresh) return history.back();
      routeKey = crypto.randomUUID();
      const route = { page: name, previous: page, recordId: options.record?.id, mode: options.mode, key: routeKey, fromHome };
      // Leaving the open memo box takes its place in the history, so going back afterwards is not one press longer.
      if (!history.state?.page || options.initial || selecting || options.replace || history.state.memo) history.replaceState(route, "");
      else if (name !== page || options.record || options.fresh) history.pushState(route, "");
    }
    const scroll = options.refresh ? window.scrollY : 0;
    page = name;
    staleView = false;
    editor = null;
    detailId = null;
    releaseURLs();
    // The PC keeps the list beside the record that is open.
    const split = desktop && ["list", "detail", "trash", "write"].includes(name);
    // Redrawing the same screen leaves the list where it is, with its search box and scroll position.
    const side = split && options.refresh && refreshList && app.querySelector(".pane-list");
    for (const child of [...app.children]) if (child !== side) child.remove();
    if (!side) refreshList = showSelection = applyQuery = null;
    // Selecting belongs to the list it was started in.
    if (!options.refresh) selection = null;
    window.scrollTo(0, 0);
    homeCtx = null;
    // Redrawing the same note leaves its memo box or storage open.
    if (!options.refresh) {
      writeMemo(false);
      home.classList.remove("storing");
    }
    home.querySelector(".home-menu")?.remove();
    // What was being typed on this same screen, when coming back to it or redrawing it.
    const kept = (options.fromHistory || options.refresh) && routeDrafts.get(routeKey);
    const resume = (restore) => {
      document.querySelector("#memo").setSelectionRange(restore.cursor, restore.end);
      window.scrollTo(0, restore.scroll);
    };
    app.classList.toggle("split", split);
    let view = app;
    let record = null;
    if (name === "detail") {
      record = await getRecord(options.record.id);
      if (token !== generation) return;
      if (!record) return go("list");
    }
    // The row the list marks. Redrawing the list in place reads it again.
    openId = record?.id || null;
    // A record in the trash is only read, so it never opens on the first screen.
    const atHome = toHome && !record?.deletedAt;
    home.hidden = !atHome;
    if (atHome) document.body.dataset.home = "on";
    else {
      delete document.body.dataset.home;
      delete home.dataset.recordId;
      camera?.close();
    }
    if (split) {
      view = el("div", "pane-detail");
      if (side) {
        app.append(view);
        await refreshList();
      } else {
        // The left pane lists the records, or the trash while the trash or a record in it is open.
        paneTrash = name === "trash" || !!record?.deletedAt;
        const list = el("div", "pane-list");
        app.append(list, view);
        await listings(paneTrash, token, list);
      }
      if (token !== generation) return;
    }
    if (topSearch) {
      topSearch.value = paneTrash && split ? trashQuery : listQuery;
      topSearch.placeholder = paneTrash && split ? "휴지통에서 검색" : "메모, 파일 이름 검색";
    }
    if (name === "write") {
      // Always a new memo. Adding to or changing a saved record happens on that record's own screen.
      const restore = kept || (!options.fresh && draft);
      const rec = restore ? (await getRecord(restore.record.id)) || restore.record : null;
      if (token !== generation) return;
      if (rec && !rec.deletedAt) {
        compose(rec, false, restore, atHome ? homeNote : view);
        resume(restore);
      } else compose(newRecord(), false, undefined, atHome ? homeNote : view);
      // The list marks the note being written, which it could not know before the note was on screen.
      if (split) await refreshList?.();
    } else if (name === "detail") {
      // The phone reads a record first and changes it on request. The PC changes it where it is read.
      // A record in the trash can only be read.
      detailMode = record.deletedAt ? "read" : desktop ? "edit" : ["edit", "append"].includes(options.mode) ? options.mode : "read";
      if (record.deletedAt) readView(record, view, { trashed: true });
      else if (detailMode === "edit") editView(record, view, { inline: desktop });
      else if (detailMode === "append") {
        const restore = kept && kept.record.id === record.id ? kept : undefined;
        compose(record, true, restore, atHome ? homeNote : view);
        if (restore) resume(restore);
      } else readView(record, view);
      if (options.refresh && !editor?.draftable) window.scrollTo(0, scroll);
    } else if (name === "settings") await settings(token);
    else if (!split) await listings(name === "trash", token, view);
    else view.replaceChildren(emptyState(selection ? "기록 " + selection.size + "개를 골랐습니다" : "왼쪽에서 기록을 고르세요"));
    if (atHome) openHomeCamera();
  }
  // The memo box covers the camera while it is being written in. Without a camera it is always there.
  // Over the camera it is a step of its own, so the back button closes it and stays on the same note.
  function writeMemo(on) {
    const opening = on && !home.classList.contains("writing");
    home.classList.toggle("writing", on);
    if (opening && home.dataset.mode === "camera" && !window.history.state?.memo) {
      window.history.pushState({ ...window.history.state, memo: true }, "");
    }
    if (!on) return;
    homeCtx?.refresh();
    document.querySelector("#memo")?.focus({ preventScroll: true });
  }
  function closeMemo() {
    if (window.history.state?.memo) window.history.back();
    else writeMemo(false);
  }
  // What the first screen shows about the note: which record is being added to, how much is attached, whether it has text.
  function syncHome() {
    const adding = homeCtx?.existing
      ? new Date(homeCtx.record.recordedAt).toLocaleDateString("ko-KR", { month: "long", day: "numeric" }) + " 기록에 보태는 중" : "";
    for (const line of home.querySelectorAll("[data-home-banner]")) {
      line.textContent = adding;
      line.hidden = !adding;
    }
    const count = homeCtx?.media().length || 0;
    for (const badge of home.querySelectorAll("[data-store-count]")) {
      badge.textContent = count;
      badge.hidden = !count;
    }
    home.classList.toggle("has-text", !!homeCtx?.text());
    showStorePicture(homeCtx?.media() || []);
    // A new note that has something saved is the one the app opens with next time.
    // A record that is being added to is not: closing the app ends that.
    if (homeCtx && !homeCtx.existing && homeCtx.record.revision) setPref("field.draft", homeCtx.record.id);
  }
  // The storage button beside the shutter shows the note's last photo, as a camera's gallery button does.
  function showStorePicture(media) {
    const box = home.querySelector(".capture-dialog [data-open-store]");
    if (!box) return;
    const last = media.findLast((item) => item.kind === "photo");
    let picture = box.querySelector(".cam-store-picture");
    box.classList.toggle("has-picture", !!last);
    if (!last) return picture?.remove();
    if (!picture) {
      picture = el("img", "cam-store-picture");
      picture.alt = "";
      box.prepend(picture);
    }
    // A redrawn screen lets go of its picture addresses, so the same photo is loaded again when its address is gone.
    if (picture.dataset.id === last.id && picture.getAttribute("src") === urls.get(last.id)) return;
    picture.dataset.id = last.id;
    loadImage(picture, last);
  }
  function openHomeCamera() {
    if (camera || cameraFailed) return;
    // The note is briefly absent while its screen is redrawn; a picture taken just then waits for it.
    const note = async () => {
      for (let tries = 0; !homeCtx && tries < 100; tries++) await new Promise((done) => setTimeout(done, 30));
      return homeCtx;
    };
    home.dataset.mode = "camera";
    openCamera({
      host: homeCam,
      home: {
        onMenu: homeMenu,
        onList: () => go("list").catch(problem),
        onMemo: () => writeMemo(true),
        onStore: () => homeCtx?.openStore(),
        onFinish: () => homeCtx?.finish().catch(problem),
      },
      onOpen: (handle) => { camera = handle; syncHome(); },
      onCapture: async (file) => (await note()).capture(file),
      onPhotoNote: async (photo, text) => (await note()).photoNote(photo, text),
      onEditPhoto: async (previous, image) => (await note()).editPhoto(previous, image),
      onClose: () => { camera = null; },
      // Without a camera the same screen shows the memo box instead.
      onUnavailable: (reason) => {
        cameraFailed = true;
        home.dataset.mode = "plain";
        homeHint.textContent = reason;
        camera?.close();
      },
    }).catch(problem);
  }
  function homeMenu() {
    const open = home.querySelector(".home-menu");
    if (open) return open.remove();
    const menu = el("div", "home-menu");
    menu.setAttribute("role", "menu");
    const item = (name, label, action, className = "home-item") => {
      const row = button([icon(name), label], submitAction(async () => {
        menu.remove();
        await action();
      }), className);
      row.setAttribute("role", "menuitem");
      return row;
    };
    const current = homeCtx;
    const previous = item("back", "직전 기록 이어쓰기", async () => {
      const last = await previousRecord(current.record.id);
      if (last) await go("detail", { record: last, mode: "append" });
      else notice("이어 쓸 기록이 없습니다");
    });
    previous.dataset.previousNote = "";
    const set = item("gear", "설정", () => go("settings"));
    set.dataset.openSettings = "";
    menu.append(previous, set);
    // Only a note that was started here can be thrown away here. A record that is being added to is deleted from the list.
    if (!current.existing) {
      const drop = item("bin", "이 노트 삭제하기", () => current.discard(), "home-item danger");
      drop.dataset.dropNote = "";
      menu.append(drop);
    }
    home.append(menu);
  }
  home.addEventListener("pointerdown", (event) => {
    if (!event.target.closest(".home-menu, [data-home-menu]")) home.querySelector(".home-menu")?.remove();
  });
  {
    const menu = tool("vdots", "메뉴", homeMenu);
    menu.dataset.homeMenu = "";
    menu.setAttribute("aria-haspopup", "menu");
    const list = button([icon("stack"), el("span", "", "기록 목록")], submitAction(() => go("list")), "home-list");
    list.dataset.openList = "";
    homeTools.append(menu, list);
  }
  // The arrow on the list and on settings: back to the first screen as it was left.
  function backHome() {
    // While selecting, going back would only stop selecting.
    const back = tool("left", "첫 화면으로", () => {
      const route = window.history.state;
      return route?.fromHome && !route.selecting ? window.history.back() : go("write");
    });
    back.dataset.toHome = "";
    return back;
  }
  // The PC's top bar: the name, the search box, "새 노트", a mark while the connection is lost, and a small menu.
  // It stands in for the phone's header and bottom tabs.
  function frame() {
    top?.remove();
    top = topSearch = offlineMark = null;
    if (!desktop) return;
    top = el("header", "pc-top");
    const home = button("현장노트", submitAction(() => go("list")), "pc-brand");
    home.dataset.home = "";
    topSearch = el("input", "record-search");
    topSearch.type = "search";
    topSearch.setAttribute("aria-label", "기록 검색");
    topSearch.oninput = () => {
      if (applyQuery) return applyQuery(topSearch.value);
      // From a screen without the list, searching goes to the list.
      listQuery = topSearch.value;
      go("list").catch(problem);
    };
    const fresh = button([icon("plus"), "새 노트"], submitAction(() => go("write", { fresh: true })), "btn primary pc-new");
    fresh.dataset.newNote = "";
    offlineMark = el("span", "offline-mark");
    offlineMark.append(el("i", "dot"), "연결 끊김");
    offlineMark.hidden = !offline;
    const more = tool("vdots", "더 보기", () => {
      const open = top.querySelector(".pc-menu");
      if (open) return open.remove();
      const menu = el("div", "pc-menu");
      const state = el("div", "pc-state");
      // Uploading is still connected; the menu says which of the two it is, not what is in flight.
      state.append(el("i", linked ? "dot on" : "dot"), linked ? "서버에 연결됨" : connectionLabel.textContent);
      if (linked && matchedAt) state.append(el("small", "", matchedLabel()));
      const item = button([icon("gear"), "설정"], submitAction(() => {
        menu.remove();
        return go("settings");
      }), "pc-item");
      item.dataset.openSettings = "";
      menu.append(state, item);
      top.append(menu);
    });
    more.dataset.pcMenu = "";
    top.append(home, topSearch, fresh, offlineMark, more);
    banner.before(top);
  }
  const closeMenu = () => top?.querySelector(".pc-menu")?.remove();
  addEventListener("click", (event) => {
    if (!event.target.closest?.(".pc-menu, [data-pc-menu]")) closeMenu();
  });
  function submitAction(action) {
    return () => Promise.resolve().then(action).catch(problem);
  }
  function commit(ctx, change) {
    return queued(async () => {
      const saved = await updateRecord(ctx.record.id, change, ctx.record);
      ctx.record = saved;
      ctx.saved?.();
      remember(saved);
      listChanged();
      scheduleSync();
      return saved;
    });
  }
  // The box that writes a memo. For a new memo (existing is false) only the box is shown.
  // On a saved record it adds a memo under the earlier ones, which are shown above it.
  function compose(record, existing, restore, view) {
    const entry = restore ? record.entries.find(e => e.id === restore.entryId) || restore.activeEntry
      : existing ? newEntry() : record.entries[0];
    const ctx = {
      record,
      entry,
      existing,
      draftable: true,
      started: restore ? restore.started : false,
      customMetadata: restore?.customMetadata || false,
      unsaved: false,
    };
    editor = ctx;
    if (existing) detailId = record.id;
    // On the phone the note is written on the first screen. The PC writes a new note beside the list.
    const atHome = view === homeNote;
    const head = el("header", "note-heading");
    head.dataset.recordId = record.id;
    const recordTime = button("", () => editRecordTime(ctx, refreshHeading), "record-time");
    recordTime.dataset.recordTime = "";
    recordTime.title = "기록 일시 수정";
    function refreshHeading() {
      recordTime.textContent = longDate(ctx.record.recordedAt) + " · " + shortTime(ctx.record.recordedAt);
      recordTime.setAttribute("aria-label", "기록 일시 수정, " + recordTime.textContent);
    }
    refreshHeading();
    const mode = el("span", "compose-mode", existing ? "이어서 기록" : desktop ? "새 노트" : "새 메모");
    const metadata = el("div", "compose-meta");
    // The date of a saved record is changed where the record is changed.
    metadata.append(...(existing ? [mode] : [mode, recordTime]));
    if (existing) {
      const top = el("div", "detail-top");
      const back = button([icon("left"), "기록 보기"], submitAction(() =>
        window.history.state?.previous === "detail" ? window.history.back() : go("detail", { record: ctx.record })), "text-btn back-link");
      back.dataset.back = "";
      top.append(back);
      head.append(top);
    }
    head.append(metadata);
    if (!atHome) view.append(head);
    function markStarted() {
      if (ctx.started) return;
      ctx.started = true;
      const now = new Date().toISOString();
      if (!existing && !ctx.customMetadata) {
        ctx.record.recordedAt = now;
        ctx.record.title = defaultTitle(now);
        refreshHeading();
      }
      entry.at = existing ? now : ctx.record.recordedAt;
    }
    let history;
    if (existing && !atHome) {
      history = el("section", "panel history");
      history.setAttribute("aria-label", "이전 입력 내용");
      for (const [index, e] of record.entries.entries()) {
        if (e.id === entry.id) continue;
        const block = el("section", "entry");
        const top = el("div", "section-head");
        top.append(el("span", "entry-time", index ? longDate(e.at) + " " + shortTime(e.at) + " 추가" : "처음 기록"));
        block.append(top);
        if (e.text) block.append(el("p", "entry-text", e.text));
        if (e.media.length) block.append(mediaTiles(e.media, loadImage));
        history.append(block);
      }
    }
    const panel = el("section", "panel compose");
    const bar = el("div", "section-head memo-tools");
    const tools = el("div", "note-actions");
    function iconButton(name, paths, action) {
      const btn = button("", submitAction(action), "note-tool");
      btn.title = name;
      btn.setAttribute("aria-label", name);
      btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths + "</svg>";
      return btn;
    }
    const fresh = iconButton("새 기록", '<path d="M13 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h8M13 3v5h5l-5-5Zm5 5v3M18 14v7m-3.5-3.5h7"/>', () => go("write", {fresh: true}));
    fresh.dataset.newNote = "";
    let previousId;
    const previous = iconButton("직전 기록 이어쓰기", '<path d="M3 11a9 9 0 1 1 2 7M3 6v5h5m4-4v5l3 2"/>', async () => {
      let last = previousId && await getRecord(previousId);
      if (!last || last.deletedAt) last = await previousRecord(record.id);
      if (last) await go("detail", {record: last, mode: "append"});
      else previous.disabled = true;
    });
    previous.dataset.previousNote = "";
    previous.disabled = true;
    previousRecord(record.id).then(last => {
      previousId = last?.id;
      previous.disabled = !last;
    }).catch(problem);
    fresh.append(document.createTextNode("새 메모"));
    previous.append(document.createTextNode("직전 기록"));
    tools.append(previous, fresh);
    const state = el(
      "span",
      "save-state",
      record.revision ? savedNow() : "",
    );
    state.setAttribute("role", "status");
    // Moving to another memo belongs to the write tab. On a saved record the box only says what it does.
    // On the PC other notes are a click away in the list, and "새 노트" is in the top bar.
    bar.append(existing ? el("strong", "append-title", "내용 덧붙이기") : desktop ? el("span") : tools, state);
    const area = el("textarea", "memo");
    area.id = "memo";
    area.setAttribute("aria-label", existing ? "내용 덧붙이기" : "현장 메모");
    area.value = entry.text;
    area.placeholder = existing ? "덧붙일 내용을 기록하세요." : "지금 보고 들은 내용을 기록하세요.";
    const retryBox = el("div", "save-retry");
    ctx.retryBox = retryBox;
    retryBox.hidden = true;
    retryBox.append(button("메모 다시 저장", () => saveText(), "btn"));
    function saveText() {
      const value = area.value;
      if (!ctx.started && !value && !entry.text) return;
      markStarted();
      ctx.unsaved = true;
      state.textContent = "저장 중…";
      commit(ctx, (r) => {
        ensureEntry(r, entry).text = value;
      }).then(
        () => {
          if (area.value === value) {
            ctx.unsaved = false;
            retryBox.hidden = true;
            state.textContent = savedNow();
          }
          if (atHome) syncHome();
        },
        () => {
          if (area.value === value) {
            ctx.unsaved = true;
            retryBox.hidden = false;
            state.textContent = "저장 실패";
          }
        },
      );
    }
    area.oninput = saveText;
    const mediaBox = el("div", "current-media");
    const refreshMedia = () => {
      const items =
        ctx.record.entries.find((e) => e.id === entry.id)?.media || [];
      mediaBox.replaceChildren(
        mediaTiles(items, loadImage, (m) => removeAttachment(ctx, entry.id, m), (m) => markPhoto(ctx, entry.id, m, () => {
          refreshMedia();
          if (atHome) syncHome();
        })),
      );
    };
    const add = async (files, { showThumbnails = true } = {}) => {
      if (!files.length) return;
      markStarted();
      state.textContent = "자료 저장 중…";
      try {
        const added = await queued(async () => {
          ctx.record = await addFiles(ctx.record, entry.id, files, entry);
          ctx.saved?.();
          remember(ctx.record);
          return ctx.record.entries.find(item => item.id === entry.id).media.slice(-files.length);
        });
        state.textContent = savedNow();
        if (showThumbnails) refreshMedia();
        if (atHome) syncHome();
        listChanged();
        scheduleSync();
        return added;
      } catch (err) {
        state.textContent = "자료 저장 실패";
        throw err;
      }
    };
    const file = el("input");
    file.type = "file";
    file.accept = "image/*,video/*";
    file.multiple = true;
    file.hidden = true;
    file.onchange = async () => {
      try {
        await add(Array.from(file.files));
      } catch (err) {
        problem(err);
      } finally {
        file.value = "";
      }
    };
    const actions = el("div", "capture-actions");
    // What the camera on the first screen does with this note.
    const shots = {
      capture: async (file) => (await add([file], { showThumbnails: false }))[0],
      photoNote: async (photo, text) => {
        await commit(ctx, record => {
          const target = record.entries.find(item => item.id === entry.id);
          if (record.deletedAt || !target?.media.some(item => item.id === photo.id))
            throw Error("기록에서 해당 사진을 찾을 수 없습니다.");
          const line = "사진 " + photo.number + " · " + text;
          target.text = target.text ? target.text + "\n" + line : line;
        });
        area.value = ctx.record.entries.find(item => item.id === entry.id).text;
        state.textContent = savedNow();
        syncHome();
      },
      editPhoto: (previous, image) => queued(async () => {
        const kept = await saveMarked(ctx, entry.id, previous, image);
        scheduleSync();
        syncHome();
        return kept;
      }),
    };
    let useFileInput = false;
    async function openSystemPicker() {
      if (!useFileInput && typeof window.showOpenFilePicker === "function") {
        let handles;
        try {
          handles = await chooseMediaHandles();
        } catch (error) {
          if (error.name === "AbortError") return;
          useFileInput = true;
          if (navigator.userActivation?.isActive === false) {
            notice("갤러리를 다시 눌러 사진과 영상을 선택하세요.");
            return;
          }
        }
        if (handles) {
          try {
            await add(await Promise.all(handles.map(handle => handle.getFile())));
          } catch (error) {
            problem(error);
          }
          return;
        }
      }
      try {
        if (file.showPicker) file.showPicker();
        else file.click();
      } catch (error) {
        problem(error);
      }
    }
    // The gallery always opens the phone's own picker.
    const openGallery = () => openSystemPicker();
    const gallery = button("갤러리", openGallery, "btn gallery-btn");
    gallery.dataset.openGallery = "";
    gallery.dataset.galleryPicker = "";
    gallery.prepend(el("i", "gallery-icon"));
    const documents = el("input");
    documents.type = "file";
    documents.multiple = true;
    documents.hidden = true;
    documents.onchange = async () => {
      try { await add(Array.from(documents.files)); } catch (err) { problem(err); }
      finally { documents.value = ""; }
    };
    const attach = button("파일 추가", () => documents.click(), "btn attach-btn");
    // A PC has no camera or phone gallery. Files are chosen, dropped or pasted there.
    actions.append(...(desktop ? [attach] : [gallery, attach]));
    ctx.addFiles = (files) => add(files);
    if (atHome) {
      const top = el("div", "home-note-head");
      top.append(el("span", "", existing ? "보탤 메모" : "메모"), state);
      // "노트 마치기" ends this note: what was shot is saved first, then a new note opens.
      // A note ended by mistake is taken up again from the notice.
      const finish = async () => {
        if (camera && !(await camera.settle())) return;
        await queue;
        const written = ctx.record.entries.find((item) => item.id === entry.id);
        if (!written || !(written.text.trim() || written.media.length)) return notice("저장할 내용이 없습니다");
        const id = ctx.record.id;
        setPref("field.draft", "");
        await go("write", { fresh: true, replace: true });
        notice("새 노트를 시작했습니다", false,
          { label: "이전 노트 이어쓰기", run: () => go("detail", { record: { id }, mode: "append" }) });
      };
      // Text is saved as it is typed, so the memo box only goes back to the camera, on the same note.
      // The note is ended on the camera screen. Without a camera the memo box is the first screen and ends it.
      const close = button([icon("camt"), "카메라로"], () => closeMemo(), "bar-btn");
      close.dataset.closeMemo = "";
      const done = button([icon("ok"), "노트 마치기"], submitAction(finish), "bar-btn finish");
      done.dataset.finish = "";
      // Without a camera the storage is opened from beside the memo box.
      const store = tool("img", "이 노트의 자료", () => homeCtx.openStore());
      store.dataset.openStore = "";
      const storeCount = el("span", "count-badge");
      storeCount.dataset.storeCount = "";
      store.append(storeCount);
      const foot = el("div", "home-note-bar");
      foot.append(store, el("span", "bar-space"), close, done);
      view.replaceChildren(top, area, retryBox, foot);
      const storeHead = el("div", "home-store-head");
      const closeStore = button("닫기", () => home.classList.remove("storing"), "text-btn");
      closeStore.dataset.closeStore = "";
      storeHead.append(el("strong", "", "이 노트의 자료"), closeStore);
      const pick = el("div", "home-pick");
      // A photo is drawn on from the pictures taken since the camera opened.
      const drawOn = button([icon("pen"), "방금 찍은 사진에 표시"], () => {
        home.classList.remove("storing");
        camera?.review();
      }, "home-item");
      drawOn.dataset.openShots = "";
      const fromGallery = button([icon("img"), "갤러리에서 가져오기"], openGallery, "home-item");
      fromGallery.dataset.openGallery = "";
      fromGallery.dataset.galleryPicker = "";
      const addFile = button([icon("clip"), "파일 추가"], () => documents.click(), "home-item attach-btn");
      pick.append(drawOn, fromGallery, addFile);
      homeStore.replaceChildren(storeHead, mediaBox, pick, file, documents);
      homeCtx = {
        ...shots,
        existing,
        finish,
        openStore: () => {
          drawOn.hidden = !camera?.hasShots;
          refreshMedia();
          home.classList.add("storing");
        },
        get record() { return ctx.record; },
        text: () => area.value,
        media: () => ctx.record.entries.find((item) => item.id === entry.id)?.media || [],
        refresh: refreshMedia,
        discard: async () => {
          if (camera && !(await camera.settle())) return;
          // A save may still be running. Nothing has been saved for an untouched new memo.
          await queue;
          if (ctx.record.revision) await moveToTrash([ctx.record.id]);
          setPref("field.draft", "");
          await go("write", { fresh: true, replace: true });
        },
      };
      home.dataset.recordId = record.id;
      refreshMedia();
      syncHome();
      return;
    }
    panel.append(bar, area, retryBox, mediaBox, actions, file, documents);
    if (existing) panel.classList.add("append");
    if (history?.childElementCount) view.append(history);
    view.append(panel);
    refreshMedia();
    if (!existing) {
      const more = el("div", "record-tools");
      more.append(button(desktop ? "이 노트 삭제하기" : "이 메모 버리기", submitAction(async () => {
        // A save may still be running. Nothing has been saved for an untouched new memo.
        await queue;
        if (ctx.record.revision) await moveToTrash([ctx.record.id]);
        await go(desktop ? "list" : "write", { fresh: true });
      }), "text-btn danger"));
      view.append(more);
      if (!matchMedia("(pointer: coarse)").matches) area.focus({ preventScroll: true });
    }
  }
  // A small round button that shows only an icon.
  function tool(name, label, action) {
    const item = button(icon(name), submitAction(action), "tool-btn");
    item.title = label;
    item.setAttribute("aria-label", label);
    return item;
  }
  async function copyText(record) {
    const words = record.entries.map((e) => e.text.trim()).filter(Boolean).join("\n\n");
    if (!words) return notice("복사할 글이 없습니다.");
    try {
      await navigator.clipboard.writeText(words);
    } catch {
      return notice("글을 복사하지 못했습니다. 브라우저에서 복사를 허용했는지 확인해 주세요.");
    }
    notice("글을 복사했습니다.");
  }
  // Reading a record on the phone: pictures, when it was written, the text, and one button to add to it.
  // A record in the trash is shown the same way, with restoring as its only action.
  function readView(record, view, { trashed = false } = {}) {
    detailId = record.id;
    const box = el("article", "record-read");
    box.dataset.recordId = record.id;
    const bar = el("div", "read-bar");
    // A record in the trash goes back to the trash only when it was opened there.
    // One that was deleted elsewhere while it was open goes back to the list.
    const home = trashed && window.history.state?.previous === "trash" ? "trash" : "list";
    const back = tool("left", "뒤로", () => window.history.state?.previous === home ? window.history.back() : go(home));
    back.dataset.back = "";
    bar.append(back, el("span", "bar-space"));
    if (!trashed) {
      const copy = tool("copy", "글 복사", () => copyText(record));
      copy.dataset.copy = "";
      const edit = tool("pen", "고치기", () => go("detail", { record, mode: "edit" }));
      edit.dataset.edit = "";
      const bin = tool("bin", "휴지통으로", async () => {
        await moveToTrash([record.id]);
        await go("list");
      });
      bin.dataset.trash = "";
      bar.append(copy, edit, bin);
    }
    box.append(bar);
    const items = record.entries.flatMap((e) => e.media);
    const grid = mediaTiles(items, loadImage);
    const lead = items.find((m) => m.kind === "photo") || items.find((m) => m.kind === "video");
    if (lead) {
      // The large picture opens the same viewer as its small tile.
      const hero = button("", () => grid.children[items.indexOf(lead)].querySelector(".asset-button").click(), "hero");
      hero.setAttribute("aria-label", mediaLabel(lead) + " 크게 보기");
      if (lead.kind === "photo") {
        const img = el("img");
        img.alt = "";
        hero.append(img);
        loadImage(img, lead);
      } else hero.append(el("span", "play-icon", "▶"));
      box.append(hero);
    }
    if (items.length) box.append(grid);
    const summary = mediaSummary(record);
    const left = trashed && clearsTrash ? daysLeft(record.deletedAt) : null;
    const facts = trashed ? (left == null ? [] : [left ? left + "일 남음" : "오늘 지워짐"]) : summary === "글만" ? [] : [summary];
    box.append(el("p", "read-meta", [readStamp(record.recordedAt), ...facts].join(" · ")));
    const body = el("div", "read-text");
    const texts = record.entries.map((e) => e.text.trim()).filter(Boolean);
    for (const text of texts) body.append(el("p", "", text));
    if (!texts.length) body.append(el("p", "none", "글 없음"));
    box.append(body);
    const action = el("div", "read-action");
    if (trashed) {
      const note = el("p", "read-only-note");
      note.append(icon("bin"), "휴지통에 있는 기록입니다. 복구하면 고칠 수 있습니다.");
      box.append(note);
      action.append(button([icon("back"), "복구"], submitAction(async () => {
        await go("trash");
        await restore([record.id]);
      }), "btn primary"));
    } else action.append(button([icon("camt"), "이어서 기록"], submitAction(() => go("detail", { record, mode: "append" })), "btn primary"));
    box.append(action);
    view.append(box);
  }
  // Changing a record: one text box per memo, saved as it is typed, with the attachments and the date.
  // The phone opens this from "고치기" and leaves with "완료". The PC shows a record this way from the start (inline).
  function editView(record, view, { inline }) {
    const ctx = { record, unsaved: false, started: true, customMetadata: false };
    editor = ctx;
    detailId = record.id;
    const box = el("article", "record-edit");
    box.dataset.recordId = record.id;
    const done = savedNow();
    const state = el("span", "save-state");
    state.setAttribute("role", "status");
    const when = button("", () => editRecordTime(ctx, showTime), "record-time");
    when.dataset.recordTime = "";
    when.title = "기록 일시 수정";
    function showTime() {
      when.textContent = readStamp(ctx.record.recordedAt);
      when.setAttribute("aria-label", "기록 일시 수정, " + when.textContent);
    }
    showTime();
    const bar = el("div", inline ? "read-bar" : "edit-bar");
    const facts = el("span", "record-facts");
    if (inline) {
      const copy = tool("copy", "글 복사", () => copyText(ctx.record));
      copy.dataset.copy = "";
      copy.classList.add("copy-text");
      const bin = tool("bin", "휴지통으로 옮기기", async () => {
        await queue;
        await moveToTrash([ctx.record.id]);
        await go("list");
      });
      bin.dataset.trash = "";
      bar.append(when, facts, state, copy, bin);
    } else {
      const finish = button("완료", submitAction(async () => {
        await queue;
        const route = window.history.state;
        return route?.mode === "edit" && route.previous === "detail" ? window.history.back() : go("detail", { record: ctx.record });
      }), "btn primary");
      finish.dataset.done = "";
      bar.append(el("strong", "", "고치는 중"), finish);
      const line = el("div", "edit-meta");
      line.append(when, state);
      box.append(bar, line);
    }
    if (inline) box.append(bar);
    const retryBox = el("div", "save-retry");
    ctx.retryBox = retryBox;
    retryBox.hidden = true;
    // Memos whose latest text is not saved yet, each with the call that saves it again.
    const waiting = new Map();
    retryBox.append(button("메모 다시 저장", () => { for (const again of [...waiting.values()]) again(); }, "btn"));
    const entries = record.entries.length ? record.entries : [newEntry()];
    for (const [index, entry] of entries.entries()) {
      if (index) box.append(el("p", "entry-time", longDate(entry.at) + " " + shortTime(entry.at) + " 추가"));
      const area = el("textarea", "memo entry-memo");
      area.dataset.entryId = entry.id;
      area.setAttribute("aria-label", index ? "덧붙인 메모 " + index : "메모");
      area.value = entry.text;
      const saveText = () => {
        const value = area.value;
        waiting.set(entry.id, saveText);
        ctx.unsaved = true;
        state.textContent = "저장 중…";
        commit(ctx, (r) => { ensureEntry(r, entry).text = value; }).then(() => {
          if (area.value !== value) return;
          waiting.delete(entry.id);
          if (waiting.size) return;
          ctx.unsaved = false;
          retryBox.hidden = true;
          state.textContent = done;
        }, () => {
          if (area.value !== value) return;
          retryBox.hidden = false;
          state.textContent = "저장 실패";
        });
      };
      area.oninput = saveText;
      box.append(area);
    }
    box.append(retryBox);
    const mediaBox = el("div", "current-media");
    const owner = (m) => ctx.record.entries.find((e) => e.media.some((item) => item.id === m.id))?.id;
    const picker = el("input");
    picker.type = "file";
    picker.multiple = true;
    picker.hidden = true;
    const addCell = button([icon("plus"), "파일 추가"], () => picker.click(), "add-file");
    const showMedia = () => {
      const grid = mediaTiles(ctx.record.entries.flatMap((e) => e.media), loadImage, (m) => removeAttachment(ctx, owner(m), m),
        (m) => markPhoto(ctx, owner(m), m, showMedia));
      const summary = mediaSummary(ctx.record);
      facts.textContent = summary === "글만" ? "" : summary;
      // A PC has no camera or phone gallery. Files are chosen, dropped or pasted there.
      if (inline) grid.append(addCell);
      mediaBox.replaceChildren(grid);
    };
    // New files join the last memo.
    const add = async (files) => {
      if (!files.length) return;
      state.textContent = "자료 저장 중…";
      const target = ctx.record.entries.at(-1) || entries[0];
      try {
        await queued(async () => {
          ctx.record = await addFiles(ctx.record, target.id, files, target);
          ctx.saved?.();
          remember(ctx.record);
        });
        state.textContent = done;
        showMedia();
        listChanged();
        scheduleSync();
      } catch (err) {
        state.textContent = "자료 저장 실패";
        throw err;
      }
    };
    ctx.addFiles = add;
    picker.onchange = async () => {
      try { await add(Array.from(picker.files)); } catch (err) { problem(err); }
      finally { picker.value = ""; }
    };
    showMedia();
    box.append(mediaBox, picker);
    view.append(box);
    if (inline && !staticSample) {
      const requests = document.createElement("agent-requests");
      // The request names the exact version on screen, so it follows every save made here.
      ctx.saved = () => {
        requests.displayedRecord = ctx.record;
        requests.setAttribute("record-id", ctx.record.id);
        requests.setAttribute("record-title", ctx.record.title);
        requests.setAttribute("revision", ctx.record.revision);
      };
      ctx.saved();
      view.append(requests);
    }
  }
  // Moving to the trash does not ask: the notice that follows takes it back.
  async function moveToTrash(ids) {
    const now = new Date().toISOString();
    await queued(async () => {
      for (const id of ids) await updateRecord(id, (r) => { r.deletedAt = now; });
    });
    scheduleSync();
    notice(ids.length > 1 ? ids.length + "개를 휴지통으로 옮겼습니다" : "휴지통으로 옮겼습니다", false,
      { label: "되돌리기", run: () => restore(ids, { quiet: true }) });
  }
  // Only the trash mark is cleared, so whatever else changed in the record meanwhile stays.
  async function restore(ids, { quiet = false } = {}) {
    await queued(async () => {
      for (const id of ids) await updateRecord(id, (r) => { r.deletedAt = null; });
    });
    scheduleSync();
    await refreshList?.();
    if (!quiet) notice(ids.length + "개를 복구했습니다", false, { label: "보기",
      run: () => ids.length === 1 ? go("detail", { record: { id: ids[0] } }) : go("list") });
  }
  // The phone clears a record thirty days after it went to the trash. The PC and the server keep it.
  // A record whose deletion has not reached the server stays, or the PC would never learn it was deleted.
  async function purgeExpired() {
    if (!clearsTrash) return 0;
    const old = expired(await listRecords());
    if (!old.length) return 0;
    const { removable } = await trashState(old);
    return removable.length ? purgeRecords(removable) : 0;
  }
  async function trashState(targets) {
    const removable = [], waiting = [];
    for (const { id } of targets) {
      const record = await getRecord(id);
      if (!record?.deletedAt) continue;
      (staticSample || deliveryState(record) === "sent" ? removable : waiting).push(id);
    }
    return { removable, waiting };
  }
  // A marked photo never replaces the photo it was drawn on: it is kept beside it as a new photo.
  // Drawing again on a marked copy replaces that copy. Returns the marked photo.
  async function saveMarked(ctx, entryId, previous, image) {
    ctx.record = previous.marked
      ? await replacePhoto(ctx.record.id, entryId, previous.id, image)
      : await addMarkedPhoto(ctx.record.id, entryId, previous.id, image);
    ctx.saved?.();
    remember(ctx.record);
    const url = previous.marked && urls.get(previous.id);
    if (url) {
      URL.revokeObjectURL(url);
      urls.delete(previous.id);
    }
    const media = ctx.record.entries.find((item) => item.id === entryId).media;
    return previous.marked ? media.find((item) => item.kind === "photo" && item.number === previous.number)
      : media[media.findIndex((item) => item.id === previous.id) + 1];
  }
  // Draws on a photo already in the note, as on one just taken.
  async function markPhoto(ctx, entryId, m, after) {
    try {
      let source = await getBlob(m.id);
      // A photo from another device is read from the server.
      if (!source && !staticSample) {
        const response = await fetch(apiPath("media/" + encodeURIComponent(m.id)), { credentials: "same-origin" });
        if (response.ok) source = await response.blob();
      }
      if (!source) return notice("이 사진을 열 수 없습니다.", true);
      const { openPhotoMarkup } = await import("./photo-markup.js");
      await openPhotoMarkup({
        source,
        onSave: async ({ blob, marks }) => {
          if (!marks.length) return;
          await queued(() => saveMarked(ctx, entryId, m, blob));
          listChanged();
          scheduleSync();
          after();
        },
      });
    } catch (error) {
      problem(error);
    }
  }
  function removeAttachment(ctx, entryId, m) {
    const { d, body } = dialog(mediaLabel(m) + "을 기록에서 뺄까요?");
    body.append(
      el("p", "hint", "촬영 원본과 갤러리에서 가져온 파일은 그대로 보관됩니다."),
      button(
        "기록에서 빼기",
        submitAction(async () => {
          await commit(ctx, (r) => {
            const e = r.entries.find((i) => i.id === entryId);
            e.media = e.media.filter((item) => item.id !== m.id);
          });
          d.close();
          // Stay on the screen where the attachment was removed.
          await go(page, { refresh: true, record: ctx.record, mode: detailMode });
        }),
        "btn",
      ),
    );
  }
  function editRecordTime(ctx, refreshHeading) {
    const { d, body } = dialog("기록 일시 수정");
    const date = el("input", "field");
    date.type = "datetime-local";
    date.step = "1";
    date.required = true;
    const dt = new Date(ctx.record.recordedAt);
    date.value =
      dayOf(dt) +
      "T" +
      [dt.getHours(), dt.getMinutes(), dt.getSeconds()]
        .map((v) => String(v).padStart(2, "0"))
        .join(":");
    date.setAttribute("aria-label", "기록 일시");
    body.append(
      date,
      button(
        "적용",
        submitAction(async () => {
          if (!date.reportValidity()) return;
          const stamp = new Date(date.value).toISOString();
          const change = (r) => {
            if (r.title === defaultTitle(r.recordedAt)) r.title = defaultTitle(stamp);
            if (r.entries[0]?.at === r.recordedAt) r.entries[0].at = stamp;
            r.recordedAt = stamp;
          };
          ctx.customMetadata = true;
          if (ctx.record.revision || ctx.started) await commit(ctx, change);
          else change(ctx.record);
          refreshHeading();
          d.close();
        }),
        "btn primary",
      ),
    );
  }
  // Holding a row for half a second starts selecting. While selecting, a tap ticks or unticks a row.
  function pressToSelect(rows, open) {
    let press = null;
    const cancel = () => {
      clearTimeout(press?.timer);
      press = null;
    };
    const toggle = (id) => {
      if (!selection.delete(id)) selection.add(id);
      if (selection.size) showSelection?.();
      else window.history.back();
    };
    rows.onpointerdown = (event) => {
      const row = event.target.closest(".record-row");
      // The row for a note still being written has no record behind it.
      const id = row?.parentNode.dataset.id;
      if (!id || event.button) return;
      clearTimeout(press?.timer);
      // The click that ends a long press is ignored however late it comes. The next press counts again.
      skipClick = false;
      // The release may land outside the list, which moves when the selection bar appears.
      for (const type of ["pointerup", "pointercancel"]) addEventListener(type, cancel, { once: true });
      press = { x: event.clientX, y: event.clientY, timer: setTimeout(() => {
        press = null;
        skipClick = true;
        if (selection) toggle(id);
        else beginSelection(id).catch(problem);
      }, 500) };
    };
    // A finger that moves is scrolling.
    rows.onpointermove = (event) => {
      if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) cancel();
    };
    rows.onpointerleave = () => { if (press) cancel(); };
    rows.oncontextmenu = (event) => {
      if (selection || skipClick || press) event.preventDefault();
    };
    rows.onclick = (event) => {
      const id = event.target.closest(".record-row")?.parentNode.dataset.id;
      if (!id) return;
      // A click from the keyboard (detail 0) never ends a long press.
      if (skipClick && event.detail) { skipClick = false; return; }
      if (selection) toggle(id);
      else open(id).catch(problem);
    };
  }
  async function beginSelection(id) {
    // On the PC the open record closes first, so the other pane can say how many are selected.
    if (desktop && (page === "detail" || page === "write")) await go(paneTrash ? "trash" : "list", { refresh: true });
    if (editor) return;
    selection = new Set([id]);
    // Going back stops selecting instead of leaving the list.
    window.history.pushState({ ...window.history.state, selecting: true }, "");
    showSelection?.();
  }
  // The bar that replaces the list's heading while selecting, and the button that acts on the selected records.
  function selectionBar(view, rows, hide, act, label) {
    const bar = el("div", "select-bar");
    const count = el("strong");
    const close = button(icon("x"), () => window.history.back(), "select-close");
    close.setAttribute("aria-label", "고르기 그만두기");
    bar.append(close, count);
    view.prepend(bar);
    showSelection = () => {
      const size = selection?.size || 0;
      bar.hidden = act.hidden = !selection;
      for (const part of hide) part.hidden = !!selection;
      rows.classList.toggle("selecting", !!selection);
      count.textContent = size + "개 선택";
      act.replaceChildren(...label(size));
      for (const line of rows.querySelectorAll(".tl")) line.classList.toggle("sel", !!selection?.has(line.dataset.id));
      if (desktop && (page === "list" || page === "trash")) app.querySelector(".pane-detail")?.replaceChildren(
        emptyState(selection ? "기록 " + size + "개를 골랐습니다" : "왼쪽에서 기록을 고르세요"));
    };
    showSelection();
  }
  // The record list and the trash share one look: day headings, a time line, one box per record.
  async function listings(trash, token, view) {
    let records = await listRecords();
    if (token !== generation) return;
    const back = button([icon("left"), "기록 목록"], submitAction(() => go("list")), "text-btn back-link");
    back.dataset.back = "";
    const head = el("header", "page-title");
    head.append(el("h1", "", trash ? "휴지통" : "기록 목록"));
    if (!desktop && !trash) {
      head.classList.add("with-back");
      head.prepend(backHome());
    }
    const note = el("p", "trash-note", !clearsTrash ? "서버에서는 지우지 않습니다. 언제든 복구할 수 있습니다"
      : "30일이 지나면 이 휴대폰에서 지워집니다");
    const search = el("input", "record-search");
    search.type = "search";
    search.placeholder = trash ? "휴지통에서 검색" : "메모, 파일 이름 검색";
    search.setAttribute("aria-label", trash ? "휴지통 검색" : "기록 검색");
    // On the phone the trash is searched afresh each time it is opened. The PC searches from its top bar.
    let query = trash ? (desktop ? trashQuery : "") : listQuery;
    search.value = query;
    const filter = el("div", "list-controls");
    filter.append(search);
    const rows = el("div", trash ? "records trash" : "records");
    const above = [...(trash ? [back, head, note] : desktop ? [] : [head]), ...(desktop ? [] : [filter])];
    view.append(...above, rows);
    const setQuery = (value) => {
      query = value;
      if (trash) trashQuery = value;
      else listQuery = value;
      renderRows();
    };
    if (desktop) applyQuery = setQuery;
    const stamp = (r) => trash ? r.deletedAt : lastAt(r);
    function renderRows() {
      const all = records.filter((r) => !!r.deletedAt === trash).sort((a, b) => stamp(b).localeCompare(stamp(a)));
      const words = query.trim();
      const now = Date.now();
      rows.replaceChildren();
      // On the PC a new note sits beside the list: a placeholder row until it has something saved, then its own row.
      const writing = desktop && !trash && page === "write";
      const current = writing ? editor?.record.revision && editor.record.id : openId;
      if (writing && !current && !words) {
        const line = el("div", "tl new draft");
        const box = el("div", "record-row");
        const mark = el("span", "th");
        mark.append(icon("pen"));
        const body = el("span", "bd");
        body.append(el("span", "l1", "새 노트"), el("span", "l2", "쓰는 중"));
        box.append(mark, body);
        line.append(el("time", "tm", "지금"), box);
        rows.append(line);
      }
      let lastDay;
      for (const r of all) {
        if (!matches(r, words)) continue;
        const at = stamp(r);
        if (lastDay !== dayOf(at)) {
          lastDay = dayOf(at);
          rows.append(el("h2", "record-day", !trash ? dayHeading(at, now) : lastDay === dayOf(now) ? "오늘 지움"
            : new Date(at).toLocaleDateString("ko-KR", { month: "long", day: "numeric" }) + " 지움"));
        }
        const left = trash && clearsTrash ? daysLeft(at, now) : null;
        const row = recordRow(r, { newest: !trash && r === all[0] && !(writing && !current), loadThumb: loadImage,
          note: left == null ? undefined : (left ? left + "일 남음" : "오늘 지워짐") + " · " + mediaSummary(r) });
        if (r.id === current) row.querySelector(".record-row").setAttribute("aria-pressed", "true");
        if (selection?.has(r.id)) row.classList.add("sel");
        rows.append(row);
      }
      if (rows.childElementCount) return;
      if (words) {
        const none = emptyState("'" + words + "'" + subjectMark(words) + " 들어간 기록이 없습니다");
        none.append(button("검색 지우기", () => {
          search.value = "";
          if (topSearch) topSearch.value = "";
          setQuery("");
          (topSearch || search).focus();
        }, "text-btn"));
        rows.append(none);
      } else if (trash) rows.append(emptyState("휴지통이 비어 있습니다."));
      else rows.append(desktop
        ? emptyState("아직 기록이 없습니다", "휴대폰으로 찍은 기록이 여기에 모입니다. PC에서는 위쪽 '새 노트'로 씁니다.")
        : emptyState("아직 기록이 없습니다", "촬영하거나 메모를 써서 첫 기록을 남겨 보세요."));
    }
    search.oninput = () => setQuery(search.value);
    renderRows();
    const foot = el("div", "list-foot");
    const binLabel = el("span");
    // The trash is not an everyday screen, so it is reached from the end of the list.
    const bin = button([icon("bin"), binLabel], submitAction(() => go("trash")), "text-btn");
    bin.dataset.openTrash = "";
    const countBin = () => {
      const count = records.filter((r) => r.deletedAt).length;
      binLabel.textContent = "휴지통" + (count ? " " + count : "");
    };
    countBin();
    const act = button("", submitAction(async () => {
      const ids = [...selection];
      if (trash) {
        window.history.back();
        await restore(ids);
      } else {
        await moveToTrash(ids);
        window.history.back();
      }
    }), trash ? "btn primary select-action" : "btn danger select-action");
    foot.append(trash ? el("span") : bin, act);
    view.append(foot);
    pressToSelect(rows, (id) => go("detail", { record: { id } }));
    selectionBar(view, rows, above, act,
      (count) => trash ? [icon("back"), "복구 " + count] : [icon("bin"), "삭제 " + count]);
    refreshList = async () => {
      const latest = await listRecords();
      if (!rows.isConnected) return;
      records = latest;
      renderRows();
      countBin();
    };
    if (view === app) window.scrollTo(0, trash ? 0 : listScroll);
    else view.scrollTop = listScroll;
  }
  // A sheet that offers a few values and closes on the one picked. Gives null when it is closed without picking.
  function chooser(title, options, current) {
    return new Promise((resolve) => {
      const { d, body } = dialog(title);
      d.classList.add("choose");
      let picked = null;
      for (const option of options) {
        const line = button(option.label, () => { picked = option.value; d.close(); }, "choose-row");
        line.dataset.value = option.value;
        if (option.value === current) {
          line.setAttribute("aria-current", "true");
          line.append(icon("ok"));
        }
        body.append(line);
      }
      d.addEventListener("click", (event) => { if (event.target === d) d.close(); });
      d.addEventListener("close", () => resolve(picked));
    });
  }
  // Settings are rows in a few boxes: the name on the left, the value in grey on the right.
  // A row that can be changed is a button; one that only shows something is not.
  async function settings(token) {
    const head = el("header", "page-title");
    head.append(el("h1", "", "설정"));
    if (desktop) {
      const back = tool("left", "뒤로", () => {
        const from = window.history.state?.previous;
        return from && from !== "settings" ? window.history.back() : go("list");
      });
      back.dataset.back = "";
      head.classList.add("with-back");
      head.prepend(back);
    } else {
      head.classList.add("with-back");
      head.prepend(backHome());
    }
    app.append(head);
    const group = (title) => {
      const box = el("section", "set");
      box.append(el("h2", "t", title));
      app.append(box);
      return box;
    };
    const row = (box, label, action) => {
      const r = action ? button("", submitAction(action), "r") : el("div", "r");
      const v = el("span", "v");
      r.append(el("span", "", label), v);
      if (action) r.append(icon("right"));
      box.append(r);
      return { r, v };
    };
    const store = (key, value) => localStorage.setItem(storageKey(key), value);
    // The PC starts on the record list where the phone starts on a new memo.
    const starts = [{ value: "new", label: desktop ? "기록 목록" : "새 메모" }, { value: "resume", label: "직전 기록" }];
    const startNow = () => pref("field.start") === "resume" ? "resume" : "new";
    // The phone always opens on its first screen, so only the PC chooses.
    if (desktop) {
      const start = row(group("시작"), "앱을 열 때", async () => {
        const value = await chooser("앱을 열 때", starts, startNow());
        if (!value) return;
        store("field.start", value);
        showStart();
      });
      start.r.dataset.set = "start";
      const showStart = () => { start.v.textContent = starts.find((s) => s.value === startNow()).label; };
      showStart();
    }
    // Camera, gallery and capture storage belong to the phone.
    if (!desktop) {
      const shooting = group("촬영");
      // On, each picture and video is also downloaded to the phone. A folder chosen in earlier releases counts as on.
      const copies = [{ value: "off", label: "끔" }, { value: "download", label: "켬" }];
      const copyNow = () => shoot.copy === "off" ? "off" : "download";
      const ways = [{ value: "fast", label: "빠른 연속 촬영" }, { value: "sharp", label: "고화질 · 한 장씩" }];
      let shoot = { copy: "off", folder: "", writable: false, sharp: false };
      const copy = row(shooting, "내 폰에도 저장", async () => {
        const value = await chooser("내 폰에도 저장", copies, copyNow());
        if (!value || value === copyNow()) return;
        await setPhoneCopy(value);
        await showShooting();
      });
      copy.r.dataset.set = "copy";
      const way = row(shooting, "촬영 방식", async () => {
        const value = await chooser("촬영 방식", ways, shoot.sharp ? "sharp" : "fast");
        if (!value) return;
        await setPhotoQuality(value === "sharp");
        await showShooting();
      });
      way.r.dataset.set = "quality";
      async function showShooting() {
        shoot = await cameraSettings();
        copy.v.textContent = copies.find((o) => o.value === copyNow()).label;
        way.v.textContent = ways[shoot.sharp ? 1 : 0].label;
      }
      try {
        await showShooting();
      } catch (error) {
        problem(error);
      }
      if (token !== generation) return;
      const space = group("저장 공간");
      const usage = row(space, "이 앱이 쓰는 공간");
      usage.v.textContent = "확인하는 중…";
      const originals = row(space, "보관한 촬영 원본", () => {
        const { d, body } = dialog("보관한 촬영 원본을 비울까요?");
        body.append(
          el("p", "hint", "기록에 담긴 사진과 영상은 그대로 남습니다. 기록에서 뺀 촬영물과 표시를 넣기 전 원본은 지워집니다." +
            (staticSample ? "" : " 서버가 받은 원본은 자동으로 비웁니다.")),
          button("원본 비우기", submitAction(async () => {
            await clearOriginals();
            d.close();
            await showSpace();
            notice("보관한 촬영 원본을 비웠습니다.");
          }), "btn danger"),
        );
      });
      originals.r.dataset.clearOriginals = "";
      const megabytes = (bytes) => bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(1) + " GB"
        : Math.max(bytes ? 0.1 : 0, bytes / 1024 ** 2).toFixed(1) + " MB";
      async function showSpace() {
        const [estimate, kept] = await Promise.all([
          navigator.storage?.estimate?.().catch(() => null),
          originalsSummary().catch(() => ({ count: 0, bytes: 0 })),
        ]);
        // Only what the app uses. The browser's quota is not the phone's free space, so it is not shown.
        usage.v.textContent = typeof estimate?.usage === "number" ? megabytes(estimate.usage) : "알 수 없음";
        originals.v.textContent = kept.count ? kept.count + "개 · " + megabytes(kept.bytes) : "없음";
        // With nothing kept there is nothing to clear, so the row only shows.
        originals.r.disabled = !kept.count;
      }
      await showSpace();
      if (token !== generation) return;
    }
    const server = group(staticSample ? "보관" : "서버");
    const link = row(server, staticSample ? "기록 보관" : "연결 상태");
    const dot = el("i", "dot");
    const stateText = el("span");
    stateText.dataset.serverState = "";
    link.v.append(dot, stateText);
    if (staticSample) {
      stateText.textContent = "이 브라우저에만";
      server.append(el("p", "hint", "메모와 첨부는 지금 쓰는 브라우저에만 저장됩니다. 다른 기기와는 동기화되지 않습니다."));
      return;
    }
    stateText.textContent = "확인하는 중…";
    try {
      const res = await fetch(apiPath("status"), {
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });
      const s = await res.json();
      if (token !== generation) return;
      stateText.textContent = s.mode === "disabled" ? "기록을 받지 않음" : s.ready ? "연결됨" : "기기 연결 필요";
      dot.classList.toggle("on", s.mode !== "disabled" && !!s.ready);
      if (s.mode === "disabled") server.append(el("p", "hint", "이 서버는 기록을 받지 않습니다. 기록은 이 기기에만 저장됩니다."));
      if (s.requiresPairing && !s.authenticated)
        server.append(
          pairingForm(() => {
            scheduleSync();
            go("settings");
          }),
        );
    } catch {
      if (token !== generation) return;
      stateText.textContent = "연결 대기";
      server.append(el("p", "hint", "지금은 서버에 닿지 않습니다. 이 기기에 기록할 수 있습니다."));
    }
  }
  frame();
  addEventListener("online", scheduleSync);
  // Moving from mobile data to the office Wi-Fi does not always raise "online".
  navigator.connection?.addEventListener?.("change", scheduleSync);
  addEventListener("popstate", event => {
    const route = event.state;
    // Back from the memo box over the camera closes it, on the same note.
    if (home.classList.contains("writing") && home.dataset.mode === "camera" && !route?.memo) {
      writeMemo(false);
      return;
    }
    if (selection) {
      selection = null;
      showSelection?.();
      refreshList?.().catch(problem);
      return;
    }
    if (!route?.page) return;
    go(route.page, { fromHistory: true, routeKey: route.key, record: route.recordId ? { id: route.recordId } : null,
      mode: route.mode }).catch(problem);
  });
  addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || document.querySelector("dialog[open]")) return;
    if (top?.querySelector(".pc-menu")) closeMenu();
    else if (selection) window.history.back();
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) scheduleSync();
  });
  if (desktop) {
    // "직전 기록" as the PC's first screen opens that record. Otherwise the PC starts on the record list.
    const last = pref("field.start") === "resume" && pref("field.last") ? await getRecord(pref("field.last")) : null;
    if (last && !last.deletedAt) await go("detail", { initial: true, record: last });
    else await go("list", { initial: true });
  } else {
    // The phone opens on its first screen, with the note that was being written if there was one.
    const unfinished = pref("field.draft") ? await getRecord(pref("field.draft")) : null;
    const first = unfinished?.entries[0];
    if (first && !unfinished.deletedAt) {
      draft = { record: unfinished, existing: false, entryId: first.id, activeEntry: first, started: true,
        customMetadata: false, scroll: 0, cursor: first.text.length, end: first.text.length };
    }
    await go("write", { initial: true });
  }
  purgeExpired().then((removed) => removed && refreshList?.()).catch(problem);
  scheduleSync();
  // Resizing the PC window across the boundary redraws the same screen in the other layout.
  wideWindow.addEventListener("change", () => {
    const wide = wideWindow.matches && !phoneLayout;
    if (wide === desktop) return;
    desktop = wide;
    document.body.classList.toggle("wide", desktop);
    frame();
    go(page, { refresh: true, record: detailId ? { id: detailId } : null, mode: detailMode }).catch(problem);
  });
  // Files dropped or pasted anywhere go to the record on screen, or start a new memo.
  // While a window is open over the screen they are refused, so nothing lands in a record the user cannot see.
  const dropCue = document.querySelector("#dropCue");
  const covered = () => !!document.querySelector("dialog[open]");
  async function receive(files) {
    if (!files.length) return;
    if (!editor) await go("write", { fresh: true });
    await editor.addFiles(files);
  }
  addEventListener("dragover", (event) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    dropCue.textContent = editor ? "여기에 놓으면 이 기록에 붙습니다" : "여기에 놓으면 새 노트가 됩니다";
    dropCue.hidden = covered();
  });
  addEventListener("dragleave", (event) => {
    if (!event.relatedTarget) dropCue.hidden = true;
  });
  addEventListener("drop", (event) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    dropCue.hidden = true;
    if (covered()) return notice("열린 창을 닫은 뒤 파일을 놓아 주세요.");
    receive(Array.from(event.dataTransfer.files)).catch(problem);
  });
  addEventListener("paste", (event) => {
    const files = Array.from(event.clipboardData?.files ?? []);
    if (!files.length || covered()) return;
    event.preventDefault();
    receive(files).catch(problem);
  });
  installOfflineShell((apply) => {
    applyUpdate = apply;
    if (!noticeText) notice("");
  }).catch(() =>
    notice("오프라인 재실행 준비에 실패했습니다. 연결을 확인해 주세요."),
  );
}
