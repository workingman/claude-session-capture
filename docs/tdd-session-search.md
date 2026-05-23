# TDD: Session Search & Retrieval

## 0. Metadata

| Attribute          | Details                                                          |
| :----------------- | :--------------------------------------------------------------- |
| **Author**         | Geoff                                                            |
| **Company**        | Sense & Motion                                                   |
| **Status**         | Draft                                                            |
| **PRD**            | [`prd-session-search.md`](prd-session-search.md)                 |
| **Date**           | 2026-03-27                                                       |
| **Scope**          | Search & Retrieval (Phase 1: BM25 keyword — built; Phase 2: semantic + hybrid — to build) |
| **Sibling TDD**    | [`tdd-session-ingest.md`](tdd-session-ingest.md) (ingestion pipeline) |
| **Standards docs** | None yet                                                         |

---

## 1. Technology Choices

### Existing (Phase 1 — deployed)

| Component | Choice | Rationale |
| :--- | :--- | :--- |
| **Worker language** | TypeScript | Inherited from ingest pipeline. Type safety across search types, chunk interfaces, and API contracts. |
| **Worker runtime** | Cloudflare Workers (V8 isolate) | PRD-mandated. Same runtime as ingest. |
| **Metadata store** | Cloudflare D1 (edge SQLite) | Sessions and chunks tables. D1's FTS5 extension enables BM25 search without an external service. |
| **Full-text search** | D1 FTS5 (`chunks_fts` virtual table) | SQLite FTS5 provides BM25 ranking natively. No external search service needed. Standalone mode (no `content=` sync) gives explicit control over what is indexed. |
| **Result fusion** | Reciprocal Rank Fusion (RRF, k=60) | Rank-based fusion that requires no model inference. Fast, well-understood, and extensible to N ranking signals. Already implemented in `services/rrf.ts`. |
| **Chunking strategy** | Turn-based, max 2000 chars, 200 char overlap | Conversational turns are the natural semantic unit. Overlap prevents information loss at split boundaries. |
| **Frontend** | Inline HTML from Worker | No build toolchain, no separate hosting. Three pages (search, browse, detail) served directly. |
| **Testing** | Vitest + Miniflare | Cloudflare-recommended. Local D1/R2/Vectorize bindings for integration tests. |

### New (Phase 2 — to build)

| Component | Choice | Rationale | Alternatives considered |
| :--- | :--- | :--- | :--- |
| **Embedding model** | `@cf/baai/bge-base-en-v1.5` via Workers AI | 768 dimensions, 512 token max input, $0.067/M tokens. Best balance of quality, cost, and speed for a code-conversation corpus. Cloudflare-native, no external API keys. | `bge-small-en-v1.5` (384 dims, cheaper but measurably less accurate on retrieval benchmarks); `bge-large-en-v1.5` (1024 dims, higher quality but overkill for this corpus size and query patterns). |
| **Vector store** | Cloudflare Vectorize (cosine similarity) | Native CF integration, globally distributed, no external dependencies. 5M vector limit per index is well within expected volume. Metadata filtering for owner/project/session_id. | Pinecone (external dependency, egress costs, latency); Weaviate (self-hosted complexity). |
| **Async embedding pipeline** | Cloudflare Queues | Decouples embedding latency from ingest response. After FTS indexing completes, chunks are enqueued. Queue consumer calls Workers AI and upserts to Vectorize. Provides retry semantics and backpressure without custom infrastructure. | Direct `waitUntil` for embedding (risks CPU timeout on large sessions); external queue (unnecessary complexity when CF Queues is native). |
| **Workers AI binding** | `env.AI` (`Ai` type) | First-party binding. Single function call: `env.AI.run(model, { text: string[] })`. Batch up to 100 texts per call. | REST API to Workers AI (unnecessary when binding is available). |

---

## 2. Architecture Overview

### System Architecture

See companion diagram: [`tdd-session-search-figure1.mmd`](tdd-session-search-figure1.mmd)

The system extends the existing ingest pipeline with two new data flows:

