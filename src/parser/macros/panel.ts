/**
 * <ac:structured-macro ac:name="panel"> — generic bordered panel.
 * Also handles note/info/warning/tip as variations of this same pattern.
 */

import * as cheerio from "cheerio";
import type { RenderContext } from "../elements";
import {
  escapeHtml,
  escapeAttr,
  contrastText,
  isCssBorderStyle,
  isCssColor,
  isCssLength,
} from "../sanitize";

type Variant = "panel" | "note" | "info" | "warning" | "tip";

export function renderPanelMacro(
  $: cheerio.CheerioAPI,
  el: cheerio.Cheerio<any>,
  ctx: RenderContext,
  params: Record<string, string>,
  bodyHtml: string,
  _rawCdata: string,
): string {
  return renderCallout($, "panel", params, bodyHtml);
}

export function renderNoteMacro(
  $: cheerio.CheerioAPI,
  el: cheerio.Cheerio<any>,
  ctx: RenderContext,
  params: Record<string, string>,
  bodyHtml: string,
  _rawCdata: string,
): string {
  return renderCallout($, "note", params, bodyHtml);
}
export function renderInfoMacro(
  $: cheerio.CheerioAPI,
  el: cheerio.Cheerio<any>,
  ctx: RenderContext,
  params: Record<string, string>,
  bodyHtml: string,
  _rawCdata: string,
): string {
  return renderCallout($, "info", params, bodyHtml);
}
export function renderWarningMacro(
  $: cheerio.CheerioAPI,
  el: cheerio.Cheerio<any>,
  ctx: RenderContext,
  params: Record<string, string>,
  bodyHtml: string,
  _rawCdata: string,
): string {
  return renderCallout($, "warning", params, bodyHtml);
}
export function renderTipMacro(
  $: cheerio.CheerioAPI,
  el: cheerio.Cheerio<any>,
  ctx: RenderContext,
  params: Record<string, string>,
  bodyHtml: string,
  _rawCdata: string,
): string {
  return renderCallout($, "tip", params, bodyHtml);
}

function renderCallout(
  $: cheerio.CheerioAPI,
  variant: Variant,
  params: Record<string, string>,
  bodyHtml: string,
): string {
  const title = params["title"] ?? defaultTitle(variant);
  const icon = iconFor(variant);

  let styleAttr = "";
  if (variant === "panel") {
    const borderColor = params["borderColor"] ?? params["bordercolor"];
    const borderStyle = params["borderStyle"] ?? params["borderstyle"];
    const borderWidth = params["borderWidth"] ?? params["borderwidth"];
    const titleBG = params["titleBGColor"] ?? params["titlebgcolor"];
    const titleColor = params["titleColor"] ?? params["titlecolor"];

    // Values land in a style attribute: only accept well-formed colors /
    // lengths / enums so a crafted parameter cannot inject CSS declarations.
    const styles: string[] = [];
    if (borderColor && isCssColor(borderColor)) styles.push(`--cf-panel-border: ${borderColor.trim()}`);
    if (borderStyle && isCssBorderStyle(borderStyle)) styles.push(`--cf-panel-border-style: ${borderStyle.trim().toLowerCase()}`);
    if (borderWidth && isCssLength(borderWidth)) styles.push(`--cf-panel-border-width: ${borderWidth.trim()}`);
    if (titleBG && isCssColor(titleBG)) styles.push(`--cf-panel-title-bg: ${titleBG.trim()}`);
    if (titleColor && isCssColor(titleColor)) styles.push(`--cf-panel-title-color: ${titleColor.trim()}`);
    else if (titleBG && isCssColor(titleBG)) styles.push(`--cf-panel-title-color: ${contrastText(titleBG)}`);
    if (styles.length > 0) styleAttr = ` style="${escapeAttr(styles.join("; "))}"`;
  }

  const titleHtml = title
    ? `<div class="cf-callout-title"><span class="cf-callout-icon">${icon}</span><span>${escapeHtml(
        title,
      )}</span></div>`
    : "";

  return `<div class="cf-callout cf-callout-${variant}"${styleAttr}>${titleHtml}<div class="cf-callout-body">${bodyHtml}</div></div>`;
}

function defaultTitle(v: Variant): string {
  switch (v) {
    case "note":
      return "Note";
    case "info":
      return "Info";
    case "warning":
      return "Warning";
    case "tip":
      return "Tip";
    case "panel":
      return "";
  }
}

function iconFor(v: Variant): string {
  switch (v) {
    case "note":
      return "📝";
    case "info":
      return "ℹ️";
    case "warning":
      return "⚠️";
    case "tip":
      return "💡";
    case "panel":
      return "▣";
  }
}