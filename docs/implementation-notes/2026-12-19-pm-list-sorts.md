# 2026-12-19 — The PM module's list sorts and field filters (A5b)

## Design

The module's list read took two orders, manual and recently changed, each a
single-column keyset. A5b ports Islestone's 2.4 sorts onto the multi-column
keyset already copied into `src/lib/pm/pagination.ts`:

- a named sort (`listSortSpec`) orders by its columns, nulls last, then `id`;
- a field sort (`listByCustomField`) reads the field's value rows in value
  order with the items' filters as a relation filter, then the items with no
  value by id, then the rows once by id: three bounded reads, none in a loop.
  Its cursor is `{ v: [phase, value], id }`.

`priorityRank` exists because Postgres orders `WorkItemPriority` by
declaration, which puts NONE first; a trigger writes it on every insert and on
an update of either column, so nothing else can.

Field conditions arrive as `cf.<fieldId>` query parameters. The list's query
schema stays strict: the route splits those parameters off first, and the
usecase parses each against its field's type.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261219210000_pm_list_sorts/` | `priorityRank`, its trigger and backfill, three sort indexes |
| `src/lib/pm/work-items/list-sorts.ts` | the named sorts and their default directions (client-safe) |
| `src/app-layer/repositories/pm/WorkItemRepository.ts` | `listSortSpec`, `customFieldValueSortSpec`, `customFieldWhere`, `listByCustomField`; values on list rows |
| `src/app-layer/usecases/pm/list-custom-fields.ts` | `resolveListCustomFields` |
| `src/app-layer/usecases/pm/work-item.ts` | `listWorkItems`'s `order`, `dir` and conditions |
| `src/app-layer/schemas/pm/work-item.schemas.ts` | the query's `order` / `dir` and `splitListQuery` |
| `scripts/pm-seed-scale/work.ts` | five fields a project, values with chance 0.6 |
| `tests/pm-perf/` | seven plan checks with Islestone's budgets |

## Decisions

- `resolveListCustomFields` is its own file: `custom-field.ts` imports the
  list usecase, so putting it there would make a cycle.
- A list row reads its values only when the list names one project: fields
  show only on a project's page, and reading values on My Work's lists pushed
  "my work: created" past its plan budget (1,423 buffers of 1,400) for values
  it never shows.
- The seed's field values come from their own random streams
  (`fields:<project>`), so every item draw the earlier plans were measured on
  is unchanged.
- The migration builds its indexes inline, not CONCURRENTLY: the tables are
  the module's own, from this release, with no rows in a deployed workspace.
- The client's sort and filter controls, and the cache's ordering of a row in
  the new sorts, are A5c's: until then the client asks only for the manual
  order.