1. **Embedding pipeline** (write path): ingest -> chunk -> FTS index + queue -> embed -> vectorize
2. **Hybrid search** (read path): query -> (keyword via FTS5 | semantic via embed+vectorize) -> RRF -> results

### Ingest-to-Index Data Flow

See companion diagram: [`tdd-session-search-figure3.mmd`](tdd-session-search-figure3.mmd)

When a session is ingested via `POST /ingest`:

1. The ingest handler parses, stores to R2/D1, and returns `200 OK` immediately.
2. `ctx.waitUntil` runs the async indexing pipeline:
   a. The chunker splits the transcript into turn-based chunks.
   b. **FTS indexing** inserts chunks into `chunks` and `chunks_fts` tables (Phase 1, existing).
   c. **Queue producer** batches chunks into queue messages and sends to `EMBED_QUEUE` (Phase 2, new).
3. The queue consumer processes messages asynchronously (seconds later):
   a. Extracts chunk texts from each message.
   b. Calls Workers AI to generate 768-dim embeddings.
   c. Upserts vectors with metadata to Vectorize.

### Hybrid Search Flow

See companion diagram: [`tdd-session-search-figure2.mmd`](tdd-session-search-figure2.mmd)

When `GET /search?q=...&mode=hybrid` is called:

1. The query text is embedded via Workers AI (single text, returns 768-dim vector).
2. BM25 and semantic searches run in parallel, each over-fetching 2x the requested limit.
3. Results are fused via RRF (k=60) into a single ranking.
4. Top-N results are enriched with session metadata from D1 via a shared `enrichFromD1` helper.
5. The response includes ranked results with text snippets.

For `mode=keyword`, only the BM25 arm runs (no embedding needed). For `mode=semantic`, only the vector arm runs (query is still embedded).

---

## 3. Data Models

### 3.1 Existing D1 Schema (reference)

Defined in the ingest TDD and migrations `0001_initial.sql`, `0002_add_owner.sql`, `0003_search.sql`.

**sessions** table: Full session metadata (35 columns). Primary key: `session_id`.

**chunks** table: Indexed turn-level chunks for search.

```sql
CREATE TABLE chunks (
    chunk_id    TEXT PRIMARY KEY,   -- format: {session_id}:{turn_index}:{chunk_index}
    session_id  TEXT NOT NULL,
    turn_index  INTEGER NOT NULL,
    chunk_index INTEGER NOT NULL,
    text        TEXT NOT NULL,
    owner       TEXT NOT NULL,
    project     TEXT NOT NULL,
    timestamp   TEXT NOT NULL DEFAULT '',
    indexed_at  TEXT NOT NULL
);
```

**chunks_fts** table: FTS5 virtual table for BM25 search.

```sql
CREATE VIRTUAL TABLE chunks_fts USING fts5(
    chunk_id, session_id, text, owner, project
);
```

### 3.2 New: Queue Message Type

```typescript
interface EmbedQueueMessage {
  sessionId: string;
  chunks: Array<{
    chunkId: string;       // joins to chunks.chunk_id and becomes Vectorize vector ID
    text: string;          // chunk text to embed
    sessionId: string;     // denormalized for Vectorize metadata
    owner: string;         // denormalized for Vectorize metadata filtering
    project: string;       // denormalized for Vectorize metadata filtering
    turnIndex: number;     // denormalized for Vectorize metadata
  }>;
}
```

Queue messages are batched: max `MAX_CHUNKS_PER_MESSAGE = 50` chunks per message to stay within the 128 KB message size limit. A session with 200 chunks produces 4 queue messages.

### 3.3 New: Vectorize Vector Schema

Each vector in the Vectorize index:

| Field | Type | Description |
| :--- | :--- | :--- |
| **id** | `string` | Chunk ID (`{session_id}:{turn_index}:{chunk_index}`). Joins back to `chunks.chunk_id` in D1. |
| **values** | `number[768]` | Embedding from `@cf/baai/bge-base-en-v1.5`. |
| **metadata.session_id** | `string` | For filtering by session. |
| **metadata.owner** | `string` | For filtering by owner. |
| **metadata.project** | `string` | For filtering by project. |
| **metadata.turn_index** | `number` | For ordering/context within a session. |

