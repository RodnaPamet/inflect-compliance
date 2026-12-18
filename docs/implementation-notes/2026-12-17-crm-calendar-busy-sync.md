# 2026-12-17 — CRM calendar busy-time synchronisation (Inflect Business P08.3a)

**Commit:** see the pull request for P08.3a.

## Design

```
manager ─► POST admin/crm/channels/:id/sync ─┐
booking read (stale) ─► readCalendarBusyInTx ─┤ appendChannelSyncRequestInTx
                                              ▼   (one waiting event per connection)
                                   ModuleOutboxEvent (crm-channel-sync)
                                              │
module-outbox-dispatch ─► crm-channel-sync ─► applyCrmChannelSync (channel-sync-job.ts)
                                              │ by connection kind
                              ┌───────────────┴───────────────┐
                        syncCrmMailbox                   syncCrmCalendar
                                                         │ provider page (no tx)
                                                         ▼
                                       tx: lock connection, ask again, upsert by
                                       (connection, providerEventId) when the
                                       provider revision is higher; full read ends
                                       with a sweep of unseen events
```

A calendar connection holds free/busy access only. An event row carries its
times, its status (BUSY, FREE, CANCELLED), its zone and, for a series, its
frequency, interval, count or end. An exception names its series and the
start of the occurrence it replaces. `busyIntervals` expands what a range
needs, in memory, at the same wall time in the series' zone.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/crm-channels.prisma`, migration `20261218100000_crm_calendar_events` | `CrmCalendarEvent`, `CrmChannelFixtureEvent`, `syncFullReadSince`; triggers and row policies |
| `src/lib/crm/calendar-busy.ts` | Pure expansion of events into busy intervals |
| `src/lib/crm/channels/{contract,synthetic,resolve}.ts` | `listEvents` on the adapter; the synthetic calendar and its cursor |
| `src/app-layer/usecases/crm/channel-sync.ts` | The shared request: coalesced outbox event, manager's request |
| `src/app-layer/usecases/crm/channel-sync-job.ts` | The job body: one event applied once, dispatched by kind |
| `src/app-layer/usecases/crm/calendar-sync.ts` | `syncCrmCalendar`, `calendarFreshness`, `readCalendarBusyInTx` |
| `src/app-layer/usecases/crm/channel-connections.ts` | Revocation deletes the connection's events |

## Decisions

- **Revision, not arrival, decides.** A change applies only when its provider
  revision is higher than the stored one, and the trigger refuses a lower
  one for every writer. Three copies of one change are one row, and a
  delayed older copy cannot undo a cancellation. Cancelled events stay as
  tombstones so the comparison has something to compare with.
- **Cancelling one occurrence is a row, not an edit of the series.** The
  exception suppresses exactly that occurrence; the series and its other
  occurrences are untouched. A cancelled series drops its exceptions with it.
- **A full read sweeps only when complete.** A read from no cursor marks
  unseen events removed only after its last page, so a run cut short by the
  page limit, a revocation or a failure never removes what it simply did not
  reach yet. Until the sweep the calendar is not fresh.
- **Stale offers nothing.** A booking must never offer a time on an old view
  of the calendar, so a stale read returns no intervals at all and asks for
  one coalesced synchronisation. After the retry limit it stops asking, so a
  broken provider does not produce a request every time somebody looks; a
  manager's request still goes through, and a success resets the count.
- **The busy read is bounded by construction.** At most 92 days a read and at
  most 5,000 rows; over the cap the calendar is UNAVAILABLE rather than read
  in part. The where clause takes own overlaps, series that can reach the
  range and exceptions whose original start can, so a long series that
  started long ago is still read.
- **The sync request moved to its own leaf module.** The mailbox and the
  calendar share it, and the job dispatches by kind, so neither usecase
  imports the other and there is no import cycle.
- **Only the synthetic provider exists.** Each real calendar provider is a
  sub-processor with its own notice window; none is built here.
