# Implementation Guide: Session Capture

This guide walks an operator through deploying a Session Capture instance and
onboarding developers. It covers infrastructure provisioning, Cloudflare Access
configuration, Worker deployment, developer setup, and troubleshooting.

**Audience:** Technical operator at the deploying organization.

---

## Part 1: Infrastructure Setup and Deployment

### 1.1 Prerequisites

| Requirement              | Details                                                    |
| :----------------------- | :--------------------------------------------------------- |
| **Cloudflare account**   | Paid plan (Workers Paid, R2, D1 access). Free tier works for evaluation but has lower limits. |
| **Domain**               | A domain (or subdomain) managed in Cloudflare DNS, e.g. `capture.acme.example.com`. |
| **Node.js**              | v18+ (LTS recommended). Required for Wrangler CLI.        |
| **npm**                  | Ships with Node.js.                                        |
| **Wrangler CLI**         | `npm install -g wrangler` (v3+). Authenticate with `wrangler login`. |
| **Git**                  | To clone the repository.                                   |
| **Cloudflare Zero Trust** | Access to the Zero Trust dashboard for Cloudflare Access configuration. Requires at least the free Zero Trust plan. |

### 1.2 Cloudflare Access Setup

These steps configure authentication for the ingest endpoint. Wrangler cannot
manage Access policies, so this is done manually in the Cloudflare Zero Trust
dashboard.

#### Step 1: Create a Self-Hosted Application

