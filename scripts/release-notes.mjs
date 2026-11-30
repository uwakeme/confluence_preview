#!/usr/bin/env node
/**
 * 生成 GitHub Release 说明（中文整节 + 英文整节并列）。
 *
 * 用法：
 *   node scripts/release-notes.mjs                          # 用 package.json 的版本，输出到 stdout
 *   node scripts/release-notes.mjs --version 0.3.0          # 指定版本
 *   node scripts/release-notes.mjs --tag v0.3.0              # 指定 tag（自动去掉前缀 v）
 *   node scripts/release-notes.mjs --out release-notes.md   # 写入文件
 *   node scripts/release-notes.mjs --check                  # 只校验，不输出正文
 *
 * 中文整节取自 CHANGELOG.md，英文整节取自 CHANGELOG.en.md，
 * 两边都必须存在 "## [版本]" 章节，否则报错退出。
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function die(message) {
  console.error("[release-notes] " + message);
  process.exit(1);
}

function printUsage() {
  console.log(
    "用法: node scripts/release-notes.mjs [--version <x.y.z>] [--tag <vX.Y.Z>] " +
      "[--out <file>] [--check] [--allow-version-mismatch]"
  );
}

function parseArgs(argv) {
  const opts = { version: null, out: null, check: false, allowVersionMismatch: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--version" || arg === "-v" || arg === "--tag" || arg === "-t") {
      opts.version = readValue(argv, i, arg);
      i += 1;
    } else if (arg === "--out" || arg === "-o") {
      opts.out = readValue(argv, i, arg);
      i += 1;
    } else if (arg === "--check") {
      opts.check = true;
    } else if (arg === "--allow-version-mismatch") {
      opts.allowVersionMismatch = true;
    } else if (arg === "--help" || arg === "-h") {
      printUsage();
      process.exit(0);
    } else {
      die("未知参数：" + arg);
    }
  }
  return opts;
}

/** 取参数值；缺值时报错，避免把下一个开关当成值吞掉。 */
function readValue(argv, index, flag) {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) die(flag + " 缺少取值。");
  return value;
}

function splitLines(text) {
  return text
    .split("\n")
    .map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}

/** 取出 "## [版本]" 章节的内容（不含标题行）；章节在下一个二级标题处结束。 */
function extractSection(markdown, version) {
  const lines = splitLines(markdown);
  const prefix = "## [" + version + "]";
  let start = -1;
  let tail = "";
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].startsWith(prefix)) {
      start = i;
      tail = lines[i].slice(prefix.length).trim();
      break;
    }
  }
  if (start === -1) return null;

  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].startsWith("## ")) {
      end = i;
      break;
    }
  }

  const body = lines.slice(start + 1, end).join("\n").trim();
  const date = tail.startsWith("- ") ? tail.slice(2).trim() : "";
  return { body, date };
}

function renderNotes({ version, date, zh, en, assetName, repoUrl }) {
  const lines = [];
  lines.push("# Confluence Preview v" + version);
  lines.push("");
  if (date) {
    lines.push("> 发布日期 / Released: " + date);
    lines.push("");
  }
  lines.push("## 更新内容");
  lines.push("");
  lines.push(zh);
  lines.push("");
  lines.push("## What's Changed");
  lines.push("");
  lines.push(en);
  lines.push("");
  lines.push("---");
  lines.push("");
  lines.push("## 安装 / Install");
  lines.push("");
  lines.push("下载下方的 " + assetName + " 文件，然后执行：");
  lines.push("");
  lines.push("    code --install-extension " + assetName);
  lines.push("");
  lines.push("或在 VS Code 中：扩展面板 → ⋯ → **从 VSIX 安装…**");
  lines.push("");
  lines.push("Download the " + assetName + " asset below, then:");
  lines.push("");
  lines.push("    code --install-extension " + assetName);
  lines.push("");
  lines.push("Or in VS Code: Extensions → ⋯ → **Install from VSIX…**");
  lines.push("");
  lines.push("---");
  lines.push("");
  lines.push(
    "完整更新日志 / Full changelog: [中文](" + repoUrl + "/blob/main/CHANGELOG.md)" +
      " · [English](" + repoUrl + "/blob/main/CHANGELOG.en.md)"
  );
  lines.push("");
  return lines.join("\n");
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const pkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const pkgVersion = pkg.version;

  let version = String(opts.version === null || opts.version === undefined ? pkgVersion : opts.version).trim();
  if (version.startsWith("v")) version = version.slice(1);
  if (!version) die("无法确定版本号。");

  if (version !== pkgVersion && !opts.allowVersionMismatch) {
    die(
      "版本不一致：package.json 是 " + pkgVersion + "，请求生成的是 " + version +
        "。请先同步 package.json 再打 tag（补修旧版本说明可加 --allow-version-mismatch）。"
    );
  }

  const zh = extractSection(readFileSync(path.join(repoRoot, "CHANGELOG.md"), "utf8"), version);
  if (!zh) {
    die(
      "CHANGELOG.md 里找不到 [" + version + "] 章节。" +
        "发布前请把 [Unreleased] 落成 [" + version + "] - 日期。"
    );
  }
  if (!zh.body) die("CHANGELOG.md 的 [" + version + "] 章节是空的。");

  const en = extractSection(readFileSync(path.join(repoRoot, "CHANGELOG.en.md"), "utf8"), version);
  if (!en) die("CHANGELOG.en.md 里找不到 [" + version + "] 章节。两份 changelog 必须同步落版本。");
  if (!en.body) die("CHANGELOG.en.md 的 [" + version + "] 章节是空的。");

  if (opts.check) {
    console.log("[release-notes] v" + version + " 校验通过（package.json " + pkgVersion + "）。");
    return;
  }

  const repoUrl = String(pkg.repository && pkg.repository.url ? pkg.repository.url : "")
    .replace(/\.git$/, "")
    .replace(/\/$/, "");
  const assetName = pkg.name + "-" + version + ".vsix";
  const notes = renderNotes({
    version,
    date: zh.date || en.date,
    zh: zh.body,
    en: en.body,
    assetName,
    repoUrl
  });

  if (opts.out) {
    writeFileSync(opts.out, notes, "utf8");
    console.log("[release-notes] 已写入 " + opts.out + "（v" + version + "，" + notes.length + " 字符）。");
  } else {
    process.stdout.write(notes);
  }
}

main();