Vectorize is configured with `cosine` similarity metric. The index name follows the org-prefix pattern: `sam-session-capture-vectors` (matching the existing `sam-session-capture` D1 database and `sam-session-transcripts` R2 bucket naming).

### 3.4 New: wrangler.toml Additions

The following bindings are added to the existing `wrangler.toml`:

```toml
# Workers AI binding for embeddings
[ai]
binding = "AI"

# Vectorize index for semantic search
[[vectorize]]
binding = "VECTORIZE"
index_name = "sam-session-capture-vectors"

# Queue producer for async embedding
[[queues.producers]]
binding = "EMBED_QUEUE"
queue = "sam-session-capture-embed"

# Queue consumer configuration
[[queues.consumers]]
queue = "sam-session-capture-embed"
max_batch_size = 10
max_batch_timeout = 5
max_retries = 3
dead_letter_queue = "sam-session-capture-embed-dlq"
```

### 3.5 New: Env Type Additions

```typescript
export interface Env {
  TRANSCRIPTS: R2Bucket;
  DB: D1Database;
  ENVIRONMENT: string;
  // Phase 2 additions
  AI: Ai;
  VECTORIZE: VectorizeIndex;
  EMBED_QUEUE: Queue<EmbedQueueMessage>;
}
```

---

## 4. Interface Contracts

### 4.1 Embedding Service (`services/embedding.ts`)

```typescript
/**
 * Embed an array of texts using Workers AI.
 * Batches internally to respect the 100-text-per-call limit.
 */
async function embedTexts(
  ai: Ai,
  texts: string[],
): Promise<number[][]>

/**
 * Embed a single query string. Convenience wrapper around embedTexts.
 */
async function embedQuery(
  ai: Ai,
  query: string,
): Promise<number[]>
```

**Implementation notes:**
- `embedTexts` splits inputs into batches of 100 (Workers AI limit) and calls `ai.run("@cf/baai/bge-base-en-v1.5", { text: batch })` for each.
- Returns `resp.data` which is `number[][]` (one 768-dim vector per input text).
- Throws on Workers AI errors (propagated to caller for retry/error handling).

### 4.2 Vector Indexer (`services/vector-indexer.ts`)

```typescript
interface ChunkVector {
  id: string;           // chunk_id
  values: number[];     // 768-dim embedding
  metadata: {
    session_id: string;
    owner: string;
    project: string;
    turn_index: number;
  };
}

/**
 * Upsert chunk vectors to Vectorize.
 * Batches internally to respect Vectorize limits.
 */
async function upsertChunkVectors(
  vectorize: VectorizeIndex,
  vectors: ChunkVector[],
): Promise<void>
```

**Implementation notes:**
- Calls `vectorize.upsert(vectors)`. Vectorize accepts up to 1000 vectors per upsert call.
- For batches larger than 1000, splits into sub-batches.
- Idempotent: upserting the same ID overwrites the previous vector.

### 4.3 Search Service Updates (`services/search.ts`)

```typescript
/**
 * Semantic search: embed query, search Vectorize, enrich from D1.
 */
async function searchSemantic(
  ai: Ai,
  vectorize: VectorizeIndex,
  db: D1Database,
  params: SearchParams,
): Promise<SearchResult[]>

/**
 * Hybrid search: run BM25 + semantic in parallel, fuse with RRF.
 * Over-fetches 2x from each arm before fusion.
 */
async function searchHybrid(
  ai: Ai,
  vectorize: VectorizeIndex,
  db: D1Database,
  params: SearchParams,
): Promise<SearchResult[]>

/**
 * Shared helper: given chunk IDs, fetch chunk text + session metadata from D1.
 * Used by both semantic and keyword search paths to avoid duplicate code.
 */
async function enrichFromD1(
  db: D1Database,
  chunkIds: string[],
): Promise<Map<string, SearchResult>>
```