1. Open the [Cloudflare Zero Trust dashboard](https://one.dash.cloudflare.com/).
2. Navigate to **Access > Applications**.
3. Click **Add an application** and select **Self-hosted**.
4. Configure:
   - **Application name:** `Session Capture` (or your preferred label).
   - **Session Duration:** 24 hours (or per your security policy).
   - **Application domain:** The subdomain you will use for the Worker
     (e.g. `capture.acme.example.com`).
5. Click **Next**.

#### Step 2: Create an Access Policy

1. On the policy configuration screen, create a policy:
   - **Policy name:** `Service Token Auth`
   - **Action:** Service Auth
   - **Include rule:** Service Token (this allows any valid service token to
     authenticate).
2. Click **Next**, then **Add application**.

#### Step 3: Create a Service Token

1. Navigate to **Access > Service Auth > Service Tokens**.
2. Click **Create Service Token**.
3. Give it a descriptive name (e.g. `session-capture-ingest`).
4. **Record the Client ID and Client Secret immediately.** The secret is shown
   only once. Store both values securely (1Password, Vault, etc.).

You now have three values needed for developer setup:

| Value                      | Example                              |
| :------------------------- | :----------------------------------- |
| **Endpoint URL**           | `https://capture.acme.example.com`   |
| **CF-Access-Client-Id**    | `abc123def456.access`                |
| **CF-Access-Client-Secret**| `long-secret-value-here`             |

### 1.3 Infrastructure Provisioning

#### Clone the repository

```sh
git clone <repo-url> session-capture
cd session-capture/worker
npm install
```

#### Create the R2 bucket

```sh
wrangler r2 bucket create session-capture-transcripts
```

> **Org-specific naming:** If deploying for a client, prefix the bucket name
> (e.g. `acme-session-capture-transcripts`) and update `bucket_name` in
> `wrangler.toml` to match.

#### Create the D1 database

```sh
wrangler d1 create session-capture
```

This command outputs a `database_id`. Copy it.

> **Org-specific naming:** Same convention applies
> (e.g. `acme-session-capture`). Update `database_name` in `wrangler.toml`.

#### Populate `wrangler.toml` with the database ID

Open `worker/wrangler.toml` and set the `database_id` field:

```toml
[[d1_databases]]
binding = "DB"
database_name = "session-capture"
database_id = "paste-your-database-id-here"   # <-- from wrangler d1 create
migrations_dir = "migrations"
```

> **Warning:** The `database_id` field ships empty. Deployment will fail if you
> skip this step.

#### Run the initial D1 migration

```sh
wrangler d1 migrations apply session-capture --remote
```

This creates the `sessions` table and indexes defined in
`worker/migrations/0001_initial.sql`.

### 1.4 Worker Deployment

#### Configure DNS (if not already done)

In the Cloudflare dashboard, add a DNS record pointing your subdomain to the
Worker. Wrangler's custom domain support can handle this:

```toml
# Add to worker/wrangler.toml if using custom domains:
# [env.production]
# routes = [{ pattern = "capture.acme.example.com", custom_domain = true }]
```

Alternatively, configure the route in the Cloudflare dashboard under
**Workers & Pages > your worker > Settings > Domains & Routes**.

#### Deploy

```sh
cd worker
wrangler deploy
```

Wrangler uploads the Worker, binds it to the R2 bucket and D1 database, and
makes it available at your configured domain.

### 1.5 Verification

Confirm the deployment is live by hitting the health endpoint:

```sh
curl -s https://capture.acme.example.com/health | head
```

**Expected response:**

```json
{"status":"ok","timestamp":"2026-03-26T15:00:00Z"}
```

A `200 OK` with `"status":"ok"` confirms the Worker is running and reachable.

If you receive a Cloudflare Access login page or a `403`, verify that the
`/health` path is excluded from your Access policy, or test with service token
headers:

```sh
curl -s \
  -H "CF-Access-Client-Id: <your-client-id>" \
  -H "CF-Access-Client-Secret: <your-client-secret>" \
  https://capture.acme.example.com/health
```

### 1.6 Wrangler Configuration Reference

The production `worker/wrangler.toml` ships with these bindings:

| Field             | Value                            | Notes                              |
| :---------------- | :------------------------------- | :--------------------------------- |
| `name`            | `session-capture`                | Prefix with org name for client deploys. |
| `main`            | `src/index.ts`                   | Worker entrypoint.                 |
| R2 binding        | `TRANSCRIPTS`                    | Code references `env.TRANSCRIPTS`. |
| R2 bucket         | `session-capture-transcripts`    | Must match the bucket you created. |
| D1 binding        | `DB`                             | Code references `env.DB`.          |
| D1 database       | `session-capture`                | Must match the database you created. |
| `database_id`     | *(empty — must be populated)*    | From `wrangler d1 create` output.  |
| `migrations_dir`  | `migrations`                     | Relative to `wrangler.toml`.       |

---

## Part 2: Developer Onboarding

### 2.1 Credential Distribution

Before developers can run the install script, they need three values from the
operator:

| Value                      | Source                                           |
| :------------------------- | :----------------------------------------------- |
| **Endpoint URL**           | The Worker's public URL (from Section 1.4).      |
| **CF-Access-Client-Id**    | From the Service Token created in Section 1.2.   |
| **CF-Access-Client-Secret**| From the Service Token created in Section 1.2.   |

**Distribute these values via a secure channel:**

- **1Password** or similar password manager (preferred — share a vault item).
- **HashiCorp Vault** or equivalent secrets manager.
- **Encrypted email** (PGP/S-MIME) as a last resort.

Do not send credentials in plaintext over Slack, email, or any unencrypted
channel.

### 2.2 Install Script

Each developer runs the install script from a clone of the repository:

```sh
git clone <repo-url> session-capture
cd session-capture
./hooks/install.sh
```

The script prompts for:

1. Ingest endpoint URL (e.g. `https://capture.acme.example.com`)
2. CF Access Client ID
3. CF Access Client Secret

**What the install script does:**

1. Creates `~/.session-capture/` directory structure.
2. Writes `~/.session-capture/config` with the three values (shell-sourceable format).
3. Sets `chmod 600` on the config file (owner-read-only).
4. Creates `~/.session-capture/cache/` for SessionStart metadata caching.
5. Copies hook scripts to `~/.session-capture/hooks/`.
6. Verifies connectivity by hitting `GET /health` on the endpoint.
7. Prints a Claude Code settings JSON snippet.

**Important:** The install script does **not** modify Claude Code settings
automatically. It prints the JSON that the developer must paste into
`~/.claude/settings.json` under the `hooks` key. This is a deliberate safety
measure — Claude Code settings are user-controlled.

### 2.3 Config File

The install script creates `~/.session-capture/config` with this format:

```sh
SC_ENDPOINT="https://capture.acme.example.com"
SC_CLIENT_ID="abc123.access"
SC_CLIENT_SECRET="secret-value-here"
```

- **Location:** `~/.session-capture/config`
- **Permissions:** `chmod 600` (owner read/write only).
- **Format:** Shell-sourceable. The hook scripts source this file at runtime
  via `. ~/.session-capture/config`.

### 2.4 Verification

After installation, verify the end-to-end flow:

#### Step 1: Confirm hook configuration

Check that Claude Code settings include the hooks:

```sh
cat ~/.claude/settings.json | grep -A5 hooks
```

#### Step 2: Trigger a test session

1. Open Claude Code in any project directory.
2. Send a simple prompt (e.g. "What is 2+2?").
3. End the session (Ctrl+D or `/exit`).

#### Step 3: Confirm upload

Check the dedup ledger for the session ID:

```sh
cat ~/.session-capture/uploaded.log
```

If the session ID appears, the upload succeeded. If the file is empty or
missing, check troubleshooting (Section 2.6).

You can also verify server-side by checking D1 directly (operator only):

```sh
wrangler d1 execute session-capture --remote --command "SELECT session_id, project, timestamp_start FROM sessions ORDER BY ingested_at DESC LIMIT 5;"
```

### 2.5 Dedup Ledger

The file `~/.session-capture/uploaded.log` is an append-only text file with one
session ID per line. It serves as the local deduplication guard:

- **SessionEnd hook:** Checks this file before uploading. If the session ID is
  already present, the hook skips the upload and exits.
- **Catch-up prompt:** Reads this file to determine which sessions have already
  been uploaded.
- **Format:** Plain text, one UUID per line. No headers or delimiters.

This file should not be manually edited. If it becomes corrupted, delete it —
the Worker's `INSERT OR IGNORE` ensures that re-uploading an existing session
is harmless.

### 2.6 Catch-Up Prompt

If sessions were missed (e.g. hooks were not yet installed, network was down at
session end), use the catch-up mechanism:

1. Open Claude Code.
2. Run the catch-up prompt:

```
/prompts/catchup.md
```

Or paste the contents of `prompts/catchup.md` into Claude Code.

The prompt instructs Claude Code to:

1. Read `~/.session-capture/uploaded.log` to find already-uploaded sessions.
2. Scan local session directories for JSONL transcript files.
3. Upload any sessions not in the ledger.
4. Update the ledger for each successful upload.
5. Report a summary (uploaded N, skipped M, failed K).

### 2.7 How Hooks Work

Understanding the hook lifecycle helps with troubleshooting:

- **SessionStart hook:** Fires when a Claude Code session begins. Reads
  `session_id` and `model` from stdin JSON. Caches them to
  `~/.session-capture/cache/{session_id}.start`. Exits immediately.

- **SessionEnd hook:** Fires when a session ends. Reads `session_id`,
  `transcript_path`, `cwd`, and `session_end_source` from stdin JSON. Checks
  the dedup ledger. If not already uploaded, constructs a JSON envelope with
  the transcript and metadata, then POSTs it to the ingest endpoint.

**Key behaviors:**

- Hooks are written in **POSIX sh** for macOS and Linux compatibility.
- Hooks **always exit 0**. Errors are logged to stderr only. A broken hook
  must never interfere with Claude Code.
- The SessionEnd upload runs in a **background subshell** (`( ... ) &`) so
  Claude Code is not blocked waiting for the network request. There is zero
  impact on session latency.

### 2.8 Troubleshooting

#### Hook not firing

| Symptom | Cause | Fix |
| :------ | :---- | :-- |
| No `.start` cache file created after starting a session. | Hooks not configured in Claude Code settings. | Verify `~/.claude/settings.json` contains the hook entries printed by the install script. |
| Hook entry exists in settings but still not firing. | Hook script not executable or wrong path. | Run `ls -la ~/.session-capture/hooks/` and confirm scripts are executable (`-rwxr-xr-x`). Re-run `chmod +x ~/.session-capture/hooks/*.sh` if needed. |
| Hook fires but silently does nothing. | Config file missing or unreadable. | Verify `~/.session-capture/config` exists and has `chmod 600`. Run `. ~/.session-capture/config && echo $SC_ENDPOINT` to confirm it sources correctly. |

#### Authentication failures (401 / 403)

| Symptom | Cause | Fix |
| :------ | :---- | :-- |
| `curl` returns HTTP 401. | Missing or invalid CF Access headers. | Verify `SC_CLIENT_ID` and `SC_CLIENT_SECRET` in `~/.session-capture/config` match the values from the Cloudflare Access Service Token. |
| `curl` returns HTTP 403. | Service Token revoked or Access policy misconfigured. | Check the Cloudflare Zero Trust dashboard: confirm the Service Token is active and the Access policy includes Service Token auth for the application domain. |
| Works via `curl` but hook gets 401. | Config file has trailing whitespace or newlines in values. | Re-run the install script or manually edit the config file to remove extra whitespace. |

#### Upload timeouts

| Symptom | Cause | Fix |
| :------ | :---- | :-- |
| Upload never completes; session ID does not appear in `uploaded.log`. | Network connectivity issue or endpoint unreachable. | Test manually: `curl -s https://capture.acme.example.com/health`. If it fails, check DNS, VPN, and firewall rules. |
| Upload times out for large sessions only. | Transcript exceeds 10 MB limit or slow network. | The Worker rejects payloads >10 MB with HTTP 413. Check transcript size: `wc -c ~/.claude/sessions/<session_id>.jsonl`. Large sessions may need the catch-up prompt (which runs in Claude Code with better tooling). |

#### Background upload issues

| Symptom | Cause | Fix |
| :------ | :---- | :-- |
| Session not captured, but no errors visible. | Background subshell was killed (e.g. terminal closed immediately after session end). | Run the catch-up prompt to upload missed sessions. This is by design — the catch-up mechanism is the safety net for orphaned background uploads. |
| Multiple sessions missing from `uploaded.log`. | Hook is failing silently (errors go to stderr, which may not be visible). | Test the hook manually by running `echo '{"session_id":"test","transcript_path":"/dev/null","cwd":"/tmp","session_end_source":"test"}' | sh ~/.session-capture/hooks/session-end.sh 2>&1` and inspect any stderr output. |

#### Large transcript rejections

| Symptom | Cause | Fix |
| :------ | :---- | :-- |
| Worker returns HTTP 413 Payload Too Large. | The JSON envelope (transcript + metadata) exceeds 10 MB. | This is a hard limit. Sessions with extensive tool output (large file reads, verbose build logs) can produce transcripts >10 MB. These sessions are not capturable in v1. The catch-up prompt will also fail for the same session. |

#### Dedup ledger issues

| Symptom | Cause | Fix |
| :------ | :---- | :-- |
| Same session uploaded repeatedly. | `uploaded.log` was deleted or corrupted. | This is harmless — the Worker uses `INSERT OR IGNORE` and R2 PUT is idempotent. Recreate the file or let it rebuild naturally. |
| Session shows in `uploaded.log` but not in D1. | Upload returned 200 but was actually a network-level cache or proxy response. | Verify server-side: `wrangler d1 execute session-capture --remote --command "SELECT session_id FROM sessions WHERE session_id='<id>';"`. If missing, delete the session ID from `uploaded.log` and re-trigger via catch-up. |
