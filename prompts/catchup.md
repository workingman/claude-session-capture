# Catch-up: Scan and backfill missed sessions

You are running inside Claude Code. Your job is to find local Claude Code sessions that
were never uploaded to the session-capture endpoint, and upload them now.

Follow these steps exactly. Do not skip steps.

---

## Step 1 -- Read configuration

Read `~/.session-capture/config`. It contains shell variable assignments:

```
SC_ENDPOINT="https://..."
SC_CLIENT_ID="..."
SC_CLIENT_SECRET="..."
```

Extract the three values. If the file does not exist, stop and tell the user to run
`hooks/install.sh` first.

---

## Step 2 -- Read the dedup ledger

Read `~/.session-capture/uploaded.log`. Each line is a session_id that has already been
uploaded. If the file does not exist, treat it as empty (this is a first run).

Store the set of already-uploaded session IDs for comparison in Step 4.

---

## Step 3 -- Find local session transcripts

Claude Code stores session data under `~/.claude/projects/`. Each session has a
directory named by its session_id, containing a JSONL transcript file.

Run a shell command to find JSONL files:

```sh
find ~/.claude/projects -name '*.jsonl' -type f 2>/dev/null
```

Also check `~/.claude/todos/` and `~/.claude/sessions/` if they exist -- Claude Code
may use different paths across versions.

Each JSONL file path typically contains the session_id as a directory or filename
component. Extract session_id from the path (the UUID-shaped component).

---

## Step 4 -- Compute the diff

Compare the session IDs found on disk (Step 3) against the uploaded set (Step 2).
The difference is the set of sessions to upload.

If the diff is empty, print "All sessions already uploaded. Nothing to do." and stop.

Otherwise, print the count and proceed.

---

## Step 5 -- Upload each missed session

For each session to upload, do the following:

### 5a. Read the transcript

Read the JSONL file contents into a variable. If the file is larger than 9 MB, skip it
with a warning (the endpoint has a 10 MB envelope limit).

### 5b. Extract metadata from the transcript

Parse the JSONL file to extract these fields (check the first and last lines):

- `session_id` -- from the file path or transcript content
- `cwd` -- from transcript records (look for `"cwd"` key)
- `project_dir` -- from transcript records or `CLAUDE_PROJECT_DIR` references
- `permission_mode` -- from transcript records
- `model` / `model_at_start` -- from the first assistant message or session metadata
- `claude_code_version` -- from transcript records
- `session_end_source` -- if available; default to `"unknown"`
- `git_branch` -- if available
- `entrypoint` -- if available

For any field you cannot find, use an empty string `""`.

### 5c. Construct the JSON envelope

Build a JSON object matching this schema:

```json
{
  "hook": {
    "session_id": "<session_id>",
    "cwd": "<cwd>",
    "project_dir": "<project_dir>",
    "permission_mode": "<permission_mode>",
    "model_at_start": "<model>",
    "claude_code_version": "<version>",
    "session_end_source": "<source>",
    "git_branch": "<branch>",
    "entrypoint": "<entrypoint>"
  },
  "transcript": "<entire JSONL file as a single JSON-escaped string>"
}
```

The `transcript` field must be properly JSON-escaped (backslashes, quotes, newlines,
tabs, carriage returns).

### 5d. POST to the endpoint

Upload using curl:

```sh
curl -s -o /dev/null -w '%{http_code}' \
  --max-time 30 \
  -X POST \
  -H "Content-Type: application/json" \
  -H "CF-Access-Client-Id: $SC_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $SC_CLIENT_SECRET" \
  -d @/path/to/envelope.json \
  "$SC_ENDPOINT/ingest"
```

Write the envelope to a temp file first, then use `@file` syntax for curl.

### 5e. Record result

- **HTTP 200**: Append the session_id to `~/.session-capture/uploaded.log`
- **Any other code**: Log the error (session_id + HTTP code), but **continue** to the
  next session. Do not abort the batch.

Clean up temp files after each upload.

---

## Step 6 -- Print summary

After processing all sessions, print a summary:

```
Catch-up complete:
  Uploaded: N
  Skipped (already uploaded): M
  Failed: K
```

If there were failures, list each failed session_id and the HTTP code received.

---

## Important notes

- **Idempotency**: Running this prompt twice should result in zero uploads the second
  time, because all session_ids will already be in `uploaded.log`.
- **Error resilience**: A failure on one session must not prevent others from uploading.
- **No SessionStart cache**: Old sessions won't have a `.start` cache file. Extract
  the model from the transcript content instead.
- **Size limit**: Skip transcripts larger than 9 MB with a warning.
- **Temp files**: Use `/tmp/sc-catchup-*` prefix. Clean up after each session.
