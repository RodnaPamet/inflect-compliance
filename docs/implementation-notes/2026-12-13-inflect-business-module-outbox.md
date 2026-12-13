# 2026-12-13 — Inflect Business P02.3b: a transactional outbox for module events

**Commit:** `feat(modules): a module's events go through a transactional outbox (P02.3b)`

## Design

The automation bus hands an event on after the change commits, so a process
that dies between the two loses it. A module's event must not be lost, and
must not act where the module is no longer held, so it has its own outbox:

```
module usecase, one transaction (runInTenantContext, ctx.heldModules ∋ CRM)
    change  +  logEvent  +  appendModuleEvent(db, ctx, { owner, jobName, entityType, entityId })
                                     │ ModuleOutboxEvent (policyRevision = MODULE_POLICY_REVISION)
                                     ▼ commit
module-outbox-dispatch, every minute (owning client, one transaction)
    SELECT … WHERE publishedAt IS NULL AND heldBackAt IS NULL AND policyRevision <= ours
             FOR UPDATE SKIP LOCKED
    ├─ no registered consumer, or a job of another module → heldBackAt, UNKNOWN_JOB
    ├─ workspace does not hold the module now            → heldBackAt, MODULE_NOT_HELD
    └─ enqueue(jobName, ids, jobId = module-event-<id>)  → publishedAt
                                     ▼
executor registry: readModuleJobAdmission (NEWER_POLICY → retried; not held → paused)
                                     ▼
consumer, one transaction: reload the record, its effect, consumeModuleEventInTx
```

The row lock held from the claim to the stamp covers the one race that
matters: a consumer that starts before the dispatcher commits waits on the row
in `consumeModuleEventInTx` and then sees it published. The remaining gap is a
commit that fails after the queue accepted the job; the consumer then finds
the event unpublished, refuses, and retries, and the event is reported as
`stale_unconsumed` if it never lands.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/modules.prisma`, migration `20261213160000_module_outbox_event` | `ModuleOutboxEvent`: CHECKs (job of its own module, positive revision, one outcome, a code exactly when held back, consumed only once published), one-way trigger, RLS triple plus RESTRICTIVE `module_visibility`, no DELETE for `app_user` |
| `src/app-layer/automation/module-outbox.ts` | `appendModuleEvent` (writer) and `consumeModuleEventInTx` (once-only stamp) |
| `src/app-layer/jobs/module-outbox-dispatch.ts` | The dispatcher: publish, hold back, count newer-revision rows, report stale, purge consumed |
| `src/lib/modules/gate.ts` | `MODULE_POLICY_REVISION` and the `NEWER_POLICY` refusal |
| `src/lib/server/module-grants.server.ts` | `readModuleJobAdmission` refuses a payload naming a newer revision first |
| `src/app-layer/jobs/executor-registry.ts` | Logs every module-job decision with the revision; `NEWER_POLICY` is a failed (retried) run, never a pause; registers the dispatcher |
| `src/app-layer/jobs/{types,schedules}.ts`, ownership map | Wiring: payload, one-attempt defaults, every-minute schedule, PLATFORM owner |
| `src/lib/observability/integration-metrics.ts` | `modules.outbox.dispatch` counter by outcome |

## Decisions

- **The writer lives in `app-layer/automation/`.** It is already a Platform
  app-layer entry, so a module may import it without widening the boundary
  rule.
- **A held-back event is final.** Re-granting a module does not replay what
  happened while it was withdrawn; the consumer would read the record as it is
  now, not as it was, so a replay would act on a state nobody decided under the
  grant. The row is kept as the record.
- **`NEWER_POLICY` is retried, not paused.** A pause reports success and is
  dropped; a newer event must reach a newer worker, which a retry within the
  rolling deploy does. The dispatcher likewise leaves such rows unclaimed.
- **The revision is a source constant, starting at 1.** It moves in the change
  that alters what a grant, an opt-out or a module key admits, so it is
  reviewed with the rule it versions. Nothing reads it from configuration.
- **Stale events are reported, never re-published.** Whether an effect
  happened is the consumer's to say; a dispatcher that re-published would turn
  an uncertain effect into a possible duplicate one.
- **Identifiers only.** The event names a model and a row id; the consumer
  reloads the record under the context the registry admitted. Nothing in the
  table needs encryption, and nothing in it names a person.
- **No module writes an event yet.** The tests use a fixture consumer name
  injected into the dispatcher; the first module job registers a real one.
