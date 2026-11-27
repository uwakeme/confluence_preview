/**
 * PreviewPanel — owns the lifecycle of the Confluence preview webview.
 *
 * Source parsing is synchronous, so refreshes are coalesced instead of being
 * moved to a worker. Results are cached by document version and parse config.
 */

import * as path from "node:path";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import * as vscode from "vscode";
import { parseConfluence, confluenceToMarkdown } from "./parser";
import type { OutlineNode, ParseOptions, ParseResult } from "./parser";
import { isAllowedExternalHref } from "./links";
import { escapeHtml, escapeAttr } from "./parser/sanitize";
import { LocalFileResolver, pathsEqual } from "./localFiles";
import {
  buildStandaloneHtml,
  imageDataUri,
  imageMimeType,
  imagePlaceholderDataUri,
  linkStandaloneAttachments,
  MAX_EMBEDDED_IMAGE_BYTES,
  relativeFileHref,
} from "./standaloneHtml";

// The parser adds resolveLocalImage alongside resolveLocalFile. Keeping the
// intersection here also lets the host typecheck while that change lands.
type HostParseOptions = ParseOptions & {
  resolveLocalImage?: (filename: string) => string | undefined;
};

const MAX_PARSE_CACHE_ENTRIES = 20;
const MAX_MESSAGE_FIELD_LENGTH = 4096;
const MAX_NAVIGATION_TARGET_LENGTH = 512;

export class PreviewPanel {
  private panel: vscode.WebviewPanel | undefined;
  private currentDoc: vscode.TextDocument | undefined;
  private authorizedDocRoot: string | undefined;
  private refreshTimer: NodeJS.Timeout | undefined;
  private pendingRefresh = false;
  private refreshInFlight: Promise<void> | undefined;
  private refreshCycle = 0;
  private lastOutline: OutlineNode[] = [];
  private readonly parseCache = new Map<string, ParseResult>();
  private lastRenderedPanel: vscode.WebviewPanel | undefined;
  private lastRenderedKey: string | undefined;
  private lastRenderedDirty: boolean | undefined;
  private localResolver: LocalFileResolver | undefined;
  private localResolverDocument: string | undefined;

  constructor(private readonly context: vscode.ExtensionContext) {}

  // --------------------------------------------------------------------
  // Public command surface
  // --------------------------------------------------------------------

