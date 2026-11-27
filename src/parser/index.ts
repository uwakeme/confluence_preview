/**
 * Confluence Storage Format parser.
 *
 * Public API: parseConfluence(source, options?) → ParseResult
 */

import { makeOutlineCollector } from "./outline";
import type { OutlineNode } from "./outline";
import { renderChildren } from "./elements";
import type { RenderContext } from "./elements";
import { escapeAttr, escapeHtml } from "./sanitize";
import { loadDocument } from "./source";
import type { ParseOptions, ParseResult } from "./types";

export type { ParseResult, ParseOptions } from "./types";
export type { OutlineNode } from "./outline";
export { extractCdata, loadDocument } from "./source";
export { confluenceToMarkdown } from "./markdown";
export { isAllowedExternalHref, sanitizeHref, buildPageUrl, buildJiraUrl } from "../links";

export function parseConfluence(
  source: string,
  options: ParseOptions = {},
): ParseResult {
  const { $, root } = loadDocument(source);
  const outlineCollector = makeOutlineCollector(source);
  const ctx: RenderContext = {
    depth: 0,
    outline: outlineCollector,
    macros: [],
    warnings: [],
    tocs: [],
    excerpts: new Map(),
    excerptIncludes: [],
    options,
  };

  let html = renderChildren($, root[0]!, ctx);
  const outline = outlineCollector.finalize();
  html = resolveMarkers(html, outline, ctx);

  return {
    html,
    outline,
    macros: ctx.macros,
    warnings: [...new Set(ctx.warnings)],
  };
}

function resolveMarkers(
  html: string,
  outline: OutlineNode[],
  ctx: RenderContext,
): string {
  return html.replace(
    /<div class="(cf-toc|cf-excerpt-include)" data-(toc|excerpt)-idx="(\d+)"><\/div>/g,
    (marker, kind: string, _prefix: string, rawIndex: string) => {
      const idx = Number(rawIndex);
      if (kind === "cf-toc") {
        const req = ctx.tocs[idx];
        if (!req) return marker;
        return `<div class="cf-toc" data-toc-idx="${idx}">${renderTocHtml(outline, req)}</div>`;
      }
      return renderExcerptInclude(idx, ctx);
    },
  );
}

function renderTocHtml(outline: OutlineNode[], req: RenderContext["tocs"][number]): string {
  const inRange = (n: OutlineNode) => n.level >= req.min && n.level <= req.max;
  const link = (n: OutlineNode) =>
    `<a class="cf-link" href="#${escapeAttr(n.id)}">${escapeHtml(n.text)}</a>`;

  if (req.type === "flat") {
    const items: string[] = [];
    const walk = (nodes: OutlineNode[]) => {
      for (const n of nodes) {
        if (inRange(n)) items.push(`<li>${link(n)}</li>`);
        walk(n.children);
      }
    };
    walk(outline);
    return items.length
      ? `<ul class="cf-toc-list">${items.join("")}</ul>`
      : `<div class="cf-toc-empty">No headings in range</div>`;
  }

  const build = (nodes: OutlineNode[]): string => {
    let lis = "";
    for (const n of nodes) {
      const childHtml = build(n.children);
      if (inRange(n)) lis += `<li>${link(n)}${childHtml}</li>`;
      else if (childHtml) lis += `<li class="cf-toc-promoted">${childHtml}</li>`;
    }
    return lis ? `<ul class="cf-toc-list">${lis}</ul>` : "";
  };
  return build(outline) || `<div class="cf-toc-empty">No headings in range</div>`;
}

function renderExcerptInclude(idx: number, ctx: RenderContext): string {
  const req = ctx.excerptIncludes[idx];
  if (!req) return "";
  const body = !req.crossPage ? ctx.excerpts.get(req.name) : undefined;
  let replacement: string;
  if (body !== undefined) {
    const ids = new Map<string, string>();
    const remapped = body
      .replace(/\sid="([^"]+)"/g, (_match, id: string) => {
        const copyId = ctx.outline.reserveId(id);
        ids.set(id, copyId);
        return ` id="${escapeAttr(copyId)}"`;
      })
      .replace(/\shref="#([^"]+)"/g, (match, id: string) =>
        ids.has(id) ? ` href="#${escapeAttr(ids.get(id)!)}"` : match,
      );
    replacement =
      `<aside class="cf-excerpt cf-excerpt-included">` +
      `<div class="cf-excerpt-label">Excerpt: ${escapeHtml(req.name)}</div>` +
      `<div class="cf-excerpt-body">${remapped}</div></aside>`;
  } else {
    ctx.warnings.push(`Unresolved excerpt-include: ${req.name}`);
    replacement =
      `<aside class="cf-excerpt cf-excerpt-include">` +
      `<div class="cf-excerpt-label">Excerpt from “${escapeHtml(req.name)}”</div>` +
      `<div class="cf-excerpt-body">— not resolvable offline —</div></aside>`;
  }
  return replacement;
}
