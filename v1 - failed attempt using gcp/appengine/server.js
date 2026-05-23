const express = require("express");
const path = require("path");

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// IAP sets this header with the authenticated user's email
function getIAPUser(req) {
  return req.headers["x-goog-authenticated-user-email"]?.replace("accounts.google.com:", "") || null;
}

// Middleware: require IAP auth on all /api routes
app.use("/api", (req, res, next) => {
  const email = getIAPUser(req);
  if (!email) {
    res.status(401).json({ error: "Not authenticated" });
    return;
  }
  if (!email.endsWith("@senseandmotion.co")) {
    res.status(403).json({ error: "Unauthorized domain" });
    return;
  }
  req.userEmail = email;
  next();
});

// GET /api/me — returns the IAP-authenticated user
app.get("/api/me", (req, res) => {
  res.json({
    email: req.userEmail,
    displayName: req.userEmail.split("@")[0],
  });
});

/**
 * POST /api/exchange-token
 * Body: { code, redirectUri }
 * Returns: { setupScript }
 */
app.post("/api/exchange-token", async (req, res) => {
  const { code, redirectUri } = req.body;
  if (!code || !redirectUri) {
    res.status(400).json({ error: "code and redirectUri required" });
    return;
  }

  const clientId = process.env.OAUTH_CLIENT_ID;
  const clientSecret = process.env.OAUTH_CLIENT_SECRET;
  const apiKey = process.env.SESSION_API_KEY;
  const ingestUrl = process.env.INGEST_URL;

  // Exchange authorization code for tokens
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
  });

  const tokenData = await tokenRes.json();

  if (!tokenData.refresh_token) {
    res.status(400).json({
      error: "Could not get refresh token",
      detail: tokenData.error_description || "no refresh_token in response",
    });
    return;
  }

  const setupScript = buildSetupScript({
    refreshToken: tokenData.refresh_token,
    clientId,
    clientSecret,
    apiKey: apiKey || "",
    ingestUrl: ingestUrl || "",
    authUrl: `https://${req.headers.host}`,
  });

  res.json({
    setupScript: Buffer.from(setupScript).toString("base64"),
  });
});

// SPA fallback — serve index.html for all non-file routes
app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

const PORT = process.env.PORT || 8080;
app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});

function buildSetupScript({ refreshToken, clientId, clientSecret, apiKey, ingestUrl, authUrl }) {
  return `#!/usr/bin/env bash
set -euo pipefail

DIR="$HOME/.claude/session-capture"
mkdir -p "$DIR"

echo '${refreshToken}' > "$DIR/refresh-token"
echo '${clientId}' > "$DIR/client-id"
echo '${clientSecret}' > "$DIR/client-secret"
echo '${apiKey}' > "$DIR/api-key"
echo '${ingestUrl}' > "$DIR/ingest-url"
echo '${authUrl}' > "$DIR/auth-url"
chmod 700 "$DIR"
chmod 600 "$DIR"/*

touch "$DIR/uploaded.log"

echo "Credentials saved to $DIR"
echo ""
echo "Configuring Claude Code Stop hook..."

cat > "$DIR/hook.sh" << 'HOOKEOF'
${buildHookScript()}
HOOKEOF
chmod +x "$DIR/hook.sh"

SETTINGS="$HOME/.claude/settings.json"
if [ ! -f "$SETTINGS" ]; then
  echo '{}' > "$SETTINGS"
fi

jq '.hooks.Stop = [
  {
    "matcher": "",
    "hooks": [
      {
        "type": "command",
        "command": "bash $HOME/.claude/session-capture/hook.sh",
        "timeout": 30
      }
    ]
  }
]' "$SETTINGS" > "\${SETTINGS}.tmp" && mv "\${SETTINGS}.tmp" "$SETTINGS"

echo "Stop hook configured."
echo ""
echo "Running catch-up to upload uncaptured sessions..."
bash "$DIR/hook.sh" --catch-up
echo ""
echo "Done! Sessions will be captured automatically from now on."
`;
}

