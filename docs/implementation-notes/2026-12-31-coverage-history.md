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
- **No endless wait.** Making a trigger waits for the writes under way on its table, and later writes queue behind it. So
  each wait ends after 60 seconds (`lock_timeout`). Not less: the app's container runs the migration at its start, and
  one that gives up keeps it from starting until an operator acts. What was done stays, and a second run makes the rest.
- **Two indexes.** One finds a control's or an evidence item's rows, one a requirement's. Without the second, reading the
  links of 100 requirements went through every link the workspace ever had: 285 ms against 24 ms over 600,000 rows.
- **No actor.** Who did it is the audit trail's. These rows hold ids, states and dates.
- **Purged with the workspace**, not kept after it: the owner asked for the life of the workspace. A row that
  links two ids took about 490 bytes with its indexes; the others are smaller.
- **An evidence item's scheduled dates are recorded** (`retentionUntil`, `nextReviewDate`), though coverage reads only
  `expiredAt`: they say why an item was archived or sent back to review.
- **`Control.deletedAt` is recorded** though the request did not name it: coverage leaves a deleted control out, so
  without it a past date would count controls that were gone.

# Coverage on two dates

What reads the record: a panel on a framework's Coverage tab that compares two days.

```
?action=history&from=&to=  →  compareCoverageOverTime (dates, permissions, the switch)
                           →  CoverageHistoryRepository (each subject's last row up to each instant)
                           →  compareCoverage (pure: the product's own rules, asked at each instant)
```

## Files

| File | Role |
| --- | --- |
| `src/app-layer/repositories/CoverageHistoryRepository.ts` | the state at an instant, bounded |
| `src/app-layer/services/coverage-over-time.ts` | the figures of each date and what changed between them |
| `src/app-layer/usecases/framework/coverage-history.ts` | the dates it takes, the evidence permission, the read limits, the names |
| `src/components/frameworks/CoverageHistoryPanel.tsx` | the panel |
| `prisma/migrations/20270410110000_coverage_history_switch/` | `TenantSecuritySettings.coverageHistoryEnabled`, off by default |
| `src/app/t/[tenantSlug]/(app)/admin/security/FrameworkReportSwitchCard.tsx` | the switch's card, and the evidence-gap panel's (it was `EvidenceGapPanelCard`) |
| `tests/integration/coverage-over-time.test.ts` | the replay, then the dates, permissions, limits and the switch |

## Decisions

- **No rule of its own.** Covered is `computeCoverage`'s, evidence that counts is `isCoverageQualifyingEvidence`, and
  what a mapping brings is `pairedRequirementReach` with no pairing, as the live figures have none. When coverage
  follows NIS2's pairing, `PAIRS` in `coverage-over-time.ts` moves with it.
- **The replay is the proof.** Seeded random writes, some rolled back, with the live tables and the product's own
  figures read after each. The record is then asked for every one of those instants and must give the same.
- **Both dates are counted over today's requirements and packs**, so a new version of a framework moves no figure by
  itself. The record does not hold what the catalogue was.
- **A day is a UTC day and stands for its end.** Today stands for now.
- **Net change only.** A link removed and put back between the two days is not listed.
- **A cut read gives no comparison.** From part of the links, a link past the limit would read as removed.
- **Switched off by default**, which is the plan's rule for a new report. The record is kept either way.
- **"Nothing changed" says what was asked**: that nothing which decides the coverage changed. A mapping into a requirement
  that has its own control, or evidence on a control that does not apply, can change without moving anything. When
  evidence is withheld the panel says that alone.
- **A control's name needs `controls.view`.** Without it a change says the name is withheld (`controlWithheld`), so it is
  never read as a control that was deleted.
- **A deleted control or evidence item has no name here.** The record holds ids, and what was deleted is not shown again.
