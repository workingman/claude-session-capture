#!/usr/bin/env bash
# deploy-new-instance.sh — Provision and deploy a new per-org session-capture Worker
#
# Usage:
#   ./deploy-new-instance.sh <org-name>
#
# Example:
#   ./deploy-new-instance.sh acme
#
# Prerequisites:
#   - Authenticated with wrangler (npx wrangler login)
#   - jq installed
#
# Rollback guidance:
#   If deployment fails partway through, the script exits non-zero.
#   Resources already created (D1 database, R2 bucket) are NOT automatically
#   deleted. To clean up manually:
#     npx wrangler d1 delete <database-name>
#     npx wrangler r2 bucket delete <bucket-name>
#   To restore wrangler.toml to its template state:
#     git checkout -- wrangler.toml
set -euo pipefail

WRANGLER="npx wrangler"

#──────────────────────────────────────────────────────────────────
# Arguments
#──────────────────────────────────────────────────────────────────
if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <org-name>"
  exit 1
fi

ORG="$1"
WORKER_NAME="${ORG}-session-capture"
DB_NAME="${ORG}-session-capture"
BUCKET_NAME="${ORG}-session-capture-transcripts"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORKER_DIR="$(dirname "$SCRIPT_DIR")"

# Verify wrangler auth and extract account ID
echo "==> Verifying wrangler authentication"
WHOAMI_OUTPUT=$($WRANGLER whoami 2>&1) || {
  echo "ERROR: Not authenticated. Run: npx wrangler login"
  exit 1
}
ACCOUNT_ID=$(echo "$WHOAMI_OUTPUT" \
  | grep -oE '[0-9a-f]{32}' | head -1) || true
if [[ -z "$ACCOUNT_ID" ]]; then
  echo "ERROR: Could not extract account ID from wrangler whoami"
  echo "$WHOAMI_OUTPUT"
  exit 1
fi

echo "==> Deploying session-capture for org: ${ORG}"
echo "    Account ID : ${ACCOUNT_ID}"
echo "    Worker     : ${WORKER_NAME}"
echo "    D1 database: ${DB_NAME}"
echo "    R2 bucket  : ${BUCKET_NAME}"
echo ""

#──────────────────────────────────────────────────────────────────
# Step 1: Create D1 database (idempotent)
#──────────────────────────────────────────────────────────────────
echo "==> Step 1: D1 database"

EXISTING_DB_ID=$(
  $WRANGLER d1 list --json 2>/dev/null \
    | jq -r --arg name "$DB_NAME" '.[] | select(.name == $name) | .uuid // empty'
) || true

if [[ -n "$EXISTING_DB_ID" ]]; then
  echo "    Already exists (id: ${EXISTING_DB_ID})"
  DATABASE_ID="$EXISTING_DB_ID"
