# 2026-12-28 — One calendar connection for each person

**Decisions:** 825.A and 856 in `docs/inflect-business/islestone-module.md`

## Before

Two features wrote into a person's Google or Outlook calendar, each with a sign-in,
a token and a callback of its own: compliance deadlines (`UserCalendarConnection`,
into the main calendar) and Islestone's work items (`pm."CalendarConnection"`, into a
calendar "Islestone"). A person signed in twice for the same account. Google hands
out one grant for one app, so ending either connection by revoking it ended the
other, and Google sign-in with it.

## Design

| | Holds |
|---|---|
| `UserCalendarConnection` | The token, the calendar "Inflect", whether deadlines go there (`deadlinesEnabled`), which modules feed it (`moduleFeeds`) |
| `UserCalendarEventMapping` | One pushed deadline, and the calendar it is in (`NULL`: the main calendar, before this) |
| `pm."CalendarConnection"` | Islestone's feed: its switch, its cursor, and the connection it uses (`credentialId`) |

- **A module joins and leaves, and never holds the token.** The functions it may call
  are in `usecases/module-calendar.ts`; ESLint's module boundary allows no other. It
  opens the connection for a run, and Platform refreshes and stores the token.
- **Two runs may hold one token.** Microsoft retires a refresh token when it is used. A
  run reads the stored pair before it refreshes, and again when it is refused: only a
  refusal of the pair that is stored now means that access is gone.
- **A connection with nothing left in it ends**: the last one out deletes the
  calendar, if it is empty, and then the token; the row stays and says why. What a
  person put into the calendar keeps it. A module's feed that is the last one is
  marked as a disconnect, so the token goes within seven days either way.
- **A run and a teardown of the same feed may overlap.** A run records an event only
  while it holds the feed's row as on, so the teardown sees every record there will
  be. The write that was under way finds its record gone and removes its own event.
- **States are derived.** A feed stores only that it is on or being taken out. That
  access was withdrawn, or that the calendar is gone, is read from the connection,
  so the two cannot disagree.
- **Google's revoke endpoint is not called.** It ends the grant of the whole app.

## Moving over

Only the deadlines have to move: `PM_CALENDAR_SYNC` was closed in every deployment, so
the module had no connection. The migration only adds, and refuses a feed that is on
without a connection.

A recorded event without a calendar id is in the main calendar. The first run takes
those out there. One that cannot be removed holds up only its own deadline, which is
not written a second time; it is tried again every night. An Outlook connection then goes on in "Inflect". A Google token given
for `calendar.events` cannot make a calendar, so that connection ends, and the panel
says that deadlines have a calendar of their own now and asks to connect again.

The module's token columns stay, unwritten, until a later release drops them, so that
the release before this one can still run beside it. That one writes to the main
calendar, which the new Google permission does not cover: it would read Google's
refusal as access withdrawn and end the connection. So nobody should connect Google
between this release and a return to the one before it; whoever did connects again.

## What the vendors do

- Graph keeps a `transactionId` for the whole mailbox and does not say how long
  (undocumented; `docs/runbooks/calendar-vendor-verification.md`, scenario c). An id
  that named only the deadline would be refused, or answered with the old event, when
  that deadline moves calendar. `clientEventIdIn` puts the calendar into it. A
  duplicate that is not found again is made under a derived id, three times at most.
- A deleted calendar answers 404. The nightly run asks for the calendar itself before it
  writes: on a night without a change nothing else would find out.
- Google may answer a listing with a page that holds no event and names a next one. A
  calendar is deleted only after the last page was empty.
- Outlook refuses a second calendar with a name the mailbox has. The next one is
  "Inflect 2"; which calendar is whose, the recorded id says, never the name.

## Files

| File | Role |
|---|---|
| `src/app-layer/usecases/calendar-connection-session.ts`, `user-calendar-connection.ts` | The connection: its tokens, its calendar, joining, ending |
| `src/app-layer/integrations/providers/calendar/own-calendar.ts` | Make, find and delete the calendar "Inflect" |
| `src/app-layer/usecases/calendar-push-person.ts` | The deadlines on it, and a disconnect |
| `src/app-layer/usecases/module-calendar.ts` | The door for modules |
| `src/app-layer/usecases/pm/calendar-*.ts`, `src/lib/modules/calendar-feeds.ts` | Islestone's feed on it |
| `prisma/migrations/20270308110000_one_calendar_connection/` | The move |
