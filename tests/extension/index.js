const assert = require("node:assert/strict");
const vscode = require("vscode");

exports.run = async () => {
  const workspace = vscode.workspace.workspaceFolders?.[0];
  assert.ok(workspace, "the sample workspace should be open");

  const document = await vscode.workspace.openTextDocument(
    vscode.Uri.joinPath(workspace.uri, "test.confluence"),
  );
  await vscode.window.showTextDocument(document, vscode.ViewColumn.One);

  const extension = vscode.extensions.getExtension("wake.confluence-previewer");
  assert.ok(extension, "the development extension should be installed");
  await extension.activate();
  assert.equal(extension.isActive, true);

  await vscode.commands.executeCommand("confluence-previewer.openPreview");
  await vscode.commands.executeCommand("confluence-previewer.refresh");
};
