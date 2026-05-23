import { describe, it, expect, vi } from "vitest";
import { embedTexts, embedQuery } from "../../src/services/embedding.js";

/** Create a mock Ai binding that returns deterministic fake vectors. */
function mockAi(dims = 768) {
  const run = vi.fn(async (_model: string, opts: { text: string[] }) => ({
    data: opts.text.map((_, i) => {
      const vec = new Array(dims).fill(0);
      vec[0] = i + 1; // distinguishable vectors
      return vec;
    }),
  }));
  return { run } as unknown as Ai;
}

describe("Embedding service", () => {
  it("returns one vector per input text", async () => {
    const ai = mockAi();
    const result = await embedTexts(ai, ["hello", "world"]);
    expect(result).toHaveLength(2);
    expect(result[0]).toHaveLength(768);
    expect(result[1]).toHaveLength(768);
    expect(ai.run).toHaveBeenCalledTimes(1);
  });

  it("returns empty array for empty input", async () => {
    const ai = mockAi();
    const result = await embedTexts(ai, []);
    expect(result).toEqual([]);
    expect(ai.run).not.toHaveBeenCalled();
  });

  it("batches inputs exceeding 100 into multiple calls", async () => {
    const ai = mockAi();
    const texts = Array.from({ length: 250 }, (_, i) => `text ${i}`);
    const result = await embedTexts(ai, texts);
    expect(result).toHaveLength(250);
    // 250 texts = 3 batches: 100 + 100 + 50
    expect(ai.run).toHaveBeenCalledTimes(3);
    // Verify batch sizes
    const calls = (ai.run as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[0][1].text).toHaveLength(100);
    expect(calls[1][1].text).toHaveLength(100);
    expect(calls[2][1].text).toHaveLength(50);
  });

  it("handles exactly 100 inputs in a single call", async () => {
    const ai = mockAi();
    const texts = Array.from({ length: 100 }, (_, i) => `text ${i}`);
    const result = await embedTexts(ai, texts);
    expect(result).toHaveLength(100);
    expect(ai.run).toHaveBeenCalledTimes(1);
  });

  it("propagates Workers AI errors", async () => {
    const ai = {
      run: vi.fn().mockRejectedValue(new Error("Workers AI unavailable")),
    } as unknown as Ai;
    await expect(embedTexts(ai, ["test"])).rejects.toThrow("Workers AI unavailable");
  });

  it("embedQuery returns a single vector", async () => {
    const ai = mockAi();
    const result = await embedQuery(ai, "search query");
    expect(result).toHaveLength(768);
    expect(ai.run).toHaveBeenCalledTimes(1);
    // Verify the text was passed correctly
    const calls = (ai.run as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[0][1].text).toEqual(["search query"]);
  });

  it("uses the correct model identifier", async () => {
    const ai = mockAi();
    await embedTexts(ai, ["test"]);
    const calls = (ai.run as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[0][0]).toBe("@cf/baai/bge-m3");
  });
});
