#!/usr/bin/env bash
#
# Single-Task Blast-Radius Circuit Breaker (diff_fuse_check.sh)
#
# Enforces hard caps on touched source files (default: 15) and changed lines
# (default: 500) while excluding lockfiles and generated snapshots.
#
# Exit codes:
#   0 - PASS (within budget)
#   2 - FUSE TRIPPED (exceeds file or line limit; pause for human approval)
#   1 - Invocation / git error

set -euo pipefail

MAX_FILES=15
MAX_LINES=500
BASE_REF=""
STAGED_ONLY=0
INCLUDE_UNTRACKED=1
JSON_OUT=0

usage() {
  cat <<'EOF'
Usage: diff_fuse_check.sh [options]

Options:
  --max-files <N>         Maximum touched source files allowed (default: 15)
  --max-lines <N>         Maximum insertions + deletions allowed (default: 500)
  --base <git-ref>        Compare changes against a specific git ref (default: HEAD)
  --staged                Inspect only staged changes (disables untracked scan)
  --include-untracked     Include untracked non-ignored files (default: on)
  --no-include-untracked  Exclude untracked files from count
  --json                  Print machine-readable JSON summary
  -h, --help              Show this help message

Automatically excluded from counts:
  package-lock.json, pnpm-lock.yaml, yarn.lock, bun.lock, bun.lockb,
  Cargo.lock, uv.lock, poetry.lock, Gemfile.lock, composer.lock, go.sum,
  *.snap, *.lock
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --max-files)
      MAX_FILES="${2:-}"
      shift 2
      ;;
    --max-lines)
      MAX_LINES="${2:-}"
      shift 2
      ;;
    --base)
      BASE_REF="${2:-}"
      shift 2
      ;;
    --staged)
      STAGED_ONLY=1
      INCLUDE_UNTRACKED=0
      shift
      ;;
    --include-untracked)
      INCLUDE_UNTRACKED=1
      shift
      ;;
    --no-include-untracked)
      INCLUDE_UNTRACKED=0
      shift
      ;;
    --json)
      JSON_OUT=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if ! [[ "$MAX_FILES" =~ ^[0-9]+$ ]] || ! [[ "$MAX_LINES" =~ ^[0-9]+$ ]]; then
  echo "Error: --max-files and --max-lines must be non-negative integers." >&2
  exit 1
fi

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "Error: current directory is not inside a git repository." >&2
  exit 1
fi

if [[ -n "$BASE_REF" ]]; then
  if ! git rev-parse --verify "${BASE_REF}^{commit}" >/dev/null 2>&1; then
    echo "Error: invalid git ref for --base: '${BASE_REF}'" >&2
    exit 1
  fi
fi

is_excluded_path() {
  local filepath="$1"
  local base
  base="$(basename "$filepath")"
  case "$base" in
    package-lock.json|pnpm-lock.yaml|yarn.lock|bun.lock|bun.lockb|Cargo.lock|uv.lock|poetry.lock|Gemfile.lock|composer.lock|go.sum)
      return 0
      ;;
    *.snap|*.lock)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

json_escape() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\t'/\\t}"
  s="${s//$'\r'/\\r}"
  s="${s//$'\n'/\\n}"
  printf '%s' "$s"
}

# Empty tree SHA for unborn HEAD repos
EMPTY_TREE="4b825dc642cb6eb9a060e54bf8d69288fbee4904"
HAS_HEAD=1
if ! git rev-parse --verify HEAD >/dev/null 2>&1; then
  HAS_HEAD=0
fi

DIFF_ARGS=()
STAT_ARGS=()
if [[ "$STAGED_ONLY" -eq 1 ]]; then
  if [[ -n "$BASE_REF" ]]; then
    DIFF_ARGS=(diff --cached --numstat -z "$BASE_REF")
    STAT_ARGS=(diff --cached --stat "$BASE_REF")
  elif [[ "$HAS_HEAD" -eq 1 ]]; then
    DIFF_ARGS=(diff --cached --numstat -z HEAD)
    STAT_ARGS=(diff --cached --stat HEAD)
  else
    DIFF_ARGS=(diff --cached --numstat -z "$EMPTY_TREE")
    STAT_ARGS=(diff --cached --stat "$EMPTY_TREE")
  fi
else
  if [[ -n "$BASE_REF" ]]; then
    DIFF_ARGS=(diff --numstat -z "$BASE_REF")
    STAT_ARGS=(diff --stat "$BASE_REF")
  elif [[ "$HAS_HEAD" -eq 1 ]]; then
    DIFF_ARGS=(diff --numstat -z HEAD)
    STAT_ARGS=(diff --stat HEAD)
  else
    DIFF_ARGS=(diff --cached --numstat -z "$EMPTY_TREE")
    STAT_ARGS=(diff --cached --stat "$EMPTY_TREE")
  fi
fi

TMP_DIFF="$(mktemp)"
TMP_UNTRACKED="$(mktemp)"
cleanup_tmp() {
  rm -f "$TMP_DIFF" "$TMP_UNTRACKED"
}
trap cleanup_tmp EXIT

if ! git -c core.quotepath=false "${DIFF_ARGS[@]}" > "$TMP_DIFF"; then
  echo "Error: git diff failed." >&2
  exit 1
fi

FILE_COUNT=0
LINE_COUNT=0
EXCLUDED_COUNT=0
CHANGED_FILES=()
UNTRACKED_REPORT=()

