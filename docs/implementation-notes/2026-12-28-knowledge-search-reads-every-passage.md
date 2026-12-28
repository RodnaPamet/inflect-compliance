# 2026-12-28 — `search_knowledge` reads every passage of a workspace

**Issue:** #6883

## Cause

Above 2,000 passages a workspace's search went through the HNSW index that all
workspaces share. Such an index loses texts that resemble no others in it: 66 of 100
nearest passages were found where that was measured, and no setting brought the rest
back ([the measurement](2026-12-27-module-search-reads-every-passage.md)). A workspace
with some Bulgarian policies among thousands of English ones gets a wrong list, with no
sign of it. The weekly recall of 0.97 does not show it, because its questions are like
the texts in its index.

## Design

`EXACT_SCAN_MAX_ROWS` is 50,000. Up to that many passages the search reads and compares
them all.

Measured on a shared 4-core machine with random vectors of 384 dimensions, 50,000 of the
workspace beside 50,000 of another one, under row-level security:

| Exact scan of 50,000 | Slowest | Middle |
| --- | --- | --- |
| Without a filter on the source (12 questions) | 65 ms | 45 ms |
| With it, as `search_knowledge` asks (24 questions) | 80 ms | 71 ms |

The floor is 300 ms at the 95th percentile.

## Files

| File | Role |
|---|---|
| `src/app-layer/repositories/vector-search-params.ts` | The threshold |
| `src/app-layer/repositories/vector/pgvector-store.ts` | Chooses the path; the fallback is gone |

## Decisions

- **50,000, not 30,000 as the issue proposed.** The store already read up to 50,000 rows
  exactly when the index came back short. With one number for both, that second step can
  never run, so it is removed.
- **A threshold stays, unlike in a module's search.** Policies, controls and evidence of
  one workspace hardly reach 50,000 passages. The module's search has a time limit for its
  statement and a page that shows what the words found; `search_knowledge` has neither.
- **No new evaluation record.** The threshold is not in the evaluated revision: it changes
  recall only upwards. The weekly run still measures the index itself
  (`strategy: 'index'`).
- **The tests that need an index above the threshold set it to 2,000 for themselves.**
  50,000 rows would take them minutes to write into the index.
