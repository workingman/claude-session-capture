export type SearchMode = "hybrid" | "semantic" | "keyword";

export interface EmbedQueueMessage {
  sessionId: string;
  chunks: Array<{
    chunkId: string;
    text: string;
    sessionId: string;
    owner: string;
    project: string;
    turnIndex: number;
  }>;
}

export interface SearchParams {
  query: string;
  mode: SearchMode;
  owner?: string;
  project?: string;
  limit: number;
}

export interface SearchResult {
  session_id: string;
  chunk_id: string;
  turn_index: number;
  score: number;
  snippet: string;
  owner: string;
  project: string;
  timestamp: string;
  // Enriched from sessions table
  primary_model?: string;
  git_branch?: string | null;
  r2_key_prefix?: string;
  timestamp_start?: string;
}

export interface SearchResponse {
  query: string;
  mode: SearchMode;
  total: number;
  results: SearchResult[];
}
