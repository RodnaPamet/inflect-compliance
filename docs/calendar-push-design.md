# Calendar push — design

> **Status: living design** — the connection (connect, callback, token
> storage, admin consent routes), the writer (step 2: the nightly push of a
> person's own deadlines, and disconnect), the Microsoft admin consent page
> (step 3) and the Connect control on `/calendar` (step 4) are built. Epic
> #5937 tracked the steps, one pull request each. The `Current state` section
> is true today; the `Roadmap` section holds the open items of steps 2 and 3.

What this feature is for: a person connects their own Google or Microsoft
calendar, and the compliance deadlines they are responsible for appear in it,
kept current, and removed when they stop applying or the person disconnects.
The connection is one for the whole product (owner decisions 825 and 856): a
module's own calendar entries, today Islestone's work items, are a feed on it
(see "One connection, and the calendar Inflect makes").

Companion documents: [`calendar-surface-do-not-touch.md`](calendar-surface-do-not-touch.md)
(the parts of the calendar that are already right and must not be "fixed"),
[`sub-processors.md`](sub-processors.md) (the `calendar` row, which says what
the writer sends), and
[`data-retention.md`](data-retention.md) (`UserCalendarConnection`,
`UserCalendarEventMapping`).

## The consent model (decided)

**Owner decision 2026-11-25, confirming #1999.** It is not an open choice, and
steps 2 and 3 are planned on it.

| Provider | Who consents | What each person does |
| --- | --- | --- |
| Microsoft (Graph) | A workspace admin, ONCE, for the whole Entra organisation, through `/adminconsent` (a delegated `AllPrincipals` pre-grant) | Signs in to Microsoft and receives their OWN delegated token; no consent prompt |
| Google | Each person, for themselves | Signs in and consents on Google's screen |

The model was chosen in PR #1999 (commit `69ffed127`, "OAuth token lifecycle —
per-user for Google, admin-consented for Microsoft") and the tenant-wide
consent record and the four OAuth routes were added in PR #2000 (commit
`97420704a`). The fact it rests on: admin consent for a DELEGATED permission
removes the person's consent PROMPT, not the FLOW. Every person still signs in
and every token is that person's own; nothing is done on anybody's behalf
without them signing in.

Alternatives, recorded only as context:

- **Per-person consent for Microsoft too.** Works wherever the customer's
  directory lets users consent to `Calendars.ReadWrite`. Many enterprise
  directories disable user consent, and there every person would hit "Need
  admin approval" with no route forward from inside Inflect.
- **Application permissions (`Calendars.ReadWrite` as an app role).** One
  grant writes to EVERY mailbox in the directory without anybody signing in.
  Far wider than the feature needs, and an admin would rightly refuse it.

Points about the chosen model that steps 2 and 3 must handle (none of them
argues for a different model):

1. **Inflect's record of the grant is a memory, not a fact.** `TenantCalendarConsent`
   records that the admin-consent callback said `admin_consent=True`. An admin
   who later removes the grant in the Entra portal is not seen; each person's
   next sign-in then fails at Microsoft. Since step 3 the person's callback
   maps Entra's missing-consent answer to its own outcome, `consent_required`
   (see "Callback"), so the Connect control can say "ask your administrator to
   authorise again" instead of "something went wrong". The mapping is from
   Microsoft's documented codes and is not yet verified against a real
   directory (Roadmap, "Step 3 — open items").
2. **The registration must be multi-tenant.** Admin consent in a customer's
   directory needs the app registration (`MICROSOFT_CLIENT_ID`) to accept
   other directories, and the user flow is sent to the authority recorded at
   consent (`TenantCalendarConsent.externalTenantId`). A single-tenant
   registration would make the consent page fail for every customer but one.
   How the production registration is set is checked by section 0 of
   [`runbooks/calendar-vendor-verification.md`](runbooks/calendar-vendor-verification.md).
3. **`/adminconsent` grants everything the registration declares.** The
   calendar shares its app registration with Microsoft sign-in, so the grant
   covers sign-in's permissions too (among them `GroupMember.Read.All`, which
   sign-in requests for Entra's group overage and which needs an
   administrator's consent anyway), and
   Microsoft documents that re-running it MAY revoke other tenant-wide grants
   for the same app. The consent card says so beside the button.
4. **The admin-consent callback had the defects the user callback had before
   step 1**: an unsigned `cal_admin_state` cookie scoped to `/`, a redirect
   built from `url.origin`, and a thrown error that left the admin on a JSON
   body. Step 3 fixed them the same way (see "Admin consent (Microsoft)").

