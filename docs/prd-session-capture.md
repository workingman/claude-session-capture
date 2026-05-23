# PRD: Session Capture

## 0. Metadata

| Attribute          | Details                                  |
| :----------------- | :--------------------------------------- |
| **Author**         | Geoff                                    |
| **Company**        | Sense & Motion                           |
| **Status**         | 🟢 Approved                              |
| **Priority**       | P0                                       |
| **Date**           | 2026-03-27                               |
| **Scope**          | Ingest, Search & Retrieval (full system) |

---

## 1. Problem & Opportunity

### The Problem

Development teams using AI coding assistants generate an extraordinary density of institutional knowledge per session: problem-solving approaches, architectural decisions, debugging techniques, domain-specific solutions, and the reasoning chains that connect them. When a session ends, that knowledge evaporates. It is not searchable. It is not reusable. It is not shared across the team.

The cost compounds over time. The same problems get re-solved. The same dead ends get re-explored. Onboarding engineers cannot learn from the actual problem-solving history of the codebase they are joining. The organization's collective engineering experience exists only in the fragmented, lossy memory of individual developers.

Even when sessions are captured into durable storage, they remain write-only without a retrieval layer. Two specific pain points emerge:

**Retrieval.** "I solved this exact problem three weeks ago, but I can't find the session." Engineers re-derive solutions that already exist in their captured history. Error messages, architectural patterns, debugging techniques — all locked inside thousands of JSONL lines with no way to search across them. The knowledge decays instead of compounding.

**Visibility.** "What did the team work on this week?" Without a way to browse and search across sessions, there is no lightweight mechanism to understand team activity, spot patterns in how problems are being approached, or share context across engineers working on related codebases.

### The Opportunity

By capturing session transcripts into structured, durable storage and making them searchable — by both exact terms and by concept — an organization builds a growing library of experience, expertise, techniques, and solutions. Past solutions surface when engineers face similar problems. Team activity becomes browsable. The capture investment compounds.

This library is the foundation for:

- **Keyword search** that catches exact terms (error messages, function names, tool names)
- **Semantic search** that catches conceptual matches ("how to handle auth middleware," "database migration strategy")
- **Persistent organizational memory** — a searchable, queryable record of how problems were actually solved

Session Capture covers the full lifecycle: capturing transcripts, storing them durably, indexing them for search, and providing a web interface for retrieval.

---

## 2. Key Decisions & Trade-offs

| Decision | Rationale |
| :--- | :--- |
| **Cloudflare-only platform** — Workers + R2 + D1 + Vectorize + Workers AI | Simplicity, cost, and edge performance. R2 has zero egress fees (critical for a system that serves high-volume reads to indexing pipelines). D1 provides a queryable metadata catalog without requiring a separate database service. Workers deploy globally with no cold-start concerns. Single vendor reduces operational surface. |
| **Structured metadata in D1, raw transcripts in R2** | R2 holds the bulk data (transcripts). D1 holds the queryable catalog (one row per session with all extracted metadata). This separation keeps storage costs low while enabling SQL queries over session metadata. |
| **Two hooks — SessionStart and SessionEnd** | SessionStart provides the model identifier and configuration at the beginning of a session. SessionEnd provides the transcript path and session context at termination. Combining data from both hooks gives the richest possible metadata without parsing ambiguity. |
| **Instance-per-org architecture** — no multi-tenant data sharing | Each client organization gets its own deployment. This eliminates data isolation concerns, simplifies compliance, and makes the system safe to deploy into client environments where data must not leave their infrastructure boundary. |
| **Corporate-level auth** (not per-user) | Simplicity. The endpoints only need to verify "this request comes from someone inside the org." Per-user identity, permissions, and access control are deferred to a future scope where they actually matter. |
| **Must be deployable to client orgs with minimal customization** | Session Capture is a product, not just an internal tool. Implementation instructions and change management plans are required deliverables, not afterthoughts. |
| **Hybrid search (BM25 + semantic)** — not single-signal | Keyword catches exact terms (error messages, function names, tool names). Semantic catches conceptual matches ("how to set up CI," "database migration strategy"). Neither alone is sufficient for the diversity of queries engineers make. |
| **Reciprocal Rank Fusion (RRF)** — not cross-encoder reranking | RRF is rank-based, fast, and requires no additional model inference. Cross-encoder reranking adds latency and a dependency on a reranker model. RRF is the right starting point; reranking can be layered on later if result quality demands it. |
| **Turn-based chunking** — not document-level or fixed-window | A conversational turn (user prompt followed by assistant response) is the natural semantic unit. Document-level embeddings lose granularity in long sessions. Fixed-window splits cut across meaning boundaries. Turns preserve the question-and-answer structure that makes sessions useful. |
| **Inline HTML frontend** — not a separate app | No build toolchain, no additional hosting, no framework. The Worker serves HTML directly. This matches the instance-per-org deployment model and keeps the operational surface minimal. |
| **Index at ingest time (non-blocking)** — not batch-only | Asynchronous indexing keeps the index fresh without blocking ingest responses. A backfill endpoint handles existing sessions. This avoids a separate indexing job or cron. |

