// What the list and record screens show for a record. No DOM here, so these are checked on their own.
const DAY = 86400000;
const KEEP_DAYS = 30;
const media = (record) => record.entries.flatMap((entry) => entry.media);

// The first line that has words, from the first memo that has any. "" when the record has no text.
export function firstLine(record) {
  for (const entry of record.entries) {
    const line = entry.text.split(/\r?\n/).find((part) => part.trim());
    if (line) return line.trim();
  }
  return "";
}

export function mediaSummary(record) {
  const counts = { photo: 0, video: 0, file: 0 };
  for (const item of media(record)) counts[item.kind in counts ? item.kind : "file"] += 1;
  const parts = [["사진", counts.photo], ["영상", counts.video], ["파일", counts.file]]
    .filter(([, count]) => count).map(([label, count]) => label + " " + count);
  return parts.join(" · ") || "글만";
}

// The small picture beside a list row: the first photo, else the first video, else the first file's type.
export function thumbOf(record) {
  const items = media(record);
  for (const kind of ["photo", "video"]) {
    const item = items.find((m) => m.kind === kind);
    if (item) return { kind, item };
  }
  const item = items[0];
  if (!item) return { kind: "text" };
  const dot = item.name.lastIndexOf(".");
  return { kind: "file", item, label: dot > 0 ? item.name.slice(dot + 1, dot + 5).toUpperCase() : "파일" };
}

// When the record was last added to.
export function lastAt(record) {
  return record.entries.reduce((last, entry) => (entry.at > last ? entry.at : last), record.recordedAt);
}

export function dayHeading(iso, now = Date.now()) {
  const date = new Date(iso);
  const text = date.toLocaleDateString("ko-KR", { month: "long", day: "numeric", weekday: "long" });
  const midnight = (value) => { const d = new Date(value); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const days = Math.round((midnight(now) - midnight(date)) / DAY);
  return (days === 0 ? "오늘 · " : days === 1 ? "어제 · " : "") + text;
}

// Memo text and attachment names. The title is automatic and is not searched.
export function matches(record, query) {
  const words = query.trim().toLocaleLowerCase();
  if (!words) return true;
  return record.entries.some((entry) => [entry.text, ...entry.media.map((m) => m.name)]
    .some((field) => field?.toLocaleLowerCase().includes(words)));
}

// Days until a record in the trash is cleared from the phone.
export function daysLeft(deletedAt, now = Date.now()) {
  return Math.max(0, KEEP_DAYS - Math.floor((now - new Date(deletedAt).getTime()) / DAY));
}

export function expired(records, now = Date.now()) {
  return records.filter((record) => record.deletedAt && now - new Date(record.deletedAt).getTime() >= KEEP_DAYS * DAY);
}

// "이" after a final consonant, "가" otherwise: '말'이, '메모'가.
export function subjectMark(word) {
  const code = word.charCodeAt(word.length - 1);
  return code >= 0xac00 && code <= 0xd7a3 && (code - 0xac00) % 28 ? "이" : "가";
}

// "12월 4일 금 21:45", for the line under a record's pictures.
export function readStamp(iso) {
  const d = new Date(iso);
  const two = (n) => String(n).padStart(2, "0");
  return (d.getMonth() + 1) + "월 " + d.getDate() + "일 " + "일월화수목금토"[d.getDay()] + " " + two(d.getHours()) + ":" + two(d.getMinutes());
}
