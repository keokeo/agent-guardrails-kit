#!/usr/bin/env node
/**
 * Visual Diff Review Generator (Self-Contained Single-File Offline HTML)
 *
 * Captures Before vs. After screenshots across Desktop (1440x900) and Mobile
 * (390x844, optional 320x568), blocks common analytics/telemetry beacons by
 * default, runs deterministic mechanical health checks (horizontal overflow,
 * broken images, console/page errors, HTTP >= 400), and emits a single offline
 * HTML review page featuring:
 *   1. Side-by-Side comparison
 *   2. Slider Wipe (pointer/touch drag + keyboard arrows)
 *   3. Blink Toggle (Spacebar + optional Auto-Blink)
 *   4. Canvas Pixel Heatmap diff (exact changed pixel count & percentage)
 *   5. Click-to-pin visual annotations + Approve / Needs Fix verdicts
 *   6. One-click Copy Fix Prompt (Markdown) & Copy JSON (file:// safe)
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const ANALYTICS_BLOCK_HOSTS = [
  "google-analytics.com",
  "analytics.google.com",
  "googletagmanager.com",
  "plausible.io",
  "posthog.com",
  "clarity.ms",
  "cloudflareinsights.com",
  "static.cloudflareinsights.com",
  "umami.is",
  "segment.io",
  "segment.com",
  "mixpanel.com",
  "hotjar.com",
  "hm.baidu.com",
  "connect.facebook.net",
  "doubleclick.net",
];

const DEFAULT_ANALYTICS_PATH_PATTERNS = [
  /\/gtag\/js/i,
  /\/g\/collect/i,
  /\/beacon\.min\.js/i,
  /\/plausible(\/|\.)/i,
  /\/umami(\/|\.)/i,
];

function printHelp() {
  console.log(`Visual Diff Review — Self-Contained Offline Visual Diff Generator

Usage:
  visual_diff_review.mjs --before <URL> --after <URL> [options]
  visual_diff_review.mjs --after <URL> [options]
  visual_diff_review.mjs --before-img <a.png> --after-img <b.png> [--label "..."] [--out <file.html>]
  visual_diff_review.mjs --before-dir <dirA> --after-dir <dirB> [--out <file.html>]

Options:
  --before <url>          Baseline URL
  --after <url>           Candidate URL
  --routes <csv>          Comma-separated route paths (default: "/")
  --out <path>            Output single-file HTML path (default: /tmp/visual-diff-review.html)
  --title <text>          Report title (default: "Visual Diff Review")
  --block-analytics       Block third-party analytics/telemetry scripts (default: enabled)
  --no-block-analytics    Disable analytics blocking
  --block-pattern <regex> Additional URL regex to block (repeatable)
  --narrow                Also capture 320x568 ultra-narrow mobile viewport
  --fold-only             Capture above-the-fold viewports only (skip full-page)
  --before-img <path>     Compare a single local Before image
  --after-img <path>      Compare a single local After image
  --before-dir <dir>      Compare matching image filenames from Before directory
  --after-dir <dir>       Compare matching image filenames from After directory
  --label <text>          Label for single-image comparison mode
  --wait-ms <ms>          Extra settle wait after load (default: 1200)
  --timeout-ms <ms>       Navigation timeout in ms (default: 30000)
  --chrome <path>         Explicit Chrome/Chromium binary path (or CHROME_PATH env)
  --serve <port>          Serve the generated HTML on 127.0.0.1:<port>
  -h, --help              Show this help text

Environment variables:
  PLAYWRIGHT_MODULE_PATH  Explicit path to playwright-core or playwright module
  CHROME_PATH             Explicit path to Chrome/Chromium executable`);
}

function parseArgs(argv) {
  const args = {
    before: null,
    after: null,
    beforeImg: null,
    afterImg: null,
    beforeDir: null,
    afterDir: null,
    label: "View",
    routes: ["/"],
    title: "Visual Diff Review",
    out: path.join(os.tmpdir(), "visual-diff-review.html"),
    blockAnalytics: true,
    narrow: false,
    foldOnly: false,
    waitMs: 1200,
    timeoutMs: 30000,
    serve: 0,
    blockPatterns: [],
    chromePath: process.env.CHROME_PATH || null,
  };

  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for option ${a}`);
      }
      return argv[++i];
    };
    if (a === "--before") args.before = next();
    else if (a === "--after") args.after = next();
    else if (a === "--before-img") args.beforeImg = next();
    else if (a === "--after-img") args.afterImg = next();
    else if (a === "--before-dir") args.beforeDir = next();
    else if (a === "--after-dir") args.afterDir = next();
    else if (a === "--label") args.label = next();
    else if (a === "--routes") {
      args.routes = next()
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (a === "--title") args.title = next();
    else if (a === "--out") args.out = next();
    else if (a === "--block-analytics") args.blockAnalytics = true;
    else if (a === "--no-block-analytics") args.blockAnalytics = false;
    else if (a === "--narrow") args.narrow = true;
    else if (a === "--fold-only") args.foldOnly = true;
    else if (a === "--wait-ms") args.waitMs = Number(next()) || 1200;
    else if (a === "--timeout-ms") args.timeoutMs = Number(next()) || 30000;
    else if (a === "--serve") args.serve = Number(next()) || 4899;
    else if (a === "--block-pattern") args.blockPatterns.push(new RegExp(next(), "i"));
    else if (a === "--chrome") args.chromePath = next();
    else if (a === "-h" || a === "--help") {
      printHelp();
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${a} (use --help for usage)`);
    }
  }
  return args;
}

function resolvePlaywright() {
  const cwdReq = createRequire(path.join(process.cwd(), "package.json"));
  const scriptReq = createRequire(import.meta.url);
  const candidates = [];

  if (process.env.PLAYWRIGHT_MODULE_PATH) {
    candidates.push(process.env.PLAYWRIGHT_MODULE_PATH);
  }
  candidates.push("playwright-core", "playwright");

  const searchDirs = [];
  if (process.env.NODE_PATH) {
    for (const d of process.env.NODE_PATH.split(path.delimiter)) {
      if (d) searchDirs.push(d);
    }
  }
  searchDirs.push(
    path.join(process.cwd(), "node_modules"),
    path.join(os.homedir(), ".npm-global", "lib", "node_modules"),
    "/opt/homebrew/lib/node_modules",
    "/usr/local/lib/node_modules",
    "/usr/lib/node_modules"
  );

  try {
    const npmRoot = execFileSync("npm", ["root", "-g"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    }).trim();
    if (npmRoot) searchDirs.push(npmRoot);
  } catch {
    // ignore if npm is unavailable
  }

  for (const dir of searchDirs) {
    candidates.push(path.join(dir, "playwright-core"));
    candidates.push(path.join(dir, "playwright"));
  }

  const seen = new Set();
  for (const cand of candidates) {
    if (!cand || seen.has(cand)) continue;
    seen.add(cand);
    for (const req of [cwdReq, scriptReq]) {
      try {
        return req(cand);
      } catch {
        // try next
      }
    }
  }

  throw new Error(
    "Cannot resolve playwright-core or playwright. Install with `npm install -D playwright-core` or set PLAYWRIGHT_MODULE_PATH."
  );
}

function detectChromeBinary(explicitPath) {
  if (explicitPath) {
    if (!fs.existsSync(explicitPath)) {
      throw new Error(`Specified Chrome binary not found: ${explicitPath}`);
    }
    return explicitPath;
  }

  const platform = process.platform;
  const candidates = [];
  if (platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
    );
  } else if (platform === "win32") {
    const programFiles = process.env.PROGRAMFILES || "C:\\Program Files";
    const programFilesX86 = process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)";
    const localAppData = process.env.LOCALAPPDATA || "";
    candidates.push(
      path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
      localAppData ? path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe") : "",
      path.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe")
    );
  } else {
    candidates.push(
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/snap/bin/chromium"
    );
  }

  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  // Return undefined to allow Playwright's bundled Chromium (if installed) to launch
  return undefined;
}

function shouldBlockUrl(urlStr, opts) {
  try {
    const u = new URL(urlStr);
    if (opts.blockAnalytics) {
      const host = u.hostname.toLowerCase();
      for (const h of ANALYTICS_BLOCK_HOSTS) {
        if (host === h || host.endsWith("." + h)) return true;
      }
      const full = u.pathname + u.search;
      for (const re of DEFAULT_ANALYTICS_PATH_PATTERNS) {
        if (re.test(full)) return true;
      }
    }
    for (const re of opts.blockPatterns) {
      if (re.test(urlStr)) return true;
    }
  } catch {
    return false;
  }
  return false;
}

function joinUrl(base, route) {
  if (/^https?:\/\//i.test(route)) return route;
  const b = base.replace(/\/+$/, "");
  const r = route.startsWith("/") ? route : "/" + route;
  return b + r;
}

function toDataUri(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const mime =
    ext === ".jpg" || ext === ".jpeg"
      ? "image/jpeg"
      : ext === ".webp"
      ? "image/webp"
      : "image/png";
  const buf = fs.readFileSync(filePath);
  return `data:${mime};base64,${buf.toString("base64")}`;
}

async function capturePage(browser, url, viewport, opts) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    isMobile: viewport.isMobile,
    hasTouch: viewport.isMobile,
  });
  const page = await context.newPage();

  const blockedUrls = [];
  const consoleErrors = [];
  const failedRequests = [];

  await page.route("**/*", async (route) => {
    const reqUrl = route.request().url();
    if (shouldBlockUrl(reqUrl, opts)) {
      blockedUrls.push(reqUrl);
      const isScript = route.request().resourceType() === "script";
      return route.fulfill({
        status: isScript ? 200 : 204,
        contentType: isScript ? "application/javascript" : "text/plain",
        body: isScript ? "/* analytics blocked by visual-diff-review */" : "",
      });
    }
    return route.continue();
  });

  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text().slice(0, 240));
  });
  page.on("pageerror", (err) => {
    consoleErrors.push(`pageerror: ${String(err).slice(0, 240)}`);
  });
  page.on("response", (res) => {
    if (res.status() >= 400) {
      failedRequests.push(`${res.status()} ${res.url().slice(0, 160)}`);
    }
  });

  await page.addInitScript(() => {
    const style = document.createElement("style");
    style.textContent =
      "*, *::before, *::after { animation-duration: 0.001ms !important; animation-iteration-count: 1 !important; transition-duration: 0.001ms !important; scroll-behavior: auto !important; }";
    document.addEventListener("DOMContentLoaded", () => {
      if (document.head) document.head.appendChild(style);
    });
  });

  let httpStatus = null;
  let navError = null;
  try {
    const resp = await page.goto(url, {
      waitUntil: "networkidle",
      timeout: opts.timeoutMs,
    });
    httpStatus = resp ? resp.status() : null;
  } catch {
    try {
      const resp = await page.goto(url, {
        waitUntil: "load",
        timeout: opts.timeoutMs,
      });
      httpStatus = resp ? resp.status() : null;
    } catch (e2) {
      navError = String(e2).slice(0, 300);
    }
  }

  if (opts.waitMs > 0) {
    await page.waitForTimeout(opts.waitMs);
  }

  const metrics = await page
    .evaluate((expectedWidth) => {
      const docEl = document.documentElement;
      const body = document.body;
      const scrollWidth = Math.max(
        docEl?.scrollWidth || 0,
        body?.scrollWidth || 0,
        window.innerWidth || 0
      );
      const innerWidth = expectedWidth || window.innerWidth;
      const scrollHeight = Math.max(
        docEl?.scrollHeight || 0,
        body?.scrollHeight || 0
      );
      const imgs = Array.from(document.querySelectorAll("img"));
      const brokenImgs = imgs
        .filter((img) => {
          const style = window.getComputedStyle(img);
          if (style.display === "none" || style.visibility === "hidden") return false;
          return img.complete && img.naturalWidth === 0 && (img.getAttribute("src") || "").trim() !== "";
        })
        .map((img) => (img.getAttribute("src") || "").slice(0, 120));
      const h1 = (document.querySelector("h1")?.textContent || "").trim().slice(0, 120);
      return {
        title: document.title || "",
        h1,
        innerWidth,
        scrollWidth,
        overflowPx: Math.max(0, scrollWidth - innerWidth),
        scrollHeight,
        brokenImgs,
      };
    }, viewport.width)
    .catch(() => ({
      title: "",
      h1: "",
      innerWidth: viewport.width,
      scrollWidth: viewport.width,
      overflowPx: 0,
      scrollHeight: viewport.height,
      brokenImgs: [],
    }));

  const foldBuf = await page.screenshot({ type: "png", fullPage: false });
  let fullBuf = null;
  if (!opts.foldOnly) {
    const clipHeight = Math.min(metrics.scrollHeight || viewport.height, 4800);
    fullBuf = await page.screenshot({
      type: "png",
      clip: { x: 0, y: 0, width: viewport.width, height: Math.max(viewport.height, clipHeight) },
    });
  }

  await context.close();

  return {
    url,
    httpStatus,
    navError,
    blockedAnalyticsCount: blockedUrls.length,
    consoleErrors,
    failedRequests,
    metrics,
    foldDataUri: `data:image/png;base64,${foldBuf.toString("base64")}`,
    fullDataUri: fullBuf ? `data:image/png;base64,${fullBuf.toString("base64")}` : null,
  };
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildHtml(payload) {
  const safeJson = JSON.stringify(payload).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(payload.title)}</title>
