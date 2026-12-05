# 2026-12-05 — HNSW recall tuning (D-L4-9)

## Design

The first keyed RAG nightly (run 47488072256, dispatched after #6095 fixed the
image build) measured recall@10 0.850 against exact search, under D-L4-9's 0.95
floor; p95 was 12 ms against 300. The index was built with pgvector's defaults
(`m` 16, `ef_construction` 64) and searched at `ef_search` 40.

Three sweeps ran on a scratch branch against the nightly's own probe
(`scripts/rag-eval/probe.ts`, 52 questions, a 5,000-chunk tenant in a
20,000-chunk index), with the answer and judge stages switched off, so no
model was called:

| build (m / ef_construction) | ef_search 200 | ef_search 400 |
| --- | --- | --- |
| 16 / 64 (shipped) | 0.912 | 0.937 |
| 16 / 128 | 0.925 | 0.962 |
| 16 / 256 | 0.944 | **0.973** (p95 12.5 ms) |
| 32 / 128 | 0.946 | 0.965 |
| 32 / 256 | 0.960 | 0.975 (p95 16.0 ms) |

`ef_search` alone stops at 0.937; neither `max_scan_tuples` (20,000 or
100,000) nor `strict_order` moved recall. The limit was the graph the index
was built with.

Chosen: `m` 16, `ef_construction` 256, `ef_search` 400. It clears the floor
with margin, keeps `m` (and so the index's size) at the default, and its p95
is within a few milliseconds of the old setting's.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261205120000_knowledge_hnsw_ef_construction/migration.sql` | Drops and recreates the e5-small HNSW index `WITH (m = 16, ef_construction = 256)` |
| `src/app-layer/repositories/vector-search-params.ts` | `HNSW_BUILD.efConstruction` 256, `HNSW_SEARCH.efSearch` 400 |
| `tests/unit/vector-pgvector-backend.test.ts`, `tests/unit/rag-eval-harness.test.ts` | The search settings the store sends |
| `docs/ai-architecture/weaviate.md` | 3.6 records the miss as a tuning task |

## Decisions

- **A tuning task, not the first Phase 4 miss.** D-L4-9 counts two
  consecutive misses *after* the 3.2 tuning; this is that tuning.
- **The revision moves.** Both numbers are part of the retriever revision, so
  the mount gate needs a new passing record for the new revision before
  `search_knowledge` is offered. The next nightly produces it.
- **Rebuilt in the migration, not CONCURRENTLY.** Production indexing was
  switched on the same day, so the table is small; a search during the rebuild
  waits on the lock rather than failing.
- **Measured on a CI runner, re-measured on the VM.** D-L4-9's latency floor
  is stated for the VM; the CI p95 has 20 times headroom.
