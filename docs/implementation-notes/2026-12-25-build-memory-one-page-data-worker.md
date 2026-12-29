# 2026-12-25 — One page-data worker for the production build

**Commit:** `<sha>` fix(ci): build with one page-data worker, which holds the peak under its ceiling

## Design

`Build` failed on #6774 with nothing wrong in it: peak memory 12,375 MB against
the 12,288 MB ceiling. `main` itself was between 11,506 and 12,213 MB that day.
The compile's own process grew with the ERP phases, from 6,394 MB after
2026-12-14's change to about 8,460 MB.

The peak is not the compile. It is the moment "Collecting page data" starts:
the parent still holds what the compile left behind, and Next starts one worker
per spare CPU, each loading the server code of the routes it is given.

| | parent | workers | peak used | collecting page data |
|---|---|---|---|---|
| CI, 3 workers (default) | 8,460 MB | 980 + 967 + 787 MB | 12,375 MB | about 35 s |
| local, 1 worker | 8,533 MB | 1,459 MB | 11,043 MB | about 35 s |

`next.config.js` now sets `experimental.cpus: 1`. In this version of Next that
option decides the number of page-data and static-page workers and nothing else.

## Decisions

- **Less memory rather than a higher ceiling.** The ceiling is what noticed;
  raising it is the owner's decision and would only postpone the same failure.
- **One worker, not two.** The workers share most of what they load, so a second
  one costs nearly a gigabyte and saves no measurable time.
- **What this does not fix.** The parent grows with the number of routes. When
  the ceiling is met again, that process is the one to look at.
