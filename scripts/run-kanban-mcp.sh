#!/usr/bin/env bash
# scripts/run-kanban-mcp.sh
#
# Wrapper for the Nest kanban stdio MCP server (scripts/kanban-mcp-server.mjs).
# Sources NEST_KANBAN_TOKEN (and optionally NEST_HUB_URL) from /opt/nest/config.env
# when present; environment values already set take precedence via the second
# guard below. NEST_HUB_URL defaults to https://nest.kaltenbach.dev (the Caddy
# vhost fronting the hub).
#
# Stdio MCP protocol uses stdin/stdout — this script MUST NOT write to stdout.
# Diagnostics go to stderr only. `exec` replaces the shell so the child
# inherits stdio cleanly.

set -eu

CONFIG_ENV="/opt/nest/config.env"

# Keep any values the caller already exported (env wins over config.env).
CALLER_TOKEN="${NEST_KANBAN_TOKEN:-}"
CALLER_HUB_URL="${NEST_HUB_URL:-}"

if [ -r "$CONFIG_ENV" ]; then
  # shellcheck disable=SC1090
  set -a; . "$CONFIG_ENV"; set +a
fi

[ -n "$CALLER_TOKEN" ] && NEST_KANBAN_TOKEN="$CALLER_TOKEN"
[ -n "$CALLER_HUB_URL" ] && NEST_HUB_URL="$CALLER_HUB_URL"

# Token-file indirection keeps the raw token out of MCP client configs.
if [ -z "${NEST_KANBAN_TOKEN:-}" ] && [ -r "${NEST_KANBAN_TOKEN_FILE:-}" ]; then
  NEST_KANBAN_TOKEN="$(cat "$NEST_KANBAN_TOKEN_FILE")"
fi

if [ -z "${NEST_KANBAN_TOKEN:-}" ]; then
  echo "run-kanban-mcp.sh: NEST_KANBAN_TOKEN unset (export it, set NEST_KANBAN_TOKEN_FILE, or add to $CONFIG_ENV)" >&2
  exit 1
fi

export NEST_KANBAN_TOKEN
export NEST_HUB_URL="${NEST_HUB_URL:-https://nest.kaltenbach.dev}"

# Resolve the server next to this script so the pair is copy-portable
# to laptops (no /opt/nest there).
exec node "$(cd "$(dirname "$0")" && pwd)/kanban-mcp-server.mjs"
