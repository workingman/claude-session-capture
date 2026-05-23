const MODEL = "@cf/baai/bge-m3";
const MAX_BATCH_SIZE = 100;

/**
 * Embed an array of texts into 1024-dimensional vectors using Workers AI.
 * Automatically batches into groups of 100 (Workers AI limit).
 */
export async function embedTexts(ai: Ai, texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];

  const results: number[][] = [];

  for (let i = 0; i < texts.length; i += MAX_BATCH_SIZE) {
    const batch = texts.slice(i, i + MAX_BATCH_SIZE);
    const resp = await ai.run(MODEL, { text: batch });
    results.push(...resp.data);
  }

  return results;
}

/**
 * Embed a single query string into a 1024-dimensional vector.
 * Convenience wrapper around embedTexts for search-time use.
 */
export async function embedQuery(ai: Ai, query: string): Promise<number[]> {
  const [vector] = await embedTexts(ai, [query]);
  return vector;
}
