import { apiPath, staticSample, storageKey } from "./runtime.js";

const DATABASE = storageKey("hse-field-journal");
const RECORDS = "records";
const FILES = "files";
const UPLOADS = "uploads";
let database;
let destination;
let requestedPersistence = false;

function openDatabase() {
  if (database) return database;
  database = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(RECORDS, { keyPath: "id" });
      request.result.createObjectStore(FILES);
      request.result.createObjectStore(UPLOADS);
    };
    request.onerror = () => {
      database = undefined;
      reject(request.error);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        database = undefined;
      };
      resolve(db);
    };
  });
  return database;
}

function valueOf(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transaction(names, mode, work) {
  const db = await openDatabase();
  const options = mode === "readwrite" ? { durability: "strict" } : {};
  const tx = db.transaction(names, mode, options);
  const finished = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error ?? new Error("기기에 저장하는 중 문제가 발생했습니다."));
  });
  try {
    const [result] = await Promise.all([Promise.resolve().then(() => work(tx)), finished]);
    return result;
  } catch (error) {
    try { tx.abort(); } catch { /* The request may already have aborted the transaction. */ }
    if (error.name === "QuotaExceededError") {
      throw new Error("기기 저장 공간이 부족합니다. 공간을 확보한 뒤 다시 저장해 주세요.", { cause: error });
    }
    throw error;
  }
}

const pad = (value) => String(value).padStart(2, "0");

export function localDay(instant = new Date()) {
  const date = new Date(instant);
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join("-");
}

export function defaultTitle(instant = new Date()) {
  const date = new Date(instant);
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(pad).join(":");
  return "현장기록 " + localDay(date) + " " + time;
}

export function newEntry(at = new Date().toISOString()) {
  return { id: crypto.randomUUID(), at, text: "", media: [] };
}

export function newRecord() {
  const recordedAt = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    recordedAt,
    title: defaultTitle(recordedAt),
    entries: [newEntry(recordedAt)],
    deletedAt: null,
    revision: 0,
    syncedRevision: 0,
    lastNumber: { photo: 0, video: 0, audio: 0, file: 0 },
  };
}

export function ensureEntry(record, entry) {
  const saved = record.entries.find((item) => item.id === entry.id);
  if (saved) return saved;
  const copy = structuredClone(entry);
  record.entries.push(copy);
  return copy;
}

function mediaIn(record) {
  return record.entries.flatMap((entry) => entry.media);
}

function forDisplay(record) {
  if (record && destination) {
    record.syncedRevision = record.receipts?.["store:" + destination] ?? 0;
  }
  return record;
}

// "local": never left this device. "sent": the server confirmed this exact version. "pending": changes wait here.
export function deliveryState(record) {
  const receipts = Object.values(record.receipts ?? {});
  if (!receipts.length) return "local";
  const confirmed = destination ? record.receipts["store:" + destination] ?? 0 : Math.max(...receipts);
  return confirmed === record.revision ? "sent" : "pending";
}

function contentOf(record) {
  return JSON.stringify([record.title, record.recordedAt, record.deletedAt ?? null, record.entries.map((entry) =>
    [entry.id, entry.at, entry.text, entry.media.map((file) =>
      [file.id, file.name, file.type, file.kind, file.number])])]);
}

export async function getRecord(id) {
  const record = await transaction(RECORDS, "readonly", (tx) =>
    valueOf(tx.objectStore(RECORDS).get(id)));
  return forDisplay(record);
}

export async function listRecords() {
  const records = await transaction(RECORDS, "readonly", (tx) =>
    valueOf(tx.objectStore(RECORDS).getAll()));
  return records.map(forDisplay);
}

export function getBlob(id) {
  return transaction(FILES, "readonly", (tx) => valueOf(tx.objectStore(FILES).get(id)));
}

