# PRD: Session Search & Retrieval

## 0. Metadata

| Attribute          | Details                                                    |
| :----------------- | :--------------------------------------------------------- |
| **Author**         | Geoff                                                      |
| **Company**        | Sense & Motion                                             |
| **Status**         | 🟡 Draft                                                   |
| **Priority**       | P1                                                         |
| **Date**           | 2026-03-27                                                 |
| **Scope**          | Search & Retrieval                                         |
| **Sibling scope**  | prd-session-ingest.md (ingestion — complete and deployed)  |

---

## 1. Problem & Opportunity

### The Problem

The session-capture pipeline (prd-session-ingest.md) successfully captures Claude Code sessions into durable storage — raw transcripts in R2, structured metadata in D1. The capture investment is paying the storage bill but not yet paying dividends. Captured knowledge is write-only.

Two pain points drive this scope:

**Retrieval.** "I solved this exact problem three weeks ago, but I can't find the session." Engineers re-derive solutions that already exist in their captured history. Error messages, architectural patterns, debugging techniques — all locked inside thousands of JSONL lines with no way to search across them. The knowledge decays instead of compounding.

**Visibility.** "What did the team work on this week?" Without a way to browse and search across sessions, there is no lightweight mechanism to understand team activity, spot patterns in how problems are being approached, or share context across engineers working on related codebases.

### The Evidence

- Sessions are accumulating in R2/D1 with no read path. Every session ingested without a search layer increases the gap between what has been captured and what is accessible.
- The ingest PRD explicitly deferred search to a sibling scope: "Indexing, search, and retrieval are sibling scopes to be specified separately."
- Keyword search alone is insufficient — engineers describe problems conceptually ("how to handle auth middleware") as often as they use exact terms ("CF-Access-Client-Id header missing").

### The Opportunity

Making captured sessions searchable — by both exact terms and by concept — transforms the session library from an archive into a knowledge base. Past solutions surface when engineers face similar problems. Team activity becomes browsable. The capture investment compounds.

---

## 2. Key Decisions & Trade-offs

| Decision | Rationale |
| :--- | :--- |
| **Hybrid search (BM25 + semantic)** — not single-signal | Keyword catches exact terms (error messages, function names, tool names). Semantic catches conceptual matches ("how to set up CI," "database migration strategy"). Neither alone is sufficient for the diversity of queries engineers make. |
| **Reciprocal Rank Fusion (RRF)** — not cross-encoder reranking | RRF is rank-based, fast, and requires no additional model inference. Cross-encoder reranking adds latency and a dependency on a reranker model. RRF is the right starting point; reranking can be layered on later if result quality demands it. |
| **Turn-based chunking** — not document-level or fixed-window | A conversational turn (user prompt → assistant response) is the natural semantic unit. Document-level embeddings lose granularity in long sessions. Fixed-window splits cut across meaning boundaries. Turns preserve the question-and-answer structure that makes sessions useful. |
| **Inline HTML frontend** — not a separate app | No build toolchain, no additional hosting, no framework. The Worker serves HTML directly. This matches the instance-per-org deployment model and keeps the operational surface minimal. Rudimentary is a feature, not a limitation. |
| **Index at ingest time (non-blocking)** — not batch-only | `waitUntil` keeps the index fresh without blocking ingest responses. A backfill endpoint handles existing sessions. This avoids a separate indexing job or cron. |
| **All Cloudflare-native** — Vectorize + Workers AI + D1 FTS5 | No external vector databases or search services. Single-vendor simplicity, same as the ingest pipeline. Vectorize and Workers AI are first-party, globally distributed, and require no infrastructure management. |
| **Sam team initially, designed for productization** | Instance-per-org from the start. No multi-tenant shortcuts that would need to be ripped out later. Each deployment is a self-contained Worker + D1 + R2 + Vectorize stack. |

---

## 3. Functional Requirements

### Search

**FR-001**: Keyword search (BM25)

Search session content by exact keyword or phrase matching, ranked by BM25 relevance.

> **Given** a user submits a keyword query (e.g., "ValidationError missing header")
> **When** the search executes in keyword mode
> **Then** results are returned ranked by BM25 relevance score from the full-text index
> **And** each result includes the matched chunk text, session ID, and relevance score

---

