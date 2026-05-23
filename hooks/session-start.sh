#!/bin/sh
# session-start.sh — Claude Code SessionStart hook
#
# Called by Claude Code at session start. Reads session metadata from stdin
# and caches it for later use by session-end.sh.
#
# Stdin JSON: {"session_id": "abc123", "model": "claude-opus-4-6"}
#
# Caches to: ~/.session-capture/cache/{session_id}.start
#
# Config file: ~/.session-capture/config
#   SC_ENDPOINT="https://capture.example.com"
#   SC_CLIENT_ID="your-cf-access-client-id"
#   SC_CLIENT_SECRET="your-cf-access-client-secret"
#
# Exit code is ALWAYS 0 — a broken hook must never interfere with Claude Code.

SC_BASE_DIR="$HOME/.session-capture"
SC_CONFIG="$SC_BASE_DIR/config"
SC_CACHE_DIR="$SC_BASE_DIR/cache"

main() {
  # Source config (optional for session-start, but ensures dirs exist)
  if [ -r "$SC_CONFIG" ]; then
    # shellcheck disable=SC1090
    . "$SC_CONFIG"
  else
    echo "session-start: config not found at $SC_CONFIG" >&2
  fi

  # Ensure directory structure
  mkdir -p "$SC_CACHE_DIR" 2>/dev/null || {
    echo "session-start: cannot create $SC_CACHE_DIR" >&2
    return 0
  }

  # Read stdin (may be empty or malformed)
  INPUT="$(cat 2>/dev/null)" || true
  INPUT="${INPUT:-}"

  # Extract session_id: find "session_id":"<value>"
  SESSION_ID="$(printf '%s' "$INPUT" | sed -n 's/.*"session_id" *: *"\([^"]*\)".*/\1/p')"
  if [ -z "$SESSION_ID" ]; then
    echo "session-start: no session_id in stdin" >&2
    return 0
  fi
  # Sanitize for safe use in file paths
  SESSION_ID="$(printf '%s' "$SESSION_ID" | tr -cd 'a-zA-Z0-9_-')"

  # Extract model and escape for JSON safety
  MODEL="$(printf '%s' "$INPUT" | sed -n 's/.*"model" *: *"\([^"]*\)".*/\1/p')"
  MODEL="$(printf '%s' "$MODEL" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')"

  # Capture timestamp
  TIMESTAMP="$(date -u +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || echo "")"

  # Write cache file
  CACHE_FILE="$SC_CACHE_DIR/${SESSION_ID}.start"
  printf '{"model":"%s","session_id":"%s","timestamp":"%s"}\n' \
    "$MODEL" "$SESSION_ID" "$TIMESTAMP" > "$CACHE_FILE" 2>/dev/null || {
    echo "session-start: cannot write $CACHE_FILE" >&2
    return 0
  }
}

# Wrap so any unexpected error still exits 0; stdout must be silent
main "$@" >/dev/null || true
exit 0
