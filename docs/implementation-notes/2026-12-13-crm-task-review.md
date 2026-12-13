# 2026-12-13 — CRM tasks and reminders hardening review (Inflect Business P05.H)

**Commit:** see the pull request that adds this note.

## Design

P05.H asks for an independent check of P05.1 to P05.3 (who reads a module's
tasks, CRM's task commands and routes, the task screens, the deadline
reminders) and an attempt to disprove its release gate: a reader holding CRM
and GRC sees both in one task list; a completed task disappears from overdue
everywhere, leaves one completion event and generates no late reminder; a
delayed duplicate job yields one visible notice for the current assignee.

`tests/integration/crm-task-review.test.ts` runs the whole of it through the
real usecases, routes, MCP tool and jobs, on three workspaces: ALONE (an
explicit organization granted CRM only, so GRC, Audit and ERP are off), BOTH
(a legacy organization granted CRM beside GRC) and GRC (never granted). The
reminder brake is held through its leaf module, so the recovery is rehearsed
without editing the dispatcher.

| Check | Where | What holds |
| --- | --- | --- |
| One task list | BOTH, a READER (holds `crm.view`) | the legacy usecase, MCP `list_tasks`, the tenant route, the flat route and unified search all list the GRC and the CRM task |
| GRC-only person | BOTH auditor, GRC editor | no CRM task in any list, cached or not |
| API client without `crm:read` | BOTH, a `tasks:read` key | the list leaves the CRM task out; the task itself is a 404; CRM's list is a 403; the flat route refuses a scoped key (403) |
| Legacy routes | BOTH | the GRC task moves through the legacy status route; a CRM task is refused by name (409 `MODULE_TASK_OWN_ROUTES`) and opens through CRM's own route |
| Completed-overdue gate | BOTH | four concurrent completions over two tasks: one completion each, one `TASK_COMPLETED` fact, one audit row; gone from overdue on every surface at the next read, the metrics' overdue count down by one; no reminder sent after |
| Private task, delivery delayed | ALONE | owner A writes a private note and a task, the account becomes the team's, the manager gives the task to B, A is revoked; the delayed pass and its retry send B one notice; A gets nothing; the note's text is in no notification, bell, task, timeline, audit row, outbox row or reminder row |
| The same after the local due date moves | ALONE | a date-only deadline moved to the next day: the first version is cancelled `DUE_MOVED`, only the second reminds, at 09:00 Sofia, and only B |
| A raced row naming a revoked person | ALONE | it goes to the current assignee, never to the revoked one (finding F1) |
| Both Sofia daylight-saving days | ALONE | the all-day and the timed deadline fire at the right UTC minute, not a minute before, across 2027-03-28 and 2027-10-31 |
| Recovery, rehearsed | ALONE | brake off: every manual command works and writes its row, the pass sends nothing; a lost row and a stale row; brake on, the rebuild re-plans from the current versions; the recovery pass sends the two current reminders once, to the current people; a deadline that passed meanwhile is declined `DEADLINE_PASSED` |
| Stale permission | ALONE, a seller demoted to READER | the next command is a 403; the task still reads, `canWork: false` |
| Missing grant | GRC | every CRM task usecase and CRM search refused; CRM routes 404; the reminder rebuild writes no row |
| Switched off | BOTH, an opt-out | the CRM task leaves every list, CRM's route is a 404, its reminder is declined `MODULE_NOT_HELD`; with the opt-out removed it returns |

## Findings

- **F1. A reminder whose recipient had gone was dropped, not handed on.** The
  dispatcher declined a row still naming somebody who had left the
  workspace, lost the module's read or could not see the task. The command
  that moved the task re-points the row in its own transaction, so this
  needs a writer that raced it, but when it happened the current assignee got
  no reminder for that due version. `handOnOrDecline` now gives such a row to
  the task's current assignee (conditional on the row still naming the old
  recipient) and the next pass asks again as that person. A task with nobody
  assigned is still declined.
- **F2. A completed CRM task stayed overdue on the legacy list for up to a
  minute.** The legacy task list, the task metrics and MCP `list_tasks` read
  through the list cache (60 seconds), and only the legacy task writers moved
  its version. CRM's commands did not, so the release gate failed: after a
  completion, the reader's overdue list, the metrics and the agent tool still
  showed the task. `moduleTasksChanged` now moves the version after each
  CRM task command commits (a replay moves nothing), and after an account's
  visibility change, which changes who sees its tasks.
- **F3. The brake could not be rehearsed.** `TASK_REMINDER_DISPATCH_ACTIVE`
  lived inside the dispatcher, so holding it meant editing the job. It now
  lives in `src/lib/tasks/reminder-brake.ts`, a module with no imports, which
  the dispatcher re-exports.

Checked and not a defect: every module task writer syncs its reminder row in
the command's own transaction; the conditional decline loses no race; the
legacy overdue filter reads `dueAt`, which a date-only deadline also sets (the
last instant of its local day).

## Files

| File | Role |
| --- | --- |
| `tests/integration/crm-task-review.test.ts` | The review suite above |
| `tests/integration/task-reminders.test.ts` | The cannot-see case split into the hand-on and the nobody-holds-it cases |
| `src/app-layer/jobs/task-reminder-dispatch.ts` | `handOnOrDecline` (F1); the brake read from the leaf module (F3) |
| `src/lib/tasks/reminder-brake.ts` | The brake (F3) |
| `src/app-layer/usecases/task-module.ts` | `moduleTasksChanged` (F2) |
| `src/app-layer/usecases/crm/tasks.ts`, `crm/accounts.ts` | Call it after commit (F2) |

## Decisions

- **Mutation-checked.** Making `moduleTasksChanged` do nothing fails the
  completed-overdue case at the legacy list; making `handOnOrDecline` always
  decline fails the raced-row case in both suites.
- **The cache is moved, not bypassed.** Reading module tasks around the cache
  would slow every task list for every module; the version bump is what the
  legacy writers already do.
- **The flat route stays closed to scoped keys.** `/api/tasks` is an
  unmapped path for a key without `*` (`api-key-path-scope.ts`), which is
  stricter than the plan's check needs; the case asserts the refusal.
- **No CRM task export exists.** The only CRM export is the import rejects
  file, which P03.H checks; the private-note case sweeps every place a note
  could be copied to instead.
- **Scope.** The P04 and P05 range adds no package, no application, no video
  file and no organization grant writer; its ownership-map rows are CRM's own
  paths and the two Platform reminder jobs; the module-boundary lint and the
  six module guardrails pass.
- **Verdict BLOCKED on production proof only.** Every local check passes
  after the two fixes. The CRM flag is unset in production, so the proof by
  direct URL and API key there waits for the rollout, which stays off.
