# TDD: Session Transcript Ingestion

## 0. Metadata

| Attribute          | Details                                      |
| :----------------- | :------------------------------------------- |
| **Author**         | Geoff                                        |
| **Company**        | Sense & Motion                               |
| **Status**         | Draft                                        |
| **PRD**            | [`prd-session-ingest.md`](prd-session-ingest.md) |
| **Date**           | 2026-03-26                                   |
| **Scope**          | Ingestion only                               |

---

## 1. Technology Choices

| Component | Choice | Rationale |
| :--- | :--- | :--- |
| **Worker language** | TypeScript | First-class Cloudflare Workers support, type safety for the metadata extraction pipeline, and `wrangler` scaffolds TS projects natively. The metadata schema has enough fields that static types pay for themselves at authoring time. |
| **Worker runtime** | Cloudflare Workers (V8 isolate) | PRD-mandated. No cold starts, global edge deployment, native bindings to R2 and D1. |
| **Blob storage** | Cloudflare R2 | PRD-mandated. Zero egress fees matter for future indexing reads. S3-compatible API. |
| **Metadata catalog** | Cloudflare D1 (edge SQLite) | PRD-mandated. Queryable catalog for the future search/analytics scope. Single-writer model is acceptable since ingestion is the only writer. |
| **Auth** | Cloudflare Access (Service Token mode) | PRD requires corporate-level auth. Service Tokens are the simplest Cloudflare Access primitive that works for machine-to-machine (hook-to-Worker) auth without requiring per-user IdP integration. The hook sends `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers; Access validates and passes through to the Worker. |
| **IaC / deployment** | Wrangler CLI only | Wrangler manages Worker deployments, R2 buckets, D1 databases, and migrations natively. Terraform adds a dependency and a Cloudflare provider version coupling for no gain at this scale. Cloudflare Access policies are configured manually (Wrangler cannot manage them) and documented as setup steps. |
| **D1 schema management** | `wrangler d1 migrations` | Wrangler's built-in migration system stores versioned SQL files in `migrations/`. For v1 this is a single `0001_initial.sql` file. Lightweight, zero-dependency, and establishes the pattern for future schema changes. |
| **Hook language** | POSIX sh | Must run on macOS and Linux without assuming bash, zsh, or any non-POSIX shell. POSIX sh is the lowest common denominator. Uses `curl` for HTTP (universally available) and shell builtins / `sed` for JSON extraction (no `jq` dependency). |
| **Payload format** | JSON envelope | The hook wraps the JSONL transcript and hook-provided metadata in a single JSON object. This avoids multipart encoding complexity in POSIX sh and lets the Worker deserialize with a single `JSON.parse()`. The transcript is embedded as a string field (not parsed line-by-line by the hook). |
| **Catch-up mechanism** | Claude Code prompt file | A Markdown prompt file (`prompts/catchup.md`) that Claude Code can execute. The prompt instructs Claude Code to scan the local JSONL session directory, diff against the dedup ledger, and upload missed sessions via `curl`. This avoids building a standalone binary and leverages the tool the developer already has open. |
| **Package manager** | npm | Ships with Node.js, which is already required for `wrangler`. No benefit to pnpm/yarn for a single-package repo. |
| **Testing** | Vitest + `unstable_dev` (Miniflare) | Vitest is the Cloudflare-recommended test runner. `unstable_dev` / Miniflare provides local R2 and D1 bindings for integration tests without hitting Cloudflare's network. |
| **Linting** | ESLint + Prettier | Standard TS tooling. Enforces consistency with zero debate. |

---

## 2. Architecture Overview

### System Context

See companion diagram: [`tdd-session-ingest-context.mmd`](tdd-session-ingest-context.mmd)

The system has three runtime contexts:

1. **Developer machine** -- Hook scripts run inside Claude Code's hook lifecycle. They read local files, cache metadata, and POST to the cloud endpoint.
2. **Cloudflare edge** -- The Ingest Worker receives authenticated requests, parses transcripts, extracts metadata, and writes to R2 and D1.
3. **Claude Code session** (for catch-up) -- A prompt file that an operator runs inside Claude Code to backfill missed sessions.

### Ingest Worker Internal Architecture

See companion diagram: [`tdd-session-ingest-worker.mmd`](tdd-session-ingest-worker.mmd)

The Worker is structured as a pipeline of discrete stages:

```
+---------------------------------------------------------------+
| Request                                                       |
|   |                                                           |
|   v                                                           |
| Auth check (CF Access headers present?)                       |
|   |                                                           |
|   v                                                           |
| Size guard (reject > 10 MB)                                   |
|   |                                                           |
|   v                                                           |
| Envelope parse (JSON.parse request body)                      |
|   |                                                           |
|   v                                                           |
| Transcript parse (split JSONL, parse each line)               |
|   |                                                           |
|   v                                                           |
| Metadata extract (single pass over parsed lines)              |
|   |                                                           |
|   v                                                           |
| Merge hook context (model from SessionStart, cwd, etc.)       |
|   |                                                           |
|   v                                                           |
| R2 write (raw.jsonl + meta.json, parallel)                    |
|   |                                                           |
|   v                                                           |
| D1 write (INSERT OR IGNORE)                                   |
|   |                                                           |
|   v                                                           |
| Response (200 / 4xx / 5xx)                                    |
+---------------------------------------------------------------+
```

Each stage returns early on failure with the appropriate HTTP status code.

---

## 3. Data Models

### 3.1 JSON Envelope (Hook -> Worker)

The hook POSTs this as the request body (`Content-Type: application/json`):

```typescript
interface IngestEnvelope {
  /** Hook-provided context */
  hook: {
    session_id: string;           // from SessionEnd stdin
    project_dir: string;          // CLAUDE_PROJECT_DIR -- used to derive project name
    cwd: string;                  // working directory at session end
    permission_mode: string;      // default, plan, auto, etc.
    model_at_start: string;       // cached from SessionStart hook
    claude_code_version: string;  // from transcript record
    session_end_source: string;   // clear, resume, logout, prompt_input_exit, etc.
    git_branch?: string;          // from transcript if available
    entrypoint?: string;          // cli, api, etc.
  };
  /** Raw JSONL transcript as a single string */
  transcript: string;
}
```

**Size constraint**: The entire JSON envelope must be <= 10 MB. Since the transcript is the dominant component, this effectively limits transcripts to ~10 MB minus a few KB of envelope overhead.

### 3.2 D1 Schema (sessions table)

As defined in the PRD (Section 6, D1 Schema). The TDD adopts the PRD schema verbatim with one addition:

```sql
CREATE TABLE sessions (
    session_id          TEXT PRIMARY KEY,
    project             TEXT NOT NULL,
    r2_key_prefix       TEXT NOT NULL,

    -- Temporal
    timestamp_start     TEXT NOT NULL,       -- ISO 8601
    timestamp_end       TEXT NOT NULL,       -- ISO 8601
    ingested_at         TEXT NOT NULL,       -- ISO 8601

    -- Session context (from hooks + transcript)
    cwd                 TEXT,
    git_branch          TEXT,
    entrypoint          TEXT,                -- cli, api, etc.
    permission_mode     TEXT,
    session_end_source  TEXT,                -- clear, resume, logout, etc.
    claude_code_version TEXT,

    -- Model & inference
    models              TEXT NOT NULL,       -- JSON array
    primary_model       TEXT NOT NULL,       -- most-used model in session
    thinking_used       INTEGER NOT NULL DEFAULT 0,  -- boolean 0/1
    service_tier        TEXT,

    -- Token accounting
    total_input_tokens          INTEGER NOT NULL DEFAULT 0,
    total_output_tokens         INTEGER NOT NULL DEFAULT 0,
    total_cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
    total_cache_read_tokens     INTEGER NOT NULL DEFAULT 0,

    -- Message stats
    message_count       INTEGER NOT NULL DEFAULT 0,
    user_messages       INTEGER NOT NULL DEFAULT 0,
    assistant_messages  INTEGER NOT NULL DEFAULT 0,
    turn_count          INTEGER NOT NULL DEFAULT 0,
    total_duration_ms   INTEGER NOT NULL DEFAULT 0,

    -- Tool usage
    tool_usage          TEXT NOT NULL,       -- JSON object {"Read":8,"Edit":3}
    subagent_count      INTEGER NOT NULL DEFAULT 0,
    subagent_types      TEXT,                -- JSON array

    -- Stop reasons
    stop_reasons        TEXT,                -- JSON array

    -- Size
    transcript_bytes    INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_sessions_project    ON sessions(project);
CREATE INDEX idx_sessions_timestamp  ON sessions(timestamp_start);
CREATE INDEX idx_sessions_model      ON sessions(primary_model);
CREATE INDEX idx_sessions_thinking   ON sessions(thinking_used);
```

**Note on JSON-in-TEXT columns**: `models`, `tool_usage`, `subagent_types`, and `stop_reasons` store JSON strings in TEXT columns. D1 supports `json_extract()` for queries against these fields. This is a pragmatic choice: these fields are variable-length collections that don't justify separate tables at this scope.

### 3.3 R2 Object Layout

```
{bucket}/
  {project}/
    {timestamp}_{session_id}/
      raw.jsonl     -- byte-for-byte copy of transcript from envelope
      meta.json     -- full extracted metadata as JSON
```

- `{project}` is derived from `hook.project_dir` by taking the basename (last path component). e.g., `/Users/dev/acme-api` -> `acme-api`.
- `{timestamp}` is the session start time formatted as `YYYYMMDD'T'HHmmss'Z'` (compact ISO 8601, UTC).
- `{session_id}` is the Claude Code session UUID.

### 3.4 meta.json Schema

Identical to the D1 row, serialized as JSON. See PRD Section 6 (Metadata File Schema) for the full example. The Worker generates this from the same `SessionMetadata` TypeScript type that drives the D1 insert.

### 3.5 Local Cache Files (Developer Machine)

| File | Location | Format | Lifecycle |
| :--- | :--- | :--- | :--- |
| SessionStart cache | `~/.session-capture/cache/{session_id}.start` | JSON: `{"model":"...","session_id":"...","timestamp":"..."}` | Created by SessionStart hook. Read + deleted by SessionEnd hook. |
| Dedup ledger | `~/.session-capture/uploaded.log` | Append-only text, one session ID per line | Appended after successful upload. Read by SessionEnd hook and catch-up prompt. |
| Service token | `~/.session-capture/config` | Shell-sourceable: `SC_ENDPOINT=... SC_CLIENT_ID=... SC_CLIENT_SECRET=...` | Created by install script. Read by hooks. |

---

## 4. Interface Contracts

### 4.1 Ingest Endpoint

```
POST /ingest
Content-Type: application/json
CF-Access-Client-Id: <service-token-id>
CF-Access-Client-Secret: <service-token-secret>

Body: IngestEnvelope (see Section 3.1)
```

**Responses:**

| Status | Condition | Body |
| :--- | :--- | :--- |
| `200 OK` | Transcript stored successfully (or already existed — idempotent) | `{"status":"ok","session_id":"abc123"}` |
| `400 Bad Request` | Unparseable JSON, missing required fields, invalid JSONL | `{"error":"<description>"}` |
| `401 Unauthorized` | Missing or invalid CF Access headers | `{"error":"unauthorized"}` |
| `413 Payload Too Large` | Request body > 10 MB | `{"error":"payload too large","max_bytes":10485760}` |
| `500 Internal Server Error` | R2 or D1 write failure | `{"error":"internal error"}` |

**Idempotency**: The Worker uses `session_id` as the dedup key. R2 PUTs are naturally idempotent (overwrites are byte-identical). D1 uses `INSERT OR IGNORE` on the primary key. A re-upload of an existing session returns `200 OK`, not an error.

### 4.2 Health Endpoint

```
GET /health

Responses:
  200 OK    {"status":"ok","timestamp":"2026-03-26T15:00:00Z"}
```

No auth required. Used by monitoring and install script verification.

### 4.3 Claude Code Hook Interface (SessionStart)

Claude Code invokes the hook with a JSON object on stdin:

```json
{
  "session_id": "abc123",
  "model": "claude-opus-4-6"
}
```

The hook script:
1. Reads stdin JSON.
2. Extracts `session_id` and `model`.
3. Writes `~/.session-capture/cache/{session_id}.start`.
4. Exits 0 (hooks must not block Claude Code).

### 4.4 Claude Code Hook Interface (SessionEnd)

Claude Code invokes the hook with a JSON object on stdin:

```json
{
  "session_id": "abc123",
  "transcript_path": "/Users/dev/.claude/sessions/abc123.jsonl",
  "cwd": "/Users/dev/acme-api",
  "session_end_source": "prompt_input_exit"
}
```

The hook script:
1. Reads stdin JSON.
2. Checks dedup ledger -- if `session_id` already present, exits 0.
3. Reads `~/.session-capture/cache/{session_id}.start` for `model_at_start`.
4. Reads the transcript file from `transcript_path`.
5. Reads additional fields from the transcript (first/last lines) for `claude_code_version`, `git_branch`, `entrypoint`, `permission_mode`.
6. Constructs the JSON envelope.
7. POSTs to `$SC_ENDPOINT/ingest` with CF Access headers.
8. On HTTP 200: appends `session_id` to dedup ledger, deletes `.start` cache file.
9. On failure: logs error to stderr, exits 0 (must not block Claude Code shutdown).

**Critical constraint**: Hooks must exit quickly. The SessionEnd hook runs `curl` in the background (fire-and-forget with dedup ledger update in a background subshell) so Claude Code is not blocked waiting for the upload.

### 4.5 Install Script Interface

```sh
./install.sh
```

Interactive prompts:
1. Ingest endpoint URL (e.g., `https://capture.acme.example.com`)
2. CF Access Client ID
3. CF Access Client Secret

Actions:
1. Creates `~/.session-capture/` directory structure.
2. Writes `~/.session-capture/config` with the three values.
3. Creates `~/.session-capture/cache/` directory.
4. Copies hook scripts to `~/.session-capture/hooks/`.
5. Verifies connectivity by hitting `GET /health`.
6. Prints Claude Code settings JSON snippet to add to `~/.claude/settings.json` under `hooks`.
7. Exits with success/failure message.

The install script does NOT modify Claude Code settings automatically -- it prints the JSON for the developer to paste. This is a safety measure: Claude Code settings are user-controlled.

---

## 5. Directory Structure

```
session-capture/
  docs/
    prd-session-ingest.md
    prd-session-ingest-figure1.mmd
    tdd-session-ingest.md               <-- this document
    tdd-session-ingest-context.mmd      <-- system context diagram
    tdd-session-ingest-worker.mmd       <-- worker pipeline diagram
  worker/
    src/
      index.ts                          <-- Worker entrypoint (fetch handler)
      router.ts                         <-- route dispatch (POST /ingest, GET /health)
      handlers/
        ingest.ts                       <-- ingest handler orchestration
        health.ts                       <-- health check handler
      services/
        transcript-parser.ts            <-- JSONL parsing + metadata extraction
        metadata-builder.ts             <-- merge hook context + transcript metadata
        r2-store.ts                     <-- R2 read/write operations
        d1-store.ts                     <-- D1 read/write operations
      types/
        envelope.ts                     <-- IngestEnvelope, HookContext types
        metadata.ts                     <-- SessionMetadata type (shared D1/R2)
        transcript.ts                   <-- JSONL line types (message, system, etc.)
      errors.ts                         <-- typed error classes (ValidationError, etc.)
    migrations/
      0001_initial.sql                  <-- CREATE TABLE sessions + indexes
    test/
      unit/
        transcript-parser.test.ts
        metadata-builder.test.ts
      integration/
        ingest.test.ts                  <-- full pipeline test with Miniflare
      fixtures/
        minimal-session.jsonl           <-- smallest valid transcript
        large-session.jsonl             <-- near-10MB transcript
        thinking-session.jsonl          <-- transcript with thinking blocks
        multi-model-session.jsonl       <-- transcript with model switches
        malformed.jsonl                 <-- invalid JSONL for error path tests
    wrangler.toml                       <-- Worker config, R2/D1 bindings
    package.json
    tsconfig.json
    vitest.config.ts
  hooks/
    session-start.sh                    <-- POSIX sh SessionStart hook
    session-end.sh                      <-- POSIX sh SessionEnd hook
    install.sh                          <-- interactive install script
  prompts/
    catchup.md                          <-- Claude Code prompt for backfill
  README.md
  .gitignore
```

### Key structural decisions

- **`worker/` as its own directory** (not repo root): Keeps `wrangler.toml`, `package.json`, and `node_modules` scoped. The repo root stays clean for docs, hooks, and prompts.
- **`hooks/` at repo root**: Hook scripts are standalone POSIX sh -- no build step, no dependencies. They are copied to `~/.session-capture/hooks/` by the install script.
- **`prompts/` at repo root**: Claude Code prompt files live here. The catch-up prompt is a Markdown file that Claude Code can execute directly.
- **`worker/migrations/`**: Wrangler expects migrations in a `migrations/` directory relative to `wrangler.toml`. One file for v1.

---

## 6. Key Implementation Decisions

### 6.1 Transcript Parsing Strategy

**Single-pass extraction.** The JSONL transcript is split on newlines and each line is parsed once. A running accumulator collects all metadata fields (token counts, tool usage map, message counts, model set, etc.) in a single iteration. This avoids multiple passes over potentially large (10 MB) transcripts.

**Verified JSONL record types** (from analysis of 643 real transcript files, ~26k records):

| `type` | Fields of interest | Notes |
| :--- | :--- | :--- |
| `user` | increment `user_messages`, `message_count`. Tool usage: scan `message.content[]` for `type:"tool_result"` blocks; the tool name is NOT in user records — it's in the preceding assistant's `tool_use` block. Field `isSidechain` distinguishes subagent records. | Standard metadata envelope: `version`, `cwd`, `gitBranch`, `sessionId`, `entrypoint`, `permissionMode` (rare, ~7% of records). `slug` absent on first record. |
| `assistant` | `message.model` (model ID), `message.usage` (tokens), `message.stop_reason`, `message.content[]` (scan for `type:"thinking"` and `type:"tool_use"` blocks). Increment `assistant_messages`, `message_count`. | **Model** is at `message.model`, not top-level. **stop_reason** is at `message.stop_reason`: `"end_turn"`, `"tool_use"`, or `null` (intermediate/partial). Filter out `model: "<synthetic>"` (error messages with `isApiErrorMessage: true`). |
| `system` | `subtype:"turn_duration"` -> `durationMs` -> accumulate `total_duration_ms`, `turn_count`. `subtype:"stop_hook_summary"` -> informational only (skip). `subtype:"local_command"` -> informational only (skip). | `messageCount` field present on ~27% of `turn_duration` records. |
| `progress` | Skip entirely. High-volume (13k+ records observed), contains hook and agent progress events. No metadata value. | `data.type` values: `hook_progress`, `agent_progress`. |
| `queue-operation` | Skip. Prompt queue management (`enqueue`, `dequeue`, `remove`, `popAll`). | Minimal envelope — only `sessionId` and `timestamp`. |
| `file-history-snapshot` | Skip. File backup tracking for undo. | No standard metadata envelope. |
| `summary` | `summary` (text), `leafUuid`. Minimal — no metadata envelope. Skip for v1. | Rare (5 records across all files). |
| `last-prompt` | Skip. Records final user prompt at session end. | Minimal — only `lastPrompt` and `sessionId`. |

**Token accounting** (from `assistant` records, at `message.usage`):
```
input_tokens                    — direct input tokens
cache_creation_input_tokens     — tokens used to create cache entries
cache_read_input_tokens         — tokens read from cache
output_tokens                   — output tokens
```
Total input = `input_tokens + cache_creation_input_tokens + cache_read_input_tokens`.
The nested `cache_creation` object (`ephemeral_5m_input_tokens`, `ephemeral_1h_input_tokens`) and `service_tier` are also available.

**Tool usage extraction** (from `assistant` records):
Tool calls appear as `type:"tool_use"` blocks in `message.content[]`, with `name` (tool name) and `input` (parameters). The parser scans content blocks, not a separate record type. 24 tool names observed: `Agent`, `Bash`, `Edit`, `Glob`, `Grep`, `Read`, `Write`, `Skill`, `TaskCreate`, `TaskUpdate`, `WebSearch`, `WebFetch`, etc.

**Thinking detection** (from `assistant` records):
Thinking blocks appear as `type:"thinking"` in `message.content[]`, with `thinking` (text, may be empty string) and `signature` (cryptographic). Present on models that support extended thinking (sonnet-4-5, opus-4-5, opus-4-6).

**Subagent detection:**
- Main session records have `isSidechain: false`
- Subagent records in the main JSONL have `isSidechain: true` and `agentId` set
- Separate subagent files exist as `agent-{id}.jsonl` (project root) or `{sessionId}/subagents/agent-{id}.jsonl`
- Companion `agent-{id}.meta.json` files contain `agentType` and `description`
- **For v1:** Count records with `isSidechain: true` and distinct `agentId` values in the main transcript only. Separate subagent files are out of scope.

Lines that fail to parse are skipped with a warning (logged but not fatal). A transcript with zero parseable lines is a 400 error.

### 6.2 Project Name Derivation

The `project` field is derived from `hook.project_dir` (which is `CLAUDE_PROJECT_DIR`) by taking the last path component:

```
/Users/dev/acme-api          -> acme-api
/home/dev/projects/acme-web  -> acme-web
```

If `project_dir` is empty or absent, fall back to the last component of `hook.cwd`. If both are empty, use `unknown`.

Project names are sanitized: lowercased, non-alphanumeric characters (except `-` and `_`) replaced with `-`, leading/trailing `-` stripped.

### 6.3 Background Upload from Hook

The SessionEnd hook must not block Claude Code's shutdown. The upload is executed in a background subshell:

```sh
(
  # construct envelope, curl POST, update ledger
) &
```

This means the hook script itself exits immediately (exit 0), and the upload continues in the background. The dedup ledger is updated only on success, so if the background process is killed (e.g., terminal closes), the session will be picked up by the catch-up mechanism.

### 6.4 Hook JSON Construction Without jq

Since we target POSIX sh with no `jq` dependency, the hook constructs JSON using `printf` with escaped strings. The transcript content is the risky part (it may contain quotes, backslashes, newlines). Strategy:

1. Read the transcript file.
2. Escape `\` -> `\\`, `"` -> `\"`, newlines -> `\n`, tabs -> `\t` using `sed`.
3. Embed the escaped string in the JSON envelope via `printf`.

This is brittle but acceptable for v1. The transcript is a valid JSONL file (one JSON object per line), so the escaping surface is bounded. The catch-up prompt (which runs inside Claude Code) can use a more robust approach.

### 6.5 Service Token Distribution

The install script prompts for three values: endpoint URL, CF Access Client ID, and CF Access Client Secret. These are written to `~/.session-capture/config` in shell-sourceable format:

```sh
SC_ENDPOINT="https://capture.acme.example.com"
SC_CLIENT_ID="abc123.access"
SC_CLIENT_SECRET="secret-value-here"
```

The hook scripts source this file at runtime. The file is `chmod 600` (owner-read-only).

Distribution flow: the org admin creates a Cloudflare Access Service Token, then distributes the three values to developers via secure channel (1Password, Vault, encrypted email, etc.). The developer runs `install.sh` and pastes the values when prompted.

### 6.6 Cloudflare Access Policy (Manual Setup)

Wrangler cannot manage Cloudflare Access applications or policies. The following must be configured manually in the Cloudflare Zero Trust dashboard:

1. **Create a Self-Hosted Application** for the Worker's domain (e.g., `capture.acme.example.com`).
2. **Create a policy** that allows Service Token authentication.
3. **Create a Service Token** and record the Client ID and Client Secret.

These steps will be documented in the implementation guide (FR-016). The TDD does not automate them.

### 6.7 Wrangler Configuration

```toml
# worker/wrangler.toml
name = "session-capture"
main = "src/index.ts"
compatibility_date = "2026-03-01"

[vars]
ENVIRONMENT = "production"

[[r2_buckets]]
binding = "TRANSCRIPTS"
bucket_name = "session-capture-transcripts"

[[d1_databases]]
binding = "DB"
database_name = "session-capture"
database_id = ""  # populated after `wrangler d1 create`
migrations_dir = "migrations"
```

The `database_id` is populated after initial `wrangler d1 create`. This is a one-time setup step documented in the implementation guide.

### 6.8 Error Handling Philosophy

- **Hooks**: Never fail loudly. All errors go to stderr. Exit code is always 0. A broken hook must not interfere with Claude Code.
- **Worker**: Fail fast with typed errors. Each pipeline stage can throw a typed error (`ValidationError`, `ParseError`, `StorageError`) that maps to an HTTP status code. The top-level handler catches and serializes.
- **Catch-up prompt**: Reports errors per-session and continues. A single failed upload does not abort the batch.

### 6.9 Catch-Up Prompt Design

The prompt file at `prompts/catchup.md` instructs Claude Code to:

1. Read `~/.session-capture/uploaded.log` to get the set of already-uploaded session IDs.
2. Scan `~/.claude/projects/` (or the standard Claude Code session directory) to find all session JSONL files.
3. Compute the diff (sessions on disk but not in the ledger).
4. For each missed session, construct the JSON envelope and `curl` it to the endpoint.
5. Update the dedup ledger for each success.
6. Report a summary (uploaded N, skipped M, failed K).

The prompt relies on Claude Code's ability to read files and execute shell commands. It does not require any additional tooling.

---

## 7. Open Questions & PRD Gaps

| # | Topic | Gap | Impact | Proposed Resolution |
| :--- | :--- | :--- | :--- | :--- |
| 1 | **SessionStart stdin schema** | The PRD lists fields available from SessionStart (`model`, `session_id`) but does not reference the authoritative Claude Code hook documentation for the exact stdin JSON schema. If Claude Code changes its hook contract, the hooks break silently. | Medium | Pin to a known Claude Code version in the implementation guide. Add a version check to the hook scripts that warns if the Claude Code version is unrecognized. |
| 2 | **SessionEnd stdin schema** | Same as above. The PRD lists `transcript_path`, `session_id`, `cwd`, `session_end_source` but the actual stdin JSON may have different field names or additional fields. | Medium | Same resolution. Verify against Claude Code source or docs before implementation. |
| 3 | ~~**Transcript JSONL line schema**~~ | **RESOLVED.** Schema documented in TDD Section 6.1 from analysis of 643 real transcript files (~26k records). 8 record types identified: `user`, `assistant`, `system`, `progress`, `queue-operation`, `file-history-snapshot`, `summary`, `last-prompt`. Key findings: model at `message.model`, tokens at `message.usage`, tool calls as `type:"tool_use"` content blocks in assistant records, thinking as `type:"thinking"` content blocks, `progress` records are high-volume noise to skip. | — | — |
| 4 | **Project directory availability** | The PRD assumes `CLAUDE_PROJECT_DIR` is available at hook fire time. If a session starts outside a project directory, this may be empty. | Low | The fallback chain (project_dir -> cwd -> "unknown") handles this. Documented in Section 6.2. |
| 5 | **10 MB limit vs. JSON envelope overhead** | The PRD specifies a 10 MB transcript limit. The JSON envelope wrapping adds overhead (escaping inflates the transcript string -- worst case 2x for pathological content). A 10 MB transcript could produce a >10 MB envelope. | Medium | Enforce the 10 MB limit on the raw request body size, not the transcript alone. Document that the effective transcript limit is ~9.5 MB. In practice, JSON escaping overhead on JSONL content is minimal (<1%) since JSONL is already JSON. |
| 6 | ~~**Subagent metadata**~~ | **RESOLVED.** Both formats exist: (a) records with `isSidechain: true` and `agentId` in the main session JSONL, and (b) separate `agent-{id}.jsonl` files at the project root or in `{sessionId}/subagents/`. Companion `.meta.json` files provide `agentType` and `description`. | — | For v1, count distinct `agentId` values from `isSidechain: true` records in the main transcript only. Separate subagent files and `.meta.json` are out of v1 scope but available for future enrichment. |
| 7 | **Hook timeout** | Claude Code may impose a timeout on hook execution. If the upload takes longer than the timeout, the background subshell may be orphaned. The PRD does not specify hook timeout behavior. | Low | The background subshell approach (Section 6.3) makes this moot for the hook itself. The background process continues independently. If the terminal closes before the upload completes, the catch-up mechanism recovers. |
| 8 | **Rate limiting** | The PRD does not specify rate limiting. A misconfigured hook or catch-up run could flood the endpoint. | Low | Not implemented in v1. Cloudflare's built-in rate limiting can be added via dashboard rules if needed. The Worker should handle concurrent requests gracefully (no shared mutable state). |
| 9 | **R2 key collision** | The R2 key uses `{timestamp}_{session_id}`. If a session is re-ingested with a slightly different extracted timestamp (e.g., timezone handling), the R2 key could differ, creating a duplicate object. | Low | The `session_id` component ensures uniqueness. Use the D1 row's `r2_key_prefix` as the canonical key. On re-ingestion, read the existing D1 row to find the original key prefix before writing. However, since the PRD specifies INSERT OR IGNORE, the simpler approach is: always compute the same key deterministically (UTC, second precision), and accept that R2 PUT is idempotent. |

---

## 8. Risk Register

| # | Risk | Likelihood | Impact | Mitigation |
| :--- | :--- | :--- | :--- | :--- |
| 1 | **Claude Code hook contract changes** in a future version, breaking stdin parsing | Medium | High -- silent data loss (hooks fail, sessions not captured) | Version check in hooks. Test against each Claude Code update before rolling out. Catch-up mechanism as safety net. |
| 2 | **Large transcript exceeds Worker memory** (128 MB limit) during JSON.parse of the envelope | Low | High -- 500 error, session not captured | The 10 MB payload limit provides ~12x headroom below the 128 MB memory limit. JSON.parse of a 10 MB string produces ~20-40 MB of objects. Safe. |
| 3 | **POSIX sh JSON escaping fails** on pathological transcript content (e.g., embedded binary data, null bytes) | Low | Medium -- corrupted upload, 400 from Worker | Validate in Worker: if JSONL parsing fails, return 400. Catch-up prompt can re-upload with better escaping (Claude Code has full tooling). |
| 4 | **D1 single-writer contention** under concurrent uploads from multiple developers | Low | Low -- D1 retries automatically, slight latency increase | Acceptable for v1. D1's write throughput is sufficient for the expected ingestion rate (tens of sessions per day per org, not thousands). |
| 5 | **Service token compromise** -- leaked credentials allow unauthorized uploads | Low | Medium -- attacker can write junk data to the org's bucket | Service tokens can be revoked instantly in CF dashboard. The token only grants write access to the ingest endpoint, not read access to stored data. Monitor for anomalous ingestion volume. |
| 6 | **Background upload orphaned** -- terminal closes before curl completes | Medium | Low -- session not captured this time | Catch-up mechanism recovers the session on next run. Dedup ledger is only updated on success, so no false positives. |
| 7 | **Dedup ledger corruption** -- concurrent writes from multiple sessions ending simultaneously | Low | Low -- duplicate upload (handled idempotently by Worker) | Append-only writes to a flat file are atomic at the line level on POSIX systems (for lines < PIPE_BUF, typically 4096 bytes). Session IDs are well under this limit. |
