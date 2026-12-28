# Google OAuth verification for the calendar

> **DRAFTS FOR THE OWNER.** The scope justification, the privacy-policy section
> and the video shot list below are drafts written from what the code does
> today. Edit them, then submit them yourself. Google's form fields and their
> wording change; check every item here against the Google Cloud console at the
> time you submit. This page was written without access to that console.

The calendar connection asks Google for one scope, `https://www.googleapis.com/auth/calendar.app.created`
(`GOOGLE_CALENDAR_SCOPES` in `src/app-layer/integrations/providers/calendar/token.ts`):
to make calendars and to manage the events in the calendars it made, and no
other. Google's documentation of the scopes does not say how it classes this one;
the console does, under **Data access**, once the scope is added there. If it is
listed as sensitive, people who connect see Google's "unverified app" screen
until the app passes verification for it, and the OAuth client is limited to 100
external users. If it is not, the consent screen's own (brand) verification is
all there is to do, and the justification and the video below are not asked for.
This is item 6 of #5957.

## Owner decisions

- **The scope is `calendar.app.created`** (decision 856, December 2026). It takes
  the place of the decision of 25 November for `calendar.events`, made so that
  nobody already connected had to reconnect. Now everything Inflect writes goes
  into a calendar of its own, so the narrower permission is enough, and a person
  who had connected before connects once more: until then the panel says so, and
  the nightly run has taken the old events out of their first calendar. **A
  verification request already sent for `calendar.events` has to be changed to
  this scope**, and the old one removed under Data access.

The others are of 25 November 2026:

- **The OAuth client is still in Testing, and that is the first thing to
  change.** In Testing, Google's refresh tokens expire after seven days, so
  every Google calendar connection stops within a week of being made, and the
  panel shows it as stopped. Set the publishing status to **In production**
  before anyone relies on the push. Until verification passes, people still
  see the "unverified app" screen and the client stays capped at 100 users,
  but connections stop expiring.
- **The public home page and privacy policy are pages of the app**:
  `<your app URL>/about` and `<your app URL>/privacy`, public without signing
  in, in English and Bulgarian. The policy covers the whole product and
  carries the calendar section and Google's Limited Use statement.

The OAuth client is the deployment's `GOOGLE_CLIENT_ID`. It also serves
**Sign in with Google**, whose scopes (`openid email profile`, `src/auth.ts`)
are not sensitive.

## What Google asks for

Each item is on the OAuth consent screen (Google Auth Platform: Branding,
Audience, Data access) or in the verification request. Check the current names
in the console.

| Item | What to have ready |
| --- | --- |
| Publishing status | **In production**, user type **External**. While the app is in Testing, Google issues refresh tokens that expire after seven days, so every connection would stop each week (the panel shows it as stopped) |
| App name, logo, support email | As people see them on the consent screen. A logo is reviewed too |
| Application home page | `<your app URL>/about` |
| Privacy policy link | `<your app URL>/privacy` |
| Terms of service link | Optional |
| Authorized domains | Your domain, verified in Google Search Console by an owner of the Google Cloud project |
| Redirect URIs (on the OAuth client) | `<your app URL>/api/integrations/calendar/callback` (the calendar, `CALENDAR_CALLBACK_PATH`) and `<your app URL>/api/auth/callback/google` (sign-in) |
| Scopes (Data access) | `.../auth/calendar.app.created` only, never `.../auth/calendar.events` or the broader `.../auth/calendar`. Sign-in's `openid`, `email`, `profile` |
| Scope justification | The draft below |
| Demo video | An unlisted YouTube video; the shot list below |
| Contact email | Where Google's reviewers write; answer them from it |

**Before you submit: verify the app's domain.** Both pages are served by the
app itself, so the domain Google is told about is the app's own production
domain. An owner of the Google Cloud project verifies it in Google Search
Console and adds it under Authorized domains. Read both pages on the production
domain, signed out, before starting the request; the policy's text is
`external.privacyPolicy` in `messages/en.json` and `messages/bg.json`.

After verification, a customer's **Google Workspace administrator** may still
have to allow the app: Admin console → **Security** → **Access and data
control** → **API controls** → **Manage third-party app access**, find the app
by its client ID, and mark it **Trusted** (or Limited). Tell customers so.

## DRAFT — scope justification (`calendar.app.created`)

