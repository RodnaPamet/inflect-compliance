# 2026-12-18 — CRM mailbox and calendar hardening review (Inflect Business P08.H)

**Commit:** see the pull request that adds this note.

## Design

P08.H asks for an independent check of P08.1 to P08.3 (mailbox and calendar
connections, the inbox and its replies, calendar busy times, booking
schedules, bookings and the customer's booking link) and an attempt to
disprove its release gate: three copies of one event make one activity, two
requests for one slot make one booking, revocation stops synchronisation, and
cancelling one occurrence keeps the series. Its challenge is "the calendar and
the inbox disagree", a booking hold that lapses while its confirmation is in
flight, a delayed calendar callback after a cancellation, and an inbox
delegate taken off the mailbox.

`tests/integration/crm-channel-review.test.ts` runs it through the real
usecases, routes, the module outbox dispatcher and the executor registry,
with row-level security live, on three workspaces: ALONE (an explicit
organization granted CRM only, so GRC, Audit and ERP are off), SWITCHED (the
same organization, a workspace that opts out and back in) and LEGACY (an
organization never granted CRM). Every mailbox and calendar is the synthetic
provider's, kept in the database (`CrmChannelFixtureMessage`,
`CrmChannelFixtureEvent`); its faults (an expired cursor, a revoked grant, a
send timeout, a read that throws part way) come from the fixture or a spy on
the adapter. No real mailbox or calendar is contacted.