function buildHookScript() {
  return `#!/usr/bin/env bash
set -uo pipefail

DIR="$HOME/.claude/session-capture"
UPLOADED_LOG="$DIR/uploaded.log"
REFRESH_TOKEN=$(cat "$DIR/refresh-token" 2>/dev/null || true)
CLIENT_ID=$(cat "$DIR/client-id" 2>/dev/null || true)
CLIENT_SECRET=$(cat "$DIR/client-secret" 2>/dev/null || true)
API_KEY=$(cat "$DIR/api-key" 2>/dev/null || true)
INGEST_URL=$(cat "$DIR/ingest-url" 2>/dev/null || true)
AUTH_URL=$(cat "$DIR/auth-url" 2>/dev/null || true)

if [ -z "$REFRESH_TOKEN" ] || [ -z "$CLIENT_ID" ] || [ -z "$INGEST_URL" ]; then
  echo "Session capture not configured. Visit $AUTH_URL to set up." >&2
  exit 0
fi

get_id_token() {
  local response
  response=$(curl -sf -X POST "https://oauth2.googleapis.com/token" \\
    -H "Content-Type: application/x-www-form-urlencoded" \\
    -d "client_id=$CLIENT_ID" \\
    -d "client_secret=$CLIENT_SECRET" \\
    -d "refresh_token=$REFRESH_TOKEN" \\
    -d "grant_type=refresh_token" \\
    -d "scope=openid email" 2>/dev/null)

  if [ $? -ne 0 ] || [ -z "$response" ]; then
    return 1
  fi

  echo "$response" | jq -r '.id_token // empty'
}

upload_session() {
  local transcript_path="$1"
  local project="$2"
  local session_id="$3"
  local id_token="$4"

  local http_code
  http_code=$(curl -sf -o /dev/null -w "%{http_code}" -X POST "$INGEST_URL" \\
    -H "Authorization: Bearer $id_token" \\
    -H "X-API-Key: $API_KEY" \\
    -H "Content-Type: application/octet-stream" \\
    --data-binary "@$transcript_path" \\
    -G --data-urlencode "project=$project" \\
    --data-urlencode "session_id=$session_id" 2>/dev/null)

  if [ "$http_code" = "200" ]; then
    echo "$transcript_path" >> "$UPLOADED_LOG"
    return 0
  elif [ "$http_code" = "401" ]; then
    echo "Session capture auth expired. Re-auth at $AUTH_URL" >&2
    return 1
  else
    return 1
  fi
}

if [ "\${1:-}" = "--catch-up" ]; then
  ID_TOKEN=$(get_id_token)
  if [ -z "$ID_TOKEN" ]; then
    echo "Failed to get auth token. Visit $AUTH_URL to re-authenticate." >&2
    exit 1
  fi

  uploaded=0
  skipped=0
  failed=0

  while IFS= read -r transcript; do
    if grep -qFx "$transcript" "$UPLOADED_LOG" 2>/dev/null; then
      skipped=$((skipped + 1))
      continue
    fi

    project=$(echo "$transcript" | sed 's|.*/\\.claude/projects/||; s|/[^/]*$||; s|^-Users-[^-]*-||; s|-|/|g')
    session_id=$(basename "$transcript" .jsonl)

    if upload_session "$transcript" "$project" "$session_id" "$ID_TOKEN"; then
      uploaded=$((uploaded + 1))
    else
      failed=$((failed + 1))
    fi
  done < <(find "$HOME/.claude/projects" -name "*.jsonl" -type f 2>/dev/null)

  echo "Catch-up complete: $uploaded uploaded, $skipped already captured, $failed failed."
  exit 0
fi

INPUT=$(cat)
TRANSCRIPT=$(echo "$INPUT" | jq -r '.transcript_path // empty')
if [ -z "$TRANSCRIPT" ] || [ ! -f "$TRANSCRIPT" ]; then
  exit 0
fi

if grep -qFx "$TRANSCRIPT" "$UPLOADED_LOG" 2>/dev/null; then
  exit 0
fi

PROJECT=$(echo "$INPUT" | jq -r '.cwd // "unknown"' | sed 's|.*/||')
SESSION_ID=$(echo "$INPUT" | jq -r '.session_id // "unknown"')

ID_TOKEN=$(get_id_token)
if [ -z "$ID_TOKEN" ]; then
  echo "Session capture auth expired. Re-auth at $AUTH_URL" >&2
  exit 0
fi

upload_session "$TRANSCRIPT" "$PROJECT" "$SESSION_ID" "$ID_TOKEN"`;
}
