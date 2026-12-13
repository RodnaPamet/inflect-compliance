# 2026-12-13 — Inflect Business P02.3: background work follows the module

**Commit:** `feat(modules): a module's background work follows the module (P02.3)`

## Design

A request reads the modules its workspace holds on every call (P02.2a/b). A
job acts later, so it reads them again when it acts, never when it was
queued:

```
enqueue(crm-x, { tenantId })          ── nothing decided here
        │
worker → executorRegistry.execute()
        │  moduleOfJobName('crm-x') = CRM
        │  readModuleJobAdmission(CRM, payload)
        │     ├─ no tenantId           → pausedFor NO_TENANT
        │     ├─ not held now          → pausedFor MODULE_NOT_HELD
        │     └─ held                  → executor(payload)
        │
executor builds its context
        buildTenantSystemJobContext / resolveMemberContext / …
        → readHeldModules → ctx.heldModules → app.held_modules (row policy)
                                            → withHeldModules (keys)
```

A refusal is a pause, not a failure: the run reports `success: true`,
`pausedFor` and zero items, so BullMQ does not retry it and the next scheduled
run asks again. A failed read is a failed run, retried as any other. No module
ships a job yet; the tests register a fixture executor under a module's name.

Jobs that read the task engine through the owning client are the side door the
row policy cannot close, because the owning client is not under it. Four exist
today. Two keep a module's rows only where the module is held
(`keepRowsOfHeldModules`: the deadline monitor's task scan, the task-due
reminders), and two read only the legacy product's tasks (`sourceModule: null`:
the evidence-expiry task check, the policy review link check). The automation
executor's dedupe read is legacy too. Its rule actor now reads the workspace's
modules, as a request does.

## Files

| File | Role |
|---|---|
| `src/lib/modules/gate.ts` | `moduleOfJobName`, `ModuleJobRefusal` (pure) |
| `src/lib/server/module-grants.server.ts` | `readHeldModulesById`, `readHeldModulesByTenantIds`, `keepRowsOfHeldModules`, `readModuleJobAdmission` |
| `src/app-layer/jobs/executor-registry.ts` | Admission before a module's executor runs |
| `src/app-layer/jobs/types.ts` | `JobRunResult.pausedFor` |
| `src/app-layer/context-system.ts` | Every job context builder carries and masks by held modules |
| `src/app-layer/automation/action-executor.ts` | The rule actor reads held modules; legacy dedupe read |
| `src/app-layer/jobs/{deadline-monitor,task-due-notification,retention-notifications,policyReviewReminder}.ts` | Owning-client task reads name the module |
| `tests/guards/task-engine-owning-client-reads-name-the-module.test.ts` | Holds every owning-client task read outside the repositories |
| `docs/inflect-business/module-contracts.md` | D16 |

## Decisions

- **Ownership by name, not a new registry field.** A module's jobs are already
  named `crm-…` / `erp-…` and listed in its manifest, and the module registry
  test holds the two equal. A second declaration would be a second source to
  drift.
- **Asked in the executor registry.** It is the one place every entrypoint
  executes through, so no module job can forget the check, and it runs inside
  the registry's `try`, so a failed read never escapes as a throw.
- **Fail closed by default.** `buildSystemContext` and
  `buildDelegatedJobContext` hold no module unless the caller passes what it
  read. `withTenantDb` still binds none. A job that should see a module's work
  has to read it.
- **The guard reads receivers, not intent.** It cannot follow a client through
  arbitrary aliasing, so it covers the shapes that exist: the client's own
  names, parameters typed `PrismaClient`, and a local type alias that admits
  it. A tenant transaction (`PrismaTx`) is not matched.
- **The outbox is P02.3b.** The automation bus hands an event on after the
  commit, not in its transaction. Its consumer deduplicates, but an event can
  be lost between the commit and the hand-off. No module emits an event yet,
  so P02.3b adds the transactional outbox that module events will use, with
  the policy revision recorded on each row.
- **No session to invalidate.** Grants, opt-outs and restricted access are read
  per request and per job. The only module fact in a session is the
  `EXPLICIT` policy claim, which is one-way and set before any workspace
  exists.
