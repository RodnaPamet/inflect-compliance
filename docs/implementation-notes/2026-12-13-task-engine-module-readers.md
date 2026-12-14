# 2026-12-13 — Task engine: who reads a module's tasks (Inflect Business P05.1a)

**Commit:** P05.1a, deploy 1 of 2 for CRM tasks (readers first).

## Design

P05 puts CRM's follow-ups on the one task engine (decision U23), with no CRM
task model. Before anything writes a CRM task, the engine has to answer three
reading questions the way P05 needs them answered.

1. **Holding the module is not enough to read its tasks.** P02.2a bound the
   workspace's held modules as `app.held_modules`, so every member of a CRM
   workspace saw its tasks, an auditor with no `crm.view` included. The
   context now binds the held modules the person may read
   (`modulesReadableBy` in `src/lib/modules/gate.ts`): a module's read key,
   from `MODULE_TASK_READ_KEY` (CRM: `crm.view`; ERP: none yet, so held is
   enough), held exactly `true`. The row policy `module_visibility` is
   unchanged; only what it compares against narrows. Every read path (the
   task list, `/api/tasks`, the task page, MCP `list_tasks`, the dashboards)
   goes through `runInTenantContext` / `runInTenantReadContext`, so all of
   them follow at once.
2. **A task on a private record is one person's.** A CRM account can be
   PRIVATE to its owner, and its follow-ups must be too. `Task.visibleToUserId`
   names that person; the RESTRICTIVE policy `task_visible_to` hides the task
   from everybody else, the workspace OWNER included, by comparing it with
   `app.user_id`, which both contexts now bind. The children (links, comments,
   watchers) follow through the existing `module_visibility` subqueries,
   which read `Task` under the caller's policies. A CHECK keeps the column off
   legacy tasks. Nothing writes it yet: CRM's writer (P05.1b) sets it.
3. **Caches must not carry a module task to somebody who may not read it.**
   With the rows now depending on the person, a cached task read keys on the
   readable modules and, where any is readable, the person
   (`taskRowScopeKey`). Lists of other entities key on the readable modules
   only and stay shared. The task metrics aggregate, which was keyed on the
   workspace alone, takes the same scope.

`TaskLinkEntityType` gains `ACCOUNT` and `DEAL` in this deploy, because a
Prisma client meeting an enum value it was not generated with fails the whole
read. Nothing writes them yet; the generic link path refuses them
(`LINK_TARGET_MODEL` and the route schema), and the task page labels them.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261213230000_task_module_links_and_visibility/` | enum values, `visibleToUserId` + CHECK + index, `task_visible_to` |
| `prisma/schema/tasks.prisma`, `enums.prisma` | the column and the two link types |
| `src/lib/modules/gate.ts` | `MODULE_TASK_READ_KEY`, `modulesReadableBy` |
| `src/lib/db-context.ts` | binds the readable modules and `app.user_id` |
| `src/lib/cache/list-cache.ts` | `taskRowScopeKey`, per-entity list scope |
| `src/app/api/t/[tenantSlug]/tasks/metrics/route.ts` | aggregate scope |
| `src/app-layer/usecases/task.ts` | why the generic link path names no CRM type |
| `messages/{en,bg}.json` | link-type labels |

## Decisions

- **Narrow in the application, not in the policy.** The policy could read the
  person's permissions itself, but permissions are resolved in TypeScript
  (roles, custom roles, API-key scopes, the module mask), and a second
  resolver in SQL would drift. The binding is the one place that already
  carries the request's answer.
- **Fail closed on a missing key.** No permission set, no CRM domain, or a
  key that is not exactly `true` reads as not held. An API key reads CRM's
  tasks only with `crm:read`; a key with `tasks:read` alone now sees the
  legacy tasks only.
- **`app.user_id`, not a new setting.** The organization layer's policies
  already read it and its migration expected the tenant context to bind it.
  Inside a tenant transaction it now also shows the person their own
  organization rows, which no tenant code reads through that transaction.
- **A transaction naming no person sees no private task.** Jobs and
  `withTenantDb` bind none; a job that must act on a private task (P05.3's
  reminders) does so as the person it names.
- **Writers wait for deploy 2.** The rule that a module task is written only
  by its own module (`app.task_writer_module` and the generic paths' refusal)
  ships with CRM's writer in P05.1b, together with the change to the P02.H
  tests that still assign a CRM task through the generic path.
