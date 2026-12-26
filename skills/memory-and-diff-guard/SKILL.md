---
name: memory-and-diff-guard
description: Enforce two deterministic engineering guardrails for AI coding agents: (1) Three-Tier Drawer Memory Architecture with a <= 4 KB Tier-1 budget and broken-symlink audit, and (2) Single-Task Blast-Radius Circuit Breaker capping edits at 15 source files, 500 changed lines (excluding lockfiles/snapshots), and 3 QA/fix loops. Compatible with Claude Code, OpenAI Codex CLI, Antigravity, and Cursor.
---

# Memory & Diff Guard (`memory-and-diff-guard`)

Two deterministic, zero-dependency checks that stop the two most common failure modes in long-running AI agent workflows:
1. **Memory bloat bounce-back** — always-loaded memory files quietly grow past 10 KB, drowning out critical rules and wasting prompt tokens on every turn.
2. **Blast-radius scope creep** — an agent asked to fix one bug refactors 40 files and 2,000 lines before anyone notices.

---

## 1. Three-Tier Drawer Memory Architecture

Structure persistent agent instructions into three tiers so the base prompt stays fast and high-signal:

| Tier | File Example | Budget | Load Timing |
| :--- | :--- | :--- | :--- |
| **Tier 1 — Top Index** | `MEMORY.md`, `CLAUDE.md` | **`<= 4,096 B` (4 KB)** | Always injected on every turn |
| **Tier 2 — Repo Rules** | `<repo>/AGENTS.md` | Concise repo conventions | Loaded only inside that repo |
| **Tier 3 — On-Demand SOPs** | `skills/*/SKILL.md`, `docs/runbooks/*.md` | Unbounded (modular) | Read only when the task matches |

### The Three Never-Store Rules for Tier 1
1. **No single-repo implementation details** — keep schemas, directory maps, and build quirks in Tier 2 (`<repo>/AGENTS.md`).
2. **No verbose tool SOPs** — move long command recipes and edge-case playbooks into Tier 3 skills and leave a single-line pointer in Tier 1.
3. **No ephemeral task progress** — never log temporary todos, commit hashes, or session scratchpads into Tier 1 memory.

### Check Memory Budget & Broken Symlinks

```bash
# Check Tier-1 memory files and audit a skills directory for broken symlinks
python3 skills/memory-and-diff-guard/scripts/memory_budget_check.py MEMORY.md CLAUDE.md ./skills

# JSON output for CI or automated agent pre-flight checks
python3 skills/memory-and-diff-guard/scripts/memory_budget_check.py --json ./MEMORY.md ./skills

# Custom thresholds or strict mode (fail on WARN)
python3 skills/memory-and-diff-guard/scripts/memory_budget_check.py \
  --pass-bytes 4096 --warn-bytes 4608 --fail-bytes 6144 --fail-on-warn MEMORY.md
```

**Default Thresholds:**
- `<= 4,096 B`: `PASS`
- `4,097 .. 4,607 B`: `PASS` (soft buffer)
- `4,608 .. 6,144 B`: `WARN` (time to prune or demote to Tier 2/3)
- `> 6,144 B`: `FAIL` (exit code `1`)
- Any broken symlink inside a scanned directory: `FAIL` (exit code `1`)

---

## 2. Single-Task Blast-Radius Circuit Breaker

Before committing or expanding a refactor, check the repository blast radius against hard mechanical limits:

- **Max touched source files**: `15`
- **Max changed lines (`insertions + deletions`)**: `500`
- **Max QA / fix loops**: `3` consecutive failed attempts

Lockfiles and snapshot artifacts (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `bun.lockb`, `Cargo.lock`, `uv.lock`, `poetry.lock`, `Gemfile.lock`, `composer.lock`, `go.sum`, `*.snap`, `*.lock`) are automatically excluded so legitimate dependency updates do not trip the line cap.

### Run the Blast-Radius Fuse

```bash
# Check working tree + staged changes + untracked source files against HEAD
bash skills/memory-and-diff-guard/scripts/diff_fuse_check.sh

# Check only staged changes before committing
bash skills/memory-and-diff-guard/scripts/diff_fuse_check.sh --staged

# Compare current work against main branch with custom caps
bash skills/memory-and-diff-guard/scripts/diff_fuse_check.sh --base main --max-files 15 --max-lines 500

# Machine-readable JSON output
bash skills/memory-and-diff-guard/scripts/diff_fuse_check.sh --json
```

### What to Do When the Fuse Trips (Exit Code `2`)
1. **Pause all file edits immediately.**
2. Show the printed `git diff --stat` summary to the user.
3. Ask whether to approve the larger scope or split the work into smaller, reviewable commits.
