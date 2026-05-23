# Operations Runbook — claude-session-capture

**Sense and Motion** | GCP project: `gwr-gdocs` | Region: `northamerica-northeast1`

---

## System Overview

Two Cloud Functions (gen2, Node.js 20) back this system:

- **session-ingest** — receives raw JSONL via POST, stores `raw.jsonl` + `meta.json` in GCS
- **session-auth** — OAuth signup page; issues credentials and setup script to teammates

Storage bucket: `sam-session-capture`
IAM: domain-wide invoker for `senseandmotion.co`
Auth model: Google ID token (IAM) + `X-API-Key` header (Secret Manager)

Credentials live on each developer's machine at `~/.claude/session-capture/`.

---

## 1. Rotating the API Key

The API key is a secondary auth factor layered on top of Google IAM. Rotate it if it is
suspected to be compromised or as a periodic hygiene measure.

**Step 1 — Generate a new key.**

```bash
openssl rand -hex 32
```

Copy the output.

**Step 2 — Update Secret Manager via Terraform.**

```bash
cd /path/to/session-capture/terraform
export TF_VAR_api_key="<new-key>"
terraform apply -target=google_secret_manager_secret_version.api_key
```

Terraform creates a new secret version. The functions cache the key in memory per
instance, so all running instances need to be cold-started to pick it up:

```bash
gcloud run services update session-ingest \
  --region northamerica-northeast1 \
  --project gwr-gdocs \
  --set-env-vars CACHE_BUST=$(date +%s)

gcloud run services update session-auth \
  --region northamerica-northeast1 \
  --project gwr-gdocs \
  --set-env-vars CACHE_BUST=$(date +%s)
```

(The env var value does not matter; touching the config forces a redeploy and clears
the in-memory cache.)

**Step 3 — Redistribute to the team.**

Each teammate must update their local credential file. The easiest path is to
re-run the auth page:

```
bash configure-hook.sh
```

Then visit the printed URL, sign in, and run the one-liner. This overwrites
`~/.claude/session-capture/api-key` with the new value.

Alternatively, update it manually:

```bash
echo '<new-key>' > ~/.claude/session-capture/api-key
chmod 600 ~/.claude/session-capture/api-key
```

**Note:** Until a teammate updates their key, their uploads will receive HTTP 401 and
silently fail. Sessions are not lost — the hook skips them and will not retry (they
are not added to `uploaded.log`). A catch-up run after updating the key will recover
them:

```bash
bash ~/.claude/session-capture/hook.sh --catch-up
```

---

## 2. Rotating OAuth Credentials

**When to rotate:**

- OAuth client secret is suspected to be exposed
- The GCP project's OAuth consent screen is reconfigured
- Periodic security policy requirement

**Step 1 — Create a new OAuth client in the GCP Console.**

1. Go to: APIs & Services > Credentials > Create Credentials > OAuth client ID
2. Application type: **Web application**
3. Authorized redirect URIs: add the auth function URL + `/callback`
   (get it with `terraform output auth_url`)
4. Download or copy the new client ID and secret.

**Step 2 — Update the Terraform variables and apply.**

```bash
cd /path/to/session-capture/terraform
export TF_VAR_oauth_client_id="<new-client-id>"
export TF_VAR_oauth_client_secret="<new-client-secret>"
terraform apply \
  -target=google_secret_manager_secret_version.oauth_client_id \
  -target=google_secret_manager_secret_version.oauth_client_secret
```

Then force a cold start of the auth function to clear its in-memory credential cache:

```bash
gcloud run services update session-auth \
  --region northamerica-northeast1 \
  --project gwr-gdocs \
  --set-env-vars CACHE_BUST=$(date +%s)
```

**Step 3 — Team re-auth.**

All existing refresh tokens issued under the old client are now invalid. Every
teammate must re-authenticate:

```bash
bash configure-hook.sh
# visit the printed URL, sign in, run the one-liner
```

This overwrites `~/.claude/session-capture/{client-id,client-secret,refresh-token}`.

---

## 3. Monitoring

**View recent function logs:**

```bash
# Ingest function — last 50 entries
gcloud functions logs read session-ingest \
  --region northamerica-northeast1 \
  --project gwr-gdocs \
  --limit 50

# Auth function
gcloud functions logs read session-auth \
  --region northamerica-northeast1 \
  --project gwr-gdocs \
  --limit 50
```