  openForActiveEditor(): void {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      void vscode.window.showInformationMessage(
        "Open a Confluence file (.confluence / .cfl) first.",
      );
      return;
    }
    if (!this.isSupported(editor.document)) {
      void vscode.window.showInformationMessage(
        "This file is not a Confluence document. For .html files, enable confluence-previewer.enableForHtml.",
      );
      return;
    }
    this.bindDoc(editor.document);
    this.showPanel();
    this.requestRefresh();
  }

  /** Switch an already-open preview without stealing editor focus. */
  onActiveEditorChanged(editor: vscode.TextEditor | undefined): void {
    if (!this.panel || !editor || !this.isSupported(editor.document)) return;
    this.bindDoc(editor.document);
    this.showPanel(false);
    this.requestRefresh();
  }

  refresh(): void {
    // An explicit refresh retries failures but still reuses valid parsed data.
    this.lastRenderedKey = undefined;
    this.requestRefresh();
  }

  onDocumentChanged(doc: vscode.TextDocument, debounce = false): void {
    if (!this.panel || !this.currentDoc) return;
    if (!sameDocument(doc, this.currentDoc)) return;

    this.localResolver?.invalidate();
    // The text version usually changes the cache key anyway. Clearing here
    // also lets a save observe newly added or replaced local attachments.
    this.parseCache.clear();
    if (debounce) {
      const ms = this.config().get<number>("refreshDebounce", 250);
      this.requestRefresh(Math.max(0, ms));
    } else {
      this.requestRefresh();
    }
  }

  /** Editor scrolled → keep the preview at the corresponding heading. */
  onEditorScroll(editor: vscode.TextEditor): void {
    if (!this.panel || !this.panel.visible || !this.currentDoc) return;
    if (!sameDocument(editor.document, this.currentDoc)) return;
    const topLine = editor.visibleRanges[0]?.start.line ?? 0;

    let target: OutlineNode | undefined;
    for (const node of flattenOutline(this.lastOutline)) {
      if (node.sourceOffset === undefined) continue;
      const line = this.currentDoc.positionAt(node.sourceOffset).line;
      if (line <= topLine) target = node;
      else break;
    }
    void Promise.resolve(this.panel.webview.postMessage({
      command: "syncScroll",
      target: target?.id ?? null,
    })).catch((error) => showError("Unable to synchronize preview scrolling", error));
  }

  async copyRenderedHtml(): Promise<void> {
    const doc = this.targetDoc();
    if (!doc) return this.noDocumentMessage();
    const { html } = parseConfluence(doc.getText(), this.parseOptions(doc, this.panel));
    await vscode.env.clipboard.writeText(html);
    void vscode.window.showInformationMessage("Rendered HTML copied to clipboard.");
  }

  async exportMarkdown(): Promise<void> {
    const doc = this.targetDoc();
    if (!doc) return this.noDocumentMessage();
    const md = confluenceToMarkdown(doc.getText(), this.parseOptions(doc, this.panel));
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(doc.uri.fsPath.replace(/\.[^.]+$/, "") + ".md"),
      filters: { Markdown: ["md"] },
    });
    if (!target) return;
    await vscode.workspace.fs.writeFile(target, Buffer.from(md, "utf8"));
    void vscode.window.showInformationMessage(`Markdown exported to ${target.fsPath}`);
  }

  async exportStandaloneHtml(): Promise<void> {
    const doc = this.targetDoc();
    if (!doc) return this.noDocumentMessage();
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(doc.uri.fsPath.replace(/\.[^.]+$/, "") + ".html"),
      filters: { HTML: ["html"] },
    });
    if (!target) return;

    // Export always parses the current text again with portable file callbacks.
    const warnings = new Set<string>();
    const attachmentLinks = new Map<string, string>();
    const options = this.parseOptions(
      doc,
      undefined,
      path.dirname(target.fsPath),
      warnings,
      attachmentLinks,
    );
    const result = parseConfluence(doc.getText(), options);
    const mediaRoot = path.join(this.context.extensionPath, "dist", "media");
    const [css, hljs] = await Promise.all([
      readFile(path.join(mediaRoot, "style.css"), "utf8"),
      readFile(path.join(mediaRoot, "highlight.min.js"), "utf8"),
    ]);
    const html = buildStandaloneHtml({
      title: path.basename(doc.fileName),
      bodyHtml: linkStandaloneAttachments(result.html, attachmentLinks),
      css,
      highlightJs: hljs,
      nonce: randomBytes(16).toString("base64url"),
      language: vscode.env.language,
    });
    await vscode.workspace.fs.writeFile(target, Buffer.from(html, "utf8"));
    void vscode.window.showInformationMessage(`Standalone HTML exported to ${target.fsPath}`);
    if (warnings.size > 0) {
      void vscode.window.showWarningMessage(
        `Standalone HTML exported with ${warnings.size} local image warning(s). ` +
        "Oversized or unsupported images remain placeholders.",
      );
    }
  }

  /** Called by the webview panel serializer on window reload. */
  async restore(panel: vscode.WebviewPanel, state: unknown): Promise<void> {
    this.panel = panel;
    this.attachPanel(panel);
    const uri = (state as { uri?: unknown } | undefined)?.uri;
    if (typeof uri !== "string" || !uri || uri.length > MAX_MESSAGE_FIELD_LENGTH) return;
    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(uri));
      if (!this.isSupported(doc)) return;
      this.bindDoc(doc);
      // Serialized panels do not expose their original resource roots. Replace
      // the panel unconditionally instead of trusting restored permissions.
      this.disposePanel();
      this.showPanel(false);
      this.requestRefresh();
    } catch (error) {
      showError("Unable to restore the Confluence preview", error);
    }
  }

  // --------------------------------------------------------------------
  // Internals
  // --------------------------------------------------------------------

  private config(): vscode.WorkspaceConfiguration {
    return vscode.workspace.getConfiguration("confluence-previewer");
  }

  private isSupported(doc: vscode.TextDocument): boolean {
    if (doc.languageId === "confluence") return true;
    if (/\.(confluence|cfl|confluence-storage)$/i.test(doc.fileName)) return true;
    if (doc.languageId === "html") return this.config().get<boolean>("enableForHtml", false);
    return false;
  }

  /** The bound document, or the active editor when no preview is open. */
  private targetDoc(): vscode.TextDocument | undefined {
    if (this.currentDoc) return this.currentDoc;
    const editor = vscode.window.activeTextEditor;
    if (editor && this.isSupported(editor.document)) return editor.document;
    return undefined;
  }

  private noDocumentMessage(): void {
    void vscode.window.showInformationMessage(
      "Open a Confluence file (or its preview) first.",
    );
  }

  private bindDoc(doc: vscode.TextDocument): void {
    const documentKey = doc.uri.toString();
    const changed = this.currentDoc?.uri.toString() !== documentKey;
    this.currentDoc = doc;

    if (changed) {
      this.refreshCycle++;
      this.cancelPendingRefresh();
      this.parseCache.clear();
      this.lastOutline = [];
      this.lastRenderedPanel = undefined;
      this.lastRenderedKey = undefined;
      this.lastRenderedDirty = undefined;
      this.localResolver = undefined;
      this.localResolverDocument = undefined;
    }

    const docDir = path.dirname(doc.uri.fsPath);
    if (this.panel && this.authorizedDocRoot && !pathsEqual(this.authorizedDocRoot, docDir)) {
      // Webview resource roots are fixed at creation. Never broaden them to a
      // workspace: replace the panel when the source directory changes.
      this.disposePanel();
    }
    if (this.panel) {
      this.panel.title = `Confluence Preview — ${path.basename(doc.fileName)}`;
    }
  }

  private localFilesFor(doc: vscode.TextDocument): LocalFileResolver {
    const key = doc.uri.toString();
    if (!this.localResolver || this.localResolverDocument !== key) {
      this.localResolver = new LocalFileResolver(path.dirname(doc.uri.fsPath));
      this.localResolverDocument = key;
    }
    return this.localResolver;
  }

  private parseOptions(
    doc: vscode.TextDocument,
    panel: vscode.WebviewPanel | undefined = this.panel,
    linkDirectory?: string,
    warnings?: Set<string>,
    attachmentLinks?: Map<string, string>,
  ): HostParseOptions {
    const cfg = this.config();
    const localFiles = cfg.get<boolean>("localFiles", true);
    const resolver = localFiles ? this.localFilesFor(doc) : undefined;
    const standalone = linkDirectory !== undefined;

    const resolveLocalFile = resolver
      ? (filename: string): string | undefined => {
          const absolute = resolver.resolve(filename);
          if (!absolute) return undefined;
          if (standalone) {
            const href = relativeFileHref(linkDirectory, absolute);
            attachmentLinks?.set(filename, href);
            return href;
          }
          if (!panel) return undefined;
          return panel.webview.asWebviewUri(vscode.Uri.file(absolute)).toString();
        }
      : undefined;

    const resolveLocalImage = resolver
      ? (filename: string): string | undefined => {
          if (!standalone) return resolveLocalFile?.(filename);
          const info = resolver.stat(filename);
          if (!info) return undefined;
          const mimeType = imageMimeType(filename) ?? imageMimeType(info.path);
          if (!mimeType) {
            warnings?.add(`Unsupported local image: ${filename}`);
            return imagePlaceholderDataUri();
          }
          if (info.size > MAX_EMBEDDED_IMAGE_BYTES) {
            warnings?.add(`Local image exceeds the 5 MiB export limit: ${filename}`);
            return imagePlaceholderDataUri();
          }
          try {
            const buffer = resolver.read(filename, MAX_EMBEDDED_IMAGE_BYTES);
            if (!buffer) {
              warnings?.add(`Unable to read local image within the 5 MiB export limit: ${filename}`);
              return imagePlaceholderDataUri();
            }
            const uri = imageDataUri(buffer, mimeType);
            if (!uri) {
              warnings?.add(`Local image exceeds the 5 MiB export limit: ${filename}`);
              return imagePlaceholderDataUri();
            }
            return uri;
          } catch {
            warnings?.add(`Unable to read local image: ${filename}`);
            return imagePlaceholderDataUri();
          }
        }
      : undefined;

    return {
      baseUrl: cfg.get<string>("baseUrl", ""),
      jiraBaseUrl: cfg.get<string>("jiraBaseUrl", ""),
      resolveLocalFile,
      resolveLocalImage,
    };
  }

  private resolveLocalPath(filename: string, doc = this.currentDoc): string | undefined {
    if (!doc) return undefined;
    return this.localFilesFor(doc).resolve(filename);
  }

  private mediaRoot(): string {
    return path.join(this.context.extensionPath, "dist", "media");
  }

  private showPanel(reveal = true): void {
    if (this.panel) {
      if (reveal) this.panel.reveal(vscode.ViewColumn.Beside);
      return;
    }

    const docDir = this.currentDoc ? path.dirname(this.currentDoc.uri.fsPath) : undefined;
    const roots = [vscode.Uri.file(this.mediaRoot())];
    if (docDir) roots.push(vscode.Uri.file(docDir));

    const panel = vscode.window.createWebviewPanel(
      "confluencePreview",
      this.currentDoc
        ? `Confluence Preview — ${path.basename(this.currentDoc.fileName)}`
        : "Confluence Preview",
      vscode.ViewColumn.Beside,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: roots,
      },
    );
    this.authorizedDocRoot = docDir;
    this.panel = panel;
    this.attachPanel(panel);
  }

  private attachPanel(panel: vscode.WebviewPanel): void {
    const styleUri = panel.webview.asWebviewUri(vscode.Uri.file(path.join(this.mediaRoot(), "style.css")));
    const scriptUri = panel.webview.asWebviewUri(vscode.Uri.file(path.join(this.mediaRoot(), "script.js")));
    const hlUri = panel.webview.asWebviewUri(vscode.Uri.file(path.join(this.mediaRoot(), "highlight.min.js")));

    this.parseCache.clear();
    this.lastRenderedPanel = undefined;
    this.lastRenderedKey = undefined;
    this.lastRenderedDirty = undefined;
    panel.webview.html = renderPreviewShell(
      styleUri.toString(),
      scriptUri.toString(),
      hlUri.toString(),
      panel.webview.cspSource,
      vscode.env.language,
    );

    panel.onDidDispose(() => {
      if (this.panel !== panel) return;
      this.panel = undefined;
      this.authorizedDocRoot = undefined;
      this.currentDoc = undefined;
      this.refreshCycle++;
      this.cancelPendingRefresh();
      this.parseCache.clear();
      this.lastOutline = [];
      this.lastRenderedPanel = undefined;
      this.lastRenderedKey = undefined;
      this.lastRenderedDirty = undefined;
      this.localResolver = undefined;
      this.localResolverDocument = undefined;
      void vscode.commands.executeCommand("setContext", "confluence-previewer.previewActive", false);
    });

    panel.webview.onDidReceiveMessage((message: unknown) => {
      const msg = validateWebviewMessage(message);
      if (!msg) return;
      switch (msg.command) {
        case "ready":
          this.requestRefresh();
          break;
        case "navigate":
          void this.runHostAction(() => this.handleNavigate(msg.target!));
          break;
        case "openLink":
          void this.runHostAction(() => this.handleOpenLink(msg.href!));
          break;
        case "openAttachment":
          void this.runHostAction(() => this.handleOpenAttachment(msg.filename!));
          break;
      }
    });

    void vscode.commands.executeCommand("setContext", "confluence-previewer.previewActive", true);
  }

  private disposePanel(): void {
    const panel = this.panel;
    if (!panel) return;
    // Clear first so the old disposal callback cannot clear a newly bound doc.
    this.panel = undefined;
    this.authorizedDocRoot = undefined;
    this.refreshCycle++;
    this.cancelPendingRefresh();
    this.parseCache.clear();
    this.lastOutline = [];
    this.lastRenderedPanel = undefined;
    this.lastRenderedKey = undefined;
    this.lastRenderedDirty = undefined;
    panel.dispose();
  }

  private cancelPendingRefresh(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = undefined;
    this.pendingRefresh = false;
  }

  private requestRefresh(delay = 0): void {
    this.pendingRefresh = true;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = undefined;
    if (delay > 0) {
      this.refreshTimer = setTimeout(() => {
        this.refreshTimer = undefined;
        this.flushRefresh();
      }, delay);
      return;
    }
    this.flushRefresh();
  }

  private flushRefresh(): void {
    if (!this.pendingRefresh || this.refreshInFlight || !this.panel || !this.currentDoc) return;
    this.pendingRefresh = false;
    const operation = this.performRefresh();
    this.refreshInFlight = operation;
    const finished = () => {
      if (this.refreshInFlight !== operation) return;
      this.refreshInFlight = undefined;
      if (this.pendingRefresh && !this.refreshTimer) this.flushRefresh();
    };
    void operation.then(finished, finished);
  }

  private refreshKey(doc: vscode.TextDocument): string {
    const cfg = this.config();
    return JSON.stringify([
      doc.uri.toString(),
      doc.version,
      cfg.get<string>("baseUrl", ""),
      cfg.get<string>("jiraBaseUrl", ""),
      cfg.get<boolean>("localFiles", true),
      cfg.get<boolean>("outlineVisible", true),
    ]);
  }

  private async performRefresh(): Promise<void> {
    const panel = this.panel;
    const doc = this.currentDoc;
    if (!panel || !doc) return;
    const cycle = this.refreshCycle;
    const version = doc.version;
    const text = doc.getText();
    const dirty = doc.isDirty;
    const key = this.refreshKey(doc);
    const isCurrent = () =>
      this.panel === panel && this.currentDoc === doc &&
      this.refreshCycle === cycle && doc.version === version;

    if (
      isCurrent() && this.lastRenderedPanel === panel &&
      this.lastRenderedKey === key && this.lastRenderedDirty === dirty
    ) return;

    try {
      let result = this.parseCache.get(key);
      if (!result) {
        result = parseConfluence(text, this.parseOptions(doc, panel));
        if (this.parseCache.size >= MAX_PARSE_CACHE_ENTRIES) {
          const oldest = this.parseCache.keys().next().value as string | undefined;
          if (oldest !== undefined) this.parseCache.delete(oldest);
        }
        this.parseCache.set(key, result);
      }

      if (!isCurrent()) return;
      this.lastOutline = result.outline;
      await panel.webview.postMessage({
        command: "render",
        payload: {
          title: doc.fileName,
          html: result.html,
          outline: result.outline,
          warnings: result.warnings,
          macros: result.macros,
          dirty,
          uri: doc.uri.toString(),
          outlineVisible: this.config().get<boolean>("outlineVisible", true),
        },
      });
      if (isCurrent()) {
        this.lastRenderedPanel = panel;
        this.lastRenderedKey = key;
        this.lastRenderedDirty = dirty;
      }
    } catch (error) {
      if (!isCurrent()) return;
      this.lastOutline = [];
      const message = String(error instanceof Error ? error.message : error);
      try {
        await panel.webview.postMessage({
          command: "render",
          payload: {
            title: doc.fileName,
            html: `<div class="cf-error" role="alert"><strong>Parse error:</strong><pre>${escapeHtml(message)}</pre></div>`,
            outline: [],
            warnings: [message],
            macros: [],
            dirty: doc.isDirty,
            uri: doc.uri.toString(),
            outlineVisible: this.config().get<boolean>("outlineVisible", true),
          },
        });
        if (isCurrent()) {
          this.lastRenderedPanel = panel;
          this.lastRenderedKey = key;
          this.lastRenderedDirty = dirty;
        }
      } catch (postError) {
        showError("Unable to refresh the Confluence preview", postError);
      }
    }
  }

  private async runHostAction(action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error) {
      showError("Confluence preview action failed", error);
    }
  }

  private async handleNavigate(target: string): Promise<void> {
    if (!this.currentDoc) return;
    const node = flattenOutline(this.lastOutline).find((n) => n.id === target);
    if (!node || node.sourceOffset === undefined) return;
    const pos = this.currentDoc.positionAt(node.sourceOffset);
    const editor = await vscode.window.showTextDocument(this.currentDoc);
    editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    editor.selection = new vscode.Selection(pos, pos);
  }

  private async handleOpenLink(href: string): Promise<void> {
    if (!href || !isAllowedExternalHref(href)) return;
    await vscode.env.openExternal(vscode.Uri.parse(href));
  }

  private async handleOpenAttachment(filename: string): Promise<void> {
    const absolute = this.resolveLocalPath(filename);
    if (!absolute) {
      void vscode.window.showWarningMessage(`Attachment not found next to the source file: ${filename}`);
      return;
    }
    await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(absolute));
  }
}

