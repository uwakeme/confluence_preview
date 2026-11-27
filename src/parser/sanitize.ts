/**
 * HTML escaping utilities for safe rendering.
 */

const ESCAPE_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(input: string | null | undefined): string {
  if (input == null) return "";
  return String(input).replace(/[&<>"']/g, (ch) => ESCAPE_MAP[ch] ?? ch);
}

/**
 * Escape for use inside an HTML attribute value.
 */
export function escapeAttr(input: string | null | undefined): string {
  return escapeHtml(input);
}

/**
 * Slugify a heading text into a stable anchor id.
 */
export function slugify(text: string): string {
  return (
    text
      .trim()
      .toLowerCase()
      // Chinese chars: keep them, but normalize whitespace
      .replace(/[\s]+/g, "-")
      // strip anything that's not alnum, underscore, hyphen, or CJK
      .replace(/[^\p{Letter}\p{Number}_\-\u4e00-\u9fff]+/gu, "")
      .slice(0, 80) || "section"
  );
}

const NAMED_COLORS = new Map<string, string>([
  ["black", "#000000"], ["silver", "#c0c0c0"], ["gray", "#808080"], ["grey", "#808080"],
  ["white", "#ffffff"], ["maroon", "#800000"], ["red", "#ff0000"], ["purple", "#800080"],
  ["fuchsia", "#ff00ff"], ["green", "#008000"], ["lime", "#00ff00"], ["olive", "#808000"],
  ["yellow", "#ffff00"], ["navy", "#000080"], ["blue", "#0000ff"], ["teal", "#008080"],
  ["aqua", "#00ffff"], ["orange", "#ffa500"], ["aliceblue", "#f0f8ff"],
  ["lightgray", "#d3d3d3"], ["lightgrey", "#d3d3d3"], ["darkgray", "#a9a9a9"],
  ["darkgrey", "#a9a9a9"], ["rebeccapurple", "#663399"], ["transparent", "#ffffff"],
]);

const CSS_COLOR_RE =
  /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|rgba?\([\d\s.,%+\-\/]+\)|hsla?\([\d\s.,%+\-\/a-z]+\)|[a-z]{3,20})$/i;

export function isCssColor(value: string): boolean {
  return parseColor(value) !== undefined;
}

function parseColor(value: string): [number, number, number] | undefined {
  let v = value.trim().toLowerCase();
  if (!CSS_COLOR_RE.test(v)) return undefined;
  const named = NAMED_COLORS.get(v);
  if (named) v = named;
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(v);
  if (hex) {
    let h = hex[1]!;
    if (h.length <= 4) h = h.split("").map((c) => c + c).join("");
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const rgb = /^rgba?\(\s*([\d.]+)(%?)\s*[,\s]\s*([\d.]+)(%?)\s*[,\s]\s*([\d.]+)(%?)/i.exec(v);
  if (rgb) {
    const channel = (raw: string, percent: string) => {
      const n = parseFloat(raw);
      return percent ? (n * 255) / 100 : n;
    };
    const channels = [channel(rgb[1]!, rgb[2]!), channel(rgb[3]!, rgb[4]!), channel(rgb[5]!, rgb[6]!)];
    return channels.every((n) => Number.isFinite(n) && n >= 0 && n <= 255)
      ? channels as [number, number, number]
      : undefined;
  }
  const hsl = /^hsla?\(\s*([\d.]+)(deg|rad|turn|grad)?\s*[,\s]\s*([\d.]+)%\s*[,\s]\s*([\d.]+)%/i.exec(v);
  if (!hsl) return undefined;
  const h = parseFloat(hsl[1]!) * ({ deg: 1, rad: 180 / Math.PI, turn: 360, grad: 0.9 }[hsl[2]?.toLowerCase() ?? "deg"] ?? 1);
  const s = parseFloat(hsl[3]!);
  const l = parseFloat(hsl[4]!);
  if (![h, s, l].every(Number.isFinite) || s < 0 || s > 100 || l < 0 || l > 100) return undefined;
  const chroma = (1 - Math.abs((2 * l) / 100 - 1)) * (s / 100);
  const x = chroma * (1 - Math.abs(((h / 60) % 2) - 1));
  const offset = l / 100 - chroma / 2;
  const sectors = [[chroma, x, 0], [x, chroma, 0], [0, chroma, x], [0, x, chroma], [x, 0, chroma], [chroma, 0, x]];
  const sector = sectors[Math.floor((((h % 360) + 360) % 360) / 60)]!;
  return sector.map((n) => Math.round((n + offset) * 255)) as [number, number, number];
}

/** Pick readable text for a valid background; invalid colors use a safe dark default. */
export function contrastText(color: string): string {
  const rgb = parseColor(color) ?? [255, 255, 255];
  const lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
  return lum > 0.6 ? "#1f2328" : "#f0f0f0";
}

const CSS_LENGTH_RE = /^\d+(?:\.\d+)?(?:px|pt|em|rem|%)$/;

export function isCssLength(value: string): boolean {
  return CSS_LENGTH_RE.test(value.trim());
}

const CSS_BORDER_STYLES = new Set([
  "solid",
  "dashed",
  "dotted",
  "double",
  "groove",
  "ridge",
  "inset",
  "outset",
  "none",
  "hidden",
]);

export function isCssBorderStyle(value: string): boolean {
  return CSS_BORDER_STYLES.has(value.trim().toLowerCase());
}

// Values that could fetch remote resources or execute script must never
// reach a style attribute — the extension promises zero network traffic.
const UNSAFE_CSS_VALUE_RE =
  /url\s*\(|expression|javascript:|vbscript:|behavior|binding|@import|image-set|element\s*\(|paint\s*\(|cross-fade|\\|\/\*/i;

export function isSafeCssValue(value: string): boolean {
  const v = value.trim();
  return v.length > 0 && v.length <= 200 && !UNSAFE_CSS_VALUE_RE.test(v);
}

/**
 * Filter a raw style attribute down to an allowlist of properties with
 * safe values. Returns "" when nothing survives.
 */
export function sanitizeStyle(
  raw: string | undefined,
  allowedProperties: ReadonlySet<string>,
): string {
  if (!raw) return "";
  const kept: string[] = [];
  for (const decl of raw.split(";")) {
    const colon = decl.indexOf(":");
    if (colon < 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const value = decl.slice(colon + 1).trim();
    if (!allowedProperties.has(prop)) continue;
    if (!isSafeCssValue(value)) continue;
    kept.push(`${prop}: ${value}`);
  }
  return kept.join("; ");
}

export function styleAttr(style: string): string {
  return style ? ` style="${escapeAttr(style)}"` : "";
}