---

## 3. Functional Requirements

### Ingest Endpoint

**FR-001**: Accept POST of session transcript in JSONL format

The ingest Worker must expose a POST endpoint that accepts a session transcript as a JSONL payload in the request body.

> **Given** a valid JSONL session transcript in the request body
> **When** a POST request is made to `/ingest`
> **Then** the system accepts the payload for processing and returns a 2xx status code

---

**FR-002**: Extract comprehensive metadata from transcript and hook context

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

**FR-003**: Store raw transcript in R2

The raw JSONL transcript must be stored in R2, organized by project and session, preserving the original content byte-for-byte.

> **Given** a transcript for project `acme-api` with session ID `abc123` at timestamp `2026-03-26T14:30:00Z`
> **When** storage completes
> **Then** the object exists at key `acme-api/20260326T143000Z_abc123/raw.jsonl` in R2

---

**FR-004**: Store extracted metadata alongside transcript

The extracted metadata must be stored as a structured JSON file adjacent to the raw transcript in R2.

> **Given** a successfully extracted metadata object for the same session
> **When** storage completes
> **Then** the object exists at key `acme-api/20260326T143000Z_abc123/meta.json` in R2
> **And** the file is valid JSON containing all fields defined in FR-002

---

**FR-005**: Write session metadata to D1 catalog

The Worker must insert a row into a D1 database for each ingested session, containing all metadata fields from FR-002 in queryable columns. This catalog serves as the structured index for search and analytics.

> **Given** a successfully processed transcript for session `abc123`
> **When** the metadata has been extracted and the transcript stored in R2
> **Then** a row exists in the D1 `sessions` table with `session_id = 'abc123'`
> **And** all metadata fields (model, tokens, tool usage, timestamps, etc.) are populated

> **Given** a session `abc123` that is re-ingested (idempotent retry)
> **When** the D1 write executes
> **Then** the existing row is unchanged (INSERT OR IGNORE / ON CONFLICT DO NOTHING)
> **And** no duplicate rows are created

---

**FR-006**: Return success/failure response with appropriate status codes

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

**FR-007**: Handle transcripts up to 10 MB

The system must accept and process session transcripts up to 10 MB in size without failure. This accommodates large sessions with extensive tool output (e.g., file reads, search results, build logs).

> **Given** a valid JSONL transcript of 9.5 MB
> **When** the transcript is submitted to the ingest endpoint
> **Then** the system processes and stores it successfully

> **Given** a payload exceeding 10 MB
> **When** the payload is submitted
> **Then** the system returns HTTP 413 Payload Too Large

---

**FR-008**: Idempotent ingestion

Re-uploading the same session must not create duplicate entries. Session ID is the natural deduplication key. Idempotency must hold across both R2 (object overwrite is naturally idempotent) and D1 (INSERT OR IGNORE on session_id primary key).

> **Given** a transcript with session ID `abc123` that has already been stored
> **When** the same transcript is submitted again
> **Then** the system returns HTTP 200 (not an error) and the stored data is unchanged
> **And** no duplicate objects are created in R2
> **And** no duplicate rows are created in D1

---

### Client-Side Hooks

**FR-009**: Provide a SessionStart hook to capture initial session metadata

A hook must fire on Claude Code's `SessionStart` event to capture metadata that is only available at session initialization — specifically the `model` identifier. This metadata must be cached locally for inclusion in the SessionEnd upload.

> **Given** a developer with Claude Code and Session Capture hooks configured
> **When** a Claude Code session starts
> **Then** the SessionStart hook captures the `model` field from stdin JSON
> **And** stores it in a local cache file keyed by `session_id`

---

**FR-010**: Provide a SessionEnd hook to trigger transcript upload

A hook must fire on Claude Code's `SessionEnd` event, read the session transcript, merge in any cached SessionStart metadata, and POST the payload to the ingest endpoint.