**Stream logs live:**

```bash
gcloud beta run services logs tail session-ingest \
  --region northamerica-northeast1 \
  --project gwr-gdocs
```

**Check bucket contents:**

```bash
# List all sessions (most recent first)
gcloud storage ls --recursive gs://sam-session-capture/sessions/ \
  | grep meta.json \
  | sort -r \
  | head -20

# List sessions for a specific project
gcloud storage ls gs://sam-session-capture/sessions/<project-slug>/
```

**Verify a specific session was captured:**

```bash
# Read metadata for a session
gcloud storage cat gs://sam-session-capture/sessions/<project>/<ts>_<id>/meta.json
```

A successful capture shows `messageCount`, `startTime`, `endTime`, and `toolUses`.

**Check function status:**

```bash
gcloud functions describe session-ingest \
  --region northamerica-northeast1 \
  --project gwr-gdocs \
  --format="value(state,url)"

gcloud functions describe session-auth \
  --region northamerica-northeast1 \
  --project gwr-gdocs \
  --format="value(state,url)"
```

State should be `ACTIVE`. If it shows `FAILED` or `UNKNOWN`, check recent logs.

---

## 4. Scaling Considerations

**Current resource allocation (both functions):**

```
Memory:  256 MB
Timeout: 60 seconds
```

**When to increase memory:**

The ingest function loads the entire transcript into memory to extract metadata.
Large sessions (many tool calls, long conversations) can approach or exceed 256 MB.
If you see OOM errors in logs (`Memory limit of 256 MiB exceeded`), bump to 512 MB
or 1 GiB:

```hcl
# terraform/main.tf — service_config block for google_cloudfunctions2_function.ingest
available_memory = "512M"  # or "1G"
```

Then `terraform apply`.

**When to increase timeout:**

The 60-second limit covers uploading one session to GCS. This is generous for normal
transcripts. If you begin batching or post-processing transcripts in the function
(e.g., embedding generation), increase accordingly — up to 3600s for gen2 functions.

**Cloud Run concurrency:**

Cloud Functions gen2 runs on Cloud Run. Default concurrency is 80 requests per
instance. Session ingestion is not CPU-bound so the default is fine. If you see
high latency under load, the platform will scale out new instances automatically.
No manual configuration needed unless you want to cap costs with `max-instances`:

```bash
gcloud run services update session-ingest \
  --region northamerica-northeast1 \
  --project gwr-gdocs \
  --max-instances 10
```

---

## 5. Disaster Recovery

**Accidental object overwrite:**

The bucket has versioning enabled. Every write creates a new object version; no data
is ever truly deleted by an overwrite.

List versions of an object:

```bash
gcloud storage ls --all-versions \
  gs://sam-session-capture/sessions/<project>/<ts>_<id>/raw.jsonl
```

Output includes a generation number. Restore a previous version by copying it:

```bash
gcloud storage cp \
  "gs://sam-session-capture/sessions/<project>/<ts>_<id>/raw.jsonl#<generation>" \
  gs://sam-session-capture/sessions/<project>/<ts>_<id>/raw.jsonl
```

**Accidental bucket deletion:**

The bucket itself is not protected by a Terraform lifecycle prevent_destroy rule.
If deleted, recreate it with `terraform apply` — the bucket resource will be
re-provisioned. Historical data will be gone unless you have out-of-band backups.
Consider adding to `main.tf`:

```hcl
lifecycle {
  prevent_destroy = true
}
```

**Terraform state recovery:**

State is stored locally at `terraform/terraform.tfstate`. A backup is written to
`terraform/terraform.tfstate.backup` on every apply.

If `terraform.tfstate` is lost, restore from backup:

```bash
cp terraform/terraform.tfstate.backup terraform/terraform.tfstate
```

If both are lost, import existing resources manually. Key resources and their
import addresses:

```bash
# Bucket
terraform import google_storage_bucket.sessions sam-session-capture

# Service account
terraform import google_service_account.ingest \
  projects/gwr-gdocs/serviceAccounts/session-ingest-sa@gwr-gdocs.iam.gserviceaccount.com

# Secrets (import the secret, then re-apply to create current version)
terraform import google_secret_manager_secret.api_key \
  projects/gwr-gdocs/secrets/session-capture-api-key
```