**FR-002**: Semantic search

Search session content by meaning using vector similarity, capturing conceptual matches that keyword search would miss.

> **Given** a user submits a natural language query (e.g., "how to handle authentication middleware")
> **When** the search executes in semantic mode
> **Then** the query is embedded via Workers AI and compared against stored chunk vectors
> **And** results are ranked by cosine similarity

---

**FR-003**: Hybrid search with RRF fusion

Combine keyword and semantic results into a single ranking using Reciprocal Rank Fusion. This is the default search mode.

> **Given** a user submits a query in hybrid mode
> **When** the search executes
> **Then** BM25 and semantic searches run in parallel
> **And** results are fused using RRF with k=60
> **And** the combined ranking is returned, ordered by fused score descending

---

**FR-004**: Search filters

Narrow search results by metadata dimensions.

> **Given** a user provides filter parameters (owner, project, date range, primary model) alongside a query
> **When** the search executes
> **Then** only chunks from sessions matching all specified filters are included
> **And** filters apply to both the BM25 and semantic search arms

---

**FR-005**: Search result format

Each result includes enough context for the user to decide whether to open the full session.

> **Given** search results are returned
> **Then** each result includes: session_id, owner, project, primary_model, git_branch, timestamp, relevance score, and a text snippet from the matched chunk
> **And** results are ordered by fused relevance score descending
> **And** the response includes the total number of results and the search mode used

---

### Indexing

**FR-006**: Automatic indexing at ingest time

New sessions are indexed for search when ingested, without blocking the ingest response.

> **Given** a session is successfully ingested via POST /ingest
> **When** the ingest response is returned (200 OK)
> **Then** indexing (chunking, FTS insertion, embedding, vector upsert) runs asynchronously
> **And** the session becomes searchable within seconds of ingest completion
> **And** indexing failure does not cause the ingest request to fail

---

**FR-007**: Turn-based chunking

Transcripts are split into searchable chunks at conversational turn boundaries.

> **Given** a transcript with N conversational turns
> **When** chunking executes
> **Then** each turn produces one or more chunks
> **And** each chunk contains the user prompt text, assistant response text, and tool names used
> **And** chunks shorter than 20 characters of meaningful text are discarded
> **And** chunks exceeding approximately 2000 characters are split into overlapping windows

---

**FR-008**: Batch reindex endpoint

An admin endpoint to index existing sessions that were ingested before search was deployed.

> **Given** sessions exist in D1/R2 that have not been indexed
> **When** POST /admin/reindex is called (with optional owner/project filters)
> **Then** unindexed sessions are fetched from R2 and indexed in batches
> **And** the endpoint is protected by the same auth as /ingest
> **And** progress is reported in the response

---

**FR-009**: Chunk content selection

Chunks contain the semantically meaningful parts of each turn, excluding noise.

> **Given** a conversational turn with user text, assistant text, thinking blocks, tool calls, and tool output
> **When** the chunk text is assembled
> **Then** it includes user prompt text and assistant response text
> **And** it includes tool names (e.g., "Read", "Edit", "Bash")
> **And** it excludes full tool output, full thinking block content, and tool input parameters

---

### Session Browsing

**FR-010**: Session list with pagination

Browse all sessions with pagination and filtering.

> **Given** sessions exist in D1
> **When** GET /sessions is called with optional owner, project, limit, and offset parameters
> **Then** a paginated list of session metadata is returned
> **And** results are sorted by timestamp_start descending (newest first)
> **And** the response includes total count for pagination

---

**FR-011**: Session detail

View full metadata for a single session.

> **Given** a valid session_id
> **When** GET /sessions/:id is called
> **Then** the complete session metadata (all D1 fields) is returned as JSON

> **Given** an invalid or nonexistent session_id
> **When** GET /sessions/:id is called
> **Then** HTTP 404 is returned

---

**FR-012**: Session transcript

View the rendered markdown transcript for a session.

> **Given** a valid session_id with an r2_key_prefix in D1
> **When** GET /sessions/:id/markdown is called
> **Then** the rendered session.md is fetched from R2 and returned with Content-Type text/markdown

---

### Web UI

**FR-013**: Search page

The primary interface for searching sessions.

