# 2026-12-18 — CRM booking pages (Inflect Business P08.3c)

**Commit:** see the pull request for P08.3c.

## Design

```
manager ─► /admin/crm/booking-schedules   (admin.view + crm.team_manage)
             list: every schedule, archived included (?includeInactive=true)
             form: add (calendar, host) / edit (only what changed + version)
             pause / resume = status change; archive asks first, final

seller  ─► /crm/bookings                  (crm.view)
             one list path per view: upcoming | conflicts | past 30 days
             sheet ?booking=<id>: cancel / outcome / new links by `can`
             "Book time": schedule → person → a week of offered starts
                          → POST crm/bookings (one command id per opening)
                          → CONFIRM link shown once (/crm-booking/<token>)
```

Both pages read the P08.3b API and decide nothing the server does not:
the slots are the server's offered starts, the commands are the read's
`can`, and every command names the version on screen.

## Files

| File | Role |
| --- | --- |
| `admin/crm/booking-schedules/page.tsx` | Admin section page, gated by `gateAdminPage` |
| `admin/crm/booking-schedules/BookingSchedulesClient.tsx` | Schedule list, pause/resume/archive |
| `admin/crm/booking-schedules/ScheduleFormModal.tsx` | Add and edit a schedule |
| `admin/crm/booking-schedules/WeeklyHoursField.tsx`, `ClosedDatesField.tsx` | Weekly hours and closed dates editors |
| `admin/crm/booking-schedules/ArchiveScheduleDialog.tsx` | Confirm the final archive |
| `admin/crm/booking-schedules/booking-schedule-ui.ts` | Pure form state, rule parsing and change bodies |
| `crm/bookings/page.tsx`, `BookingsClient.tsx` | The bookings list, views and filters |
| `crm/bookings/BookTimeModal.tsx` | Hold a time for a person |
| `crm/bookings/BookingSheet.tsx`, `CancelBookingModal.tsx`, `CustomerLinks.tsx` | One booking and its commands |
| `crm/bookings/bookings-ui.ts`, `filter-defs.ts` | Pure list paths, local times, slot grouping |
| `usecases/crm/bookings.ts` | The view gains `personName` |
| `lib/crm/booking-slots.ts` | `wallClockOf`, an instant on a zone's clock |

## Decisions

- **Times are the host's.** A booking is shown on its schedule's clock with
  the zone named, never the reader's browser zone: the customer and the
  host agreed a local time, and a seller in another zone reading it in
  their own would quote the wrong hour.
- **Weekly hours are typed as local times and checked by the server's own
  parser** (`parseWeeklyHours`), so the form refuses exactly what the API
  would, before sending.
- **An edit sends only what changed.** An unchanged form closes without a
  request, so a manager cannot bump a schedule's version (and stale another
  manager's page) by pressing Save.
- **One command id per opening of the hold dialog.** A retry after a lost
  answer replays the first hold instead of making a second; a new dialog is
  a new hold. A `CRM_BOOKING_SLOT_TAKEN` refusal clears the chosen start and
  reads the slots again rather than retrying.
- **A customer link is shown once.** The server keeps only its hash; the
  page shows the address when the link is made and never again. Making new
  links revokes the old ones, so it asks first.
- **Archiving is final and asks first**, as the API makes it; pausing is a
  plain status change that can be undone.
- **The "past" view is the last 30 days from UTC midnight**, so the server
  and the browser name the same range all day and a reload is a cache hit.
