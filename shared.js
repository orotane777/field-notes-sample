import { apiPath } from "./runtime.js";
import { lastAt, mediaSummary, thumbOf, firstLine } from "./records-view.js";
import { icon } from "./icons.js";

export function el(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value != null) element.textContent = value;
  return element;
}

export function button(label, action, className = "btn") {
  const item = el("button", className);
  if (label != null) item.append(...[].concat(label));
  item.type = "button";
  item.addEventListener("click", action);
  return item;
}

export const dayOf = (value) => {
  const date = new Date(value);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
};
export const shortTime = (value) =>
  new Date(value).toLocaleTimeString("ko-KR", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
export const longDate = (value) =>
  new Date(value).toLocaleDateString("ko-KR", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
  });
export function emptyState(title, subtitle) {
  const box = el("div", "empty");
  const mark = el("span", "empty-icon");
  mark.setAttribute("aria-hidden", "true");
  box.append(mark, el("strong", "", title));
  if (subtitle) box.append(el("p", "", subtitle));
  return box;
}

export function mediaLabel(item) {
  if (item.kind === "file" || item.kind === "audio") return item.name;
  return (item.kind === "video" ? "영상 " : "사진 ") + item.number;
}

// One line of the record list: the time on the left, then a box with a small picture, the first line of the memo
// and what is attached. The list handles the presses, so a row can be opened or selected.
export function recordRow(record, { newest = false, loadThumb, note } = {}) {
  const line = el("div", "tl" + (newest ? " new" : ""));
  line.dataset.id = record.id;
  line.append(el("time", "tm", shortTime(lastAt(record))));
  const row = el("button", "record-row");
  row.type = "button";
  const thumb = thumbOf(record);
  const picture = el("span", "th");
  if (thumb.kind === "photo" && loadThumb) {
    const img = el("img");
    img.alt = "";
    img.loading = "lazy";
    picture.append(img);
    loadThumb(img, thumb.item);
  } else if (thumb.kind === "video") picture.append(el("span", "play-icon", "▶"));
  else if (thumb.kind === "file") picture.append(el("b", "", thumb.label));
  else picture.append(icon("pen"));
  const words = firstLine(record);
  const body = el("span", "bd");
  body.append(el("span", words ? "l1" : "l1 none", words || "글 없음"), el("span", "l2", note || mediaSummary(record)));
  row.append(picture, body);
  line.append(row);
  return line;
}

export function dialog(title) {
  const d = el("dialog", "sheet");
  const head = el("div", "section-head");
  head.append(
    el("h2", "", title),
    button("닫기", () => d.close(), "text-btn"),
  );
  const body = el("div", "sheet-body");
  d.append(head, body);
  document.body.append(d);
  d.addEventListener("close", () => d.remove(), { once: true });
  d.showModal();
  return { d, body };
}

// onMark, when given, lets a photo be drawn on from the window that shows it.
export function mediaTiles(items, load, onRemove, onMark) {
  const grid = el("div", "media-grid");
  for (const media of items) {
    const tile = el("div", "media-tile");
    const launch = button(
      "",
      () => {
        const { d, body } = dialog(mediaLabel(media));
        if (media.kind === "file") {
          const link = el("a", "btn primary", "파일 다운로드");
          link.download = media.name;
          body.append(link);
          Promise.resolve(load(link, media)).then(() => {
            if (link.hasAttribute("href")) link.focus();
          });
          return;
        }
        const playable = media.kind === "video" || media.kind === "audio";
        const asset = el(playable ? media.kind : "img", "full-media");
        if (playable) {
          asset.controls = true;
          if (media.kind === "video") asset.playsInline = true;
        } else asset.alt = mediaLabel(media);
        body.append(asset);
        load(asset, media);
        // Saves the attachment under its own name, on the phone and on the PC.
        const save = el("a", "btn", "내려받기");
        save.download = media.name;
        body.append(save);
        load(save, media);
        if (onMark && media.kind === "photo") {
          const mark = button([icon("pen"), "편집하기"], () => {
            d.close();
            onMark(media);
          }, "btn");
          mark.dataset.markPhoto = "";
          body.append(mark);
        }
        d.addEventListener("close", () => {
          if (playable) asset.pause();
        });
      },
      "asset-button",
    );
    if (media.kind === "photo") {
      const img = el("img");
      img.alt = "";
      img.loading = "lazy";
      launch.append(img);
      load(img, media);
    } else {
      launch.append(el("span", "play-icon", media.kind === "file" ? "파일" : "▶"));
    }
    const label = mediaLabel(media);
    launch.title = label;
    launch.setAttribute("aria-label", label);
    launch.append(el("span", "asset-label", label));
    tile.append(launch);
    if (onRemove) {
      const remove = button(icon("x"), () => onRemove(media), "remove-asset");
      remove.setAttribute("aria-label", mediaLabel(media) + " 기록에서 빼기");
      tile.append(remove);
    }
    grid.append(tile);
  }
  return grid;
}

export async function pairDevice(code) {
  const result = await fetch(apiPath("pair"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  if (!result.ok) throw Error("연결하지 못했습니다. 코드를 확인해 주세요.");
}

export function pairingForm(after) {
  const form = el("form", "pair-form");
  const label = el("label", "", "기기 연결 코드");
  const input = el("input", "field");
  input.type = "password";
  input.required = true;
  input.autocomplete = "off";
  label.append(input);
  const submit = el("button", "btn", "기기 연결");
  submit.type = "submit";
  const message = el("p", "hint");
  message.role = "status";
  form.append(label, submit, message);
  form.onsubmit = async (event) => {
    event.preventDefault();
    try {
      await pairDevice(input.value);
      input.value = "";
      await after();
    } catch (err) {
      message.textContent = err.message;
    }
  };
  return form;
}