// ----------------------------------------------------------------------

function sameDocument(left: vscode.TextDocument, right: vscode.TextDocument): boolean {
  return left.uri.toString() === right.uri.toString();
}

function flattenOutline(nodes: OutlineNode[]): OutlineNode[] {
  const out: OutlineNode[] = [];
  const walk = (list: OutlineNode[]) => {
    for (const node of list) {
      out.push(node);
      walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

interface WebviewMessage {
  command: "ready" | "navigate" | "openLink" | "openAttachment";
  target?: string;
  href?: string;
  filename?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isMessageString(value: unknown, maximum: number, allowEmpty = false): value is string {
  return typeof value === "string" && value.length <= maximum && (allowEmpty || value.length > 0);
}

/** Validate both the command and every field before crossing into host APIs. */
function validateWebviewMessage(value: unknown): WebviewMessage | undefined {
  if (!isRecord(value)) return undefined;
  if (!isMessageString(value.command, 64)) return undefined;
  switch (value.command) {
    case "ready":
      return { command: "ready" };
    case "navigate":
      return isMessageString(value.target, MAX_NAVIGATION_TARGET_LENGTH)
        ? { command: "navigate", target: value.target }
        : undefined;
    case "openLink":
      return isMessageString(value.href, MAX_MESSAGE_FIELD_LENGTH)
        ? { command: "openLink", href: value.href }
        : undefined;
    case "openAttachment":
      return isMessageString(value.filename, MAX_MESSAGE_FIELD_LENGTH)
        ? { command: "openAttachment", filename: value.filename }
        : undefined;
    default:
      return undefined;
  }
}

function showError(prefix: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  void vscode.window.showErrorMessage(`${prefix}: ${message}`);
}

export function renderPreviewShell(
  styleUri: string,
  scriptUri: string,
  hlUri: string,
  cspSource: string,
  language: string,
): string {
  return `<!DOCTYPE html>
<html lang="${escapeAttr(language || "en")}">
<head>
<meta charset="UTF-8"/>
<meta http-equiv="Content-Security-Policy" content="${escapeAttr(`default-src 'none'; style-src ${cspSource} 'unsafe-inline'; script-src ${cspSource}; img-src ${cspSource} data:; font-src ${cspSource};`)}"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<link rel="stylesheet" href="${escapeAttr(styleUri)}"/>
<title>Confluence Preview</title>
</head>
<body class="vscode-light">
<div id="app">
  <header class="cf-header">
    <span class="cf-title" id="cf-title">Confluence Preview</span>
    <span class="cf-dirty" id="cf-dirty" role="status" aria-live="polite" aria-atomic="true" hidden>● unsaved</span>
    <span class="cf-spacer"></span>
    <span class="cf-warning" id="cf-warning" role="status" aria-live="polite" aria-atomic="true" hidden></span>
    <button class="cf-header-btn" id="cf-toggle-outline" type="button">Hide outline</button>
  </header>
  <main class="cf-main">
    <aside class="cf-outline-pane" id="cf-outline-pane">
      <div class="cf-outline-header">Outline</div>
      <nav class="cf-outline" id="cf-outline"></nav>
    </aside>
    <article class="cf-content" id="cf-content" aria-busy="true"></article>
  </main>
</div>
<script src="${escapeAttr(hlUri)}"></script>
<script src="${escapeAttr(scriptUri)}"></script>
</body>
</html>`;
}
