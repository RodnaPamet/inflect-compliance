# Infleqt Audit

> **Status: living design** — a product for audit firms, carved out of Inflect
> Compliance by an edition setting on the firm's organization, in the same app. The **Current state** section is true
> today. The **Roadmap** section is the plan, one pull request per subphase,
> each a sub-issue of tracking issue #6220. If the code contradicts a fact
> here, the code wins and the pull request that finds it corrects this
> document.

## Current state (true today)

**The first release is built, and no audit firm uses it.** What waits for the
owner is in [Before the first firm](#before-the-first-firm).

- **The setting** (0b, #6271). An organization has a product edition,
  `COMPLIANCE` by default. Only the platform operator changes it, with the
  platform key (`POST /api/admin/organizations/:slug/edition`), and every change
  is a row on the organization's audit trail.
- **The gates** (0b). In a workspace under an `AUDIT` organization only the
  pages and API routes listed in `src/lib/edition/edition.ts` are reachable. The
  edge refuses the rest from the session's claim; the API context builders and
  the app layout refuse it from the database, for a session and an API key.
- **Navigation** (0c). In such a workspace the side menu, the command palette,
  the admin hub, search results and the notification list offer only what the
  edition lists.
- **Branding and sign-up** (0d). Such a workspace's side menu shows the
  Infleqt Audit name and mark, and its own email defaults to that name and to
  `AUDIT_EDITION_SMTP_FROM` (the deployment sender while that is unset). On an
  Infleqt Audit host (`AUDIT_EDITION_HOSTS`, `audit.infleqt.io` by default) the
  sign-in page carries that name and mark and offers no "create your
  organization": the register route refuses one there
  (`SIGN_UP_BY_INVITATION_ONLY`), and an invitation's account still registers.
  Verification and password-reset emails asked for on that host carry its name
  and link to it. What a signed-in person may reach is the organization's
  edition, never the host.
- **Only audit firms on the audit address** (decision 202). On an Infleqt Audit
  host the workspace list offers audit firms and their clients only, and an
  ordinary workspace or organization opens in the main product, on `APP_URL`,
  where the person signs in separately
  (`src/lib/edition/audit-address.ts`, asked by the two layouts, `/tenants` and
  `/no-tenant`). Somebody with no audit firm is told so, with a link there. The
  second-factor pages of an ordinary workspace stay for a person who also has an
  audit firm, because the code can be owed to that workspace. An audit firm
  still opens on the main address, and the API answers alike on both.
- **Sign-in on the audit domain** (5a, #6246). A sign-in started on a
  configured audit host ends on it, by every method: NextAuth answers on the
  host the request came in on when that host is EXACTLY one of
  `AUDIT_EDITION_HOSTS` (`handleNextAuthRequest`, `signInOrigin`), so Google
  and Microsoft are sent back to it, and a workspace's SSO round trip runs on
  it (`signInBaseUrl`). Any other host keeps `NEXTAUTH_URL` / `APP_URL`. Each
  host keeps its own session cookie.
- **No AI** (0d). Every AI route is outside the edition, the app shows no
  assistant to such a workspace, and the AI feature gate refuses it
  (`AI_NOT_IN_EDITION`) whatever its own AI switches say.
- **The domain on the VM** (5a, #6246, decision 180). The repo Caddyfile
  has a site block for `audit.infleqt.io` with the same body as
  `app.inflect.bg`. The owner added its DNS record on 2026-12-29 and
  `caddy-apply` got its certificate the same day, so it is live, and every
  apply checks it with the other origins.
  The `VM check` action `audit-domain` says whether the name points at the VM
  and answers, and shows the app's settings for the domain (the senders' domains
  among them) as shapes.
- **Side doors** (0H). The surfaces that reach a workspace without a tenant
  context — MCP and its token exchange, A2A, device-agent reports, the public
  trust center and its download links, public vendor questionnaires,
  integration webhooks, OAuth callbacks and grant endpoints — refuse an
  audit-edition workspace, and so does every agent-run start
  (`EDITION_SIDE_DOORS`). A slug or token lookup finds no such workspace, so it
  gets the answer an unknown one gets. This matters for an organization
  switched to the audit edition with these already set up; a new firm cannot
  set any of them up. The calendar's OAuth callbacks stay open: Calendar is in
  the edition.
- **Proof** (0H). `tests/unit/edition-route-walk.test.ts` walks every page and
  API route on disk through the real middleware as each role, with and without
  the edition, and through the API and layout gates; it holds every tenant route
  to a context builder and every other API directory and public page tree to a
  classification. `tests/integration/edition-side-doors.test.ts` proves each side
  door against the database. Only the platform operator's route writes the
  edition (`tests/guards/product-edition-single-writer.test.ts`).
- **Email from the audit domain** (5a, #6246, decisions 182 and 183). Every
  email about an audit firm's workspace links to the audit domain: the
  templates still link against `APP_URL`, and the send moves each of those
  links to the first host on `AUDIT_EDITION_HOSTS` (`rebaseAppLinks`, in
  `processOutbox` for every queued email, and in the invitation email for a
  workspace or an organization of an audit firm). Only the deployment's own
  origin followed by `/` moves; another site's link never does, and a
  workspace whose edition cannot be read keeps `APP_URL`. An audit firm's
  invitation leaves from `AUDIT_EDITION_SMTP_FROM`, as its workspace email
  already does.
- **The firm's console** (1a). An audit firm's organization console keeps
  its home (the firm dashboard since 4b), Clients, Members, Settings and the
  audit log; the edge (from the session's
  organization claim), `getOrgCtx` and the organization layout refuse the
  rest, and its menu offers only those. Clients lists each client with its
  financial year end. A firm Owner or Admin opens a client (`canCreateTenants`)
  with its year end and no framework; removing one stays the Owner's. Settings
  shows the firm, and none of the AI switches.
- **Staff on clients** (1b). A firm's staff are its members with the Reader
  role. A firm Owner or Admin puts one on a client from the client's Team
  panel in Clients, which makes them an Auditor in the client's workspace,
  tagged with the firm (`usecases/firm-client-team.ts`). A staff member sees
  only the clients they are on. Taking them off ends their membership at once
  (after the panel's undo window), and so do leaving the firm and promotion to
  Owner or Admin, which gives every client through the organization instead.
- **Role names** (1c). In an audit firm the roles read Partner, Manager and
  Auditor (Партньор, Мениджър, Одитор): the user menu, the switchers, the
  members pages and pickers, the permission matrix, the invitation pages and
  emails, and the firm's audit log (`src/lib/edition/roles.ts`). A firm's
  workspace holds only those roles and the External auditor: the role change,
  invitations and custom-role assignment refuse Editor, Reader and AI admin
  (`ROLE_NOT_IN_EDITION`); SCIM writes Auditor where it resolved Reader or
  Editor; an Entra or SCIM group mapping to such a role decides nothing; SSO
  just-in-time provisioning creates no membership there.
- **Year-on-year** (1d). A client's workspace stays open across years and
  holds a new audit each year. In an audit firm's workspace the requests panel
  on an audit offers "Copy from a prior audit" to someone doing fieldwork on an
  audit still open: pick the earlier audit (the newest other one comes first),
  untick what this year does not need (a cancelled request starts unticked),
  and each chosen request becomes a draft here
  (`copyEvidenceRequestsForward` in `usecases/audit-evidence-requests.ts`,
  `POST …/audits/evidence-requests/copy-forward`). A draft keeps the title, the
  description, the control while it is not deleted, and the people while they
  still qualify for their side; the copier is always a requester. Nothing of
  last year's answer comes with it: no due date, evidence, response, decision
  or checklist item. A title already in the audit is skipped, so copying twice
  is harmless, and the result names each person left out and each control
  dropped. A draft tells nobody. Each copy's audit row names the request it
  came from. Inflect Compliance offers none of it and its API refuses
  (`NOT_IN_EDITION`).
- **Isolation and owners** (1H). `tests/integration/edition-firm-isolation.test.ts`
  holds two audit firms with two clients each against the database: a firm's
  people reach neither the other firm's console, nor its workspaces, teams or
  records; a staff auditor reaches only the clients they are on, and loses one
  the moment they are taken off; the last firm owner and each client's last
  Owner cannot be demoted or removed. A partner or manager who opened clients
  leaves the firm without them: the person removing them becomes Owner of each
  client the leaver was the only Owner of, and the leaver's Owner membership
  goes, in the removal's transaction, audited per client
  (`FIRM_CLIENT_OWNERSHIP_HANDED_OVER`). A partner who owns clients cannot
  remove themselves (`CLIENT_OWNERSHIP_NEEDS_HANDOVER`). Inflect Compliance
  behaves as before.
- **The Client role** (2a, deploy 1 of 2; 2c, deploy 2). `Role` has a
  `CLIENT` value, last in the enum, for a person at the audited company. It
  holds no permission and sits on rung 0, as the External auditor does. It
  reaches only `/t/<slug>/client`, GET `/api/t/<slug>/client/**` and the writes
  its pages make (`CLIENT_WRITE_TEMPLATES`), plus the MFA challenge and
  enrolment, held three times: the edge
  (`checkClientAccess`), `getTenantCtx` / `getLegacyCtx` (`CLIENT_SCOPE`), and
  the `(app)` layout, which sends it to its own namespace. The namespace has its
  own context builder, `getClientCtx`, which admits only a Client of an audit
  edition workspace (`NOT_CLIENT`, `NOT_IN_EDITION`) and refuses an API key,
  and its own frame (3a).
  It is in both built-in-scope CHECKs (so never a custom role), never group
  mapped, picked by no job actor picker, and never moved into a firm role on
  the members page or by a campaign (`CLIENT_MEMBERSHIP_STAYS_CLIENT`). No
  role change, SCIM, Entra mapping or JIT path accepts it, and a firm
  invitation never lands on a Client's membership.
- **The client invitation** (2c, the one writer). A partner or manager of the
  firm invites a person at the audited company from the Client people section
  of the client workspace's Members page, choosing their level; only an audit
  edition workspace offers or accepts it. `TenantInvite.clientLevel` carries
  the level (set exactly when the role is `CLIENT`, held by a CHECK) and
  redemption, by the link or at sign-in, makes the CLIENT membership at that
  level. Somebody who already belongs to the workspace in another role is
  refused, at the invitation and again at redemption. The same section changes
  a Client's level in place, audited. The invitation email is written in the
  inviter's language.
- **A Client always signs in with MFA** (2d). A Client membership is held to
  a Required MFA policy whatever its workspace's own setting says, after every
  sign-in method, SSO included: sign-in holds the session at the workspace's
  challenge, and a Client with no authenticator enrols first. The rule is read
  off the session's own membership claim, so a failed policy read cannot let a
  Client through. A partner or manager resets a Client's authenticator from
  the Client people section, and the Security page says the setting does not
  apply to Clients.
- **Client levels and scope** (2b). A Client's membership carries a level,
  `MANAGER` or `CONTRIBUTOR` (`TenantMembership.clientLevel`, set exactly when
  the role is `CLIENT`, held by a CHECK), which `getClientCtx` reads fresh onto
  `ctx.client`. One module decides what a Client reads and does
  (`src/lib/client/scope-rules.ts`, thrown on by
  `src/app-layer/policies/client-scope.ts`): it reads only requests out with
  the company (Open, Submitted, Returned, Accepted); a manager reads all of
  them and a contributor only those asked of it; linking, submitting and
  commenting are for the person a request is asked of; a manager adds
  colleagues to a request while the company is answering, and adding never
  takes anyone off. A request a Client does not see reads as missing. An
  active Client is a person a request can be sent to, without holding the
  evidence permissions.
- **The Client role is hardened** (2H). The census of who writes the role
  reads `prisma/` and `scripts/` as well as `src/`, so the only writer outside
  the invitation is the dev and CI seed, never built into the image. A test
  runs the real middleware as a Client over every route and page on disk,
  including the organization console and the top-level APIs: everything it
  reaches outside its namespace is public, refused on the server by the
  context it builds (checked per handler, through the call graph), or a named
  page about the caller's own account. The nightly security scan signs in as
  a Client of the seed's audit firm (`client@acme.com`, workspace
  `acme-client`), passing its MFA challenge first. A guard holds that any code
  the Client's namespace reaches reads evidence only beside the request scope,
  and that the edge refuses a Client every general evidence and file route.
- **The client frame** (3a). A Client's pages sit in a frame of their own,
  beside the product's and never inside it. Its header leads with the client
  company's name and names the audit firm beside it as the auditor; it
  carries the English / Bulgarian switch, a link to the person's own account
  pages and a sign-out, and nothing of the auditor's product: no sidebar,
  bell, assistant or menu. Its one navigation link is Requests (3b).
- **The client's requests** (3b). A Client's home is one table of every
  evidence request it sees, soonest due first, filtered by status, audit,
  "asked of me" and overdue. A request's page shows what was asked, why it
  came back if it did, and what the company provided: files it uploaded and
  web links it added. These stay on the request alone until an auditor
  accepts it; the acceptance then puts each one into the evidence register,
  linked to the request. Whoever added an item may remove it while the
  request is Open or Returned and the item is not in the register yet; a
  removed upload is deleted. The person asked submits the answer, with an
  item or a note. Anybody asked, or a client manager, may recall a submitted
  request the auditors have not decided yet: it goes back to Open and the
  auditors are told. The request's discussion is the one the auditors write
  in. The auditor's request page lists the company's items, with download,
  as "Provided by the client". An upload is stored as a file of its
  own, and is read only by somebody who sees the request, on either side. A
  link's address is encrypted at rest.
- **Colleagues and the auditor's bell** (3c). A client manager adds
  colleagues to a request from its page: a picker of the company's active
  client users not on it yet. It only adds, and at most five people answer a
  request. Each person added is told on their bell. In an audit firm's client
  workspace, a request's auditors hear its status changes (submitted or taken
  back by the client, colleagues the client added, another auditor's
  acceptance or cancellation) only with their own switch on, on the
  notifications page; it is off by default. A comment's bell and every bell to
  the client are never held back. Inflect Compliance rings as before.
- **Asking the client** (3d). In an audit firm's client workspace a request
  is asked of the client's people alone: an active Client may be asked, and a
  member of the firm is refused, whatever their role can do. The "Asked of"
  picker offers exactly the people the server accepts. The all-requests list
  has its own Request button, for somebody doing fieldwork: it asks which of
  the workspace's open audits the request belongs to, newest first, then
  opens the audit's request form.
- **Telling the client** (3e). The client area has a bell of its own, and
  every bell to a client user, a comment on a request asked of them included,
  opens the client's own request page. A client user is emailed, in the
  workspace's language, when a request is asked of them, when it is returned
  to them for more (a reopened request too), and as it comes due: a week
  before, the day before and on the day. Auditors are not emailed for these;
  their bell is their notice. Every Monday morning a client user with
  requests waiting is emailed a summary of them, overdue first; somebody with
  nothing waiting gets nothing. The summary is the one client email they can
  switch off, under Email settings on their requests page.
- **Proved end to end** (3H). The upload says which kinds of file it takes
  before one is chosen; a file they refuse is never sent, and a refusal from
  the server is said in place in plain words. A file may be of any size
  (decision 189): one above 25 MB is sent in the background, in pieces, and an
  upload that was cut off goes on where it stopped. No upload is
  checked for viruses (decision 188): it can be opened on both sides at once. A
  file an earlier check found infected stays listed as flagged and cannot be
  opened, and the same file uploaded again is not kept, which only the person
  uploading is told. A browser test
  runs the whole exchange on every pull request, with two auditors and two
  client users, and finds the client frame reaching no draft and none of the
  firm's pages or APIs. A file a client user uploads is readable only through
  its own request: not through another request, not by somebody the request
  is not shared with, and not through the general evidence routes, which a
  client user is refused outright.
- **The audit dashboard** (4a). In an audit firm's client workspace the
  workspace dashboard is the dashboard of one audit: the newest one planned or
  in progress, or another chosen from a picker that keeps the choice in the
  address. It counts that audit's requests by status (drafts only for
  somebody doing fieldwork, as the request list shows them), the overdue ones
  (open or returned, past their due date), those waiting for the auditor's
  review, and those due in the next 30 days, soonest first; and the audit's
  open findings by severity, with the closed ones counted beside them. Each
  request figure opens the request list filtered to what it counted. A client
  with no audit yet is told so, never shown a dashboard of zeros.
- **The firm dashboard** (4b). An audit firm's organization home is its
  dashboard across clients, and the page the console opens on and sends a
  refused page back to. It lists the clients the Clients list gives the reader
  (every client for an Owner or Admin, the assigned ones for staff), each with
  its current audit (the newest planned or in progress) and that audit's
  requests overdue, waiting for review, due in the next 30 days and still
  open, and its open findings; above them, firm totals over the clients
  counted. Drafts are never counted, so the figures are what clients have
  been asked. The figures are read in each client's workspace only where the
  reader holds a membership that reads audits; a client without one, or
  without an open audit, says so in its row and counts in no total, and a
  firm with no client counted shows no totals at all. Most overdue first;
  each row opens that client's audit dashboard on the audit it counted.
- **The client dashboard** (4c). A client user's home carries their
  dashboard above the request list. It counts the requests their scope shows
  in every planned or in-progress audit together: waiting for an answer (open
  or returned), overdue, due in the next 30 days, with the auditor and
  accepted, and lists the returned requests and those due soon, soonest
  first, each opening the request. A manager switches between the company's
  requests (the default) and those asked of them, kept in the address; a
  contributor's are always their own. With nothing asked in an open audit it
  says so in words, never as zeros.
- **The dashboards at volume** (4H). Every figure of the three dashboards is
  checked against seeded rows by the dashboards' own rules, at the volume
  decision 93 sets: a firm of 20 clients with 200 requests each, one of them
  with 1,000. Each dashboard's read makes the same number of database
  statements at that volume as over a handful of rows, counted rather than
  timed, and finishes inside a generous time ceiling. A browser test opens
  each dashboard on the seed's audit firm, first before any audit (each says
  so, none shows zeros) and then with an overdue request, one due soon and a
  draft.
- **The request screens, rebuilt for speed** (4Ua to 4Up). Both sides read
  requests grouped by audit, with My Day beside the list, and open each on one
  page: its details, its documents, its discussion and its history. The firm
  adds notes, tags, template files, three fields it names itself, a primary
  person on each side, a release date, related requests, a bell per request
  and restrictions on the client, and changes wording across an audit with
  find and replace. A client describes each file it adds. Both sides save the
  list as an Excel file.
- **Those screens hardened** (4UH). They hold on a 360 px phone in both
  languages, measured by a browser test. Every act on a request is shown
  refused to a client user, to a sibling client workspace of the same firm and
  to somebody not asked, with nothing changed, and every answer a client gets
  is held to an exact list of fields. The exchange between a firm and its
  client runs whole in a browser.
- **How long client files are kept** (decision 24). On a client workspace's
  Members page a partner or manager sets a period of 1 to 15 years, counted
  from the upload. Files on finished requests and the firm's templates are
  deleted when it passes; accepted files follow the evidence retention flow.
  Without a period they are kept. The client is not shown the period.
- **Help guides** (5b, #6247). The product's help site has an Infleqt Audit
  section with step-by-step guides in English and Bulgarian, one set for the audit firm's
  people and one for the client's. An audit firm's account menu, in a client
  workspace and in the organization console, carries a Help row that opens the
  firm's guides in a new tab, and the client frame's header a Help link to the
  client's (`src/lib/edition/help-links.ts`). An Inflect Compliance frame has
  no Help row. The links open the guides in the reader's language.
- **Setting up a firm by hand** (5c, #6248). The runbook
  [Setting up an audit firm by hand](runbooks/infleqt-audit-first-firm.md)
  takes the operator from the domain and the sender address, through the
  organization, its edition and its partner, to a client's first submitted
  answer, with a checklist and how to undo each step.
- **Reviewed for security** (5H, #6249). What was examined, found, fixed and
  accepted is in
  [the security review](security/infleqt-audit-security-review.md). `VM check`
  with `firm-leavers` counts the people who left an audit firm before 26 December
  2026 and still open one of its clients.
- **Backed up** (5H). The nightly database backup holds every table of the
  exchange. The clients' files are copied by continuous backup, on since 28
  December 2026, whose restore passed its drill that day
  ([what is covered](disaster-recovery.md#what-the-backups-hold-of-the-client-exchange)).
- **Unchanged for everyone else.** A workspace under a `COMPLIANCE`
  organization, or with no organization, is Inflect Compliance as before. The
  request list, page and form are shared; what 4Ud to 4Up add to them is an
  audit firm's only (decision 168).

Everything else in the roadmap below is unbuilt, except the first two parts of
Phase 6: the data sets of an audit (6a) and importing a client's file into one
(6b). What it stands on exists in
Inflect Compliance and is described in `docs/auditor-workspace-design.md`:
audits and their subpages, fieldwork by the Auditor role, findings review,
comments, and evidence requests with their screens, notifications and due
reminders. Organizations hold workspaces, and the External auditor role shows
how a role is confined to its own pages.

## What it is

Auditors plan and run an audit, test controls, ask the client for evidence and
analyse the client's inventory and product margins. The client's people see
only the requests asked of their company and a dashboard of them.

## Owner decisions (2026-12-10)


| # | Decision |
| --- | --- |
| 1 | Same codebase, same repository, same running app as Inflect Compliance. An edition setting on the firm's organization hides everything outside the audit product for that firm's people. No fork and no second deployment. |
| 2 | Same VM and database as Inflect Compliance (decided 2026-12-10, replacing an earlier choice of a new VM). Clients are kept apart as every workspace already is, by tenant isolation in the database. A second domain points at the same app. Accepted with it: an Inflect outage or bad deploy takes Infleqt Audit down too, the AI features are switched off for audit firms and not absent, and moving a firm to its own server later is a data migration. |
| 3 | The audit firm is the organization. Each client is one workspace, kept open across years with a new audit each year. |
| 4 | Inflect Compliance keeps its audit features unchanged. Both products get the same fixes. |
| 5 | Financial and operational audits. Auditors keep Audits (all subpages), Controls, Risks, Frameworks, Inventory, Evidence, Findings, Tasks, Calendar and Reports. |
| 6 | Hidden for an audit-edition organization: AI agents and Ask, AI systems, Vulnerabilities, NIS2, Assets, Policies, Vendors, Incidents, Processes and the rest of the security pages. |
| 7 | Firm staff reuse existing roles, relabelled: Owner and Admin (partner, manager), Auditor (staff). |
| 8 | A new Client role in its own frame, at two levels. A Client manager sees all of the company's requests and reassigns among colleagues. A Client contributor sees only requests asked of them. |
| 9 | Client users always enrol MFA. Only a firm Owner or Admin invites them. |
| 10 | A new audit dashboard replaces the compliance dashboard, with a client view. |
| 11 | Inventory is a new stock register per audit, not the Assets page relabelled. |
| 12 | Client data arrives as files answering an evidence request. ERP connectors come in a later phase. |
| 13 | Inventory covers four procedures: stock count against book, valuation, slow-moving and obsolete stock, cut-off and roll-forward. |
| 14 | Profitability ships as full analytics: margins, exceptions, trends, product-group drill-down, comparison between audits. |
| 15 | Data size: up to a few million rows per audit. |
| 16 | First release is the exchange alone (Phases 0 to 5). Inventory and profitability follow. |
| 17 | You set up each firm by hand and invoice outside the product. No public sign-up, no Stripe. |
| 18 | English and Bulgarian from the first release, client pages and emails included. |
| 19 | One Client role with a level (manager or contributor) on the membership, not two roles. |
| 20 | Partners and managers reach every client through the organization. A staff auditor is added to each client workspace they work on and sees no others. |
| 21 | Comments on an evidence request are visible to both sides. Auditors' private discussion stays on findings, controls and checklist items, which the client never sees. |
| 22 | A client user sees the names of the auditors who ask and comment. |
| 23 | A new client workspace starts with no framework; the auditor installs what the engagement needs. |
| 24 | The firm sets a retention period per client workspace for uploaded files, using the existing evidence retention flow. |
| 25 | The product runs on its own domain. The name is not chosen; it stays a setting until Phase 5. |
| 26 | Analyses run in the product's own Postgres on summary tables filled by background jobs. |
| 27 | No engagement-closing flow: workspaces stay open across years, and removing a client is the existing workspace deletion. |
| 28 | (1a) An audit firm's organization console keeps Clients, Members, Settings and the audit log. The portfolio dashboard, the cross-workspace roll-ups and Initiatives are refused for it, as hidden workspace pages are. |
| 29 | (1a) A firm Owner or Admin may open a client. Removing one stays the Owner's. |
| 30 | (1a) The new-client form asks the client's financial year end. |
| 31 | (1b) A staff auditor is a member of the firm with the Reader role. Assigning one to a client makes them an Auditor in that client's workspace. |
| 32 | (1b) A firm Owner or Admin assigns staff from a Team panel on the client's row in Clients, picking from the firm's staff. |
| 33 | (1b) Taking a staff member off a client removes their access at once. So do leaving the firm and promotion to its Owners or Admins, who reach every client through the organization. |
| 34 | (1c) The roles are named by the firm's words: Owner is Partner and Admin is Manager, in the firm's console and in a client workspace; the firm's Reader and a workspace Auditor are Auditor. A firm partner shows as Manager in a client someone else opened. |
| 35 | (1c) In Bulgarian: Партньор, Мениджър, Одитор. |
| 36 | (1c) An audit firm's workspace holds Partner, Manager and Auditor only (and the External auditor). The pickers offer those, and every writer of a membership role refuses Editor, Reader and AI admin there. |
| 37 | (1d) An auditor copies a prior audit's requests from a "Copy from a prior audit" button on the audit's requests panel, choosing the earlier audit and which of its requests to copy. |
| 38 | (1d) Each copy is a draft keeping the title, description, control and the people who still qualify; people who no longer qualify are dropped and named in the result. No due date, evidence, response or checklist item is copied. |
| 39 | (1d) Copy-forward is Infleqt Audit's only; Inflect Compliance behaves as before. |
| 40 | (1d) A request whose title is already in the audit is skipped, as the CSV import does. |
| 41 | (1H) A partner who opened clients leaves the firm without them: the partner or manager removing them becomes each such client's Owner, and the leaver's membership goes. |
| 42 | (2a) A Client's pages live at `/t/<slug>/client`, and their API at `/api/t/<slug>/client`. |
| 43 | (2a) The role is labelled Client, in Bulgarian Клиент. |
| 44 | (2b) A Client sees a request from Open onward: Open, Submitted, Returned and Accepted. A draft stays the auditors' own, and a cancelled request disappears from the client's view. |
| 45 | (2b) Anyone on the client side a request is asked of may submit it, contributor or manager. |
| 46 | (2b) On a request not asked of them, a Client manager reads it and adds colleagues to it; to act on it, they add themselves. |
| 47 | (2b) A manager's reassignment only adds people: nobody already on the request is taken off. |
| 48 | (2c) Clients are invited, and listed, in a Client people section of the client workspace's Members page. |
| 49 | (2c) A partner or manager changes a Client's level, manager or contributor, in place, and the change is audited. |
| 50 | (2c) The client invitation email is written in the inviter's language, not the workspace's default. |
| 51 | (2c) Somebody who already belongs to the workspace in another role is refused a client invitation: one person is never both the firm's and the client's in one workspace. |
| 52 | (2d) A Client is asked for Inflect's own MFA code after every sign-in method, SSO included. |
| 53 | (2d) A partner or manager (anyone holding the members key) resets a Client's MFA, from the Client people section. |
| 54 | (2H) The nightly security scan's Client belongs to an audit firm the seed creates for it, apart from the compliance seed workspace, so the other roles scan what they scanned before. |
| 55 | (2H) Evidence reaching a Client only through its request is a guard now; the behaviour (an upload, and who can and cannot read it) is proved in 3H, once uploads exist. |
| 56 | (2H) The confinement test covers every route and page on disk, not only the tenant ones: whatever a Client reaches outside its namespace is public or checks its own credential. |
| 57 | (3a) The client frame leads with the client company's name; the audit firm is named beside it as the auditor. |
| 58 | (3a) The client frame carries the English / Bulgarian switch in its header. |
| 59 | (3a) The client frame links to the person's own account pages (name, avatar, password). |
| 60 | (3a) The client frame gets its navigation in 3b, with the pages it leads to, so no link points at a page that does not exist yet. |
| 61 | (3b) A Client's "link" is a web link: a URL and a short title, held on the request it answers. |
| 62 | (3b) What a Client uploads or links is held on the request alone, and reaches the evidence register only when an auditor accepts the request. |
| 63 | (3b) A Client may recall a submitted request: anybody it is asked of, or a client manager, while it is Submitted. Recalling puts it back to Open, is audited, and tells the auditors. |
| 64 | (3b) Only the person who added an item removes it, while the request is Open or Returned; a removed upload is deleted. |
| 65 | (3b) The Client's request list is one table with filters (status, audit, asked of me), sorted by due date. |
| 66 | (3b) The auditor's request page lists what the client provided, with download, as "Provided by the client"; accepting the request moves each item into the evidence register, linked to the request. |
| 67 | (3c) A colleague a client manager adds to a request is told on their bell at once, as an auditor's addition tells them; the email comes with the other client emails in 3e. |
| 68 | (3c) A client manager adds colleagues on the request page, one request at a time. |
| 69 | (3c) Each auditor has one switch of their own for request status-change bells, this one included, off by default. A new discussion or a comment, from the client or anybody else, always rings and cannot be switched off. Bells to the client are not held back. |
| 70 | (3c) The switch belongs to Infleqt Audit only; Inflect Compliance rings its requesters as before. |
| 71 | (3d) In an audit firm's client workspace a request is asked of Client users only, and the server refuses anybody else; Inflect Compliance asks whoever can upload evidence, as before. |
| 72 | (3d) The all-requests list's Request button offers the workspace's open audits only. |
| 73 | (3e) A client user is emailed when a request is opened for them, returned for more, and as it comes due (a week, a day, the day itself). Accepted, cancelled and comments stay on the bell. |
| 74 | (3e) Emails to a client user are in the workspace's default language, as every email is. |
| 75 | (3e) A client user gets a summary of what waits for them every Monday morning, only when something does. |
| 76 | (3e) The summary is the one client email its reader can switch off; the request emails always go. |
| 77 | (3H) The upload states its limits, the largest size and the accepted kinds, before a file is chosen, and again when a file is refused. |
| 78 | (3H, superseded by decision 188) When the virus scan flags an upload, only the client user uploading is told, plainly, that the file was not kept. Auditors are not notified; the audit log records it as before. |
| 79 | (3H, superseded by decision 188) When the virus scanner cannot be reached, the upload is kept and shown to the client and the auditors as waiting for its safety check; in strict mode nobody can open it until a check clears it. |
| 80 | (3H) The browser test of the whole exchange runs on every pull request, in the normal E2E suite. |
| 81 | (4a) In an audit firm's client workspace the workspace dashboard is the audit dashboard; Inflect Compliance keeps its dashboard. |
| 82 | (4a) The dashboard shows one audit: the newest planned or in progress by default, any other from a picker kept in the address. |
| 83 | (4a) Findings by severity are the audit's open findings, with the closed ones counted beside them. |
| 84 | (4a) "Due soon" looks 30 days ahead: open or returned requests due from today, soonest first. |
| 85 | (4b) The organization home of an audit firm is the firm dashboard, and the console's default page. |
| 86 | (4b) The firm dashboard lists the clients the Clients list gives the reader: every client for the firm's Owners and Admins, the assigned ones for staff. |
| 87 | (4b) Each client is counted by its current audit, the newest planned or in progress; a client whose audits are all completed counts in no total. |
| 88 | (4b) Firm totals (overdue, awaiting review, due in 30 days, open critical and high findings) above one row per client with the same figures, most overdue first, each opening that client's audit dashboard; drafts are not counted. |
| 89 | (4c) A client user's dashboard sits above the request list on their home. |
| 90 | (4c) A client manager switches between the company's requests (the default) and those asked of them, kept in the address; a contributor sees their own. |
| 91 | (4c) The client dashboard counts every planned or in-progress audit together. |
| 92 | (4c) It shows waiting for an answer, overdue, due in 30 days (listed), returned (listed, each linked), with the auditor and accepted. |
| 93 | (4H) The dashboards are held at 1,000 requests in one client's audit and 200 in each of 20 clients for the firm. |
| 94 | (4H) "Holds" means a fixed number of database statements whatever the volume, counted, plus a generous time ceiling at volume. |
| 95 | (4H) A dashboard too slow at that volume may gain database indexes, in a migration with its rollback plan and risk assessment. |
| 96 | (4H) Each of the three dashboards has a browser test. |
| 97 | (4U) Before the first release the request screens are redesigned so that a client user finds and answers a request quickly. They follow the interaction patterns of an established audit-exchange portal, drawn in Inflect's own design system; nothing of that portal's branding is copied. |
| 98 | (4U) The screens that exist are redesigned first (list, request page, new-request form, My Day); the new features follow, one pull request each. |
| 99 | (4U) Twelve features join the request: notes, template files, three firm-named fields, tags, a primary owner and a primary requestee, a release date, following, per-request restrictions, a description on each uploaded file, export with details, related requests, and find and replace. |
| 100 | (4Ua) Both request lists group requests by audit, in folding sections that all start open. |
| 101 | (4Ua) Accepted requests are hidden until "Show accepted" is on (on the auditor's list, cancelled ones too); a status filter that names them shows them. |
| 102 | (4Ua) Each row reads "number - title" as one link with the request's description beneath it; "Show details" (on by default) hides the descriptions. |
| 103 | (4Ua) "My requests" and "Team requests": for a client user, asked of me or the company's (a manager's choice, the company's by default); for an auditor, the requests I ask or am asked, or every one I may see. On a client's home the same switch moves the dashboard. |
| 104 | (4Ua) The auditor's request list is one list for Inflect Compliance and Infleqt Audit: the 4Ua layout applies to both products. |
| 105 | (4Ub) A request opens as its own page, with its own address, as before. |
| 106 | (4Ub) The request page is a column of the request's facts (audit, number, due date, who asks, who is asked) beside the description in a folding panel and tabs for the documents, the discussion and the history; on a phone the column stacks above. |
| 107 | (4Ub) The header carries the one next step (Submit for a client; Accept, with Return beside it, on a submitted request; Open on a draft) and puts everything else (Edit, Cancel, Recall) in a "More" menu. |
| 108 | (4Ub) A client user sees the request's history (sent, submitted, returned with its reason, accepted), with who took each step by name, auditors included, as the auditors see it. |
| 109 | (4Uc) A new request is written on a page of its own, in sections (the request, its people; files and the firm's fields join it later); the audit is chosen at the top, or fixed when the person started from an audit. |
| 110 | (4Uc) Saving returns to where the person started, unless "Add another after saving" is ticked: then the audit and the people stay and the rest is cleared. |
| 111 | (4Uc) Editing a request uses the same page, filled in, at an address of its own. |
| 112 | (4Ud) My Day is a column beside the request list, for the auditor and the client, that folds away and is remembered folded; on a narrower screen it is a line of counts above the list that opens it in full. |
| 113 | (4Ud) An auditor's My Day is the requests they ask or are asked that are with the client, plus a group of their own: the submitted requests they ask, waiting for their decision. A client user's is the requests asked of them, whatever the company view. |
| 114 | (4Ud) Working days are Monday to Friday less the Bulgarian public holidays (Orthodox Easter computed each year, a holiday on a weekend carried to the next working day), from a table in the code with no setting. |
| 115 | (4Ud) "Today" is the person's own day, in the time zone they keep on the notifications page (Europe/Sofia until they choose another). |
| 116 | (4Ue) A request's notes are the firm's only: a client user never sees them, on any page, export, email or bell. |
| 117 | (4Ue) Notes are a dated list: each note keeps its author and the time written; its author alone edits it (marked edited) or deletes it. |
| 118 | (4Ue) Anybody on the firm side doing audit fieldwork who can see the request reads and writes its notes, not only its requesters. |
| 119 | (4Ue) Notes sit beside the description on the request page; the request list shows how many a request has, with its details. |
| 120 | (4Uf) Template files are added and removed by anybody who may edit the request, while it is Draft, Open or Returned; once it is Submitted or Accepted they stay as they are. |
| 121 | (4Uf) Templates can be chosen on the request form as well as on the request page; they are attached when the form is saved, and a file that does not go through is named and can be added again on the request page. |
| 122 | (4Uf) The copy-forward dialog has a switch, on by default, that brings each request's template files with its copy. |
| 123 | (4Uf) Downloading a template writes no audit-log row and nobody is shown who downloaded it; the file-egress security ledger still records it, as it does every file that leaves. |
| 124 | (4Ug) The three request fields are named once for the whole firm and used in every client workspace, so a value means the same across clients. |
| 125 | (4Ug) Only the firm's owners and admins (partners and managers) name the fields and keep their lists; auditors pick values on requests. |
| 126 | (4Ug) A field holds one value from its list, or none. A value is retired, never deleted: requests that have it keep it, and it is no longer offered. |
| 127 | (4Ug) Client users see the values on their list and request page, read only; only the firm sets them. |
| 128 | (4Uh) Tags belong to each client workspace: typed on a request, and offered again from the tags that workspace's requests already carry, never another client's. |
| 129 | (4Uh) Tags are the firm's own working labels: client users never see them, on any page. |
| 130 | (4Uh) Anybody on the firm side doing audit fieldwork puts tags on a request or takes them off, at any status of the request, Accepted and Cancelled included. |
| 131 | (4Uh) Copying requests forward always brings their tags, with no switch in the dialog. |
| 132 | (4Ui) A primary owner and a primary requestee are a label and an order only: each is marked and listed first, and the list filters and sorts by them. Every requester and requestee still gets the same emails, bells, My Day entries and "My requests" matches. |
| 133 | (4Ui) Whenever a side of a request has anybody, exactly one of them is primary: the first person added unless somebody chooses another; when the primary leaves the side, the next person in order becomes primary. |
| 134 | (4Ui) Only the firm sets the primaries: whoever may edit the request's people, in the form and on the request page. A client user sees them and cannot change them. |
| 135 | (4Ui) The client sees which requester is the primary owner, as well as the primary requestee. |
| 136 | (4Uj) A release is the act of the person who scheduled it: the release job opens the draft as them, their authority read again on the day. If they have left, or can no longer open it, it stays a draft and its owners are told why. |
| 137 | (4Uj) A release date is a calendar day. The draft opens from 08:00 on that day in the deployment's notification time zone (Europe/Sofia), the hour the due reminders run. The earliest is tomorrow; a draft wanted today is opened now. |
| 138 | (4Uj) A release that cannot be done on its day (nobody asked, somebody no longer able to take part, the audit closed, the scheduler gone) is not retried: the draft stays a draft, its date is cleared, the day and the reason are kept on it, and its requesters and the scheduler hear of it on the bell. Setting a new date is a person's act. |
| 139 | (4Uj) Whether the release emails the people asked is chosen when it is scheduled, as the Open dialog asks; the bell rings either way. Email is the default. |
| 140 | (4Uj) Only somebody who could open a draft now may schedule it (the same rule as Open, asked when it is set and again on the day). Anybody who may edit the draft may take the date off. |
| 141 | (4Uj) A release date is set in the new and edit request form, on the request page (schedule, change, take off), and for many drafts of one audit at once from the list. |
| 142 | (4Uj) Copying a request forward never copies its release date: a date belongs to one year's fieldwork. |
| 143 | (4Uk) There is no "following": no list of followers, no filter of followed requests, no count. 4Uk is a bell switch on one request, each person's own. |
| 144 | (4Uk) The bell has three states. Default (nothing chosen) keeps today's rules. Everything brings every step and every comment of that request. Nothing brings nothing from it: no step, comment or due reminder. |
| 145 | (4Uk) Every firm person who can read the request has the switch, whether or not they ask or are asked it; each sets only their own. A client holds no bell: a client asked to answer is always told. |
| 146 | (4Uk) Everything beats the general status switch of decision 69 for that request; until a person chooses, the general switch still decides. Due reminders and a failed release are not steps, so Everything adds nobody to them, while Nothing silences them. |
| 147 | (4Uk) The switch sits in the request page's header only. A choice is never copied forward, and counts only while its person is still an active member who reads the request. |
| 148 | (4Ul) "Who sees it": when the firm switches it on, only the client users the request is asked of see it. A client manager it is not asked of does not, in the list, the page, the discussion, the dashboard or My Day. The firm's side is unchanged. |
| 149 | (4Ul) "Downloads": when switched on, a client user downloads only the files they uploaded themselves and the firm's template files; a colleague's upload shows by name only. The firm still downloads everything. A web link is not a file and stays as it is. |
| 150 | (4Ul) "Reassign": when switched on, no client user adds colleagues to the request; only the firm changes who it is asked of. Add colleagues is not offered, and the server refuses it. |
| 151 | (4Ul) Anyone at the firm who may edit the request sets them, in the form and on the request page, at any status before it is accepted (a submitted request included). All three start off, are copied forward, and every change is audited with what it was before and after. A client sees which apply and cannot change them. Audit edition only. |
| 152 | (4Um) Every item a client adds to a request takes a description, uploads and web links alike, since both are in the same Documents list. Up to 500 characters of plain text, refused rather than cut; blank is no description. It is encrypted at rest and never in an audit row. The firm's template files take none. |
| 153 | (4Um) The description is given when the item is added, and only the person who added it changes it, while the item could still be removed: the request Open or Returned and asked of them, the item not yet accepted. A colleague or a manager is refused, and the refusal is recorded. |
| 154 | (4Um) When the auditors accept the request, each item's description is copied into its new evidence record's description, followed by the request it answered. From then on it is frozen, by the server and by the database (which admits only a key-rotation re-wrap). |
| 155 | (4Um) When the firm keeps a request's files to their uploaders (decision 149), a colleague's file still shows its name and its description; only the download is held back. Both sides of the request see every description. |
| 156 | (4Un) The export is an Excel file, beside the auditors' CSV of one audit, which stays exactly as it was (Inflect Compliance and the import round trip unchanged). It has a Requests sheet, one row per request with its details, and a Documents sheet, one row per document on those requests. |
| 157 | (4Un) It holds exactly what the list shows: every filter, the search text, My or Team and Show accepted, across audits, in the list's order. A list too long for one export is refused with a reason, never cut short. |
| 158 | (4Un) A client user exports their own list too, as their scope and the request's restrictions let them see it. Never the firm's notes, tags or drafts. |
| 159 | (4Un) The firm's notes go in as a count per request; their text stays on the request page. |
| 160 | (4Uo) Any two requests of one client workspace can be related, whatever their audits (this year's beside last year's). Never across workspaces. |
| 161 | (4Uo) Related requests are the firm's working tool, like tags and notes: a client user never sees them, on any page, export, email or bell. Anybody at the firm doing fieldwork links and unlinks, at any status. |
| 162 | (4Uo) A link is two-way and carries no label: it shows on both requests, and unlinking from either side removes it. At most 20 a request; every link and unlink is audited. |
| 163 | (4Uo) Copying requests forward never copies their links: a link belongs to one year's fieldwork. |
| 164 | (4Up) Find and replace changes only the requests the edit rule lets the person change: their own, as a requester doing fieldwork, while a draft, open or returned, on a live audit. Every other request the text is in is listed as left as it is, with the reason. |
| 165 | (4Up) The text is found literally, never as a pattern, ignoring case unless "Match case" is set. A preview shows every request and its result before anything changes. |
| 166 | (4Up) Nobody is told, as for an edit of one request: each change is audited on its request, and the client sees the new wording when they open it. |
| 167 | (4Up) Find and replace is the audit edition's only, as copy forward and related requests are. |
| 168 | (4UH) My Day, notes, template files, tags, primary people, release dates, the per-request bell and the Excel export are the audit edition's only. The list, the request page and the form stay shared. What Inflect Compliance already stores of them stays, hidden, and a release date already set there still runs. |
| 169 | (4UH) The hardening ships as three pull requests: the defects; the edition gates, the phone and the Bulgarian wording; the refusal proofs and the browser test. On 22 December 2026 the second and the third were combined into one. |
| 170 | (4UH) In Bulgarian a request is "заявка". Asked by is "Поискана от", Asked of "Отправена към", sent to the client "Изпратена", submitted by the client "Подадена". |
| 171 | (4UH) A defect in code both products share is fixed in both. |
| 180 | (5a) `audit.infleqt.io` points at the existing VM and is served by the same web server and app as Inflect Compliance. The owner adds the DNS record. (168 to 179 are left to 4UH.) |
| 181 | (5a) Every sign-in method works on both domains: a sign-in started on one ends on it, and each host keeps its own session. The Google and Microsoft app registrations list both callback addresses. |
| 182 | (5a) Infleqt Audit email goes out from `noreply@infleqt.io`, set once the mail relay has verified `infleqt.io`. |
| 183 | (5a) Every email about an audit firm's workspace links to `audit.infleqt.io`. |
| 184 | (5b) The Infleqt Audit guides are a section of the existing help site, not a site of their own. |
| 185 | (5b) The guides are written in English first; the Bulgarian guides follow as their own pull request. |
| 186 | (5b) The guides are step-by-step how-tos: for the firm, setting up a client, inviting its people, sending and reviewing requests and following them; for the client, accepting the invitation, answering a request, adding colleagues and choosing emails. No page-by-page reference. |
| 187 | (5b) The product links to them: a Help row in the audit firm's account menu and a Help link in the client frame's header. |
| 188 | No virus check on uploads in either product (26 Dec 2026). |
| 189 | No limit on a file's size; large files go to a storage bucket in the EU (26 Dec 2026). |
| 190 | Somebody moved from partner or manager to Auditor hands their clients to whoever moved them, as when leaving. |
| 191 | (6) One refused row stops the whole import: nothing of the file is stored. The auditor gets the list of refused rows, each with its line, its column and the reason, and can download it. |
| 192 | (6) An import takes at most 3,000,000 rows from a CSV file and 200,000 from an Excel file, and a workspace holds at most 10,000,000. The old .xls format is refused by name. |
| 193 | (6) An imported dataset lives as long as its audit, also after the client's file it came from is deleted. |
| 194 | (6) Imported rows are stored without field encryption, under the workspace's row security, because the analyses add them up in the database. They never go into a log or the audit trail. |
| 195 | (6) The background worker gets 1 GB of memory instead of 768 MB, so a large import fits beside its other jobs. It ships as its own pull request. |
| 196 | (6) The production VM's disk is a balanced or SSD disk, so the large import (6c) is built for that. |
| 197 | (6d) A partner or a manager may remove the rows of a completed audit's datasets by hand. Its summaries stay. Nothing is removed by itself. |
| 198 | (7b) The stock count ships as two pull requests: first the day of the count in the warehouse, then the auditor's evaluation of it at the desk. |
| 199 | (7c) A cost in leva and a price in euro, or the other way round, may be compared at the fixed rate of 1.95583. Only this pair, and the page always says so. |
| 200 | (7d) An item is slow-moving after 180 days without an issue and obsolete after 365. New goods are protected: an item that came in recently and was never issued is neither. The auditor may change the days and switch the protection off. |
| 201 | (7) A registered auditor confirms the terms and the methods of the inventory work before firms rely on them. The owner has not named one yet, so the help guides do not call the methods confirmed. |
| 202 | `audit.infleqt.io` shows only audit firms and their clients. An ordinary workspace opens in the main app, with a sign-in there, and somebody with no audit firm sees a page that says so (29 Dec 2026). |
| 203 | (7b) A sample by value has a new random start in each step of the draw, from a seed anybody can repeat it with, so a list that repeats in a fixed order does no harm. Counts drawn before that keep the draw they have (29 Dec 2026). |

## Rules every step obeys


1. One pull request per subphase, each with tests that fail when the behaviour regresses.
2. Hidden means refused by the server: at the edge, in the page layout and in the API. Never only a missing menu item.
3. Inflect Compliance behaves exactly as before for every organization and workspace without the audit edition, including a workspace with no organization. Every phase's hardening proves it. The one exception is the evidence-request list, which both products share in its Phase 4U form (decision 104).
4. A new role or enum value lands in two deploys: every reader first, the writer second.
5. Client data is untrusted input: validated, rendered as text, never logged row by row. An uploaded file is not checked for viruses (decision 188), and it may be of any size (decision 189, `docs/cloud-storage.md`).
6. An import or analysis that is partial, truncated or empty is recorded as such with a named reason. It is never reported as complete, and zero rows is never a clean result.
7. Every new screen ships in English and Bulgarian and works on a 360 px phone.
8. If a step would have to deviate from this document, stop and ask.


## Roadmap (future direction)

Phases 0 to 5, with Phase 4U, are the first release. Each subphase is one pull request and one
issue.


### Phase 0: edition foundation

| Sub | What |
| --- | --- |
| 0a | This document committed as the design, a tracking issue and one issue per subphase. |
| 0b | The edition setting on the organization: one writer (the platform operator), one server-side reader, and a page and API allowlist per edition, enforced at the edge, in the app layout and in the API for every workspace under that organization. |
| 0c | The sidebar, command palette, search and notifications follow the allowlist. |
| 0d | Branding by edition and by host: name, logo, email sender and login page for the Infleqt Audit domain. AI features refused for an audit-edition organization, and no public sign-up on the Infleqt Audit domain. |
| 0H | Hardening: a test walks every page and API route on disk as each role in an audit-edition workspace and asserts everything off the allowlist is refused; a workspace of another organization, and one with no organization, is unchanged; the edition cannot be changed by a firm's own people. |

**Prompt:**
> Read `docs/infleqt-audit-roadmap.md`. Build Phase 0, one pull request per subphase, in order. Add a product edition on `Organization`, written only by the platform operator and read through a single reader. In a workspace whose organization has the `audit` edition, only the pages and API routes on the edition's allowlist are reachable; everything else is refused at the edge, in the `(app)` layout and in the API, and absent from navigation, the command palette and notifications. Brand the product by edition and by request host (name, logo, email sender, login page). Refuse every AI feature for an audit-edition organization and offer no public registration on the Infleqt Audit host. Finish with 0H: a test that enumerates every route on disk and proves the refusals, and proof that nothing changes for any other organization.

### Phase 1: firms and client workspaces

| Sub | What |
| --- | --- |
| 1a | An organization page for the firm: its client workspaces, with a "new client" action that creates the workspace with the client's financial year end and no framework (decision 23). |
| 1b | Assigning staff auditors to a client workspace from the organization page. |
| 1c | Role labels for this edition (Partner, Manager, Auditor) in both languages. |
| 1d | Year-on-year: a new audit each year in the same workspace, with prior-year requests available to copy forward as drafts. |
| 1H | Hardening: two-firm and two-client isolation tests (one firm never reads another's clients; a staff auditor reads only assigned clients); last-owner rules hold. |

**Prompt:**
> Build Phase 1 of `docs/infleqt-audit-roadmap.md`. The audit firm is an Organization and each client is a workspace under it. Add a firm page listing client workspaces with a create action, and a way for a firm Owner or Admin to assign staff auditors to a client. Relabel roles for the audit edition in English and Bulgarian. Let an auditor start a new year's audit by copying a prior audit's evidence requests forward as drafts. Finish with 1H: behavioural tests with two firms and two clients proving isolation.

### Phase 2: the Client role

| Sub | What |
| --- | --- |
| 2a | Deploy 1: the `CLIENT` role value and every reader. It holds no product permission and reaches only its own namespace, held at the edge, in the context builders and in the layout. No writer. |
| 2b | The client level (manager or contributor) and the scope rules: which requests each level reads, and who may link evidence, submit, comment and reassign. |
| 2c | Deploy 2: the one writer. A firm Owner or Admin invites a client user with a level; redemption creates the membership. |
| 2d | MFA is always required of a Client membership, whatever the workspace policy says. |
| 2H | Hardening: a census test of the role's writers; a confinement test running the real middleware over every route as a Client; a Client added to the nightly security scan's roles; evidence uploaded by a Client is reachable only through its request. |

**Prompt:**
> Build Phase 2 of `docs/infleqt-audit-roadmap.md`, following the two-deploy pattern used for `EXTERNAL_AUDITOR` (#6041 to #6044). Deploy 1 adds the `CLIENT` role as the enum's last value with every reader and gate and no writer. Then add the manager and contributor levels with one scope module that decides which evidence requests a Client reads and what it may do. Deploy 2 adds the single writer: an invitation by a firm Owner or Admin. A Client must be an eligible requestee without holding the general evidence permissions. Always require MFA of a Client. Finish with 2H.

### Phase 3: the exchange, for clients

| Sub | What |
| --- | --- |
| 3a | The client frame: its own layout with the firm's and client's names, a sign-out and nothing of the auditor's product. |
| 3b | Client pages: the request list (asked of me first; a manager sees all), the request page with upload, link, submit and comments. |
| 3c | A Client manager reassigns a request among the company's client users. |
| 3d | Auditor side: a "Request" button on the all-requests list that asks which audit; requestee pickers offer client users. |
| 3e | Emails and bell notifications for client users, in both languages; due-date reminders and the digest. |
| 3H | Hardening: a browser test of the whole exchange with two client users and two auditors; drafts, findings and controls proven unreachable from the client frame; upload limits and virus-scan refusals shown to the client clearly; a file a Client uploads to one request proved unreadable through any other request, by another Client, or by the general evidence routes (decision 55). |

**Prompt:**
> Build Phase 3 of `docs/infleqt-audit-roadmap.md`. Give the Client role its own frame and pages: a request list and a request page where a client user uploads or links evidence, comments and submits, all through the existing evidence-request usecase. Let a Client manager reassign a request among the company's client users. On the auditor side add a create button to `/audits/requests` and make client users selectable as requestees. Send the existing request notifications and reminders to client users in English and Bulgarian. Finish with 3H: a Playwright test of the full exchange and proof the client reaches nothing else.

### Phase 4: dashboards

| Sub | What |
| --- | --- |
| 4a | The audit dashboard for one client: requests by status, overdue, awaiting the auditor's review, findings by severity, upcoming due dates. |
| 4b | The firm dashboard across clients, on the organization page. |
| 4c | The client dashboard: what is asked of me, what is due, what was returned; a manager sees the whole company's. |
| 4H | Hardening: every figure is tested against seeded data, an empty state is never shown as "all done", and the dashboards hold with thousands of requests. |

**Prompt:**
> Build Phase 4 of `docs/infleqt-audit-roadmap.md` using `DashboardLayout` and the shared chart platform. In the audit edition the dashboard shows evidence-request and finding figures for the workspace; the organization page shows the same across the firm's clients; the client frame shows a Client's own view, scoped by the Phase 2 scope module. Finish with 4H: each figure asserted against seeded data, the empty case, and a query-count and timing check at volume.

### Phase 4U: request screens for speed

Decisions 97 to 99. The screens first, then the features, then the hardening.

| Sub | What |
| --- | --- |
| 4Ua | The request list, for the auditor and the client: requests grouped by audit in folding groups with a count; each row shows "number - title" as one link with the description beneath it; a status icon with its word; due date; "Show accepted" and "Show details" switches; "My requests" and "Team requests". |
| 4Ub | The request page: a header with the status, number, due date and the one next action (submit, accept, return); a details column (audit, number, title, due date, requesters, requestees); the description in a folding panel; tabs for the response documents (name, size, uploaded when and by whom), the discussion and the history. |
| 4Uc | The new-request form as one page in sections: the request, its files, its fields, its people. |
| 4Ud | My Day: a side panel, for the auditor and the client, of what is overdue, due today and due in the next seven days, each with the working days left. |
| 4Ue | Notes on a request, beside the description. |
| 4Uf | Template files the auditor attaches for the client to download. |
| 4Ug | Three fields the firm names and fills from its own lists; list columns and filters. |
| 4Uh | Tags on a request, created by typing; a filter. |
| 4Ui | A primary owner among the requesters and a primary requestee among the requestees. |
| 4Uj | A release date: a drafted request reaches the client on that day by itself. |
| 4Uk | A bell on a request: each firm person turns that request's notifications on (everything), off (nothing) or back to the usual rules (decisions 143-147). |
| 4Ul | Per-request restrictions on the client: only the people asked see it, client users download only their own files, clients add no colleagues (decisions 148-151). |
| 4Um | A description on each item a client adds, upload or web link, up to 500 characters; its adder changes it until the item is accepted, which copies it into the evidence register (decisions 152-155). |
| 4Un | Export of the request list with its details, as a spreadsheet (decisions 156-159). |
| 4Uo | Related requests, linked to each other and shown as a tab (decisions 160-163). |
| 4Up | Find and replace across an audit's request titles and descriptions (decisions 164-167). |
| 4UH | Hardening: every new screen on a 360 px phone and in both languages; each feature's refusals proved for a client user and for another client's workspace; a browser test of the redesigned exchange; Inflect Compliance unchanged. |

**Prompt:**
> Build Phase 4U of `docs/infleqt-audit-roadmap.md`, one pull request per subphase, in order. Redesign the evidence-request list, request page and new-request form, for auditors and client users, with the shared list, detail and form primitives, and add a My Day panel. Then add the twelve features one at a time, each through the evidence-request usecase, scoped for Clients by the Phase 2 scope module, with its migration's rollback plan and risk assessment. Copy no third party's branding. Finish with 4UH.

### Phase 5: first release

| Sub | What |
| --- | --- |
| 5a | The Infleqt Audit domain on the existing deployment: DNS, a certificate and a host entry in the web server, and the email sender for that domain. (Client files are not checked for viruses and have no size limit: decisions 188 and 189.) |
| 5b | Help pages for auditors and for clients, in both languages. |
| 5c | Setting up the first firm by hand: a written runbook. |
| 5H | Hardening: a security review of the edition and the Client role, a Client added to the security scans, a check that the existing backups cover the new data, memory and CPU measured on the shared VM with the exchange in use, and two recorded walkthroughs on the live product (an auditor's and a client's). |

**Prompt:**
> Build Phase 5 of `docs/infleqt-audit-roadmap.md`. Serve Infleqt Audit from the existing deployment on its own domain: add the host to the repo-canonical web server configuration and apply it through the `VM apply` workflow, and set the email sender for that domain. Write the help guides for auditors and clients and the runbook for setting up a firm. Finish with 5H: a security review, the scans with a Client role, the capacity measurement on the shared VM, and both walkthroughs recorded on the tracking issue.

**Where Phase 5 stands** (28 December 2026):

| Sub | Done | Open |
| --- | --- | --- |
| 5a | The code, the web server entry and the apply that waits for the DNS record | 1 to 3 below |
| 5b | The guides, in both languages | Nothing |
| 5c | The runbook | Nothing |
| 5H | The security review and its fixes, the Client in the nightly scan, the check of the backups | 4 to 7 below, and the decision after them |

#### Before the first firm

Only the owner can do these. The how is in
[the runbook](runbooks/infleqt-audit-first-firm.md).

1. **DNS:** done on 2026-12-29. `audit.infleqt.io` has its record and its
   certificate.
2. **Sign-in addresses:** the audit host's callback address in the Google and in
   the Microsoft app registration (decision 181).
3. **Mail sender:** `infleqt.io` verified at the mail relay, then
   `AUDIT_EDITION_SMTP_FROM` set (decision 182).
4. **Continuous backup:** `VM apply` with `continuous-backup-on` once more, for the
   newest scripts, then `Restore drill` with `mode: continuous`. It is on, and
   until that drill passes nothing shows it can be restored from.
5. **The files bucket:** [its runbook](runbooks/files-bucket.md). Until then files
   are on the server's disk, and one that would leave less than 10 GB free is
   refused.
6. **The measurement:** `VM capacity` with `mode: history` over a day on which
   client users upload and auditors review.
7. **Two walkthroughs on the live product**, an auditor's and a client's, recorded
   on #6249.

The owner decided on 29 December 2026, for both products, that the API keys and audit
pack links a person made stop working when they leave, and that a SCIM token goes on
with a warning
(`docs/implementation-notes/2026-12-29-leavers-keys-and-links.md`).

### Phase 6: client data intake

| Sub | What |
| --- | --- |
| 6a | The dataset model: a dated, hashed snapshot per audit of a known kind (stock list, stock movements, sales lines, purchase costs, price list). Built: the tables, the loader that takes canonical rows, and the routes that list, open, read and delete a dataset. No screen and no file reading yet (`docs/implementation-notes/2026-12-26-audit-datasets.md`). |
| 6b | Import from a file linked to a request: CSV and Excel, a column-mapping screen with saved mappings per client, validation with a row-by-row refusal report. Built, up to 100,000 rows: the engine, its routes and its three pages (`docs/implementation-notes/2026-12-27-audit-dataset-import.md`). |
| 6c | Background import for millions of rows, with progress, a hard row limit and a clean refusal above it. Built, with decisions 192, 195 and 196: 3,000,000 rows from CSV, 200,000 from Excel, 10,000,000 a workspace; one import at a time at 10,000 rows a second, none from 00:00 to 05:30 UTC; it can be stopped, and whoever started it gets a bell when it ends (`docs/implementation-notes/2026-12-27-audit-dataset-large-imports.md`). |
| 6d | Summary tables per snapshot, filled by a job, that the later analyses read. Built: by item, by item and month, by group and month; the import's page says whether they are ready; a partner or a manager removes a completed audit's rows by hand (`docs/implementation-notes/2026-12-27-audit-dataset-summaries.md`). |
| 6H | Hardening: malformed, huge, duplicate and hostile files; an interrupted import leaves no partial snapshot; a re-import gives the same hash; import time, memory and the effect on Inflect Compliance's response times measured at three million rows inside the worker's existing limits on the shared VM. If it does not fit, stop and put the options to the owner. Built and measured on a test machine with the containers' own limits, where it fits: 7 to 9 minutes for three million rows, with the rest of the product inside its limits meanwhile; not yet repeated on the VM (`docs/implementation-notes/2026-12-28-audit-dataset-hardening.md`). |

**Prompt:**
> Build Phase 6 of `docs/infleqt-audit-roadmap.md`. Add audit datasets: immutable, hashed snapshots imported from a CSV or Excel file that a client linked to an evidence request. Provide column mapping with saved mappings, validation that reports each refused row, and a background import that handles several million rows within the worker's memory limit. A snapshot is complete or it does not exist. Fill per-snapshot summary tables in a job. Finish with 6H, including a measured three-million-row import.

### Phase 7: inventory

| Sub | What |
| --- | --- |
| 7a | The Inventory register: the audit's stock items from a snapshot, with search, filters and item detail. Built, with the list compared to the balance in the accounts, what the audit's data is enough for, and an import of the client's file again after its rows were removed (`docs/implementation-notes/2026-12-28-audit-inventory-register.md`). |
| 7b | Stock count, in two pull requests (decision 198): a sample drawn by a recorded method, count sheets, counted quantities entered on a phone, variance against book. Built. The first is the day of the count: the draw, the cards for a phone, the printed sheet and the memo (`docs/implementation-notes/2026-12-28-audit-inventory-count-day.md`). The second is the desk: the differences, what the sample says of the whole with its upper limit, decisions, a conclusion with its review, evidence and the Excel file (`docs/implementation-notes/2026-12-29-audit-inventory-count-results.md`). A count for another day than the list's waits for 7e. A draw by value has a new random start in each step (decision 203, `docs/implementation-notes/2026-12-29-audit-inventory-random-starts.md`). |
| 7c | Valuation: cost against selling price and latest purchase cost, flagging items carried above what they can be sold for. Built, over every item of the list: against a price list or what was really sold, and against the last purchase, with what was not tested and why, each figure worked out step by step, decisions, a conclusion with its review and the Excel file (`docs/implementation-notes/2026-12-29-audit-inventory-valuation.md`). Materials for production need another test, and the page says so. |
| 7d | Slow-moving and obsolete: ageing from last movement, with the auditor's threshold. Built, over every item of the list: from the movements (the last issue or any movement, the types that are no sale left out) or from the list's own dates, new goods protected by counting back over the receipts, years of stock, what could not be aged and why, decisions about the item's value, a conclusion with its review and the Excel file (`docs/implementation-notes/2026-12-30-audit-inventory-ageing.md`). |
| 7e | Cut-off and roll-forward: movements around period end, and reconciling a count on another date to the period-end balance. In two pull requests (owner decision, 2026-12-30). The first is built: a test count brought to the day of a stock list line by line through the client's movements, each line from its own day and edge of the day, by place, by item or over every place, movement types the auditor ticks left out, a file holding the opening stock as receipts refused, what it says of the whole only of the count's own list, decisions about each difference, a conclusion with its review and the Excel file (`docs/implementation-notes/2026-12-30-audit-inventory-comparison.md`). The second is built too: a cut-off test over the documents booked 7 days each side of the period end (up to 31, or as far as a count's day), the day the goods moved typed from the paper, documents found on paper and in no line of the file, the last documents noted at the count, missing numbers as a question, the correction worked out net and gross per currency, a conclusion with its review (`docs/implementation-notes/2026-12-31-audit-inventory-cutoff.md`). |
| 7f | Each exception becomes a finding or an evidence request in one step, linked back to the item. In two pull requests (owner decision, 2026-12-31). The first is built: the lines of a test count with a difference or not counted, and what a valuation, an ageing or a comparison found, chosen in their tables and raised as one finding or one draft request, each exception linked once of each kind, marked where it was raised, and a way back from the finding and the request (`docs/implementation-notes/2026-12-31-audit-inventory-follow-ups.md`). The second is built too: items of the register that show a look, the latest balance that does not agree with the lists, and documents of a cut-off test whose last check is an error, with a way back to each (`docs/implementation-notes/2027-01-01-audit-inventory-follow-ups-part-2.md`). |
| 7H | Hardening: every calculation checked against hand-worked examples; a missing column makes a procedure unavailable with a reason, never a zero; the sample is reproducible; the pages hold at a million items. Built: the examples a calculation lacked (a surplus through the movements, a blank movement type), the page's reason and the procedure's refusal held to one code on the same data, a random draw and a count of version 1 drawn again from the raw file, and a measurement of every page and calculation at a million items, which found the ageing's warnings read scanning the list once per movement (`docs/implementation-notes/2027-01-01-audit-inventory-hardening.md`). |

**Prompt:**
> Build Phase 7 of `docs/infleqt-audit-roadmap.md` on the Phase 6 snapshots. Add an Inventory page in the audit edition and four procedures: stock count against book with a reproducible sample and phone-friendly count entry, valuation, slow-moving and obsolete stock, and cut-off with roll-forward. Each procedure states what data it needs and refuses by name when it is missing. Any exception can be raised as a finding or an evidence request linked to the item. Finish with 7H: worked examples as tests and a volume check.

### Phase 8: product profitability

| Sub | What |
| --- | --- |
| 8a | Margin per product and period from sales and cost snapshots. Built: a `MARGIN` run over a file of sales, by month, quarter or year; revenue without VAT; each line's own cost or, where the auditor chose purchase costs, the same product's average purchase cost in the same period; a margin only where every line has a revenue and a cost; the 10,000 products with the largest revenue kept with their periods, every period and product group added up (`docs/implementation-notes/2027-01-01-audit-profitability-margin.md`). |
| 8b | Exceptions: negative or thin margin, selling below cost, margin moving sharply between periods. Built: four outcomes of a margin run, each product over the whole run but the sharp move, between two periods one after the other; thresholds of the auditor's kept with the run (5% and 10 points offered); the shortfall as what a decision speaks of; decisions, conclusion, review and follow-ups through the inventory work's seams (`docs/implementation-notes/2027-01-01-audit-profitability-exceptions.md`). |
| 8c | Trends and drill-down by product group, with charts. Built: the margin rate of each period, of all the sales and of up to four groups, on the chart platform, a period without a whole margin left as a gap; each group opened in a side sheet with its figures, its rate beside all the sales, its periods, how many products it has and the listed products last sold in it; all of it read from the stored run (`docs/implementation-notes/2027-01-01-audit-profitability-trends.md`). |
| 8d | Comparison between audits of the same client, year on year. Built: a margin beside one of an earlier audit of the same workspace, not set aside, whose sales end before its own; both taken whole, product by product and group by group, the earlier year's amounts in the later's currency at the fixed rate of the lev and the euro; a rate that moved by the later margin's sharp points or more marked; a product or group in one year only named as such with why, never a change from zero (`docs/implementation-notes/2027-01-01-audit-profitability-year-on-year.md`). |
| 8e | Export to Excel and a PDF section for the audit report. Built, as a profitability PDF of its own beside the Excel file (owner decision 2027-01-01, there being no audit report PDF): the Excel file has every product, period by period, every exception with what was decided, every decision and conclusion; the PDF has the whole, the periods, the groups, the exceptions with the products that fell shortest, the products with the largest revenue and the last conclusion, each figure as the page shows it (`docs/implementation-notes/2027-01-02-audit-profitability-exports.md`). |
| 8H | Hardening: figures reconcile to the imported totals and say so on the page; currency and rounding rules written down and tested; charts and tables hold at volume; exports match the screen. Built: a run keeps what it read of the sales file as filed, and its page, list, Excel file and PDF say, check by check, whether its lines, revenue and own cost equal the import's totals and its periods and groups its whole, exactly; every figure is written by one formatter; the rules are in the help how-to; a margin over a million sales lines is made in 30 seconds and every page of it reads in under 50 ms (`docs/implementation-notes/2027-01-02-audit-profitability-hardening.md`). |

**Prompt:**
> Build Phase 8 of `docs/infleqt-audit-roadmap.md`. From the sales and cost snapshots compute margin per product and period, flag exceptions, and show trends with product-group drill-down on the shared chart platform. Compare the same client's audits year on year. Export to Excel and add a section to the PDF report. Every page shows whether its figures reconcile to the imported totals. Finish with 8H.

### Phase 9: ERP connectors

| Sub | What |
| --- | --- |
| 9a | Choosing the first system from real clients' needs, and a read-only connector design. |
| 9b | The first connector, producing the same snapshots a file import does. |
| 9H | Hardening: read-only proven, the client's consent recorded, a partial read never becomes a snapshot. |

**Prompt:**
> Build Phase 9 of `docs/infleqt-audit-roadmap.md`. Propose which ERP to connect first and put the choice to the owner before building. Then add a read-only connector whose output is a Phase 6 snapshot, indistinguishable from a file import to every later step. Finish with 9H.


## Open decisions

1. Which ERP comes first (Phase 9).

Settled on 2026-12-10: the domain is `audit.infleqt.io`; the logo is a "Q"
whose tail is a tick; the sign-in methods are Inflect's own, with no public
sign-up on that domain; the audit firms' email sender is a setting, with the
deployment sender as its placeholder until the domain's mail is verified.
