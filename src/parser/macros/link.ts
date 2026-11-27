/**
 * <ac:structured-macro ac:name="link"> — rendered link with optional icon.
 */

import * as cheerio from "cheerio";
import type { RenderContext } from "../elements";
import { escapeAttr, escapeHtml } from "../sanitize";
import { sanitizeHref, buildPageUrl } from "../../links";

export function renderLinkMacro(
  $: cheerio.CheerioAPI,
  el: cheerio.Cheerio<any>,
  ctx: RenderContext,
  params: Record<string, string>,
  bodyHtml: string,
  rawCdata: string,
): string {
  const page = el.children("ri\\:page").first();
  const pageTitle = page.length > 0
    ? page.attr("ri:content-title") ?? page.attr("title") ?? ""
    : params["page"] ?? params["title"] ?? "";
  const spaceKey = page.length > 0 ? page.attr("ri:space-key") : params["space"];
  const linkText = bodyHtml || (rawCdata ? escapeHtml(rawCdata) : "") ||
    escapeHtml(pageTitle || params["anchor"] || params["url"] || "link");
  const href = pageTitle
    ? buildPageUrl(ctx.options.baseUrl, spaceKey, pageTitle) ?? "#"
    : sanitizeHref(params["url"] ?? params["href"] ?? "#");
  return `<a class="cf-link cf-macro-link" href="${escapeAttr(
    href,
  )}" target="_blank" rel="noopener">${linkText}</a>`;
}