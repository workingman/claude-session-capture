# PRD: Session Transcript Ingestion

## 0. Metadata

| Attribute          | Details            |
| :----------------- | :----------------- |
| **Author**         | Geoff              |
| **Company**        | Sense & Motion     |
| **Status**         | 🟡 Draft           |
| **Priority**       | P0                 |
| **Target Release** | TBD                |
| **Date**           | 2026-03-26         |
| **Scope**          | Ingestion only     |

---

## 1. Problem & Opportunity

### The Problem

Development teams using AI coding assistants generate an extraordinary density of institutional knowledge per session: problem-solving approaches, architectural decisions, debugging techniques, domain-specific solutions, and the reasoning chains that connect them. When a session ends, that knowledge evaporates. It is not searchable. It is not reusable. It is not shared across the team.

The cost compounds over time. The same problems get re-solved. The same dead ends get re-explored. Onboarding engineers cannot learn from the actual problem-solving history of the codebase they are joining. The organization's collective engineering experience exists only in the fragmented, lossy memory of individual developers.

### The Opportunity

By capturing session transcripts into structured, durable storage, an organization builds a growing library of experience, expertise, techniques, and solutions that it can later layer vector and graph indexes on top of for a form of memory that persists.

This library is the foundation layer. Raw transcripts, organized and stored with extracted metadata, become the substrate for:

- **Vector indexes** that enable semantic search across all sessions
- **Graph indexes** that map relationships between projects, techniques, and solutions
- **Persistent organizational memory** — a searchable, queryable record of how problems were actually solved

This PRD covers the ingestion layer only: capturing transcripts and storing them durably. Indexing, search, and retrieval are sibling scopes to be specified separately.

---

## 2. Key Decisions & Trade-offs

| Decision | Rationale |
| :--- | :--- |
| **Ingestion only** — no read path, no search, no indexing in this scope | Tight scope reduces risk and lets us ship the capture pipeline fast. Data at rest loses nothing by waiting for the index layer. |
| **Corporate-level auth** (not per-user) for ingestion | Simplicity. The ingest endpoint only needs to verify "this request comes from someone inside the org." Per-user identity, permissions, and access control are deferred to the search and web app scope where they actually matter. |
| **Cloudflare-only platform** — Workers + R2 + D1 | Simplicity, cost, and edge performance. R2 has zero egress fees (critical for a system that will later serve high-volume reads to indexing pipelines). D1 provides a queryable metadata catalog without requiring a separate database service. Workers deploy globally with no cold-start concerns. Single vendor reduces operational surface. |
| **Structured metadata in D1, raw transcripts in R2** | R2 holds the bulk data (transcripts). D1 holds the queryable catalog (one row per session with all extracted metadata). This separation keeps storage costs low while enabling SQL queries over session metadata for the future indexing and search scopes. |
| **Two hooks — SessionStart and SessionEnd** | SessionStart provides the model identifier and configuration at the beginning of a session. SessionEnd provides the transcript path and session context at termination. Combining data from both hooks gives us the richest possible metadata without parsing ambiguity. |
| **Instance-per-org architecture** — no multi-tenant data sharing | Each client organization gets its own deployment. This eliminates data isolation concerns, simplifies compliance, and makes the system safe to deploy into client environments where data must not leave their infrastructure boundary. |
| **Must be deployable to client orgs with minimal customization** | Session Capture is a product, not just an internal tool. Implementation instructions and change management plans are required deliverables, not afterthoughts. |

---

## 3. Functional Requirements

### Ingest Endpoint

**FR-001**: Accept POST of session transcript in JSONL format

The ingest Worker must expose a POST endpoint that accepts a session transcript as a JSONL payload in the request body.

> **Given** a valid JSONL session transcript in the request body
> **When** a POST request is made to `/ingest`
> **Then** the system accepts the payload for processing and returns a 2xx status code

---

**FR-002**: Validate corporate authentication

All requests must pass through Cloudflare Access (or equivalent CF auth primitive) tied to the organization's corporate IdP. Unauthenticated or unauthorized requests must be rejected before reaching application logic.

