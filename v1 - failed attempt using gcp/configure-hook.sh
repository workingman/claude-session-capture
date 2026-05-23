#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

# Try to get auth URL from Terraform output
AUTH_URL="${1:-}"
if [ -z "$AUTH_URL" ]; then
  AUTH_URL=$(terraform -chdir="$SCRIPT_DIR/terraform" output -raw auth_url 2>/dev/null || true)
fi

if [ -z "$AUTH_URL" ]; then
  echo "Usage: bash configure-hook.sh [AUTH_URL]"
  echo "Or run from the repo root with Terraform state available."
  exit 1
fi

echo "Visit this URL to set up session capture:"
echo ""
echo "  $AUTH_URL"
echo ""
echo "Sign in with your Google Workspace account, then run the"
echo "one-liner shown on the page to complete setup."