> **Given** a developer with Claude Code installed
> **When** a Claude Code session ends
> **Then** the SessionEnd hook executes automatically
> **And** includes cached SessionStart metadata (model) in the upload payload

---

**FR-011**: Transmit transcript with authentication

The hook must read the session transcript and POST it to the configured ingest endpoint, including the appropriate authentication headers for Cloudflare Access.

> **Given** a session has ended and the transcript is available
> **When** the hook fires
> **Then** the hook sends a POST request containing the JSONL transcript and hook metadata
> **And** the request includes a valid Cloudflare Access service token header

---

**FR-012**: Track uploaded sessions (dedup guard)

The hook must maintain a local record of which session IDs have been successfully uploaded, preventing redundant uploads on retry or re-execution.

> **Given** a session ID `abc123` that was previously uploaded successfully
> **When** the hook fires for the same session
> **Then** the hook skips the upload and exits cleanly

---

**FR-013**: Catch-up mechanism for uncaptured sessions

A mechanism must exist to scan for sessions that were not captured (e.g., hook was not yet installed, network failure at session end) and upload them retroactively.

> **Given** a developer has 15 prior sessions, 10 of which have not been uploaded
> **When** the catch-up mechanism runs
> **Then** the 10 uncaptured sessions are uploaded to the ingest endpoint
> **And** the 5 already-uploaded sessions are skipped

---

### Search

**FR-014**: Keyword search (BM25)

Search session content by exact keyword or phrase matching, ranked by BM25 relevance.

> **Given** a user submits a keyword query (e.g., "ValidationError missing header")
> **When** the search executes in keyword mode
> **Then** results are returned ranked by BM25 relevance score from the full-text index
> **And** each result includes the matched chunk text, session ID, and relevance score

---

**FR-015**: Semantic search

Search session content by meaning using vector similarity, capturing conceptual matches that keyword search would miss.

> **Given** a user submits a natural language query (e.g., "how to handle authentication middleware")
> **When** the search executes in semantic mode
> **Then** the query is embedded and compared against stored chunk vectors
> **And** results are ranked by cosine similarity

---

**FR-016**: Hybrid search with RRF fusion

Combine keyword and semantic results into a single ranking using Reciprocal Rank Fusion. This is the default search mode.

> **Given** a user submits a query in hybrid mode
> **When** the search executes
> **Then** BM25 and semantic searches run in parallel
> **And** results are fused using RRF with k=60
> **And** the combined ranking is returned, ordered by fused score descending

---

**FR-017**: Search filters

Narrow search results by metadata dimensions.

> **Given** a user provides filter parameters (owner, project, date range, primary model) alongside a query
> **When** the search executes
> **Then** only chunks from sessions matching all specified filters are included
> **And** filters apply to both the BM25 and semantic search arms

---

**FR-018**: Search result format

Each result includes enough context for the user to decide whether to open the full session.

> **Given** search results are returned
> **Then** each result includes: session_id, owner, project, primary_model, git_branch, timestamp, relevance score, and a text snippet from the matched chunk
> **And** results are ordered by fused relevance score descending
> **And** the response includes the total number of results and the search mode used

---

### Indexing

**FR-019**: Automatic indexing at ingest time

New sessions are indexed for search when ingested, without blocking the ingest response.

> **Given** a session is successfully ingested via POST /ingest
> **When** the ingest response is returned (200 OK)
> **Then** indexing (chunking, FTS insertion, embedding, vector upsert) runs asynchronously
> **And** the session becomes searchable within seconds of ingest completion
> **And** indexing failure does not cause the ingest request to fail

---

**FR-020**: Turn-based chunking

Transcripts are split into searchable chunks at conversational turn boundaries.

> **Given** a transcript with N conversational turns
> **When** chunking executes
> **Then** each turn produces one or more chunks
> **And** each chunk contains the user prompt text, assistant response text, and tool names used
> **And** chunks shorter than 20 characters of meaningful text are discarded
> **And** chunks exceeding approximately 2000 characters are split into overlapping windows

---

**FR-021**: Batch reindex endpoint

An admin endpoint to index existing sessions that were ingested before search was deployed.

> **Given** sessions exist in D1/R2 that have not been indexed
> **When** POST /admin/reindex is called (with optional owner/project filters)
> **Then** unindexed sessions are fetched from R2 and indexed in batches
> **And** the endpoint is protected by the same auth as /ingest
> **And** progress is reported in the response

---

**FR-022**: Chunk content selection

Chunks contain the semantically meaningful parts of each turn, excluding noise.

