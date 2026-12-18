# 2026-12-18 — The PM module's write queue, clock seam and first guards (F2a)

## Design

F2 of the Islestone module map brings the module's infrastructure before any
of its tables. It lands in four parts so each is reviewable; this is the first.

- `src/app-layer/usecases/pm/write-queue.ts` is Islestone's one in-process
  write queue, copied unchanged in behaviour: writes that serialise on one
  database lock wait their turn per key before they open a transaction, so a
  waiter holds no pooled connection. A2 adds its two users (a project's
  key-sequence row, a workspace's work-item graph).
- `src/lib/pm/clock.ts` is Islestone's "today" seam. A PM usecase or job
  that asks what day it is takes its instant from `todayClock(zone)`; the E2E
  server pins it with `PM_E2E_TODAY`.

## Files

| File | Role |
|---|---|
| `src/app-layer/usecases/pm/write-queue.ts` | `keyedWriteQueue`, the module's one queue |
| `src/lib/pm/clock.ts` | `todayClock`, `noonIn`, `fixedTestToday`, `isCalendarDate` |
| `src/env.ts` | `PM_E2E_TODAY`, refused in production outside the E2E server |
| `tests/guards/pm-today-clock-and-queue-seams.test.ts` | One reader of the variable, no fresh clock read into a day helper, one queue implementation |
| `tests/guards/pm-schema-name-collisions.test.ts` | Module Prisma names unique (also by case), no `@@map` |

## Decisions

- **The variable is the module's, `PM_E2E_TODAY`, not Islestone's
  `E2E_TODAY`.** This repository's E2E has no fixed day; a Platform-wide name
  would promise every subsystem a seam only the module reads.
- **The clock reads only the variable.** Islestone also required
  `NEXT_TEST_MODE=1` in the seam itself. Here the env schema refuses the
  variable in a production process that is not the E2E server, so the seam
  reads one value. A development or test process may set it freely.
- **The queue guard looks for `AsyncLocalStorage` and a waiters array.**
  Those are the two parts any hand-written FIFO queue needs; the module's
  later code that needs async context (none planned) would be a reviewed
  change to the guard.
