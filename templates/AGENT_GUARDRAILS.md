# Agent Engineering Guardrails (Drop-in Template)

> Copy-paste this section into your `CLAUDE.md`, `AGENTS.md`, or `.cursorrules` to enforce three mechanical safety gates across AI coding agents.
> 将本模板直接粘贴到你的 `CLAUDE.md`、`AGENTS.md` 或 `.cursorrules` 中，为 AI 编程 Agent 建立三道机械护栏。

---

## Gate 1: Tiered Memory Budget (`<= 4,096 B`) / 分层记忆预算红线

Keep always-injected context lean to prevent instruction dilution and Day-6 memory bloat bounce-back.

- **Tier 1 (Always-injected index — `MEMORY.md` / `CLAUDE.md`)**: Hard target **`<= 4,096 bytes` (4 KB)**, warn at `4,608 B`, hard fail at `6,144 B`.
- **Tier 2 (Repo-scoped rules — `<repo>/AGENTS.md`)**: Architecture, build commands, and repo-specific conventions loaded only inside that repository.
- **Tier 3 (On-demand runbooks — `skills/*/SKILL.md`, `docs/runbooks/*.md`)**: Detailed checklists, scripts, and edge-case SOPs opened only when relevant.

### Three Never-Store Rules for Tier 1 (顶层记忆「三不存」)
1. **No single-repo implementation details** — put repo-specific paths, schemas, and commands in `<repo>/AGENTS.md`.
2. **No verbose tool SOPs or multi-step scripts** — extract into `skills/<name>/SKILL.md` and keep only a one-line pointer in Tier 1.
3. **No ephemeral task progress or session logs** — transient todos, PR numbers, and debugging traces belong in issue trackers or scratchpads, never in long-term memory.

**Verification command:**
```bash
python3 skills/memory-and-diff-guard/scripts/memory_budget_check.py MEMORY.md CLAUDE.md ./skills
```

---

## Gate 2: Single-Task Blast-Radius Circuit Breaker / 单任务改动半径熔断

Prevent "fix the sink, demolish the kitchen" scope creep during autonomous refactoring or bug fixing.

- **Max touched source files**: **`15`** (excluding lockfiles and generated snapshots).
- **Max changed lines (`insertions + deletions`)**: **`500`** (excluding lockfiles and generated snapshots).
- **Max QA / fix retry loops**: **`3`** consecutive failed attempts on the same issue.

### Mandatory Stop Protocol (触发熔断后的必做动作)
When **any** limit is exceeded:
1. **STOP editing immediately** — do not commit, push, or keep refactoring.
2. Run `git diff --stat` (or the fuse script below) and present the blast radius to the human reviewer.
3. Wait for explicit approval to either raise the cap for this task or split the change into smaller PRs.

**Verification command:**
```bash
bash skills/memory-and-diff-guard/scripts/diff_fuse_check.sh --max-files 15 --max-lines 500
```

---

## Gate 3: Offline Visual Diff & Mechanical Health Gate / 视觉对比与机械体检门禁

Unit tests can stay 100% green while a mobile viewport overflows or a CTA loses contrast. For any user-facing UI change, run a mechanical + visual gate before declaring done:

- **Standard Dual Viewports**: Always capture **Desktop (`1440x900`)** and **Mobile (`390x844`)** (add `--narrow` for `320x568` when touching dense layouts or tables).
- **Zero Analytics Pollution**: Keep `--block-analytics` enabled (default) so headless checks never fire GA4, Plausible, PostHog, Clarity, Umami, or Cloudflare beacons.
- **Mechanical Pass Criteria**:
  - `0` horizontal overflow (`document.documentElement.scrollWidth <= window.innerWidth`)
  - `0` broken images (`img.complete && img.naturalWidth === 0`)
  - `0` uncaught `console.error` or `pageerror` exceptions
  - `0` unexpected HTTP `>= 400` responses
- **Human 30-Second Visual Sweep**: Generate a single-file offline HTML diff report (Side-by-Side, Slider Wipe, Spacebar Blink, Canvas Pixel Heatmap) and let the reviewer pin visual issues and paste back the structured Markdown Fix Prompt.

**Verification command:**
```bash
node skills/visual-diff-review/scripts/visual_diff_review.mjs \
  --before "http://127.0.0.1:4100" \
  --after "http://127.0.0.1:4101" \
  --routes "/,/pricing" \
  --out "/tmp/visual-diff-review.html"
```
