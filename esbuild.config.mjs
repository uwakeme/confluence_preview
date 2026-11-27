import * as esbuild from "esbuild";
import { copyFile, mkdir } from "node:fs/promises";
import { watch } from "node:fs";

const watchMode = process.argv.includes("--watch");
const production = !watchMode && process.argv.includes("--production");

/** @type {esbuild.BuildOptions} */
const buildOptions = {
  entryPoints: ["src/extension.ts"],
  bundle: true,
  outfile: "dist/extension.js",
  platform: "node",
  // VS Code 1.75 ships Node 16 in the extension host.
  target: "node16",
  format: "cjs",
  sourcemap: !production,
  minify: production,
  external: ["vscode"],
  logLevel: "info",
  treeShaking: true,
};

async function copyWebviewAssets() {
  await mkdir("dist/media", { recursive: true });
  await Promise.all([
    copyFile("src/media/style.css", "dist/media/style.css"),
    copyFile("src/media/script.js", "dist/media/script.js"),
    copyFile("src/media/highlight.min.js", "dist/media/highlight.min.js"),
  ]);
}

async function run() {
  await copyWebviewAssets();
  if (watchMode) {
    const context = await esbuild.context(buildOptions);
    await context.watch();

    let copyTimer;
    const mediaWatcher = watch("src/media", { persistent: true }, () => {
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        copyWebviewAssets().catch((error) => {
          console.error("[esbuild] unable to copy webview assets", error);
        });
      }, 75);
    });

    const close = async () => {
      clearTimeout(copyTimer);
      mediaWatcher.close();
      await context.dispose();
    };
    process.once("SIGINT", () => void close().then(() => process.exit(0)));
    process.once("SIGTERM", () => void close().then(() => process.exit(0)));
    console.log("[esbuild] watching extension and webview assets...");
  } else {
    await esbuild.build(buildOptions);
    console.log(`[esbuild] ${production ? "production" : "development"} build complete`);
  }
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