while IFS= read -r -d '' rec; do
  [[ -z "${rec:-}" ]] && continue
  added="${rec%%$'\t'*}"
  rest="${rec#*$'\t'}"
  deleted="${rest%%$'\t'*}"
  filepath="${rest#*$'\t'}"

  # Under `git diff --numstat -z`, renames emit an empty 3rd field followed by
  # two NUL-terminated paths: old_path and new_path.
  if [[ -z "$filepath" ]]; then
    IFS= read -r -d '' _old_path || break
    IFS= read -r -d '' filepath || break
  fi
  [[ -z "${filepath:-}" ]] && continue

  if is_excluded_path "$filepath"; then
    EXCLUDED_COUNT=$((EXCLUDED_COUNT + 1))
    continue
  fi
  FILE_COUNT=$((FILE_COUNT + 1))
  CHANGED_FILES+=("$filepath")
  if [[ "$added" =~ ^[0-9]+$ ]]; then
    LINE_COUNT=$((LINE_COUNT + added))
  fi
  if [[ "$deleted" =~ ^[0-9]+$ ]]; then
    LINE_COUNT=$((LINE_COUNT + deleted))
  fi
done < "$TMP_DIFF"

if [[ "$INCLUDE_UNTRACKED" -eq 1 ]]; then
  REPO_ROOT="$(git rev-parse --show-toplevel)"
  if ! git -c core.quotepath=false ls-files --others --exclude-standard -z > "$TMP_UNTRACKED"; then
    echo "Error: git ls-files failed." >&2
    exit 1
  fi
  while IFS= read -r -d '' ufile; do
    [[ -z "${ufile:-}" ]] && continue
    if is_excluded_path "$ufile"; then
      EXCLUDED_COUNT=$((EXCLUDED_COUNT + 1))
      continue
    fi
    full_ufile="${REPO_ROOT}/${ufile}"
    [[ -f "$full_ufile" ]] || continue
    FILE_COUNT=$((FILE_COUNT + 1))
    CHANGED_FILES+=("$ufile")
    ulines=0
    if [[ -s "$full_ufile" ]]; then
      if grep -Iq . "$full_ufile" 2>/dev/null; then
        ulines="$(wc -l < "$full_ufile" | tr -d ' ')"
        # If file has non-empty last line without trailing newline, count it too
        last_char="$(tail -c 1 "$full_ufile" | wc -l | tr -d ' ')"
        if [[ "$last_char" -eq 0 ]]; then
          ulines=$((ulines + 1))
        fi
      fi
    fi
    LINE_COUNT=$((LINE_COUNT + ulines))
    UNTRACKED_REPORT+=(" ${ufile} (untracked, +${ulines} lines)")
  done < "$TMP_UNTRACKED"
fi

TRIPPED=0
REASONS=()
if [[ "$FILE_COUNT" -gt "$MAX_FILES" ]]; then
  TRIPPED=1
  REASONS+=("files ${FILE_COUNT} > ${MAX_FILES}")
fi
if [[ "$LINE_COUNT" -gt "$MAX_LINES" ]]; then
  TRIPPED=1
  REASONS+=("lines ${LINE_COUNT} > ${MAX_LINES}")
fi

if [[ "$JSON_OUT" -eq 1 ]]; then
  status_str="PASS"
  if [[ "$TRIPPED" -eq 1 ]]; then
    status_str="FUSE_TRIPPED"
  fi
  printf '{\n'
  printf '  "status": "%s",\n' "$status_str"
  printf '  "files": %d,\n' "$FILE_COUNT"
  printf '  "max_files": %d,\n' "$MAX_FILES"
  printf '  "lines": %d,\n' "$LINE_COUNT"
  printf '  "max_lines": %d,\n' "$MAX_LINES"
  printf '  "excluded_files": %d,\n' "$EXCLUDED_COUNT"
  printf '  "changed_files": ['
  if [[ "$FILE_COUNT" -gt 0 ]]; then
    idx=0
    for cf in "${CHANGED_FILES[@]}"; do
      if [[ "$idx" -gt 0 ]]; then printf ', '; fi
      printf '"%s"' "$(json_escape "$cf")"
      idx=$((idx + 1))
    done
  fi
  printf ']\n}\n'
  if [[ "$TRIPPED" -eq 1 ]]; then
    exit 2
  fi
  exit 0
fi

if [[ "$TRIPPED" -eq 1 ]]; then
  echo "================================================================"
  echo "FUSE TRIPPED: Blast-radius limit exceeded (${REASONS[*]})"
  echo "  Touched source files : ${FILE_COUNT} / ${MAX_FILES}"
  echo "  Changed source lines : ${LINE_COUNT} / ${MAX_LINES}"
  echo "  Excluded lock/snaps  : ${EXCLUDED_COUNT}"
  echo "================================================================"
  echo ""
  echo "git diff --stat:"
  git -c core.quotepath=false "${STAT_ARGS[@]}" || true
  if [[ "${#UNTRACKED_REPORT[@]:-0}" -gt 0 ]]; then
    echo ""
    echo "Untracked source files:"
    for line in "${UNTRACKED_REPORT[@]}"; do
      echo "$line"
    done
  fi
  echo ""
  echo "ACTION REQUIRED: Pause editing now and request human approval before expanding scope or splitting into smaller commits."
  exit 2
fi

echo "PASS (files: ${FILE_COUNT}/${MAX_FILES}, lines: ${LINE_COUNT}/${MAX_LINES}, excluded: ${EXCLUDED_COUNT})"
exit 0
