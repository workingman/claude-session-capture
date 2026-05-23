/// <reference types="@cloudflare/vitest-pool-workers" />

declare module "cloudflare:test" {
  interface ProvidedEnv {
    DB: D1Database;
    TRANSCRIPTS: R2Bucket;
    ENVIRONMENT: string;
    AI: Ai;
    VECTORIZE: VectorizeIndex;
    EMBED_QUEUE: Queue;
  }
}

declare module "*.sql?raw" {
  const content: string;
  export default content;
}