**`searchSemantic` flow:**
1. Call `embedQuery(ai, params.query)` to get query vector.
2. Build Vectorize filter from `params.owner` and `params.project`.
3. Call `vectorize.query(queryVec, { topK: params.limit, returnMetadata: "all", filter })`.
4. Extract matched chunk IDs.
5. Call `enrichFromD1(db, chunkIds)` to get full result objects.
6. Return results ordered by Vectorize similarity score.

**`searchHybrid` flow:**
1. Call `embedQuery(ai, params.query)` to get query vector.
2. Run `searchKeyword` (BM25, limit=2*params.limit) and `vectorize.query` (topK=2*params.limit) in parallel.
3. Convert both result sets to `RankedItem[]` arrays.
4. Call `sortedFusion(bm25Ranked, semanticRanked)` to get fused scores.
5. Take top `params.limit` chunk IDs from the fused ranking.
6. Call `enrichFromD1(db, topChunkIds)` to get full result objects.
7. Return results ordered by fused RRF score.

### 4.4 Queue Consumer Handler (`handlers/queue.ts`)

```typescript
/**
 * Cloudflare Queue consumer handler.
 * Processes batches of EmbedQueueMessage: embed chunk texts, upsert to Vectorize.
 */
async function handleQueue(
  batch: MessageBatch<EmbedQueueMessage>,
  env: Env,
  ctx: ExecutionContext,
): Promise<void>
```

**Implementation notes:**
- Iterates over `batch.messages`.
- For each message: extracts chunk texts, calls `embedTexts`, builds `ChunkVector[]`, calls `upsertChunkVectors`.
- Per-message error handling: if embedding or upsert fails for one message, that message is retried (not acked). Other messages in the batch are acked independently.
- After `max_retries` (3), failed messages go to the dead letter queue.

### 4.5 Search Handler Updates (`handlers/search.ts`)

The existing `GET /search` handler is updated to dispatch by mode:

```
GET /search?q=<query>&mode=<keyword|semantic|hybrid>&owner=<owner>&project=<project>&limit=<N>
```

| Parameter | Required | Default | Notes |
| :--- | :--- | :--- | :--- |
| `q` | Yes | -- | Search query text |
| `mode` | No | `hybrid` | `keyword`, `semantic`, or `hybrid`. Default changes from `keyword` (Phase 1) to `hybrid` (Phase 2). |
| `owner` | No | -- | Filter by owner |
| `project` | No | -- | Filter by project |
| `limit` | No | `20` | Max results, clamped to [1, 100] |

**Response** (unchanged schema):

```typescript
interface SearchResponse {
  query: string;
  mode: SearchMode;
  total: number;
  results: SearchResult[];
}
```

### 4.6 Reindex Endpoint (`POST /admin/reindex`)

```
POST /admin/reindex
Content-Type: application/json

Body (optional):
{
  "owner": "geoff",     // filter to specific owner
  "project": "my-app",  // filter to specific project
  "batchSize": 10       // sessions per batch, default 10
}
```

| Status | Condition | Body |
| :--- | :--- | :--- |
| `200 OK` | Reindex completed | `{"status":"ok","indexed":42,"skipped":3,"errors":1}` |
| `401 Unauthorized` | Missing CF Access headers | `{"error":"unauthorized"}` |

**Flow:**
1. Query D1 for sessions matching filters whose `session_id` does not appear in `chunks`.
2. For each unindexed session, fetch raw transcript from R2.
3. Chunk, FTS-index, and enqueue for embedding.
4. Return progress summary.

Protected by the same auth guard as `POST /ingest`.

---

## 5. Directory Structure

New and modified files relative to the existing codebase:

