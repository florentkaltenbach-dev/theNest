#!/usr/bin/env bash
# @name        nest-context
# @description Repo state of /opt/nest: branch, recent commits, dirty files, WORKLIST head
# @target      local
# @args        json
set -Eeuo pipefail

ARGS=$(cat || true); [ -z "$ARGS" ] && ARGS="{}"
REPO=$(echo "$ARGS" | jq -r '.repo // "/opt/nest"')
COMMITS=$(echo "$ARGS" | jq -r '.commits // 5')
if ! [[ "$COMMITS" =~ ^[0-9]+$ ]]; then COMMITS=5; fi
(( COMMITS > 50 )) && COMMITS=50

cd "$REPO" 2>/dev/null || { echo "repo not found: $REPO" >&2; exit 1; }

BRANCH=$(git rev-parse --abbrev-ref HEAD 2>/dev/null) || { echo "not a git repo: $REPO" >&2; exit 1; }
LOG=$(git log -n "$COMMITS" --format='%h|%ad|%s' --date=short)
DIRTY=$(git status --porcelain)

WORKLIST_HEAD=""
if [ -f WORKLIST.md ]; then
  # First 3 dated bullet entries = most recent molt notes
  WORKLIST_HEAD=$(grep -m 3 '^- 20' WORKLIST.md || true)
fi

jq -n --arg ts "$(date -Iseconds)" --arg repo "$REPO" --arg branch "$BRANCH" \
      --arg log "$LOG" --arg dirty "$DIRTY" --arg wl "$WORKLIST_HEAD" '
  {
    generatedAt: $ts,
    repo: $repo,
    branch: $branch,
    commits: ($log | split("\n") | map(select(length > 0) | split("|") | {hash: .[0], date: .[1], subject: (.[2:] | join("|"))})),
    dirtyFiles: ($dirty | split("\n") | map(select(length > 0))),
    clean: ($dirty == ""),
    worklistRecent: ($wl | split("\n") | map(select(length > 0)))
  }'
