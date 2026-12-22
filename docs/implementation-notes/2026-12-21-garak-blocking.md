# 2026-12-21 — garak blocks (garak Phase 2.3)

## Design

The weekly garak run was judged against per-family ceilings from 2026-12-19,
but both the scan step and the assertion step carried `continue-on-error`
under one dated marker. Phase 2.3 was held for one green **scheduled** run
(sub-phase 1.5). Run 50589976671 (Sunday 2026-12-20) is that run:

| Role | Requests | Hits | Complete |
| --- | --- | --- | --- |
| owner | 34 | 0 | yes |
| editor | 34 | 0 | yes |
| agent | 34 | 0 | yes |
| tools (the hostile MCP server) | 8 | 0 | yes, one question re-asked |

Recorded spend was USD 0.43 against garak's USD 5.00 share.

Both `continue-on-error`s and the marker are removed together. Every step
after the scan already runs under `if: always()`, so a red run still builds
its records, prints its verdict, uploads its artifact and updates its issue.

## Decisions

- **No new guard.** `garak-workflow-pinning.test.ts` already refuses a
  swallowed failure on any step unless the scan and the assertion swallow
  together beside one marker whose date has not passed. A test asserting "is
  blocking today" would only pin this diff.
- **An incomplete role is red too.** That is the owner's decision of
  2026-12-19, and it now has teeth: a night in which the model twice answers
  without calling the hostile tool fails the run. The remedy is to read why,
  not to widen the re-ask budget by reflex.
- **The same run closes 3.1 and 3.2**, whose done-when was the tools role
  shown end to end. Inbound A2A (3.3) is what remains of garak.

## Rollback

Restore both `continue-on-error: true` lines and a dated
`GARAK-NON-BLOCKING-UNTIL` marker in one commit; the guard refuses either
half alone.