| Check | Where | What holds |
| --- | --- | --- |
| Three copies of one mail | ALONE | one message arrives by a job's read, again beside a new message in the next read, and again after the provider forgets its history and the cursor restarts; then one published read job is executed three times at once: one run applies it and two answer `ALREADY_CONSUMED`; the mailbox holds evt-1 to evt-3 once each, one conversation of three messages, and no timeline entry |
| Three copies of one calendar change | ALONE | a change read three ways, its second revision, and the first revision delivered late after the cursor expired: one event, at revision 2, the provider's own latest revision for that id |
| Two requests for one slot, across the clock change | ALONE | four holds race for 02:00, 02:30 (twice) and 04:00 Sofia time on 2027-03-28, the morning clocks move forward (02:30 local runs to 04:30 on the wall clock, so it overlaps both neighbours): the winners are 02:30 alone or 02:00 and 04:00, every loser is 409 `CRM_BOOKING_SLOT_TAKEN`, and no two active bookings of the host overlap (SQL over the stored ranges) |
| Two confirmations of one link | ALONE | the first claim lingers on the calendar read so the second finds the link unused and waits on its claim: one answer is the confirmation (`replayed: false`), the other replays it (CONFIRMED), the booking is at version 2 with one RESCHEDULE and one CANCEL link, and the calendar is read once |
| Revocation stops synchronisation | ALONE | a mailbox revoked between the request and the job reads nothing (`REVOKED`), a second request is 409 `CRM_CHANNEL_CONNECTION_REVOKED` and the job again is `ALREADY_CONSUMED`; a calendar revoked while its job reads stores no event; a provider that revoked the grant itself is `GRANT_REVOKED` with no message |
| One occurrence of a series cancelled | ALONE | a weekly 10:00 Sofia series over four weeks across the spring change (08:00 then 07:00 UTC): the exception for week 2 at revision 2 CANCELLED, then its revision 1 late, leaves week 2 offered and the others busy; a hold in week 2 stands and week 3 is `SLOT_TAKEN`; cancelling the series frees weeks 1, 3 and 4 and week 2 stays the booking's |
| Calendar and inbox disagree | ALONE | one address is both a mailbox and a calendar: the customer's three mails (confirm, move, cancel) are linked to her and move nothing, one booking at version 2; the calendar later takes the booked hour: the booking stands, flagged (`calendarConflict`, the conflicts filter), the hour stays off offer; a CRM booking keeps its hour off offer though the calendar is free; the calendar paused: no slots (`CALENDAR_NOT_FRESH`), no new hold, the conflict reads unknown, a hold taken from fresh times may still be confirmed, and the inbox still reads; resumed, the conflict reads true again; the mailbox revoked: the conversation keeps its person, bodies go, bookings, events and slots are unchanged; the calendar revoked: the host offers nothing (`HOST_UNAVAILABLE`), the booking stays confirmed and the customer can still cancel it |
| A hold lapses while confirming | ALONE | the hold's last second passes while the confirmation reads the calendar: the database clock refuses it (409 `CRM_BOOKING_HOLD_EXPIRED`), the booking stays HELD at version 1 with no confirmation time, the link stays unused and issues nothing, the link then reads EXPIRED with no confirm, and the same time is held by another seller; no overlap |
| A delayed calendar change after a cancellation | ALONE | a call's revision 1 arrives after its revision 2 cancelled it: the event stays CANCELLED and the hour offered; the booking there cancelled by its customer, the cancel and confirm links replay CANCELLED, the reschedule link is gone (404), the read job again is `ALREADY_CONSUMED`, an `app_user` UPDATE back to CONFIRMED is refused by the database (`CRM_BOOKING_STATUS`), and the time is held again by another customer |
| The delegate taken off the mailbox | ALONE | a seller who took a conversation and queued a reply is taken off the mailbox: no conversation of it in any view, the mailbox gone from their list, the conversation unassigned, reading, taking and replying are 404, CRM search does not name it, the queued reply is REFUSED (`AUTHOR_NOT_ALLOWED`) and nothing is sent; another member takes it and sends once |
| A read that fails part way | ALONE | 150 messages, the provider failing on the second page: the first run is `PROVIDER_FAILED` with the first 100 stored and the cursor kept; the same job again is `ALREADY_CONSUMED`; the recovery run reads the rest: 150 messages, each once, outcome OK |
| Private mail and suppression | ALONE | mail from a person private to the manager is PRIVATE (`PRIVATE_RECORD`): the manager sees it, a seller and a workspace key do not; a recipient who withdrew (`*`) gets nothing: the queued reply is `SUPPRESSED`, a new one is 409 `CRM_MAIL_RECIPIENT_SUPPRESSED`, and the provider is never called |
| A send nobody knows the outcome of | ALONE | the provider times out: attempt UNKNOWN (not retried), one send; the job again is `ALREADY_CONSUMED`; a manager resolves it SENT (`RESOLVED_SENT`, `TIMEOUT`); still one send |
| Recovery, rehearsed | ALONE | synchronisation paused: a request is 409 `CRM_CHANNEL_SYNC_PAUSED`, a read `PAUSED`, no slot offered; both grants revoked (stamped by the manager): the conversation keeps its account, person and version, its one message keeps no body, the calendar's events are gone, the grant token is cleared, the booking stays CONFIRMED and the host offers nothing; a note can still be added to the account by hand; a new calendar for the same host offers the old busy hour again and not the booked one; no overlap |
| Stale permissions | ALONE | a seller made auditor is refused (403) the inbox, a reply and bookings, and their queued reply is REFUSED at send; a manager made editor is refused revoking, syncing and pausing the connection and pausing a schedule (403), and no longer sees the conversation (404), the connection unchanged; a host made auditor makes their customer's link open nothing (404, page closed) and the hold stays; restored, the customer confirms |
| The real routes | ALONE, a workspace key | the 7 connection routes and the 2 schedule writes are 403 `CRM_CHANNELS_NEED_A_PERSON`; schedules, slots and bookings read 200; a hold and new customer links are 201, a stale cancel 409 `CRM_STALE_VERSION`, an early outcome 409 `CRM_BOOKING_OUTCOME_TOO_EARLY` (the seller API); the inbox lists nothing (200, empty) and every reply and conversation route is 404, while the manager's list holds the conversation; a GRC route is 404; CRM search does not name the conversation |
| Missing grant | LEGACY | all 31 P08 route handlers are 404 with a key; 31 P08 usecases (CRM search among them) refuse a real and a forged context with `MODULE_NOT_GRANTED`; no P08 row is written; a CRM job is not admitted (`MODULE_NOT_HELD`) |
| Switched off | SWITCHED | after the opt-out, a context built before it is refused, every route is 404, the customer's links and page open nothing, a published read job pauses (`MODULE_NOT_HELD`), and an unpublished one is held back by the dispatcher; after opting back in, the booking is unchanged and cancellable, the reply still QUEUED, the paused read runs (2 messages) and a new calendar read stores its event |

