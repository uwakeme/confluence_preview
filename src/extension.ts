/**
 * Confluence Preview — VS Code extension entry point.
 */

import * as vscode from "vscode";
import { PreviewPanel } from "./previewPanel";

export function activate(context: vscode.ExtensionContext) {
  const previewPanel = new PreviewPanel(context);
  const register = (
    command: string,
    handler: () => void | Promise<void>,
  ): vscode.Disposable => vscode.commands.registerCommand(command, async () => {
    try {
      await handler();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(`Confluence preview command failed: ${message}`);
    }
  });

  context.subscriptions.push(
    register("confluence-previewer.openPreview", () => previewPanel.openForActiveEditor()),
    register("confluence-previewer.refresh", () => previewPanel.refresh()),
    register("confluence-previewer.copyHtml", () => previewPanel.copyRenderedHtml()),
    register("confluence-previewer.exportMarkdown", () => previewPanel.exportMarkdown()),
    register("confluence-previewer.exportHtml", () => previewPanel.exportStandaloneHtml()),
  );

  // Restore the preview panel after a window reload.
  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer("confluencePreview", {
      async deserializeWebviewPanel(panel, state) {
        await previewPanel.restore(panel, state);
      },
    }),
  );

  // Keep preview in sync with the editor: refresh on save or text change
  // (debounced) when the preview is showing this same document.
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((doc) => {
      previewPanel.onDocumentChanged(doc);
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      previewPanel.onDocumentChanged(event.document, /* debounce */ true);
    }),
  );

  // An open preview follows supported active editors, including documents in
  // other workspace folders. PreviewPanel recreates its webview when the
  // authorized source directory changes.
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      previewPanel.onActiveEditorChanged(editor);
    }),
  );

  // Editor scroll → preview scroll sync.
  context.subscriptions.push(
    vscode.window.onDidChangeTextEditorVisibleRanges((event) => {
      previewPanel.onEditorScroll(event.textEditor);
    }),
  );

  // Menu/keybinding gating for the optional HTML fallback.
  const syncHtmlContext = () => {
    const enabled = vscode.workspace
      .getConfiguration("confluence-previewer")
      .get<boolean>("enableForHtml", false);
    void vscode.commands.executeCommand(
      "setContext",
      "confluence-previewer.enableForHtml",
      enabled,
    );
  };
  syncHtmlContext();
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration("confluence-previewer")) return;
      syncHtmlContext();
      previewPanel.refresh();
    }),
  );
}

export function deactivate() {}
