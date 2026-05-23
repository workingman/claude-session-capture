import { describe, it, expect } from "vitest";
import { handleFrontendView } from "../../src/handlers/frontend.js";

describe("Frontend markdown rendering (#48)", () => {
  async function viewHtml(): Promise<string> {
    const res = handleFrontendView("test-session-id");
    return res.text();
  }

  it("includes CDN script tags for marked, DOMPurify, and highlight.js", async () => {
    const html = await viewHtml();
    expect(html).toContain("cdn.jsdelivr.net/npm/marked@");
    expect(html).toContain("cdn.jsdelivr.net/npm/dompurify@");
    expect(html).toContain("cdn.jsdelivr.net/gh/highlightjs/cdn-release@");
  });

  it("includes github-markdown-css stylesheet link", async () => {
    const html = await viewHtml();
    expect(html).toContain("github-markdown-css");
    expect(html).toMatch(/<link\s+rel="stylesheet"\s+href="[^"]*github-markdown/);
  });

  it("includes highlight.js CSS stylesheet link", async () => {
    const html = await viewHtml();
    expect(html).toMatch(/<link\s+rel="stylesheet"\s+href="[^"]*highlightjs/);
  });

  it("adds markdown-body class to the transcript container", async () => {
    const html = await viewHtml();
    expect(html).toMatch(/id="transcript"[^>]*class="[^"]*markdown-body[^"]*"/);
  });

  it("uses DOMPurify.sanitize with ADD_TAGS for details/summary", async () => {
    const html = await viewHtml();
    expect(html).toContain("DOMPurify.sanitize(");
    expect(html).toContain("ADD_TAGS");
    expect(html).toContain("details");
    expect(html).toContain("summary");
  });

  it("calls hljs.highlightAll() after rendering", async () => {
    const html = await viewHtml();
    expect(html).toContain("hljs.highlightAll()");
  });

  it("has graceful degradation fallback using textContent", async () => {
    const html = await viewHtml();
    // The try-catch fallback should set textContent and add raw-fallback class
    expect(html).toContain("raw-fallback");
    expect(html).toContain("catch");
    expect(html).toContain("el.textContent = md");
  });

  it("does not have white-space: pre-wrap on .transcript base style", async () => {
    const html = await viewHtml();
    // The .transcript base rule should NOT contain pre-wrap (moved to .raw-fallback)
    const transcriptRule = html.match(/\.transcript\s*\{([^}]+)\}/);
    expect(transcriptRule).not.toBeNull();
    expect(transcriptRule![1]).not.toContain("pre-wrap");
    expect(transcriptRule![1]).not.toContain("monospace");
  });
});
