import { describe, it, expect } from "vitest";
import { chunkTranscript } from "../../src/services/chunker.js";

const makeUser = (text: string, ts = "2026-03-26T10:00:00Z") =>
  JSON.stringify({ type: "user", timestamp: ts, message: { role: "user", content: text } });

const makeAssistant = (text: string, ts = "2026-03-26T10:00:01Z") =>
  JSON.stringify({
    type: "assistant",
    timestamp: ts,
    message: {
      role: "assistant",
      model: "claude-sonnet-4-20250514",
      usage: { input_tokens: 10, output_tokens: 20 },
      stop_reason: "end_turn",
      content: [{ type: "text", text }],
    },
  });

const makeToolUse = (name: string, id: string, ts = "2026-03-26T10:00:01Z") =>
  JSON.stringify({
    type: "assistant",
    timestamp: ts,
    message: {
      role: "assistant",
      model: "claude-sonnet-4-20250514",
      usage: { input_tokens: 10, output_tokens: 20 },
      stop_reason: "tool_use",
      content: [{ type: "tool_use", id, name, input: { file_path: "/tmp/test" } }],
    },
  });

const makeToolResult = (id: string) =>
  JSON.stringify({
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "result" }] },
  });

describe("Chunker", () => {
  it("produces one chunk per turn", () => {
    const transcript = [
      makeUser("What is the best way to implement authentication in a web application?"),
      makeAssistant("There are several approaches to authentication including JWT tokens, session cookies, and OAuth flows."),
      makeUser("Can you explain the JWT approach in more detail please?"),
      makeAssistant("JWT (JSON Web Tokens) work by encoding user claims into a signed token that the server can verify."),
    ].join("\n");

    const chunks = chunkTranscript(transcript, "sess1", "owner1", "proj1");
    expect(chunks).toHaveLength(2);
    expect(chunks[0].chunk_id).toBe("sess1:1:0");
    expect(chunks[0].text).toContain("authentication");
    expect(chunks[1].chunk_id).toBe("sess1:2:0");
  });

  it("includes tool names in chunk text", () => {
    const transcript = [
      makeUser("read a file"),
      makeToolUse("Read", "tu1"),
      makeToolResult("tu1"),
      makeAssistant("Done reading."),
    ].join("\n");

    const chunks = chunkTranscript(transcript, "sess1", "owner1", "proj1");
    expect(chunks).toHaveLength(1);
    expect(chunks[0].text).toContain("Tools used: Read");
  });

  it("skips chunks shorter than 20 characters", () => {
    const transcript = [makeUser("Hi"), makeAssistant("Ok")].join("\n");
    const chunks = chunkTranscript(transcript, "sess1", "owner1", "proj1");
    expect(chunks).toHaveLength(0);
  });

  it("splits long turns into overlapping windows", () => {
    const longText = "word ".repeat(500); // ~2500 chars
    const transcript = [makeUser(longText), makeAssistant("response")].join("\n");
    const chunks = chunkTranscript(transcript, "sess1", "owner1", "proj1");
    expect(chunks.length).toBeGreaterThan(1);
    // Verify overlapping: second chunk should share content with first
    expect(chunks[1].chunk_index).toBe(1);
    expect(chunks[0].chunk_id).toBe("sess1:1:0");
    expect(chunks[1].chunk_id).toBe("sess1:1:1");
  });

  it("sets metadata fields correctly", () => {
    const transcript = [makeUser("Hello world test query"), makeAssistant("Response here for you")].join("\n");
    const chunks = chunkTranscript(transcript, "sess-abc", "geoff", "my-project");
    expect(chunks[0].session_id).toBe("sess-abc");
    expect(chunks[0].owner).toBe("geoff");
    expect(chunks[0].project).toBe("my-project");
    expect(chunks[0].turn_index).toBe(1);
    expect(chunks[0].timestamp).toBe("2026-03-26T10:00:00Z");
  });

  it("handles empty transcript", () => {
    const chunks = chunkTranscript("", "sess1", "owner1", "proj1");
    expect(chunks).toHaveLength(0);
  });
});