**Google** needs its OAuth app verified for the scope it asks,
`calendar.app.created` (since owner decision 856; `calendar.events` before):
a verified domain and privacy policy, a scope justification and a
demonstration video. Until verified, people see the "unverified app" screen
and the app is capped at 100 external users. A customer's Google Workspace
admin may also have to mark the app trusted in their API controls. The drafts
for the request are in
[`runbooks/google-calendar-oauth-verification.md`](runbooks/google-calendar-oauth-verification.md).

## Current state (true today)

### One connection, and the calendar Inflect makes

A person has one connection per workspace and provider, for the whole product
(owner decisions 825 and 856): `UserCalendarConnection` holds the one consent,
the one token and the one calendar.

- **The calendar "Inflect".** The first connection makes a calendar of that
  name in the person's account (`own-calendar.ts`), and everything Inflect
  writes goes into it. So Google is asked for `calendar.app.created` alone: the
  calendars this app made, and no other. Microsoft has no such permission; it
  is asked for `Calendars.ReadWrite` as before, and the calendar is a place
  there, not a boundary. The person may rename or hide it: it is found by its
  id (`externalCalendarId`). It is deleted only when nothing is left in it,
  because a person may write events of their own into it.
- **What uses it.** The deadlines (`deadlinesEnabled`), pushed by the nightly
  run below, and the modules' feeds (`moduleFeeds`, by the key each has in
  `src/lib/modules/calendar-feeds.ts`). A feed is the module's: which events,
  who may have them, when they are pushed. Platform asks it four things through
  the hook its module declares: whether the person may turn it on, to turn it
  on, to stop, and which page to go back to. A module reaches the connection
  through one door, `usecases/module-calendar.ts`.
- **Two jobs, one token.** The nightly run and a module's run may use the
  connection at the same time, and Microsoft replaces the refresh token at each
  refresh. A run therefore asks the database for a newer pair before it
  refreshes, and once more when its refresh is refused; only a refusal of the
  pair stored now ends the connection (`calendar-connection-session.ts`).
- **It ends with its last use.** Whatever stops using it (the deadlines turned
  off, a feed taken out, a disconnect) asks `endConnectionIfUnused`: with no
  use and no recorded event left, the empty calendar is deleted, then the token.
  An ended connection forgets its calendar, so a later one never writes into
  a calendar that holds events nobody records any more.
- **The person deleted the calendar.** The provider answers that it is gone; the
  connection stays, `calendarRemovedAt` is set, nothing is pushed, and the
  Connect control offers to make it again.
- **Google's revocation endpoint is not called.** Sign-in and the calendar share
  one app registration, and revoking a token may withdraw the person's whole
  grant, their other workspaces' connections included. The token is destroyed
  here; the person may remove Inflect's access in their Google account.

**Moving out of the first calendar.** Before decision 856 the push wrote into
the person's primary (Google) or default (Outlook) calendar. Such an event's
record has no `externalCalendarId`. The nightly run removes those first. An
Outlook connection then goes on in a calendar of its own. A Google one was
granted another permission, so it ends as `MOVED` once they are gone, and the
control asks the person to connect again.

### Connect

`POST /api/t/:slug/calendar/connect?provider=google-calendar|outlook-calendar`,
gated by `CALENDAR_BASELINE_PERMISSIONS` (the person must be able to see at
least one calendar source). For Microsoft it refuses with 403 unless the
workspace's admin consent is recorded, and sends the person to the directory
the consent was granted in.