> **Given** a conversational turn with user text, assistant text, thinking blocks, tool calls, and tool output
> **When** the chunk text is assembled
> **Then** it includes user prompt text and assistant response text
> **And** it includes tool names (e.g., "Read", "Edit", "Bash")
> **And** it excludes full tool output, full thinking block content, and tool input parameters

---

### Session Browsing

**FR-023**: Session list with pagination

Browse all sessions with pagination and filtering.

> **Given** sessions exist in D1
> **When** GET /sessions is called with optional owner, project, limit, and offset parameters
> **Then** a paginated list of session metadata is returned
> **And** results are sorted by timestamp_start descending (newest first)
> **And** the response includes total count for pagination

---

**FR-024**: Session detail

View full metadata for a single session.

> **Given** a valid session_id
> **When** GET /sessions/:id is called
> **Then** the complete session metadata (all D1 fields) is returned as JSON

> **Given** an invalid or nonexistent session_id
> **When** GET /sessions/:id is called
> **Then** HTTP 404 is returned

---

**FR-025**: Session transcript

View the rendered markdown transcript for a session.

> **Given** a valid session_id with an r2_key_prefix in D1
> **When** GET /sessions/:id/markdown is called
> **Then** the rendered session.md is fetched from R2 and returned with Content-Type text/markdown

---

### Web UI

**FR-026**: Search page

The primary interface for searching sessions.

> **Given** a user navigates to /
> **Then** they see a search input, a mode selector (hybrid/keyword/semantic), and optional filter controls (owner, project)
> **When** they submit a query
> **Then** results are displayed as cards showing: project, model, branch, timestamp, relevance score, and a text snippet
> **And** clicking a result navigates to the session detail page

---

**FR-027**: Session detail page

A page for viewing a single session with its full transcript.

> **Given** a user navigates to /view/:session_id
> **Then** they see session metadata (project, model, branch, timestamps, token counts) in a header
> **And** the full rendered markdown transcript below
> **And** a link back to search results

---

**FR-028**: Sessions browse page

A page for browsing all sessions without a search query.

> **Given** a user navigates to /browse
> **Then** they see a paginated table of sessions with columns: project, model, branch, timestamp, turn count, token count
> **And** can filter by owner and project
> **And** clicking a session navigates to the detail page

---

### Auth & Multi-tenancy

**FR-029**: Validate corporate authentication

All requests must pass through Cloudflare Access (or equivalent CF auth primitive) tied to the organization's corporate IdP. Unauthenticated or unauthorized requests must be rejected before reaching application logic.

> **Given** a request without a valid Cloudflare Access JWT
> **When** the request reaches any endpoint (except /health)
> **Then** the system returns HTTP 401 Unauthorized (API) or CF Access redirect (browser)

> **Given** a request with a valid Cloudflare Access JWT from the organization's IdP
> **When** the request reaches any endpoint
> **Then** the system proceeds to process the request

---

**FR-030**: Instance-per-org isolation

Each client organization gets its own deployment. No cross-org data leakage.

> **Given** an instance deployed for org A
> **When** any ingest, search, or browse operation executes
> **Then** only org A's sessions, chunks, and vectors are queried or modified
> **And** the deployment is a self-contained stack with no shared infrastructure

---

### Deployment & Operations

**FR-031**: Infrastructure-as-code for new instance deployment

Provide a deployment configuration that provisions a complete instance: R2 bucket, D1 database, Worker, Cloudflare Access policy, and DNS record.

> **Given** an operator with Cloudflare API credentials and a target domain
> **When** the deployment template is applied with org-specific variables
> **Then** a fully functional instance is provisioned
> **And** the instance is isolated from all other org instances

---

**FR-032**: Implementation guide

Provide a written guide covering: prerequisites, deployment steps, hook installation for developers, verification procedure, and troubleshooting.

> **Given** a technical operator at a client organization
> **When** they follow the implementation guide
> **Then** they can deploy a working instance and onboard their first developer without external support

---

**FR-033**: Change management checklist

Provide a checklist for rolling out Session Capture to a development team, covering: communication plan, opt-in vs. mandatory timeline, privacy considerations, FAQ for developers.

> **Given** a team lead rolling out Session Capture to a 10-person team
> **When** they follow the change management checklist
> **Then** they have addressed developer concerns, communicated the purpose and privacy posture, and have a phased rollout plan

---

## 4. Non-Goals (Out of Scope)

