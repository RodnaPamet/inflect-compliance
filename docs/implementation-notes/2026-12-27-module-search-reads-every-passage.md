# 2026-12-27 — A module's search by meaning reads every passage

**Issue:** #6883 (the same weakness in `search_knowledge`, which this does not change)

## What was measured

`RAG eval` with `measure: projects` ran for the first time with the real model
(run 52169863206). It asks 48 questions about the texts of a made-up company, 76
passages in a workspace of 7,500 and an index of 30,000. The rest are policy
paragraphs. Recall@10 against an exact search was **0.662**, where the floor is 0.95.

## Cause

The vectors of that run were repeated in a local database, which gave the same 0.662.
Of the 142 passages the index missed, 140 are the company's own texts; for 8 questions
it found none of the ten nearest.

An HNSW graph keeps for each vector links to its nearest others. The company's texts
are near each other (0.87 for the nearest, at the middle) and far from every policy
paragraph (0.80), and those are nearer still to each other (0.92 for the 32nd nearest).
As the paragraphs came in, every link that led to the company's texts gave way to a
nearer one. None of 300 paragraphs tried has such a text among its 32 nearest. A search
starts among the many, and nothing leads it to the few.

That is no fault of the test's corpus. It is what a shared index does to a team that
writes in another language, or about another matter, than the others in it.

| Index (m / ef_construction) | ef_search 400 | ef_search 1000 |
| --- | --- | --- |
| 16 / 256, as it was built | 0.662 | 0.833 |
| 32 / 256 | 0.562 | 0.704 |
| 48 / 512 | 0.617 | — |

More links made it worse here, so what is left is luck, not a setting.

## Design

The store reads a module's rows exactly, however many the caller may see. The index
over them is dropped. On the same vectors that took 12 ms at the 95th percentile for
7,500 passages, against 15 to 21 ms through the index.

An exact scan grows with the workspace: about 1.2 to 2.8 ms for 1,000 passages where it
was measured, so 300 ms at some 100,000 of them, which is 30,000 work items with their
comments. A statement of the search is stopped after 1.5 seconds, and the page then
shows what the words found. A caller who may see some projects only reads those.

The same run read the similarity floor, so `MIN_SIMILARITY` is 0.77 now, not the guess
of 0.85. With 0.85 the tool would have handed over 11 of 35 answering passages, with
0.77 it hands over 33 among its first 20.

## Files

| File | Role |
|---|---|
| `src/app-layer/repositories/vector/pgvector-store.ts` | A module's rows are read exactly |
| `prisma/migrations/20270302130000_knowledge_module_rows_read_exactly/` | Drops the index over them |
| `src/app-layer/services/knowledge-search-revision.ts` | The module's revision says `exact` |
| `src/lib/pm/search/related.ts` | The floor that was read |
| `scripts/rag-eval/search-seam.ts`, `probe.ts` | The run measures the search as it is |

## Decisions

- **Exact at every size, not above a threshold.** A threshold keeps the index for the
  largest workspaces, and with it answers that are silently wrong. Too slow is seen.
- **The index is dropped, not kept in reserve.** It cost each write about 4 ms and its
  size in memory. If a workspace outgrows the exact scan, what replaces it must find a
  small group of unlike texts first.
- **`search_knowledge` is not changed.** Its measured recall is 0.97, over questions like
  the texts in its index. #6883 says what that leaves out.
