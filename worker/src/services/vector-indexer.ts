const MAX_UPSERT_BATCH = 1000;

export interface ChunkVector {
  id: string;
  values: number[];
  metadata: {
    session_id: string;
    owner: string;
    project: string;
    turn_index: number;
  };
}

/**
 * Upsert chunk vectors into Vectorize, batching into groups of 1000.
 * Idempotent: re-upserting the same ID overwrites the previous vector.
 */
export async function upsertChunkVectors(
  vectorize: VectorizeIndex,
  vectors: ChunkVector[],
): Promise<void> {
  if (vectors.length === 0) return;

  for (let i = 0; i < vectors.length; i += MAX_UPSERT_BATCH) {
    const batch = vectors.slice(i, i + MAX_UPSERT_BATCH);
    await vectorize.upsert(batch);
  }
}
