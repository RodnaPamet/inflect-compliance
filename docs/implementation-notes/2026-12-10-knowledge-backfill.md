# 2026-12-10 — Knowledge backfill: index what was stored before the index was on

## Design

The knowledge index is fed by write paths: approving a policy version or
storing an evidence file enqueues `knowledge-index` for that row. Production
turned the index on on 2026-12-05 (pgvector, the local embedder, the nightly
parser), and five days later `KnowledgeChunk` was still empty: every approved
policy version and evidence file predates the switch, and nothing revisits a
row written while the index was off. `scripts/knowledge-reindex.ts` does not
help. It re-embeds chunks that exist.

`backfillTenantKnowledge` (`src/app-layer/services/knowledge-backfill.ts`)
finds, per tenant, the approved versions of live policies and the files a live,
unarchived evidence record holds, drops the ones that already have a chunk, and
enqueues the write paths' own job for the rest: versions at once, files with
the parser-window delay a new upload gets. It reads ids only.

`scripts/knowledge-backfill.ts` resolves `--tenant=<slug-or-id>` or `--all`,
previews unless `--confirm` is given, and prints one JSON line per tenant with
counts. `scripts/build-worker.mjs` bundles it as `dist/knowledge-backfill.mjs`,
because the production image carries no source tree.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/services/knowledge-backfill.ts` | plan (ids without a chunk) and enqueue |
| `scripts/knowledge-backfill.ts`, `-main.ts` | the command and its process entry |
| `scripts/build-worker.mjs` | bundles it into the image |
| `docs/knowledge-store.md` | operator description |

## Decisions

- **It enqueues the existing job and decides nothing about eligibility.** The
  job's reader (`KNOWLEDGE_SOURCES`) already says whether a row is approved,
  CLEAN, not replaced and held by live evidence. A second copy of those rules
  here would drift; a candidate the job refuses is a labelled skip there.
- **"No chunk" is the candidate rule**, so a second run offers nothing the
  first indexed. A source whose text yields no chunk is offered again and
  answered the same way; that costs one job and is not worth a marker table.
- **Preview by default.** A run that writes takes `--confirm`.
- **Counts only.** The command prints tenant slugs and counts, never a row id
  or a title, so it can be run where logs are kept.
- **Bounded at 500 rows a source, a tenant, a run**, read one past the cap so
  truncation is stated. Production held 1 version and 7 files on the day it was
  written.
- **A command, not a scheduled job or a VM apply action.** It is run once per
  deployment, after turning the index on, by an operator signed in to the VM.