<style>
  :root {
    --bg: #FAF9F5;
    --surface: #FFFFFF;
    --subtle: #F3F1EA;
    --ink: #18181B;
    --muted: #52525B;
    --line: #E5E2DC;
    --accent: #18181B;
    --ok: #15803D;
    --ok-soft: #DCFCE7;
    --warn: #B45309;
    --warn-soft: #FEF3C7;
    --danger: #DC2626;
    --danger-soft: #FEE2E2;
    --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", sans-serif;
    background: var(--bg);
    color: var(--ink);
    line-height: 1.5;
  }
  header {
    position: sticky; top: 0; z-index: 40;
    background: rgba(250, 249, 245, 0.96);
    border-bottom: 1px solid var(--line);
    padding: 12px 20px;
    display: flex; flex-wrap: wrap; align-items: center; gap: 12px; justify-content: space-between;
  }
  .title-block h1 { margin: 0; font-size: 16px; font-weight: 700; letter-spacing: -0.01em; }
  .title-block .meta { font-size: 12px; color: var(--muted); font-family: var(--mono); }
  .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  button {
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--ink);
    border-radius: 7px;
    padding: 6px 11px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: background .12s, border-color .12s;
  }
  button:hover { background: var(--subtle); }
  button.active { background: var(--ink); color: #FAF9F5; border-color: var(--ink); }
  button.primary { background: var(--ink); color: #FAF9F5; border-color: var(--ink); }
  button.primary:hover { background: #27272A; }
  button.ok.active { background: var(--ok); color: #FFF; border-color: var(--ok); }
  button.danger.active { background: var(--danger); color: #FFF; border-color: var(--danger); }
  .layout {
    display: grid;
    grid-template-columns: 264px minmax(0, 1fr);
    min-height: calc(100vh - 58px);
  }
  aside {
    border-right: 1px solid var(--line);
    background: var(--subtle);
    padding: 14px;
    overflow-y: auto;
  }
  .section-label {
    font-size: 11px; font-weight: 700; text-transform: uppercase;
    letter-spacing: .06em; color: var(--muted); margin: 12px 0 8px;
  }
  .item-btn {
    width: 100%; text-align: left; display: block;
    padding: 9px 10px; margin-bottom: 6px;
    border-radius: 8px; border: 1px solid var(--line);
    background: var(--surface);
  }
  .item-btn.selected { border-color: var(--ink); box-shadow: 0 0 0 1px var(--ink); }
  .item-btn .row1 { display: flex; justify-content: space-between; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; }
  .item-btn .row2 { font-size: 11px; color: var(--muted); margin-top: 4px; display: flex; gap: 5px; flex-wrap: wrap; }
  .badge {
    display: inline-flex; align-items: center; padding: 2px 7px; border-radius: 999px;
    font-size: 11px; font-weight: 600; font-family: var(--mono);
  }
  .badge.ok { background: var(--ok-soft); color: var(--ok); }
  .badge.warn { background: var(--warn-soft); color: var(--warn); }
  .badge.danger { background: var(--danger-soft); color: var(--danger); }
  .badge.neutral { background: #E9E6DE; color: #3F3F46; }
  main { padding: 16px 20px 44px; min-width: 0; }
  .toolbar {
    display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between;
    padding: 10px 12px; background: var(--surface); border: 1px solid var(--line); border-radius: 10px;
    margin-bottom: 12px;
  }
  .seg { display: inline-flex; flex-wrap: wrap; gap: 3px; background: var(--subtle); padding: 3px; border-radius: 8px; }
  .seg button { border: none; background: transparent; padding: 5px 10px; border-radius: 6px; }
  .seg button.active { background: var(--ink); color: #FAF9F5; }
  .health-bar {
    display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px;
    font-size: 12px; align-items: center;
  }
  .stage-wrap {
    background: var(--surface); border: 1px solid var(--line); border-radius: 10px;
    padding: 12px; position: relative;
  }
  .hint { font-size: 12px; color: var(--muted); margin-bottom: 10px; }
  .side-by-side { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; align-items: start; }
  .frame-box { position: relative; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; background: #FFF; }
  .frame-cap {
    font-size: 11px; font-weight: 700; font-family: var(--mono); padding: 6px 10px; background: var(--subtle);
    border-bottom: 1px solid var(--line); display: flex; justify-content: space-between; gap: 8px;
  }
  .img-layer { position: relative; cursor: crosshair; line-height: 0; }
  .img-layer img { width: 100%; height: auto; display: block; user-select: none; }
  .slider-stage { position: relative; overflow: hidden; border: 1px solid var(--line); border-radius: 8px; cursor: crosshair; line-height: 0; background: #FFF; touch-action: none; }
  .slider-stage img { width: 100%; height: auto; display: block; user-select: none; pointer-events: none; }
  .slider-after { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
  .slider-after img { width: 100%; height: auto; display: block; }
  .slider-divider { position: absolute; top: 0; bottom: 0; width: 2px; background: var(--ink); z-index: 15; cursor: ew-resize; }
  .slider-knob {
    position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%);
    width: 30px; height: 30px; border-radius: 999px;
    background: var(--ink); color: #FAF9F5; font-size: 11px; font-weight: 700;
    display: flex; align-items: center; justify-content: center;
    border: 2px solid #FAF9F5; box-shadow: 0 2px 8px rgba(0,0,0,.25);
  }
  .slider-range { width: 100%; margin-top: 10px; accent-color: var(--ink); }
  .pin {
    position: absolute; transform: translate(-50%, -50%);
    width: 24px; height: 24px; border-radius: 999px;
    background: var(--danger); color: #FFF; font-size: 11px; font-weight: 700; font-family: var(--mono);
    display: flex; align-items: center; justify-content: center;
    border: 2px solid #FFF; box-shadow: 0 2px 6px rgba(0,0,0,.3);
    z-index: 20; cursor: pointer; line-height: 1;
  }
  .notes-panel {
    margin-top: 14px; background: var(--surface); border: 1px solid var(--line);
    border-radius: 10px; padding: 14px;
  }
  .note-row {
    display: grid; grid-template-columns: 36px minmax(0, 1fr) minmax(0, 1fr) auto; gap: 8px;
    align-items: center; padding: 7px 0; border-bottom: 1px solid var(--subtle);
  }
  .note-row:last-child { border-bottom: none; }
  .note-row input {
    width: 100%; padding: 6px 8px; border: 1px solid var(--line);
    border-radius: 6px; font-size: 12px; background: #FFF; color: var(--ink);
  }
  .export-box {
    margin-top: 14px; background: #18181B; color: #FAF9F5;
    padding: 12px; border-radius: 8px; font-family: var(--mono);
    font-size: 12px; white-space: pre-wrap; max-height: 280px; overflow: auto; display: none;
  }
  .toast {
    position: fixed; bottom: 20px; right: 20px; z-index: 60;
    background: var(--ink); color: #FAF9F5; padding: 9px 14px; border-radius: 8px;
    font-size: 12px; font-family: var(--mono); display: none;
  }
  @media (max-width: 960px) {
    .layout { grid-template-columns: 1fr; }
    aside { border-right: none; border-bottom: 1px solid var(--line); }
    .side-by-side { grid-template-columns: 1fr; }
    .note-row { grid-template-columns: 32px minmax(0, 1fr); }
  }
</style>
</head>
<body>
<header>
  <div class="title-block">
    <h1 id="pageTitle"></h1>
    <div class="meta" id="pageMeta"></div>
  </div>
  <div class="controls">
    <button class="primary" id="btnCopyPrompt">Copy Fix Prompt</button>
    <button id="btnCopyJson">Copy JSON</button>
    <button id="btnTogglePreview">Show Export</button>
  </div>
</header>

<div class="layout">
  <aside>
    <div class="section-label">Views (<span id="countSummary"></span>)</div>
    <div id="viewList"></div>
    <div class="section-label">Shortcuts</div>
    <div style="font-size:12px;color:var(--muted);line-height:1.7;font-family:var(--mono)">
      Space : Blink Before / After<br>
      1-4   : Switch Diff Mode<br>
      ← / → : Move Slider Wipe<br>
      Click : Drop Annotation Pin
    </div>
  </aside>
  <main>
    <div class="toolbar">
      <div class="seg" id="modeSeg">
        <button data-mode="side" class="active">1. Side-by-Side</button>
        <button data-mode="slider">2. Slider Wipe</button>
        <button data-mode="blink">3. Blink [Space]</button>
        <button data-mode="diff">4. Pixel Heatmap</button>
      </div>
      <div class="seg" id="scopeSeg">
        <button data-scope="fold" class="active">Above Fold</button>
        <button data-scope="full">Full Page</button>
      </div>
      <div style="display:flex;gap:6px;align-items:center">
        <button id="btnAutoBlink" style="display:none">Auto-Blink: Off</button>
        <button id="btnPass" class="ok">Approve</button>
        <button id="btnFix" class="danger">Needs Fix</button>
      </div>
    </div>

    <div class="health-bar" id="healthBar"></div>

    <div class="stage-wrap">
      <div class="hint" id="stageHint">Click anywhere on the candidate view to pin a visual issue with exact (x%, y%) coordinates.</div>
      <div id="stage"></div>
    </div>

    <div class="notes-panel">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <strong style="font-size:13px">Annotations (<span id="noteCount">0</span>)</strong>
        <button id="btnAddGeneral">+ Add Page Note</button>
      </div>
      <div id="notesList" style="font-size:12px;color:var(--muted)">No annotations yet. Click the stage to drop a pin or click Approve.</div>
    </div>

    <pre class="export-box" id="exportBox"></pre>
  </main>
</div>

<div class="toast" id="toast"></div>

<script>
const DATA = ${safeJson};
const STATE = {
  idx: 0,
  mode: "side",
  scope: "fold",
  sliderPct: 50,
  blinkSide: "after",
  autoBlinkTimer: null,
  verdicts: {},
  notes: {},
  diffCache: {},
  draggingSlider: false,
};

const $ = (id) => document.getElementById(id);

function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.style.display = "block";
  clearTimeout(t._tm);
  t._tm = setTimeout(() => { t.style.display = "none"; }, 2000);
}

async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  document.body.removeChild(ta);
  return ok;
}

function currentView() { return DATA.views[STATE.idx]; }
function viewImages(v) {
  const useFull = STATE.scope === "full" && (v.afterFull || v.beforeFull);
  return {
    before: useFull ? (v.beforeFull || v.beforeFold) : v.beforeFold,
    after: useFull ? (v.afterFull || v.afterFold) : v.afterFold,
  };
}

function computePixelDiff(beforeSrc, afterSrc, cacheKey, cb) {
  if (!beforeSrc || !afterSrc) return cb(null);
  if (STATE.diffCache[cacheKey]) return cb(STATE.diffCache[cacheKey]);
  const imgA = new Image(), imgB = new Image();
  let loaded = 0;
  const onDone = () => {
    if (++loaded < 2) return;
    const w = Math.max(imgA.naturalWidth, imgB.naturalWidth);
    const h = Math.max(imgA.naturalHeight, imgB.naturalHeight);
    const cA = document.createElement("canvas");
    const cB = document.createElement("canvas");
    const cOut = document.createElement("canvas");
    cA.width = cB.width = cOut.width = w;
    cA.height = cB.height = cOut.height = h;
    const gA = cA.getContext("2d");
    const gB = cB.getContext("2d");
    const gO = cOut.getContext("2d");
    gA.fillStyle = "#FFFFFF"; gA.fillRect(0, 0, w, h); gA.drawImage(imgA, 0, 0);
    gB.fillStyle = "#FFFFFF"; gB.fillRect(0, 0, w, h); gB.drawImage(imgB, 0, 0);
    const dA = gA.getImageData(0, 0, w, h).data;
    const dB = gB.getImageData(0, 0, w, h).data;
    const out = gO.createImageData(w, h);
    const dO = out.data;
    let diffPixels = 0;
    const total = w * h;
    for (let i = 0; i < dA.length; i += 4) {
      const delta = Math.abs(dA[i] - dB[i]) + Math.abs(dA[i+1] - dB[i+1]) + Math.abs(dA[i+2] - dB[i+2]);
      if (delta > 28) {
        diffPixels++;
        dO[i] = 225; dO[i+1] = 29; dO[i+2] = 72; dO[i+3] = 235;
      } else {
        const lum = Math.round(0.299 * dB[i] + 0.587 * dB[i+1] + 0.114 * dB[i+2]);
        const muted = Math.round(lum * 0.35 + 166);
        dO[i] = muted; dO[i+1] = muted; dO[i+2] = Math.max(0, muted - 3); dO[i+3] = 255;
      }
    }
    gO.putImageData(out, 0, 0);
    const res = {
      diffPixels,
      totalPixels: total,
      pct: Number(((diffPixels / Math.max(1, total)) * 100).toFixed(2)),
      dataUrl: cOut.toDataURL("image/png"),
    };
    STATE.diffCache[cacheKey] = res;
    cb(res);
  };
  imgA.onload = onDone; imgB.onload = onDone;
  imgA.src = beforeSrc; imgB.src = afterSrc;
}

function makeBadge(cls, text) {
  const sp = document.createElement("span");
  sp.className = "badge " + cls;
  sp.textContent = text;
  return sp;
}

function renderSidebar() {
  const list = $("viewList");
  list.textContent = "";
  let passed = 0, fixed = 0;
  DATA.views.forEach((v, i) => {
    const vd = STATE.verdicts[v.id];
    if (vd === "pass") passed++;
    if (vd === "fix") fixed++;
    const notesCnt = (STATE.notes[v.id] || []).length;
    const btn = document.createElement("button");
    btn.className = "item-btn" + (i === STATE.idx ? " selected" : "");

    const row1 = document.createElement("div");
    row1.className = "row1";
    const labelSpan = document.createElement("span");
    labelSpan.textContent = String(v.label ?? "");
    const statusEl = vd === "pass"
      ? makeBadge("ok", "Approved")
      : vd === "fix"
      ? makeBadge("danger", "Needs Fix")
      : makeBadge("neutral", "Pending");
    row1.appendChild(labelSpan);
    row1.appendChild(statusEl);

    const mechIssues =
      (v.afterMeta?.overflowPx > 0 ? 1 : 0) +
      (v.afterMeta?.brokenImgs?.length || 0) +
      (v.afterMeta?.consoleErrors?.length || 0) +
      (v.afterMeta?.failedRequests?.length || 0);
    const row2 = document.createElement("div");
    row2.className = "row2";
    row2.appendChild(
      mechIssues > 0
        ? makeBadge("warn", "Checks " + mechIssues + " fail")
        : makeBadge("ok", "Checks OK")
    );
    if (notesCnt) row2.appendChild(makeBadge("danger", "Pins " + notesCnt));

    btn.appendChild(row1);
    btn.appendChild(row2);
    btn.onclick = () => { STATE.idx = i; render(); };
    list.appendChild(btn);
  });
  $("countSummary").textContent = passed + " ok / " + fixed + " fix / " + DATA.views.length;
}

function renderHealthBar(v) {
  const bar = $("healthBar");
  bar.textContent = "";
  const m = v.afterMeta || {};
  if (typeof m.overflowPx === "number") {
    bar.appendChild(
      m.overflowPx > 0
        ? makeBadge("danger", "Overflow: FAIL (+" + m.overflowPx + "px)")
        : makeBadge("ok", "Overflow: PASS (0px)")
    );
  }
  if (Array.isArray(m.brokenImgs)) {
    bar.appendChild(
      m.brokenImgs.length > 0
        ? makeBadge("danger", "Broken Assets: FAIL (" + m.brokenImgs.length + ")")
        : makeBadge("ok", "Broken Assets: PASS (0)")
    );
  }
  if (Array.isArray(m.consoleErrors)) {
    bar.appendChild(
      m.consoleErrors.length > 0
        ? makeBadge("warn", "Console Errors: " + m.consoleErrors.length)
        : makeBadge("ok", "Console Errors: PASS (0)")
    );
  }
  if (typeof m.blockedAnalyticsCount === "number") {
    bar.appendChild(makeBadge("ok", "Analytics Blocked: " + m.blockedAnalyticsCount));
  }
  const cacheKey = v.id + ":" + STATE.scope;
  if (STATE.diffCache[cacheKey]) {
    const d = STATE.diffCache[cacheKey];
    bar.appendChild(makeBadge("neutral", "Changed: " + d.pct + "% (" + d.diffPixels.toLocaleString() + " px)"));
  }
}

function attachClickPin(el, viewId) {
  el.onclick = (e) => {
    if (STATE.draggingSlider) return;
    if (e.target.closest(".pin") || e.target.closest(".slider-divider")) return;
    const rect = el.getBoundingClientRect();
    const x = Number((((e.clientX - rect.left) / rect.width) * 100).toFixed(1));
    const y = Number((((e.clientY - rect.top) / rect.height) * 100).toFixed(1));
    STATE.notes[viewId] = STATE.notes[viewId] || [];
    STATE.notes[viewId].push({ id: Date.now(), x, y, issue: "", expected: "" });
    STATE.verdicts[viewId] = "fix";
    render();
    const inputs = $("notesList").querySelectorAll("input");
    if (inputs.length >= 2) inputs[inputs.length - 2].focus();
  };
}

function renderPins(container, viewId) {
  (STATE.notes[viewId] || []).forEach((n, idx) => {
    if (n.x == null || n.y == null) return;
    const pin = document.createElement("div");
    pin.className = "pin";
    pin.style.left = n.x + "%";
    pin.style.top = n.y + "%";
    pin.textContent = String(idx + 1);
    pin.title = n.issue || ("Pin #" + (idx + 1));
    container.appendChild(pin);
  });
}

function updateSliderDom(pct) {
  STATE.sliderPct = Math.max(0, Math.min(100, pct));
  const after = $("sliderAfter");
  const div = $("sliderDivider");
  const range = $("sliderRange");
  if (after) after.style.clipPath = "inset(0 " + (100 - STATE.sliderPct) + "% 0 0)";
  if (div) div.style.left = STATE.sliderPct + "%";
  if (range) range.value = String(Math.round(STATE.sliderPct));
}

function renderStage() {
  const v = currentView();
  const { before, after } = viewImages(v);
  const stage = $("stage");
  stage.innerHTML = "";

  $("btnAutoBlink").style.display = STATE.mode === "blink" ? "inline-block" : "none";
  $("btnPass").classList.toggle("active", STATE.verdicts[v.id] === "pass");
  $("btnFix").classList.toggle("active", STATE.verdicts[v.id] === "fix");

  if (!(before && after)) {
    const box = document.createElement("div");
    box.className = "frame-box";
    box.innerHTML = '<div class="frame-cap"><span>SINGLE VIEW (No Baseline)</span><span>Click to pin</span></div>';
    const layer = document.createElement("div");
    layer.className = "img-layer";
    const img = document.createElement("img");
    img.src = after || before;
    layer.appendChild(img);
    attachClickPin(layer, v.id);
    renderPins(layer, v.id);
    box.appendChild(layer);
    stage.appendChild(box);
    return;
  }

  const cacheKey = v.id + ":" + STATE.scope;
  computePixelDiff(before, after, cacheKey, () => renderHealthBar(v));

  if (STATE.mode === "side") {
    const grid = document.createElement("div");
    grid.className = "side-by-side";

    const boxA = document.createElement("div");
    boxA.className = "frame-box";
    boxA.innerHTML = '<div class="frame-cap"><span>BEFORE (Baseline)</span></div><div class="img-layer"><img src="' + before + '" /></div>';

    const boxB = document.createElement("div");
    boxB.className = "frame-box";
    boxB.innerHTML = '<div class="frame-cap"><span>AFTER (Candidate · Click to Pin)</span></div>';
    const layerB = document.createElement("div");
    layerB.className = "img-layer";
    layerB.innerHTML = '<img src="' + after + '" />';
    attachClickPin(layerB, v.id);
    renderPins(layerB, v.id);
    boxB.appendChild(layerB);

    grid.appendChild(boxA);
    grid.appendChild(boxB);
    stage.appendChild(grid);
  } else if (STATE.mode === "slider") {
    const wrap = document.createElement("div");
    const box = document.createElement("div");
    box.className = "slider-stage";
    box.innerHTML =
      '<img src="' + before + '" />' +
      '<div class="slider-after" id="sliderAfter" style="clip-path:inset(0 ' + (100 - STATE.sliderPct) + '% 0 0)"><img src="' + after + '" /></div>' +
      '<div class="slider-divider" id="sliderDivider" style="left:' + STATE.sliderPct + '%"><div class="slider-knob">⇄</div></div>';
    attachClickPin(box, v.id);
    renderPins(box, v.id);

    const divider = box.querySelector("#sliderDivider");
    const onMove = (clientX) => {
      const rect = box.getBoundingClientRect();
      updateSliderDom(((clientX - rect.left) / rect.width) * 100);
    };
    divider.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      STATE.draggingSlider = true;
      divider.setPointerCapture(e.pointerId);
    });
    divider.addEventListener("pointermove", (e) => {
      if (!STATE.draggingSlider) return;
      onMove(e.clientX);
    });
    divider.addEventListener("pointerup", () => {
      setTimeout(() => { STATE.draggingSlider = false; }, 30);
    });

    const range = document.createElement("input");
    range.id = "sliderRange";
    range.type = "range"; range.min = "0"; range.max = "100"; range.value = String(Math.round(STATE.sliderPct));
    range.className = "slider-range";
    range.oninput = () => updateSliderDom(Number(range.value));

    wrap.appendChild(box);
    wrap.appendChild(range);
    stage.appendChild(wrap);
  } else if (STATE.mode === "blink") {
    const box = document.createElement("div");
    box.className = "frame-box";
    const cap = document.createElement("div");
    cap.className = "frame-cap";
    cap.innerHTML =
      '<span>SHOWING: ' + (STATE.blinkSide === "after" ? "AFTER (Candidate)" : "BEFORE (Baseline)") + '</span>' +
      '<span>Press Space to toggle</span>';
    const layer = document.createElement("div");
    layer.className = "img-layer";
    layer.innerHTML = '<img src="' + (STATE.blinkSide === "after" ? after : before) + '" />';
    attachClickPin(layer, v.id);
    renderPins(layer, v.id);
    box.appendChild(cap);
    box.appendChild(layer);
    stage.appendChild(box);
  } else if (STATE.mode === "diff") {
    const box = document.createElement("div");
    box.className = "frame-box";
    box.innerHTML = '<div class="frame-cap"><span>PIXEL HEATMAP (Magenta = Visual Change)</span><span id="diffPctLabel">Computing...</span></div>';
    const layer = document.createElement("div");
    layer.className = "img-layer";
    attachClickPin(layer, v.id);
    box.appendChild(layer);
    stage.appendChild(box);
    computePixelDiff(before, after, cacheKey, (res) => {
      if (!res) return;
      $("diffPctLabel").textContent = "Changed: " + res.pct + "% (" + res.diffPixels.toLocaleString() + " px)";
      layer.innerHTML = '<img src="' + res.dataUrl + '" />';
      renderPins(layer, v.id);
    });
  }
}

function renderNotes() {
  const v = currentView();
  const list = STATE.notes[v.id] || [];
  $("noteCount").textContent = String(list.length);
  const el = $("notesList");
  el.textContent = "";
  if (!list.length) {
    el.textContent = "No annotations yet. Click the stage to drop a pin or click Approve.";
    return;
  }
  list.forEach((n, idx) => {
    const row = document.createElement("div");
    row.className = "note-row";
    const tag = n.x != null ? "#" + (idx + 1) + " (" + n.x + "%," + n.y + "%)" : "#" + (idx + 1);

    const num = document.createElement("strong");
    num.style.fontSize = "12px";
    num.style.color = "var(--danger)";
    num.style.fontFamily = "var(--mono)";
    num.title = tag;
    num.textContent = "#" + (idx + 1);

    const inpIssue = document.createElement("input");
    inpIssue.placeholder = "Describe issue (e.g., CTA contrast too low)";
    inpIssue.value = n.issue || "";
    inpIssue.oninput = () => { n.issue = inpIssue.value; refreshExportBox(); };

    const inpExp = document.createElement("input");
    inpExp.placeholder = "Expected fix (optional)";
    inpExp.value = n.expected || "";
    inpExp.oninput = () => { n.expected = inpExp.value; refreshExportBox(); };

    const btnDel = document.createElement("button");
    btnDel.style.padding = "4px 8px";
    btnDel.textContent = "Remove";
    btnDel.onclick = () => {
      list.splice(idx, 1);
      render();
    };

    row.appendChild(num);
    row.appendChild(inpIssue);
    row.appendChild(inpExp);
    row.appendChild(btnDel);
    el.appendChild(row);
  });
}

function buildExportJson() {
  return {
    title: DATA.title,
    generatedAt: DATA.generatedAt,
    reviewedAt: new Date().toISOString(),
    decisions: DATA.views.map((v) => ({
      view: v.label,
      route: v.route,
      viewport: v.viewport,
      verdict: STATE.verdicts[v.id] || "unreviewed",
      mechanicalIssues: {
        overflowPx: v.afterMeta?.overflowPx || 0,
        brokenImgs: v.afterMeta?.brokenImgs || [],
        consoleErrors: v.afterMeta?.consoleErrors || [],
      },
      annotations: (STATE.notes[v.id] || []).map((n, i) => ({
        index: i + 1,
        positionPct: n.x != null ? { x: n.x, y: n.y } : null,
        issue: n.issue,
        expected: n.expected,
      })),
    })),
  };
}

function buildFixPrompt() {
  const obj = buildExportJson();
  const lines = [
    "# Visual Diff Fix Request (" + obj.title + ")",
    "",
    "Please address ONLY the visual and mechanical items listed below without refactoring unrelated areas:",
    "",
  ];
  let fixCount = 0;
  for (const d of obj.decisions) {
    const hasNotes = d.annotations.length > 0;
    const hasMech = d.mechanicalIssues.overflowPx > 0 || d.mechanicalIssues.brokenImgs.length > 0 || d.mechanicalIssues.consoleErrors.length > 0;
    if (d.verdict === "fix" || hasNotes || hasMech) {
      fixCount++;
      lines.push("## " + d.view + " (route: " + d.route + " | verdict: " + d.verdict + ")");
      if (d.mechanicalIssues.overflowPx > 0) lines.push("- [Mechanical] Horizontal overflow +" + d.mechanicalIssues.overflowPx + "px — fix to 0px overflow.");
      if (d.mechanicalIssues.brokenImgs.length) lines.push("- [Mechanical] Broken images: " + d.mechanicalIssues.brokenImgs.join(", "));
      if (d.mechanicalIssues.consoleErrors.length) lines.push("- [Mechanical] Console errors: " + d.mechanicalIssues.consoleErrors.join(" | "));
      for (const a of d.annotations) {
        const pos = a.positionPct ? " at (" + a.positionPct.x + "%, " + a.positionPct.y + "%)" : " (page-wide)";
        lines.push("- Pin #" + a.index + pos + ": " + (a.issue || "See pinned location") + (a.expected ? " -> Expected: " + a.expected : ""));
      }
      lines.push("");
    }
  }
  if (!fixCount) lines.push("All reviewed views are approved. No changes requested.");
  lines.push("After fixing, re-run visual_diff_review.mjs to verify 0 regressions.");
  return lines.join("\\n");
}

function refreshExportBox() {
  const box = $("exportBox");
  if (box.style.display === "block") {
    box.textContent = buildFixPrompt() + "\\n\\n--- JSON ---\\n" + JSON.stringify(buildExportJson(), null, 2);
  }
}

function render() {
  $("pageTitle").textContent = DATA.title;
  $("pageMeta").textContent = "Generated " + DATA.generatedAt + " · " + DATA.views.length + " view(s)";
  renderSidebar();
  renderHealthBar(currentView());
  renderStage();
  renderNotes();
  refreshExportBox();
}

$("modeSeg").querySelectorAll("button").forEach((b) => {
  b.onclick = () => {
    STATE.mode = b.dataset.mode;
    $("modeSeg").querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
    render();
  };
});
$("scopeSeg").querySelectorAll("button").forEach((b) => {
  b.onclick = () => {
    STATE.scope = b.dataset.scope;
    $("scopeSeg").querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
    render();
  };
});
$("btnPass").onclick = () => {
  STATE.verdicts[currentView().id] = "pass";
  if (STATE.idx < DATA.views.length - 1) STATE.idx++;
  render();
};
$("btnFix").onclick = () => {
  STATE.verdicts[currentView().id] = "fix";
  render();
};
$("btnAddGeneral").onclick = () => {
  const id = currentView().id;
  STATE.notes[id] = STATE.notes[id] || [];
  STATE.notes[id].push({ id: Date.now(), x: null, y: null, issue: "", expected: "" });
  STATE.verdicts[id] = "fix";
  render();
};
$("btnAutoBlink").onclick = () => {
  if (STATE.autoBlinkTimer) {
    clearInterval(STATE.autoBlinkTimer); STATE.autoBlinkTimer = null;
    $("btnAutoBlink").textContent = "Auto-Blink: Off";
  } else {
    $("btnAutoBlink").textContent = "Auto-Blink: On (600ms)";
    STATE.autoBlinkTimer = setInterval(() => {
      STATE.blinkSide = STATE.blinkSide === "after" ? "before" : "after";
      renderStage();
    }, 600);
  }
};
$("btnCopyPrompt").onclick = async () => {
  const ok = await copyText(buildFixPrompt());
  toast(ok ? "Copied Fix Prompt ✓" : "Opened export box for manual copy");
  if (!ok) { $("exportBox").style.display = "block"; refreshExportBox(); }
};
$("btnCopyJson").onclick = async () => {
  const ok = await copyText(JSON.stringify(buildExportJson(), null, 2));
  toast(ok ? "Copied JSON ✓" : "Opened export box for manual copy");
  if (!ok) { $("exportBox").style.display = "block"; refreshExportBox(); }
};
$("btnTogglePreview").onclick = () => {
  const box = $("exportBox");
  box.style.display = box.style.display === "block" ? "none" : "block";
  refreshExportBox();
};

window.addEventListener("keydown", (e) => {
  const tag = (e.target && e.target.tagName) || "";
  if (tag === "INPUT" || tag === "TEXTAREA" || (e.target && e.target.isContentEditable)) return;
  if (e.code === "Space") {
    e.preventDefault();
    if (STATE.mode !== "blink") {
      STATE.mode = "blink";
      $("modeSeg").querySelectorAll("button").forEach((x) => x.classList.toggle("active", x.dataset.mode === "blink"));
    }
    STATE.blinkSide = STATE.blinkSide === "after" ? "before" : "after";
    render();
  } else if (["1", "2", "3", "4"].includes(e.key)) {
    const map = { "1": "side", "2": "slider", "3": "blink", "4": "diff" };
    STATE.mode = map[e.key];
    $("modeSeg").querySelectorAll("button").forEach((x) => x.classList.toggle("active", x.dataset.mode === STATE.mode));
    render();
  } else if (STATE.mode === "slider" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
    e.preventDefault();
    const step = e.shiftKey ? 10 : 2;
    updateSliderDom(STATE.sliderPct + (e.key === "ArrowRight" ? step : -step));
  }
});

render();
</script>
</body>
</html>`;
}

async function main() {
  const args = parseArgs(process.argv);
  const views = [];

  if (args.beforeImg || args.afterImg) {
    views.push({
      id: "img-0",
      label: args.label,
      route: args.label,
      viewport: "custom",
      beforeUrl: args.beforeImg,
      afterUrl: args.afterImg,
      beforeFold: args.beforeImg ? toDataUri(args.beforeImg) : null,
      afterFold: args.afterImg ? toDataUri(args.afterImg) : null,
      beforeFull: null,
      afterFull: null,
      afterMeta: {},
    });
  } else if (args.beforeDir || args.afterDir) {
    const imgExts = new Set([".png", ".jpg", ".jpeg", ".webp"]);
    const listFiles = (dir) =>
      dir && fs.existsSync(dir)
        ? fs.readdirSync(dir).filter((f) => imgExts.has(path.extname(f).toLowerCase())).sort()
        : [];
    const setNames = Array.from(new Set([...listFiles(args.beforeDir), ...listFiles(args.afterDir)])).sort();
    setNames.forEach((name, idx) => {
      const bPath = args.beforeDir ? path.join(args.beforeDir, name) : null;
      const aPath = args.afterDir ? path.join(args.afterDir, name) : null;
      views.push({
        id: `dir-${idx}`,
        label: name,
        route: name,
        viewport: "image",
        beforeUrl: bPath && fs.existsSync(bPath) ? bPath : null,
        afterUrl: aPath && fs.existsSync(aPath) ? aPath : null,
        beforeFold: bPath && fs.existsSync(bPath) ? toDataUri(bPath) : null,
        afterFold: aPath && fs.existsSync(aPath) ? toDataUri(aPath) : null,
        beforeFull: null,
        afterFull: null,
        afterMeta: {},
      });
    });
  } else if (args.before || args.after) {
    const { chromium } = resolvePlaywright();
    const executablePath = detectChromeBinary(args.chromePath);
    const launchOpts = {
      headless: true,
      args: ["--no-sandbox", "--disable-gpu", "--hide-scrollbars"],
    };
    if (executablePath) launchOpts.executablePath = executablePath;

    const browser = await chromium.launch(launchOpts);
    const viewports = [
      { key: "desktop", label: "Desktop 1440x900", width: 1440, height: 900, isMobile: false },
      { key: "mobile", label: "Mobile 390x844", width: 390, height: 844, isMobile: true },
    ];
    if (args.narrow) {
      viewports.push({ key: "narrow", label: "Narrow 320x568", width: 320, height: 568, isMobile: true });
    }
    try {
      let idx = 0;
      for (const route of args.routes) {
        for (const vp of viewports) {
          const bRes = args.before ? await capturePage(browser, joinUrl(args.before, route), vp, args) : null;
          const aRes = args.after ? await capturePage(browser, joinUrl(args.after, route), vp, args) : null;
          views.push({
            id: `v-${idx++}`,
            label: `${route} · ${vp.label}`,
            route,
            viewport: vp.key,
            beforeUrl: bRes?.url || null,
            afterUrl: aRes?.url || null,
            beforeFold: bRes?.foldDataUri || null,
            afterFold: aRes?.foldDataUri || null,
            beforeFull: bRes?.fullDataUri || null,
            afterFull: aRes?.fullDataUri || null,
            afterMeta: aRes
              ? {
                  httpStatus: aRes.httpStatus,
                  overflowPx: aRes.metrics.overflowPx,
                  brokenImgs: aRes.metrics.brokenImgs,
                  consoleErrors: aRes.consoleErrors,
                  failedRequests: aRes.failedRequests,
                  blockedAnalyticsCount: aRes.blockedAnalyticsCount,
                }
              : {},
          });
        }
      }
    } finally {
      await browser.close();
    }
  } else {
    throw new Error("Provide --before/--after URLs, --before-img/--after-img, or --before-dir/--after-dir.");
  }

  const payload = {
    title: args.title,
    generatedAt: new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC",
    views,
  };

  fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  const html = buildHtml(payload);
  fs.writeFileSync(args.out, html, "utf-8");

  const summary = {
    out: path.resolve(args.out),
    sizeKb: Number((Buffer.byteLength(html, "utf-8") / 1024).toFixed(1)),
    viewCount: views.length,
    mechanicalSummary: views.map((v) => ({
      view: v.label,
      overflowPx: v.afterMeta?.overflowPx ?? 0,
      brokenImgs: v.afterMeta?.brokenImgs?.length ?? 0,
      consoleErrors: v.afterMeta?.consoleErrors?.length ?? 0,
      blockedAnalytics: v.afterMeta?.blockedAnalyticsCount ?? 0,
    })),
  };
  console.log(JSON.stringify(summary, null, 2));

  if (args.serve > 0) {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
    });
    server.listen(args.serve, "127.0.0.1", () => {
      console.error(`Visual diff review server listening at http://127.0.0.1:${args.serve}`);
    });
  }
}

main().catch((err) => {
  console.error("visual_diff_review error:", err.message || err);
  process.exit(1);
});
