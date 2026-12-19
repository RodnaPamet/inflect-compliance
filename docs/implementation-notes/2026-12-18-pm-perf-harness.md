# 2026-12-18 — The PM module's perf run: plan checks and the scale seed's skeleton (F3)

## Design

Decision 830 brings Islestone's plan checks and scale seed to the module,
nightly. Islestone's checks found real defects (its findings F1 to F4), and
they need the seed to measure anything, so the harness and the seed land
before the module's first table; every feature area then adds its queries,
runners, budgets and seed rows beside its code.

```
nightly pm-perf.yml
  migrate → seed:pm-scale --shape 10k (verify) → test:pm-perf
                                                   ├── the seed holds its shape
                                                   ├── a plan is captured under RLS
                                                   └── each listed query: no seq scan,
                                                       its indexes, its buffer budget
every pull request
  pm-plan-checked-queries-coverage: a guarded read is listed or exempt
```

## Files

| File | Role |
|---|---|
| `jest.pm-perf.config.js` | The run's own Jest config |
| `tests/pm-perf/plan-env.ts` | Direct connection with `auto_explain`, the notice capture |
| `tests/pm-perf/plan-capture.ts` | The pure judge (copied from Islestone) |
| `tests/pm-perf/plan-checked-queries.ts` | The list, empty until A1 and A2 |
| `tests/pm-perf/plans.test.ts` | The runner |
| `tests/guards/pm-plan-checked-queries-coverage.test.ts` | Every guarded read listed or exempt |
| `scripts/pm-seed-scale/shapes.ts`, `seed.ts` | The shapes and the skeleton seed |
| `.github/workflows/pm-perf.yml` | Nightly, 10k |

## Decisions

- **A config of its own, not a Jest project.** The `node` project's
  `globalSetup` provisions per-worker test databases; the plan checks read the
  seeded database. A separate config shares the `node` project's compilation
  and mapping and none of its set-up, and the default run never sees it.
- **The run proves it measured something before it judges.** An empty list
  would pass every per-query check; the seed's verification and the captured
  plan of a real statement under row-level security fail a run where nothing
  was measured.
- **No module role rows in the seed.** `TenantModuleRole` has one writer; the
  seed gives each member the inflect role whose default module role is the one
  the shape wants.
- **The guarded tables are the module's names** (`PmComment` for Islestone's
  `Comment`); Platform's `AuditLog` is not the module's to guard. A plan names
  a relation without its schema, which is safe because no `public` table has a
  module name (the name-collision guard).
