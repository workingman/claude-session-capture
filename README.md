# Session Capture

Automated capture of Claude Code session transcripts into durable, structured storage — building a library of engineering experience, expertise, techniques, and solutions for persistent organizational memory.

## Status

Ingestion spec complete. Implementation next.

## Architecture

- **Platform:** Cloudflare Workers + R2 + D1
- **Auth:** Cloudflare Access (corporate IdP)
- **Deployment model:** Instance-per-org (no multi-tenancy)

Two client-side hooks (SessionStart, SessionEnd) capture transcripts and metadata, POST to an ingest Worker, which stores raw transcripts in R2 and structured metadata in D1.

## Documentation

- [`docs/prd-session-ingest.md`](docs/prd-session-ingest.md) — Product requirements for the ingestion layer
- [`docs/prd-session-ingest-figure1.mmd`](docs/prd-session-ingest-figure1.mmd) — Ingest flow sequence diagram (Mermaid)

## Scopes

| Scope | Status |
| :---- | :----- |
| Ingestion (capture + store) | Spec complete |
| Indexing (vector + graph) | Planned |
| Search (web app) | Planned |
| Memory (automatic memory, MCP) | Planned |

## History

`v1 - failed attempt using gcp/` contains a prior implementation on GCP (Cloud Functions + GCS). Archived for reference.

## License

Proprietary — Sense and Motion, Vancouver, BC.