For production use, migrate state to a GCS backend to avoid local state loss.

---

## 6. Adding and Removing Users

**Current access model:**

IAM bindings grant `roles/run.invoker` to `domain:senseandmotion.co`. Any user
with a `@senseandmotion.co` Google Workspace account can invoke the functions.
There is no per-user provisioning step beyond running the auth page flow.

**To restrict access to a specific group** (rather than the whole domain):

1. Create a Google Group (e.g., `claude-capture-users@senseandmotion.co`)
2. Change the IAM member in `terraform/main.tf`:

```hcl
# Replace:
member = "domain:${var.workspace_domain}"
# With:
member = "group:claude-capture-users@senseandmotion.co"
```

3. `terraform apply`
4. Add/remove members in the Google Group admin console.

**To revoke a specific user:**

There is no per-user revocation for the shared API key. Options:

- **Soft revocation**: Remove the user from the invoker group (if group-based IAM
  is in place). Their Google ID token will be rejected at the Cloud Run layer.
- **Hard revocation**: Rotate the API key (see section 1). The user's locally stored
  key becomes invalid. If they still have a valid Workspace account, they could
  re-auth to get a new key — so combine this with group-based IAM if needed.
- **Refresh token expiry**: Google refresh tokens for OAuth clients with
  `access_type=offline` expire after 6 months of non-use, or if the user revokes
  access in their Google Account settings. No admin action needed for natural expiry.

---

## 7. Updating Function Code

Terraform uses the MD5 hash of the source zip (`source.zip`) to name the GCS object.
When any file under `functions/` changes, the archive hash changes, Terraform detects
a new object is needed, and redeploys both functions.

**Standard deploy:**

```bash
cd /path/to/session-capture/terraform
export TF_VAR_api_key="..."
export TF_VAR_oauth_client_id="..."
export TF_VAR_oauth_client_secret="..."
terraform apply
```

Terraform will show a replace for `google_storage_bucket_object.function_source` and
in-place updates for both `google_cloudfunctions2_function` resources.

**Failed deploy / tainted resources:**

If a Cloud Function deploy fails mid-apply, Terraform may mark the resource as
tainted. On the next apply it will destroy and recreate the function, causing a brief
outage (typically seconds — Cloud Run keeps the old revision serving until the new one
is healthy). To check for tainted resources:

```bash
terraform show | grep -A2 "tainted"
```

To manually taint and force a replace:

```bash
terraform taint google_cloudfunctions2_function.ingest
terraform apply
```

**Note:** The `session_capture` in-memory API key cache (`cachedApiKey`) and OAuth
credential cache (`cachedCredentials`) are cleared on cold start. A code redeploy
always produces a cold start.

---

## 8. Common gcloud Commands

```bash
# List all captured sessions (newest first)
gcloud storage ls --recursive gs://sam-session-capture/sessions/ \
  | grep 'meta\.json$' | sort -r

# Read a session's metadata
gcloud storage cat gs://sam-session-capture/sessions/<project>/<ts>_<id>/meta.json

# Read a session's raw transcript
gcloud storage cat gs://sam-session-capture/sessions/<project>/<ts>_<id>/raw.jsonl

# Check function status and URLs
gcloud functions list --project gwr-gdocs --region northamerica-northeast1

# View last 100 ingest log lines
gcloud functions logs read session-ingest \
  --project gwr-gdocs --region northamerica-northeast1 --limit 100

# View logs since a specific time
gcloud functions logs read session-ingest \
  --project gwr-gdocs --region northamerica-northeast1 \
  --start-time "2024-01-01T00:00:00Z"

# Check IAM bindings on the ingest Cloud Run service
gcloud run services get-iam-policy session-ingest \
  --region northamerica-northeast1 --project gwr-gdocs

# Check IAM bindings on the auth Cloud Run service
gcloud run services get-iam-policy session-auth \
  --region northamerica-northeast1 --project gwr-gdocs

# List secret versions
gcloud secrets versions list session-capture-api-key --project gwr-gdocs

# View bucket versioning status
gcloud storage buckets describe gs://sam-session-capture \
  --format="value(versioning)"

# Count sessions in bucket
gcloud storage ls gs://sam-session-capture/sessions/**meta.json \
  | wc -l

# Get current Terraform outputs (ingest URL, auth URL)
terraform -chdir=/path/to/session-capture/terraform output
```
