type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, string | number | boolean | null | undefined | EventListener>;

/** Tiny element builder. Text always goes in as text nodes, never as HTML, so repo content can't inject markup. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, String(v));
  }
  append(el, children);
  return el;
}

export function append(el: Element, children: Child[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
  }
}

const SVG_NS = "http://www.w3.org/2000/svg";

export function s<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
  ...children: (SVGElement | string)[]
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  for (const c of children) el.append(typeof c === "string" ? document.createTextNode(c) : c);
  return el;
}

/** Authored icons, one 16px grid, 1.5 stroke. */
const ICONS: Record<string, string> = {
  upload: "M8 11V2M4.5 5.5 8 2l3.5 3.5M2.5 10.5v3h11v-3",
  file: "M4 1.5h5l3 3v10H4zM9 1.5v3h3",
  check: "M3 8.5 6.5 12 13 4.5",
  alert: "M8 2 15 14H1zM8 6.5v3.5M8 12v.01",
  clock: "M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8zM8 4.5V8l2.5 1.5",
  eye: "M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 6.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6z",
  dash: "M4 8h8",
  download: "M8 2v9M4.5 7.5 8 11l3.5-3.5M2.5 13.5h11",
  copy: "M5.5 5.5h8v8h-8zM10.5 5.5v-3h-8v8h3",
  print: "M4.5 6V1.5h7V6M4.5 11.5h-2v-5.5h11v5.5h-2M4.5 9.5h7v5h-7z",
  link: "M6.5 9.5 9.5 6.5M7 4.5l1-1a2.8 2.8 0 0 1 4 4l-1 1M9 11.5l-1 1a2.8 2.8 0 0 1-4-4l1-1",
  play: "M5 3v10l8-5z",
  x: "M4 4l8 8M12 4l-8 8",
};

export function icon(name: keyof typeof ICONS | string, cls = "ic"): SVGSVGElement {
  return s(
    "svg",
    { viewBox: "0 0 16 16", class: cls, "aria-hidden": "true" },
    s("path", { d: ICONS[name] ?? ICONS.dash! }),
  );
}

export function clear(el: Element): void {
  while (el.firstChild) el.firstChild.remove();
}

export function announce(region: HTMLElement, text: string): void {
  region.textContent = "";
  window.setTimeout(() => (region.textContent = text), 30);
}
