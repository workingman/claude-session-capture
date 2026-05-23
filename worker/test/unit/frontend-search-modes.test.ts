import { describe, it, expect } from "vitest";
import { handleFrontendSearch } from "../../src/handlers/frontend.js";

describe("Frontend search mode selector", () => {
  it("renders hybrid as the first (default) option", async () => {
    const res = handleFrontendSearch();
    const html = await res.text();
    const selectMatch = html.match(/<select id="mode">([\s\S]*?)<\/select>/);
    expect(selectMatch).not.toBeNull();
    const options = selectMatch![1];
    const firstOption = options.match(/<option[^>]*value="([^"]+)"/);
    expect(firstOption![1]).toBe("hybrid");
  });

  it("does not contain disabled attribute on any mode option", async () => {
    const res = handleFrontendSearch();
    const html = await res.text();
    const selectMatch = html.match(/<select id="mode">([\s\S]*?)<\/select>/);
    expect(selectMatch).not.toBeNull();
    expect(selectMatch![1]).not.toContain("disabled");
  });

  it("does not contain 'coming soon' text", async () => {
    const res = handleFrontendSearch();
    const html = await res.text();
    expect(html).not.toContain("coming soon");
  });

  it("includes all three mode options: hybrid, keyword, semantic", async () => {
    const res = handleFrontendSearch();
    const html = await res.text();
    expect(html).toContain('<option value="hybrid">Hybrid</option>');
    expect(html).toContain('<option value="keyword">Keyword</option>');
    expect(html).toContain('<option value="semantic">Semantic</option>');
  });
});
