#!/usr/bin/env bash
# @name        nest-checkpoint
# @description Create/list/diff/restore pre-dispatch restore points. Never writes the worktree or index except on an explicit confirmed restore.
# @target      local
# @args        json
set -Eeuo pipefail

# Reversibility is the safety net for Option A (bypass + checkpoint + trace):
# a checkpoint is a full snapshot of version-controllable worktree content,
# stored as git objects under refs/nest-checkpoints/<id>.
#
# Deliberate boundaries (documented because they are load-bearing, not incidental):
#  - Snapshot = tracked modifications + untracked non-ignored files, built through a
#    TEMP index (GIT_INDEX_FILE), so the real index and worktree are never written.
#  - Ignored files (config.env, data/) are NOT captured: writing config.env into git
#    objects would embed secrets in .git. They are hash-recorded instead, so a change
#    is *reported* by `diff` even though it cannot be reverted.
#  - The staged/unstaged split is NOT preserved. Restore rebuilds file content and
#    leaves the index alone. Correct while the index is clean; `create` reports when
#    it is not.

ARGS=$(cat || true); [ -z "$ARGS" ] && ARGS="{}"
ACTION=$(echo "$ARGS" | jq -r '.action // "create"')
REPO=$(echo "$ARGS" | jq -r '.repo // "/opt/nest"')
PRESET=$(echo "$ARGS" | jq -r '.preset // empty')
REF_NS="refs/nest-checkpoints"

cd "$REPO" 2>/dev/null || { echo "repo not found: $REPO" >&2; exit 1; }
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || { echo "not a git repo: $REPO" >&2; exit 1; }
cd "$(git rev-parse --show-toplevel)"
git rev-parse --verify -q HEAD >/dev/null || { echo "HEAD unborn: commit something first" >&2; exit 1; }

# Default the preset next to this script, so the sensitive-path list travels with the flavor.
if [ -z "$PRESET" ]; then PRESET="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/preset.json"; fi

TMPD=$(mktemp -d); trap 'rm -rf "$TMPD"' EXIT

# Snapshot the worktree into a tree object using a throwaway index. Stdout: tree SHA.
snapshot_tree() {
  local idx="$TMPD/idx.$$.$RANDOM"
  GIT_INDEX_FILE="$idx" git read-tree HEAD
  GIT_INDEX_FILE="$idx" git add -A
  GIT_INDEX_FILE="$idx" git write-tree
  rm -f "$idx"
}

# Sensitive patterns from preset.json (substring match against paths).
sensitive_patterns() {
  [ -f "$PRESET" ] || return 0
  jq -r '.helper.sensitivePaths // [] | .[]' "$PRESET" 2>/dev/null || true
}

# Concrete files matching a sensitive pattern: every non-ignored path, plus any literal
# sensitive path that exists (config.env is ignored but must still be seen).
sensitive_files() {
  local pats; pats=$(sensitive_patterns)
  [ -z "$pats" ] && return 0
  {
    { git ls-files; git ls-files --others --exclude-standard; } | while IFS= read -r f; do
      while IFS= read -r p; do
        [ -n "$p" ] && case "$f" in *"$p"*) echo "$f"; break ;; esac
      done <<< "$pats"
    done
    while IFS= read -r p; do
      [ -n "$p" ] && [ -f "$p" ] && echo "$p"
    done <<< "$pats"
  } | sort -u
}

# JSON object {path: sha256}. Consumed by `diff` to catch ignored sensitive files,
# which can never show up in a tree diff.
sensitive_hashes() {
  local out="{}" f h
  while IFS= read -r f; do
    [ -z "$f" ] && continue
    h=$(sha256sum "$f" 2>/dev/null | cut -d' ' -f1) || continue
    out=$(echo "$out" | jq --arg k "$f" --arg v "$h" '.[$k] = $v')
  done < <(sensitive_files)
  echo "$out"
}

ref_of() { git rev-parse --verify -q "$REF_NS/$1" 2>/dev/null; }

# Paths move as NUL-delimited data and must NEVER pass through a shell variable:
# git quotes non-ASCII paths (core.quotePath) in newline-delimited output, and bash
# silently strips NUL from $(...). Either corruption makes restore *report* deletions
# it did not perform. So -z output is written to a file and read back from that file.
# --no-renames keeps --name-status a flat status/path pair.
diff_paths_z() { # <filter> <treeA> <treeB> <outfile>
  git diff-tree -r -z --no-renames --diff-filter="$1" --name-only "$2" "$3" > "$4" || true
}
z_to_json() { # <file-of-NUL-delimited-paths>
  jq -Rs 'split("\u0000") | map(select(length > 0))' < "$1"
}