It returns `{ authorizeUrl }`, and sets the sealed flow cookie
(`oauth-flow.ts`, the SSO flow cookie's pattern):

- `inflect_cal_flow`, HttpOnly, SameSite=Lax, Secure in production, scoped to
  `/api/integrations/calendar/callback` only, ten minutes;
- its body names a random flow id (sent to the provider as `state`), the
  workspace slug, the provider, the member who started it, the module's feed
  they connect for (none for the deadlines) and the PKCE verifier, and is
  HMAC-signed with a key derived from `AUTH_SECRET` (its own HKDF label, so an
  SSO flow never verifies as a calendar flow).

A module starts the same flow for its feed from a route of its own
(`usecases/calendar-connect-start.ts`), and it returns to the same address.

Both providers get an S256 PKCE challenge (`createPkcePair`, `token.ts`); the
verifier is never in a URL or a response body.

### Callback

`GET /api/integrations/calendar/callback` ends in a redirect on every path, to
`/t/<slug>/calendar?calendar=<outcome>` (or `/tenants`, the workspace picker,
when no signed flow names a workspace — an unsigned cookie's slug is never
trusted); a flow started for a module's feed returns to the page that module
names, with the same outcomes. The origin is `resolvePublicOrigin`, the same one
the connect route built `redirect_uri` from. The flow cookie is spent whatever
happens.

The calendar comes before the connection: with the new token the callback looks
for the calendar it had, or makes one, and stores nothing when that fails. A
permission the person left unticked on Google's screen therefore shows while
they are still there, as `connect_failed`.

| Outcome | When |
| --- | --- |
| `connected` | The token was exchanged and stored |
| `flow_invalid` | Flow cookie absent, forged, expired, for another `state`, carrying no usable verifier, or started by a different member than the session |
| `connect_declined` | The provider answered `error=access_denied` (for Microsoft, unless its AADSTS number says the organisation has not consented) |
| `provider_error` | Any other provider error, or neither a code nor an error |
| `consent_withdrawn` | Microsoft: the admin consent was withdrawn between connect and callback |
| `consent_required` | Microsoft: Entra answered that the organisation has not consented — on the redirect, `error=consent_required` or an `error_description` starting `AADSTS65001` or `AADSTS90094`; or at the code exchange, a refusal carrying either number (#5957) |
| `no_refresh_token` | The exchange issued no refresh token |
| `feed_refused` | The flow was for a module's feed, and the workspace or the person may no longer have it |
| `connect_failed` | No tenant context (signed out, not a member), or the exchange, the calendar or the save failed |

The set is `CALENDAR_CONNECT_OUTCOMES` in `usecases/user-calendar-connection.ts`.
Nothing the provider sent is reflected: not its error code, not its
`error_description`. A refused exchange's body is read for its codes only
(`CalendarCodeExchangeError` in `token.ts`): the OAuth `error`, and the
`AADSTS` number at the start of `error_description` or, failing that, the
first of Entra's numeric `error_codes`.

Failures after the tenant context resolves are audited as
`CALENDAR_CONNECT_FAILED` (outcome, provider, and the provider's error code
when it is OAuth-shaped) and a stored connection as `CALENDAR_CONNECTED`
(provider, scope count). Neither row nor any log line carries the code, a
token, the verifier or a provider description.

### Token storage

`UserCalendarConnection.tokenEncrypted` holds `{ accessToken, refreshToken,
expiresAt }` as one JSON string, and is in the Epic B manifest
(`ENCRYPTED_FIELDS`): the encryption extension seals it under the workspace's
DEK (`v2:`), and both rotation sweeps cover it — `jobs/key-rotation.ts`
(`v1:` values, master-KEK rotation) and `jobs/tenant-dek-rotation.ts` (`v2:`
values, a workspace's DEK rotation).

Before #5937 the usecase sealed it with `encryptField` (the global KEK, `v1:`)
and the model was outside the manifest, so neither sweep touched it. Rows from
then are still `v1:` and still read, because the extension dispatches per value
on the envelope prefix. Each moves to `v2:` on its next write: a reconnect, or
the writer's first token refresh — access tokens live an hour, so the first push
run refreshes every live connection. No backfill was written:
until a row moves it stays covered by the master-KEK sweep, and the population
is small (no control in the product started a connection before step 4).

Reading a token needs the workspace's DEK to resolve: a request context
(`runInTenantContext`), or a job context with a NON-bypass source
(`runInTenantJobContext`). Under a bypass source the extension hands back the
ciphertext, and reading the connection refuses it rather than parse it.

Revoking keeps the row and writes the token as `''`.

### Admin consent (Microsoft)

`POST|GET|DELETE /api/t/:slug/admin/calendar/consent` (`admin.manage`) start,
read and withdraw the workspace's grant; Entra returns to
`/api/integrations/calendar/admin-callback`. The consent card on Admin →
Integrations calls them.

**Start.** `POST` refuses with 409 (`MICROSOFT_CLIENT_NOT_CONFIGURED`) when the
deployment has no Microsoft app registration (`microsoftCalendarClientConfigured`
in `token.ts`: an empty value, or an example file's placeholder, `REPLACE_ME…`
or `your-…`), rather than send the admin to a page that fails at Microsoft.
Otherwise it returns `{ consentUrl }` and sets the sealed flow cookie
(`admin-consent-flow.ts`, the personal flow's pattern):

- `inflect_cal_admin_flow`, HttpOnly, SameSite=Lax, Secure in production,
  scoped to `/api/integrations/calendar/admin-callback` only, ten minutes;
- its body names a random flow id (sent to Entra as `state`), the workspace
  slug and the administrator who started it, and is HMAC-signed with a key
  derived from `AUTH_SECRET` under its own HKDF label — distinct from the
  personal connect flow's and SSO's, so neither verifies as the other.

No PKCE: `/adminconsent` returns no authorization code. The pre-step-3 cookie
`cal_admin_state` (at `/`) is cleared by the start and by every callback.

**Callback.** Every path ends in a redirect to
`/t/<slug>/admin/integrations?calendar=<outcome>` (or `/tenants` when no signed
flow names a workspace), on `resolvePublicOrigin`, and spends the flow cookie.
The session must be the administrator who started the flow and must still hold
`admin.manage`; the callback asks the key again with `assertPermission`, so a
refusal writes the same `AUTHZ_DENIED` row the route gate would.

| Outcome | When |
| --- | --- |
| `consent_granted` | Entra answered `admin_consent=True`, and the grant is recorded with the directory Entra named |
| `consent_declined` | `error=access_denied` or `permission_denied` (the `/adminconsent` endpoint's documented failure), `AADSTS65004`, `AADSTS65001` or `consent_required` |
| `not_directory_admin` | `AADSTS90094`: the account that signed in cannot grant organisation-wide consent |
| `app_not_in_directory` | `AADSTS700016`, `unauthorized_client` or `invalid_client`: the registration is not available to that directory (point 2) |
| `provider_error` | Any other error, no `admin_consent=True`, or a `tenant` that is not a directory GUID |
| `flow_invalid` | Flow cookie absent, forged, expired, for another `state`, or started by a different member than the session |
| `not_permitted` | The session no longer holds `admin.manage` |
| `consent_failed` | No workspace context (signed out, not a member), or the grant could not be recorded |

The set is `CALENDAR_ADMIN_CONSENT_OUTCOMES` in
`src/lib/calendar-admin-consent-outcomes.ts`, read by the callback and the card
alike. Entra's answer is read by `readEntraError` (`entra-errors.ts`) from its
OAuth `error` code and the `AADSTS<digits>` number at the START of
`error_description`, and from nothing else in the description; neither the
description nor anything else Entra sent is reflected, logged or audited. A
`tenant` is stored only as the GUID Entra sends, because later authorize URLs
go to it.

A grant is audited `CALENDAR_ADMIN_CONSENT_GRANTED` and a withdrawal
`CALENDAR_ADMIN_CONSENT_REVOKED`, as before. A failure after the workspace
context resolves is audited `CALENDAR_ADMIN_CONSENT_FAILED` (category `access`,
the outcome, Entra's OAuth code and AADSTS number when code-shaped).

**The card.** `CalendarConsentCard` on Admin → Integrations, for holders of
`admin.manage` (the routes' only gate, so the card asks
`useOffersAdminApiWrite({ key: 'admin.manage' })` and nothing more):

- the status — authorised, not authorised, or revoked — and, once granted,
  when, by whom (the member's name, else their email) and in which directory;
- **Authorise for your organisation** (**Authorise again** while granted: the
  remedy when a person's sign-in reports `consent_required`), which POSTs and
  follows `consentUrl`, with point 3 stated beside it in plain words;
- **Revoke authorisation**, behind a danger-toned confirmation. Not an undo
  toast: revoking stops everybody's Outlook pushes and nothing in Inflect puts
  it back (re-authorising is another Microsoft sign-in by a directory
  administrator), which `docs/destructive-actions.md` lists as the case for a
  confirmation. The verb is the canonical `Revoke` (an authority is
  invalidated), not "Withdraw";
- when the deployment has no Microsoft client, a note saying so in place of
  the button (a grant recorded earlier can still be revoked);
- the callback's outcome, one message per outcome in `en` and `bg`, shown to
  every viewer (a callback can land somebody who has just lost the permission)
  and then removed from the URL.

A viewer without `admin.manage` sends no read and is offered no control.

### Push (step 2)

`calendar-push-dispatch` runs daily at 03:00 UTC and enqueues one
`calendar-push-tenant` per workspace with a live connection. That job visits
the workspace's live connections one person at a time
(`jobs/calendar-push.ts`), and for each:

1. reads the token with `runInTenantJobContext({ tenantId, source:
   'calendar-push' })` — the job's own, non-bypass source, so the workspace's
   DEK resolves — together with, for Microsoft, the directory the token was
   issued in (`TenantCalendarConsent.externalTenantId`, the authority a refresh
   must go to);
2. moves what an earlier push wrote into the person's first calendar, and makes
   the calendar "Inflect" when the connection has none yet;
3. builds the provider's writer over that calendar and runs `sweepUserCalendar`
   with a Prisma-backed `MappingStore` on `UserCalendarEventMapping` (`usecases/calendar-mapping-store.ts`, one short
   transaction per call, never held across a provider request);
4. stamps `lastPushedAt`.

Each person's run is wrapped in `runUserPushGuarded`, so one person's failure
never stops the next: a refused token revokes that connection (once, token
destroyed, row kept), a throttle stops that person's run for the night, and
anything else is counted `failed`. The orchestration is
`usecases/calendar-push-person.ts`.

#### What is pushed

- **Sources.** What `getComplianceCalendarEvents` returns for the person, under
  their live membership (`resolveMemberContext` via `generatePushableEvents`),
  from the start of the current UTC day over the next `PUSH_WINDOW_DAYS` (90).
  The calendar's per-source authorization (do-not-touch §1) is the only
  authority. The window starts at the start of the day, not at the job's
  03:00, because day deadlines are stored at UTC midnight: a window from `now`
  would delete a deadline from the person's calendar on the day it falls due.
  A deadline whose day has passed leaves the window and is removed on the next
  run.
- **Only what is still to do (owner decision 2026-11-25).** A deadline whose
  item is finished (`status: 'done'`) is not pushed, and one already pushed is
  removed at the next run. A person whose deadlines are all done still sees
  their sources: their set is empty, never `no-visible-sources`.
- **Only the person's own deadlines (owner decision 2026-11-25).** A deadline
  is pushed only when the person is its owner or assignee — the calendar
  page's "My deadlines" semantics, `ownerUserId === userId`. The aggregation
  applies it (`ownedBy`), after its per-source permission gate and before its
  total cap. `training` carries no owner (do-not-touch §6) and is never
  pushed. What leaves for Google or Microsoft is the person's own work and
  nobody else's.
- **Fields.** An all-day event on the deadline's date. Title: the deadline
  kind and the item's own title, composed as the calendar page composes it.
  Description: the item's detail line and an absolute link to it, built from
  `APP_URL` (no link line when that is unset — a relative link is useless in a
  calendar outside Inflect). No attendees, no location, shown as free
  (`transparency: transparent` / `showAs: free`), private
  (`visibility: private` / `sensitivity: private`), the calendar's default
  reminders. A private marker holds the event's client id
  (`extendedProperties.private.inflectEventId` on Google, a single-value
  extended property on Graph), so support can tell ours from the person's own.
  A duration source (an audit cycle) is pushed as one all-day event on its
  start date.
- **Language (owner decision 2026-11-25).** The product's own wording — the
  deadline kind ("Evidence review"), the link line ("Open in Inflect: …") — is
  written in the workspace's `Tenant.defaultLocale` from the
  `workspaceText.calendarPush` catalogue (`en`, `bg`), read once per workspace
  per run. The aggregation takes it as `locale`. A job sees no browser cookie,
  and the reader of the event is reading the workspace's record. The titles of
  the items themselves are the workspace's own text and go as written. The
  English wording is the calendar page's English, unchanged; a unit test holds
  the two catalogues equal for every event type in both languages. The detail
  line is data and is not translated (one source, a treatment plan, writes
  "`<strategy>` strategy" there).
- **Identity.** A mapping row is keyed on the event TYPE and the entity id, not
  the entity type: one row can carry two deadlines (a risk's review and target
  dates, a vendor's review and contract renewal), which keyed on the entity
  would share one calendar event and overwrite each other every night.

#### The writers

`CalendarWriter` is `insert({ clientEventId, event }) → { remoteEventId }`,
`patch({ remoteEventId, event }) → void | { remoteEventId }` and
`remove({ remoteEventId })` (`usecases/calendar-reconcile-sweep.ts`). The two
implementations are `integrations/providers/calendar/google-writer.ts` and
`graph-writer.ts`, over a shared seam (`calendar-http.ts`): every request goes
through `createResilientFetch` over the bounded fetch, so 401/403 become
`IntegrationAuthError` and an exhausted 429 `IntegrationRateLimitedError`, the
two errors the sweep treats as connection-level. A 401 is retried once with a
freshly refreshed token; a second 401 is the provider's real answer.

| | Google Calendar API v3 | Microsoft Graph v1.0 |
| --- | --- | --- |
| Calendar | `calendars/{id}`, the one Inflect made (`primary` for what an earlier push left there) | `/me/calendars/{id}`, the one Inflect made (the default calendar for what an earlier push left there) |
| Insert | `POST events` with `id = clientEventId` | `POST /me/calendars/{id}/events` with `transactionId = clientEventId`; every request sends `Prefer: IdType="ImmutableId"` |
| A retried insert | `409` → the id is taken: our content is written to it with `status: confirmed` (`remoteEventId = clientEventId`), which also un-cancels an event Inflect deleted earlier under that id | 2xx with an id → that id. `409`, or a `400` whose error code names a duplicate → found by our marker (`$filter` on the single-value extended property); not found → created under a derived id, at most three times, then a per-event failure. **Unverified against a real mailbox** — see the Roadmap |
| Update | `PATCH events/{id}` with `status: confirmed` (an event deleted by hand is kept by Google as `cancelled`) | `PATCH /me/events/{id}` |
| Update of a gone event | `404`/`410` → created again under `recreatedClientEventId(old id)`; the sweep records the new id | `404` → the same |
| Delete | `DELETE events/{id}`; `404`/`410` is done | `DELETE /me/events/{id}`; `404`/`410` is done |
| Throttle | `429`, and `403` with reason `rateLimitExceeded` / `userRateLimitExceeded` / `quotaExceeded`, which the writer hands the resilient layer as a 429 so a busy morning is not read as a lost credential | `429` with `Retry-After` |

#### Idempotency and reconciliation

`UserCalendarEventMapping` is the record of every pushed event; the
deterministic `clientEventId` makes a retried create a no-op; `contentHash`
detects a change without reading the remote; a failed remote delete keeps the
row in `PENDING_DELETE` for the next run; a person who may see nothing any more
(`refused` / `no-visible-sources`) has everything removed. An event the person
edited by hand is overwritten on the next change to the deadline and otherwise
left alone; one they deleted by hand is re-created when the deadline changes.

A source that FAILED or hit its per-source cap, or a total cap that bit, may
not have been read in full, so the deletes it would imply are HELD for that run
(`held` on the generation, `holdDeletes` on the reconciler): an absent event
there may simply be unread, and deleting it tonight would re-create it
tomorrow. A permission the person LOST is never held — that source is omitted,
not failed, and its deletes are the revoke direction. The generation reads the
aggregation's `failedSources`; it read a field the response never carries
before step 2, so an outage could have been taken for a lost permission.

#### Rate limits

A person's writes are sequential, and people are visited sequentially. Each
run makes at most `PUSH_ACTIONS_PER_PERSON_PER_RUN` (50) provider calls per
person; removals go first, so the cap never holds a removal behind a backlog of
new deadlines, and new deadlines go nearest first. A first push of a long
backlog spreads over several nights. Inside one call the resilient layer makes
at most two attempts and absorbs a `Retry-After` of at most five seconds; a
longer one ends that person's run as throttled, and the next run resumes from
the mapping table.

#### Token expiry and revocation

`resolveCalendarAccessToken` refreshes inside a 60-second skew and persists a
rotated token BEFORE using it (Microsoft invalidates the old refresh token);
that write is also what moves a pre-#5937 `v1:` row onto the workspace key. A
refusal (`400 invalid_grant`, or `401` after a fresh refresh) is
`IntegrationAuthError`; `calendar-consent-health.ts` marks the connection
revoked once, destroys the token and stops scheduling it. Events already pushed
stay in the calendar while there is no token to reach them; the mapping rows
are kept, each with the calendar it is in, so a reconnect with the same account
resumes and the next run patches or removes them by their stored ids.

The push stops at once when the workspace's Microsoft organisation consent is
withdrawn in Inflect, or was never recorded (owner decision 2026-11-25): the
person's run sends nothing and reports `consent-withdrawn`, and the connection
and its token are kept, so a re-grant resumes it. It does not wait for
Microsoft to refuse the next refresh. A disconnect is not held: its removals
take the person's own events out of their calendar, at their request. A
module's feed on the connection is held and resumed the same way.

### Disconnect

`DELETE /calendar/connections?provider=…` (`disconnectCalendar`) ends the whole
connection. It tells every module's feed on it to take its events out, removes
the pushed deadlines FIRST — up to `DISCONNECT_INLINE_REMOVALS` (25) in the
request — then deletes the calendar if nothing else is in it, and destroys the
token only when all of that is done. The answer is then `204`. Neither provider
is asked to revoke anything (see "One connection").

When some removals fail or are left over, or the provider throttles, the
connection is marked as disconnecting (`UserCalendarConnection.disconnectRequestedAt`)
and KEEPS its token; the answer is `202` with `{ status: 'disconnecting',
removed, remaining }`. The nightly run retries only the removals for it (no
generation), and the connection ends when they and the modules' own are done, or
after `DISCONNECT_RETRY_DAYS` (7) from the first request, whichever is first. What could not be removed stays
recorded in the mapping table, and `GET /calendar/connections` reports how
many per provider (`undeletedEventCount`); the Connect control (step 4) tells
the person. A token refused during a disconnect can remove nothing, so the
connection ends at once and the events stay recorded. A reconnect clears the
disconnecting state. Every disconnect is audited `CALENDAR_DISCONNECTED`
(provider, outcome, counts — never a token, an event id or a title).

To change what goes into the calendar without ending the connection or signing
in again, `POST /calendar/connections?provider=…` takes `{ change }`:
`deadlines_on` (the person connected for a module's feed and wants their
deadlines there too), `deadlines_off` (they go out, what a module put there
stays, and with nothing else on it the connection ends) or `recreate` (make the
calendar the person deleted again). Audited `CALENDAR_CONNECTION_CHANGED`.

### The Connect control (step 4)

The calendar page's header carries **Sync to my calendar**
(`_components/connect/CalendarConnectAction.tsx`), an `OverflowAction` inside
the header's `PageActions`: a button from `md` up, an item of the "⋯" menu on a
phone. It opens a panel (`CalendarConnectPanel.tsx`, loaded with `next/dynamic`
on first open, so nothing behind the button is in the page's First Load JS)
that says what is copied — the person's own open deadlines, private, shown as
free, in the workspace's language, removed on disconnect — and each provider's
consent model, then lists the two providers.

**What the server answers, and the page only words.** The panel reads
`GET /calendar/connections` when it opens. Besides `connections`, the read
returns:

- `providers`: per provider, `connectable` and a `refusal` from
  `CALENDAR_CONNECT_REFUSALS` (`usecases/calendar-connectability.ts`):
  `NOT_CONFIGURED` (this deployment has no OAuth client for the provider —
  blank, or still an `.env` template's `your-…` / `REPLACE_ME…` placeholder;
  asked first), `ADMIN_CONSENT_NOT_GRANTED` and `ADMIN_CONSENT_WITHDRAWN`
  (Microsoft, no organisation consent recorded in force).
  `POST /calendar/connect` refuses with the SAME rule
  (`assertCalendarConnectable`): `NOT_CONFIGURED` is a 409, a consent refusal a
  403, each with the code in `details.reason`, so the page never offers a
  button the route refuses.
- `state` on each connection: `CONNECTED`, `CALENDAR_REMOVED` (live, but the
  person deleted the calendar), `DISCONNECTING`, `DISCONNECTED` (the person
  disconnected it), `STOPPED` (the provider refused the token) or `MOVED` (it
  has to be made again, for a calendar of its own). Only the stored revocation
  reason tells the last three apart, so the server decides
  (`calendarConnectionStateOf`) and the page never matches the reason's text.
- `deadlinesEnabled` and `moduleFeeds` on each connection, so the panel can say
  whose events are in the calendar.

**Per provider.**

| State | Shows | Action |
| --- | --- | --- |
| Not connected / `DISCONNECTED` | the provider's consent model; for a disconnect that left events behind, how many | Connect — or, when not connectable, the refusal and no button |
| `CONNECTED` | connected since, last updated (or "at the next nightly update"); for Outlook whose organisation consent is gone, that it is not updated meanwhile; with a module's feed on it, that those events are there too, or that the deadlines are not | Disconnect; with a feed on it, also Add or Remove my deadlines |
| `CALENDAR_REMOVED` | that the person deleted the calendar and nothing is added | Make the calendar again; Disconnect |
| `DISCONNECTING` | how many pushed events are still being removed | none |
| `STOPPED` | that the provider stopped accepting updates, and what is left behind | Reconnect — or the refusal |
| `MOVED` | that Inflect now keeps a calendar of its own and asks for that one only | Reconnect — or the refusal |

Connect POSTs and hands the browser to `authorizeUrl`. A refusal the POST
answers is shown in place of the button and the read is refreshed (the consent
may have been withdrawn since the panel read it). Disconnect is `DELETE` behind
a `ConfirmDialog` (`tone="danger"`, `Remove calendar connection`) that says it
deletes the events Inflect added; a 204 says they are gone, a 202 says how many
remain and the row shows `DISCONNECTING`. It is a confirm, not the undo toast:
`docs/destructive-actions.md` excludes actions with effects outside Inflect,
and an Undo could not restore events deleted from the person's calendar or a
token already destroyed.

**The result message.** `CalendarConnectOutcome` reads `?calendar=<outcome>`,
words it (one `calendarConnect.outcome.*` message per
`CALENDAR_CONNECT_OUTCOMES` value, `en` and `bg`), keeps it in state, and
removes the parameter with one `router.replace` that keeps every other
parameter. A value outside the set is removed and says nothing. The control
also words `consent_required` (Microsoft answered that the organisation's grant
is missing), which step 3 adds to the callback's set. The maps in
`connect-copy.ts` are `Record`s over the server's types, so a value the server
adds fails `tsc` until it is worded.

### Vendor observations (#5957)

Every vendor answer an open item below depends on writes one log line,
`calendar.vendor_observation` (`integrations/providers/calendar/vendor-observation.ts`),
through a child logger with no bindings, so it carries no request id, tenant or
user. Its fields are exactly `provider`, `operation` (a closed list:
`graph.insert`, `graph.insert_existing`, `graph.insert_duplicate`,
`graph.duplicate_found`, `graph.duplicate_not_found`, `graph.patch`,
`google.insert`, `entra.admin_consent_error`, `entra.personal_consent_error`,
`entra.exchange_error`), `status` (the HTTP status, or null for a redirect),
`code` (a machine code or `AADSTS` number, dropped unless code-shaped) and, on
an insert, `dateShape` (`same_date`, `shifted_back`, `shifted_forward`,
`unreadable`: where the start date the provider echoed lands against the one
sent). A Graph create answered 2xx is `graph.insert_existing` when the event's
`createdDateTime` is more than five minutes before the answer's `Date` header:
Graph handed back an earlier event for a repeated `transactionId`. A delete
writes nothing.

The `VM check` workflow's `calendar-observations` check counts these lines in
the app's and the worker's logs over 72 hours, per provider, operation,
status, code and date shape, and prints nothing else of a line. The scenarios
that produce them, and which row answers which item, are in
[`runbooks/calendar-vendor-verification.md`](runbooks/calendar-vendor-verification.md).

## Roadmap (future direction)

Each open item below is observed by a scenario of
[`runbooks/calendar-vendor-verification.md`](runbooks/calendar-vendor-verification.md)
and read from the `calendar-observations` VM check; Google's app verification
has its drafts in
[`runbooks/google-calendar-oauth-verification.md`](runbooks/google-calendar-oauth-verification.md).
Issue #5957 tracks them.

### The calendar Inflect makes — open items

Built from both providers' documentation, not observed against a real account:

- **What Google answers under `calendar.app.created`** for a calendar the person
  deleted (`404` is assumed, as the API documents for a calendar that is not
  there) and for a connection made with another account of theirs.
- **Whether Outlook shows the new calendar at once**, or only after the person
  ticks it in the list.

Scenarios f and g of the vendor verification.

### Step 2 — open items

Step 2 shipped (see "Push" and "Disconnect" above). What it could not settle:

- **Graph's answer to a duplicate `transactionId` is unverified.** Microsoft's
  documentation says Graph de-duplicates a create on `transactionId` and does
  not say what the duplicate POST answers. The writer was built with no access
  to a real mailbox and handles every plausible shape (an id → taken; `409` or
  a duplicate-coded `400` → looked up by our marker, and when no live event
  carries it, created under a derived id at most three times; anything else →
  a per-event failure retried next run). Which shape Graph returns is to be recorded
  against a real mailbox (scenario c: a deadline finished and reopened repeats
  its `transactionId`; the crash form cannot be produced on purpose), and the
  writer narrowed to it. Graph may know a `transactionId` in the whole mailbox,
  so the id sent names the calendar too: an event that moves out of the first
  calendar, or into one made anew, is not a repeat.
- **Graph all-day events in UTC are unverified.** Events are created with
  `isAllDay` and midnight-to-midnight `UTC`. Whether Outlook shows them on the
  same date for a mailbox in another time zone has not been observed. Reading
  the mailbox's own zone needs `MailboxSettings.Read`, which is not requested.
  Scenario e; the `dateShape` of `graph.insert` says whether Graph moved the
  start, and the date Outlook shows is the answer.
- **A Graph patch of an event the person deleted by hand is unverified.** With
  immutable ids the event may still resolve from Deleted Items, where a patch
  would not put it back in the calendar. Scenario d: `graph.patch` `404` is
  the design holding, `200` the bad case.
- **No more frequent revoke-only sweep (owner decision 2026-11-25).** Removing
  events a person may no longer see could run more often than the daily push;
  the owner chose to keep one daily run, removals first under the per-person
  cap, so the lag is at most a day.

### Step 3 — open items

Step 3 shipped (see "Admin consent (Microsoft)" above). What it could not
settle:

- **Entra's error answers are mapped from documentation, not observation.**
  The step had no Entra directory to sign in to, and Microsoft was not
  contacted. `readEntraError` follows the `/adminconsent` endpoint's documented
  failure (`permission_denied`), OAuth's codes and the AADSTS reference
  (`65004` declined, `65001` and `90094` consent missing, `700016` app not in
  the directory). Which codes Entra actually sends — for an admin who cancels,
  a non-administrator at `/adminconsent`, a single-tenant registration, and a
  person whose organisation's grant was removed — is to be recorded against a
  real directory, and the table narrowed to it. Scenarios a and b2
  (`entra.admin_consent_error`, `entra.personal_consent_error`). The
  single-tenant case is read from the registration's setting, not run.
- **A removed grant may surface at the code exchange, not the redirect.** With
  user consent allowed, Entra may show the person a consent prompt instead of
  an error; with it disallowed, it shows "Need admin approval" and may not
  redirect at all, or redirect as a decline. If Entra instead issues a code and
  refuses the exchange with `AADSTS65001`, the callback reports
  `consent_required` since #5957 (it reported `connect_failed` while the
  exchange's error body was not read). Which of these Entra does is scenario
  b2 (`entra.exchange_error`).
