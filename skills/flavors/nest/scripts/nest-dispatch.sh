#!/usr/bin/env bash
# @name        nest-dispatch
# @description Level 2 dispatch: checkpoint -> headless helper (permissionMode from preset) -> verify -> trace
# @target      local
# @args        json
set -Eeuo pipefail

# Option A = bypass + checkpoint + trace. This script IS the consumer of that model.
# The permission flag lives here rather than in a SKILL.md code block because a
# markdown template is only applied if the model copies it correctly -- that is how
# `allowedTools` came to be decorative in the first place. Every preset field this
# reads is acted on; nothing here is advisory.
#
# Input:  {"task": "...", "repo": "/opt/nest", "dryRun": true, "label": "..."}
# Output: JSON trace {checkpoint, restore, argv, exitCode, verify, changed, sensitiveTouched}

ARGS=$(cat || true); [ -z "$ARGS" ] && ARGS="{}"
TASK=$(echo "$ARGS" | jq -r '.task // empty')
REPO=$(echo "$ARGS" | jq -r '.repo // "/opt/nest"')
DRYRUN=$(echo "$ARGS" | jq -r '.dryRun // false')
LABEL=$(echo "$ARGS" | jq -r '.label // "level2-dispatch"')
PRESET=$(echo "$ARGS" | jq -r '.preset // empty')

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[ -z "$PRESET" ] && PRESET="$HERE/../preset.json"
[ -z "$TASK" ] && { echo "dispatch requires .task" >&2; exit 1; }
[ -f "$PRESET" ] || { echo "preset not found: $PRESET" >&2; exit 1; }

# --- permissionMode: the decision, made executable -------------------------------
# Fail closed: an unrecognised mode is an error, never a silent fallback to bypass.
MODE=$(jq -r '.helper.permissionMode // empty' "$PRESET")
case "$MODE" in
  bypass) PERM_FLAG="--dangerously-skip-permissions" ;;
  prompt) PERM_FLAG="" ;;  # attended only; a headless run will stall or auto-deny
  "")     echo "preset.helper.permissionMode is required (bypass|prompt)" >&2; exit 1 ;;
  *)      echo "unknown permissionMode: $MODE (expected bypass|prompt)" >&2; exit 1 ;;
esac

engine_cmd() { # <engine-name> -> command name, or exit 1 on an unknown engine
  case "$1" in
    claude-code) echo "claude" ;;
    codex)       echo "codex" ;;
    *)           echo "unknown engine: $1" >&2; return 1 ;;
  esac
}

# engine + fallbackEngine are both consumed: if the primary engine is not on PATH we
# fall back rather than dying, and the trace records which engine actually ran.
# NEST_ENGINE_CMD overrides everything (used to exercise dispatch with a fake engine).
ENGINE=$(jq -r '.helper.engine // "claude-code"' "$PRESET")
FALLBACK=$(jq -r '.helper.fallbackEngine // empty' "$PRESET")
CMD=$(engine_cmd "$ENGINE")
ENGINE_USED="$ENGINE"
if [ -n "${NEST_ENGINE_CMD:-}" ]; then
  CMD="$NEST_ENGINE_CMD"; ENGINE_USED="override"
elif ! command -v "$CMD" >/dev/null 2>&1; then
  if [ -n "$FALLBACK" ] && FB_CMD=$(engine_cmd "$FALLBACK") && command -v "$FB_CMD" >/dev/null 2>&1; then
    CMD="$FB_CMD"; ENGINE_USED="$FALLBACK (primary '$ENGINE' not on PATH)"
  else
    echo "engine '$ENGINE' not on PATH and no usable fallbackEngine" >&2; exit 1
  fi
fi
MODEL=$(jq -r '.helper.model // "default"' "$PRESET")

CKPT="$HERE/nest-checkpoint.sh"
NOTE="$HERE/nest-note.sh"

# --- ledger context into the prompt (Level 2 rule 1) -----------------------------
LEDGER_CTX=$(echo '{"action":"read"}' | bash "$NOTE" 2>/dev/null || echo '{}')
PROMPT="$TASK

Ledger context (domain memory -- recorded quirks and recent actions):
$LEDGER_CTX

