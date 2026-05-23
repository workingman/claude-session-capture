import { route } from "./router.js";
import { handleQueue } from "./handlers/queue.js";
import type { EmbedQueueMessage } from "./types/search.js";

export interface Env {
  TRANSCRIPTS: R2Bucket;
  DB: D1Database;
  ENVIRONMENT: string;
  AI: Ai;
  VECTORIZE: VectorizeIndex;
  EMBED_QUEUE: Queue<EmbedQueueMessage>;
  /** Anthropic API key — set via: wrangler secret put ANTHROPIC_API_KEY */
  ANTHROPIC_API_KEY: string | undefined;
  /** Generation backend: "claude" (default) or "llama" (Workers AI fallback) */
  GENERATION_MODEL: string | undefined;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return route(request, env, ctx);
  },
  async queue(batch: MessageBatch<EmbedQueueMessage>, env: Env, ctx: ExecutionContext): Promise<void> {
    await handleQueue(batch, env);
  },
} satisfies ExportedHandler<Env>;
