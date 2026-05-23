import { StorageError } from "../errors.js";
import type { SessionMetadata } from "../types/metadata.js";

/**
 * Write session artifacts to R2 in parallel.
 *
 * Layout:
 *   {keyPrefix}session.md  — human-readable markdown transcript
 *   {keyPrefix}raw.jsonl   — original JSONL transcript (lossless archive)
 *   {keyPrefix}meta.json   — JSON-serialized SessionMetadata
 *
 * @param bucket     R2 bucket binding
 * @param keyPrefix  Key prefix including trailing slash
 * @param markdown   Rendered markdown session log
 * @param transcript Raw JSONL transcript string
 * @param metadata   Fully-built SessionMetadata
 */
export async function storeSession(
  bucket: R2Bucket,
  keyPrefix: string,
  markdown: string,
  transcript: string,
  metadata: SessionMetadata,
): Promise<void> {
  try {
    await Promise.all([
      bucket.put(`${keyPrefix}session.md`, markdown, {
        httpMetadata: { contentType: "text/markdown" },
      }),
      bucket.put(`${keyPrefix}raw.jsonl`, transcript, {
        httpMetadata: { contentType: "application/x-ndjson" },
      }),
      bucket.put(`${keyPrefix}meta.json`, JSON.stringify(metadata, null, 2), {
        httpMetadata: { contentType: "application/json" },
      }),
    ]);
  } catch (err) {
    throw new StorageError("R2 write failed", { cause: err });
  }
}
