# 2026-12-18 — CRM bookings (Inflect Business P08.3b)

**Commit:** see the pull request for P08.3b.

## Design

```
manager ─► admin/crm/booking-schedules (crm.team_manage)
             host + calendar connection + zone + weekly hours + rules
                         │
seller ─► GET crm/booking-schedules/:id/slots ─► readCalendarBusyInTx (FRESH only)
                         │                       + bookings' blocked ranges
                         │                       ─► offeredSlots (pure)
seller ─► POST crm/bookings (hold) ─► CrmBooking HELD + CONFIRM link (cbk_, shown once)
                         │            EXCLUDE (host, blocked range) for HELD,
                         │            CONFIRMED, ATTENDED, NO_SHOW
customer ─► GET/POST /api/crm-booking/:token (public, no session)
             token hash ─► link ─► workspace holds CRM? host may read CRM?
             ─► as system:crm-booking, in the link's workspace:
                CONFIRM    HELD ─► CONFIRMED (+ RESCHEDULE and CANCEL links)
                RESCHEDULE CONFIRMED ─► RESCHEDULED + new CONFIRMED booking
                CANCEL     CONFIRMED ─► CANCELLED
```

A slot is a start on the schedule's step grid inside a working window, read
on each local day in the schedule's zone, whose meeting ends inside the same
window and whose blocked range (the meeting with its buffers) overlaps no
busy interval of the host's calendar and no other booking's blocked range.
Notice and horizon are measured in real time.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/crm-channels.prisma`, migration `20261218120000_crm_bookings` | Three models, their CHECKs, the exclusion constraint and three guard triggers |
| `src/lib/crm/booking-slots.ts` | Pure slot calculator: zone, gap and repeat, buffers, notice, horizon, closed days |
| `src/app-layer/usecases/crm/booking-schedules.ts` | Schedule settings, host eligibility, slot listing |
| `src/app-layer/usecases/crm/bookings.ts` | Hold, list, read, cancel, record outcome, issue links |
| `src/app-layer/usecases/crm/booking-public.ts` | The customer's link: read, confirm, reschedule, cancel |
| `src/app/api/t/[tenantSlug]/crm/booking-schedules/**`, `crm/bookings/**` | Seller routes |
| `src/app/api/t/[tenantSlug]/admin/crm/booking-schedules/**` | CRM admin section routes |
| `src/app/api/crm-booking/[token]/route.ts` | Public link route, per-IP limits, never cached |
| `tests/integration/crm-bookings.test.ts` | Races, hold expiry in flight, Sofia clock changes, busy and cancelled occurrences, isolation, database refusals |

## Decisions

- **The database decides who gets a time.** Two holds of one slot are
  refused by an exclusion constraint over the host's blocked ranges, not by
  a read-then-write in the usecase, so two sellers or two retries racing
  leave exactly one booking whatever the application checked first.
- **A hold lapses by the database clock.** The trigger refuses confirming a
  lapsed hold. CRM stamps a lapsed hold EXPIRED only a few seconds after it
  lapsed on its own clock, so a database clock a moment behind never refuses
  the stamp. A confirmation in flight when the hold lapses is refused and
  leaves the link unused.
- **Fresh busy times or nothing.** A schedule whose calendar is not FRESH
  (P08.3a) offers no time and takes no hold. Confirming reads the calendar
  again: a time the calendar has since taken cancels the hold instead of
  confirming it. A calendar that cannot be read fresh does not block a
  confirmation, because the hold was taken from fresh times.
- **CRM never moves a confirmed booking.** A confirmed booking the calendar
  later takes is flagged `calendarConflict` for a person to resolve.
- **No new permission key.** Holding, cancelling, recording the outcome and
  issuing links take `crm.accounts_manage`, as a CRM task does; reading takes
  `crm.view`; schedules take `crm.team_manage`. A booking is seen where its
  person is seen, and a private person is booked only by their owner as host.
- **The link tells its holder nothing.** One 404 for every refusal (revoked,
  expired past its grace week, workspace without CRM, a hold to confirm
  whose host left); the
  view carries the time, zone, schedule label and state only, never the
  person, the host or the calendar.
- **A confirmed meeting outlives its host's access** (#7022, 2026-12-31).
  When the host leaves the workspace or loses CRM, the customer's link still
  cancels the meeting, and the link to move it says that it stands but can no
  longer be moved online. The team sees such a booking marked (`hostAway`) in
  the list, on the booking and in the view "Need attention", which was
  "Calendar clashes" and holds both. A time that is only held can no longer be
  confirmed, and the booking says so. One whose person was private to the host
  is seen by nobody any more (#7034).
- **Nothing outbound.** No message is sent and nothing is written to the
  host's calendar: the only provider is still the synthetic one, and a
  calendar write is a new grant and sub-processor decision.
- **`linkPurpose`, not `purpose`.** `purpose` is an encrypted field name in
  the Epic B manifest, so a plaintext enum column of that name on any other
  model is encrypted and refused.