```
worker/src/
  index.ts                          # MODIFIED: add AI, VECTORIZE, EMBED_QUEUE to Env
  router.ts                         # MODIFIED: add POST /admin/reindex route
  handlers/
    search.ts                       # MODIFIED: dispatch by mode (keyword/semantic/hybrid)
    ingest.ts                       # MODIFIED: enqueue chunks after FTS indexing
    queue.ts                        # NEW: queue consumer handler
    reindex.ts                      # NEW: POST /admin/reindex handler
    frontend.ts                     # MODIFIED: enable semantic/hybrid mode selectors
  services/
    embedding.ts                    # NEW: embedTexts, embedQuery
    vector-indexer.ts               # NEW: upsertChunkVectors
    search.ts                       # MODIFIED: add searchSemantic, searchHybrid, enrichFromD1
    rrf.ts                          # EXISTING: no changes needed
    chunker.ts                      # EXISTING: no changes needed
    fts-indexer.ts                  # EXISTING: no changes needed
  types/
    search.ts                       # MODIFIED: add EmbedQueueMessage type
worker/
  wrangler.toml                     # MODIFIED: add [ai], [[vectorize]], [[queues.*]] bindings
```

### New files

| File | Purpose |
| :--- | :--- |
| `worker/src/services/embedding.ts` | Workers AI embedding calls. Handles batching (max 100 per call) and error propagation. |
| `worker/src/services/vector-indexer.ts` | Vectorize upsert operations. Handles batching (max 1000 per upsert) and idempotent writes. |
| `worker/src/handlers/queue.ts` | Queue consumer entry point. Iterates batch messages, embeds, upserts. Per-message error handling. |
| `worker/src/handlers/reindex.ts` | Admin endpoint for backfilling embeddings on existing sessions. |

### Modified files

| File | Changes |
| :--- | :--- |
| `worker/src/index.ts` | Add `AI`, `VECTORIZE`, `EMBED_QUEUE` to `Env` interface. Export queue consumer handler. |
| `worker/src/router.ts` | Add `POST /admin/reindex` route with auth guard. |
| `worker/src/handlers/search.ts` | Dispatch to `searchKeyword`, `searchSemantic`, or `searchHybrid` based on `mode` param. Change default mode from `keyword` to `hybrid`. |
| `worker/src/handlers/ingest.ts` | After FTS indexing in `waitUntil`, batch chunks into `EmbedQueueMessage`s and send to `EMBED_QUEUE`. |
| `worker/src/handlers/frontend.ts` | Remove `disabled` attribute from hybrid/semantic mode options in the search page. |
| `worker/src/services/search.ts` | Add `searchSemantic`, `searchHybrid`, and `enrichFromD1` functions. Refactor existing `searchKeyword` to use `enrichFromD1` for consistency. |
| `worker/src/types/search.ts` | Add `EmbedQueueMessage` interface. |
| `worker/wrangler.toml` | Add `[ai]`, `[[vectorize]]`, `[[queues.producers]]`, `[[queues.consumers]]` sections. |

---

## 6. Key Implementation Decisions

### 6.1 Reuse Existing Chunks for Embeddings

The current turn-based chunker produces chunks up to 2000 characters with 200-character overlap. At roughly 4 characters per token, this yields chunks of approximately 500 tokens -- close to the `bge-base-en-v1.5` model's 512-token input limit. This is a fortunate alignment: no separate embedding-specific chunking is needed. The same `Chunk[]` array produced during ingest feeds both FTS indexing and the embedding queue.

Chunks that slightly exceed 512 tokens are silently truncated by the model. The 200-character overlap ensures that truncated content is still captured in the adjacent chunk's embedding.

### 6.2 Queue Message Batching

Queue messages are constrained by Cloudflare's 128 KB message size limit. With chunk text averaging 1000-1500 characters plus metadata overhead, each message can safely hold up to 50 chunks (`MAX_CHUNKS_PER_MESSAGE = 50`). The batching logic in the ingest handler:

```
total chunks -> split into groups of 50 -> one queue message per group
```

A typical session with 30 turns and no oversized turns produces 30 chunks and a single queue message. A large session with 200 chunks produces 4 messages.

### 6.3 Per-Message Error Handling in Queue Consumer

