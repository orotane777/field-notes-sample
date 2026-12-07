// Line icons. Each value is the inner markup of a 24x24 SVG; color and weight come from CSS (.icon).
export const ICONS = {
  pen: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
  stack: '<rect x="4" y="8" width="13" height="12" rx="1.5"/><path d="M8 8V4.5h12V16h-3"/><path d="M7.5 12.5h6M7.5 16h4"/>',
  gear: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  left: '<path d="M15 5l-7 7 7 7"/>',
  right: '<path d="M9 5l7 7-7 7"/>',
  find: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/>',
  bin: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  vdots: '<path d="M12 5h.01M12 12h.01M12 19h.01" stroke-width="3.2"/>',
  back: '<path d="M4 12a8 8 0 108-8M4 5v4h4M12 8v4l3 2"/>',
  ok: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  clip: '<path d="M20 11.5l-8 8a5 5 0 01-7-7l8.5-8.5a3.5 3.5 0 015 5L10 17.5a2 2 0 01-3-3L14.5 7"/>',
  img: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M3.5 16l5-5 4 4 3-3 5 5"/>',
  camt: '<path d="M4 8h3l2-2.5h6L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
};

export function icon(name) {
  if (!Object.hasOwn(ICONS, name)) throw new Error(`알 수 없는 아이콘: ${name}`);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "icon");
  svg.innerHTML = ICONS[name];
  return svg;
}
