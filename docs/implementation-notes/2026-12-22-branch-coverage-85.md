# 2026-12-22 — Branch coverage floors at 85

## Design

The merged coverage gate (`scripts/check-merged-coverage.ts`) now holds
branches at 85 for `global`, `./src/app-layer/usecases/`,
`./src/app-layer/events/` and `./src/lib/`. `./src/app-layer/policies/` was
already at 86 and stays there. Functions, lines and statements are unchanged.

The floors follow three test PRs that covered the branches first:

| PR | Scope | Modules |
|----|-------|---------|
| #6641, #6652 | `src/lib` | 59 |
| #6665 | `global` (jobs, repositories, services, schemas, automation) and `usecases/` | 48 |

Measured on #6665's Coverage job (head `661d77fe`), before the floors moved:

| Scope | Branches |
|-------|----------|
| global | 87.16 |
| `usecases/` | 87.30 |
| `policies/` | 91.97 |
| `events/` | 91.89 |
| `lib/` | 86.64 |

Read again on main after #6665 merged (merge-queue Coverage job
159481918252, 2026-12-24): global 87.59, `usecases/` 87.64, `policies/`
93.16, `events/` 92.50, `lib/` 86.48.

## Decisions

- **No exclusions.** Nothing left `collectCoverageFrom` and no
  `istanbul ignore` was added: every point came from a test that asserts what
  the code decides (a refusal's reason, a guard's outcome, a fallback taken),
  not one that only runs it.
- **Files only the node project loads.** A file both Jest projects load is
  counted in two branch shapes and its merged figure barely moves, so the
  batches picked files with one shape in the merged coverage JSON.
- **85, not the measured value.** `lib/` has the thinnest margin (about 1.6
  points); a floor at the measured figure would fail on ordinary drift.
- **`RATCHET_FLOOR` branches hardened to the pre-wave enforced levels**
  (global 79, usecases 79, policies 86, events 75, lib 78), as every earlier
  wave did, so the old floor cannot slip while the new one settles.