> Inflect is a compliance and project management application. A person can choose
> to copy the dates they are responsible for — compliance tasks assigned to them,
> reviews and renewals of items they own, and their open work items in its
> project management part — into their own Google account, so those dates appear
> next to the rest of their work.
>
> Inflect uses `calendar.app.created` to make one calendar, named "Inflect", in
> the person's account, and to create, update and delete the events it adds
> there. It cannot see or change any other calendar of theirs, and it does not
> use the person's calendar data for anything else. It reads one thing back: if
> the person moves the event of one of their work items to another day, that day
> becomes the item's due date. Each event is an all-day event on its date,
> marked private and shown as free, with no attendees and no location, and
> carries a title, a one-line description of the item and a link back to it in
> Inflect. Once a night Inflect updates the events whose deadline changed and
> removes those that no longer apply: the item was finished, the deadline
> passed, or the person may no longer see the item. When the person disconnects,
> Inflect deletes every event it added, deletes the calendar it made unless the
> person has put events of their own in it, and destroys its tokens.
>
> Inflect requests `calendar.app.created` and no broader scope, because it needs
> no calendar but the one it makes.

There is no narrower scope that can write an event.

Facts it rests on, for a reviewer's follow-up questions:

- Of calendars, Inflect asks (`own-calendar.ts`): to make one (`POST …/calendars`),
  whether it is still there (`GET …/calendars/{id}`), whether anything is left in
  it (one event listed) and to delete it (`DELETE …/calendars/{id}`).
- Of events, the writers (`google-writer.ts`, and the project management part's
  `pm-calendar/writer.ts`) create in that calendar (`POST …/calendars/{id}/events`),
  update their own by id (`PATCH`) and delete their own by id (`DELETE`). The
  project management part also lists that calendar's events, to see which of its
  own were moved or deleted (`pm-calendar/reader.ts`); it keeps an event's day
  and version, and nothing of an event it did not make.
- What is pushed is the person's own open deadlines over the next 90 days
  (`docs/calendar-push-design.md`, "What is pushed") and, where the workspace uses
  the project management part and allows it, their open work items and those
  projects' milestones (`docs/pm/calendar-sync.md`, "The push").
- Events: `visibility: private`, `transparency: transparent`, the calendar's
  default reminders, a private extended property holding a hashed id that
  marks the event as Inflect's.
- On disconnect the tokens are destroyed in Inflect. They are not revoked at
  Google, because the same OAuth client signs people in, and revoking one token
  may end that too. The person can remove Inflect's access in their Google
  account at any time.

## Privacy policy: calendar data

The calendar section is published in the app's privacy policy
(`<your app URL>/privacy`, section "Google and Microsoft accounts"), with
Google's Limited Use statement word for word. Its text is
`external.privacyPolicy.sections.google` in `messages/en.json` and
`messages/bg.json`; `tests/rendered/public-legal-pages.test.tsx` renders it.
Keep it consistent with `docs/sub-processors.md` (the `calendar` row) and
`docs/data-retention.md` (`UserCalendarConnection`, `UserCalendarEventMapping`)
whenever the calendar push changes.

## DRAFT — demo video shot list

Google asks to see the consent flow and every use of the scope. Record in
English, in one browser window, with the address bar visible. A nightly update
sits between the connect and the events, so the video is cut; say so in a title
card at the cut. Use a test workspace and a test Google account.

| # | Screen | Show |
| --- | --- | --- |
| 1 | Your public home page | The app name, what it does, the privacy policy link |
| 2 | Inflect, signed in: a task's page | A task assigned to you with a **Due Date**: the deadline that is copied |
| 3 | **Schedule** (the calendar page) | The header button **Sync to my calendar** |
| 4 | The panel **Your calendar** | Its points: only your own deadlines, private and shown as free, in the workspace's language, removed when you disconnect; "Google asks you to agree for yourself when you connect." |
| 5 | Click **Connect Google Calendar** → Google's consent screen | The app name, and the address bar showing the `client_id` and the `calendar.app.created` scope. Pause on the permission line |
| 6 | Back in Inflect | "Your calendar is connected. Your deadlines are added at the next nightly update." |
| 7 | Title card | "After the nightly update" |
| 8 | Google Calendar | The calendar **Inflect** in the list on the left, and the all-day event on the due date in it. Open it: title, description, the link to Inflect; visibility private, shown as free |
| 9 | Click the link in the event | It opens the task in Inflect |
| 10 | Inflect: mark the task done; title card "after the nightly update"; Google Calendar | The event is gone: finished deadlines are removed |
| 11 | Inflect: **Sync to my calendar** → **Disconnect** → the dialog → **Remove calendar connection** | "Google Calendar is disconnected. The events Inflect added were removed." |
| 12 | Google Calendar | The calendar Inflect and its events are gone; the person's own calendars are as they were |
