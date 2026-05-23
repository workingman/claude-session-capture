# Cloudflare Access Setup for Session Capture

This guide walks through the manual steps to protect a deployed session-capture
Worker with Cloudflare Access. After completing these steps, only requests
bearing a valid Service Token can reach the Worker.

## Prerequisites

- A deployed session-capture Worker (see `worker/scripts/deploy-new-instance.sh`)
- Access to the [Cloudflare Zero Trust dashboard](https://one.dash.cloudflare.com/)
- The Worker's public URL (e.g., `acme-session-capture.<account>.workers.dev`)

---

## Step 1: Create a Self-Hosted Application

1. Open the **Zero Trust dashboard**: <https://one.dash.cloudflare.com/>
2. Navigate to **Access > Applications** in the left sidebar.
3. Click **Add an application**.
4. Select **Self-hosted**.
5. Configure:
   - **Application name**: `Session Capture - <org>` (e.g., `Session Capture - Acme`)
   - **Session duration**: 24 hours (or per your policy)
   - **Application domain**: enter the Worker's hostname
     - **Subdomain**: `acme-session-capture` (the Worker name)
     - **Domain**: select your `workers.dev` zone, or a custom domain if configured
   - Leave **Path** empty to protect the entire Worker
6. Click **Next**.

---

## Step 2: Create an Access Policy

1. On the **Policies** step, click **Add a policy**.
2. Configure:
   - **Policy name**: `Service Token Auth`
   - **Action**: **Service Auth**
   - **Include rule**:
     - **Selector**: `Service Token`
     - **Value**: select the service token created in Step 3, or choose
       "Any valid Service Token" if you want to allow rotation without
       policy updates
3. Click **Save policy**.
4. Click **Next** through remaining steps and **Save** the application.

> **Note:** If you create the application before the service token, you can
> come back and edit the policy to reference the token after Step 3.

---

## Step 3: Create a Service Token

1. In the Zero Trust dashboard, navigate to **Access > Service Auth** in the
   left sidebar.
2. Click **Create Service Token**.
3. Configure:
   - **Service token name**: `session-capture-<org>` (e.g., `session-capture-acme`)
   - **Service token duration**: 1 year (or per your rotation policy)
4. Click **Generate token**.
5. **Immediately copy both values** -- the secret is only shown once:
   - **CF-Access-Client-Id**: `<displayed value>`
   - **CF-Access-Client-Secret**: `<displayed value>`
6. Store both values securely (e.g., in a secrets manager or password vault).

---

## Step 4: Verify the Setup

### Without credentials (should return 403)

```bash
curl -s -o /dev/null -w "%{http_code}" \
  https://acme-session-capture.<account>.workers.dev/health
# Expected: 403
```

### With valid credentials (should return 200)

```bash
curl -s -w "\nHTTP %{http_code}\n" \
  -H "CF-Access-Client-Id: <your-client-id>" \
  -H "CF-Access-Client-Secret: <your-client-secret>" \
  https://acme-session-capture.<account>.workers.dev/health
# Expected: {"status":"ok",...}  HTTP 200
```

### Full ingest test

```bash
curl -s -w "\nHTTP %{http_code}\n" \
  -X POST \
  -H "CF-Access-Client-Id: <your-client-id>" \
  -H "CF-Access-Client-Secret: <your-client-secret>" \
  -H "Content-Type: application/jsonl" \
  --data-binary @/path/to/session.jsonl \
  https://acme-session-capture.<account>.workers.dev/ingest
# Expected: {"session_id":"...","status":"ok"}  HTTP 201
```

---

## Token Distribution

Distribute the `CF-Access-Client-Id` and `CF-Access-Client-Secret` to each
developer machine that will upload sessions. These are typically set as
environment variables:

```bash
export CF_ACCESS_CLIENT_ID="<your-client-id>"
export CF_ACCESS_CLIENT_SECRET="<your-client-secret>"
```

The upload hook (configured per-machine) includes these headers in every
request to the Worker.

---

## Troubleshooting

### 403 Forbidden

- **No credentials sent**: Cloudflare Access blocks the request before it
  reaches the Worker. Ensure both `CF-Access-Client-Id` and
  `CF-Access-Client-Secret` headers are present.
- **Wrong credentials**: Double-check the Client ID and Secret. The secret
  is only shown once at creation -- if lost, generate a new token.
- **Token expired**: Service tokens have a configured duration. Check
  **Access > Service Auth** for expiry dates.
- **Wrong domain in Access application**: The application domain must match
  the Worker's actual hostname exactly.

### 401 Unauthorized

- If you see a 401 instead of 403, the request is reaching the Worker but
  failing application-level auth. This means Cloudflare Access is not
  configured for this route, or the Worker has its own auth layer.

### Request reaches Worker but returns 400/500

- The request passed Cloudflare Access successfully. Debug as a normal
  Worker error -- check `wrangler tail` for logs.

### "Access denied" HTML page instead of JSON

- This is the default Cloudflare Access block page. It confirms Access is
  active but the request lacks valid credentials. Use the curl commands
  above to verify with proper headers.

### Application not appearing in Zero Trust dashboard

- Ensure you are in the correct Cloudflare account (check the account
  selector in the top-left corner of the dashboard).
- The application may take a minute to propagate after creation.