case "$ACTION" in
  create)
    LABEL=$(echo "$ARGS" | jq -r '.label // "pre-dispatch"')
    TREE=$(snapshot_tree)
    # Same second + identical tree collided, silently overwriting the earlier ref and
    # its label. Suffix until free so every create yields a distinct checkpoint.
    BASE="$(date -u +%Y%m%dT%H%M%SZ)-$(echo "$TREE" | cut -c1-7)"
    ID="$BASE"; n=2
    while git rev-parse --verify -q "$REF_NS/$ID" >/dev/null 2>&1; do ID="$BASE-$n"; n=$((n + 1)); done
    STAGED=$(git diff --cached --name-only | wc -l)
    META=$(jq -nc --arg label "$LABEL" --arg tree "$TREE" --arg head "$(git rev-parse HEAD)" \
                  --argjson staged "$STAGED" --argjson sens "$(sensitive_hashes)" \
                  '{label: $label, tree: $tree, head: $head, stagedAtCreate: $staged, sensitive: $sens}')
    COMMIT=$(printf 'nest-checkpoint %s\n\n%s\n' "$ID" "$META" |
      GIT_AUTHOR_NAME=nest-checkpoint GIT_AUTHOR_EMAIL=nest-checkpoint@local \
      GIT_COMMITTER_NAME=nest-checkpoint GIT_COMMITTER_EMAIL=nest-checkpoint@local \
      git commit-tree "$TREE" -p HEAD)
    git update-ref "$REF_NS/$ID" "$COMMIT"
    jq -n --arg id "$ID" --arg ref "$REF_NS/$ID" --arg commit "$COMMIT" --arg tree "$TREE" \
          --argjson staged "$STAGED" \
          --argjson files "$(git ls-tree -r --name-only "$TREE" | wc -l)" '
      {created: {id: $id, ref: $ref, commit: $commit, tree: $tree, filesCaptured: $files},
       indexClean: ($staged == 0),
       warning: (if $staged > 0 then "Index has staged changes; restore rebuilds content only and will not re-stage them." else null end)}'
    ;;

  list)
    git for-each-ref --sort=-refname --format='%(refname:lstrip=2)|%(objectname)' "$REF_NS" |
    while IFS='|' read -r id commit; do
      [ -z "$id" ] && continue
      jq -nc --arg id "$id" --arg commit "$commit" \
             --argjson meta "$(git log -1 --format=%b "$commit" | jq -c '.' 2>/dev/null || echo '{}')" \
             '{id: $id, commit: $commit, label: ($meta.label // null), head: ($meta.head // null)}'
    done | jq -s '{checkpoints: .}'
    ;;

  diff)
    ID=$(echo "$ARGS" | jq -r '.id // empty')
    [ -z "$ID" ] && { echo "diff requires .id" >&2; exit 1; }
    COMMIT=$(ref_of "$ID") || true
    [ -z "${COMMIT:-}" ] && { echo "no such checkpoint: $ID" >&2; exit 1; }
    META=$(git log -1 --format=%b "$COMMIT" | jq -c '.' 2>/dev/null || echo '{}')
    CUR=$(snapshot_tree)
    git diff-tree -r -z --no-renames --name-status "$COMMIT^{tree}" "$CUR" > "$TMPD/changed.z" || true
    CHANGED_JSON=$(jq -Rs 'split("\u0000") | map(select(length > 0)) | . as $a
      | [range(0; ($a | length); 2) | {status: $a[.], path: $a[. + 1]}]' < "$TMPD/changed.z")
    NOW=$(sensitive_hashes)
    jq -n --argjson c "$CHANGED_JSON" --argjson was "$(echo "$META" | jq '.sensitive // {}')" \
          --argjson now "$NOW" --arg id "$ID" '
      {
        checkpoint: $id,
        changedSinceCheckpoint: $c,
        sensitiveTouched: (
          ( ($was | keys) + ($now | keys) | unique )
          | map(. as $p | {
              path: $p,
              change: (if ($was[$p] // null) == ($now[$p] // null) then "unchanged"
                       elif ($was[$p] // null) == null then "created"
                       elif ($now[$p] // null) == null then "deleted"
                       else "modified" end),
              revertible: (($c | map(.path) | index($p)) != null)
            })
          | map(select(.change != "unchanged"))
        )
      }'
    ;;

  restore)
    ID=$(echo "$ARGS" | jq -r '.id // empty')
    CONFIRM=$(echo "$ARGS" | jq -r '.confirm // false')
    [ -z "$ID" ] && { echo "restore requires .id" >&2; exit 1; }
    COMMIT=$(ref_of "$ID") || true
    [ -z "${COMMIT:-}" ] && { echo "no such checkpoint: $ID" >&2; exit 1; }
    TREE="$COMMIT^{tree}"
    CUR=$(snapshot_tree)
    # Present now, absent at checkpoint => created since => must be removed.
    diff_paths_z A  "$TREE" "$CUR" "$TMPD/extra.z"
    diff_paths_z DM "$TREE" "$CUR" "$TMPD/touch.z"

    if [ "$CONFIRM" != "true" ]; then
      jq -n --arg id "$ID" --argjson extra "$(z_to_json "$TMPD/extra.z")" \
            --argjson touch "$(z_to_json "$TMPD/touch.z")" '
        {dryRun: true, checkpoint: $id,
         wouldRestore: $touch, wouldDelete: $extra,
         note: "Ignored files (config.env, data/) are not captured and will NOT be reverted.",
         confirmWith: "add \"confirm\": true"}'
      exit 0
    fi

    idx="$TMPD/restore-idx"
    GIT_INDEX_FILE="$idx" git read-tree "$TREE"
    GIT_INDEX_FILE="$idx" git checkout-index -a -f
    # NUL-delimited straight from the file; never through a variable.
    mapfile -d '' -t EXTRA < "$TMPD/extra.z"
    for f in "${EXTRA[@]}"; do [ -n "$f" ] && rm -f -- "$f"; done

    jq -n --arg id "$ID" --argjson restored "$(z_to_json "$TMPD/touch.z")" \
          --argjson deleted "$(z_to_json "$TMPD/extra.z")" '
      {restored: {checkpoint: $id, filesRestored: $restored, filesDeleted: $deleted},
       note: "Index untouched; ignored files not reverted."}'
    ;;

  *)
    echo "action must be create|list|diff|restore" >&2; exit 1
    ;;
esac