> **Given** a request without a valid Cloudflare Access JWT
> **When** the request reaches the ingest endpoint
> **Then** the system returns HTTP 401 Unauthorized with a JSON error body

> **Given** a request with a valid Cloudflare Access JWT from the organization's IdP
> **When** the request reaches the ingest endpoint
> **Then** the system proceeds to process the payload

---

**FR-003**: Extract comprehensive metadata from transcript and hook context

The Worker must extract structured metadata from two sources: (a) the JSONL transcript content, and (b) hook-provided context sent alongside the payload.

**From hook context (environment / stdin at hook fire time):**

- Session ID
- Project directory (`CLAUDE_PROJECT_DIR`)
- Working directory (`cwd`)
- Permission mode (`default`, `plan`, `auto`, etc.)
- Model at session start (from SessionStart hook's `model` field)
- Claude Code version (from transcript record `version` field)
- Session end source (`clear`, `resume`, `logout`, `prompt_input_exit`, etc.)

**From transcript parsing:**

- Total message count, user message count, assistant message count
- Tool usage summary (tool names and invocation counts)
- Session timestamps (earliest and latest message `timestamp`)
- Models used (array — model can change mid-session via `/model` command)
- Whether extended thinking was used (presence of `type: "thinking"` content blocks)
- Aggregate token usage: total `input_tokens`, `output_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`
- Service tier (from assistant message `usage.service_tier`)
- Stop reasons encountered (set of `stop_reason` values across turns)
- Git branch (`gitBranch` from transcript records)
- Entry point (`entrypoint`: `cli`, `api`, etc.)
- Subagent count and types (from `isSidechain` records and subagent `.meta.json`)
- Turn count and total turn duration (from `system` records with `subtype: "turn_duration"`)
- Transcript size in bytes

> **Given** a valid JSONL transcript containing 47 messages (20 user, 27 assistant) with 12 tool invocations across 3 distinct tools, using model `claude-opus-4-6` with extended thinking enabled, totalling 45,000 input tokens and 12,000 output tokens
> **When** the transcript is processed
> **Then** the extracted metadata contains `message_count: 47`, `user_messages: 20`, `assistant_messages: 27`, a `tool_usage` map with 3 entries summing to 12, `models: ["claude-opus-4-6"]`, `thinking_used: true`, and accurate token totals

---

**FR-004**: Store raw transcript in R2

The raw JSONL transcript must be stored in R2, organized by project and session, preserving the original content byte-for-byte.

> **Given** a transcript for project `acme-api` with session ID `abc123` at timestamp `2026-03-26T14:30:00Z`
> **When** storage completes
> **Then** the object exists at key `acme-api/20260326T143000Z_abc123/raw.jsonl` in R2

---

**FR-005**: Store extracted metadata alongside transcript

The extracted metadata must be stored as a structured JSON file adjacent to the raw transcript in R2.

> **Given** a successfully extracted metadata object for the same session
> **When** storage completes
> **Then** the object exists at key `acme-api/20260326T143000Z_abc123/meta.json` in R2
> **And** the file is valid JSON containing all fields defined in FR-003

---

**FR-006**: Write session metadata to D1 catalog

The Worker must insert a row into a D1 database for each ingested session, containing all metadata fields from FR-003 in queryable columns. This catalog serves as the structured index for future search and analytics scopes.

> **Given** a successfully processed transcript for session `abc123`
> **When** the metadata has been extracted and the transcript stored in R2
> **Then** a row exists in the D1 `sessions` table with `session_id = 'abc123'`
> **And** all metadata fields (model, tokens, tool usage, timestamps, etc.) are populated

> **Given** a session `abc123` that is re-ingested (idempotent retry)
> **When** the D1 write executes
> **Then** the existing row is unchanged (INSERT OR IGNORE / ON CONFLICT DO NOTHING)
> **And** no duplicate rows are created

---

**FR-007**: Return success/failure response with appropriate status codes

The endpoint must return structured JSON responses with HTTP status codes that allow the client to distinguish success from different failure modes.

> **Given** a transcript that is successfully processed and stored
> **When** the response is sent
> **Then** the status code is 200 and the body contains `{ "status": "ok", "session_id": "..." }`

> **Given** a request with an unparseable body
> **When** the response is sent
> **Then** the status code is 400 and the body contains `{ "error": "..." }`

> **Given** an internal storage failure
> **When** the response is sent
> **Then** the status code is 500 and the body contains `{ "error": "..." }`

---

**FR-008**: Handle transcripts up to 10 MB

The system must accept and process session transcripts up to 10 MB in size without failure. This accommodates large sessions with extensive tool output (e.g., file reads, search results, build logs).

> **Given** a valid JSONL transcript of 9.5 MB
> **When** the transcript is submitted to the ingest endpoint
> **Then** the system processes and stores it successfully

> **Given** a payload exceeding 10 MB
> **When** the payload is submitted
> **Then** the system returns HTTP 413 Payload Too Large

---

**FR-009**: Idempotent ingestion

Re-uploading the same session must not create duplicate entries. Session ID is the natural deduplication key. Idempotency must hold across both R2 (object overwrite is naturally idempotent) and D1 (INSERT OR IGNORE on session_id primary key).

> **Given** a transcript with session ID `abc123` that has already been stored
> **When** the same transcript is submitted again
> **Then** the system returns HTTP 200 (not an error) and the stored data is unchanged
> **And** no duplicate objects are created in R2
> **And** no duplicate rows are created in D1

---

### Client-Side Hooks

**FR-010**: Provide a SessionStart hook to capture initial session metadata

A hook must fire on Claude Code's `SessionStart` event to capture metadata that is only available at session initialization — specifically the `model` identifier. This metadata must be cached locally for inclusion in the SessionEnd upload.

> **Given** a developer with Claude Code and Session Capture hooks configured
> **When** a Claude Code session starts
> **Then** the SessionStart hook captures the `model` field from stdin JSON
> **And** stores it in a local cache file keyed by `session_id`

---

**FR-011**: Provide a SessionEnd hook to trigger transcript upload

A hook must fire on Claude Code's `SessionEnd` event, read the session transcript, merge in any cached SessionStart metadata, and POST the payload to the ingest endpoint.

> **Given** a developer with Claude Code installed
> **When** a Claude Code session ends
> **Then** the SessionEnd hook executes automatically
> **And** includes cached SessionStart metadata (model) in the upload payload

---

**FR-012**: Transmit transcript with authentication

The hook must read the session transcript and POST it to the configured ingest endpoint, including the appropriate authentication headers for Cloudflare Access.

> **Given** a session has ended and the transcript is available
> **When** the hook fires
> **Then** the hook sends a POST request containing the JSONL transcript and hook metadata as a multipart or JSON-wrapped payload
> **And** the request includes a valid Cloudflare Access service token header

---

**FR-013**: Track uploaded sessions (dedup guard)

The hook must maintain a local record of which session IDs have been successfully uploaded, preventing redundant uploads on retry or re-execution.

> **Given** a session ID `abc123` that was previously uploaded successfully
> **When** the hook fires for the same session
> **Then** the hook skips the upload and exits cleanly

---

**FR-014**: Catch-up mechanism for uncaptured sessions

A mechanism must exist to scan for sessions that were not captured (e.g., hook was not yet installed, network failure at session end) and upload them retroactively.

> **Given** a developer has 15 prior sessions, 10 of which have not been uploaded
> **When** the catch-up mechanism runs
> **Then** the 10 uncaptured sessions are uploaded to the ingest endpoint
> **And** the 5 already-uploaded sessions are skipped

---

### Deployment & Operations

**FR-015**: Infrastructure-as-code for new instance deployment

Provide a Terraform module (or Wrangler config template) that provisions a complete instance: R2 bucket, D1 database, Worker, Cloudflare Access policy, and DNS record.

> **Given** an operator with Cloudflare API credentials and a target domain
> **When** the IaC template is applied with org-specific variables
> **Then** a fully functional ingest instance is provisioned with R2 bucket, D1 database, Worker, and Access policy
> **And** the instance is isolated from all other org instances

---

**FR-016**: Implementation guide

Provide a written guide covering: prerequisites, deployment steps, hook installation for developers, verification procedure, and troubleshooting.

> **Given** a technical operator at a client organization
> **When** they follow the implementation guide
> **Then** they can deploy a working instance and onboard their first developer without external support

---

**FR-017**: Change management checklist

Provide a checklist for rolling out Session Capture to a development team, covering: communication plan, opt-in vs. mandatory timeline, privacy considerations, FAQ for developers.

> **Given** a team lead rolling out Session Capture to a 10-person team
> **When** they follow the change management checklist
> **Then** they have addressed developer concerns, communicated the purpose and privacy posture, and have a phased rollout plan

---

## 4. Non-Goals (Out of Scope)

The following are explicitly out of scope for this PRD. Each will be addressed in a sibling specification:

- Search or query interface
- Vector or graph indexing
- Web application
- Per-user authentication or authorization
- Analytics, dashboards, or reporting
- Session content transformation or summarization at ingest time
- Cross-organization data sharing or federation
- Automatic memory or MCP integration

---

## 5. Technical Constraints & Assumptions

### Platform Constraints

- Must run entirely on Cloudflare Workers + R2 + D1 — no other cloud providers
- Workers have a 128 MB memory limit and CPU time constraints (10 ms free tier, 30 s paid)
- R2 provides S3-compatible API with zero egress fees
- D1 is Cloudflare's edge SQLite database — 5 MB free tier, 5 GB on paid; single-writer, globally replicated reads
- Must integrate with corporate SSO/IdP via Cloudflare Access (or equivalent CF auth primitive)

### Deployment Constraints

- Must be deployable as a self-contained instance per organization
- Infrastructure-as-code must be parameterized for org-specific values (domain, bucket name, IdP config)
- No shared infrastructure between organizations

### Client-Side Assumptions

- Developers have Claude Code installed and configured
- Hook script must work on macOS and Linux (zsh and bash)
- Developers have network access to the ingest endpoint (direct or via VPN)
- Session transcripts are available on the local filesystem in JSONL format after session end

---

## 6. Design & Architecture

### Data Flow

See companion diagram: [prd-session-ingest-figure1.mmd](prd-session-ingest-figure1.mmd)

The ingest pipeline has two local hooks feeding a single cloud endpoint:

```
+---------------------------------------------------------------------+
| SessionStart (local)                                                |
|   1. Claude Code fires SessionStart event                           |
|   2. Hook reads model, session_id from stdin JSON                   |
|   3. Hook caches metadata to ~/.session-capture/{session_id}.start  |
|                                                                     |
| SessionEnd (local)                                                  |
|   4. Claude Code fires SessionEnd event                             |
|   5. Hook reads transcript_path, session_id, cwd from stdin JSON    |
|   6. Hook reads cached SessionStart metadata                        |
|   7. Hook POSTs transcript + merged metadata to ingest endpoint     |
|                                                                     |
| Ingest Worker (cloud)                                               |
|   8. Cloudflare Access validates corporate auth (JWT from IdP)      |
|   9. Worker parses JSONL, extracts metadata, merges hook context    |
|  10. Worker writes raw.jsonl to R2                                  |
|  11. Worker writes meta.json to R2                                  |
|  12. Worker inserts session row into D1                             |
|  13. Worker returns 200 OK to hook                                  |
|  14. Hook records session ID as uploaded (local dedup ledger)       |
+---------------------------------------------------------------------+
```

### Storage Architecture

The system uses two complementary stores:

```
+---------------------------------------------------------------------+
| R2 (blob storage) — raw transcripts + metadata files                |
|                                                                     |
|   bucket/                                                           |
|     {project}/                                                      |
|       {timestamp}_{session_id}/                                     |
|         raw.jsonl   — original transcript, byte-for-byte            |
|         meta.json   — full extracted metadata (FR-003 fields)       |
|                                                                     |
| D1 (SQLite) — queryable session catalog                             |
|                                                                     |
|   sessions table — one row per ingested session                     |
|     indexed on: session_id (PK), project, timestamp_start,          |
|     model, thinking_used                                            |
+---------------------------------------------------------------------+
```

R2 example:

```
+---------------------------------------------------------------------+
| session-capture/                                                    |
|   acme-api/                                                         |
|     20260326T143000Z_abc123/                                        |
|       raw.jsonl                                                     |
|       meta.json                                                     |
|   acme-web/                                                         |
|     20260325T091500Z_def456/                                        |
|       raw.jsonl                                                     |
|       meta.json                                                     |
+---------------------------------------------------------------------+
```

### Authentication Flow

```
+---------------------------------------------------------------------+
| Developer Machine            Cloudflare Edge         R2 / D1        |
|                                                                     |
| Hook script                                                         |
|   — attaches CF Access   -->  Cloudflare Access                     |
|     service token header        — validates JWT                     |
|                                 — checks IdP policy                 |
|                                 — if invalid: 401                   |
|                                 — if valid:                         |
|                               Ingest Worker                         |
|                                 — parses JSONL                      |
|                                 — extracts metadata                 |
|                                 — writes to R2   ------------->     |
|                                 — inserts into D1 ------------>     |
|                                 — returns 200    <-------------     |
|   <-- 200 OK                                                        |
|   — records upload                                                  |
+---------------------------------------------------------------------+
```

### D1 Schema (sessions table)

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
    models              TEXT NOT NULL,       -- JSON array, e.g. ["claude-opus-4-6"]
    primary_model       TEXT NOT NULL,       -- most-used model in session
    thinking_used       INTEGER NOT NULL DEFAULT 0,  -- boolean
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
    tool_usage          TEXT NOT NULL,       -- JSON object, e.g. {"Read":8,"Edit":3}
    subagent_count      INTEGER NOT NULL DEFAULT 0,
    subagent_types      TEXT,                -- JSON array, e.g. ["Explore","general-purpose"]

    -- Stop reasons
    stop_reasons        TEXT,                -- JSON array, e.g. ["end_turn","tool_use"]

    -- Size
    transcript_bytes    INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_sessions_project        ON sessions(project);
CREATE INDEX idx_sessions_timestamp      ON sessions(timestamp_start);
CREATE INDEX idx_sessions_model          ON sessions(primary_model);
CREATE INDEX idx_sessions_thinking       ON sessions(thinking_used);
```

### Metadata File Schema (meta.json in R2)

The R2 meta.json contains the same fields as the D1 row, serialized as JSON. This provides a self-contained record alongside the transcript that does not depend on D1 availability.

```json
{
  "session_id": "abc123",
  "project": "acme-api",
  "r2_key_prefix": "acme-api/20260326T143000Z_abc123",
  "timestamp_start": "2026-03-26T14:30:00Z",
  "timestamp_end": "2026-03-26T15:12:47Z",
  "ingested_at": "2026-03-26T15:13:02Z",
  "cwd": "/Users/dev/acme-api",
  "git_branch": "main",
  "entrypoint": "cli",
  "permission_mode": "default",
  "session_end_source": "prompt_input_exit",
  "claude_code_version": "2.1.83",
  "models": ["claude-opus-4-6"],
  "primary_model": "claude-opus-4-6",
  "thinking_used": true,
  "service_tier": "standard",
  "total_input_tokens": 45000,
  "total_output_tokens": 12000,
  "total_cache_creation_tokens": 8500,
  "total_cache_read_tokens": 32000,
  "message_count": 47,
  "user_messages": 20,
  "assistant_messages": 27,
  "turn_count": 12,
  "total_duration_ms": 2562000,
  "tool_usage": {
    "Read": 8,
    "Edit": 3,
    "Bash": 1
  },
  "subagent_count": 2,
  "subagent_types": ["Explore", "general-purpose"],
  "stop_reasons": ["end_turn", "tool_use"],
  "transcript_bytes": 284719
}
```
