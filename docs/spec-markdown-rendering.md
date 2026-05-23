# Feature Spec: GitHub-Flavored Markdown Rendering

## Problem

The session detail page (`/view/:id`) displays transcripts as raw markdown source in a monospace `<pre>` block. Headings, code fences, bold text, lists, and links are shown as literal syntax characters rather than rendered HTML. This makes transcripts harder to scan and less pleasant to read.

## Solution

Render session transcripts as GitHub-Flavored Markdown (GFM) in the browser, producing styled HTML that matches GitHub's rendering conventions: fenced code blocks with syntax highlighting, task lists, tables, autolinked URLs, and standard block/inline formatting.

## Requirements

**FR-RENDER-01**: Parse markdown to HTML on the client side using a GFM-compatible library.

> **Given** a session transcript containing GFM syntax (headings, fenced code blocks, bold, lists, tables, links)
> **When** the `/view/:id` page loads the transcript
> **Then** the markdown is rendered as styled HTML, not displayed as raw source text

**FR-RENDER-02**: Syntax-highlight fenced code blocks by language tag.

> **Given** a code fence with a language tag (e.g., ` ```typescript `)
> **When** the markdown is rendered
> **Then** the code block has syntax highlighting appropriate to the tagged language

**FR-RENDER-03**: Apply GitHub-style CSS to rendered markdown.

> **Given** rendered markdown HTML
> **Then** headings, code blocks, inline code, blockquotes, tables, lists, and links are styled consistently with GitHub's markdown rendering (spacing, fonts, colors, borders)

**FR-RENDER-04**: Sanitize rendered HTML to prevent XSS.

> **Given** a transcript containing raw HTML tags or script injection attempts
> **When** the markdown is rendered
> **Then** dangerous elements (`<script>`, `onclick`, `javascript:` URLs) are stripped or escaped
> **And** safe structural HTML (`<details>`, `<summary>`) is preserved

**FR-RENDER-05**: Maintain scroll position and page performance for large transcripts.

> **Given** a transcript of 500+ turns (large markdown document)
> **When** the page renders
> **Then** initial render completes in under 2 seconds
> **And** the page remains responsive during scrolling

## Technical Approach

### Library: marked + DOMPurify + highlight.js

All three are available as ESM CDN imports (no build step required), keeping the inline-HTML-from-Worker architecture intact.

| Library | Purpose | Size (gzip) |
|:--------|:--------|:------------|
| **marked** | GFM markdown → HTML parser | ~7 KB |
| **DOMPurify** | HTML sanitization (XSS prevention) | ~7 KB |
| **highlight.js** | Syntax highlighting for code blocks | ~35 KB (core + common languages) |

### Alternative considered

**markdown-it** (~12 KB) — more extensible plugin system, but `marked` is lighter and GFM support is built-in. For this use case (render and display, no custom extensions), `marked` is sufficient.

### Integration

1. Load libraries from CDN (`esm.sh` or `cdn.jsdelivr.net`) via `<script type="module">` in the view page HTML
2. Replace `el.textContent = md` with `el.innerHTML = DOMPurify.sanitize(marked.parse(md))`
3. After render, call `hljs.highlightAll()` for code block highlighting
4. Add a `<link>` tag for GitHub-style markdown CSS (e.g., `github-markdown-css`)

### CSS

Use `sindresorhus/github-markdown-css` (~4 KB gzip) — a standalone CSS file that replicates GitHub's markdown styling. Apply it via the `.markdown-body` class on the transcript container.

### Changes

| File | Change |
|:-----|:-------|
| `worker/src/handlers/frontend.ts` | Update `handleFrontendView`: add CDN `<script>` and `<link>` tags, replace `textContent` assignment with `innerHTML` via marked + DOMPurify, add `markdown-body` class to transcript container, call highlight.js after render |

Single file change. No new files, no build step, no dependencies in `package.json`.

## Non-Goals

- Server-side markdown rendering (adds CPU load to Worker; client-side is simpler and offloads work)
- Custom markdown extensions beyond GFM (no need for math, diagrams, or footnotes)
- Table of contents or heading anchors (the transcript is a linear read, not a reference document)
- Offline CDN fallback (if CDN fails, raw markdown is shown as today — graceful degradation)