- Knowledge graph or entity extraction — no graph database, no entity linking between sessions
- Analytics dashboards — no token spend charts, usage trend visualizations, or team activity metrics
- Automatic memory or MCP integration — no extraction of memories for Claude Code, no MCP server endpoint
- Cross-encoder or LLM-based reranking — RRF fusion only; may revisit if result quality is insufficient
- Per-user access control — org-level auth only; no per-user session visibility
- Mobile-optimized UI — desktop browser is the target
- Real-time streaming results — results returned as a single JSON response
- Cross-organization data sharing or federation — each instance searches its own data only
- Session content transformation or summarization — no reformatting of session content at ingest time

---

## 5. Technical Constraints & Assumptions

### Platform Constraints

- Must run entirely on Cloudflare Workers + R2 + D1 + Vectorize + Workers AI — no other cloud providers
- Workers have a 128 MB memory limit and CPU time constraints (10 ms free tier, 30 s paid)
- R2 provides S3-compatible API with zero egress fees
- D1 is Cloudflare's edge SQLite database — single-writer, globally replicated reads
- D1 FTS5 extension used for full-text keyword search
- Vectorize index limit: 5M vectors per index (well within expected volume for any single org)
- Workers AI embedding model availability assumed stable
- Must integrate with corporate SSO/IdP via Cloudflare Access (or equivalent CF auth primitive)

### Deployment Constraints

- Must be deployable as a self-contained instance per organization
- Deployment configuration must be parameterized for org-specific values (domain, bucket name, IdP config)
- No shared infrastructure between organizations
- Existing D1 schema (sessions table, migrations) must not break — new migrations are additive only
- Frontend served directly from the Worker — no separate hosting, CDN, or build pipeline

### Client-Side Assumptions

- Developers have Claude Code installed and configured
- Hook scripts must work on macOS and Linux (zsh and bash)
- Developers have network access to the ingest endpoint (direct or via VPN)
- Session transcripts are available on the local filesystem in JSONL format after session end
- Session transcripts can be up to 10 MB — chunking and parsing must handle this within Worker CPU limits

---

## 6. Design

### Data Flow

The system has four stages: capture, storage, indexing, and retrieval. See companion diagrams for detailed sequence flows:

- [Ingest flow](prd-session-capture-figure1.mmd) — from client hooks through authentication to storage
- [Search flow](prd-session-capture-figure2.mmd) — from query through hybrid search to ranked results

```
+-----------------------------------------------------------------------+
| CAPTURE                                                               |
|   SessionStart hook  -->  cache model + session_id locally            |
|   SessionEnd hook    -->  read transcript, merge cached metadata,     |
|                           POST to /ingest with auth headers           |
|                                                                       |
| STORAGE                                                               |
|   Ingest Worker      -->  validate auth (Cloudflare Access)           |
|                      -->  parse JSONL, extract metadata               |
|                      -->  write raw.jsonl + meta.json to R2           |
|                      -->  insert session row into D1                  |
|                      -->  return 200 OK                               |
|                                                                       |
| INDEXING (async, non-blocking)                                        |
|   After ingest       -->  chunk transcript by conversational turns    |
|                      -->  insert chunks into D1 FTS5 index            |
|                      -->  embed chunks via Workers AI                 |
|                      -->  upsert vectors into Vectorize               |
|   Backfill endpoint  -->  batch-index previously ingested sessions    |
|                                                                       |
| RETRIEVAL                                                             |
|   Web UI / API       -->  accept search query + mode + filters        |
|                      -->  BM25 (D1 FTS5) and semantic (Vectorize)     |
|                           run in parallel                             |
|                      -->  fuse results via RRF (k=60)                 |
|                      -->  enrich with session metadata from D1        |
|                      -->  return ranked results with snippets         |
|   Browse / Detail    -->  paginated session list, full transcripts    |
+-----------------------------------------------------------------------+
```

### Storage Layout

The system uses two complementary stores:

```
+-----------------------------------------------------------------------+
| R2 (blob storage) -- raw transcripts + metadata files                 |
|                                                                       |
|   bucket/                                                             |
|     {project}/                                                        |
|       {timestamp}_{session_id}/                                       |
|         raw.jsonl   -- original transcript, byte-for-byte             |
|         meta.json   -- full extracted metadata (FR-002 fields)        |
|                                                                       |
| D1 (SQLite) -- queryable session catalog + search indexes             |
|                                                                       |
|   sessions table    -- one row per ingested session                   |
|   chunks table      -- searchable turn-based chunks                   |
|   chunks_fts table  -- FTS5 full-text index over chunk content        |
+-----------------------------------------------------------------------+
```
