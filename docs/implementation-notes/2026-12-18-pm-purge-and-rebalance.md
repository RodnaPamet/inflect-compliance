# 2026-12-18 — the PM module's purge and sort-key rebalance (A2d)

## Design

A module job runs for one workspace, and the executor registry refuses a
module job whose payload names none (`readModuleJobAdmission`), so a module
cannot put a workspace-wide sweep on the schedule. The Platform job
`module-maintenance-dispatch` (03:25 UTC) reads each manifest's
`nightlyJobs`, lists the live workspaces holding the module
(`listWorkspacesHoldingModule`: the organizations with a live grant, their
live workspaces, then each workspace's own answer), and enqueues each job once
per workspace with `jobId = scheduledJobId(job, tenantId, day)`. The module
job's admission is asked again when it runs.

The PM jobs, from Islestone's `work-item-purge` and `work-item-sortkey-rebalance`:

- `pm-work-item-purge`: items deleted more than 30 days ago, a batch of 500 a
  transaction (the batch and its children locked in id order, a surviving
  child detached), then each project deleted more than 30 days ago with its
  items; one counts-only `WORK_ITEM_PURGED`.
- `pm-work-item-sortkey-rebalance`: each project with a key past the bound,
  its whole order read before the first rewrite, rows locked in id order,
  deleted rows rewritten too (Islestone's issue #110).

## Files

| File | Role |
|---|---|
| `src/app-layer/jobs/module-maintenance-dispatch.ts` | The Platform fan-out |
| `src/lib/server/module-grants.server.ts` | `listWorkspacesHoldingModule` |
| `src/lib/modules/manifest-types.ts`, `src/lib/modules/pm/manifest.ts` | `nightlyJobs` |
| `src/lib/modules/pm/jobs.ts` | The two PM jobs, through the registry's seam |
| `src/app-layer/usecases/pm/work-item-purge.ts` | Purge and rebalance |
| `src/app-layer/repositories/pm/WorkItemRepository.ts` | Their reads and writes |
| `tests/integration/pm-work-item-purge.test.ts` | Both jobs and the fan-out |

## Decisions

- A fan-out in Platform rather than a module schedule: the admission rule
  stays a per-workspace question, and every later module's nightly work uses
  the same pass.
- `projectsNeedingRebalance` asks one project at a time (`EXISTS` over the
  project index) instead of Islestone's `DISTINCT` over the workspace's rows,
  which planned as a sequential scan on the small 10k shape.
- The purge and the rebalance record no change notice: nothing they change is
  shown by a live view (exemptions in `pm-change-notice-seams`).
