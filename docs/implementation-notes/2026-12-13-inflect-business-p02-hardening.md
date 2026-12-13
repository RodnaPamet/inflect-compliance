# 2026-12-13 — Inflect Business P02.H: hardening review of module isolation

**Commit:** see the pull request that adds this note.

## Design

The P02 review asks for proof that module isolation holds under stress: two
workspaces, a person who is a member of both, access revoked after work was
queued, a worker older than the rules a job was written under, pooled
connections, foreign references, and the same refusal through every way in.

`tests/integration/module-isolation-hardening.test.ts` runs that challenge on
synthetic fixtures against the real database with row-level security live.
Four workspaces in three organizations: one holding CRM and ERP, one holding
CRM until it opts out (the revoked one), a second organization's workspace
holding CRM throughout, and a flagged workspace whose organization was
granted nothing. Contexts come from the reader the request builders use
(`resolveTenantContext`) and from the API-key path, never from a hand-set
`heldModules`.

The review found three gaps, all of the same kind: **legacy work about a
module's record, written while the module was held, acted or showed after it
was not.**

- **Automation.** An event about a CRM task (a status change) queued an
  `automation-event-dispatch` job; that job is legacy, so the module job
  admission of P02.3 never asked, and a rule's webhook posted the event after
  the workspace had opted out. `executeAction`, which every dispatcher (event,
  chain, sub-flow) calls, now reads the task's `sourceModule` and asks
  `readModuleJobAdmission` before any action; refused, it returns
  `MODULE_NOT_HELD: …`, so the execution settles FAILED with the reason.
- **Email.** A task assignment email is queued in `NotificationOutbox` and
  sent by a later pass. An email about a CRM task queued before an opt-out was
  sent after it. The outbox now carries `sourceModules` (a `GrantedModule[]`,
  default empty, added by a metadata-only migration); the task assignment
  emails, single and bulk, name the task's module, and `processOutbox` settles
  an email FAILED (`MODULE_NOT_HELD`) unless the workspace still holds every
  module it names.

- **Bell.** A bell about a CRM task (assignment, review request, due date,
  watcher activity) stayed in the person's list after the opt-out, with the
  task's title in it. `Notification.sourceModule` (nullable, metadata-only
  migration) is written by those four writers and by an automation's
  NOTIFY_USER about a module's task; `NotificationRepository.listMine` lists
  a module's bell only while the context holds the module. Nothing is
  deleted: opting back in shows it again.

Every fix was mutation-checked: switching a check off fails the matching
hardening test.

## Files

| File | Role |
|---|---|
| `src/app-layer/automation/action-executor.ts` | `moduleOfActionEntity` + the admission check at the top of `executeAction` |
| `prisma/schema/automation.prisma`, migration `20261213170000_notification_outbox_source_modules` | `NotificationOutbox.sourceModules` |
| `src/app-layer/notifications/enqueue.ts` | `enqueueEmail` takes `sourceModules` |
| `src/app-layer/usecases/task.ts`, `repositories/TaskRepository.ts` | assignment emails name the task's module; `listByIds` selects it |
| `src/app-layer/notifications/processOutbox.ts` | reads held modules once per batch and holds back a module email not held |
| `prisma/schema/automation.prisma`, migration `20261213171000_notification_source_module` | `Notification.sourceModule` |
| `src/app-layer/notifications/{assignment,task-due,watcher}.ts`, `jobs/task-due-notification.ts` | the task bells name the task's module |
| `src/app-layer/repositories/NotificationRepository.ts` | the bell list leaves out a module's bell not held |
| `tests/integration/module-isolation-hardening.test.ts` | the review's challenge, 21 checks |
| `tests/guards/automation-executor-hardening.test.ts` | the CREATE_TASK dedupe needle bound to its function (the executor now has a second `task.findFirst`) |

## Decisions

- **One choke point for automation.** The check sits in `executeAction`, not
  in the three dispatchers, so a fourth dispatcher cannot forget it. It reads
  the entity rather than trusting a module named in the event, because chain
  and sub-flow steps carry the original entity and no new field.
- **A refusal is a FAILED execution, not a silent skip.** The row names the
  module and the reason; "record worker decisions" is the review's own
  requirement.
- **`sourceModules` is a list.** A bulk assignment digest can describe tasks
  of more than one module; it is sent only if every one is still held.
- **The bell is filtered when read, not deleted.** An opt-out is reversible,
  and a bell is the person's own record; hiding it while the module is not
  held matches what the task list does with the task.
- **Residual, not fixed here:** audit rows written while the module was held
  remain readable after it is switched off. The trail is immutable by design
  and names no module; whether the audit log should hide a switched-off
  module's history is a product decision.
- **Not exercisable yet:** "revoke after export enqueue, before object
  download" needs a module that produces an export or a file, which arrives
  with the first module records. The queued email and the automation webhook
  are the queued, deliver-later objects that exist today, and both are now
  refused after revocation.
