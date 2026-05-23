# Claude Session Capture

Automatic capture of Claude Code session transcripts to Google Cloud Storage for
future search, embedding, and querying.

**GCP project:** `gwr-gdocs`
**GitHub:** `github.com/senseandmotion/claude-session-capture`
**Maintained by:** Sense and Motion (Sam)

---

## Table of Contents

1. [Overview](#overview)
2. [Architecture](#architecture)
3. [Prerequisites](#prerequisites)
4. [Deployment](#deployment)
5. [User Setup](#user-setup)
6. [How It Works](#how-it-works)
7. [Authentication Model](#authentication-model)
8. [Token Expiry and Refresh](#token-expiry-and-refresh)
9. [Catch-up and Backfill](#catch-up-and-backfill)
10. [Troubleshooting](#troubleshooting)
11. [File Reference](#file-reference)
12. [Infrastructure Details](#infrastructure-details)
13. [Planned Future Work](#planned-future-work)

---

## Overview

Every Claude Code session produces a JSONL transcript file on the developer's
machine. This system captures those transcripts automatically at session end and
stores them in a central GCS bucket, where they can later be embedded, indexed,
and queried.

The capture pipeline has two parts:

- **Cloud side** — two Cloud Functions (gen2, Node.js 20) handle authentication
  and ingest. A GCS bucket stores the raw transcripts and extracted metadata.
  Secrets live in Secret Manager.

- **Local side** — a shell script wired to the Claude Code `Stop` hook runs at
  the end of every session. It exchanges the user's OAuth refresh token for a
  short-lived ID token and POSTs the transcript to the ingest endpoint.

No data leaves the machine until the session ends, and no credentials are sent
to any third party — all auth flows through Google's own OAuth 2.0 infrastructure
against the `senseandmotion.co` Workspace domain.

---

## Architecture

```
+----------------------------------------------------------+
|  Developer machine                                       |
|                                                          |
|  Claude Code                                             |
|    |                                                     |
|    | Stop hook fires at session end                      |
|    v                                                     |
|  ~/.claude/session-capture/hook.sh                       |
|    |  reads transcript path from stdin (JSON)            |
|    |  checks ~/.claude/session-capture/uploaded.log      |
|    |  calls Google token endpoint with refresh_token     |
|    |  receives short-lived id_token                      |
|    v                                                     |
|  POST https://<region>-gwr-gdocs.cloudfunctions.net/...  |
|    headers: Authorization: Bearer <id_token>             |
|             X-API-Key: <shared api key>                  |
|    body:    raw JSONL transcript                         |
+----------------------------------------------------------+
                          |
                          | HTTPS
                          v
+----------------------------------------------------------+
|  Google Cloud (gwr-gdocs, northamerica-northeast1)       |
|                                                          |
|  Cloud Run IAM                                           |
|    checks: id_token belongs to senseandmotion.co domain  |
|                          |                               |
|                          v                               |
|  Cloud Function: session-ingest                          |
|    checks: X-API-Key header matches Secret Manager value |
|    extracts metadata from JSONL                          |
|    writes to GCS:                                        |
|      sessions/<project>/<ts>_<id>/raw.jsonl              |
|      sessions/<project>/<ts>_<id>/meta.json              |
|                          |                               |
|                          v                               |
|  GCS bucket: sam-session-capture (versioned)             |
|                                                          |
|  Cloud Function: session-auth                            |
|    GET /          -> OAuth consent page                  |
|    GET /callback  -> exchanges code for refresh token,   |
|                      returns base64-encoded setup script |
|                                                          |
|  Secret Manager                                          |
|    session-capture-api-key                               |
|    session-capture-oauth-client-id                       |
|    session-capture-oauth-client-secret                   |
|                                                          |
|  Service account: session-ingest-sa                      |
|    roles/storage.objectCreator on bucket                 |
|    roles/secretmanager.secretAccessor on all 3 secrets   |
+----------------------------------------------------------+
```

### Component summary

| Component                  | Purpose                                                   |
|----------------------------|-----------------------------------------------------------|
| `session-ingest` function  | Receives JSONL, validates auth, writes raw + meta to GCS  |
| `session-auth` function    | OAuth signup flow; issues setup script to new users       |
| `sam-session-capture` GCS  | Durable, versioned storage for transcripts and metadata   |
| Secret Manager (3 secrets) | API key, OAuth client ID, OAuth client secret             |
| `session-ingest-sa`        | Least-privilege service account for both functions        |
| `hook.sh`                  | Local shell script — the Claude Code Stop hook            |
| `uploaded.log`             | Local log of uploaded transcript paths (dedup guard)      |

---

## Prerequisites

Before deploying, ensure the following are in place.

### GCP

- A GCP project with billing enabled (`gwr-gdocs`).
- Your user account must have at minimum `roles/editor` or the individual roles
  required to create Cloud Functions, GCS buckets, service accounts, Secret
  Manager secrets, and IAM bindings.
- The GCP org policy `constraints/iam.allowedPolicyMemberTypes` must permit
  `DOMAIN` members. This is needed for the domain-wide Cloud Run IAM binding.
  (See [Troubleshooting](#troubleshooting) if it does not.)

### Tools (local)

- **Terraform** >= 1.5
- **gcloud CLI** authenticated as an account with sufficient project permissions:
  ```
  gcloud auth application-default login
  gcloud config set project gwr-gdocs
  ```
- **jq** — used by the hook script for JSON parsing.
- **curl** — used by the hook script for HTTP calls.

### OAuth client ID (manual step — must be done before Terraform)

Terraform cannot create an OAuth 2.0 client ID because the GCP provider does
not support it. You must create one manually before running `terraform apply`.

1. Open the GCP console: **APIs & Services > Credentials**
   (https://console.cloud.google.com/apis/credentials?project=gwr-gdocs)
2. Click **Create Credentials > OAuth client ID**.
3. If prompted to configure the consent screen first:
   - User type: **Internal** (Workspace users only — this is important).
   - App name: `Session Capture`
   - Support email: `geoff@senseandmotion.co`
   - Save and return to Credentials.
4. Application type: **Web application**.
5. Name: `session-capture` (or any label you prefer).
6. Under **Authorized redirect URIs**, add the `session-auth` function URL with
   the `/callback` path appended:
   ```
   https://northamerica-northeast1-gwr-gdocs.cloudfunctions.net/session-auth/callback
   ```
   If you do not yet know the URL (first deploy), you can add it after the first
   `terraform apply` and update it in the console. The auth function will not
   work until the redirect URI is registered.
7. Click **Create** and note the **Client ID** and **Client Secret**. You will
   pass these to Terraform as environment variables.

---

## Deployment

All infrastructure is managed by Terraform in the `terraform/` directory.

### Step 1 — Prepare variables

Sensitive variables are never stored in files. Pass them as environment
variables at apply time.

```bash
export TF_VAR_api_key="$(openssl rand -hex 32)"
export TF_VAR_oauth_client_id="<client-id-from-console>"
export TF_VAR_oauth_client_secret="<client-secret-from-console>"
```

Keep the value of `TF_VAR_api_key` somewhere safe (e.g., 1Password). It is
written into Secret Manager by Terraform and will be embedded in the setup
script delivered to each user during onboarding.

Non-sensitive defaults are already set in `terraform/variables.tf` and
mirrored in `terraform/terraform.tfvars.example`. You do not need a
`terraform.tfvars` file unless you want to override defaults.

### Step 2 — Initialize and apply

```bash
cd terraform
terraform init
terraform plan
terraform apply
```

Terraform will:

1. Enable all required GCP APIs.
2. Create the `session-ingest-sa` service account.
3. Create three Secret Manager secrets and write the provided values.
4. Grant the service account `secretAccessor` on each secret.
5. Create the `sam-session-capture` GCS bucket with versioning enabled.
6. Grant the service account `objectCreator` on the bucket.
7. Zip the `functions/` directory and upload it to a staging bucket.
8. Deploy the `session-ingest` Cloud Function (gen2, Node.js 20, 256 MB, 60 s).
9. Deploy the `session-auth` Cloud Function with OAuth env vars wired in.
10. Bind `domain:senseandmotion.co` to `roles/run.invoker` on both Cloud Run
    services (the underlying resource for gen2 functions).

On completion, Terraform prints two URLs:

```
ingest_url = "https://northamerica-northeast1-gwr-gdocs.cloudfunctions.net/session-ingest"
auth_url   = "https://northamerica-northeast1-gwr-gdocs.cloudfunctions.net/session-auth"
```

### Step 3 — Register the OAuth redirect URI

If this is your first deploy, go back to the OAuth client in the GCP console
and add the `/callback` redirect URI now (see Prerequisites step 6).

### Step 4 — Verify

```bash
# Health-check the ingest endpoint (should return 401 without a valid key)
curl -s -o /dev/null -w "%{http_code}" \
  https://northamerica-northeast1-gwr-gdocs.cloudfunctions.net/session-ingest

# Open the auth page in a browser
open "$(terraform -chdir=terraform output -raw auth_url)"
```

### Re-deploying after code changes

Terraform detects function source changes via the MD5 hash of the zip file.
Simply run `terraform apply` again; it will upload new source and redeploy only
the changed functions.

---

## User Setup

Every teammate who wants their sessions captured goes through a one-time
onboarding flow. The flow is entirely self-service after the infrastructure is
deployed.

### Onboarding steps

1. **Get the auth URL.** Either run:
   ```bash
   bash configure-hook.sh
   ```
   from the repo root (requires Terraform state), or ask an admin for the URL.
   It will look like:
   ```
   https://northamerica-northeast1-gwr-gdocs.cloudfunctions.net/session-auth
   ```

2. **Visit the URL in a browser.** You will see a "Sign in with Google" page.
   Click the button and sign in with your `senseandmotion.co` Google account.
   The OAuth consent screen is scoped to `openid email` — no drive, calendar,
   or other access is requested.

3. **Run the one-liner.** After successful sign-in, the page displays a command:
   ```bash
   echo '<base64-encoded-script>' | base64 -d | bash
   ```
   Copy and run it in your terminal.

### What the one-liner does

The base64 payload is a bash script (`buildSetupScript` in `functions/auth.js`)
that:

1. Creates `~/.claude/session-capture/` with mode `700`.
2. Writes six credential files (mode `600` each):
   - `refresh-token` — your personal OAuth refresh token
   - `client-id` — the OAuth client ID
   - `client-secret` — the OAuth client secret
   - `api-key` — the shared ingest API key
   - `ingest-url` — the `session-ingest` function URL
   - `auth-url` — the `session-auth` function URL (for re-auth error messages)
3. Creates `uploaded.log` (empty, if not already present).
4. Writes `hook.sh` to `~/.claude/session-capture/hook.sh` and makes it
   executable.
5. Patches `~/.claude/settings.json` using `jq` to add a `Stop` hook entry
   that runs `bash $HOME/.claude/session-capture/hook.sh`.
6. Runs `hook.sh --catch-up` to upload any sessions that predate onboarding.

After this, every Claude Code session will be captured automatically at the
moment you close it (or use `/exit`).

---

## How It Works

### Normal hook flow

When a Claude Code session ends, Claude fires the `Stop` hook and pipes a JSON
object to `hook.sh` on stdin. The JSON includes:

```json
{
  "transcript_path": "/Users/you/.claude/projects/my-project/abc123.jsonl",
  "cwd": "/Users/you/dev/my-project",
  "session_id": "abc123"
}
```

`hook.sh` processes this as follows:

```
hook.sh receives JSON on stdin
  |
  +-- jq extracts transcript_path, cwd, session_id
  |
  +-- checks uploaded.log for transcript_path
  |     if found: exit 0 (already captured)
  |
  +-- calls get_id_token()
  |     POST https://oauth2.googleapis.com/token
  |       grant_type=refresh_token
  |       client_id, client_secret, refresh_token from credential files
  |     returns id_token (JWT, ~1 hour TTL)
  |     if empty: prints warning to stderr, exit 0
  |
  +-- calls upload_session()
  |     POST $INGEST_URL
  |       Authorization: Bearer <id_token>
  |       X-API-Key: <api_key>
  |       Content-Type: application/octet-stream
  |       body: raw JSONL bytes from transcript_path
  |       query params: project=<dirname of cwd>, session_id=<session_id>
  |
  +-- on HTTP 200: appends transcript_path to uploaded.log
  +-- on HTTP 401: prints re-auth warning to stderr
  +-- on other error: silent failure (does not block Claude)
```

The hook exits 0 in all cases. A capture failure never blocks the user.

### Ingest function flow

When the `session-ingest` function receives a POST:

1. Validates the `X-API-Key` header against the Secret Manager value (cached
   in-process after first access).
2. Parses the request body as JSONL. Accepts `application/json` (with `content`
   field), `application/octet-stream`, or raw string body.
3. Calls `extractMetadata()` to count messages, tally tool uses, and find start
   and end timestamps.
4. Writes two objects to GCS under `sessions/<project>/<timestamp>_<8-char-id>/`:
   - `raw.jsonl` — verbatim transcript content
   - `meta.json` — extracted metadata plus `capturedAt`, `storagePath`,
     `sessionId`, `project`
5. Returns `{ ok: true, path, messages }`.

---

## Authentication Model

The system uses three layers of authentication, from outermost to innermost.

### Layer 1 — Cloud Run IAM (domain-wide)

Both Cloud Functions run on Cloud Run v2 under the hood. Terraform binds
`domain:senseandmotion.co` to `roles/run.invoker` on both services.

This means any valid Google identity in the `senseandmotion.co` Workspace
domain can invoke the functions. The caller proves identity by presenting a
Google-signed ID token in the `Authorization: Bearer` header. The hook obtains
this token by exchanging the user's OAuth refresh token at
`https://oauth2.googleapis.com/token`.

**Why not `allUsers`?** The GCP organization policy on this project enforces
`constraints/iam.allowedPolicyMemberTypes`, which blocks `allUsers` and
`allAuthenticatedUsers`. Even if it did not, granting public access to the
ingest endpoint would be inappropriate.

### Layer 2 — API key (shared, write-only ingest)

The `session-ingest` function additionally requires an `X-API-Key` header
matching the secret stored in Secret Manager (`session-capture-api-key`).

This is a belt-and-suspenders check: even if an attacker somehow obtained a
valid domain JWT, they would still need the API key to write data. The API key
is shared across all users because this endpoint is write-only — there is no
sensitive data to read, only transcripts to append. The future query and search
layer will use tighter, per-user authentication.

### Layer 3 — OAuth refresh token (per-user, for ID token exchange)

Each user holds a personal OAuth refresh token in
`~/.claude/session-capture/refresh-token`. This token is scoped to
`openid email` only. Its purpose is solely to obtain a short-lived ID token for
each upload; it does not grant access to any Google service other than identity
verification.

The refresh token is obtained once via the `session-auth` function's OAuth
consent flow and stored locally. It auto-renews on every use. See
[Token Expiry and Refresh](#token-expiry-and-refresh).

### Why a shared API key is acceptable here

The ingest endpoint is append-only. The worst a compromised API key enables is
writing garbage sessions to the bucket. It cannot read existing sessions, modify
infrastructure, or access any other GCP resource. The query and search layer
planned for the future will authenticate callers individually before returning
session data.

---

## Token Expiry and Refresh

### ID tokens (short-lived)

The ID token obtained from `oauth2.googleapis.com/token` has a TTL of about one
hour. `hook.sh` fetches a fresh ID token on every invocation — there is no
caching. This means a token obtained during one session cannot be replayed later.

### Refresh tokens (long-lived)

OAuth refresh tokens issued by Google for Workspace internal apps do not expire
on a fixed schedule. They remain valid as long as they are used at least once
every six months. Every time the hook runs and calls `get_id_token()`, the
refresh token is exercised and its six-month inactivity clock resets.

A developer who goes more than six months without running a Claude Code session
will find their refresh token expired. They will see this on stderr when the
hook next runs:

```
Session capture auth expired. Re-auth at https://.../session-auth
```

To re-authenticate, revisit the auth URL, sign in again, and run the new
one-liner. The new one-liner will overwrite the credential files and append
`--catch-up` to upload anything missed during the gap.

Note: if the OAuth client credentials themselves are rotated (unlikely), all
users must re-authenticate simultaneously.

---

## Catch-up and Backfill

### uploaded.log

`~/.claude/session-capture/uploaded.log` is a plain-text file with one absolute
path per line, each path being a transcript that has already been uploaded.
Before every upload attempt, `hook.sh` checks whether the transcript path
appears in this log. If it does, the upload is skipped. This makes uploads
idempotent — re-running the hook or catch-up mode on the same transcript is safe.

### Catch-up mode

Running `hook.sh --catch-up` scans all JSONL files under
`~/.claude/projects/**/*.jsonl` and uploads any that are not already in
`uploaded.log`. This covers:

- Sessions that existed before onboarding.
- Sessions that failed to upload during a connectivity or auth outage.
- Any gap caused by a long period of token inactivity.

Catch-up is automatically triggered at the end of the onboarding one-liner,
so a new user's entire local session history is captured on first setup.

Catch-up mode extracts the project name from the path by stripping the
`~/.claude/projects/` prefix and the trailing filename, then converting the
path separators from dashes (Claude's project slug encoding) back to slashes.
The session ID is taken from the JSONL filename (without extension).

---

## Troubleshooting

### "Billing account not found" or API enable fails

Cloud Functions, Cloud Build, and Secret Manager all require billing. Verify
that a billing account is linked to `gwr-gdocs` in the GCP console under
**Billing**.

### IAM binding not taking effect

After `terraform apply`, IAM propagation can take 30–60 seconds. If a curl test
returns 403 immediately after deployment, wait a minute and retry.

### Cloud Build SA missing artifact registry permissions

Cloud Functions gen2 uses Cloud Build to package and deploy. The default
compute service account needs Artifact Registry permissions to push the built
container image. If deployment fails with a permission error, grant the
required roles:

```bash
PROJECT_NUM=$(gcloud projects describe gwr-gdocs --format='value(projectNumber)')
gcloud projects add-iam-policy-binding gwr-gdocs \
  --member="serviceAccount:${PROJECT_NUM}-compute@developer.gserviceaccount.com" \
  --role="roles/artifactregistry.writer"
gcloud projects add-iam-policy-binding gwr-gdocs \
  --member="serviceAccount:${PROJECT_NUM}-compute@developer.gserviceaccount.com" \
  --role="roles/artifactregistry.createOnPushWriter"
```

Terraform does not manage these roles because the default compute SA is
auto-created and not a Terraform resource.

### Org policy blocks allUsers / domain binding

If Terraform fails with a message about `constraints/iam.allowedPolicyMemberTypes`,
the org policy may not permit `DOMAIN` members. Contact the GCP org admin to
allow `DOMAIN` in the allowed member types list for this project.

### "Invalid or missing API key" (401 from ingest function)

The API key in `~/.claude/session-capture/api-key` does not match what is in
Secret Manager. This can happen if:

- The key was rotated in Terraform without re-running the user onboarding flow.
- The file was edited or corrupted locally.

Fix: have the user revisit the auth URL and re-run the setup one-liner.

### "Session capture auth expired" on stderr

The OAuth refresh token has exceeded six months of inactivity, or the OAuth
client credentials were rotated. The user must re-authenticate:

1. Visit the `session-auth` URL (printed in the error message).
2. Sign in with their `senseandmotion.co` account.
3. Run the one-liner shown on the page.

### hook.sh runs but nothing appears in GCS

Check that:

1. `jq` and `curl` are installed and on `PATH` when Claude Code runs hooks.
   (Claude may use a restricted environment. Test with a simple Stop hook that
   runs `which jq >&2`.)
2. The transcript path in the Stop event JSON is valid and the file exists.
3. The `uploaded.log` does not already contain the path (the session was
   previously uploaded).
4. The ingest URL in `~/.claude/session-capture/ingest-url` is correct.

---

## File Reference

| File                              | Purpose                                                         |
|-----------------------------------|-----------------------------------------------------------------|
| `functions/index.js`              | `session-ingest` Cloud Function: auth check, metadata extract, GCS write |
| `functions/auth.js`               | `session-auth` Cloud Function: OAuth consent page and callback, setup script generator |
| `functions/package.json`          | Node.js dependencies: `@google-cloud/storage`, `@google-cloud/secret-manager` |
| `terraform/main.tf`               | All GCP resources: APIs, service account, secrets, bucket, functions, IAM |
| `terraform/variables.tf`          | Input variable declarations with defaults                       |
| `terraform/outputs.tf`            | Outputs: `ingest_url`, `auth_url`, `service_account`, `bucket` |
| `terraform/terraform.tfvars.example` | Non-sensitive variable defaults; copy to `terraform.tfvars` if needed |
| `configure-hook.sh`               | Helper script: reads `auth_url` from Terraform output and prints onboarding instructions |
| `docs/OPERATIONS.md`              | Operations runbook: key rotation, monitoring, DR, common commands |

Files written to each user's machine (not in this repo):

| Path                                          | Purpose                                        |
|-----------------------------------------------|------------------------------------------------|
| `~/.claude/session-capture/hook.sh`           | The Stop hook script, generated by auth server |
| `~/.claude/session-capture/refresh-token`     | User's OAuth refresh token (mode 600)          |
| `~/.claude/session-capture/client-id`         | OAuth client ID (mode 600)                     |
| `~/.claude/session-capture/client-secret`     | OAuth client secret (mode 600)                 |
| `~/.claude/session-capture/api-key`           | Shared ingest API key (mode 600)               |
| `~/.claude/session-capture/ingest-url`        | Ingest function URL (mode 600)                 |
| `~/.claude/session-capture/auth-url`          | Auth function URL, used in error messages      |
| `~/.claude/session-capture/uploaded.log`      | One transcript path per line; dedup guard      |

---

## Infrastructure Details

| Property              | Value                                                              |
|-----------------------|--------------------------------------------------------------------|
| GCP project           | `gwr-gdocs`                                                        |
| Region                | `northamerica-northeast1` (Montreal)                               |
| GCS bucket            | `sam-session-capture`                                              |
| Ingest function name  | `session-ingest`                                                   |
| Auth function name    | `session-auth`                                                     |
| Service account       | `session-ingest-sa@gwr-gdocs.iam.gserviceaccount.com`              |
| Workspace domain      | `senseandmotion.co`                                                |
| Function runtime      | Node.js 20, 256 MB memory, 60 s timeout                           |
| Bucket storage class  | Standard, versioning enabled                                       |
| GCS object layout     | `sessions/<project>/<ISO-timestamp>_<8-char-session-id>/raw.jsonl` |
|                       | `sessions/<project>/<ISO-timestamp>_<8-char-session-id>/meta.json` |
| Secret IDs            | `session-capture-api-key`, `session-capture-oauth-client-id`, `session-capture-oauth-client-secret` |
| IAM invoker binding   | `domain:senseandmotion.co` -> `roles/run.invoker` on both functions |
| Function source bucket| `gwr-gdocs-gcf-source`                                             |

---

## Planned Future Work

The current system captures raw transcripts. The following work is planned to
make the data queryable and useful during active sessions.

**Vertex AI embeddings**
Run `text-embedding-005` over captured transcripts to generate semantic vectors.
Store embeddings alongside the raw JSONL in GCS (or in a vector store). This
enables similarity search: "find sessions where I debugged a Terraform IAM
problem" without needing exact keyword matches.

**Graph representation**
Model sessions as graphs: nodes for messages and tool calls, edges for the flow
of context. Tool usage patterns (e.g., repeated Read -> Edit -> Bash cycles)
can be extracted as subgraph features for clustering and retrieval.

**Query page**
A Cloud Function (or Cloud Run service) serving an HTML interface to browse,
search, and filter captured sessions. Authentication will use per-user OAuth,
not the shared API key, since this layer returns session content rather than
writing it.

**MCP server**
An MCP (Model Context Protocol) server that Claude can call during a session to
retrieve relevant past sessions. For example: "What did we decide about the
auth model last time?" would trigger a vector search over captured transcripts
and return the most relevant excerpts as context. This closes the loop: Claude
Code sessions generate the training data that future Claude Code sessions
consume.
