/**
 * Outline extraction and stable, document-unique heading identifiers.
 */

import type { Cheerio } from "cheerio";
import { slugify } from "./sanitize";

export interface OutlineNode {
  id: string;
  level: number;
  text: string;
  children: OutlineNode[];
  sourceOffset?: number;
}

interface MutableOutlineNode {
  id: string;
  level: number;
  text: string;
  children: MutableOutlineNode[];
  sourceOffset?: number;
}

function insertOutlineNode(root: MutableOutlineNode[], node: MutableOutlineNode): void {
  let parentList = root;
  while (parentList.length > 0) {
    const last = parentList[parentList.length - 1]!;
    if (last.level < node.level) parentList = last.children;
    else break;
  }
  parentList.push(node);
}

function headingOffsets(source: string): number[] {
  const offsets: number[] = [];
  let i = 0;
  while (i < source.length) {
    const start = source.indexOf("<", i);
    if (start < 0) break;
    if (source.startsWith("<!--", start)) {
      const end = source.indexOf("-->", start + 4);
      i = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", start)) {
      const end = source.indexOf("]]>", start + 9);
      i = end < 0 ? source.length : end + 3;
      continue;
    }
    let end = start + 1;
    let quote = "";
    while (end < source.length) {
      const ch = source[end]!;
      if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      end++;
    }
    const token = source.slice(start, end + 1);
    const name = /^<\s*([a-z][\w:-]*)/i.exec(token)?.[1]?.toLowerCase();
    i = end + 1;
    if (!name) continue;
    if (["script", "style", "ac:parameter", "ac:plain-text-body"].includes(name)) {
      const close = new RegExp(`<\\/\\s*${name}\\s*>`, "gi");
      close.lastIndex = i;
      const match = close.exec(source);
      i = match ? match.index + match[0].length : source.length;
      continue;
    }
    if (/^h[1-6]$/.test(name) && /^<\s*h[1-6](?:\s|\/?>)/i.test(token)) {
      offsets.push(start);
    }
  }
  return offsets;
}

export function makeOutlineCollector(source: string) {
  const root: MutableOutlineNode[] = [];
  const flat: MutableOutlineNode[] = [];
  const slugCounts = new Map<string, number>();
  const usedIds = new Set<string>();
  const reserveId = (base: string): string => {
    let id = base;
    let n = 2;
    while (usedIds.has(id)) id = `${base}-${n++}`;
    usedIds.add(id);
    return id;
  };

  return {
    reserveId,
    collect(level: number, el: Cheerio<any>, text: string): string {
      const original = el.attr("id")?.trim();
      let id: string;
      if (original && !/\s/.test(original)) {
        id = reserveId(original);
      } else {
        const slug = slugify(text);
        const n = (slugCounts.get(slug) ?? 0) + 1;
        slugCounts.set(slug, n);
        id = reserveId(`cf-h-${slug}-${n}`);
      }
      const node: MutableOutlineNode = { id, level, text, children: [] };
      insertOutlineNode(root, node);
      flat.push(node);
      return id;
    },
    finalize(): OutlineNode[] {
      const offsets = headingOffsets(source);
      for (let i = 0; i < Math.min(flat.length, offsets.length); i++) {
        flat[i]!.sourceOffset = offsets[i];
      }
      return root as OutlineNode[];
    },
  };
}
