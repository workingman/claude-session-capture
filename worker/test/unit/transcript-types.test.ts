import { describe, it, expect } from "vitest";
import {
  isUserRecord,
  isAssistantRecord,
  isSystemRecord,
  isExtractionRelevant,
  type TranscriptRecord,
} from "../../src/types/index.js";

const userRecord: TranscriptRecord = {
  type: "user",
  sessionId: "sess-123",
  cwd: "/home/dev/project",
  gitBranch: "main",
  permissionMode: "default",
  message: { role: "user", content: "Hello" },
};

const assistantRecord: TranscriptRecord = {
  type: "assistant",
  message: {
    role: "assistant",
    model: "claude-opus-4",
    usage: {
      input_tokens: 100,
      output_tokens: 50,
      cache_creation_input_tokens: 10,
      cache_read_input_tokens: 5,
    },
    stop_reason: "end_turn",
    content: [{ type: "text", text: "Hello back" }],
  },
};

const systemRecord: TranscriptRecord = {
  type: "system",
  message: { role: "system", content: "System prompt" },
};

const progressRecord: TranscriptRecord = { type: "progress" };
const queueRecord: TranscriptRecord = { type: "queue-operation" };
const fileHistoryRecord: TranscriptRecord = { type: "file-history-snapshot" };
const summaryRecord: TranscriptRecord = { type: "summary" };
const lastPromptRecord: TranscriptRecord = { type: "last-prompt" };

describe("Transcript type guards", () => {
  it("isUserRecord identifies user records", () => {
    expect(isUserRecord(userRecord)).toBe(true);
    expect(isUserRecord(assistantRecord)).toBe(false);
    expect(isUserRecord(progressRecord)).toBe(false);
  });

  it("isAssistantRecord identifies assistant records", () => {
    expect(isAssistantRecord(assistantRecord)).toBe(true);
    expect(isAssistantRecord(userRecord)).toBe(false);
    expect(isAssistantRecord(summaryRecord)).toBe(false);
  });

  it("isSystemRecord identifies system records", () => {
    expect(isSystemRecord(systemRecord)).toBe(true);
    expect(isSystemRecord(userRecord)).toBe(false);
    expect(isSystemRecord(lastPromptRecord)).toBe(false);
  });

  it("isExtractionRelevant returns true for user, assistant, system", () => {
    expect(isExtractionRelevant(userRecord)).toBe(true);
    expect(isExtractionRelevant(assistantRecord)).toBe(true);
    expect(isExtractionRelevant(systemRecord)).toBe(true);
  });

  it("isExtractionRelevant returns false for non-extraction types", () => {
    expect(isExtractionRelevant(progressRecord)).toBe(false);
    expect(isExtractionRelevant(queueRecord)).toBe(false);
    expect(isExtractionRelevant(fileHistoryRecord)).toBe(false);
    expect(isExtractionRelevant(summaryRecord)).toBe(false);
    expect(isExtractionRelevant(lastPromptRecord)).toBe(false);
  });

  it("assistant record with isApiErrorMessage is recognized", () => {
    const errorRecord: TranscriptRecord = {
      type: "assistant",
      isApiErrorMessage: true,
      message: {
        role: "assistant",
        model: "<synthetic>",
        usage: { input_tokens: 0, output_tokens: 0 },
        stop_reason: null,
        content: [],
      },
    };
    expect(isAssistantRecord(errorRecord)).toBe(true);
    if (isAssistantRecord(errorRecord)) {
      expect(errorRecord.isApiErrorMessage).toBe(true);
      expect(errorRecord.message.model).toBe("<synthetic>");
    }
  });
});
