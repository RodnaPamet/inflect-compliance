# 2026-12-31 — Coverage history

**Decision:** the owner asked for history of evidence links and mapping strength, kept for the life of the workspace
(31 December 2026; `docs/reasoning/ROADMAP.md`, "Historical comparison").

## Design

Links between evidence, controls and requirements are deleted outright, and the importer overwrites a mapping's
strength in place. So the database now keeps a record beside them.

```
EvidenceControlLink ─┐
ControlRequirementLink ─┤ AFTER INSERT / UPDATE / DELETE
Control ─────────────┤──────────────► CoverageHistoryEvent (tenant-scoped)
Evidence ────────────┘
RequirementMapping ─────────────────► RequirementMappingRevision (global)
the migration, once ────────────────► one BASELINE row for everything, then CoverageHistoryCapture.startedAt
```

Each row is the whole picture of one subject after a change. The state at an instant is each subject's last row up to
it, by `id`, left out when that row says REMOVED.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20270410100000_coverage_history/migration.sql` | tables, append-only triggers, grants, RLS, capture, baseline |
| `prisma/schema/frameworks.prisma`, `enums.prisma` | the three models and two enums |
| `src/app-layer/usecases/tenant-purge.ts` | names the workspace being emptied, so its own deletes are not recorded |
| `tests/helpers/coverage-history-live.ts` | the live tables and the record, as comparable lines |
| `tests/integration/coverage-history-capture.test.ts` | each writer, the baseline, the denials, the purge |

## Decisions

- **Triggers, not usecases.** Links also go by cascade, by a job and by raw SQL. A usecase would miss those.
- **An insert or delete is one statement.** A transition table writes all its rows at once. Installing a pack of 100
  controls took about 7 % longer (1184 ms against 1102 ms, median, on a shared development machine).
- **A baseline row has a negative id.** A change under way while the baseline reads is not seen by it, and may hold a
  lower sequence number. Negative ids put every baseline row before every change, whatever order they were written in.
- **Each part of the migration is its own transaction.** A table is locked against writes only while its three triggers
  are made. With about a million existing rows and four writers beside it, the longest a single write waited was 89 ms.
- **No actor.** Who did it is the audit trail's. These rows hold ids, states and dates.
- **Purged with the workspace**, not kept after it: the owner asked for the life of the workspace. A row is about 260
  bytes with its index.
- **An evidence item's scheduled dates are recorded** (`retentionUntil`, `nextReviewDate`), though coverage reads only
  `expiredAt`: they say why an item was archived or sent back to review.
- **`Control.deletedAt` is recorded** though the request did not name it: coverage leaves a deleted control out, so
  without it a past date would count controls that were gone.
