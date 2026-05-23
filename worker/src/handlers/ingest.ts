import type { Env } from "../index.js";
import type { IngestEnvelope } from "../types/envelope.js";
import type { EmbedQueueMessage } from "../types/search.js";
import type { Chunk } from "../services/chunker.js";
import { ValidationError, ParseError, StorageError } from "../errors.js";
import { parseTranscript } from "../services/transcript-parser.js";
import { buildMetadata } from "../services/metadata-builder.js";
import { renderTranscript } from "../services/transcript-renderer.js";
import { storeSession } from "../services/r2-store.js";
import { insertSession } from "../services/d1-store.js";
import { chunkTranscript } from "../services/chunker.js";
import { indexChunksToFts } from "../services/fts-indexer.js";

/**
 * Map a caught error to an appropriate HTTP JSON response.
 * 500 responses intentionally omit internal error details.
 */
function mapErrorToResponse(err: unknown): Response {
  if (err instanceof ValidationError) {
    return Response.json({ error: err.message }, { status: 400 });
  }
  if (err instanceof ParseError) {
    return Response.json({ error: err.message }, { status: 400 });
  }
  if (err instanceof StorageError) {
    return Response.json({ error: "internal error" }, { status: 500 });
  }
  // Unexpected error — do not leak details
  return Response.json({ error: "internal error" }, { status: 500 });
}

function requiredHeader(request: Request, name: string): string {
  const value = request.headers.get(name);
  if (!value || value.length === 0) {
    throw new ValidationError(`Missing or empty header '${name}'`);
  }
  return value;
}

function optionalHeader(request: Request, name: string, fallback: string): string {
  const value = request.headers.get(name);
  return value && value.length > 0 ? value : fallback;
}

/**
 * Build an IngestEnvelope from request headers + raw NDJSON body.
 * Throws ValidationError on missing required fields.
 */
function envelopeFromRequest(request: Request, transcript: string): IngestEnvelope {
  if (transcript.length === 0) {
    throw new ValidationError("Empty request body");
  }

  const sessionId = requiredHeader(request, "X-Session-Id");
  const owner = requiredHeader(request, "X-Owner");

  const cwd = request.headers.get("X-Cwd") || "";
  const projectDir = request.headers.get("X-Project-Dir") || "";

  if (cwd.length === 0 && projectDir.length === 0) {
    throw new ValidationError("Missing both 'X-Cwd' and 'X-Project-Dir' — at least one is required");
  }

  return {
    hook: {
      session_id: sessionId,
      owner,
      project_dir: projectDir.length > 0 ? projectDir : cwd,
      cwd: cwd.length > 0 ? cwd : projectDir,
      permission_mode: optionalHeader(request, "X-Permission-Mode", "default"),
      model_at_start: optionalHeader(request, "X-Model", "unknown"),
      claude_code_version: optionalHeader(request, "X-CC-Version", "unknown"),
      session_end_source: optionalHeader(request, "X-Session-End-Source", "unknown"),
      git_branch: request.headers.get("X-Git-Branch") || undefined,
      entrypoint: request.headers.get("X-Entrypoint") || undefined,
    },
    transcript,
  };
}

const MAX_CHUNKS_PER_MESSAGE = 50;

/**
 * Batch chunks into EmbedQueueMessage objects and send to the embed queue.
 * Failures are silently caught so they never affect ingest or FTS indexing.
 */
export async function enqueueForEmbedding(
  queue: Queue<EmbedQueueMessage>,
  sessionId: string,
  chunks: Chunk[],
): Promise<void> {
  if (chunks.length === 0) return;

  for (let i = 0; i < chunks.length; i += MAX_CHUNKS_PER_MESSAGE) {
    const batch = chunks.slice(i, i + MAX_CHUNKS_PER_MESSAGE);
    const message: EmbedQueueMessage = {
      sessionId,
      chunks: batch.map((c) => ({
        chunkId: c.chunk_id,
        text: c.text,
        sessionId: c.session_id,
        owner: c.owner,
        project: c.project,
        turnIndex: c.turn_index,
      })),
    };
    await queue.send(message);
  }
}

/**
 * POST /ingest handler.
 *
 * Pipeline: read raw NDJSON body -> build envelope from headers ->
 * parseTranscript -> buildMetadata -> renderTranscript ->
 * storeSession (R2) -> insertSession (D1) -> 200
 */
export async function handleIngest(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  try {
    const transcript = await request.text();
    const envelope = envelopeFromRequest(request, transcript);

    // Parse transcript
    const parserResult = parseTranscript(envelope.transcript);

    // Build metadata
    const metadata = buildMetadata(envelope.hook, parserResult);

    // Render transcript to markdown
    const markdown = renderTranscript(envelope.transcript, metadata);

    // Store to R2 (markdown + raw JSONL + metadata)
    await storeSession(env.TRANSCRIPTS, metadata.r2_key_prefix, markdown, envelope.transcript, metadata);

    // Store to D1
    await insertSession(env.DB, metadata);

    // Index for search (non-blocking)
    if (ctx) {
      ctx.waitUntil(
        (async () => {
          let chunks: Chunk[] = [];
          try {
            chunks = chunkTranscript(
              envelope.transcript,
              metadata.session_id,
              metadata.owner,
              metadata.project,
            );
            await indexChunksToFts(env.DB, chunks);
          } catch {
            // FTS indexing failure should not affect ingest
          }
          try {
            await enqueueForEmbedding(env.EMBED_QUEUE, metadata.session_id, chunks);
          } catch {
            // Enqueue failure should not affect ingest or FTS indexing
          }
        })(),
      );
    }

    // Success
    return Response.json({ status: "ok", session_id: envelope.hook.session_id }, { status: 200 });
  } catch (err) {
    return mapErrorToResponse(err);
  }
}