> **Given** a user navigates to /
> **Then** they see a search input, a mode selector (hybrid/keyword/semantic), and optional filter controls (owner, project)
> **When** they submit a query
> **Then** results are displayed as cards showing: project, model, branch, timestamp, relevance score, and a text snippet
> **And** clicking a result navigates to the session detail page

---

**FR-014**: Session detail page

A page for viewing a single session with its full transcript.

> **Given** a user navigates to /view/:session_id
> **Then** they see session metadata (project, model, branch, timestamps, token counts) in a header
> **And** the full rendered markdown transcript below
> **And** a link back to search results

---

**FR-015**: Sessions browse page

A page for browsing all sessions without a search query.

> **Given** a user navigates to /browse
> **Then** they see a paginated table of sessions with columns: project, model, branch, timestamp, turn count, token count
> **And** can filter by owner and project
> **And** clicking a session navigates to the detail page

---

### Auth & Multi-tenancy

**FR-016**: API authentication

All API and UI endpoints are protected by Cloudflare Access (same mechanism as the ingest endpoint).

> **Given** a request without valid Cloudflare Access credentials
> **When** any endpoint (except /health) is called
> **Then** the request is rejected (401 or CF Access redirect for browser requests)

---

**FR-017**: Instance-per-org isolation

Search is scoped to the deploying org's data. No cross-org data leakage.

> **Given** an instance deployed for org A
> **When** any search or browse operation executes
> **Then** only org A's sessions, chunks, and vectors are queried
> **And** the deployment is a self-contained Worker + D1 + R2 + Vectorize stack

---

## 4. Non-Goals (Out of Scope)

- **Knowledge graph / entity extraction** — no graph database, no entity linking between sessions
- **Analytics dashboards** — no token spend charts, usage trend visualizations, or team activity metrics
- **Automatic memory / MCP** — no extraction of memories for Claude Code, no MCP server endpoint
- **Cross-encoder or LLM-based reranking** — RRF fusion only; may revisit if result quality is insufficient
- **Per-user access control** — org-level auth only (same as ingest); no per-user session visibility
- **Mobile-optimized UI** — desktop browser is the target
- **Real-time streaming results** — results returned as a single JSON response
- **Cross-org federated search** — each instance searches its own data only
- **Content transformation** — no summarization, translation, or reformatting of session content

---

## 5. Technical Constraints & Assumptions

- Must run on Cloudflare Workers (same runtime as ingest pipeline)
- Must use only Cloudflare-native services: Vectorize, Workers AI, D1 (with FTS5), R2
- Frontend served directly from the Worker — no separate hosting, CDN, or build pipeline
- Indexing must not block the ingest response (asynchronous via `waitUntil`)
- Must be deployable as a self-contained instance per org (same model as ingest)
- Existing D1 schema (sessions table, migrations 0001–0002) must not break — new migrations are additive only
- Vectorize index limit: 5M vectors per index (well within expected volume for any single org)
- Workers AI embedding model availability assumed stable
- Session transcripts can be up to 10 MB JSONL — chunking must handle this within Worker CPU limits

---

## 6. Design & Visuals

### Search Flow

See companion diagram: [prd-session-search-figure1.mmd](prd-session-search-figure1.mmd)

The search flow:

1. User enters query in web UI with mode selection (hybrid/keyword/semantic) and optional filters
2. Worker receives GET /search with query parameters
3. For hybrid/semantic modes: query text is embedded via Workers AI
4. BM25 search (D1 FTS5) and vector search (Vectorize) run in parallel
5. Results are fused via RRF (k=60)
6. Top-N results are enriched with session metadata from D1
7. Ranked results with text snippets are returned to the UI

### UI Pages

Three pages, all served as inline HTML from the Worker:

**Search (/)** — The primary interface. Search box at top, mode toggle (hybrid/keyword/semantic), optional owner/project filter dropdowns. Results rendered as cards below: project name, model, branch, timestamp, relevance score, and a text snippet showing the matching content.

**Browse (/browse)** — Paginated table of all sessions. Columns: project, model, branch, timestamp, turn count, token count. Filter dropdowns for owner and project. Click any row to navigate to detail.

**Detail (/view/:id)** — Header card with session metadata (project, model, branch, start/end times, token counts, tool usage summary). Below: the full rendered markdown transcript. Back-to-search link at top.
