/**
 * Chunker — splits JSONL transcripts into searchable chunks at turn boundaries.
 *
 * Each conversational turn produces one or more chunks containing:
 *   - User prompt text
 *   - Assistant response text
 *   - Tool names used (not full output)
 *
 * Long turns are split into overlapping windows.
 */

import { parseRecords, groupIntoTurns, type Turn } from "./turn-grouper.js";

export interface Chunk {
  chunk_id: string;
  session_id: string;
  turn_index: number;
  chunk_index: number;
  text: string;
  owner: string;
  project: string;
  timestamp: string;
}

const MIN_CHUNK_LENGTH = 20;
const MAX_CHUNK_LENGTH = 2000;
const OVERLAP_LENGTH = 200;

export function chunkTranscript(
  transcript: string,
  sessionId: string,
  owner: string,
  project: string,
): Chunk[] {
  const records = parseRecords(transcript);
  const turns = groupIntoTurns(records);
  const chunks: Chunk[] = [];

  for (const turn of turns) {
    const text = assembleTurnText(turn);
    if (text.length < MIN_CHUNK_LENGTH) continue;

    const timestamp = turn.timestamp ?? "";

    if (text.length <= MAX_CHUNK_LENGTH) {
      chunks.push({
        chunk_id: `${sessionId}:${turn.index}:0`,
        session_id: sessionId,
        turn_index: turn.index,
        chunk_index: 0,
        text,
        owner,
        project,
        timestamp,
      });
    } else {
      // Split into overlapping windows
      const windowSize = MAX_CHUNK_LENGTH - OVERLAP_LENGTH;
      let offset = 0;
      let chunkIdx = 0;

      while (offset < text.length) {
        const end = Math.min(offset + MAX_CHUNK_LENGTH, text.length);
        const window = text.slice(offset, end);

        if (window.length >= MIN_CHUNK_LENGTH) {
          chunks.push({
            chunk_id: `${sessionId}:${turn.index}:${chunkIdx}`,
            session_id: sessionId,
            turn_index: turn.index,
            chunk_index: chunkIdx,
            text: window,
            owner,
            project,
            timestamp,
          });
        }

        offset += windowSize;
        chunkIdx++;
      }
    }
  }

  return chunks;
}

function assembleTurnText(turn: Turn): string {
  const parts: string[] = [];

  if (turn.prompt) {
    parts.push(turn.prompt);
  }

  // Include tool names (not full output)
  if (turn.toolCalls.length > 0) {
    const toolNames = [...new Set(turn.toolCalls.map((tc) => tc.name))];
    parts.push(`Tools used: ${toolNames.join(", ")}`);
  }

  if (turn.response) {
    parts.push(turn.response);
  }

  return parts.join("\n\n");
}
