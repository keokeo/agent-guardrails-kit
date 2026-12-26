---
name: visual-diff-review
description: Generate a self-contained, single-file offline HTML visual diff report comparing Before vs After web pages or screenshot pairs across Desktop (1440x900) and Mobile (390x844, optional 320x568). Blocks third-party analytics scripts by default, runs deterministic mechanical checks (horizontal overflow, broken images, console/page errors, HTTP >= 400), and gives human reviewers 4 interactive diff modes (Side-by-Side, Slider Wipe, Spacebar Blink, Canvas Pixel Heatmap) plus click-to-pin annotations that export a ready-to-paste Markdown AI Fix Prompt. Compatible with Claude Code, OpenAI Codex CLI, Antigravity, and Cursor.
---

# Visual Diff Review (`visual-diff-review`)

Let AI agents prove UI changes visually instead of asking humans to guess from raw CSS diffs. This skill captures Before vs. After views, runs deterministic DOM/runtime health checks, and compiles everything into a **single offline HTML file** a reviewer can inspect in 30 seconds.

---

## When to Use

- **Recommended / Required**:
  - Landing page redesigns, pricing tables, responsive CSS refactors, or component library upgrades (`--before` production/main vs `--after` local preview).
  - Pre-release visual QA of new pages (`--after` single-side audit with mechanical health checks).
  - Comparing two local screenshot files or directories without launching a browser (`--before-img` / `--after-img` or `--before-dir` / `--after-dir`).
- **Not needed**: Pure backend API changes, CLI scripts, or database migrations with no UI surface.

---

## Prerequisites

- **Node.js** `>= 18` (tested on Node 20/24).
- **For URL capture mode**: `playwright-core` (or `playwright`) installed locally/globally (or pointed to via `PLAYWRIGHT_MODULE_PATH`) plus a local Chrome/Chromium executable (auto-detected on macOS, Linux, Windows, or specified via `--chrome` / `CHROME_PATH`).
- **For local screenshot pair/directory mode**: Zero browser dependencies — runs with Node.js built-ins only.

---

## Common Commands

### 1. URL Before vs After Diff (Desktop `1440x900` + Mobile `390x844`)

```bash
node skills/visual-diff-review/scripts/visual_diff_review.mjs \
  --before "http://127.0.0.1:4100" \
  --after "http://127.0.0.1:4101" \
  --routes "/,/pricing,/docs" \
  --title "Pricing Redesign Visual Diff" \
  --out "/tmp/visual-diff-pricing.html"
```

### 2. Include 320px Ultra-Narrow Viewport + Local Preview Server

```bash
node skills/visual-diff-review/scripts/visual_diff_review.mjs \
  --before "https://example.com" \
  --after "http://127.0.0.1:4321" \
  --routes "/" \
  --narrow \
  --fold-only \
  --out "/tmp/visual-diff-home.html" \
  --serve 4899
```

### 3. Local Screenshot Pair or Directory Mode (No Browser Required)

```bash
# Single pair
node skills/visual-diff-review/scripts/visual_diff_review.mjs \
  --before-img "/tmp/before-home.png" \
  --after-img "/tmp/after-home.png" \
  --label "Home · Desktop 1440x900" \
  --out "/tmp/visual-diff-pair.html"

# Batch directory comparison (pairs matching filenames automatically)
node skills/visual-diff-review/scripts/visual_diff_review.mjs \
  --before-dir "/tmp/shots-before" \
  --after-dir "/tmp/shots-after" \
  --out "/tmp/visual-diff-batch.html"
```

### 4. Analytics Blocking Options

Analytics and telemetry beacons are **blocked by default** (`--block-analytics`) to prevent headless checks from polluting live traffic metrics:
- Default blocked hosts: `google-analytics.com`, `googletagmanager.com`, `plausible.io`, `posthog.com`, `clarity.ms`, `cloudflareinsights.com`, `umami.is`, `segment.io`, `segment.com`, `mixpanel.com`, `hotjar.com`, `hm.baidu.com`, `connect.facebook.net`, `doubleclick.net`.
- Add custom regex rules with repeatable `--block-pattern "<regex>"`.
- Disable blocking explicitly with `--no-block-analytics` when testing telemetry scripts.

---

## Built-In Mechanical Checks & Interactive Workflow

1. **Deterministic Mechanical Health Checks**:
   - Horizontal overflow (`document.documentElement.scrollWidth > window.innerWidth`)
   - Broken visible images (`img.complete && img.naturalWidth === 0`)
   - Console `error` and uncaught `pageerror` events
   - HTTP `>= 400` responses (excluding intentionally blocked analytics requests)
2. **4 Interactive Comparison Modes (100% Offline)**:
   - **Side-by-Side** (`1`) — synchronized Before & After viewports
   - **Slider Wipe** (`2`) — smooth pointer/touch draggable divider (`ArrowLeft` / `ArrowRight` supported)
   - **Blink Toggle** (`3` / `Space`) — instant same-frame swap + optional `Auto-Blink (600ms)`
   - **Pixel Heatmap** (`4`) — real `<canvas>` `getImageData` RGBA diff with exact changed pixel count & percentage
3. **Click-to-Pin → Structured Markdown AI Fix Prompt**:
   - Click anywhere on the stage to drop a numbered pin (`#1`, `#2`, ...) with exact `(x%, y%)` coordinates.
   - Mark each view `Approve` or `Needs Fix`, then click **`Copy Fix Prompt`** (or **`Copy JSON`**) and paste directly back to your coding agent for surgical fixes.

---

## Delivery Hygiene

- Save generated HTML reports under `/tmp/` or an ignored directory; never commit large Base64 HTML artifacts to Git.
- Summarize the mechanical check counts (`overflow`, `broken images`, `console errors`, `blocked analytics`) alongside the generated HTML path.
