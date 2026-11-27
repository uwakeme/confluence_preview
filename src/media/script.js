/* ============================================================
   Confluence Preview — webview renderer script.
   Receives parsed HTML from the extension and renders it,
   wires up outline navigation, scroll sync and code line numbers.
   ============================================================ */

(function () {
  const vscode = acquireVsCodeApi();
  const narrowOutlineQuery = window.matchMedia("(max-width: 560px)");
  const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  let currentOutline = [];
  let currentUri = null;
  let headingElements = [];
  let outlineLinks = [];
  let outlineLinkById = new Map();
  let activeOutlineLink = null;
  let activeOutlineId = null;
  let hasRendered = false;

  const persisted = vscode.getState() || {};
  const hasSavedOutline = Object.prototype.hasOwnProperty.call(persisted, "outlineHidden");
  let outlineHidden = !!persisted.outlineHidden;
  let outlinePreferenceSet = hasSavedOutline && persisted.outlinePreferenceSet !== false;
  let visibilityInitialized = hasSavedOutline;

  function postMessage(msg) {
    vscode.postMessage(msg);
  }

  function persistState() {
    vscode.setState({ uri: currentUri, outlineHidden, outlinePreferenceSet });
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  }

  function scrollBehavior() {
    return reducedMotionQuery && reducedMotionQuery.matches ? "auto" : "smooth";
  }

  // ---------- Outline ----------

  function renderOutline(outline) {
    const container = document.getElementById("cf-outline");
    if (!container) return;
    activeOutlineLink = null;
    if (!outline || outline.length === 0) {
      container.innerHTML = '<div class="cf-outline-empty">No headings found</div>';
      outlineLinks = [];
      outlineLinkById = new Map();
      activeOutlineId = null;
      return;
    }
    container.innerHTML =
      '<ul class="cf-outline-root">' +
      outline.map(renderOutlineNode).join("") +
      "</ul>";
    outlineLinks = Array.from(container.querySelectorAll(".cf-outline-link"));
    outlineLinkById = new Map(outlineLinks.map((link) => [link.getAttribute("data-target"), link]));
    applyCollapsedState();
    if (activeOutlineId) setActiveOutline(activeOutlineId);
  }

  function renderOutlineNode(node) {
    const text = escapeHtml(node.text);
    const hasChildren = node.children && node.children.length > 0;
    const safeId = escapeHtml(node.id);
    const chevron = hasChildren
      ? '<button class="cf-outline-chevron" type="button" aria-label="Collapse or expand child headings" aria-expanded="true" aria-controls="cf-outline-children-' + safeId + '" title="Collapse or expand"></button>'
      : '<span class="cf-outline-chevron cf-outline-chevron--leaf" aria-hidden="true"></span>';
    const row =
      '<div class="cf-outline-row">' +
      chevron +
      '<a class="cf-outline-link" data-level="' + node.level + '" data-target="' + safeId +
      '" href="#' + safeId + '" title="' + text + '">' + text + "</a>" +
      "</div>";
    let html =
      '<li class="cf-outline-item" data-level="' + node.level + '" data-id="' + safeId + '">' +
      row;
    if (hasChildren) {
      html +=
        '<ul class="cf-outline-children" id="cf-outline-children-' + safeId + '">' +
        node.children.map(renderOutlineNode).join("") +
        "</ul>";
    }
    html += "</li>";
    return html;
  }

  function setTitle(title) {
    const el = document.getElementById("cf-title");
    if (!el) return;
    const text = title || "Confluence Preview";
    el.textContent = text;
    el.title = text;
  }

  function setDirty(dirty) {
    const el = document.getElementById("cf-dirty");
    if (!el) return;
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.setAttribute("aria-atomic", "true");
    const value = !!dirty;
    if (el.getAttribute("data-dirty") === String(value)) return;
    el.setAttribute("data-dirty", String(value));
    el.textContent = value ? "● unsaved" : "";
    el.hidden = !value;
  }

  function setWarning(msg) {
    const el = document.getElementById("cf-warning");
    if (!el) return;
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.setAttribute("aria-atomic", "true");
    const text = msg ? "⚠ " + msg : "";
    if (el.textContent === text) return;
    el.textContent = text;
    el.title = text;
    el.hidden = !text;
  }

  function effectiveOutlineHidden() {
    if (outlinePreferenceSet) return outlineHidden;
    return outlineHidden || !!(narrowOutlineQuery && narrowOutlineQuery.matches);
  }

  function applyOutlineVisibility() {
    const hidden = effectiveOutlineHidden();
    const app = document.getElementById("app");
    if (app) app.classList.toggle("outline-hidden", hidden);
    const btn = document.getElementById("cf-toggle-outline");
    if (btn) {
      btn.textContent = hidden ? "Show outline" : "Hide outline";
      btn.setAttribute("aria-expanded", String(!hidden));
      btn.setAttribute("aria-controls", "cf-outline-pane");
    }
  }

  // ---------- Code highlighting & line numbers ----------

  function codeKey(code) {
    const language = Array.from(code.classList).find((name) => name.indexOf("language-") === 0) || "";
    return JSON.stringify([
      code.textContent,
      language,
      code.getAttribute("data-linenumbers"),
      code.getAttribute("data-firstline"),
    ]);
  }

  function collectReusableCode(content) {
    const reusable = new Map();
    content.querySelectorAll(".cf-code-pre").forEach((pre) => {
      const code = pre.querySelector("code");
      if (!code) return;
      const key = codeKey(code);
      const entries = reusable.get(key) || [];
      entries.push({ pre, scrollLeft: pre.scrollLeft, scrollTop: pre.scrollTop });
      reusable.set(key, entries);
    });
    return reusable;
  }

  function highlightCode(code) {
    if (!window.hljs || typeof window.hljs.highlightElement !== "function") return;
    try {
      window.hljs.highlightElement(code);
    } catch (_) {
      // Best-effort: ignore highlight failures for unsupported languages.
    }
  }

  function renderLineNumbers() {
    document.querySelectorAll("#cf-content code[data-linenumbers='1']").forEach((code) => {
      const pre = code.closest("pre");
      if (!pre || pre.parentElement.classList.contains("cf-code-lined")) return;
      const first = parseInt(code.getAttribute("data-firstline") || "1", 10) || 1;
      const lineCount = code.textContent.split("\n").length;
      const nums = [];
      for (let i = 0; i < lineCount; i++) nums.push(first + i);
      const gutter = document.createElement("pre");
      gutter.className = "cf-code-gutter";
      gutter.setAttribute("aria-hidden", "true");
      gutter.textContent = nums.join("\n");
      const wrap = document.createElement("div");
      wrap.className = "cf-code-lined";
      pre.parentNode.insertBefore(wrap, pre);
      wrap.appendChild(gutter);
      wrap.appendChild(pre);
    });
  }

  function detailsKey(details, index) {
    const summary = details.querySelector("summary");
    return summary ? "summary:" + summary.textContent.trim().replace(/\s+/g, " ") : "index:" + index;
  }

  function replaceContent(content, html) {
    const scrollTop = content.scrollTop;
    const reusableCode = collectReusableCode(content);
    const openDetails = new Map();
    Array.from(content.querySelectorAll("details")).forEach((details, index) => {
      const key = detailsKey(details, index);
      const entries = openDetails.get(key) || [];
      entries.push(details.open);
      openDetails.set(key, entries);
    });

    content.innerHTML = html;

    Array.from(content.querySelectorAll("details")).forEach((details, index) => {
      const entries = openDetails.get(detailsKey(details, index));
      if (entries && entries.length > 0) details.open = entries.shift();
    });

    content.querySelectorAll(".cf-code-pre").forEach((pre) => {
      const code = pre.querySelector("code");
      if (!code) return;
      const entries = reusableCode.get(codeKey(code));
      const previous = entries && entries.shift();
      if (previous) {
        pre.replaceWith(previous.pre);
        previous.pre.scrollLeft = previous.scrollLeft;
        previous.pre.scrollTop = previous.scrollTop;
      } else {
        highlightCode(code);
      }
    });
    renderLineNumbers();

    headingElements = Array.from(content.querySelectorAll(".cf-heading[id]"));
    headingElements.forEach((heading) => {
      heading.title = "Double-click to reveal in source";
    });
    content.querySelectorAll(".cf-table-wrapper").forEach((wrapper) => {
      wrapper.tabIndex = 0;
      wrapper.setAttribute("role", "region");
      wrapper.setAttribute("aria-label", "Scrollable table");
    });
    content.scrollTop = scrollTop;
  }

  // ---------- Delegated interaction ----------

  function handleContentClick(event) {
    if (!(event.target instanceof Element)) return;
    const link = event.target.closest("a.cf-link");
    if (!link) return;
    const attachment = link.getAttribute("data-attachment");
    if (attachment) {
      event.preventDefault();
      postMessage({ command: "openAttachment", filename: attachment });
      return;
    }
    const href = link.getAttribute("href");
    if (!href || href === "#") {
      event.preventDefault();
      return;
    }
    if (href.startsWith("#")) {
      event.preventDefault();
      const target = href.slice(1);
      const heading = document.getElementById(target);
      if (heading) {
        heading.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
        history.replaceState(null, "", "#" + target);
        setActiveOutline(target, true);
      }
      return;
    }
    event.preventDefault();
    postMessage({ command: "openLink", href });
  }

  function handleContentDoubleClick(event) {
    if (!(event.target instanceof Element)) return;
    const heading = event.target.closest(".cf-heading[id]");
    if (!heading) return;
    postMessage({ command: "navigate", target: heading.id });
  }

  function handleOutlineClick(event) {
    if (!(event.target instanceof Element)) return;
    const toggle = event.target.closest("button.cf-outline-chevron");
    if (toggle) {
      event.preventDefault();
      event.stopPropagation();
      const item = toggle.closest(".cf-outline-item");
      if (!item) return;
      const collapsed = item.classList.toggle("collapsed");
      toggle.setAttribute("aria-expanded", String(!collapsed));
      persistCollapsedState();
      return;
    }
    const link = event.target.closest(".cf-outline-link");
    if (!link) return;
    event.preventDefault();
    const target = link.getAttribute("data-target");
    if (!target) return;
    const heading = document.getElementById(target);
    if (heading) {
      heading.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
      history.replaceState(null, "", "#" + target);
      setActiveOutline(target, true);
    } else {
      postMessage({ command: "navigate", target });
    }
  }

  const COLLAPSED_STORAGE_KEY = "cf-outline-collapsed";

  function persistCollapsedState() {
    const ids = Array.from(document.querySelectorAll(".cf-outline-item.collapsed"))
      .map((el) => el.getAttribute("data-id"))
      .filter(Boolean);
    try {
      localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify(ids));
    } catch (_) {
      // Ignore storage errors (e.g. when storage is disabled in this webview).
    }
  }

  function applyCollapsedState() {
    let saved = [];
    try {
      const raw = localStorage.getItem(COLLAPSED_STORAGE_KEY);
      saved = raw ? JSON.parse(raw) : [];
    } catch (_) {
      saved = [];
    }
    const set = new Set(Array.isArray(saved) ? saved : []);
    document.querySelectorAll(".cf-outline-item").forEach((item) => {
      const id = item.getAttribute("data-id");
      const collapsed = !!id && set.has(id);
      item.classList.toggle("collapsed", collapsed);
      const toggle = item.querySelector(".cf-outline-chevron");
      if (toggle) toggle.setAttribute("aria-expanded", String(!collapsed));
    });
  }

  function setActiveOutline(id, autoScroll) {
    const next = outlineLinkById.get(id) || null;
    if (next !== activeOutlineLink) {
      if (activeOutlineLink) {
        activeOutlineLink.classList.remove("active");
        activeOutlineLink.removeAttribute("aria-current");
      }
      if (next) {
        next.classList.add("active");
        next.setAttribute("aria-current", "location");
      }
      activeOutlineLink = next;
      activeOutlineId = next ? id : null;
    }
    if (next && autoScroll) scrollOutlineLinkIntoView(next);
  }

  function scrollOutlineLinkIntoView(el) {
    const pane = document.getElementById("cf-outline-pane");
    if (!pane) return;
    const header = pane.querySelector(".cf-outline-header");
    const pr = pane.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const headerH = header ? header.getBoundingClientRect().height : 0;
    if (r.top < pr.top + headerH) {
      pane.scrollTop -= pr.top + headerH - r.top;
    } else if (r.bottom > pr.bottom) {
      pane.scrollTop += r.bottom - pr.bottom;
    }
  }

  function updateActiveHeading() {
    const content = document.getElementById("cf-content");
    if (!content || headingElements.length === 0) return;
    const threshold = content.getBoundingClientRect().top + 20;
    let active = null;
    for (const heading of headingElements) {
      if (heading.getClientRects().length === 0) continue;
      if (!active) active = heading;
      if (heading.getBoundingClientRect().top <= threshold) {
        active = heading;
      } else {
        break;
      }
    }
    if (active) {
      setActiveOutline(active.id, true);
    } else {
      setActiveOutline(null);
    }
  }

  function setupScrollSync() {
    const content = document.getElementById("cf-content");
    if (!content) return;
    let raf = null;
    content.addEventListener("scroll", () => {
      if (raf !== null) return;
      raf = requestAnimationFrame(() => {
        raf = null;
        updateActiveHeading();
      });
    });
  }

  // ---------- Render payload ----------

  function applyPayload(payload) {
    if (typeof payload.lang === "string" && payload.lang.trim()) {
      document.documentElement.lang = payload.lang;
    }
    setTitle(payload.title);
    setDirty(payload.dirty);
    setWarning(payload.warnings && payload.warnings.length > 0
      ? payload.warnings.length + " warning(s): " + payload.warnings[0]
      : null);

    const uriChanged = typeof payload.uri === "string" && payload.uri !== currentUri;
    const applyHash = !hasRendered || uriChanged;
    if (typeof payload.uri === "string") currentUri = payload.uri;
    if (!visibilityInitialized && typeof payload.outlineVisible === "boolean") {
      outlineHidden = !payload.outlineVisible;
      visibilityInitialized = true;
    }
    applyOutlineVisibility();
    persistState();

    currentOutline = payload.outline || [];
    renderOutline(currentOutline);

    const content = document.getElementById("cf-content");
    if (content) {
      content.setAttribute("aria-busy", "true");
      try {
        if (payload.html && payload.html.trim().length > 0) {
          replaceContent(content, payload.html);
        } else {
          content.innerHTML = '<div class="cf-empty">Empty document</div>';
          headingElements = [];
        }
      } finally {
        content.setAttribute("aria-busy", "false");
      }
    }

    const hash = window.location.hash.slice(1);
    if (applyHash && hash) {
      scrollToHeading(hash);
    } else {
      updateActiveHeading();
    }
    hasRendered = true;
  }

  function scrollToHeading(id) {
    const content = document.getElementById("cf-content");
    if (!id) {
      if (content) {
        content.scrollTop = 0;
        updateActiveHeading();
      }
      return;
    }
    const heading = document.getElementById(id);
    if (!heading) return;
    heading.scrollIntoView({ behavior: "auto", block: "start" });
    setActiveOutline(id, true);
  }

  // ---------- Message wiring ----------

  function isRecord(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function isValidOutlineNode(node) {
    return isRecord(node) &&
      typeof node.id === "string" &&
      typeof node.text === "string" &&
      Number.isInteger(node.level) &&
      (!node.children || (Array.isArray(node.children) && node.children.every(isValidOutlineNode)));
  }

  function isValidPayload(payload) {
    if (!isRecord(payload)) return false;
    for (const key of ["title", "uri", "html", "lang"]) {
      if (payload[key] !== undefined && typeof payload[key] !== "string") return false;
    }
    if (payload.dirty !== undefined && typeof payload.dirty !== "boolean") return false;
    if (payload.outlineVisible !== undefined && typeof payload.outlineVisible !== "boolean") return false;
    if (payload.warnings !== undefined &&
      (!Array.isArray(payload.warnings) || !payload.warnings.every((warning) => typeof warning === "string"))) return false;
    if (payload.outline !== undefined &&
      (!Array.isArray(payload.outline) || !payload.outline.every(isValidOutlineNode))) return false;
    return true;
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const msg = event.data;
    if (!isRecord(msg) || typeof msg.command !== "string") return;
    switch (msg.command) {
      case "render":
        if (isValidPayload(msg.payload)) applyPayload(msg.payload);
        break;
      case "syncScroll":
        if (typeof msg.target === "string" || msg.target === null) {
          scrollToHeading(msg.target || "");
        }
        break;
    }
  });

  // VS Code owns the body theme classes (vscode-light/dark/high-contrast)
  // and updates them live; the stylesheet keys off them directly.

  const content = document.getElementById("cf-content");
  if (content) {
    content.tabIndex = 0;
    content.setAttribute("aria-label", "Confluence content");
    content.addEventListener("click", handleContentClick);
    content.addEventListener("dblclick", handleContentDoubleClick);
  }
  const outline = document.getElementById("cf-outline");
  if (outline) outline.addEventListener("click", handleOutlineClick);
  const outlinePane = document.getElementById("cf-outline-pane");
  if (outlinePane) {
    outlinePane.tabIndex = 0;
    outlinePane.setAttribute("aria-label", "Document outline");
  }

  const toggleBtn = document.getElementById("cf-toggle-outline");
  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
      outlineHidden = !effectiveOutlineHidden();
      outlinePreferenceSet = true;
      applyOutlineVisibility();
      persistState();
    });
  }
  if (narrowOutlineQuery) {
    if (typeof narrowOutlineQuery.addEventListener === "function") {
      narrowOutlineQuery.addEventListener("change", applyOutlineVisibility);
    } else if (typeof narrowOutlineQuery.addListener === "function") {
      narrowOutlineQuery.addListener(applyOutlineVisibility);
    }
  }

  applyOutlineVisibility();
  setupScrollSync();

  postMessage({ command: "ready" });
})();
