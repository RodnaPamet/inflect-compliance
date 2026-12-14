# 2026-12-13 — Module task reminders (Inflect Business P05.3)

## Design

A module task's reminder is a row in `TaskReminder`, the notice outbox for
deadline reminders, keyed by task, due version and channel. It is written by
`syncModuleTaskRemindersInTx` in the transaction of the task command that
moved it, so the reminder and the change commit together or not at all.

```
task command (create / deadline / assignee / status / reader)
  └─ same transaction ─ syncModuleTaskRemindersInTx
        plan (pure reminder-schedule.ts) → upsert PENDING row for the current dueVersion
        older versions / closed task      → CANCELLED with an outcome

task-reminder-dispatch (every minute)
  └─ due PENDING rows, FOR UPDATE SKIP LOCKED
        as the recipient: module held? member? may read the module? sees the task?
        task still open, same dueVersion, same assignee, deadline not passed?
        quiet hours → defer; otherwise one Notification (dedupeKey) and SENT

task-reminder-rebuild (daily, and after a pause)
  └─ every open module task with a deadline still ahead → re-plan from the current version
```

The module outbox (`ModuleOutboxEvent`) is not used for reminders. A
reminder is about a task the Platform engine owns, its timing is a function
of the task's current version, and the dispatcher must decide again as the
recipient when it sends. A per-reminder row that the command keeps current
answers "which notice is live" directly; an event stream would need a
consumer to fold it into the same row.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/tasks.prisma`, `enums.prisma`, `automation.prisma` | `TaskReminder`, its two enums, the person's zone and quiet hours |
| `prisma/migrations/20261214000000_task_reminders/` | CHECKs (in-app only, settled shape), SENT-is-final and module-is-task-module triggers, the task's row policies, no DELETE |
| `src/lib/tasks/reminder-schedule.ts` | Pure plan and send decision, daylight saving and quiet hours |
| `src/app-layer/usecases/task-reminders.ts` | Sync in the command's transaction, the person's preferences |
| `src/app-layer/usecases/task-module-writer.ts` | `bindModuleTaskWriter`, moved out of `task-module.ts` to break an import cycle |
| `src/app-layer/jobs/task-reminder-dispatch.ts` | The every-minute sender and its brake |
| `src/app-layer/jobs/task-reminder-rebuild.ts` | The daily re-plan, which is the repair after a pause |
| `src/app/api/t/[tenantSlug]/notifications/task-reminders/route.ts` | GET/PUT of the person's own zone and quiet hours |
| `src/components/notifications/TaskReminderSettings.tsx` | The section on the notifications page |

## Decisions

- **Only in-app.** A CHECK refuses an `EMAIL` row, so turning email on is a
  migration, not a flag.
- **One notice, however many jobs.** The dispatcher locks the row, and the
  notification's `dedupeKey` is unique per task, version and channel, so a
  delayed duplicate job writes nothing.
- **No late reminder.** A deadline that has passed settles the row SKIPPED;
  a completed task's row is CANCELLED in the completion's own transaction.
- **The recipient is asked again at send.** A row written for a former
  assignee is re-pointed at the current one; a removed member, somebody who
  can no longer read the module, or a private task's non-owner is SKIPPED
  with a named outcome.
- **The zone is the person's.** Europe/Sofia until they choose another;
  CRM's My day reads the same zone when the request names none.
- **Rollback** is the source constant `TASK_REMINDER_DISPATCH_ACTIVE`: task
  commands keep writing rows, nothing is sent, and the rebuild re-plans every
  pending row from current versions when dispatch is turned back on.
