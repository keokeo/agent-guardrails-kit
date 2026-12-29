# agent-guardrails-kit

[English](./README.md) | **简体中文**

> 给 AI 编程 Agent 的实用、零冗余工程护栏套件：**4 KB 记忆预算检查**、**15 文件 / 500 行改动半径熔断**，以及 **单文件离线视觉对比审核页**。

开箱即用，支持 **Claude Code**、**OpenAI Codex CLI**、**Antigravity** 和 **Cursor**。

---

## 为什么要做这套护栏

在生产环境中持续运行多 Agent 自动化编程循环一个月后，三个最痛的失控场景反复出现——而且光靠「写更严的提示词」根本拦不住：

1. **第 6 天记忆膨胀反弹（Day-6 Memory Bloat Bounce-Back）**
   周一刚精简完 `MEMORY.md` / `CLAUDE.md`，到了周六 Agent 又往里面塞满了仓库琐事、命令笔记和会话日志，常驻注入的提示词很快突破 12 KB，真正关键的规则反而被淹没。
   *解法*：**三层抽屉式记忆架构**（`<= 4,096 B` 的 Tier-1 常驻索引 + 仓库级 Tier-2 `AGENTS.md` + 按需加载的 Tier-3 skills），由 `memory_budget_check.py` 强制校验。

2. **「修个水龙头，拆了整间厨房」式范围蔓延**
   你只让 Agent 修复一个 bug，10 分钟后它「贴心地」跨模块重构了 34 个文件、改动了 1,800 行代码。
   *解法*：**改动半径熔断器（Blast-Radius Circuit Breaker）**（修改源码文件数 `<= 15`、排除 lockfile/快照后的改动行数 `<= 500`、QA/修复循环次数 `<= 3`），由 `diff_fuse_check.sh` 强制把关。

3. **单测全绿，但页面已经崩了**
   单元测试 100% 通过，但移动端视口横向溢出 `+78px`、主 CTA 按钮丢失 WCAG 对比度、角标与价格文案重叠，或是缩略图裂图（`naturalWidth === 0`）。
   *解法*：**离线视觉对比审核（Offline Visual Diff Review）**（`visual_diff_review.mjs`），内置自动拦截统计分析脚本、确定性机械健康检查、4 种交互式视觉对比模式，以及点击打点自动生成 Markdown 修复提示词。

---

## 30 秒零安装交互演示

直接用任意浏览器打开 **[`demo/visual-diff-demo.html`](./demo/visual-diff-demo.html)**（100% 离线运行、零外部脚本/CDN、支持 `file://` 协议直接打开）：

```bash
git clone https://github.com/keokeo/agent-guardrails-kit.git
open agent-guardrails-kit/demo/visual-diff-demo.html
```

打开单文件演示页即可立即体验：
- **2 组内置合成 Before/After 案例**：`ForgeCLI`（移动端 `+78px` 横向溢出、主 CTA 对比度发白、版本标签偏移）与 `MetricPulse`（价格角标遮挡重叠、年付开关错位、CTA 对齐下沉、图片资源破损）。
- **桌面端（`1440×900`）与移动端（`390×844`）一键切换**，实时展示机械健康遥测指标（`Overflow`、`Broken Assets`、`Console Errors`、`Analytics Shield`）。
- **4 种交互式 Diff 模式**：并排对比（`1`）、可拖拽卷帘擦除（`2`）、空格闪烁对比（`3` / `Space` 及自动闪烁），以及基于真实 `<canvas>` 的 RGBA 像素热力图（`4`），精确输出变化像素数与变化百分比。
- **点击打点 → 实时生成 Markdown AI 修复提示词**：在画布任意位置点击落下编号图钉，点击 **`Copy Fix Prompt`** 即可将带精确坐标的结构化修复提示词直接粘贴回你的编程 Agent。

---

## 三条命令快速上手

### 1. 检查 Tier-1 记忆预算与失效软链接
```bash
python3 skills/memory-and-diff-guard/scripts/memory_budget_check.py MEMORY.md CLAUDE.md ./skills
```

### 2. 运行 15 文件 / 500 行改动半径熔断检查
```bash
bash skills/memory-and-diff-guard/scripts/diff_fuse_check.sh --max-files 15 --max-lines 500
```

### 3. 生成单文件离线视觉对比审核报告
```bash
# 对比两个 URL（桌面端 1440x900 + 移动端 390x844，默认拦截统计分析脚本）
node skills/visual-diff-review/scripts/visual_diff_review.mjs \
  --before "http://127.0.0.1:4100" \
  --after "http://127.0.0.1:4101" \
  --routes "/,/pricing" \
  --out "/tmp/visual-diff-review.html"

# 或直接对比本地 PNG 图片，零浏览器依赖
node skills/visual-diff-review/scripts/visual_diff_review.mjs \
  --before-img "/tmp/before.png" \
  --after-img "/tmp/after.png" \
  --out "/tmp/visual-diff-pair.html"
```

### 接入任意 Agent 配置
将 [`templates/AGENT_GUARDRAILS.md`](./templates/AGENT_GUARDRAILS.md) 复制到你的 `CLAUDE.md`、`AGENTS.md` 或 `.cursorrules` 中，并将 `skills/` 复制到对应 Agent 的 skills 目录即可。

---

## 仓库目录结构

```text
agent-guardrails-kit/
├── LICENSE
├── README.md
├── README.zh-CN.md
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

## 开源协议

MIT License — Copyright (c) 2026 keokeo。详见 [`LICENSE`](./LICENSE)。
