#!/usr/bin/env bash
# backfill-local-sessions.sh — Upload existing local Claude Code sessions to the ingest endpoint.
#
# Usage:
#   ./backfill-local-sessions.sh [--since YYYY-MM-DD] [owner] [endpoint-url]
#
# Reads owner/endpoint/CF-Access creds from ~/.session-capture/config.
# Positional args, if given, override config values.
# --since filters to transcripts with mtime on/after the given date.
#
# Reads all .jsonl transcript files from ~/.claude/projects/*/
# and POSTs each as raw NDJSON with metadata in HTTP headers to <endpoint>/ingest.
# Skips agent subconversations (agent-*.jsonl).
# Tracks uploaded session IDs in ~/.session-capture/backfill.log to avoid re-uploads.
set -euo pipefail

SC_CONFIG="$HOME/.session-capture/config"
# shellcheck disable=SC1090
[[ -r "$SC_CONFIG" ]] && . "$SC_CONFIG"

SINCE=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --since) SINCE="$2"; shift 2 ;;
    --since=*) SINCE="${1#--since=}"; shift ;;
    *) break ;;
  esac
done

OWNER="${1:-${SC_OWNER:-}}"
ENDPOINT="${2:-${SC_ENDPOINT:-}}"

if [[ -z "$OWNER" || -z "$ENDPOINT" ]]; then
  echo "Usage: $0 [--since YYYY-MM-DD] [owner] [endpoint-url]" >&2
  echo "Provide both via ~/.session-capture/config or positional args." >&2
  exit 1
fi

if [[ -z "${SC_CLIENT_ID:-}" || -z "${SC_CLIENT_SECRET:-}" ]]; then
  echo "ERROR: SC_CLIENT_ID / SC_CLIENT_SECRET not set (run hooks/install.sh first)" >&2
  exit 1
fi

SINCE_EPOCH=0
if [[ -n "$SINCE" ]]; then
  # macOS (BSD date) and GNU date both accept YYYY-MM-DD; try BSD form first.
  SINCE_EPOCH=$(date -j -f '%Y-%m-%d' "$SINCE" '+%s' 2>/dev/null \
    || date -d "$SINCE" '+%s' 2>/dev/null \
    || { echo "ERROR: could not parse --since '$SINCE'" >&2; exit 1; })
fi

CLAUDE_DIR="$HOME/.claude"
PROJECTS_DIR="$CLAUDE_DIR/projects"
BACKFILL_LOG="$HOME/.session-capture/backfill.log"

mkdir -p "$(dirname "$BACKFILL_LOG")"
touch "$BACKFILL_LOG"

# Counters
UPLOADED=0
SKIPPED=0
FAILED=0
ALREADY=0

# Derive project name from the Claude project directory name.
# e.g. "-Users-sam-dev-session-capture" -> "session-capture" (last path segment)
derive_project() {
  local dir_name="$1"
  # Convert dashes back to slashes, take last non-empty segment
  echo "$dir_name" | tr '-' '/' | awk -F/ '{for(i=NF;i>0;i--) if($i!="") {print $i; exit}}'
}

# Extract a JSON string field from a line. Returns empty string if not found.
json_field() {
  local key="$1" line="$2"
  printf '%s' "$line" | python3 -c "
import sys, json
try:
    d = json.loads(sys.stdin.read())
    v = d.get('$key', '')
    print(v if v else '', end='')
except:
    pass
" 2>/dev/null
}

echo "=== Backfill: uploading local sessions for owner '$OWNER' to $ENDPOINT ==="
echo ""

