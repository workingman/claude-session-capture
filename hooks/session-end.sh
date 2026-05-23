#!/bin/sh
# session-end.sh — Claude Code SessionEnd hook
#
# Called by Claude Code at session end. Reads session metadata from stdin,
# then POSTs the raw transcript NDJSON as the body with metadata in X-* headers.
#
# Stdin JSON:
#   {
#     "session_id": "abc123",
#     "transcript_path": "/path/to/session.jsonl",
#     "cwd": "/path/to/project",
#     "session_end_source": "prompt_input_exit"
#   }
#
# Config file: ~/.session-capture/config
#   SC_ENDPOINT="https://capture.example.com"
#   SC_CLIENT_ID="your-cf-access-client-id"
#   SC_CLIENT_SECRET="your-cf-access-client-secret"
#
# Exit code is ALWAYS 0 — a broken hook must never interfere with Claude Code.

SC_BASE_DIR="$HOME/.session-capture"
SC_TMP_DIR="${TMPDIR:-/tmp}"
SC_CONFIG="$SC_BASE_DIR/config"
SC_CACHE_DIR="$SC_BASE_DIR/cache"
SC_LEDGER="$SC_BASE_DIR/uploaded.log"

# --- Field Extraction Helpers ---
# Extract a JSON string value by key from a single line of JSON.
# Usage: sc_json_field "key" "json_string"
sc_json_field() {
  printf '%s' "$2" | sed -n 's/.*"'"$1"'" *: *"\([^"]*\)".*/\1/p'
}