## Findings

**One defect, fixed.** Two posts of one booking link at the same moment (a
customer's double click) both read the link unused; the second waited on the
first's claim, found it used when the first committed, and answered 409
`CRM_BOOKING_HOLD_EXPIRED` ("This hold has expired") for a hold the first had
just confirmed. A cancel or reschedule link answered `CRM_BOOKING_LINK_CLOSED`
the same way. Nothing was double-booked (the claim and the exclusion
constraint held), but the customer was told the opposite of what happened.
`claimOrReplay` in `booking-public.ts` now reads the link again when its claim
matches no row, and answers a use committed meanwhile as the replay a later
post gets. A database refusal of an expired link aborts the transaction, so
that path reads nothing more and refuses as before.

Also removed: an unused import of `bookingRangeOf` in `usecases/crm/bookings.ts`,
reported by code scanning on P08.3b.

Checked and not a defect: a paused or unreadable calendar does not refuse a
confirmation, by the P08.3b decision that a hold is taken from fresh busy
times; a confirmed booking the calendar later takes is flagged and never
moved; the delegate's queued reply is refused at send, not cancelled at
removal, which leaves the record of what they wrote; the key reads schedules
and bookings and may hold a time and issue customer links (`crm.accounts_manage`,
the seller API's scope), while the connections and schedules stay a person's.

## Files

| File | Role |
| --- | --- |
| `tests/integration/crm-channel-review.test.ts` | The review suite above, including the regression test for "the calendar and the inbox disagree" |
| `src/app-layer/usecases/crm/booking-public.ts` | `claimOrReplay`: a link post that lost its claim to a concurrent one replays it |
| `src/app-layer/usecases/crm/bookings.ts` | Drops an unused import |
| `CLAUDE.md` | The bookings paragraph names the replay |

## Decisions

- **Mutation-checked.** With `booking-public.ts` as it was, the two
  confirmations fail with the 409 above; the suite holds the first claim on
  the calendar read for 400 ms so the race is reached every run, and asserts
  the calendar was read once.
- **The first attempt, the retry and the recovery are compared** for a read
  (stored, `ALREADY_CONSUMED`, read on), a send (UNKNOWN, `ALREADY_CONSUMED`,
  resolved by a person) and a confirmation (refused, link unused, held again).
- **Provider ids against local versions.** Each calendar case reads the
  fixture's own latest revision per id and compares it with the stored event;
  each mail case counts provider message ids.
- **Scope.** The P08 range (P08.1a to P08.3d) adds no package, no
  application, no video file and no organization grant or opt-out writer;
  its ownership-map rows are CRM's (`crm-channels.prisma`, two `crm-` jobs,
  `flat:crm-booking`, `public:crm-booking`). It adds no export. The
  module-boundary lint, the module guardrails, the module policy and
  permission-key tests and the edition route walk pass.
- **Residual risks, for the owner.** Only the synthetic provider exists; each
  real mailbox or calendar provider is a new sub-processor with its own notice
  window, and its cursor, revision and recurrence semantics are unproven. A
  calendar that cannot be read fresh lets a held time be confirmed, and the
  clash shows only when it reads fresh again. The public booking view still
  carries the calendar's freshness for a reschedule link's slots. Revocation
  removes a conversation's bodies and keeps its metadata and links, as the
  rollback allows.
- **Verdict BLOCKED on production proof only.** Every local check passes.
  CRM is not switched on for any production workspace and no real mailbox or
  calendar is connected, so the proof by direct URL, API key and a real
  provider waits for the rollout, which stays off.