for project_dir in "$PROJECTS_DIR"/*/; do
  project_name=$(basename "$project_dir")
  display_name=$(derive_project "$project_name")

  # Find all non-agent JSONL files
  while IFS= read -r transcript_file; do
    filename=$(basename "$transcript_file" .jsonl)

    # Skip if already uploaded
    if grep -qxF "$filename" "$BACKFILL_LOG" 2>/dev/null; then
      ALREADY=$((ALREADY + 1))
      continue
    fi

    # Skip empty files
    if [[ ! -s "$transcript_file" ]]; then
      SKIPPED=$((SKIPPED + 1))
      continue
    fi

    # Skip files older than --since cutoff
    if [[ $SINCE_EPOCH -gt 0 ]]; then
      file_mtime=$(stat -f '%m' "$transcript_file" 2>/dev/null \
        || stat -c '%Y' "$transcript_file" 2>/dev/null || echo 0)
      if [[ $file_mtime -lt $SINCE_EPOCH ]]; then
        SKIPPED=$((SKIPPED + 1))
        continue
      fi
    fi

    # Extract metadata from first line of transcript
    first_line=$(head -1 "$transcript_file" 2>/dev/null) || first_line=""
    session_id="$filename"
    cwd=$(json_field "cwd" "$first_line")
    git_branch=$(json_field "gitBranch" "$first_line")
    version=$(json_field "version" "$first_line")
    entrypoint=$(json_field "entrypoint" "$first_line")

    # Try to find matching session metadata file for extra context
    session_meta=""
    for session_file in "$CLAUDE_DIR"/sessions/*.json; do
      if [[ -f "$session_file" ]]; then
        sid=$(json_field "sessionId" "$(cat "$session_file")")
        if [[ "$sid" == "$session_id" ]]; then
          session_meta=$(cat "$session_file")
          break
        fi
      fi
    done

    # Fallback cwd from session metadata
    if [[ -z "$cwd" && -n "$session_meta" ]]; then
      cwd=$(json_field "cwd" "$session_meta")
    fi
    if [[ -z "$entrypoint" && -n "$session_meta" ]]; then
      entrypoint=$(json_field "entrypoint" "$session_meta")
    fi

    # Derive project_dir from cwd or project name
    project_dir_val="${cwd:-/unknown/$display_name}"

    # Build header args
    CURL_HEADERS=(
      -H "Content-Type: application/x-ndjson"
      -H "CF-Access-Client-Id: $SC_CLIENT_ID"
      -H "CF-Access-Client-Secret: $SC_CLIENT_SECRET"
      -H "X-Session-Id: $session_id"
      -H "X-Owner: $OWNER"
      -H "X-Cwd: ${cwd:-/unknown}"
      -H "X-Project-Dir: $project_dir_val"
      -H "X-Permission-Mode: default"
      -H "X-Model: unknown"
      -H "X-CC-Version: ${version:-unknown}"
      -H "X-Session-End-Source: backfill"
    )
    [[ -n "$git_branch" ]] && CURL_HEADERS+=(-H "X-Git-Branch: $git_branch")
    [[ -n "$entrypoint" ]] && CURL_HEADERS+=(-H "X-Entrypoint: $entrypoint")

    # POST raw NDJSON to endpoint
    HTTP_CODE=$(curl -s -o /dev/null -w '%{http_code}' \
      --max-time 60 \
      -X POST \
      "${CURL_HEADERS[@]}" \
      --data-binary @"$transcript_file" \
      "$ENDPOINT/ingest" 2>/dev/null) || HTTP_CODE="000"

    if [[ "$HTTP_CODE" == "200" ]]; then
      echo "  OK:   $display_name/$filename"
      echo "$filename" >> "$BACKFILL_LOG"
      UPLOADED=$((UPLOADED + 1))
    else
      echo "  FAIL: $display_name/$filename (HTTP $HTTP_CODE)"
      FAILED=$((FAILED + 1))
    fi

  done < <(find "$project_dir" -maxdepth 1 -name "*.jsonl" -not -name "agent-*" 2>/dev/null | sort)
done

echo ""
echo "============================================================"
echo "  Backfill complete"
echo "============================================================"
echo "  Uploaded : $UPLOADED"
echo "  Skipped  : $SKIPPED (empty)"
echo "  Already  : $ALREADY (previously uploaded)"
echo "  Failed   : $FAILED"
echo "============================================================"
