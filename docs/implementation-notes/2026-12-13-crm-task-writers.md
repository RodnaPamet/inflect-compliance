# 2026-12-13 — CRM task writers (Inflect Business P05.1b)

**Commit:** P05.1b, deploy 2 of 2 of the task engine's module links (P05.1a
shipped the readers).

## Design

One task engine serves every module (U23), so CRM's work items are `Task`
rows with `sourceModule = CRM`, linked to an account and optionally a deal.
P05.1a taught every reader to hide them where the module is not held, or
where the record is private to somebody else. This step adds the writers.

```
CRM usecase (usecases/crm/tasks.ts)
  assertCrm(accounts_manage) → read task → may this person work it?
  → already happened? replay → version matches? → refuse what the
  status forbids → changeModuleTaskInTx (task-module.ts)
       bindModuleTaskWriter: app.task_writer_module = 'CRM'
       updateMany ... where version = expected
  → timeline fact (one per task, version, kind) → audit row
```

The database holds the same line as the usecases: the RESTRICTIVE
`module_task_writer_*` policies admit an `app_user` write of a module row,
or of a child of one, only when the transaction names that module as its
writer. The generic task usecases refuse a module task by name before they
reach the database, so a person sees "change it from that module" rather
than a row-level-security error.

Deadlines: a timed deadline is an instant (`dueAt`, UTC) with the zone it was
set in; a date-only one is a calendar day (`dueOn`, a `date`) with its zone,
whose `dueAt` is the last millisecond of that local day, so "overdue" is one
comparison for both. The trigger bumps `version` on every update and
`dueVersion` only when the deadline moves; P05.3 keys its reminders on
`dueVersion`.

Private notes are a table of their own, readable by their author alone (the
OWNER included), and never a timeline fact: the timeline is shared.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261213235000_crm_task_timeline_kinds` | The six `TASK_*` timeline kinds |
| `prisma/migrations/20261213235100_crm_tasks` | Task versions and deadline columns, create key, writer policies, `CrmPrivateNote`, the import-reversal function, one fact per version |
| `src/lib/tasks/deadline.ts` | Pure deadline arithmetic across zones and daylight saving |
| `src/app-layer/usecases/task-module.ts` | Platform writer: bind, create, change, reassign, list; `refuseModuleTaskWrite` |
| `src/app-layer/usecases/crm/tasks.ts` | CRM's task commands and reads |
| `src/app-layer/usecases/crm/private-notes.ts` | Author-only notes |
| `src/app-layer/usecases/task.ts`, `task-checklist.ts` | Refuse a module task by name |
| `src/app-layer/usecases/crm/accounts.ts` | Making an account private hands its open tasks to the owner |
| `src/app-layer/usecases/crm/import-commit.ts` | A reversal keeps an account somebody wrote a note on |
| `src/app-layer/jobs/task-due-notification.ts` | The legacy due email skips module tasks |

## Decisions

- **The writer is named per transaction, not per session.** `set_config(...,
  true)` ends with the transaction, so a pooled connection never carries a
  writer into the next request, and a usecase that does not name one cannot
  write a module row even through a raw delegate call.
- **A replay, not an error, when a command already happened.** Two
  concurrent completions both read version N; the loser's conditional update
  matches nothing, re-reads, sees the task done and returns the first result.
  The unique index on the fact is the backstop, so a retry cannot leave two
  completion events.
- **The create key lives on `Task`, prefixed `crm:`.** A second table for
  keys would be a CRM task table by another name, which the module-task-engine
  guardrail forbids; the prefix keeps one module's keys from colliding with
  another's.
- **A future completion time is refused**, with five minutes of clock skew,
  because a completion stamped ahead would be "done" before it happened and
  could cancel a reminder that should still fire.
- **A private account's tasks go to its owner.** A task on a private record
  that somebody else is assigned to would be one they could not open; the
  hand-over happens in the account's own transaction so no reader ever sees
  the in-between state.
- **The import reversal asks through a SECURITY DEFINER function** that
  returns account ids only, because the author-only policy hides other
  people's notes from the person reversing the import, and deleting an
  account under somebody's note would destroy their work.
- **No reminders yet.** The legacy day-window email would mail a CRM task's
  assignee while CRM's own notices (P05.3, in-app only, per due version) do
  not exist yet; skipping module tasks there is the safe order.
