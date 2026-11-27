import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadTypeScript(relativePath) {
  const result = buildSync({
    entryPoints: [path.join(projectRoot, relativePath)],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    target: "node16",
    logLevel: "silent",
  });
  const source = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
}

const {
  LocalFileResolver,
  isPathInside,
  isSafeRelativePath,
  pathsEqual,
  resolveConfinedPath,
} = await loadTypeScript("src/localFiles.ts");
const {
  MAX_EMBEDDED_IMAGE_BYTES,
  buildStandaloneHtml,
  imageDataUri,
  imageMimeType,
  imagePlaceholderDataUri,
  linkStandaloneAttachments,
  relativeFileHref,
} = await loadTypeScript("src/standaloneHtml.ts");

function temporaryDirectory(t) {
  const directory = mkdtempSync(path.join(tmpdir(), "confluence-host-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("local path constraints enforce directory containment", () => {
  const root = path.resolve("attachments");
  assert.equal(isPathInside(root, root), true);
  assert.equal(isPathInside(root, path.join(root, "images", "a.png")), true);
  assert.equal(isPathInside(root, path.resolve("attachments-other", "a.png")), false);
  assert.equal(isPathInside(root, path.resolve("attachments", "..", "secret.png")), false);
  assert.equal(pathsEqual(root, path.join(root, ".")), true);
});

test("attachment references reject absolute paths, schemes, NUL, and traversal", () => {
  assert.equal(isSafeRelativePath("images/a b.png"), true);
  assert.equal(isSafeRelativePath("../root/a.png"), true);
  for (const invalid of [
    "",
    "a\0b.png",
    "https://example.com/a.png",
    "file:///tmp/a.png",
    "vscode-webview://resource/a.png",
    "javascript:alert(1)",
    "C:\\temp\\a.png",
    "C:relative.png",
    "\\\\server\\share\\a.png",
    "/tmp/a.png",
  ]) {
    assert.equal(isSafeRelativePath(invalid), false, invalid);
  }

  const root = path.resolve("attachments");
  assert.equal(resolveConfinedPath(root, "images/a.png"), path.join(root, "images", "a.png"));
  assert.equal(resolveConfinedPath(root, "../secret.png"), undefined);
  assert.equal(resolveConfinedPath(root, path.join(root, "a.png")), undefined);
});

test("LocalFileResolver handles missing files, directories, and realpath containment", (t) => {
  const directory = temporaryDirectory(t);
  const root = path.join(directory, "root");
  const outside = path.join(directory, "root-outside");
  mkdirSync(root);
  mkdirSync(outside);
  writeFileSync(path.join(root, "real.png"), "image");
  writeFileSync(path.join(outside, "secret.png"), "secret");
  mkdirSync(path.join(root, "folder"));

  const resolver = new LocalFileResolver(root);
  assert.equal(resolver.resolve("real.png"), path.join(root, "real.png"));
  assert.equal(resolver.resolve("missing.png"), undefined);
  assert.equal(resolver.resolve("folder"), undefined);
  assert.equal(resolver.resolve("../root-outside/secret.png"), undefined);

  let linked = false;
  try {
    symlinkSync(path.join(outside, "secret.png"), path.join(root, "escape.png"), "file");
    symlinkSync(path.join(root, "real.png"), path.join(root, "inside.png"), "file");
    linked = true;
  } catch {
    // Creating symlinks can require elevated privileges on Windows.
  }
  if (linked) {
    assert.equal(resolver.resolve("escape.png"), undefined);
    assert.equal(resolver.resolve("inside.png"), path.join(root, "real.png"));
  }
});

test("LocalFileResolver caches successful realpath/stat results until invalidated", (t) => {
  const directory = temporaryDirectory(t);
  const filename = path.join(directory, "a.png");
  writeFileSync(filename, "a");
  const resolver = new LocalFileResolver(directory);
  assert.equal(resolver.stat("a.png").size, 1);
  writeFileSync(filename, "longer");
  assert.equal(resolver.stat("a.png").size, 1);
  resolver.invalidate();
  assert.equal(resolver.stat("a.png").size, 6);
});

test("LocalFileResolver revalidates cached paths after directory links change", (t) => {
  const directory = temporaryDirectory(t);
  const root = path.join(directory, "root");
  const linked = path.join(root, "linked");
  const outside = path.join(directory, "outside");
  mkdirSync(linked, { recursive: true });
  mkdirSync(outside);
  writeFileSync(path.join(linked, "a.txt"), "inside");
  writeFileSync(path.join(outside, "a.txt"), "OUTSIDE-SECRET");

  const resolver = new LocalFileResolver(root);
  assert.equal(resolver.resolve("linked/a.txt"), path.join(linked, "a.txt"));
  rmSync(linked, { recursive: true });
  try {
    symlinkSync(outside, linked, process.platform === "win32" ? "junction" : "dir");
  } catch {
    t.skip("directory links are unavailable on this platform");
    return;
  }
  assert.equal(resolver.resolve("linked/a.txt"), undefined);
});

test("LocalFileResolver bounds reads and observes growth despite cached stat", (t) => {
  const directory = temporaryDirectory(t);
  const filename = path.join(directory, "a.png");
  writeFileSync(filename, "a");
  const resolver = new LocalFileResolver(directory);
  assert.equal(resolver.stat("a.png").size, 1);
  assert.deepEqual(resolver.read("a.png", 1), Buffer.from("a"));
  writeFileSync(filename, "longer");
  assert.equal(resolver.read("a.png", 5), undefined);
  assert.deepEqual(resolver.read("a.png", 6), Buffer.from("longer"));
  assert.equal(resolver.read("a.png", -1), undefined);
});

test("standalone HTML has a fresh-nonce CSP, two nonced scripts, and escaped metadata", () => {
  const nonce = "test_nonce_1234567890";
  const html = buildStandaloneHtml({
    title: '</title><script>alert("title")</script>',
    bodyHtml: '<h1 id="heading">Safe parser output</h1>',
    css: "body { color: red; }",
    highlightJs: "window.hljs = {};",
    nonce,
    language: 'zh-CN" onload="alert(1)',
  });

  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none';/);
  assert.match(html, /style-src 'unsafe-inline';/);
  assert.ok(html.includes(`script-src 'nonce-${nonce}';`));
  assert.match(html, /img-src data:;/);
  assert.match(html, /object-src 'none'; base-uri 'none'; form-action 'none';/);
  assert.equal((html.match(/<script nonce="test_nonce_1234567890">/g) ?? []).length, 2);
  assert.doesNotMatch(html, /vscode-webview:/i);
  assert.ok(html.includes("&lt;/title&gt;&lt;script&gt;alert(&quot;title&quot;)&lt;/script&gt;"));
  assert.ok(html.includes('lang="zh-CN&quot; onload=&quot;alert(1)"'));
  assert.throws(() => buildStandaloneHtml({
    title: "x", bodyHtml: "", css: "", highlightJs: "", nonce: "bad';", language: "en",
  }), /valid random nonce/);
});

test("standalone image encoding limits size and emits safe data URIs", () => {
  assert.equal(imageMimeType("diagram.SVG"), "image/svg+xml");
  assert.equal(imageMimeType("notes.pdf"), undefined);
  assert.equal(imageDataUri(Buffer.from([0, 1, 2]), "image/png"), "data:image/png;base64,AAEC");
  assert.equal(imageDataUri(Buffer.from("x"), "text/html"), undefined);
  assert.equal(imageDataUri(Buffer.alloc(MAX_EMBEDDED_IMAGE_BYTES + 1), "image/png"), undefined);
  assert.match(imagePlaceholderDataUri(), /^data:image\/svg\+xml;base64,/);
});

test("standalone attachment links are relative and URL-encoded", () => {
  const from = path.resolve("export");
  const target = path.resolve("attachments", "images", "a b#c.png");
  assert.equal(relativeFileHref(from, target), "../attachments/images/a%20b%23c.png");
});

test("standalone attachment rewriting uses only successfully resolved filenames", () => {
  const body =
    '<a class="cf-link cf-attachment-link" href="#" data-attachment="a b.png">A</a>' +
    '<a class="cf-link cf-attachment-link" href="#" data-attachment="missing.png">M</a>';
  const html = linkStandaloneAttachments(body, new Map([["a b.png", "../files/a%20b.png"]]));
  assert.match(html, /href="\.\.\/files\/a%20b\.png"/);
  assert.match(html, /target="_blank"/);
  assert.match(html, /href="#" data-attachment="missing\.png"/);
});