The queue consumer processes batches of up to 10 messages (per `max_batch_size` config). Error handling is per-message, not per-batch:

- If embedding fails for one message (e.g., Workers AI rate limit), only that message is retried. Other messages in the batch are acked.
- Cloudflare Queues provides this via `message.ack()` and `message.retry()` on individual messages.
- After 3 retries (`max_retries`), failed messages are routed to the dead letter queue for investigation.

This prevents a single bad session from blocking the entire pipeline.

### 6.4 Vectorize Eventual Consistency

Vectorize is eventually consistent -- vectors may not be immediately queryable after upsert. This is acceptable because:

- The embedding pipeline is already async (queue-based, seconds of latency).
- Users searching for a session they just created will find it via BM25 (synchronous FTS indexing) before vectors are available.
- Hybrid mode gracefully degrades: if vectors are not yet available, the BM25 arm still returns results, and RRF fusion works with any number of input rankings.

### 6.5 Shared `enrichFromD1` Helper

Both `searchKeyword` and `searchSemantic` need to join chunk IDs back to session metadata. Rather than duplicating this logic, a shared `enrichFromD1(db, chunkIds)` function:

1. Takes an array of chunk IDs.
2. Queries D1: `SELECT c.*, s.primary_model, s.git_branch, ... FROM chunks c LEFT JOIN sessions s ON c.session_id = s.session_id WHERE c.chunk_id IN (...)`.
3. Returns a `Map<string, SearchResult>` keyed by chunk ID.

The existing `searchKeyword` function is refactored to use this helper, replacing its inline JOIN query. This ensures consistent result formatting across all search modes.

### 6.6 Hybrid Search Over-Fetch Strategy

Hybrid search over-fetches 2x from each arm before RRF fusion:

- BM25 arm: `LIMIT 2 * params.limit`
- Semantic arm: `topK: 2 * params.limit`
- After fusion: take top `params.limit`

Over-fetching ensures that RRF has enough candidates to produce a high-quality fused ranking. Without over-fetching, a document ranked 20th in one arm (just inside the limit) could be ranked 1st in the other arm but would be missed entirely.

The 2x factor is a pragmatic choice. Higher factors increase D1/Vectorize load with diminishing returns.

### 6.7 Vectorize Filter Construction

Vectorize supports metadata filtering on query. Filters are constructed from search params:

```typescript
const filter: VectorizeVectorMetadataFilter = {};
if (params.owner) {
  filter["owner"] = { $eq: params.owner };
}
if (params.project) {
  filter["project"] = { $eq: params.project };
}
```

Filters are applied server-side by Vectorize before cosine similarity ranking, so they do not consume topK slots with irrelevant results.

### 6.8 Embedding the Query

For semantic and hybrid modes, the search query is embedded with the same model (`bge-base-en-v1.5`) used for chunk embeddings. The query embedding uses `embedQuery(ai, query)` which is a thin wrapper around `embedTexts(ai, [query])` returning the single vector.

The query embedding call adds approximately 20-50ms of latency to the search request (Workers AI inference time). This runs in parallel with the BM25 arm in hybrid mode, so it does not add to total latency when the BM25 query takes longer.

---

## 7. Open Questions

