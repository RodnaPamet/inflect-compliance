<!-- Moved out of CLAUDE.md on 2027-01-01 so that the file every session loads
stays small. Read this guide before working in the area it covers; CLAUDE.md
keeps a short summary and a pointer here. -->

# External auditor and Client roles

The two confined roles of the audit work: `EXTERNAL_AUDITOR` (a firm's auditor given a grant in a client workspace) and `CLIENT` (a person at an audited company, in an audit-edition workspace), with everything built on them: grants, scopes, reads, the client exchange, audit datasets and the inventory procedures. See CLAUDE.md, "RBAC & Permissions", for the rules every role shares.

- **`EXTERNAL_AUDITOR` holds nothing, reaches one namespace, and has one writer**
  (#6041, auditor step 12, deploy 1 of 2; `docs/auditor-workspace-design.md`). It is
  the enum's LAST value (job actor pickers sort `role asc`; the two that pick an
  accountable person also exclude it), on rung 0 of every coarse ladder, with an
  all-false permission set (`noPermissions()`): its reach is its own grant on the
  request context (`ctx.externalAudit`), never a permission key, so no
  route reading a `<domain>.view` key admits it. It reaches only
  `/t/:slug/external-audit/**` and GET `/api/t/:slug/external-audit/**` (plus the
  MFA challenge and enrolment paths), held three times: the edge
  (`checkExternalAuditorAccess`, GET/HEAD only), `getTenantCtx` / `getLegacyCtx`
  (`EXTERNAL_AUDITOR_SCOPE`; the namespace has its own builder, `getExternalAuditCtx`,
  never this one), and the `(app)` layout, which refuses it on every page but its tenant's two
  MFA pages, read from the path the middleware stamps (`PATHNAME_HEADER`). The
  namespace has its own frame beside `(app)` (owner decision 2026-12-02), so the
  product's sidebar, bell and assistant are never an External auditor's. It is in
  `BUILT_IN_SCOPE_ROLES` (both built-in-scope CHECKs widened), in
  `NEVER_GROUP_MAPPED_ROLES`, and in no writers' list; a membership holding it is
  never moved into a product role (members page, campaign MODIFY: 409
  `EXTERNAL_AUDITOR_MEMBERSHIP_HAS_ITS_OWN_PANE`). **Its writer** (#6044, Step 15,
  deploy 2): an invitation from the External auditors pane, `inviteExternalAuditor`
  (`usecases/external-auditors.ts`), which writes the invitation
  (`writeExternalAuditorInviteInTx` in `tenant-invites.ts`, its only caller) and its
  grant in ONE transaction; `createInviteToken` still refuses the role. Redemption
  makes the membership only while that grant stands, and moves the grant onto it in
  the same transaction; it refuses a person already ACTIVE in the workspace (409),
  and the sign-in auto-redemption skips them before the claim. Revoking stamps the
  grant and nothing else (owner decision 2026-12-03): the membership stays and reads
  "nothing shared", and a revoked grant is final (remove the member, invite again).
  `tests/unit/external-auditor-role-writers.test.ts` is the census (one `WRITERS`
  entry); `tests/guards/external-auditor-grant-single-write-seam.test.ts` holds the
  grant tables to those two files.
  Keep the scope refusals in `getTenantCtx` / `getLegacyCtx` as helpers taking the
  role as a value: written inline on `ctx` they read as a route authorization to
  `route-authorization-graph` and would pass every route that builds a context.
  **Its grant** (#6042, Step 13): `ExternalAuditorGrant` (+ `…Area`, `…Cycle`;
  membership or invite, CHECK exactly one; required expiry; download is EVIDENCE
  only, two CHECKs). `getExternalAuditCtx` refuses an API key and any other role
  (`NOT_EXTERNAL_AUDITOR`) and reads the grant FRESH onto `ctx.externalAudit`
  (`src/lib/external-audit/authority.ts`); none, revoked or expired is the empty
  authority. `src/app-layer/policies/external-audit-scope.ts` is the ONLY reader:
  `assertCanReadExternalAuditArea` (an `AUTHZ_DENIED` row per refusal, expiry
  re-checked at use) and one where-builder per area. A builder never returns
  "everything": no live grant, or `CYCLES` with no live cycle, is
  `{ id: { in: [] } }`, never `undefined`, and deleting a cycle only narrows.
  `CYCLES` reaches the controls mapped to the live cycles' frameworks, applicable
  or not, what links to them, and findings attached to a cycle or its audits
  (owner decisions 2026-12-02); packs are FROZEN or EXPORTED only.
  `ExternalAuditorGrantTemplate` is configuration and is never read for
  authority (a unit test reads both modules for it).
  **Its reads** (#6043, Step 14): GET-only routes under
  `/api/t/:slug/external-audit/` (`[area]`, `[area]/[id]`,
  `files/[fileId]/download`), all through ONE module,
  `usecases/external-audit-reads.ts`. Every read asks the area assert FIRST,
  reads through the scope builder, is never cached (`cachedListRead` keys
  ignore the grant), and selects a projection that names NOBODY (owner
  decision 2026-12-02: no owner, assignee, executor, creator, user id, name or
  address; a unit test walks every `EXTERNAL_AUDIT_*_SELECT`). A linked
  control, audit or cycle outside the scope is left out; an out-of-scope record
  is a 404. The download reuses every member gate (`serveEvidenceFileInTx` in
  `usecases/evidence.ts`, with the caller's own holder rule) and records
  `EVIDENCE_DOWNLOADED`; the pack view is the share page's
  `buildSharedPackView` with `omitPeople`. `externalAudit` is a permission bag
  to `route-authorization-graph`, so the assert's `throw` branches count as
  decisions; keep them reading `ctx.externalAudit` inline.
  `tests/unit/external-auditor-namespace-confinement.test.ts` keeps
  `getExternalAuditCtx` inside the namespace and its routes GET-only.
  **Its pages** (#6043, Step 14b): the frame (`external-audit/layout.tsx`,
  through `load.ts`) shows a banner from `getExternalAuditOverview`, which
  describes the caller's own grant and reads no register; the granter's
  display name is the ONE person the namespace names. Areas are read-only
  `EntityListPage` lists (no selection) with a side sheet; a pack opens
  `SharedPackView`, the share page's rendering, over the people-free payload.
- **`CLIENT` holds nothing, reaches one namespace, and has one writer**
  (Infleqt Audit 2a, #6231, deploy 1 of 2; 2c, #6233, deploy 2;
  `docs/infleqt-audit-roadmap.md`).
  A person at an audited company, in an audit-edition workspace. It is built
  exactly as `EXTERNAL_AUDITOR` above: the enum's LAST value, rung 0, an
  all-false set (`noPermissions()`), in `BUILT_IN_SCOPE_ROLES` (both CHECKs
  widened by `20261211160100`) and `NEVER_GROUP_MAPPED_ROLES`, in no writers'
  list, excluded by the two job actor pickers that exclude the External
  auditor, and never moved into a firm role (members page, campaign MODIFY:
  409 `CLIENT_MEMBERSHIP_STAYS_CLIENT`). It reaches only `/t/:slug/client/**`,
  GET `/api/t/:slug/client/**`, the writes in `CLIENT_WRITE_TEMPLATES`
  (3b; exact method and template, never cross-site) and MFA, held three times: the edge
  (`checkClientAccess` / `clientRefusalSlug`, `src/lib/auth/client-paths.ts`),
  `getTenantCtx` / `getLegacyCtx` (`CLIENT_SCOPE`), and the `(app)` layout
  (`appFrameRefusalHome` sends each confined role to its own home). The
  namespace's builder is `getClientCtx`: a Client only (`NOT_CLIENT`), an
  audit-edition workspace only (`NOT_IN_EDITION`), never an API key.
  `tests/unit/client-role-writers.test.ts` is the census; its one `WRITERS`
  entry is `tenant-invites.ts`.
  **Its writer** (2c, #6233): the Client people section of the Members page
  (audit edition only, `admin.members`), `inviteClientPerson` /
  `setClientLevel` in `usecases/client-people.ts`, which every verb refuses
  outside the audit edition by NAME (`editionAdmitsTenantRole` admits every
  role in the whole product). The invitation is `writeClientInviteInTx` in
  `tenant-invites.ts`, its only caller `client-people.ts`; it carries the level
  (`TenantInvite.clientLevel`, CHECK `TenantInvite_client_level_iff_client`)
  and refuses anybody whose membership here is in another role, any status
  (`CLIENT_INVITE_OTHER_ROLE`, owner decision). Redemption (link or sign-in)
  makes the membership at that level, refuses an ACTIVE member, another role
  and a workspace that left the edition, and every other invitation refuses a
  Client's membership (`CLIENT_MEMBERSHIP_STAYS_CLIENT`) and a pending Client
  invitation. A level change is in place, audited `CLIENT_LEVEL_CHANGED`; the
  email is in the inviter's language (`inflect_locale` cookie).
  **Its MFA** (2d): a Client always owes a code. `effectiveMfaPolicy` in
  `src/lib/auth/workspace-mfa.ts` reads a CLIENT membership's policy as
  REQUIRED, and every reader asks it (`workspacesAskingForCode`, so the
  refresh and the beyond-the-claim gate too; `getUserMfaStatus`). Sign-in also
  adds the Client workspaces from the token's own claim
  (`alwaysAskedTenantIds`) AFTER the policy reads, so a failed read cannot
  let a Client through, after every sign-in method, SSO included (owner
  decision). A partner or manager resets it from the Client people section
  through the existing `DELETE /security/mfa/enroll`.
  **Its hardening** (2H, #6235). The census also reads `prisma/` and
  `scripts/` (a migration counts as a writer only on an UPDATE…SET or an
  INSERT; a CHECK comparing the role is a reader), and its one entry there is
  the dev and CI seed's Client, which no build or deploy runs.
  `tests/unit/client-confinement-every-route.test.ts` runs the real
  middleware as a Client over every route and page OUTSIDE the tenant
  populations: each one reached is public, refused on the server (every
  handler reaches `getTenantCtx` or `getLegacyCtx`, read per handler through
  `route-authorization-graph`), or a named `OWN_ACCOUNT` entry with its reason.
  `tests/guards/client-evidence-through-request.test.ts` holds that a
  declaration the Client namespace reaches reads evidence or a file only
  beside `clientEvidenceRequestWhere` / `assertClientMay`, and that the edge
  refuses a Client every tenant evidence and file route; the upload behaviour
  is 3H's. The nightly DAST matrix has a `client` role (`client@acme.com` in
  the seed's audit firm, workspace `acme-client`), whose login passes its MFA
  challenge with `.zap/pass-mfa.mjs` and fails unless the namespace home
  answers 200.
  **Its frame** (3a, #6236): `t/[tenantSlug]/client/layout.tsx`, beside
  `(app)`. It leads with the client company (the workspace) and names the
  audit firm (its organization) beside it, read by `loadClient` and nothing
  else of the firm; it carries `LocaleSwitcher`, a link to `/account/profile`,
  a Help link to the client's guides on the help site (5b,
  `src/lib/edition/help-links.ts`; an audit firm's account menu has a Help row
  to its own) and a sign-out, and one navigation link, Requests (3b).
  **Its requests** (3b, #6237; owner decisions 61-66):
  `usecases/client-evidence-requests.ts`, each act behind `getClientCtx` and the
  2b scope. The home is the grouped request list (4Ua, #6444: `RequestGroups`, shared with the auditor's list; by audit, folding; "My" / "Team" requests, one switch with the dashboard; accepted hidden until shown), with My Day beside it (4Ud, #6447: `usecases/evidence-request-my-day.ts`, the auditor's `getMyDay` and the client's `getClientMyDay`; late, due today and the next seven days in the person's own zone, working days from `src/lib/working-days.ts`, Bulgarian holidays included); the firm keeps notes on a request (4Ue, #6448: `AuditEvidenceRequestNote`, one writer `usecases/evidence-request-notes.ts`, fieldwork only, each note its author's to edit or delete, `noteText` encrypted, never selected by a client read); the firm attaches template files for the client to download (4Uf, #6449: `AuditEvidenceRequestTemplate`, one writer `usecases/evidence-request-templates.ts`, changed under the request's own edit rule, its record shared only by copy-forward and deleted with its last holder, a download writing no audit row but still the egress ledger); the firm names three request fields once for all its clients (4Ug, #6450: `AuditFirmRequestField` / `…Value`, organization rows, one writer `usecases/firm-request-fields.ts` for the firm's owners and admins, read by a workspace only through `lib/audit-evidence-requests/firm-fields.ts`; a request's `firmFieldValue1Id`..`3Id` hold a live value of its own firm's field in that slot, held by a SECURITY DEFINER trigger; values retire, never delete; clients read them); the firm tags its requests (4Uh, #6451: `AuditEvidenceRequestTag`, one writer `usecases/evidence-request-tags.ts`, created by typing and offered from the tags the workspace's own requests carry, one per request by its lower-case key, put on and taken off by fieldwork at any status, copied forward always, never selected by a client read); each side of a request has a primary (4Ui, #6452: `isPrimary` on the requester and requestee rows, exactly one while the side has anybody, held by the database alone (partial unique index, a row added to an empty side becomes it, deleting it promotes the next by `createdAt`, a move checked at commit); a writer only moves it, through the request's edit (`primaryRequesterId` / `primaryRequesteeId`), firm only; a label and an order, never a recipient rule; the client sees both); a draft may carry a release date (4Uj, #6453: `releaseOn` and three companion columns on the request, set together, a draft's only, cleared by trigger whenever a request leaves draft; set by somebody who could open it now, in the form, on the page or for many drafts of one audit (`POST …/evidence-requests/release`), taken off by whoever may edit it; the hourly `evidence-request-release` job opens it from 08:00 that day in `NOTIFICATIONS_TZ` through `openEvidenceRequests` AS ITS SCHEDULER, re-read by `resolveMemberContextWithReason`, one act per audit, scheduler and email choice, and `release.dueOn` refuses a draft somebody changed meanwhile; a release that cannot be done clears the date, keeps `releaseFailedOn` / `releaseFailure` from a closed list and bells the requesters and the scheduler, never retried; copy-forward never copies it); each firm person may switch one request's bell (4Uk, #6454: `AuditEvidenceRequestBell`, one writer `usecases/evidence-request-bells.ts`, GET/PUT `…/evidence-requests/:id/bell`; no row is DEFAULT, today's rules; ON hears every step and comment of that request whatever decision 69's general switch says; OFF hears nothing from it, due reminders and a failed release included; read by every bell writer of a request through `notifications/evidence-request-bells.ts`, and counted only while its person is an ACTIVE firm member holding `audits.view`; a Client holds none, so one asked is always told; never copied forward); the firm restricts one request on the client (4Ul, #6455: three columns, `restrictClientVisibility` / `…Downloads` / `…Colleagues`, all off by default; `src/lib/audit-evidence-requests/restrictions.ts`; read by the 2b rule set as `ClientRequestFacts.restrictions`: with visibility only the client users asked see it, `clientEvidenceRequestWhere` included, so a manager not asked loses it everywhere; with downloads a Client downloads only its own uploads (`assertClientMayDownloadItem`, a colleague's file offered by name only, `canDownload`), the firm's templates and the firm's side untouched; with colleagues no Client adds colleagues (`CLIENT_REQUEST_COLLEAGUES_LOCKED`); set by whoever may edit the request at any status before acceptance (`restrictionRefusal`, a submitted request included), in the form, on create and edit, and `PUT …/evidence-requests/:id/restrictions`, audit edition only, each change audited `EVIDENCE_REQUEST_RESTRICTIONS_CHANGED` with before and after; copied forward; a Client sees which apply and changes none); each item a client adds carries a description (4Um, #6456: `itemDescription`, encrypted, at most 500 characters, refused rather than cut; given with the upload or link and changed only by its adder under `clientItemRemovalRefusal`'s rule, `describeClientRequestItem`, POST `…/client/requests/:id/items/:itemId/description`, the tenth write template, audited `EVIDENCE_REQUEST_CLIENT_ITEM_DESCRIBED` without the text; shown on both sides, a name-only file included; acceptance copies it into the Evidence row's description before the provenance sentence, and the freeze trigger then admits only a re-wrap); both lists export what they show as an Excel file (4Un, #6457: `usecases/evidence-request-export.ts`, narrowed by the list's own functions in `lib/audit-evidence-requests/list-filter.ts` from the state the button sends, so the file and the screen cannot differ; a Client's read is `readClientRequestsForExport` under the 2b scope, never a note, a tag or a draft; the firm's notes go in as a count; a list past the 500-request read refuses, never exports part; the auditors' one-audit CSV is unchanged); the firm relates requests to each other (4Uo, #6458: `AuditEvidenceRequestRelation`, one row per pair in id order (CHECK), any two requests of the workspace whatever their audits, one writer `usecases/evidence-request-relations.ts`, audit edition only, fieldwork links and unlinks at any status while the audit of the request acted FROM is live (this year's request may name one of last year's completed audit), at most 20 a request, never copied forward, firm only: the Related tab is on the auditor's page and no client read selects one); an audit's request titles and descriptions take a find and replace (4Up, #6459: `previewEvidenceRequestReplace` / `replaceInEvidenceRequests`, pure rules in `lib/audit-evidence-requests/find-replace.ts`, the text found literally, case ignored unless asked; each request decided by the edit rule, so only the caller's own drafts, open and returned requests change and the rest are listed with a reason; the apply names each request with its preview's fingerprint and a compare-and-set, so a request changed since is skipped, never changed blind; audited per request as an edit (`via: 'find_replace'`) plus `EVIDENCE_REQUESTS_REPLACED`, at most 500 at once, nobody told, audit edition only); the request page is the shared `RequestPageBody` (4Ub, #6445: facts column, folding description, Documents / Discussion / History tabs, the next step in the header via `ActionCluster`), and a client's read carries the requesters and a `history` built by `requestHistory` (`src/lib/audit-evidence-requests/history.ts`) from the same stamps the auditor's tab reads, never the drafting; an
  item is an upload or a web link (`AuditEvidenceRequestClientItem`, `webAddress`
  encrypted, CHECK `…_kind_shape`, frozen by trigger), held on the request ALONE
  until an acceptance promotes each into the register (`promoteClientItemsInTx`
  in the ACCEPT transaction: an Evidence row, the request link, the item
  stamped). An upload is `storeUploadAlone` (never deduplicated,
  so a removal deletes nobody else's bytes); only its adder removes it, Open or
  Returned, not once promoted (`clientItemRemovalRefusal`). RECALL is the
  Client's own step, not the status machine's (`CLIENT_RECALL`): a requestee or
  a manager, SUBMITTED only, back to OPEN, bell `EVIDENCE_REQUEST_RECALLED` to
  the requesters. Files are served by `serveClientItemFile`
  (`services/client-request-files.ts`), which reads nothing: each caller reads
  the item beside its own gate. Comments are the auditors' thread
  (`listClientRequestComments` / `addClientRequestComment` in `comments.ts`).
  `ctx.client` is a permission bag to `route-authorization-graph`, so keep the
  scope asserts reading it inline, as `ctx.externalAudit`'s are.
  **What the request screens hold** (4UH, #6460; both products, decision 171):
  a request never sent is the auditors' own, cancelled or not (`neverSent` /
  `NEVER_SENT_WHERE` in `lib/audit-evidence-requests/rules.ts`; never test
  `status === 'DRAFT'` for visibility); an edit form sends only what changed
  with `expectedUpdatedAt`, and a request that moved since is refused 409
  `EVIDENCE_REQUEST_CHANGED`, so whatever changes what a form would put back
  moves `updatedAt`; every client write locks the request's row first
  (`lockVisibleRequest`), and so do the auditors' steps and evidence links
  (`lockRequest`); a decision names the submission it was made on
  (`expectedSubmittedAt`: another one is 409 `EVIDENCE_REQUEST_CHANGED`, and an
  ACCEPT that names none is refused while the client holds items on the
  request), which the page sends from `useReadSubmission`; a list cut at 500 is read again with the audits and
  statuses chosen applied by the database (`listNarrowing`), newest audit first,
  and an export judges its cap after that; an act over many requests writes them
  together (`createEvidenceRequestsInTx`) under `REQUEST_BULK_TX`; what is due
  in an audit is due only while it is live (`LIVE_AUDIT_STATUSES` in
  `lib/audit-lifecycle.ts`).
  **An audit dataset is complete or it does not exist** (6a, decisions 191-194;
  `docs/implementation-notes/2026-12-26-audit-datasets.md`): every reader asks for
  `COMPLETE`. `AuditDatasetRepository` is the only file that touches its tables, the
  summaries' apart. Its
  rows go in as array literals it builds itself, 2,500 to a transaction with the
  cursor, never by a delegate or as JavaScript arrays, and no CHECK judges a value,
  because the error would print the row. The batch size is part of the hash
  version. A source gives exactly its kind's cells, and text as `canonicalText`
  (trimmed, NFC, any blanks one space, without the marks Unicode lists as showing
  nothing; joiners stay in a name and are refused elsewhere, and a Cyrillic `А` is not
  a Latin `A`), or the same data would have two hashes and one item two codes; both
  passes ask it of every line. A line's value is `kinds.ts`'s: the amount, or quantity × price rounded
  per line to 6 decimals; a figure is whole only when its filled-line count equals
  its line count. No log line, error or audit row names a cell, a header or an
  error's own message. Saved mappings are in `EXCLUDED_MODELS`, because the trail
  would record the client's headers. Audit edition only, and a person's only, also
  to read (`tests/guards/audit-dataset-single-write-seam.test.ts`).
  **A client's file is imported by a job that trusts nothing of its start** (6b;
  `docs/implementation-notes/2026-12-27-audit-dataset-import.md`): only a file a
  client sent on an ACCEPTED request, by a person doing fieldwork who holds
  `evidence.download` (`mayImportDatasets`), and person, edition, audit, request
  and the file's SHA-256 are asked again when it runs. A dataset names the client's
  item, never the `FileRecord`, so the firm's retention period can still delete the
  file. How a file is read is its declaration (`lib/audit-datasets/reading.ts`),
  applied by the pure `read-line.ts` alone, which the page's sample uses too. A
  column that was not mapped is absent (`presentColumns`), which is never a zero.
  One import runs at a time in the whole deployment (`audit-dataset-turn.ts`):
  waiting sets `nextTryAt` and counts nothing; `restarts` counts a lease that
  lapsed or a run that threw, and a stored batch sets it back to 0. A refusal of
  the whole file lists no rows, because the check stopped before its end.
  **A large file is loaded at a pace and never by night** (6c, decisions 192, 195
  and 196; `docs/implementation-notes/2026-12-27-audit-dataset-large-imports.md`): a
  batch of 2,500 starts at least 250 ms after the one before it, an import or a
  summary never works from 00:00 to 05:30 UTC (`pausedUntil`), and both stop at a
  place they can go on from when the worker is told to stop. Resuming replays the
  file and compares the hash chain; it never trusts a position. The row limits are
  `limits.ts`'s alone and stand on a memory measurement of the built worker: measure
  again before raising one. Room in the workspace and on the disk is asked before the
  first line and on every resume (`noRoomFor`). A store silent for a minute ends the
  run, which is tried again. Whoever does fieldwork cancels; the
  lease stays with the stopping run, so nothing starts beside it.
  Its pages (`/audits/datasets`) refuse through one loader, `datasets/load.ts`, and
  offer what the server's `can` says. The form's rules are the pure
  `lib/audit-datasets/import-draft.ts`.
  A guess is never an answer: the currency, VAT and signs follow the headers and
  the sample until the person says otherwise (`said`), the decimal sign is asked
  of each column that leaves it open (never taken from another), and a totals row
  or days Excel may have swapped refuse the file until somebody says otherwise.
  The seal asks once more whether the request is accepted and the person may
  import, holding the request's row (`noLongerAllowed`).
  **A dataset is added up once, or not at all** (6d, decision 197;
  `docs/implementation-notes/2026-12-27-audit-dataset-summaries.md`): by item, by
  item and month, by group and month, written only by `AuditDatasetSummaryRepository`
  in the imports' own turn. A summary's transaction turns index scans, nested loops
  and parallel workers off, its sums must equal the dataset's, and it becomes READY by
  an update that asks for `COMPLETE`, or rolls back. Opening balances and internal
  transfers are never in, out, or a last movement. What each figure is per kind is
  `summaries.ts`, and how one may be read `summary-reading.ts`: a figure is whole only
  when its count equals the lines, "as at" a month end is read by month, and what has
  no answer is refused by name (a month past the data, a later file with its own
  opening balances), never answered with the last figure there is. Above
  1,500,000 item-months it is `PARTIAL`, without that table. A partner or a manager
  may remove a COMPLETED audit's lines by hand once there are summaries; the dataset
  stays `COMPLETE`, so whoever reads lines also asks `linesRemovedAt IS NULL`.
  **The inventory work reads the client's data and never writes it** (7a, #6255;
  `docs/implementation-notes/2026-12-28-audit-inventory-register.md`):
  `AuditInventoryReadRepository` is SELECT only and every statement asks for
  COMPLETE and READY. What an audit's data is enough for is the pure
  `lib/audit-datasets/column-uses.ts`, asked by the page and by each procedure,
  which refuses with the same code; whether a list has values is asked of its
  items, never of its total, and a column blank on every row is missing
  (`filledColumns`). A list agrees with the accounts to the cent (`agreementOf`),
  never while rows of it have no value. Codes are searched and ordered in byte order
  (`COLLATE "C"`), by two partial indexes; measure at a million items before
  changing a statement of the register. The auditor's own records are only added
  (`audit_inventory_added_only`), a correction is another record, and one is
  matched to a list by its content hash. In the side menu the longest address
  that fits is marked (`lib/nav/active-href.ts`), because the page is under
  `/audits`.
  **A test count** (7b, #6256;
  `docs/implementation-notes/2026-12-28-audit-inventory-count-day.md`) is drawn by
  one SQL statement held to a plain walk over the lines
  (`tests/helpers/inventory-draw-reference.ts`), and keeps all that is needed to draw
  it again. A draw never holds the audit while it reads; it takes the row at the end
  and asks everything again. Counting holds it shared (`lockStatusShared`). Whatever
  a person counting reads is BLIND: `…/counts/[countId]/sheet`, every answer and every
  refusal of `audit-inventory-counting.ts`, and the PDF have no figure of the book, no
  number of another person, and do not say whether something found is in the list;
  `audit-inventory-count.test.ts` holds their exact keys. What a line's entries say is
  `standingOf` (`lib/audit-inventory/count.ts`), which the SQL of `progressOf`
  repeats. `readDatasetUses` names the counts not set aside, and a new kind of work
  on a dataset names itself there.
  The desk's own rules: every estimate reads what CAN be drawn (`drawableOf`), never the
  list's total, and two lists are one when their content or their file and sheet are the
  same (`ofOneList`), which is when a second draw needs a reason.
  A number is kept on the phone before it is sent (`lib/audit-inventory/waiting-numbers.ts`
  over the neutral `lib/hooks/unsent-work.ts`), and so is what has no Save yet
  (`typing-numbers.ts`, never sent), per workspace, person and count, and what is
  stored holds only their declared fields: never a name, code, place,
  note, spot or figure of the book (`tests/rendered/stock-count-waiting-numbers.test.tsx`).
  It goes again with the same key; a refused one holds back its own line and is
  discarded only by the person. A number is measured against what the person KNEW when
  they began to type (`knew` in `CountEnterClient`), and a saved one passes on what it
  knew plus itself, never the total of the server's answer, so a colleague's part saved
  meanwhile is asked about and never added to in silence. A part of their OWN they did
  not know of (`areMine`: a lost answer) is corrected, not added. The entry is on the page,
  never in a window (#6915).
  **What a count found** (7b-2; `docs/implementation-notes/2026-12-29-audit-inventory-count-results.md`)
  is worked out on every read by `lib/audit-inventory/results.ts` and stored nowhere, in
  whole millionths with one sign: minus is a shortage, or books that are too high. The
  register and an item ask the same rules (`judgeStoredLines`). `AuditInventoryJudgementRepository`
  is the one writer of `AuditInventoryDecision`, `…SignOff` and `…Evidence`; the first two
  are only added to, and evidence is marked as taken off once, never deleted. A decision
  names the difference it speaks of and stands while that is still the difference and
  somebody counted it; a conclusion carries `standsOn`, the digest of every record under
  it, the figures it was given on (`figures`) and `rulesVersion`: a change of the rules
  raises `RESULTS_VERSION` and makes no conclusion old. A review is by another person
  with `audits.manage`. The page sends what is on the screen and never what it read again
  in silence, with the last decision or sign-off it showed (`after`), so nobody writes over
  a colleague unseen. The sentences are `results-words.ts`'s, for the page and the Excel
  file; each names what the sample is about, and whatever makes a shortage go without a
  decision (checked another way, another number before) is said beside the figures. Nothing is said of the whole while a line it needs has no answer or no
  comparison, a line that could not be counted is a whole error until it is checked another
  way, and too low is never set against too high. The program concludes nothing, and help
  texts do not call the methods confirmed (decision 201).
  **A valuation** (7c, #6257; `docs/implementation-notes/2026-12-29-audit-inventory-valuation.md`)
  is one SQL statement over every item (`AuditInventoryValuationSql.ts`), held to a plain
  walk in fractions (`tests/helpers/inventory-valuation-reference.ts`), and its rows are
  never changed: measure at a million items before changing it. `AuditInventoryRunRepository`
  is the one writer of a run; 7d and 7e hand it their own statement. Never set one item off
  against another. What cannot be tested has one reason and its value, and nothing tested
  never reads as nothing found. The words are "carried above what it can be sold for",
  never that something must be written down, and that materials for production need another
  test is always said. The form never fills in a cost of selling, a discount, a VAT rate or
  whether a cost includes VAT. Every listed figure can be worked out again by hand from what
  the file says (`valuation-steps.ts`), so a new step of the calculation is a new step there.
  A decision and a conclusion are the test count's, in the same tables.
  **An ageing** (7d, #6258; `docs/implementation-notes/2026-12-30-audit-inventory-ageing.md`)
  is one SQL statement too (`AuditInventoryAgeingSql.ts`), held to a plain walk
  (`tests/helpers/inventory-ageing-reference.ts`) over the one statement of its rules,
  `judgeAgeing` (`lib/audit-inventory/ageing.ts`). Both dates are always shown side by side;
  "at least" is never read as an age; an item step 1 calls moving is not counted back; a
  ticked movement type is in no date and no quantity; years of stock need 90 days covered.
  The thresholds are the auditor's, never a standard's, and a decision speaks of the item's
  value (owner decision, 2026-12-30): how much of it needs no writing down. The routes are
  the valuation's, and dispatch by `procedureOfRun`; a valuation's reader never reads an
  ageing as its own (`readRun`'s procedure).
  **A count on another day** (7e part 1, #6259; `docs/implementation-notes/2026-12-30-audit-inventory-comparison.md`)
  is pure rules (`compareCount`, `lib/audit-inventory/count-comparison.ts`) over sums the SQL
  reads (`AuditInventoryComparisonSql.ts`). Each line from its own day and edge of the day;
  parts on two days, units that differ and transfers that do not net out are not compared,
  never guessed. Nothing is left out unless the auditor ticks it; a file holding the
  opening stock as receipts is refused. The whole is said only of the count's own list, and
  not while a drawn line is not compared. Its `standsOn` holds the count's own mark, so
  anything recorded in the count after it makes it out of date.
  **A cut-off test** (7e part 2, #6259; `docs/implementation-notes/2026-12-31-audit-inventory-cutoff.md`)
  fixes what is in its window when it is made, so its figures stand after the client's
  rows are removed. A check is added, never changed: the server reads the document's lines
  and value from the file, the auditor gives only the day the goods moved (or "not
  produced"), and the last check of a document counts. The correction is worked out on
  every read (`lib/audit-inventory/cutoff.ts`), net and gross per currency, an error of no
  known value counted apart, never as a zero. `AuditInventoryCutoffRepository` is the one
  writer of its two tables; its sign-offs are the judgement repository's, source `CUTOFF`.
  **What an exception is raised as** (7f, #6260;
  `docs/implementation-notes/2026-12-31-audit-inventory-follow-ups.md` and `…-part-2.md`): 1 to
  50 lines of a count (`isRaisableLine`), found rows of one calculation (`RAISABLE_OUTCOMES`),
  items of one stock list that show a look (`looksOf`, the register's own filter, which a new
  look extends in both places), documents of one cut-off test whose LAST check is an error, or
  the latest balance that does not agree with its lists (one a time) become ONE
  finding or ONE draft request, written by the same `createFindingInTx` /
  `createEvidenceRequestInTx` the other writers use, in the transaction that adds the links
  (`AuditInventoryExceptionLink`, added and never changed, one writer
  `AuditInventoryExceptionLinkRepository`). Each exception is read from the database, never taken
  from the request, under the count's or the run's own hold and a turn per exception; one held
  by a LIVE follow-up of the same kind (a finding not in the bin, a request not cancelled) is
  409 `ALREADY_RAISED`; a cut-off document is one exception whichever of its checks a link names.
  An item's link keeps its code with no foreign key to the list, so a deleted file leaves the
  way back. The finding's title names the kind and the count, never an item; the
  request names no sample, method or threshold. The audit row names ids and a count only.
  **Its hardening** (7H, #6261; `docs/implementation-notes/2027-01-01-audit-inventory-hardening.md`):
  every page and calculation is timed at a million items by `npm run test:inventory-volume`
  (`tests/inventory-volume/`, run by hand, never in CI). Run it again before changing a statement
  of the inventory work, and keep its figures in that note. A statement whose CTEs are materialized
  runs with nested loops and merge joins off (`prepare`, `movementFacts`): the planner takes each
  CTE for one row, and the warnings read of an ageing scanned the list once per movement, 119 s at
  100,000 items. What the page says cannot be done and what the procedure refuses are one code
  on the same data (`audit-inventory-unavailable.test.ts`), a blank column as a missing one.
  **A margin is a run of the same machinery** (8a, #6262;
  `docs/implementation-notes/2027-01-01-audit-profitability-margin.md`): procedure `MARGIN`, its
  `stockDatasetId` the SALES file, a purchase-costs file a `PURCHASES` source, written by
  `AuditInventoryMarginSql.ts` and read at `/audits/profitability`. Its rules are
  `lib/audit-inventory/margin.ts`'s and `tests/helpers/margin-reference.ts` walks them plainly
  against the SQL. A line's cost is its own, else the same product's purchases in the SAME period
  (their value over their quantity, one unit or none), never an earlier period's (owner decision
  2027-01-01); a margin is given only where every line has a revenue and a cost, and otherwise is
  null with the counts, never a zero. Revenue is without VAT, divided once per line. Readiness is
  `marginReadiness` (`NO_SALES`, `NO_COST`), the same codes the usecase refuses with.
  **Its exceptions** (8b, #6263; owner decisions 2027-01-01) are outcomes of the same run, each
  with its own 10,000 rows, the largest `shortfall` first: `NEGATIVE` and `THIN` of a product's
  WHOLE margin over the run, `BELOW_COST` of its sales (quantity above nothing, never a return)
  below their own cost, and `SHARP_MOVE` the largest move of its rate between two periods one
  after the other, both with a whole margin on revenue above nothing. The thresholds (`thinPercent`,
  `sharpPoints`; the form offers 5 and 10) are the auditor's and kept in the run's parameters; a
  run of formula version 1 has none and found nothing. A decision speaks of the shortfall (a move's
  has a sign), through the judgement seam's `MARGIN` kit, and the rows are raisable follow-ups.
  **Its trends** (8c, #6264) are drawn from the stored run alone, on the chart platform: a rate is
  a stored margin over a stored revenue (`marginPercent`), and a period with no whole margin, or a
  group that sold nothing in it, is a gap (a series' value may be `null`), never a zero. A group
  opened lists its products through the results route's `group` (`=` and a name, or `-`); a
  product is listed under the group it was LAST sold in, while a group's figures and its `items`
  count every line sold in it, and the page says so.
  **Beside an earlier year** (8d, #6265; owner decisions 2027-01-01) a margin is compared whole
  with a margin of ANOTHER audit of the workspace, not set aside, whose sales end before its own
  (`usecases/audit-inventory-margin-compare.ts`, read only; rules `lib/audit-inventory/margin-compare.ts`).
  Products are joined by code in one statement (`compareListed`) and groups from the stored
  figures; the earlier year's amounts are turned into the later's currency only at the lev-euro
  rate (any other pair is `CURRENCIES_DIFFER`), while a rate is judged on the figures as stored. A
  rate that moved by the later run's `sharpPoints` or more is marked, by `marginMove`'s rule. One
  year only is never a change from zero: it says why (`NOT_SOLD`, `NOT_LISTED` when that run keeps
  only its largest, `NOT_CHOSEN` when it was made over chosen groups).
  **Its two files** (8e, #6266; owner decision 2027-01-01): the Excel file
  (`audit-inventory-margin-export.ts`, `runs/:id/export`) and a profitability PDF of its own
  (`audit-inventory-margin-print.ts`, `runs/:id/report`, drawn by `lib/pdf/sectioned-report.ts`)
  read the run through ONE reader, `readMarginBook`, as at the last decision, and say each figure as
  the page does: a margin only where the run stored one, its rate `marginPercent`'s or the page's
  sentence for why there is none. The PDF shows only the first products of each list and says so;
  the Excel file has them all. What either says is plain data (`marginSheets`,
  `marginReportContent`), so a test reads it without a file.
  **Whether it adds up** (8H, #6267): a run keeps, in `figures.filed`, what it read of the file
  as filed (lines, their value before VAT, the lines' own cost), and `reconcileMargin`
  (`lib/audit-inventory/margin-reconcile.ts`) holds that, when it is read, to the import's own
  sums (`AuditDataset.rowsStored`, `valueTotal`, `costValueTotal` and their missing counts), and
  the periods and groups to the whole, exactly in millionths. Never compare a figure after VAT or
  purchase costs with the file's total: only the values as filed are the file's. A run made
  before it kept them, a run of chosen groups and a file whose record is gone say NOT_CHECKED
  with the reason, never MATCH. Every figure is WRITTEN through `marginText`
  (`lib/audit-inventory/margin-text.ts`), by the page, the workbook's words and the PDF alike, from
  its decimal text and never a float; the rules are in the help how-to
  `docs/user/how-to/audit-firm/work-out-margins.md`.
  Every sign-out goes through `useSignOut` or
  `SignOutForm`, which ask while anything waits; the lint rule
  `local/sign-out-single-seam` holds that.
  **What only an audit firm has** (4UH, decision 168): My Day, notes, template
  files, tags, primary people, release dates, the per-request bell, the
  restrictions and the Excel export. Each usecase asks `assertInEdition` in its
  own file, after the caller's permission and before any input or row, and
  refuses `NOT_IN_EDITION`; an answer in Inflect Compliance LEAVES THE KEY OUT
  (`toView`), never null. The screens ask once (`useAuditRequestFeatures`) and
  are never the gate. What a Compliance workspace already stores stays, hidden;
  a stored bell choice is ignored there, and a stored release date still runs.
  The list, page, form and CSV are both products'
  (`evidence-requests-in-compliance.test.ts` holds the answers in both kinds of
  Compliance workspace, `request-edition-surfaces.test.tsx` the screens in both
  editions, each feature's own suite its answers in the audit edition). In Bulgarian a
  request is „заявка“ (decision 170, `evidence-request-wording.test.ts`).
  **Its colleagues** (3c, #6238; decisions 67-70): a manager adds colleagues on
  the request page (`addClientRequestColleagues`, the seventh write template),
  only adding, ACTIVE Clients only, five at most; each one added gets the
  OPENED bell. In an audit-edition workspace a request's auditors hear its
  status changes only with their own switch on
  (`TenantMembership.evidenceRequestStatusBells`, default off, one writer
  `setRequestStatusBells`, on the notifications page), applied in
  `notifyEvidenceRequestStep`; somebody asked to answer is always told, and a
  comment's bell is never held back.
  **Who is asked** (3d, #6239; decisions 71-72): in an audit-edition workspace
  a request is asked of ACTIVE Clients only. `mayAnswerEvidenceRequest`
  (`usecases/evidence-requestee-eligibility.ts`) is the ONE rule, read by
  `readEligibility` (every write) and by the roster's `evidence-requestee`
  audience (`listAssignableUsers`), so the "Asked of" picker offers exactly
  whom the write accepts; elsewhere it is `evidence.upload`, as before. The
  all-requests list's Request button asks which OPEN audit first.
  **Its bell** (3e part 1, #6240; decisions 73-76): the client frame carries
  the shared bell in `client` mode, reading `GET …/client/notifications`
  (`usecases/client-notifications.ts`: the caller's own rows whose link is in
  the client namespace) and marking with `POST …/client/notifications/:id/read`,
  the eighth write template. Every bell writer that may tell a Client about a
  request asks `readClientUserIds` (`notifications/client-links.ts`, the role
  read fresh) and links a Client to `/t/:slug/client/requests/:id`; a comment
  on a request rings the Clients it is asked of.
  **Its emails** (3e part 2, #6240; decisions 73-76): only a Client is emailed,
  in the workspace's language. A RETURN or REOPEN emails the ACTIVE Clients
  asked (`emailReturnedRequest`, after the step commits, keyed on the return's
  time); the daily due scan emails them at each window (keyed on the run-day);
  the Monday `client-request-digest` job (08:10 `NOTIFICATIONS_TZ`) emails each
  ACTIVE Client of a live audit-edition workspace with requests asked of them
  and waiting, and nobody with nothing waiting. Both jobs filter out a
  soft-deleted tenant (`tests/guards/cross-tenant-recipient-liveness.test.ts`).
  The summary is the only one a Client turns off:
  `TenantMembership.clientWeeklySummary` (default on), one writer
  `setClientWeeklySummary` (`usecases/client-weekly-summary.ts`), read and set
  at `…/client/notification-settings` (the ninth write template), from Email
  settings on the requests page. Every email about an audit firm's workspace
  links to the audit domain (5a, decision 183): templates link against
  `APP_URL` through `appLink`, and the SEND moves those links
  (`rebaseAppLinks`, `src/lib/edition/workspace-email-links.ts`, in
  `processOutbox` and the invitation email), so never build an audit link in
  a template and never move a host that is not `APP_URL`'s.
  **Its proofs** (3H, #6241; decisions 77-80): a client request read carries
  `uploadLimits` (`services/file-safety.ts`: the kinds in `FILE_ALLOWED_MIME`,
  and no size, decision 189), shown before a file is chosen;
  a refusal (`FILE_TOO_LARGE`, `FILE_TYPE_NOT_ALLOWED`, `FILE_INFECTED`) is
  worded in place by `uploadRefusalOf` (`components/client/upload-limits.ts`).
  Every file item on both sides carries `safety` (`fileSafetyOf`, the download
  gate's own rule): AVAILABLE, or FLAGGED for a file found infected before, and only
  AVAILABLE renders a link.
  `tests/integration/client-exchange-hardening.test.ts` proves decision 55 and
  the hidden draft and firm-only fields; `tests/e2e/client-exchange.spec.ts`
  runs the whole exchange with two auditors and two client users, in a client
  workspace the seed's partner opens for the run. `makeRequestContext('CLIENT')`
  has `canRead` false, as the real context builds it.
  Since 4UH (#6460) every act the request modules export has a row in
  `tests/integration/evidence-request-refusals.test.ts` saying who is refused it
  (a client, a sibling workspace of the same firm, somebody not asked), and
  every answer of the Client namespace is held to an exact list of keys in
  `client-request-payloads.test.ts`. A new act or a new key fails there until
  somebody decides who may see it.
  **Its dashboard** (4c, #6244; decisions 89-92): `getClientDashboard`
  (`usecases/client-dashboard.ts`) reads only through
  `clientEvidenceRequestWhere`, over planned and in-progress audits, and the
  home renders it above the request list (`ClientDashboard`). A manager's view
  is the company's or, with `?view=mine`, their own; a contributor's is always
  their own. Nothing asked is `figures: null`, never zeros.
  **Its level and scope** (2b, #6232): `TenantMembership.clientLevel`
  (`MANAGER` / `CONTRIBUTOR`), set exactly when the role is CLIENT (CHECK
  `TenantMembership_client_level_iff_client`), read fresh by `getClientCtx`
  onto `ctx.client` (an unreadable level is `CLIENT_LEVEL_UNREADABLE`, never a
  guess). `src/lib/client/scope-rules.ts` is the ONE rule set and
  `src/app-layer/policies/client-scope.ts` the ONE reader (`assertClientMay`,
  `assertClientMayAddColleagues`, `clientEvidenceRequestWhere`): visible
  statuses are an allowlist (Open, Submitted, Returned, Accepted); a contributor
  reads only requests asked of it, a manager all of them; link, submit and
  comment need the request asked of the person; adding colleagues is the
  manager's, only adds, and keeps the five-person cap. An unseen request is a
  404, a WHO refusal writes `AUTHZ_DENIED`, a WHEN refusal does not, and no
  `ctx.client` matches nothing. An ACTIVE Client is an eligible requestee in
  `readEligibility` without `evidence.upload` (and, since 3d, the only one in
  an audit-edition workspace).
  **How long its files are kept** (decision 24): `TenantSecuritySettings.clientFileRetentionYears`
  (1 to 15 years from the upload, NULL keeps them), one writer
  `usecases/client-file-retention.ts`: an OWNER or ADMIN in person, audit
  edition only, naming the period read and the past-due counts shown. It dates
  accepted uploads through the evidence retention flow, never over
  `Evidence.retentionSetBy = 'PERSON'`, and counts from the upload of the file
  the record holds now (`replacedFileRetentionInTx`);
  `purgeClientFilesPastPeriod` (nightly) deletes the other uploads and the
  firm's template files, only once the request or its audit is over, leaving
  name and date on the row. The client is never given a date. A job that
  deletes by a date or a period asks again in the transaction that deletes:
  the period through `heldPeriodInTx` (after a request's own lock), and
  a lapsed evidence row under its lock.