main() {
  # Source config
  if [ ! -r "$SC_CONFIG" ]; then
    echo "session-end: config not found at $SC_CONFIG" >&2
    return 0
  fi
  # shellcheck disable=SC1090
  . "$SC_CONFIG"

  # Validate required config variables
  if [ -z "$SC_ENDPOINT" ]; then
    echo "session-end: SC_ENDPOINT not set in config" >&2
    return 0
  fi
  if [ -z "$SC_CLIENT_ID" ]; then
    echo "session-end: SC_CLIENT_ID not set in config" >&2
    return 0
  fi
  if [ -z "$SC_CLIENT_SECRET" ]; then
    echo "session-end: SC_CLIENT_SECRET not set in config" >&2
    return 0
  fi
  if [ -z "$SC_OWNER" ]; then
    echo "session-end: SC_OWNER not set in config" >&2
    return 0
  fi

  # Ensure directory structure
  mkdir -p "$SC_CACHE_DIR" 2>/dev/null || {
    echo "session-end: cannot create $SC_CACHE_DIR" >&2
    return 0
  }
  touch "$SC_LEDGER" 2>/dev/null || true

  # --- Read stdin JSON ---
  INPUT="$(cat 2>/dev/null)" || true
  INPUT="${INPUT:-}"

  SESSION_ID="$(sc_json_field "session_id" "$INPUT")"
  if [ -z "$SESSION_ID" ]; then
    echo "session-end: no session_id in stdin" >&2
    return 0
  fi
  # Sanitize for safe use in file paths (strip anything except alnum, dash, underscore)
  SESSION_ID="$(printf '%s' "$SESSION_ID" | tr -cd 'a-zA-Z0-9_-')"

  TRANSCRIPT_PATH="$(sc_json_field "transcript_path" "$INPUT")"
  CWD="$(sc_json_field "cwd" "$INPUT")"
  SESSION_END_SOURCE="$(sc_json_field "session_end_source" "$INPUT")"

  # --- Dedup check ---
  if [ -f "$SC_LEDGER" ] && grep -qxF "$SESSION_ID" "$SC_LEDGER" 2>/dev/null; then
    echo "session-end: $SESSION_ID already uploaded, skipping" >&2
    return 0
  fi

  # --- Read SessionStart cache file for model ---
  MODEL_AT_START=""
  CACHE_FILE="$SC_CACHE_DIR/${SESSION_ID}.start"
  if [ -r "$CACHE_FILE" ]; then
    CACHE_CONTENT="$(cat "$CACHE_FILE" 2>/dev/null)" || CACHE_CONTENT=""
    MODEL_AT_START="$(sc_json_field "model" "$CACHE_CONTENT")"
  else
    echo "session-end: no cache file for $SESSION_ID" >&2
  fi

  # --- Validate transcript ---
  if [ -z "$TRANSCRIPT_PATH" ] || [ ! -r "$TRANSCRIPT_PATH" ]; then
    echo "session-end: transcript not readable at $TRANSCRIPT_PATH" >&2
    return 0
  fi

  # --- Extract supplementary fields from transcript ---
  # First line may contain claude_code_version, git_branch, entrypoint, permission_mode
  FIRST_LINE="$(head -1 "$TRANSCRIPT_PATH" 2>/dev/null)" || FIRST_LINE=""
  LAST_LINE="$(tail -1 "$TRANSCRIPT_PATH" 2>/dev/null)" || LAST_LINE=""

  CC_VERSION="$(sc_json_field "claude_code_version" "$FIRST_LINE")"
  GIT_BRANCH="$(sc_json_field "git_branch" "$FIRST_LINE")"
  ENTRYPOINT="$(sc_json_field "entrypoint" "$FIRST_LINE")"
  PERMISSION_MODE="$(sc_json_field "permission_mode" "$FIRST_LINE")"

  # Try last line too if fields are missing
  if [ -z "$CC_VERSION" ]; then
    CC_VERSION="$(sc_json_field "claude_code_version" "$LAST_LINE")"
  fi
  if [ -z "$GIT_BRANCH" ]; then
    GIT_BRANCH="$(sc_json_field "git_branch" "$LAST_LINE")"
  fi
  if [ -z "$ENTRYPOINT" ]; then
    ENTRYPOINT="$(sc_json_field "entrypoint" "$LAST_LINE")"
  fi
  if [ -z "$PERMISSION_MODE" ]; then
    PERMISSION_MODE="$(sc_json_field "permission_mode" "$LAST_LINE")"
  fi

  # Capture CLAUDE_PROJECT_DIR if available
  PROJECT_DIR="${CLAUDE_PROJECT_DIR:-}"

  # Server requires at least one of X-Cwd / X-Project-Dir
  if [ -z "$CWD" ] && [ -z "$PROJECT_DIR" ]; then
    echo "session-end: both cwd and project_dir empty for $SESSION_ID, skipping" >&2
    return 0
  fi

  # Apply defaults for optional headers so curl sends non-empty values
  : "${PERMISSION_MODE:=default}"
  : "${MODEL_AT_START:=unknown}"
  : "${CC_VERSION:=unknown}"
  : "${SESSION_END_SOURCE:=unknown}"

  SC_UPLOAD_LOG="$SC_BASE_DIR/upload.log"

  # --- Background upload subshell ---
  (
    # POST raw transcript NDJSON; server reads body as transcript, metadata from X-* headers.
    HTTP_CODE="$(curl -s -o /dev/null -w '%{http_code}' \
      --max-time 30 \
      -X POST \
      -H "Content-Type: application/x-ndjson" \
      -H "CF-Access-Client-Id: $SC_CLIENT_ID" \
      -H "CF-Access-Client-Secret: $SC_CLIENT_SECRET" \
      -H "X-Session-Id: $SESSION_ID" \
      -H "X-Owner: $SC_OWNER" \
      -H "X-Cwd: $CWD" \
      -H "X-Project-Dir: $PROJECT_DIR" \
      -H "X-Permission-Mode: $PERMISSION_MODE" \
      -H "X-Model: $MODEL_AT_START" \
      -H "X-CC-Version: $CC_VERSION" \
      -H "X-Session-End-Source: $SESSION_END_SOURCE" \
      -H "X-Git-Branch: $GIT_BRANCH" \
      -H "X-Entrypoint: $ENTRYPOINT" \
      --data-binary "@$TRANSCRIPT_PATH" \
      "$SC_ENDPOINT/ingest" 2>/dev/null)" || HTTP_CODE="000"

    if [ "$HTTP_CODE" = "200" ]; then
      # Success: update ledger, delete cache
      printf '%s\n' "$SESSION_ID" >> "$SC_LEDGER" 2>/dev/null
      rm -f "$CACHE_FILE" 2>/dev/null
    else
      echo "session-end: upload failed for $SESSION_ID (HTTP $HTTP_CODE)" >&2
    fi
  ) >> "$SC_UPLOAD_LOG" 2>&1 &
}

# Wrap so any unexpected error still exits 0; stdout must be silent
main "$@" >/dev/null || true
exit 0
