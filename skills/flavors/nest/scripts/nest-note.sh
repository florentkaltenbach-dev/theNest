#!/usr/bin/env bash
# @name        nest-note
# @description Read/append the nest flavor state ledger (quirks, actions)
# @target      local
# @args        json
set -Eeuo pipefail

# NEST_LEDGER override exists so the dispatcher can be exercised against a scratch
# repo without writing the real domain ledger.
LEDGER="${NEST_LEDGER:-/opt/nest/data/flavors/nest/state.json}"
mkdir -p "$(dirname "$LEDGER")"
[ -f "$LEDGER" ] || echo '{"quirks":[],"actions":[]}' > "$LEDGER"

ARGS=$(cat || true); [ -z "$ARGS" ] && ARGS="{}"
ACTION=$(echo "$ARGS" | jq -r '.action // "read"')

case "$ACTION" in
  read)
    # Full quirks (always relevant), last 10 actions (recency window)
    jq --arg ts "$(date -Iseconds)" \
      '{generatedAt: $ts, quirks: .quirks, recentActions: (.actions | sort_by(.at) | reverse | .[0:10])}' \
      "$LEDGER"
    ;;
  add)
    KIND=$(echo "$ARGS" | jq -r '.kind // "action"')   # quirk | action
    TEXT=$(echo "$ARGS" | jq -r '.text // empty')
    if [ -z "$TEXT" ]; then echo "add requires .text" >&2; exit 1; fi
    case "$KIND" in quirk|action) ;; *) echo "kind must be quirk|action" >&2; exit 1 ;; esac
    KEY="${KIND}s"
    TMP=$(mktemp)
    jq --arg ts "$(date -Iseconds)" --arg t "$TEXT" --arg k "$KEY" \
      '.[$k] += [{at: $ts, text: $t}]' "$LEDGER" > "$TMP" && mv "$TMP" "$LEDGER"
    jq -n --arg k "$KIND" --arg t "$TEXT" '{added: {kind: $k, text: $t}}'
    ;;
  *)
    echo "action must be read|add" >&2; exit 1
    ;;
esac