| # | Topic | Question | Impact | Proposed Resolution |
| :--- | :--- | :--- | :--- | :--- |
| 1 | **Vectorize filter syntax** | The Vectorize metadata filter API supports `$eq` for string matching. Does it support `$in` for matching against multiple values (e.g., multiple projects)? | Low | Phase 2 only needs single-value filters per the PRD. Verify `$eq` works at implementation time. Multi-value filters can be added later if needed. |
| 2 | **Backfill strategy for existing chunks** | Existing sessions have FTS-indexed chunks but no embeddings. The `/admin/reindex` endpoint handles this, but what is the expected volume and should it be rate-limited? | Medium | Start with `batchSize=10` (default). The queue provides natural backpressure. Monitor Workers AI usage during backfill and adjust batch size if rate-limited. |
| 3 | **Vectorize index creation** | The Vectorize index must be created before first use (`wrangler vectorize create`). Should this be a migration step or a manual setup step? | Low | Manual setup step, documented alongside D1 database creation. One-time: `wrangler vectorize create sam-session-capture-vectors --dimensions=768 --metric=cosine`. |
| 4 | **Queue creation** | Cloudflare Queues must be created before deployment. Is `wrangler queues create` sufficient, or does `wrangler deploy` handle this automatically when `[[queues.producers]]` is declared? | Low | Verify at implementation time. If manual creation is needed, document alongside Vectorize index creation. |
| 5 | **Dead letter queue handling** | Messages that fail 3 retries go to the DLQ. What is the operational process for investigating and replaying DLQ messages? | Low | For Phase 2 launch, log a warning. Build DLQ replay tooling only if error rates warrant it. The `/admin/reindex` endpoint can re-embed specific sessions manually. |
| 6 | **Workers AI cold start** | Does the first embedding call per isolate incur additional latency (model loading)? If so, does this affect search latency for the first query after an idle period? | Low | Measure at implementation time. If problematic, consider a keepalive/warmup strategy. Not blocking for Phase 2 launch. |

---

## 8. Risk Register

| # | Risk | Likelihood | Impact | Mitigation |
| :--- | :--- | :--- | :--- | :--- |
| 1 | **Workers AI rate limits** hit during bulk backfill or high-ingest periods, causing embedding failures | Medium | Medium -- embeddings delayed, semantic search temporarily incomplete; BM25 still works | Queue retry semantics (3 retries with backoff). Dead letter queue catches persistent failures. Backfill endpoint uses conservative batch size. Monitor Workers AI usage dashboard. |
| 2 | **Vectorize eventual consistency** causes recently ingested sessions to be missing from semantic search | High (by design) | Low -- BM25 finds them immediately; semantic catches up within seconds | Hybrid mode degrades gracefully. Document expected consistency window. Not a bug, a known trade-off. |
| 3 | **Queue message size exceeds 128 KB** for sessions with unusually large or numerous chunks | Low | Medium -- message rejected, embeddings not created for that session | `MAX_CHUNKS_PER_MESSAGE = 50` provides headroom. At 2000 chars/chunk + metadata, 50 chunks is approximately 110 KB. If exceeded, split into smaller messages. |
| 4 | **Embedding model token truncation** at the 512-token boundary silently loses information from the tail of long chunks | Medium | Low -- the 200-char overlap means the truncated portion is captured in the adjacent chunk's embedding | Acceptable trade-off. The chunker's 2000-char max produces chunks that are typically 400-500 tokens, so most chunks fit within the limit. Monitor embedding quality; if retrieval degrades, reduce `MAX_CHUNK_LENGTH`. |
| 5 | **Vectorize index approaching 5M vector limit** for high-volume orgs | Low | High -- new vectors rejected, semantic search stops updating | Monitor vector count. At an estimated 30 chunks/session and 20 sessions/day, a single org generates ~220K vectors/year. The 5M limit accommodates ~23 years of usage. |
| 6 | **Workers AI model deprecation** -- `bge-base-en-v1.5` removed or replaced by Cloudflare | Low | High -- embedding pipeline breaks; existing vectors become incompatible with new model | Pin to the specific model ID. If deprecated, requires full re-embedding via `/admin/reindex` (which already handles this flow). Monitor CF Workers AI changelog. |
| 7 | **Queue consumer CPU timeout** on large batches with many chunks per message | Low | Medium -- message retried, potentially repeatedly | Limit `MAX_CHUNKS_PER_MESSAGE` and `max_batch_size` to keep processing within the 30-second CPU limit. 10 messages x 50 chunks x embedding call is well within budget. |
| 8 | **D1 query latency** on `enrichFromD1` with large `IN (...)` clause | Low | Low -- slightly slower search responses | The maximum IN clause size is `params.limit` (capped at 100). D1 handles this comfortably. If needed, batch the query. |