async function change(id, seed, mutate) {
  if (!requestedPersistence && navigator.storage?.persist) {
    requestedPersistence = true;
    navigator.storage.persist().catch(() => {});
  }
  const saved = await transaction([RECORDS, FILES], "readwrite", async (tx) => {
    const records = tx.objectStore(RECORDS);
    const files = tx.objectStore(FILES);
    const record = await valueOf(records.get(id)) ?? structuredClone(seed);
    if (!record || record.id !== id) throw new Error("기록을 찾을 수 없습니다.");
    const previous = mediaIn(record);
    const result = mutate(record, files);
    if (result && typeof result.then === "function") {
      throw new Error("저장할 변경 사항은 한 번에 적용해야 합니다.");
    }
    const remaining = new Set(mediaIn(record).map((item) => item.id));
    for (const item of previous) {
      if (!remaining.has(item.id)) files.delete(item.id);
    }
    record.revision += 1;
    records.put(record);
    return record;
  });
  return forDisplay(saved);
}

export function updateRecord(id, mutator, seed) {
  return change(id, seed, (record) => mutator(record));
}

// Permanently remove records and their attachment copies from this device.
export function purgeRecords(ids) {
  return transaction([RECORDS, FILES], "readwrite", async (tx) => {
    const records = tx.objectStore(RECORDS);
    const files = tx.objectStore(FILES);
    let removed = 0;
    for (const id of ids) {
      const record = await valueOf(records.get(id));
      if (!record?.deletedAt) continue;
      for (const item of mediaIn(record)) files.delete(item.id);
      records.delete(id);
      removed += 1;
    }
    return removed;
  });
}

const fileTypes = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
  gif: "image/gif", heic: "image/heic", heif: "image/heif", avif: "image/avif",
  mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", "3gp": "video/3gpp",
  webm: "video/webm", mkv: "video/x-matroska",
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", aac: "audio/aac",
  ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", flac: "audio/flac",
  pdf: "application/pdf",
};

function fileType(file) {
  const extension = file.name?.split(".").at(-1)?.toLowerCase();
  const declared = file.type?.split(";")[0].trim().toLowerCase();
  return declared && declared !== "application/octet-stream" ? declared : fileTypes[extension];
}

function mediaKind(type) {
  if (!type || type === "image/svg+xml" || !/^(image|video|audio)\/[a-z0-9][a-z0-9.+-]*$/.test(type)) return "file";
  if (type.startsWith("image/")) return "photo";
  return type.startsWith("video/") ? "video" : "audio";
}

export function mediaType(file) {
  const type = fileType(file);
  const kind = mediaKind(type);
  return file.size && (kind === "photo" || kind === "video") ? type : null;
}

export function addFiles(record, entryId, files, entrySeed) {
  const additions = Array.from(files, (file) => {
    if (!file.size) throw new Error("내용이 있는 파일을 선택해 주세요.");
    const declared = fileType(file);
    const kind = mediaKind(declared);
    const type = kind === "file" && declared !== "application/pdf" ? "application/octet-stream" : declared;
    return { file, type, kind };
  });
  if (!additions.length) return Promise.resolve(record);
  return change(record.id, record, (current, blobs) => {
    const entry = current.entries.find((item) => item.id === entryId)
      ?? (entrySeed?.id === entryId ? ensureEntry(current, entrySeed) : null);
    if (!entry) throw new Error("첨부할 메모를 찾을 수 없습니다.");
    for (const { file, type, kind } of additions) {
      const id = crypto.randomUUID();
      const number = (current.lastNumber[kind] ?? 0) + 1;
      current.lastNumber[kind] = number;
      entry.media.push({ id, kind, number, name: file.name || id, type });
      blobs.add(file.type === type ? file : file.slice(0, file.size, type), id);
    }
  });
}

export function replacePhoto(recordId, entryId, previousId, image) {
  const type = mediaType(image);
  if (!type?.startsWith("image/")) throw new Error("표시한 사진을 저장할 수 없습니다.");
  return change(recordId, undefined, (record, blobs) => {
    const entry = record.entries.find(item => item.id === entryId);
    const index = entry?.media.findIndex(item => item.id === previousId && item.kind === "photo") ?? -1;
    if (record.deletedAt || index < 0) throw new Error("사진이 삭제되었거나 다른 곳에서 변경되었습니다.");
    // Upload receipts refer to immutable file IDs. Keep the photo's position and number when its bytes change.
    const id = crypto.randomUUID();
    // "marked" keeps the untouched camera original on this phone after the server takes the marked copy.
    entry.media[index] = {...entry.media[index], id, type, marked: true};
    blobs.add(image.type === type ? image : image.slice(0, image.size, type), id);
  });
}

