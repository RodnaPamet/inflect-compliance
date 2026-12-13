# 2026-12-13 — A module's task is seen only where the module is held (Inflect Business P02.2a)

## Design

One task engine serves every module (decision U23), so CRM and ERP work sits
in the same `Task` table as GRC work. Each task now names its module in
`Task.sourceModule` (the existing `GrantedModule` enum); NULL is the legacy
product's, which is every task that exists today.

The database decides who sees a module's task, not each reader:

```
getTenantCtx / getLegacyCtx / finaliseApiKeyAuth
    └─ readHeldModules(tenant)             flag + org grant + no opt-out
         └─ RequestContext.heldModules     ['CRM'] | ['ERP'] | both | []
              └─ runInTenantContext        set_config('app.held_modules', 'CRM', true)
                   └─ module_visibility    RESTRICTIVE row policy on Task,
                                           TaskLink, TaskComment, TaskWatcher
```

The policy is RESTRICTIVE, so it is ANDed with the permissive
`tenant_isolation` / `superuser_bypass` pair, and it repeats the bypass term
so the owning role keeps its view. The children's policy is an `EXISTS` on
`Task`, which runs under the caller's own row policies, so a child of a task
the caller cannot see is invisible and cannot be written.

## Files

| File | Role |
|---|---|
| `prisma/schema/tasks.prisma` | `Task.sourceModule` |
| `prisma/migrations/20261213150000_task_source_module/` | Column, freeze trigger, four restrictive policies |
| `src/lib/modules/gate.ts` | `heldModulesSetting`: the one string the database and the caches are told |
| `src/lib/db-context.ts` | Binds `app.held_modules` in the existing `set_config` round trip |
| `src/app-layer/types.ts` | `RequestContext.heldModules` |
| `src/app-layer/context.ts`, `src/lib/auth/api-key-auth.ts` | Fill it for a session and for an API key (REST and MCP) |
| `src/lib/cache/list-cache.ts` | List and dashboard cache keys carry the held set |
| `tests/integration/task-module-visibility.test.ts` | Reads, writes, children, the freeze, an API key, an opt-out |

## Decisions

- **Fail closed.** A context that never says what it holds (a job, `withTenantDb`,
  an A2A peer's run) binds the empty string and sees no module task. Jobs are
  re-scoped per module in P02.3; until then a job that reads tasks through the
  owning client (the deadline monitor) still sees every task, which is that
  phase's work.
- **A row policy, not a repository filter.** Twenty-six files read `Task`;
  a filter in each would be twenty-six chances to forget one. The policy also
  covers raw SQL and Prisma `include`s.
- **The module never changes.** A task moved from a module to the legacy
  product would be shown to whoever holds that one, so a trigger refuses any
  change of `sourceModule`, the owning role included.
- **The caches key on it.** A task list cached while a module was held must not
  be served after an opt-out, so the held set is part of the list and
  dashboard cache keys. Every request of one workspace holds the same set, so
  this costs no hit rate in practice.
- **The existing enum.** `GrantedModule` already names CRM and ERP for the
  grant tables; a second enum would be a second list to keep equal.
- **Links by record come later.** D11 also asks that a link to another
  module's record be shown only to a reader of that record. No module link
  type exists yet; the rule lands with the first one (P05).
