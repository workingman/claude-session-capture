const { SecretManagerServiceClient } = require("@google-cloud/secret-manager");
const crypto = require("crypto");

const secrets = new SecretManagerServiceClient();

let cachedCredentials = null;

async function getOAuthCredentials() {
  if (cachedCredentials) return cachedCredentials;
  const [clientId] = await secrets.accessSecretVersion({
    name: process.env.OAUTH_CLIENT_ID_SECRET,
  });
  const [clientSecret] = await secrets.accessSecretVersion({
    name: process.env.OAUTH_CLIENT_SECRET_SECRET,
  });
  cachedCredentials = {
    clientId: clientId.payload.data.toString("utf-8"),
    clientSecret: clientSecret.payload.data.toString("utf-8"),
  };
  return cachedCredentials;
}

function html(body, title = "Session Capture Setup") {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 600px; margin: 60px auto; padding: 0 20px; color: #1a1a1a; line-height: 1.6; }
    h1 { font-size: 1.4em; }
    .btn { display: inline-block; padding: 12px 24px; background: #1a73e8; color: white; text-decoration: none; border-radius: 6px; font-size: 1em; }
    .btn:hover { background: #1557b0; }
    pre { background: #f5f5f5; padding: 16px; border-radius: 8px; overflow-x: auto; font-size: 0.85em; }
    code { background: #f5f5f5; padding: 2px 6px; border-radius: 4px; font-size: 0.9em; }
    .warn { background: #fff3cd; border: 1px solid #ffc107; padding: 12px; border-radius: 8px; margin: 16px 0; }
  </style>
</head>
<body>${body}</body>
</html>`;
}

/**
 * HTTP Cloud Function: session-auth
 *
 * GET /           → consent page with "Sign in with Google" button
 * GET /callback   → OAuth callback, exchanges code for refresh token, shows setup script
 */
exports.auth = async (req, res) => {
  const { clientId, clientSecret } = await getOAuthCredentials();
  // Build redirect URI from the full original URL (works for both CF and Firebase)
  const proto = req.headers["x-forwarded-proto"] || "https";
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const baseUrl = `${proto}://${host}`;
  // req.originalUrl includes the function path; strip query and trailing slash
  const fnPath = req.originalUrl.split("?")[0].replace(/\/callback$/, "").replace(/\/$/, "");
  const redirectUri = `${baseUrl}${fnPath}/callback`;

  const path = req.path || "/";

  if (path === "/callback") {
    return handleCallback(req, res, { clientId, clientSecret, redirectUri });
  }

  // Landing page — "Sign in with Google"
  const state = crypto.randomBytes(16).toString("hex");
  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", "openid email");
  authUrl.searchParams.set("access_type", "offline");
  authUrl.searchParams.set("prompt", "consent");
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("hd", process.env.WORKSPACE_DOMAIN || "senseandmotion.co");

  res.status(200).send(
    html(`
    <h1>Session Capture Setup</h1>
    <p>Sign in with your Sense &amp; Motion Google account to set up automatic Claude Code session capture.</p>
    <p><a class="btn" href="${authUrl.toString()}">Sign in with Google</a></p>
    <p style="color: #666; font-size: 0.85em;">This grants permission to upload session transcripts. No other access is requested.</p>
  `)
  );
};

async function handleCallback(req, res, { clientId, clientSecret, redirectUri }) {
  const code = req.query.code;

  if (!code) {
    res.status(400).send(html("<h1>Error</h1><p>No authorization code received.</p>"));
    return;
  }

  // Exchange code for tokens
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
    res.status(400).send(
      html(`<h1>Error</h1><p>Could not obtain refresh token. Please try again.</p>
           <p style="font-size: 0.85em; color: #666;">Detail: ${tokenData.error_description || "no refresh_token in response"}</p>`)
    );
    return;
  }

  // Read the API key from Secret Manager to include in setup
  let apiKey = "";
  try {
    const secrets = new SecretManagerServiceClient();
    const [version] = await secrets.accessSecretVersion({
      name: process.env.API_KEY_SECRET,
    });
    apiKey = version.payload.data.toString("utf-8");
  } catch {
    // API key will need to be distributed separately
  }

  const functionUrl = process.env.INGEST_URL || "";
  const authUrl = `${proto}://${host}${req.originalUrl.split("?")[0].replace(/\/callback$/, "").replace(/\/$/, "")}`;

  // Build the setup script
  const setupScript = buildSetupScript({
    refreshToken: tokenData.refresh_token,
    clientId,
    clientSecret,
    apiKey,
    functionUrl,
    authUrl,
  });

  const encodedScript = Buffer.from(setupScript).toString("base64");

  res.status(200).send(
    html(`
    <h1>Authenticated!</h1>
    <p>Run this in your terminal to complete setup:</p>
    <pre id="cmd">echo '${encodedScript}' | base64 -d | bash</pre>
    <p style="font-size: 0.85em; color: #666;">
      This saves your credentials to <code>~/.claude/session-capture/</code>,
      configures the Claude Code Stop hook, and uploads any uncaptured sessions.
    </p>
    <div class="warn">
      Your refresh token is shown once. If you lose it, visit this page again to re-authorize.
    </div>
  `)
  );
}

function buildSetupScript({ refreshToken, clientId, clientSecret, apiKey, functionUrl, authUrl }) {
  return `#!/usr/bin/env bash
set -euo pipefail

DIR="$HOME/.claude/session-capture"
mkdir -p "$DIR"

echo '${refreshToken}' > "$DIR/refresh-token"
echo '${clientId}' > "$DIR/client-id"
echo '${clientSecret}' > "$DIR/client-secret"
echo '${apiKey}' > "$DIR/api-key"
echo '${functionUrl}' > "$DIR/ingest-url"
echo '${authUrl}' > "$DIR/auth-url"
chmod 700 "$DIR"
chmod 600 "$DIR"/*

touch "$DIR/uploaded.log"

echo "Credentials saved to $DIR"
echo ""
echo "Configuring Claude Code Stop hook..."

# Write the hook script
cat > "$DIR/hook.sh" << 'HOOKEOF'
${buildHookScript()}
HOOKEOF
chmod +x "$DIR/hook.sh"

# Add Stop hook to settings.json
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

# Catch-up mode: scan and upload all uncaptured sessions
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

    # Extract project from path: ~/.claude/projects/<project-slug>/session.jsonl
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

# Normal hook mode: read stdin from Claude Code Stop event
INPUT=$(cat)
TRANSCRIPT=$(echo "$INPUT" | jq -r '.transcript_path // empty')
if [ -z "$TRANSCRIPT" ] || [ ! -f "$TRANSCRIPT" ]; then
  exit 0
fi

# Skip if already uploaded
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