else
  echo "    Creating..."
  CREATE_OUTPUT=$($WRANGLER d1 create "$DB_NAME" 2>&1)
  DATABASE_ID=$(echo "$CREATE_OUTPUT" \
    | sed -n 's/.*database_id = "\([^"]*\)".*/\1/p' || true)
  if [[ -z "$DATABASE_ID" ]]; then
    # Fallback: try extracting UUID pattern directly
    DATABASE_ID=$(echo "$CREATE_OUTPUT" \
      | grep -oE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' \
      | head -1)
  fi
  if [[ -z "$DATABASE_ID" ]]; then
    echo "ERROR: Failed to extract database_id from wrangler output:"
    echo "$CREATE_OUTPUT"
    exit 1
  fi
  echo "    Created (id: ${DATABASE_ID})"
fi

#──────────────────────────────────────────────────────────────────
# Step 2: Create R2 bucket (idempotent)
#──────────────────────────────────────────────────────────────────
echo "==> Step 2: R2 bucket"

EXISTING_BUCKET=$(
  $WRANGLER r2 bucket list --json 2>/dev/null \
    | jq -r --arg name "$BUCKET_NAME" '.[] | select(.name == $name) | .name // empty'
) || true

if [[ -n "$EXISTING_BUCKET" ]]; then
  echo "    Already exists"
else
  echo "    Creating..."
  $WRANGLER r2 bucket create "$BUCKET_NAME"
  echo "    Created"
fi

#──────────────────────────────────────────────────────────────────
# Step 3: Patch wrangler.toml with org-specific values
#──────────────────────────────────────────────────────────────────
echo "==> Step 3: Patching wrangler.toml"

TOML_FILE="${WORKER_DIR}/wrangler.toml"

sed -i.bak \
  -e "s|^name = .*|name = \"${WORKER_NAME}\"|" \
  -e "s|^bucket_name = .*|bucket_name = \"${BUCKET_NAME}\"|" \
  -e "s|^database_name = .*|database_name = \"${DB_NAME}\"|" \
  -e "s|^database_id = .*|database_id = \"${DATABASE_ID}\"|" \
  "$TOML_FILE"

\rm -f "${TOML_FILE}.bak"
echo "    Updated: ${TOML_FILE}"

#──────────────────────────────────────────────────────────────────
# Step 4: Apply D1 migrations
#──────────────────────────────────────────────────────────────────
echo "==> Step 4: Applying D1 migrations"

cd "$WORKER_DIR"
$WRANGLER d1 migrations apply DB --remote
echo "    Migrations applied"

#──────────────────────────────────────────────────────────────────
# Step 5: Deploy Worker
#──────────────────────────────────────────────────────────────────
echo "==> Step 5: Deploying Worker"

DEPLOY_OUTPUT=$($WRANGLER deploy 2>&1)
echo "$DEPLOY_OUTPUT"
echo "    Deployed"

#──────────────────────────────────────────────────────────────────
# Step 6: Health check
#──────────────────────────────────────────────────────────────────
echo "==> Step 6: Health check"

# Extract the published URL from wrangler deploy output
WORKER_URL=$(echo "$DEPLOY_OUTPUT" \
  | grep -oE 'https://[a-zA-Z0-9._-]+\.workers\.dev' | head -1) || true
if [[ -z "$WORKER_URL" ]]; then
  echo "    Could not extract worker URL from deploy output."
  echo "    Check the Cloudflare dashboard for your worker URL."
  WORKER_URL="https://${WORKER_NAME}.workers.dev"
fi
# Give the Worker a moment to propagate
sleep 3

HTTP_STATUS=$(curl -s -o /dev/null -w "%{http_code}" "${WORKER_URL}/health" || true)

if [[ "$HTTP_STATUS" == "200" ]]; then
  echo "    /health returned 200 OK"
elif [[ "$HTTP_STATUS" == "403" ]]; then
  echo "    /health returned 403 — expected if Cloudflare Access is enabled"
  echo "    Verify manually: curl -H 'CF-Access-Client-Id: ...' ${WORKER_URL}/health"
else
  echo "    WARNING: /health returned HTTP ${HTTP_STATUS}"
  echo "    Worker may need a few seconds to propagate, or the URL may differ."
  echo "    Try: curl ${WORKER_URL}/health"
fi

#──────────────────────────────────────────────────────────────────
# Summary
#──────────────────────────────────────────────────────────────────
echo ""
echo "============================================================"
echo "  Deployment complete for org: ${ORG}"
echo "============================================================"
echo "  Worker  : ${WORKER_NAME}"
echo "  D1 DB   : ${DB_NAME} (${DATABASE_ID})"
echo "  R2      : ${BUCKET_NAME}"
echo "  URL     : ${WORKER_URL}"
echo ""
echo "  Next steps:"
echo "    1. Configure Cloudflare Access (see docs/cloudflare-access-setup.md)"
echo "    2. Distribute CF-Access-Client-Id and CF-Access-Client-Secret"
echo "============================================================"
