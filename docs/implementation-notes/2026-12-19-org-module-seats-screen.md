# 2026-12-19 — Organization module seats screen (Inflect Business P12.3a2)

**Commit:** P12.3a2, the seats section of the organization's modules page

## Design

P12.1c built named module seats (one writer, `usecases/module-seats.ts`, and
the routes `GET/POST /api/org/:slug/module-seats` and
`POST …/module-seats/:seatId/release`) with no screen. This step puts them on
`/org/:slug/modules`, between the plans and the workspace switches.

- `ModuleSeatsSection` renders nothing when the organization holds no module,
  otherwise one `ModuleSeatGroup` per granted module: the count its plans buy
  (or "no limit"), the seats held for invitations, and each live seat with its
  holder or the invitation it waits on.
- "Seat" is offered only where `assignModuleSeat` would take one: the module
  held in FULL and, when seats are counted, one free (`seatsLeft`). Otherwise
  the group says why.
- `AssignSeatModal` reads `GET /module-seats/candidates?module=…`, a new route
  over `listModuleSeatCandidates`, and posts `{ module, userId }`. Assigning is
  idempotent on the server, so the dialog needs no command id; a refusal (the
  last seat taken meanwhile) is the server's sentence.
- Releasing asks first in the shared confirm dialog, naming the module and the
  holder (or the invitation), because the holder loses the module at once.
- After either act the page is read again (`router.refresh()`), so no count is
  computed in the browser.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/module-seats.ts` | `listModuleSeatCandidates`, the people a seat may be given to |
| `src/app/api/org/[orgSlug]/module-seats/candidates/route.ts` | the read, `canManageModules`, strict query |
| `src/app/org/[orgSlug]/(app)/modules/ModuleSeatsSection.tsx` | the section, the release confirmation |
| `src/app/org/[orgSlug]/(app)/modules/ModuleSeatGroup.tsx` | one module's count and seats |
| `src/app/org/[orgSlug]/(app)/modules/AssignSeatModal.tsx` | the person picker and the assignment |
| `src/app/org/[orgSlug]/(app)/modules/modules-ui.ts` | `seatsLeft` |
| `src/app/org/[orgSlug]/(app)/modules/page.tsx` | reads the seats beside the plans and settings |

## Decisions

- **The candidates are the assignment's own rule.** The read filters users by
  `seatHolderMembership(organizationId)`, the predicate the seat count and the
  access reader already use, and by having no CLAIMED seat of the module. A
  second definition would drift and offer people the write then refuses.
- **Read by id, sorted in memory.** `User.name` and `User.email` are encrypted
  at rest, so the database cannot sort or search them. The read takes at most
  the seat list's cap plus one (to say "truncated") ordered by id, and sorts
  what the picker shows. The picker's own search runs over the loaded list.
- **No command id on the assignment.** `assignModuleSeat` returns the existing
  seat for a person already seated, so a retry after a lost answer is harmless.
- **The count is never adjusted in the browser.** A seat changes what the
  server ranks within the count; reading the page again is the only honest
  update.
