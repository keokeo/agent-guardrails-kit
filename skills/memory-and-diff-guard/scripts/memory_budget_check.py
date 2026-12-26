#!/usr/bin/env python3
"""
Memory Budget & Broken Symlink Guard (Zero-Dependency Python 3 Stdlib)

Measures byte budgets of Tier-1 agent memory files (e.g., MEMORY.md, CLAUDE.md)
and recursively detects broken symlinks in scanned directories.

Default thresholds:
  <= 4096 B          : PASS
  4097 .. 4607 B     : PASS (soft buffer)
  4608 .. 6144 B     : WARN
  > 6144 B           : FAIL
  Broken symlinks    : FAIL
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any

TIER1_DEFAULT_FILENAMES = {"MEMORY.md", "CLAUDE.md", "AGENTS.md"}
SKIP_DIR_NAMES = {".git", "node_modules", "__pycache__", ".venv"}


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="memory_budget_check.py",
        description=(
            "Audit Tier-1 agent memory files against byte budgets and scan "
            "directories for broken symlinks."
        ),
        epilog=(
            "Behavior:\n"
            "  - Direct file paths are always measured against the byte budget.\n"
            "  - Directory paths are recursively scanned for broken symlinks AND\n"
            "    checked for Tier-1 memory files (MEMORY.md, CLAUDE.md, AGENTS.md).\n"
            "  - Pass --all-md to measure every *.md file inside directory arguments."
        ),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument(
        "paths",
        nargs="+",
        help="One or more memory files or directories to audit.",
    )
    parser.add_argument(
        "--pass-bytes",
        type=int,
        default=4096,
        help="Target PASS budget in bytes (default: 4096).",
    )
    parser.add_argument(
        "--warn-bytes",
        type=int,
        default=4608,
        help="WARN threshold in bytes (default: 4608).",
    )
    parser.add_argument(
        "--fail-bytes",
        type=int,
        default=6144,
        help="FAIL threshold in bytes (default: 6144; > fail-bytes triggers FAIL).",
    )
    parser.add_argument(
        "--all-md",
        action="store_true",
        help="When given directory paths, measure all *.md files recursively.",
    )
    parser.add_argument(
        "--fail-on-warn",
        action="store_true",
        help="Exit with code 1 if any file is WARN.",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Emit machine-readable JSON summary.",
    )
    return parser.parse_args(argv)


def classify_size(
    size_bytes: int, pass_bytes: int, warn_bytes: int, fail_bytes: int
) -> tuple[str, str]:
    if size_bytes > fail_bytes:
        return "FAIL", f"exceeds hard fail cap ({fail_bytes} B)"
    if size_bytes >= warn_bytes:
        return "WARN", f"at/above warn threshold ({warn_bytes} B)"
    if size_bytes > pass_bytes:
        return "PASS", f"within soft buffer ({pass_bytes + 1}..{warn_bytes - 1} B)"
    return "PASS", "within target budget"


def scan_directory(
    root: Path, all_md: bool
) -> tuple[list[Path], list[dict[str, str]]]:
    md_files: list[Path] = []
    broken_symlinks: list[dict[str, str]] = []

    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        # Detect broken directory symlinks before pruning
        kept_dirs: list[str] = []
        for dname in sorted(dirnames):
            full_d = Path(dirpath) / dname
            if os.path.islink(full_d):
                if not os.path.exists(full_d):
                    broken_symlinks.append(
                        {
                            "path": str(full_d),
                            "target": os.readlink(full_d),
                        }
                    )
                continue
            if dname in SKIP_DIR_NAMES:
                continue
            kept_dirs.append(dname)
        dirnames[:] = kept_dirs

        for fname in sorted(filenames):
            full_f = Path(dirpath) / fname
            if os.path.islink(full_f) and not os.path.exists(full_f):
                broken_symlinks.append(
                    {
                        "path": str(full_f),
                        "target": os.readlink(full_f),
                    }
                )
                continue

            if all_md:
                if fname.lower().endswith(".md"):
                    md_files.append(full_f)
            else:
                if fname in TIER1_DEFAULT_FILENAMES:
                    md_files.append(full_f)

    return md_files, broken_symlinks


def main(argv: list[str]) -> int:
    args = parse_args(argv)

    if not (0 < args.pass_bytes <= args.warn_bytes <= args.fail_bytes):
        sys.stderr.write(
            "Error: thresholds must satisfy 0 < --pass-bytes <= --warn-bytes <= --fail-bytes\n"
        )
        return 2

    files_to_measure: list[Path] = []
    seen_files: set[str] = set()
    broken_symlinks: list[dict[str, str]] = []
    seen_broken: set[str] = set()
    missing_paths: list[str] = []

    def add_file(p: Path) -> None:
        key = str(p.resolve()) if p.exists() else str(p)
        if key not in seen_files:
            seen_files.add(key)
            files_to_measure.append(p)

    def add_broken(item: dict[str, str]) -> None:
        if item["path"] not in seen_broken:
            seen_broken.add(item["path"])
            broken_symlinks.append(item)

    for raw in args.paths:
        p = Path(raw)
        if os.path.islink(p) and not os.path.exists(p):
            add_broken({"path": str(p), "target": os.readlink(p)})
            continue
        if not p.exists():
            missing_paths.append(str(p))
            continue
        if p.is_dir():
            found_files, found_broken = scan_directory(p, all_md=args.all_md)
            for f in found_files:
                add_file(f)
            for b in found_broken:
                add_broken(b)
        else:
            add_file(p)

    results: list[dict[str, Any]] = []
    counts = {"PASS": 0, "WARN": 0, "FAIL": 0}

    for f in files_to_measure:
        size_bytes = f.stat().st_size
        status, note = classify_size(
            size_bytes, args.pass_bytes, args.warn_bytes, args.fail_bytes
        )
        counts[status] += 1
        utilization_pct = round((size_bytes / args.pass_bytes) * 100.0, 1)
        results.append(
            {
                "path": str(f),
                "bytes": size_bytes,
                "status": status,
                "utilization_pct": utilization_pct,
                "delta_from_pass": size_bytes - args.pass_bytes,
                "note": note,
            }
        )

    for mp in missing_paths:
        counts["FAIL"] += 1
        results.append(
            {
                "path": mp,
                "bytes": None,
                "status": "FAIL",
                "utilization_pct": None,
                "delta_from_pass": None,
                "note": "path does not exist",
            }
        )

    overall_fail = counts["FAIL"] > 0 or len(broken_symlinks) > 0
    overall_warn = counts["WARN"] > 0

    if overall_fail:
        overall_status = "FAIL"
    elif overall_warn:
        overall_status = "WARN"
    else:
        overall_status = "PASS"

    payload = {
        "status": overall_status,
        "thresholds": {
            "pass_bytes": args.pass_bytes,
            "warn_bytes": args.warn_bytes,
            "fail_bytes": args.fail_bytes,
        },
        "files": results,
        "broken_symlinks": broken_symlinks,
        "summary": {
            "total_files": len(results),
            "pass": counts["PASS"],
            "warn": counts["WARN"],
            "fail": counts["FAIL"],
            "broken_symlinks": len(broken_symlinks),
        },
    }

    if args.json:
        print(json.dumps(payload, indent=2, ensure_ascii=False))
    else:
        print(
            f"Memory Budget Guard: {overall_status} "
            f"(pass<={args.pass_bytes}B, warn>={args.warn_bytes}B, fail>{args.fail_bytes}B)"
        )
        if results:
            for item in results:
                size_str = f"{item['bytes']} B" if item["bytes"] is not None else "N/A"
                pct_str = (
                    f"{item['utilization_pct']}%"
                    if item["utilization_pct"] is not None
                    else "-"
                )
                print(
                    f"  [{item['status']:4s}] {size_str:>8s} ({pct_str:>6s})  "
                    f"{item['path']}  -- {item['note']}"
                )
        else:
            print("  (no memory markdown files matched in target paths)")

        if broken_symlinks:
            print(f"\nBroken Symlinks Detected ({len(broken_symlinks)}):")
            for b in broken_symlinks:
                print(f"  [FAIL] {b['path']} -> {b['target']} (missing target)")

    if overall_fail:
        return 1
    if args.fail_on_warn and overall_warn:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