// A marked photo is kept beside the photo it was drawn on, which stays as it was.
// It takes the next photo number and sits right after its source.
export function addMarkedPhoto(recordId, entryId, sourceId, image) {
  const type = mediaType(image);
  if (!type?.startsWith("image/")) throw new Error("표시한 사진을 저장할 수 없습니다.");
  return change(recordId, undefined, (record, blobs) => {
    const entry = record.entries.find(item => item.id === entryId);
    const index = entry?.media.findIndex(item => item.id === sourceId && item.kind === "photo") ?? -1;
    if (record.deletedAt || index < 0) throw new Error("사진이 삭제되었거나 다른 곳에서 변경되었습니다.");
    const id = crypto.randomUUID();
    const number = (record.lastNumber.photo ?? 0) + 1;
    record.lastNumber.photo = number;
    const base = entry.media[index].name.replace(/\.[^./]*$/, "") || "사진";
    const extension = type === "image/jpeg" ? ".jpg" : "." + type.split("/")[1];
    entry.media.splice(index + 1, 0, {id, kind: "photo", number, name: base + "-표시" + extension, type, marked: true});
    blobs.add(image.type === type ? image : image.slice(0, image.size, type), id);
  });
}

async function send(url, options = {}) {
  const { timeout = 30000, ...request } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await fetch(url, { ...request, cache: "no-store", credentials: "same-origin",
      redirect: "error", signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function hasReceipt(storeId, fileId) {
  return transaction(UPLOADS, "readonly", (tx) =>
    valueOf(tx.objectStore(UPLOADS).get([storeId, fileId])));
}

let delivered;
let mirroring = false;

// Keep a copy of every server record on this device, so records made on another device appear here.
export function mirrorServer() {
  mirroring = true;
}

// Server records this device leaves out: in the trash elsewhere, or permanently deleted here.
// Each ID maps to the revision that was judged, so a later change is looked at again.
const SKIPPED = storageKey("field.skipped");

function skipped() {
  try {
    return JSON.parse(localStorage.getItem(SKIPPED)) ?? {};
  } catch {
    return {};
  }
}

function usable(copy) {
  return typeof copy?.id === "string" && Number.isInteger(copy.revision) && Array.isArray(copy.entries) &&
    copy.entries.every((entry) => typeof entry?.id === "string" && Array.isArray(entry.media));
}

// The local form of a record copied from the server. Its attachments stay on the server and are read on demand.
function received(remote, storeId, uploads, local) {
  const lastNumber = { photo: 0, video: 0, audio: 0, file: 0, ...local?.lastNumber };
  const marked = new Set(local ? mediaIn(local).filter((file) => file.marked).map((file) => file.id) : []);
  const entries = structuredClone(remote.entries);
  for (const file of entries.flatMap((entry) => entry.media)) {
    // The server already holds these bytes. This device never has to send them.
    uploads.put(true, [storeId, file.id]);
    lastNumber[file.kind] = Math.max(lastNumber[file.kind] ?? 0, file.number);
    if (marked.has(file.id)) file.marked = true;
  }
  return {
    id: remote.id, recordedAt: remote.recordedAt, title: remote.title, entries,
    deletedAt: remote.deletedAt ?? null, revision: remote.revision, syncedRevision: remote.revision, lastNumber,
    receipts: { ...local?.receipts, ["store:" + storeId]: remote.revision },
  };
}

// Copy records this device has never held. Returns how many arrived.
async function adopt(revisions, storeId) {
  const held = new Set((await listRecords()).map((record) => record.id));
  const passed = skipped();
  const wanted = Object.keys(revisions).filter((id) => !held.has(id) && passed[id] !== revisions[id]);
  if (!wanted.length) return 0;
  const response = await send(apiPath("records"), { timeout: 60000 });
  if (!response.ok) return 0;
  const copies = new Map((await response.json()).map((copy) => [copy?.id, copy]));
  const arrivals = [];
  for (const id of wanted) {
    const copy = copies.get(id);
    if (!usable(copy)) continue;
    if (copy.deletedAt) passed[id] = copy.revision;
    else arrivals.push(copy);
  }
  try {
    localStorage.setItem(SKIPPED, JSON.stringify(Object.fromEntries(
      Object.entries(passed).filter(([id]) => id in revisions))));
  } catch { /* Without this note the same records are only checked again next time. */ }
  if (!arrivals.length) return 0;
  return transaction([RECORDS, UPLOADS], "readwrite", async (tx) => {
    const records = tx.objectStore(RECORDS);
    let count = 0;
    for (const copy of arrivals) {
      if (await valueOf(records.get(copy.id))) continue;
      records.put(received(copy, storeId, tx.objectStore(UPLOADS)));
      count += 1;
    }
    return count;
  });
}

// Called with each record version the server has confirmed, including its attachments.
export function onDelivered(listener) {
  delivered = listener;
}

async function acceptSnapshot(record, storeId) {
  await transaction(RECORDS, "readwrite", async (tx) => {
    const records = tx.objectStore(RECORDS);
    const latest = await valueOf(records.get(record.id));
    if (!latest) return;
    const key = "store:" + storeId;
    latest.receipts ??= {};
    latest.syncedRevision = Math.max(latest.receipts[key] ?? 0, record.revision);
    latest.receipts[key] = latest.syncedRevision;
    records.put(latest);
  });
  try { await delivered?.(record); } catch { /* Housekeeping must not turn a confirmed upload into an error. */ }
}

// Bring this device's copy of a record up to the server's.
// With nothing waiting here, the server copy replaces it. Otherwise memos only the server has are added,
// and for a memo, title or trash state both sides hold, this device's version stays.
// Returns how many changes arrived, or false when the server copy could not be read.
async function pull(id, storeId) {
  let remote;
  try {
    const response = await send(apiPath("records/" + id), { timeout: 15000 });
    if (!response.ok) return false;
    remote = await response.json();
  } catch {
    return false;
  }
  if (remote?.id !== id || !usable(remote)) return false;
  return transaction([RECORDS, FILES, UPLOADS], "readwrite", async (tx) => {
    const records = tx.objectStore(RECORDS);
    const local = await valueOf(records.get(id));
    if (!local) return false;
    if (local.revision === (local.receipts?.["store:" + storeId] ?? 0)) {
      if (remote.revision <= local.revision) return 0;
      const kept = new Set(mediaIn(remote).map((file) => file.id));
      for (const file of mediaIn(local)) {
        if (!kept.has(file.id)) tx.objectStore(FILES).delete(file.id);
      }
      records.put(received(remote, storeId, tx.objectStore(UPLOADS), local));
      return 1;
    }
    const known = new Set(local.entries.map((entry) => entry.id));
    const additions = remote.entries.filter((entry) => !known.has(entry.id));
    for (const entry of additions) {
      let index = local.entries.findIndex((item, position) => position > 0 && item.at > entry.at);
      if (index < 0) index = local.entries.length;
      local.entries.splice(index, 0, structuredClone(entry));
      for (const file of entry.media) {
        // The server already holds these bytes. This device never has to send them.
        tx.objectStore(UPLOADS).put(true, [storeId, file.id]);
        local.lastNumber[file.kind] = Math.max(local.lastNumber[file.kind] ?? 0, file.number);
      }
    }
    local.receipts ??= {};
    if (contentOf(local) === contentOf(remote)) {
      local.revision = remote.revision;
      local.receipts["store:" + storeId] = remote.revision;
    } else {
      // Both sides changed. The combined copy becomes the next version and is sent back.
      local.revision = Math.max(local.revision, remote.revision) + 1;
    }
    records.put(local);
    return additions.length;
  });
}

async function uploadRecord(record, storeId, combined) {
  for (const media of mediaIn(record)) {
    if (await hasReceipt(storeId, media.id)) continue;
    const blob = await getBlob(media.id);
    if (!blob) {
      if ((await getRecord(record.id))?.revision !== record.revision) return;
      throw new Error("이 기기에서 첨부 원본을 찾을 수 없습니다.");
    }
    const response = await send(apiPath("media/" + media.id), {
      method: "POST", headers: { "Content-Type": media.type, "X-Field-Store": storeId },
      body: blob, timeout: 600000,
    });
    if (!response.ok) throw new Error("첨부 전송을 완료하지 못했습니다 (" + response.status + ").");
    await transaction(UPLOADS, "readwrite", (tx) =>
      valueOf(tx.objectStore(UPLOADS).put(true, [storeId, media.id])));
  }
  if ((await getRecord(record.id))?.revision !== record.revision) return;
  const { id, revision, recordedAt, title, entries, deletedAt } = record;
  const response = await send(apiPath("records/" + id), {
    method: "PUT", headers: { "Content-Type": "application/json", "X-Field-Store": storeId },
    body: JSON.stringify({ id, revision, recordedAt, title, entries, deletedAt }),
  });
  if (response.status === 409) {
    if ((await getRecord(id))?.revision !== revision) return;
    // Another device changed this record. Combine once, then the caller sends the combined version.
    if (!combined.has(id)) {
      combined.add(id);
      const arrived = await pull(id, storeId);
      if (arrived !== false) return arrived;
    }
    throw new Error("서버에 다른 버전이 있습니다. 이 기기의 변경 내용은 보관했습니다.");
  }
  if (!response.ok) throw new Error("기록 전송을 완료하지 못했습니다 (" + response.status + ").");
  const receipt = await response.json();
  if (receipt.id !== id || receipt.revision !== revision) {
    throw new Error("서버에서 해당 기록의 저장을 확인하지 못했습니다.");
  }
  await acceptSnapshot(record, storeId);
}

async function synchronize(notify) {
  let records = await listRecords();
  let pending = records.filter((item) => item.revision > item.syncedRevision).length;
  let status;
  try {
    const probe = await send(apiPath("status"), { timeout: 6000 });
    if (probe.ok) status = await probe.json();
  } catch {
    // Until the same-origin gateway confirms this network, no record leaves the phone.
  }
  if (status?.requiresPairing && !status.authenticated) return { state: "unpaired", pending };
  if (!status?.ready || typeof status.storeId !== "string" || !status.storeId) {
    return { state: "offline", pending, message: status?.message };
  }
  destination = status.storeId;
  const failures = new Map();
  const combined = new Set();
  let sent = 0;
  let pulled = 0;
  try {
    // Learn what other devices changed: a server version this device has never confirmed.
    const response = await send(apiPath("revisions"), { timeout: 15000 });
    const remote = response.ok ? await response.json() : {};
    for (const record of await listRecords()) {
      if ((remote[record.id] ?? 0) > record.syncedRevision && await pull(record.id, status.storeId)) pulled += 1;
    }
    if (mirroring) pulled += await adopt(remote, status.storeId);
  } catch {
    // An older server has no change list. Uploading still works.
  }
  for (;;) {
    records = await listRecords();
    const dirty = records.filter((record) => record.revision > record.syncedRevision);
    pending = dirty.length;
    const candidates = dirty.filter((record) => !failures.has(record.id));
    if (!candidates.length) break;
    notify({ state: "uploading", pending });
    for (const record of candidates) {
      try {
        const arrived = await uploadRecord(record, status.storeId, combined);
        if (arrived) pulled += 1;
        sent += 1;
      } catch (error) {
        failures.set(record.id, error.message);
      }
    }
  }
  if (failures.size && pending) {
    return { state: "error", pending, pulled, message: failures.values().next().value };
  }
  return { state: sent || pulled ? "complete" : "idle", pending, pulled };
}

let syncInProgress;
let checkAgain = false;
const listeners = new Set();

function report(status) {
  for (const fn of listeners) fn(status);
  return status;
}

export async function syncPending(onStatus) {
  if (staticSample) {
    const status = { state: "local", pending: 0 };
    onStatus?.(status);
    return status;
  }
  if (onStatus) listeners.add(onStatus);
  if (syncInProgress) {
    checkAgain = true;
    return syncInProgress;
  }
  const run = async () => {
    let status;
    // A sync asked for meanwhile runs once more. Only the last run is reported,
    // so it carries what the earlier runs received from other devices.
    let pulled = 0;
    do {
      checkAgain = false;
      status = await synchronize(report);
      pulled += status.pulled || 0;
    } while (checkAgain && status.state !== "offline" && status.state !== "error");
    if (pulled > (status.pulled || 0)) status = { ...status, pulled, state: status.state === "idle" ? "complete" : status.state };
    return report(status);
  };
  const locks = navigator.locks;
  syncInProgress = (locks ? locks.request(storageKey("hse-field-journal-sync"), run) : run())
    .finally(() => {
      syncInProgress = undefined;
      listeners.clear();
    });
  return syncInProgress;
}
