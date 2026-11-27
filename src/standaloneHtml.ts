/** Pure constructors and encoders for standalone HTML export. */

import * as path from "node:path";
import * as cheerio from "cheerio";

export const MAX_EMBEDDED_IMAGE_BYTES = 5 * 1024 * 1024;

export interface StandaloneHtmlOptions {
  title: string;
  bodyHtml: string;
  css: string;
  highlightJs: string;
  nonce: string;
  language: string;
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&": return "&amp;";
      case "<": return "&lt;";
      case ">": return "&gt;";
      case '"': return "&quot;";
      default: return "&#39;";
    }
  });
}

/** MIME types accepted for inline local images. */
export function imageMimeType(filename: string): string | undefined {
  switch (path.extname(filename).toLowerCase()) {
    case ".png": return "image/png";
    case ".jpg":
    case ".jpeg": return "image/jpeg";
    case ".gif": return "image/gif";
    case ".webp": return "image/webp";
    case ".svg": return "image/svg+xml";
    case ".bmp": return "image/bmp";
    case ".avif": return "image/avif";
    default: return undefined;
  }
}

/** Returns undefined for unsupported or oversized images. */
export function imageDataUri(buffer: Buffer, mimeType: string | undefined): string | undefined {
  if (!mimeType || !/^image\/[a-z0-9.+-]+$/i.test(mimeType)) return undefined;
  if (buffer.byteLength > MAX_EMBEDDED_IMAGE_BYTES) return undefined;
  return `data:${mimeType};base64,${buffer.toString("base64")}`;
}

/** Inline fallback used when a local image cannot safely be embedded. */
export function imagePlaceholderDataUri(): string {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="80">' +
    '<rect width="100%" height="100%" fill="#eee" stroke="#999"/>' +
    '<text x="160" y="44" text-anchor="middle" font-family="sans-serif" font-size="14">' +
    "Local image not embedded</text></svg>";
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}

/** A URL-relative link between two local directories. */
export function relativeFileHref(fromDirectory: string, filename: string): string {
  const relative = path.relative(path.resolve(fromDirectory), path.resolve(filename));
  return relative
    .split(path.sep)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

/**
 * The preview renderer opens attachment anchors through its webview host. A
 * standalone document has no such host, so replace only anchors whose exact
 * filename was successfully resolved by the confined local-file callback.
 */
export function linkStandaloneAttachments(
  bodyHtml: string,
  attachments: ReadonlyMap<string, string>,
): string {
  if (attachments.size === 0) return bodyHtml;
  const $ = cheerio.load(bodyHtml, null, false);
  $("a.cf-attachment-link[data-attachment]").each((_, element) => {
    const anchor = $(element);
    const filename = anchor.attr("data-attachment");
    const href = filename ? attachments.get(filename) : undefined;
    if (!href) return;
    anchor.attr("href", href);
    anchor.attr("target", "_blank");
    anchor.attr("rel", "noopener");
  });
  return $.html();
}

/**
 * Build a self-contained document with no VS Code webview resource URIs.
 * The caller supplies a fresh random nonce for every export.
 */
export function buildStandaloneHtml(options: StandaloneHtmlOptions): string {
  const { title, bodyHtml, css, highlightJs, nonce, language } = options;
  if (!/^[A-Za-z0-9+/_-]{16,128}={0,2}$/.test(nonce)) {
    throw new Error("Standalone HTML requires a valid random nonce.");
  }
  const safeTitle = escapeHtml(title);
  const safeLanguage = escapeHtml(language || "en");
  const csp =
    `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; ` +
    "img-src data:; object-src 'none'; base-uri 'none'; form-action 'none';";

  return `<!DOCTYPE html>
<html lang="${safeLanguage}">
<head>
<meta charset="UTF-8"/>
<meta http-equiv="Content-Security-Policy" content="${csp}"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>${safeTitle}</title>
<style>
${css}
</style>
</head>
<body class="vscode-light">
<div id="app">
  <header class="cf-header"><span class="cf-title">${safeTitle}</span></header>
  <main class="cf-main cf-standalone">
    <article class="cf-content" id="cf-content">${bodyHtml}</article>
  </main>
</div>
<script nonce="${nonce}">
${highlightJs}
</script>
<script nonce="${nonce}">
(function () {
  var mq = window.matchMedia("(prefers-color-scheme: dark)");
  function applyTheme() { document.body.className = mq.matches ? "vscode-dark" : "vscode-light"; }
  applyTheme();
  if (mq.addEventListener) mq.addEventListener("change", applyTheme);
  if (window.hljs) { try { window.hljs.highlightAll(); } catch (e) {} }
  document.querySelectorAll("code[data-linenumbers='1']").forEach(function (code) {
    var pre = code.closest("pre");
    if (!pre) return;
    var first = parseInt(code.getAttribute("data-firstline") || "1", 10) || 1;
    var count = code.textContent.split("\\n").length;
    var nums = [];
    for (var i = 0; i < count; i++) nums.push(first + i);
    var gutter = document.createElement("pre");
    gutter.className = "cf-code-gutter";
    gutter.setAttribute("aria-hidden", "true");
    gutter.textContent = nums.join("\\n");
    var wrap = document.createElement("div");
    wrap.className = "cf-code-lined";
    pre.parentNode.insertBefore(wrap, pre);
    wrap.appendChild(gutter);
    wrap.appendChild(pre);
  });
})();
</script>
</body>
</html>`;
}
