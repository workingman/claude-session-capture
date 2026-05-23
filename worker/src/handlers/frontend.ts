/** Inline HTML frontend — search, browse, and session detail pages. */

function html(title: string, body: string): Response {
  const page = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} — Session Search</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
         max-width: 960px; margin: 0 auto; padding: 20px; color: #1a1a1a; background: #fafafa; }
  a { color: #2563eb; text-decoration: none; }
  a:hover { text-decoration: underline; }
  nav { display: flex; gap: 16px; padding: 12px 0; border-bottom: 1px solid #e5e7eb; margin-bottom: 20px; }
  nav a { font-weight: 500; }
  h1 { font-size: 1.5rem; margin-bottom: 16px; }
  .search-box { display: flex; gap: 8px; margin-bottom: 16px; flex-wrap: wrap; }
  .search-box input[type="text"] { flex: 1; min-width: 200px; padding: 8px 12px; border: 1px solid #d1d5db;
    border-radius: 6px; font-size: 14px; }
  .search-box select, .search-box button { padding: 8px 12px; border: 1px solid #d1d5db;
    border-radius: 6px; font-size: 14px; background: white; cursor: pointer; }
  .search-box button { background: #2563eb; color: white; border-color: #2563eb; font-weight: 500; }
  .filters { display: flex; gap: 8px; margin-bottom: 16px; flex-wrap: wrap; }
  .filters input { padding: 6px 10px; border: 1px solid #d1d5db; border-radius: 6px; font-size: 13px; width: 150px; }
  .card { background: white; border: 1px solid #e5e7eb; border-radius: 8px; padding: 16px;
          margin-bottom: 12px; }
  .card:hover { border-color: #93c5fd; }
  .card h3 { font-size: 14px; margin-bottom: 6px; }
  .card .meta { font-size: 12px; color: #6b7280; margin-bottom: 8px; }
  .card .meta span { margin-right: 12px; }
  .card .snippet { font-size: 13px; color: #374151; line-height: 1.5;
    white-space: pre-wrap; max-height: 120px; overflow: hidden; }
  .score { background: #dbeafe; color: #1e40af; padding: 2px 6px; border-radius: 4px;
           font-size: 11px; font-weight: 600; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 8px 12px; border-bottom: 1px solid #e5e7eb; font-size: 13px; }
  th { font-weight: 600; color: #6b7280; font-size: 12px; text-transform: uppercase; }
  tr:hover td { background: #f9fafb; }
  .pagination { display: flex; gap: 8px; margin-top: 16px; }
  .pagination button { padding: 6px 12px; border: 1px solid #d1d5db; border-radius: 6px;
    background: white; cursor: pointer; font-size: 13px; }
  .pagination button:disabled { opacity: 0.5; cursor: default; }
  .session-header { background: white; border: 1px solid #e5e7eb; border-radius: 8px;
    padding: 16px; margin-bottom: 20px; }
  .session-header h2 { font-size: 1.1rem; margin-bottom: 8px; }
  .session-header .meta { font-size: 13px; color: #6b7280; }
  .session-header .meta div { margin-bottom: 4px; }
  .transcript { background: white; border: 1px solid #e5e7eb; border-radius: 8px;
    padding: 20px; font-size: 14px; line-height: 1.6; }
  .transcript.raw-fallback { white-space: pre-wrap; font-family: monospace; }
  .transcript details.collapsible { border: 1px solid #d1d5db; border-radius: 6px;
    margin: 8px 0; padding: 0; }
  .transcript details.collapsible > summary { padding: 8px 12px; cursor: pointer;
    user-select: none; list-style: none; display: flex; align-items: center; gap: 8px; }
  .transcript details.collapsible > summary::-webkit-details-marker { display: none; }
  .transcript details.collapsible > summary::before { content: "▶"; font-size: 10px;
    color: #6b7280; transition: transform 0.15s; flex-shrink: 0; }
  .transcript details.collapsible[open] > summary::before { transform: rotate(90deg); }
  .transcript details.collapsible > summary:hover { background: #f3f4f6; border-radius: 6px 6px 0 0; }
  .transcript details.collapsible:not([open]) > summary:hover { border-radius: 6px; }
  .transcript details.collapsible[open] { border-color: #93c5fd; }
  .transcript details.collapsible > .collapsible-body { padding: 4px 12px 12px; cursor: pointer; }
  .empty { text-align: center; color: #9ca3af; padding: 40px; }
  #status { font-size: 13px; color: #6b7280; margin-bottom: 12px; }
</style>
</head>
<body>
<nav>
  <a href="/">Search</a>
  <a href="/browse">Browse</a>
  <a href="/ask">Ask</a>
</nav>
${body}
</body>
</html>`;
  return new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

export function handleFrontendSearch(): Response {
  return html("Search", `
<h1>Session Search</h1>
<div class="search-box">
  <input type="text" id="q" placeholder="Search sessions..." autofocus>
  <select id="mode">
    <option value="hybrid">Hybrid</option>
    <option value="keyword">Keyword</option>
    <option value="semantic">Semantic</option>
  </select>
  <button onclick="doSearch()">Search</button>
</div>
<div class="filters">
  <input type="text" id="owner" placeholder="Owner filter">
  <input type="text" id="project" placeholder="Project filter">
</div>
<div id="status"></div>
<div id="results"></div>
<script>
  const q = document.getElementById('q');
  q.addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });

  async function doSearch() {
    const query = q.value.trim();
    if (!query) return;
    const mode = document.getElementById('mode').value;
    const owner = document.getElementById('owner').value.trim();
    const project = document.getElementById('project').value.trim();
    const params = new URLSearchParams({ q: query, mode, limit: '20' });
    if (owner) params.set('owner', owner);
    if (project) params.set('project', project);

    document.getElementById('status').textContent = 'Searching...';
    document.getElementById('results').innerHTML = '';

    try {
      const res = await fetch('/search?' + params);
      const data = await res.json();
      if (!res.ok) { document.getElementById('status').textContent = data.error || 'Error'; return; }

      document.getElementById('status').textContent = data.total + ' result' + (data.total !== 1 ? 's' : '');

      if (data.results.length === 0) {
        document.getElementById('results').innerHTML = '<div class="empty">No results found</div>';
        return;
      }

      // Normalize score relative to the top hit: top = 100%, others scaled.
      // Comparable within a query, not across queries.
      const topScore = data.results[0]?.score || 0;
      document.getElementById('results').innerHTML = data.results.map(r => {
        const ts = r.timestamp_start ? new Date(r.timestamp_start).toLocaleString() : '';
        const pct = topScore > 0 ? (r.score / topScore * 100).toFixed(0) + '%' : '—';
        return '<div class="card"><h3><a href="/view/' + r.session_id + '">' +
          esc(r.project) + '</a> <span class="score" title="raw ' + r.score.toFixed(4) + '">' + pct + '</span></h3>' +
          '<div class="meta"><span>' + esc(r.primary_model || '') + '</span>' +
          (r.git_branch ? '<span>' + esc(r.git_branch) + '</span>' : '') +
          '<span>' + esc(ts) + '</span>' +
          '<span>Turn ' + r.turn_index + '</span></div>' +
          '<div class="snippet">' + esc(r.snippet) + '</div></div>';
      }).join('');
    } catch (e) {
      document.getElementById('status').textContent = 'Error: ' + e.message;
    }
  }

  function esc(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }
</script>`);
}

export function handleFrontendBrowse(): Response {
  return html("Browse", `
<h1>Sessions</h1>
<div class="filters">
  <input type="text" id="owner" placeholder="Owner filter" oninput="load()">
  <input type="text" id="project" placeholder="Project filter" oninput="load()">
</div>
<div id="status"></div>
<table>
  <thead><tr><th>Project</th><th>Model</th><th>Branch</th><th>Date</th><th>Turns</th><th>Tokens</th></tr></thead>
  <tbody id="tbody"></tbody>
</table>
<div class="pagination">
  <button id="prev" onclick="go(-1)" disabled>&larr; Prev</button>
  <button id="next" onclick="go(1)">Next &rarr;</button>
</div>
<script>
  let offset = 0;
  const limit = 50;

  async function load() {
    const owner = document.getElementById('owner').value.trim();
    const project = document.getElementById('project').value.trim();
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (owner) params.set('owner', owner);
    if (project) params.set('project', project);

    const res = await fetch('/sessions?' + params);
    const data = await res.json();
    document.getElementById('status').textContent = data.total + ' sessions';

    document.getElementById('tbody').innerHTML = data.sessions.map(s => {
      const ts = s.timestamp_start ? new Date(s.timestamp_start).toLocaleString() : '';
      const tokens = ((s.total_input_tokens || 0) + (s.total_output_tokens || 0)).toLocaleString();
      return '<tr onclick="location.href=\\'/view/' + s.session_id + '\\'\" style="cursor:pointer">' +
        '<td>' + esc(s.project) + '</td>' +
        '<td>' + esc(s.primary_model || '') + '</td>' +
        '<td>' + esc(s.git_branch || '') + '</td>' +
        '<td>' + esc(ts) + '</td>' +
        '<td>' + (s.turn_count || 0) + '</td>' +
        '<td>' + tokens + '</td></tr>';
    }).join('');

    document.getElementById('prev').disabled = offset === 0;
    document.getElementById('next').disabled = offset + limit >= data.total;
  }

  function go(dir) { offset = Math.max(0, offset + dir * limit); load(); }
  function esc(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }
  load();
</script>`);
}

export function handleFrontendView(sessionId: string): Response {
  return html("Session", `
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/github-markdown-css@5/github-markdown-light.min.css">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11/build/styles/github.min.css">
<a href="/">&larr; Back to search</a>
<div id="header" class="session-header" style="margin-top: 12px;">Loading...</div>
<div id="transcript" class="transcript markdown-body">Loading transcript...</div>
<script type="module">
  import { marked } from 'https://cdn.jsdelivr.net/npm/marked@15/lib/marked.esm.js';
  import DOMPurify from 'https://cdn.jsdelivr.net/npm/dompurify@3/dist/purify.es.mjs';
  import hljs from 'https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11/build/es/highlight.min.js';

  marked.setOptions({ gfm: true, breaks: true });

  function wrapInDetails(heading, summaryHTML, stopTags) {
    const details = document.createElement('details');
    details.className = 'collapsible';
    const summary = document.createElement('summary');
    summary.innerHTML = summaryHTML;
    const body = document.createElement('div');
    body.className = 'collapsible-body';
    heading.replaceWith(details);
    details.appendChild(summary);
    details.appendChild(body);
    let next = details.nextSibling;
    while (next) {
      const sib = next;
      next = sib.nextSibling;
      if (sib.nodeType === 1 && stopTags.includes(sib.tagName)) break;
      body.appendChild(sib);
    }
    details.addEventListener('toggle', function() {
      if (!details.open) {
        const rect = details.getBoundingClientRect();
        if (rect.top < 0) details.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
    body.addEventListener('click', function(e) {
      if (e.target.closest('a, code, pre, details.collapsible')) return;
      details.open = false;
    });
  }

  function collapseSections(container) {
    // Collapse h4 tool details first (inside Work sections)
    const h4s = Array.from(container.querySelectorAll('h4'));
    for (const h of h4s) {
      const name = h.textContent.trim();
      if (!name || name === 'Thinking') continue;
      wrapInDetails(h, h.innerHTML, ['H2', 'H3', 'H4', 'HR']);
    }
    // Collapse h3 Work sections
    const h3s = Array.from(container.querySelectorAll('h3'));
    for (const h of h3s) {
      if (h.textContent.trim() !== 'Work') continue;
      const tools = [];
      let sib = h.nextElementSibling;
      while (sib && sib.tagName !== 'H2' && sib.tagName !== 'H3' && sib.tagName !== 'HR') {
        if (sib.tagName === 'DETAILS') {
          const s = sib.querySelector('summary strong');
          if (s) {
            const t = s.textContent.split('\u2014')[0].trim();
            if (t && t !== 'Thinking') tools.push(t);
          }
        }
        sib = sib.nextElementSibling;
      }
      const label = 'Work' + (tools.length ? ' \u2014 ' + tools.join(', ') : '');
      wrapInDetails(h, '<strong>' + label + '</strong>', ['H2', 'H3', 'HR']);
    }
  }

  window.__renderMarkdown = function(md) {
    const el = document.getElementById('transcript');
    try {
      const raw = marked.parse(md);
      el.innerHTML = DOMPurify.sanitize(raw, { ADD_TAGS: ['details', 'summary'] });
      hljs.highlightAll();
      collapseSections(el);
    } catch (e) {
      el.classList.add('raw-fallback');
      el.textContent = md;
    }
  };
  if (window.__pendingMarkdown !== undefined) {
    window.__renderMarkdown(window.__pendingMarkdown);
  }
</script>
<script>
  const realSid = location.pathname.split('/view/')[1];

  Promise.all([
    fetch('/sessions/' + realSid).then(r => r.json()),
    fetch('/sessions/' + realSid + '/markdown').then(r => r.ok ? r.text() : null),
  ]).then(([meta, md]) => {
    if (meta.error) { document.getElementById('header').textContent = 'Session not found'; return; }
    const ts = meta.timestamp_start ? new Date(meta.timestamp_start).toLocaleString() : '';
    document.getElementById('header').innerHTML =
      '<h2>' + esc(meta.project) + ' &mdash; ' + esc(meta.session_id) + '</h2>' +
      '<div class="meta">' +
      '<div><strong>Model:</strong> ' + esc(meta.primary_model || 'unknown') + '</div>' +
      (meta.git_branch ? '<div><strong>Branch:</strong> ' + esc(meta.git_branch) + '</div>' : '') +
      '<div><strong>Date:</strong> ' + esc(ts) + '</div>' +
      '<div><strong>Messages:</strong> ' + (meta.user_messages||0) + ' user / ' + (meta.assistant_messages||0) + ' assistant</div>' +
      '<div><strong>Tokens:</strong> ' + ((meta.total_input_tokens||0)+(meta.total_output_tokens||0)).toLocaleString() + '</div>' +
      '<div><strong>Turns:</strong> ' + (meta.turn_count||0) + '</div>' +
      '</div>';

    if (!md) {
      document.getElementById('transcript').textContent = 'No transcript available';
      return;
    }
    if (typeof window.__renderMarkdown === 'function') {
      window.__renderMarkdown(md);
    } else {
      window.__pendingMarkdown = md;
      var el = document.getElementById('transcript');
      el.classList.add('raw-fallback');
      el.textContent = md;
      window.addEventListener('load', function() {
        if (typeof window.__renderMarkdown === 'function' && window.__pendingMarkdown !== undefined) {
          el.classList.remove('raw-fallback');
          window.__renderMarkdown(window.__pendingMarkdown);
          delete window.__pendingMarkdown;
        }
      });
    }
  });

  function esc(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }
</script>`);
}

export function handleFrontendAsk(): Response {
  return html("Ask", `
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/github-markdown-css@5/github-markdown-light.min.css">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11/build/styles/github.min.css">
<h1>Ask a Question</h1>
<div class="search-box">
  <textarea id="q" placeholder="Ask a question about your session history..." rows="3"
    style="flex:1;min-width:200px;padding:8px 12px;border:1px solid #d1d5db;border-radius:6px;
           font-size:14px;font-family:inherit;resize:vertical;"></textarea>
  <button onclick="doAsk()" style="align-self:flex-start;">Ask</button>
</div>
<div id="status"></div>
<div id="answer-area" style="display:none">
  <div id="answer-box" class="card markdown-body" style="font-size:14px;"></div>
  <h3 style="margin:16px 0 8px;font-size:13px;color:#6b7280;text-transform:uppercase;font-weight:600;">
    Sources
  </h3>
  <div id="citations"></div>
  <div id="meta" style="font-size:12px;color:#9ca3af;margin-top:12px;"></div>
</div>
<script type="module">
  import { marked } from 'https://cdn.jsdelivr.net/npm/marked@15/lib/marked.esm.js';
  import DOMPurify from 'https://cdn.jsdelivr.net/npm/dompurify@3/dist/purify.es.mjs';
  import hljs from 'https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11/build/es/highlight.min.js';
  marked.setOptions({ gfm: true, breaks: true });
  window.__renderAnswer = function(md) {
    const el = document.getElementById('answer-box');
    try {
      el.innerHTML = DOMPurify.sanitize(marked.parse(md));
      hljs.highlightAll();
    } catch (e) {
      el.textContent = md;
    }
  };
</script>
<script>
  const q = document.getElementById('q');
  q.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) doAsk();
  });

  async function doAsk() {
    const query = q.value.trim();
    if (!query) return;

    document.getElementById('status').textContent = 'Thinking\u2026';
    document.getElementById('answer-area').style.display = 'none';
    document.getElementById('answer-box').textContent = '';
    document.getElementById('citations').innerHTML = '';
    document.getElementById('meta').textContent = '';

    try {
      const res = await fetch('/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
      });
      const data = await res.json();
      if (!res.ok) {
        document.getElementById('status').textContent = data.error || 'Error';
        return;
      }

      document.getElementById('status').textContent = '';
      document.getElementById('answer-area').style.display = '';
      if (window.__renderAnswer) window.__renderAnswer(data.answer);
      else document.getElementById('answer-box').textContent = data.answer;

      if (data.citations && data.citations.length > 0) {
        document.getElementById('citations').innerHTML = data.citations.map((c, i) => {
          const ts = c.timestamp ? new Date(c.timestamp).toLocaleDateString() : '';
          const anchor = 'turn-' + c.turn_index;
          return '<div class="card" style="margin-bottom:8px">' +
            '<div class="meta" style="margin-bottom:6px">' +
            '<strong>[' + (i+1) + ']</strong> ' +
            '<a href="/view/' + esc(c.session_id) + '#' + anchor + '">' + esc(c.project) + '</a>' +
            (ts ? ' \u2014 ' + esc(ts) : '') +
            ' \u2014 Turn ' + c.turn_index +
            '</div>' +
            '<div class="snippet">' + esc(c.snippet) + '</div>' +
            '</div>';
        }).join('');
      } else {
        document.getElementById('citations').innerHTML = '<div class="empty" style="padding:12px">No citations</div>';
      }

      const r = data.retrieval || {};
      document.getElementById('meta').textContent =
        'Model: ' + (data.model || 'unknown') +
        ' \u00b7 Retrieved ' + (r.returned || 0) + ' chunk' + ((r.returned || 0) !== 1 ? 's' : '') +
        ' (k=' + (r.k || 0) + ', floor=' + (r.floor || 0) + ')';
    } catch (e) {
      document.getElementById('status').textContent = 'Error: ' + e.message;
    }
  }

  function esc(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }
</script>`);
}