House rules: follow existing ADRs; keep route files under the 200-line soft cap;
scripts follow the scripts/tasks JSON contract. Record what changed as a ledger
note via scripts/nest-note.sh -- do NOT append to WORKLIST.md, which is frozen."

# --- checkpoint BEFORE dispatch (reversibility is the safety net) -----------------
CK_JSON=$(echo "{\"action\":\"create\",\"repo\":\"$REPO\",\"preset\":\"$PRESET\",\"label\":\"$LABEL\"}" | bash "$CKPT")
CK_ID=$(echo "$CK_JSON" | jq -r '.created.id')
# Written as an if: `[ a ] || [ b ] && { ...; }` parses as (a||b)&&c and returns 1 on
# the happy path, which set -e turns into a spurious exit.
if [ -z "$CK_ID" ] || [ "$CK_ID" = "null" ]; then
  echo "checkpoint failed; refusing to dispatch" >&2; exit 1
fi

ARGV=("$CMD" -p "$PROMPT")
if [ -n "$PERM_FLAG" ]; then ARGV+=("$PERM_FLAG"); fi
if [ "$MODEL" != "default" ]; then ARGV+=(--model "$MODEL"); fi

argv_json() { printf '%s\0' "${ARGV[@]}" | jq -Rs 'split("\u0000") | map(select(length > 0))'; }

if [ "$DRYRUN" = "true" ]; then
  jq -n --arg ck "$CK_ID" --arg mode "$MODE" --arg flag "$PERM_FLAG" --arg eng "$ENGINE_USED" \
        --argjson argv "$(argv_json)" '
    {dryRun: true, checkpoint: $ck, permissionMode: $mode, permissionFlag: $flag, engineUsed: $eng, argv: $argv,
     note: "No helper was run. Checkpoint was still created."}'
  exit 0
fi

# --- run the helper --------------------------------------------------------------
set +e
(cd "$REPO" && "${ARGV[@]}")
RC=$?
set -e

# --- verify gate (fail-closed, from preset) --------------------------------------
VERIFY=$(jq -r '.helper.verify // empty' "$PRESET")
VRC="skipped"
if [ -n "$VERIFY" ]; then
  set +e
  (cd "$REPO" && bash -c "$VERIFY") >/dev/null 2>&1
  VRC=$?
  set -e
fi

# --- trace: what actually changed, incl. sensitive paths -------------------------
DIFF_JSON=$(echo "{\"action\":\"diff\",\"repo\":\"$REPO\",\"preset\":\"$PRESET\",\"id\":\"$CK_ID\"}" | bash "$CKPT")
CHANGED_N=$(echo "$DIFF_JSON" | jq '.changedSinceCheckpoint | length')
SENS=$(echo "$DIFF_JSON" | jq -c '.sensitiveTouched')
SENS_N=$(echo "$SENS" | jq 'length')

# Durable trace -> the domain ledger (WORKLIST.md is frozen; Linear holds task state).
NOTE_TEXT="dispatch $CK_ID ($LABEL): rc=$RC verify=$VRC changed=$CHANGED_N sensitiveTouched=$SENS"
echo "{\"action\":\"add\",\"kind\":\"action\",\"text\":$(jq -Rn --arg t "$NOTE_TEXT" '$t')}" | bash "$NOTE" >/dev/null

jq -n --arg ck "$CK_ID" --arg mode "$MODE" --argjson rc "$RC" --arg vrc "$VRC" --arg eng "$ENGINE_USED" \
      --argjson diff "$DIFF_JSON" --argjson sens_n "$SENS_N" '
  {checkpoint: $ck,
   permissionMode: $mode,
   engineUsed: $eng,
   exitCode: $rc,
   verify: $vrc,
   changedSinceCheckpoint: $diff.changedSinceCheckpoint,
   sensitiveTouched: $diff.sensitiveTouched,
   humanReview: ($sens_n > 0),
   restore: ("echo {\"action\":\"restore\",\"id\":\"" + $ck + "\",\"confirm\":true} | nest-checkpoint.sh"),
   tracedTo: "data/flavors/nest/state.json"}'
