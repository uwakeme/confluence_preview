import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { runTests } from "@vscode/test-electron";

const root = fileURLToPath(new URL("../../", import.meta.url));
const exitCode = await runTests({
  version: "1.75.0",
  vscodeExecutablePath: process.env.VSCODE_TEST_EXECUTABLE_PATH,
  cachePath: path.join(root, ".vscode-test"),
  extensionDevelopmentPath: root,
  extensionTestsPath: path.join(root, "tests", "extension", "index.js"),
  launchArgs: [
    path.join(root, "tests"),
    "--disable-workspace-trust",
    "--disable-gpu",
  ],
});

if (exitCode !== 0) process.exitCode = exitCode;
