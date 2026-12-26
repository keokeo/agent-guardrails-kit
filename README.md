# agent-guardrails-kit

> Practical, zero-bloat engineering guardrails for AI coding agents — **4 KB Memory Budget**, **15-File / 500-Line Blast-Radius Fuse**, and **Single-File Offline Visual Diff Review**.
>
> 给 AI 编程 Agent 的实用工程护栏套件：**4 KB 记忆预算检查**、**15 文件 / 500 行改动半径熔断**，以及 **单文件离线视觉对比审核页**。

Works out of the box with **Claude Code**, **OpenAI Codex CLI**, **Antigravity**, and **Cursor**.

---

## Why This Exists / 为什么要做这套护栏

After running autonomous multi-agent coding loops in production for a month, three failure modes kept repeating—and none of them were solved by "better prompting":

在持续运行多 Agent 自动化研发一个月后，三个最痛的失控场景反复出现，而且光靠「写更严的提示词」根本拦不住：

1. **Day-6 Memory Bloat Bounce-Back / 记忆膨胀反弹**
   You prune `MEMORY.md` / `CLAUDE.md` on Monday; by Saturday the agent has appended repo-specific trivia, command recipes, and session logs until the always-injected prompt crosses 12 KB and critical rules get drowned out.
   *Fix*: **Three-Tier Drawer Memory** (`<= 4,096 B` Tier-1 index + repo-scoped Tier-2 `AGENTS.md` + on-demand Tier-3 skills) enforced by `memory_budget_check.py`.

2. **"Fix the Sink, Demolish the Kitchen" Scope Creep / 修个水龙头拆了整间厨房**
   You ask an agent to patch one bug; 10 minutes later it has "helpfully" refactored 34 files and 1,800 lines across unrelated modules.
   *Fix*: **Blast-Radius Circuit Breaker** (`<= 15` touched source files, `<= 500` changed lines excluding lockfiles/snapshots, `<= 3` QA/fix loops) enforced by `diff_fuse_check.sh`.

3. **Blind UI Regressions with 100% Green Unit Tests / 单测全绿但页面已经崩了**
   Unit tests pass while a mobile viewport overflows by `+78px`, a primary CTA loses WCAG contrast, a badge collides with pricing text, or a thumbnail breaks (`naturalWidth === 0`).
   *Fix*: **Offline Visual Diff Review** (`visual_diff_review.mjs`) with automatic analytics blocking, deterministic mechanical health checks, 4 interactive diff modes, and click-to-pin Markdown Fix Prompts.

---

## 30-Second Zero-Install Interactive Demo / 30 秒零安装交互演示

Open **[`demo/visual-diff-demo.html`](demo/visual-diff-demo.html)** directly in any browser (100% offline, zero external scripts/CDNs, works over `file://`):

```bash
git clone https://github.com/keokeo/agent-guardrails-kit.git
open agent-guardrails-kit/demo/visual-diff-demo.html
```

What you can try immediately inside the single-file demo:
- **2 Built-In Synthetic Before/After Pairs**: `ForgeCLI` (mobile `+78px` overflow, washed-out CTA contrast, offset version pill) and `MetricPulse` (colliding pricing badge, misaligned annual toggle, dropped CTA alignment, broken image asset).
- **Desktop (`1440×900`) & Mobile (`390×844`) Switcher** with live mechanical health telemetry (`Overflow`, `Broken Assets`, `Console Errors`, `Analytics Shield`).
- **4 Interactive Diff Modes**: Side-by-Side (`1`), Draggable Slider Wipe (`2`), Spacebar Blink (`3` / `Space` + Auto-Blink), and real `<canvas>` RGBA Pixel Heatmap (`4`) with exact changed pixel count & percentage.
- **Click-to-Pin → Live Markdown AI Fix Prompt**: Click anywhere on the stage to drop numbered pins and click **`Copy Fix Prompt`** to paste structured coordinates directly back to your coding agent.

---

## 3-Command Quickstart / 三条命令快速上手

### 1. Audit Tier-1 Memory Budget & Broken Symlinks
```bash
python3 skills/memory-and-diff-guard/scripts/memory_budget_check.py MEMORY.md CLAUDE.md ./skills
```

### 2. Run the 15-File / 500-Line Blast-Radius Fuse
```bash
bash skills/memory-and-diff-guard/scripts/diff_fuse_check.sh --max-files 15 --max-lines 500
```

### 3. Generate a Single-File Offline Visual Diff Report
```bash
# Compare two URLs (Desktop 1440x900 + Mobile 390x844, analytics blocked by default)
node skills/visual-diff-review/scripts/visual_diff_review.mjs \
  --before "http://127.0.0.1:4100" \
  --after "http://127.0.0.1:4101" \
  --routes "/,/pricing" \
  --out "/tmp/visual-diff-review.html"

# Or compare local PNGs with zero browser dependencies
node skills/visual-diff-review/scripts/visual_diff_review.mjs \
  --before-img "/tmp/before.png" \
  --after-img "/tmp/after.png" \
  --out "/tmp/visual-diff-pair.html"
```

### Drop Into Any Agent Config
Copy [`templates/AGENT_GUARDRAILS.md`](templates/AGENT_GUARDRAILS.md) into your `CLAUDE.md`, `AGENTS.md`, or `.cursorrules`, and copy `skills/` into your agent's skills directory.

---

## Directory Structure / 仓库目录结构

```text
agent-guardrails-kit/
├── LICENSE
├── README.md
├── .gitignore
├── demo/
│   └── visual-diff-demo.html
├── skills/
│   ├── visual-diff-review/
│   │   ├── SKILL.md
│   │   └── scripts/
│   │       └── visual_diff_review.mjs
│   └── memory-and-diff-guard/
│       ├── SKILL.md
│       └── scripts/
│           ├── memory_budget_check.py
│           └── diff_fuse_check.sh
└── templates/
    └── AGENT_GUARDRAILS.md
```

---

## License

MIT License — Copyright (c) 2026 keokeo. See [`LICENSE`](LICENSE).
