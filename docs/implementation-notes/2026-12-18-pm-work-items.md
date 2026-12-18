# 2026-12-18 — The PM module's work items (A2b)

**Commit:** `feat(modules): the PM module's work items (A2b)`

## Design

The second of A2's three parts: Islestone's 2.2 work-item usecases. Create,
read, list, edit, state, assign, delete and restore with sub-items; then
moves (reorder, board drop, re-parent, another project), relations, an
item's labels and the bulk acts. Each usecase asks its key through the
module's policy, opens its transaction through `runInPmContext` or
`runInPmReadContext`, and reads every row under project visibility.

Writes keep Islestone's order: the graph lock first when a write touches the
parent graph, then the project's sequence row, then the item rows in id
order. The queues are F2's one `write-queue.ts`, keyed per project and per
workspace.

## Files

| File | Role |
|---|---|
| `src/app-layer/usecases/pm/work-item.ts`, `work-item-shared.ts` | The usecases and the shared gates and DTO |
| `src/app-layer/usecases/pm/{work-item-moves,work-item-relations,work-item-labels,work-item-bulk}.ts` | Moves, relations, labels on an item, bulk acts |
| `src/app-layer/usecases/pm/item-text.ts`, `src/lib/pm/convert-plain-text.ts` | Item text: a document or a plain string converted by its lines |
| `src/app-layer/usecases/pm/{project-sequence-queue,work-item-graph-queue,work-item-graph-lock}.ts` | The two queues and the graph lock |
| `src/app-layer/repositories/pm/WorkItemRepository.ts`, `PmMemberRepository.ts` | Item reads and writes; the nameable people |
| `src/app-layer/domain/pm/{list-filter,work-item-due,work-item-graph}.ts`, `src/lib/pm/pagination.ts` | Copied pure rules |
| `src/app-layer/policies/pm/work-item.ts` | Predicates and assertions on `pm_work_items` |
| `src/app-layer/schemas/pm/work-item.schemas.ts` | Strict request schemas |
| `src/app/api/t/[tenantSlug]/pm/work-items/**` | Seventeen routes |
| `prisma/migrations/20261218220000_pm_list_scale_indexes/` | Islestone's three cross-project list indexes |
| `scripts/pm-seed-scale/{work,random}.ts` | The seed's configuration and items; Islestone's deterministic streams |
| `tests/pm-perf/plan-checked-queries.ts`, `plans.test.ts` | Fifteen plan checks and their runners |
| `tests/unit/pm/work-item-units.test.ts` | Item text, date-only rules, the queues and the graph lock |
| `tests/integration/pm-work-items.test.ts` | The rules, the keys and a workspace without PM, against a real database |

## Decisions

- `list-filter.ts` is copied into the module's domain rather than imported:
  module code may not import a legacy domain file.
- The seed follows Islestone's distributions, not a round-robin: an early
  version gave the owner a seventh of every item it created, and the created
  list's plan left its index. The plans are only as honest as the seed.
- The seed vacuums what it wrote: the first plans after a bulk insert fetched
  every heap page (no visibility map), twice the settled buffers.
- `PmMemberRepository` reads module roles through the delegate after locking
  the memberships: `TenantModuleRole` is never named in raw SQL (it has one
  writer).
- Refusals Islestone left without a reason carry one here
  (`PARENT_IN_OTHER_PROJECT`, `LABEL_OF_ANOTHER_TEAM`, `SELF_RELATION`,
  `BULK_TOO_LARGE`), so a client can tell them apart.
- A move's change notice names the source project through a resolver
  (`movedNotices`), so the notice carries the row's version without a read
  of its own.
- `tests/guardrails/bulk-delete-coverage.test.ts` counts the legacy product's
  bulk deletes; it now leaves module routes out, since a module's bulk acts
  are its own.
