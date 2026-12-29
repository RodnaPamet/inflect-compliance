# Inflect Business module contracts

> **Status: living design** — P00 records the decisions below as proposals.
> P01 built the module registry and the deny-by-default module gate (D3), the
> module switcher and rails (D4), the organization console's module switcher,
> and one synthetic CRM and ERP slice behind the gate; no grant model exists in
> the code yet. See "Current state (true today)" for what does, and "Roadmap (future
> direction)" for the phases that build the rest. The owner decided U16 (which
> modules one organization may combine) on 2026-12-22.

The contract between the four modules, Platform, and the editions that exist
today. It answers P00.3: how a workspace is granted a module, how navigation
stays isolated, and what each module may assume about the others.

## Current state (true today)

- **One application, two editions.** `Organization.productEdition` is
  `COMPLIANCE` or `AUDIT` (`src/lib/edition/edition.ts`). A missing value reads
  as Compliance and any unknown non-null value reads as Audit. A workspace with
  no organization reads as Compliance. The only writer is
  `src/app-layer/usecases/org-product-edition.ts`.
- **Compliance admits every tenant path.** `editionAdmitsTenantPath` returns
  `true` for `COMPLIANCE` without looking at the path. Audit admits only the
  roots in its allowlists, and refuses the seven side doors.
- **There is a module switch, but it is not a grant.** The process canvas is an
  optional module an OWNER turns on (`admin/modules`,
  `usecases/process-canvas-module.ts`). That switch governs a surface, never
  rows, and an absent settings row reads OFF. It is the closest precedent in
  the code, and the grant model below is deliberately a different mechanism.
- **The module gate exists, and CRM and ERP are closed to every workspace.**
  `src/lib/modules/gate.ts` classifies a path, and every placement asks it
  before the edition: the edge middleware, `getTenantCtx`, `getLegacyCtx`, an
  API key's context and the `(app)` layout. A page under `crm` or `erp` is
  sent to the workspace's dashboard and an API path answers 404
  (`MODULE_NOT_GRANTED`) unless the workspace holds the module. Case, encoding
  and empty segments never hide a root, a tenant path that cannot be decoded is
  refused, and a module root outside the workspace tree (`/api/crm`,
  `/org/x/erp`) is refused for everybody.
- **The grant source, until P02, is a deployment flag.** A workspace holds a
  module only when its slug is named in `MODULE_PREVIEW_CRM_TENANTS` or
  `MODULE_PREVIEW_ERP_TENANTS` (U19, decided). Unset names nobody, which is
  production's state. `tenantHoldsModule` in `src/lib/modules/tenant-modules.ts`
  is the only reader.
- **Each granted module has a manifest.** `src/lib/modules/registry.ts`
  registers CRM and ERP (`crm/manifest.ts`, `erp/manifest.ts`: root, pages,
  APIs, rail, permission keys, jobs, search providers), GRC and Audit as tagged
  in place by the ownership map, and the platform services once.
  `tests/unit/module-registry.test.ts` holds each manifest equal to disk.
- **ERP's home reads the books, behind the gate.** `erp` shows what is posted
  in the company's own books, per currency, through
  `src/app-layer/usecases/erp/overview.ts`, which totals the general ledger's
  trial balance. The synthetic slice P01.3 started with (`erp/accounting`, its
  read API and its invented trial balance) is gone, as CRM's went in P03.2b.
  Each usecase asks the module's data gate itself (`assertTenantHoldsModule`),
  so a caller that reached it another way still gets `MODULE_NOT_GRANTED`. The
  ownership map gives both roots to their modules and keeps them reserved:
  every route under one is the module's, and every legacy profile is refused
  every method of it.
- **The switcher and the rails (P01.2).** The sidebar draws a module switcher
  only for a workspace that holds CRM or ERP, so every other sidebar is
  unchanged. It lists the workspace's own product (GRC or Audit, by edition)
  and each held module; inside a held module the module's rail replaces the
  product's sections. Module links never prefetch. Each module remembers where
  the person left it (path and query, so its filters and open record), per
  workspace, person and module, and the command palette's recent items are
  per workspace and person, with an item under a module the workspace does not
  hold hidden. `ModuleFrame` keeps a module page's content off the screen when
  a cached copy comes back (client router cache, back-forward cache) until the
  module's access route confirms, and a refusal forgets everything the browser
  kept for the module.
- **A module's task is seen only where the module is held (P02.2a).**
  `Task.sourceModule` names the module whose work a task is (NULL is the
  legacy product's, which is every task today) and is set at creation only
  (trigger `task_source_module_frozen`). The RESTRICTIVE row policy
  `module_visibility` shows a module's task, and its links, comments and
  watchers, only to a transaction whose request holds the module, and refuses
  writing one otherwise. The request's modules are `RequestContext.heldModules`,
  filled by `getTenantCtx`, `getLegacyCtx` and an API key's context from
  `readHeldModules`, and bound as `app.held_modules` by `runInTenantContext` and
  `runInTenantReadContext`; the list and dashboard caches key on them. A
  context that binds none (a job, `withTenantDb`) sees no module task.
- **A module's keys and agent tools follow the module (P02.2b).** Every
  permission key in a domain named for a module (`erp`, `erp_…`, `crm`,
  `crm_…`; `moduleOfPermissionDomain`) is switched off where the workspace
  does not hold that module, after the role's set and any restricted grant are
  laid down (`withHeldModules`, applied by `resolveTenantContext` and an API
  key's context). So `requirePermission`, every usecase check and every page
  read a module key as false there, an OWNER's payroll grant included. Each
  module's agent tools (`src/lib/modules/<root>/agent-tools.ts`, ERP's still
  empty) are joined to the tool registry only for a request holding
  the module (`moduleReadToolsFor`), and each must name a key of its own
  module.
- **A module's background work follows the module (P02.3).** A job named for
  a module (`crm-…`, `erp-…`, listed in its manifest) runs only for a
  workspace that holds the module when the job runs: the executor registry
  asks `readModuleJobAdmission` before running it, and pauses it otherwise
  (nothing runs, nothing is retried). Every job context reads the workspace's
  modules when it is built (`buildTenantSystemJobContext`, the member and
  initiator resolvers, the automation rule's actor), so it sees a module's
  tasks and holds its keys exactly where a request would. A job that reads the
  task engine through the owning client names the module in the read, or
  keeps a module's rows only where it is held (`keepRowsOfHeldModules`): the
  due-date reminders and the deadline monitor read the legacy product's tasks
  alone (`sourceModule: null`), since a module reminds its own, and
  `tests/guards/task-engine-owning-client-reads-name-the-module.test.ts` holds
  every such read.
- **A module's events go through a transactional outbox (P02.3b).**
  `appendModuleEvent` (`src/app-layer/automation/module-outbox.ts`) writes a
  `ModuleOutboxEvent` in the caller's transaction, so an event exists exactly
  when its change committed; the `module-outbox-dispatch` job publishes it to
  its `crm-…` / `erp-…` consumer once, while the workspace holds the module,
  and holds it back otherwise; the consumer stamps it consumed in the
  transaction of its own effect (`consumeModuleEventInTx`), so it applies an
  event once. Every event records the module-rules revision it was written
  under (`MODULE_POLICY_REVISION`), and a worker running older rules refuses
  it. CRM writes the first: a deal's stage change (P04.1), consumed by
  `crm-deal-stage-changed`.
- **CRM holds its own records (P03.1a).** `prisma/schema/crm.prisma`:
  accounts, people (linked to accounts), company identifiers, leads and one
  append-only timeline, every table under tenant isolation and CRM's
  `module_visibility` policy. The `crm` permission domain (`view`,
  `leads_manage`, `accounts_manage`, `team_manage`, `import`, `forms_manage`,
  `deals_manage`) follows the module. The usecases (`src/app-layer/usecases/crm/`) ask CRM's
  gate first; a private record is its owner's alone, in lists, profiles and
  match suggestions; only a team record's owner or a sales manager changes
  who sees it or who owns it, and an account stays the team's while a
  colleague has an open deal there; a lead is its owner's or a sales
  manager's. Converting a
  lead claims it once, so a repeated or concurrent conversion yields one
  customer and one conversion event; a verified company number is held once
  per workspace, and a lead naming one converts into its holder. Contact
  details are encrypted, with keyed lookup hashes in CRM's own domain. The
  records are reached through CRM's API (P03.2a) and its pages (P03.2b): the
  CRM home's counts, the lead inbox and a lead's page (qualify, assign,
  disqualify, convert), the customer list, an account's profile (Details,
  People, Timeline, Deals, Documents; Deals arrives with P04's pipeline), a
  person's profile, and CRM search. Conversion offers an account holding the
  lead's verified company number first and names the rest as suggestions.
- **CRM takes enquiries from the public (P03.1b).** A workspace publishes a
  versioned intake form; the public endpoint `/api/crm-intake/<publicId>`
  takes submissions without a session. The workspace, version, source and
  assignment come from the form, never from what was sent. A replayed
  submission returns the first result and creates nothing more; enquiries
  from the same person reach one open lead; a lead nobody listed can work
  goes to the review queue. Consent is recorded per address or number and
  purpose, only from a form and with the exact words agreed to; a
  withdrawal outranks every grant, earlier or later, so a form sent in after
  one is recorded and does not by itself reverse it. A workspace that does not hold CRM answers not found.
- **Sellers work through CRM's API, and search sees what they may see
  (P03.2a).** Every CRM route asks the module first and one CRM key second;
  what a request may not set (the workspace, its author, a lead's source) is
  refused when sent, not ignored. A seller's retried lead returns the first
  result only for the same person and the same input; anything else under
  that key is refused. CRM search finds accounts, people and leads by name in
  any script and case, by a whole address, number or company number, never
  by part of a contact detail, and never shows a private record to anyone but
  its owner or one workspace's records to another. The command palette asks
  it too, for whoever holds `crm.view` (#6957).
- **CRM imports customers and contacts from a file (P03.3a).** A file is
  staged under a stable import key (the same file under the key is the import
  it made; another file under it is refused), read with its encoding detected
  or named, and mapped column by column by a person; mapping is the dry run,
  which plans every row and writes nothing to the records. A row matches an
  existing record only on strong evidence (the record it became in an earlier
  import from the same source, a verified company number, or an address with
  the same name); anything weaker, a shared mailbox included, waits for a
  person's decision, and a private record of somebody else is never matched
  or suggested. Committing is resumable and safe to repeat, and an import
  never verifies a number and never records consent: a file can only withdraw
  it, and a consent column is refused. Every effect is journalled, so an
  import can be reversed: what is unchanged since is removed, what was changed
  since is kept and listed for review, and every withdrawal stays. A person
  holding the import permission runs all of it from the import screens
  (P03.3c), reached from the customer list.
- **CRM runs the deal pipeline (P04.1).** A deal belongs to an account and
  sits in one stage of one pipeline; every workspace starts with New, Quote,
  Negotiation and the Won and Lost outcomes. A manager adds, renames, reorders
  and retires open stages; a stage holding deals is retired only by moving
  them to another open stage, each move recorded. A move names the stage, the
  version the seller read and a command id: the same command again returns
  the first result, a changed one under that id is refused, and a stale
  version is refused with the deal as it is now. Moving into another pipeline
  is a transfer, asked for explicitly; a lost deal carries a reason code; a
  closed deal reopens or a move is corrected only with a recorded reason.
  History is append-only. Amounts are whole minor units with their currency,
  never a floating-point number, and totals are given per currency. A won
  deal makes a prospect account a customer, through CRM's outbox; a move
  never creates an invoice.
- **CRM prices quotes (P06.1).** A quote belongs to an open deal and is seen
  and written as its deal is. Each price offered is a revision, frozen when
  written: repricing makes a new revision that supersedes the previous one.
  Lines start from the workspace's product catalogue or are custom; amounts
  are computed from decimal text with integer arithmetic, rounded once per
  line under a named rule, and the totals are the sums of the lines. The
  seller's legal details come from CRM's quote settings and the buyer is
  copied into the revision as it stood. Every revision carries a hash of its
  content, recomputed on every read. An accepted quote is final. A quote
  never creates an invoice, a ledger entry or a tax filing.
- **CRM approves and records quote decisions (P06.2).** A seller submits a
  revision; within the workspace's limits (a discount at or below the set
  percentage, and no line of its own while the workspace asks for that) the
  submission is the approval, and above them a holder of `crm.quotes_approve`
  approves or returns it. The approver is never the revision's author or the
  deal's owner, and never a key. Every decision names the content hash it
  was taken on, so an approval covers exactly one priced revision; a changed
  price is a new revision that needs its own. A seller then presents the
  approved revision and records the customer's answer: an acceptance (how,
  when, who signed, the customer's reference) or a decline with a reason. A
  revision past its last valid day is expired, not approved or accepted.
  An acceptance moves no deal and creates no invoice.
- **CRM prints offers and records their presentation (P06.3a).** A revision
  prints in Bulgarian or English. An approved revision is an offer: its
  document is stored once per language and served unchanged afterwards,
  checked against its hash, whatever later happens to products, settings or
  templates; a revision never approved prints only as a marked draft. A
  seller can give a customer a link to a stored offer for up to 30 days; the
  link stops working when revoked, when it expires, when the offer is
  replaced, when its maker leaves the workspace or loses CRM, or when the
  workspace stops holding CRM. Every presentation is logged with its
  channel and time, and the first one on an approved revision records the
  presentation decision. CRM sends no email and issues nothing.
- **CRM hands accepted quotes to finance (P06.3b).** A seller offers an
  accepted revision to the finance queue as an invoice intent: one per
  workspace and accepted revision, whoever offers it and however often, under
  a versioned contract (`crm-invoice-intent/1`). The intent copies the
  revision's figures and content hash and names its stored offer PDFs by
  their SHA-256, so the screen, the PDF and the handoff can be reconciled. A
  revision is not offered from a private account, a lost deal or by somebody
  who may not work the deal. Finance (`crm.finance_review`, a person, never a
  key) reads the queue and every entry in it; a seller who may work the deal
  holds an entry for review with a closed reason, and only finance releases
  it. A later order or invoice path extends the same intent rather than
  making another. The queue issues no invoice, sends no message and posts
  nothing.
- **CRM hands invoices to external books by hand (P07.1).** Finance turns
  queued entries into one instruction each, in a numbered handoff
  (`crm-invoice-handoff/1`), previews what it would include and why anything
  is left out, and downloads it as a file to issue the invoices outside
  Inflect. An entry is handed off once, and the handoff fixes its issuer
  route for good (`MANUAL` today), so a later route cannot issue it again.
  Finance then attaches the invoice's external reference by hand (who issued
  it and its number there); a different reference, or a number another entry
  already names, waits in review for finance's decision instead of replacing
  anything. CRM issues no fiscal document, submits nothing to a tax
  authority and calls no accounting product.
- **CRM maps its records to external books, read only (P07.2).** Finance
  connects a book (a provider and a name; no credential is collected),
  checks what it answers, and links each CRM account to the book's numeric
  customer id and each product to its item id, one effective link per record
  and per external id on a connection, retired and never deleted. The only
  book that answers is a synthetic test company inside Inflect, in the
  provider's documented shapes; a real provider is never contacted, so its
  checks are blocked and its ids are recorded as typed. Issuing through a
  connection stays off unless the synthetic company passed a check in the
  last day, and nothing in P07.2 issues, posts or sends.
- **CRM connects shared mailboxes and calendars, with the least access
  (P08.1).** A manager, in person, connects one address of a kind; the
  connection holds its header or free/busy grant only, and reading bodies,
  sending as the mailbox and writing events are each a switch turned on
  separately, granted by the provider before CRM stores it. The address and
  the grant are encrypted, the grant is never shown, and revoking releases it
  at the provider and freezes the connection. The only provider is a
  synthetic one inside Inflect: each real mailbox or calendar provider is a
  new sub-processor with its own notice window, so none is contacted.
- **CRM reads a team mailbox into a shared inbox, and keeps private mail
  private (P08.2).** A manager asks for a mailbox to be read; the workspace's
  system principal reads it through CRM's outbox, page by page, and asks again
  before writing each page whether the connection is still live, unpaused and
  holding the same grant, so a revocation stops a read already under way. The
  same message read again is stored once. A conversation whose other side is a
  private record, or an address CRM cannot tell apart, is private: only the
  mailbox's reviewers of private mail (`crm.mail_review`, OWNER and ADMIN,
  never a key) see it. Linking a conversation to an account changes only CRM's
  link, never the provider's mail, and bodies are kept only while the content
  switch is on: turning it off or revoking removes them.
- **CRM replies through a reviewed outbox (P08.2).** A reply is stored and
  queued, and the job that sends it asks again, under locks, whether its
  author may still reply, the mailbox may still send and the recipient has
  not asked not to be written to. The attempt is on record before the
  provider is asked. An answer CRM cannot read as sent or as not sent leaves
  the reply UNKNOWN, and nothing sends it again on a guess: its author or a
  manager records what the mailbox shows. A bounce is a failed delivery, not
  a withdrawal of consent.
- **CRM decides a marketing audience on every read, and anything unknown
  is out (P09.1a).** A marketer (`crm.campaigns_manage`, a person) keeps
  lists of people for one purpose, segments of them and draft campaigns. Who
  a campaign would reach is decided again each time it is read, from each
  address's consent for that purpose and its latest suppression: no recorded
  grant, a withdrawal at any time, a suppression, a shared or
  missing address and a private person are each excluded and counted, and
  only the eligible are named, with a masked address. A suppression is a
  fact written once, and only a sales manager lifts the latest one. Nothing
  is frozen, approved or sent in P09.1a.
- **CRM may require a confirmed order before invoicing (P10.1a).** A
  workspace hands an accepted revision straight to finance (`DIRECT`, the
  default) or requires a sales order the customer confirmed first
  (`ORDER_REQUIRED`); a sales manager in person changes the policy, naming
  how many open orders they reviewed. An order copies its accepted
  revision's figures and lines, at most one live order per revision, and
  moves draft, confirmed, partially fulfilled, fulfilled or cancelled,
  independently of the invoice. Both paths resolve to the same invoice
  intent (one per accepted revision), so an order never makes a second
  instruction. A draft order holds the offer back, and a cancelled one
  stops it; an order is not cancelled once finance holds its intent. The
  database refuses an intent the policy forbids, whatever path wrote it.
- **CRM reads stock and writes none (P10.2).** One read-only stock
  connection per workspace is the authoritative source: CRM shows each
  order line's availability with the provider's source time (fresh, stale,
  unavailable and zero are told apart, and a stale figure promises
  nothing), and mirrors the deliveries and returns the provider reports,
  each once by its source id, onto the order's lines. A delivery over the
  ordered quantity, a return over what was delivered, a unit that does not
  match the linked item's and an order not confirmed are refused and kept
  as refused. The stock adapter has no write, reservation or cost method.
- **ERP's inventory can be CRM's stock source, read-only (P25.3c).** Through
  the contract `inflect-erp-stock-read/1`, asked of the Platform's registry
  and never by importing ERP code, for a workspace that holds both modules at
  the moment of each read. ERP's journal is the one writer of each physical
  event: a delivery moves stock once, there, and CRM only repeats it. A
  movement ERP undoes is told as a second, opposite one. The provider is
  switched off in the code until it is released.
- **Legacy access is archived.** `legacy-access-baseline.tsv` records what the
  gates admit for each legacy profile, route by route. It is an upper bound:
  role rules and per-workspace switches narrow it further, never widen it.

## Decisions

### D1. A bundle is two grants

Inflect Business is CRM plus ERP. It has no edition, data store, application
or super-role of its own. A workspace holding both has two grant rows, and
revoking one leaves the other working.

### D2. Grants are opt-in and separate from the edition

A workspace's **policy mode** is either `LEGACY` or `EXPLICIT`:

| Mode | Who | What it reaches |
|---|---|---|
| `LEGACY` | Every workspace that exists before P02 | Exactly its legacy baseline row. It gains no CRM or ERP root by being Compliance. |
| `EXPLICIT` | Every workspace created for CRM or ERP | The Platform surfaces (account, the admin console, tasks, calendar, notifications), plus the modules it holds a live grant for, and nothing of GRC or Audit |

- **The mode is the organization's** (P02.1b, following U26):
  `Organization.modulePolicy`, inherited by every workspace of the
  organization; a workspace with no organization is `LEGACY`. The platform
  operator sets `EXPLICIT`, on the platform key, only while the organization
  has no workspace at all, so no workspace that already uses GRC loses it. It
  is one-way: the command refuses `LEGACY` on an explicit organization
  (`MODULE_POLICY_ONE_WAY`), and a trigger refuses it for every writer.
- **What "Platform" means is the ownership map's.** The explicit allowlists in
  `src/lib/modules/policy.ts` are held equal to the roots the map gives to
  `PLATFORM`, so a new Platform root is decided there and a GRC or Audit root
  can never be listed. A route the map carves out of a Platform root for Audit
  stays held by its own gate.
- **GRC is not a grantable module yet.** An organization that wants GRC and a
  module stays `LEGACY` and holds the module by grant. Making GRC grantable to
  an explicit organization is a later decision.

- **Grants are given to an organization, and a workspace may opt out**
  (owner decision U26, 2026-12-13; D14). A workspace's live grants are its
  organization's grants minus the modules it has opted out of. A workspace
  with no organization holds no module: no grant is given to a workspace
  directly (P02.1 assumption; a workspace joins an organization to hold one).
- An explicit empty set grants nothing. It never means "everything".
- Revoking the last grant leaves an empty explicit set. A workspace never falls
  back from `EXPLICIT` to `LEGACY`.
- Mode is stored apart from grant count, so "no grants" can never be read as
  "legacy".
- The edition writer stays the only edition writer. A separate, audited grant
  command changes grants and never touches `productEdition`.
- A grant is checked against current server state on every request, job and
  download, whatever a session claim or a cached page says.

### D3. Deny before the Compliance fallback

The module gate classifies a path before `editionAdmitsTenantPath` is asked.
A path under `crm` or `erp` requires a live grant for that module, in every
mode and every edition. Any other path in an explicit workspace is asked of
the explicit policy next, also before the edition (P02.1b): the edge reads
the mode from the membership claim (`modules: 'EXPLICIT'`), and
`getTenantCtx`, `getLegacyCtx`, an API key's context and the `(app)` layout
read it from the organization. A refused API path is a 404
(`MODULE_NOT_GRANTED`); a refused page goes to the workspace's tasks. It lands in the edge middleware, `getTenantCtx`,
`getLegacyCtx` and the `(app)` layout before the first CRM or ERP route
merges, because every merge deploys to production and the Compliance edition
admits every path.

### D4. A module switcher and isolated navigation

- A switcher lists only the modules the membership can reach. A single-module
  workspace opens that module's dashboard directly.
- Each module has its own sidebar, dashboard and breadcrumbs under one shell
  (`AppShellFrame`). No sidebar links into a module the workspace does not
  hold.
- Changing modules carries no search, filter, selection or private preview
  into another module. Each module keeps its own location, scoped by
  workspace, person and module, so a CRM filter and open record survive a
  round trip through ERP without either module reading the other's.
- A workspace with no module reaches a neutral account screen.
- **In the organization console the sidebar's header is the module switcher**
  (P01.4, owner decision 2026-12-13). It lists the organization's own product
  (its portfolio) and each module the organization holds; a module opens that
  module's organization page, which lists the workspaces using it. Switching
  workspace is the top bar's alone, so there is one workspace switcher on the
  screen, not two.

### D5. CRM keeps external books by default

A CRM-only workspace sends an approved offer to the customer's existing
accounting (an external issuer or accountant). CRM never holds a ledger, a
legal document number or a tax posting. When ERP is also granted, CRM hands an
accepted revision to ERP through a versioned intent (D8). Native books replace
external ones only at the reconciled P27 cutover, per entity.

### D6. ERP runs without CRM

ERP creates or imports its own parties, issues direct orders and invoices,
receives stock, settles and closes with no CRM record. Nothing in ERP reads a
CRM table.

### D7. GRC controls and Audit workpapers stay outside both

- No CRM or ERP action requires a GRC control, risk or policy, and no GRC
  grant implies CRM or ERP access.
- Audit reviews evidence a client releases to a named engagement. It never
  holds a write connection to a business ledger, and a business user never
  sees an auditor's workpapers.
- Existing Audit roles keep working with no CRM, ERP or GRC grant.

### D8. Modules share only Platform services and versioned contracts

A module reads another module's data only through a versioned contract: an
intent or snapshot with tenant, source, event id, revision, content digest and
the fields the receiver needs. The receiver deduplicates on tenant, source and
event, refuses changed content under an old key, and answers with a status
and a reference only. No module imports another's repositories, use cases or
private tables. The first pair is CRM's invoice request to ERP
(`crm-invoice-request/1`, bound by `src/app-layer/usecases/erp/routing.ts`) and ERP's
answer (`crm-invoice-issued/1`, `src/lib/modules/crm/contract/invoice-issued.ts`):
the request's `sourceRef` is CRM's invoice intent id, and the answer names it
back with the document's number, day, currency and gross, and whether it was
voided since. Platform services (identity, storage, notifications, jobs,
search, automation, tasks, the audit log) are shared, and each must check the
source module's grant before returning a row.

### D9. One legal entity per workspace

A workspace is one legal entity, with Bulgarian and English interfaces and EUR
as its functional currency. Multi-entity groups are several workspaces under
one organization.

### D10. groovy.one stays independent, and video stays out

groovy.one keeps its own code, data and release cycle; nothing in Inflect calls
it at runtime and nothing in it calls Inflect. Business excludes video
generation, its provider accounts, credit reservations, render jobs, media
library, approvals and publishing. Ordinary campaigns and document attachments
stay in scope. See [journeys.md](journeys.md).

### D11. One task engine spans GRC, Audit, CRM and ERP

Owner decision, 2026-12-13: tasks are the glue between the modules, so they
belong to Platform and are never forked per module. Owner decision 799
(2026-12-17, Islestone's sequence) narrowed it: the Islestone module (root
`pm`) keeps a work-item engine of its own, separate from `Task`. What that
reversal does and does not license is in
[islestone-module.md](islestone-module.md), "799: D11 reversed".

- **One engine.** `Task` and its children (`TaskLink`, `TaskComment`,
  `TaskWatcher`, `TaskKeySequence`), the task usecases, the due-date
  notifications and the tasks list are Platform's. GRC, Audit, CRM, ERP and
  any later module create, assign, remind and complete work through them. No
  module adds its own task, to-do, follow-up, checklist-item or approval-step
  model: CRM follow-ups (P05), automation-created tasks (P11), the period-close
  checklist (P18), payment approvals (P21), employment steps (P22), stock
  counts (P25) and the cutover checklist (P27) are all tasks. In P18 the work
  of each checklist line is a task linked to it (`CLOSE_ITEM`); the line itself
  (`ErpCloseItem`) is not one: it keeps the reading that was signed and who
  signed it, with no assignee and no due date.
- **One module runs a separate engine, by decision.** The Islestone module
  keeps Islestone's work-item engine (`WorkItem`, its projects, workflow
  states, relations, cycles, milestones, reviews and the transition record).
  The two engines never link but through a versioned contract (D8): module
  code never reads, writes or imports the task engine (the import rule's
  `exceptFor` on the task entries of `PLATFORM_APP_LAYER`), and no Platform,
  GRC, Audit, CRM or ERP code reads or writes a module table.
  `tests/guardrails/module-task-engine.test.ts` names the module in
  `SEPARATE_WORK_ENGINES`, with the decision: its schema files are not judged
  as task look-alikes, and it holds no key into a task table. Another module
  joins that list only by a recorded decision of its own; the list never
  reads "any module".
- **Modules plug in by registration.** A module attaches a task to its records
  through a `TaskLink` entity type that its manifest declares, together with
  the read rule for that record type. A new module adds entity types and
  rules, not engine code. Each new enum value ships readers first and writers
  in a later deploy, because a Prisma client meeting an enum value it was not
  generated with fails the whole read.
- **One list, filtered, never split.** A task carries the module that created
  it. The tasks list, the daily view, overdue counts, the board, search,
  `/api/tasks`, MCP `list_tasks` and reminders are one surface and one ID
  space across every module the workspace holds, showing a person each task
  whose source module the workspace holds and whose read rule the person
  passes. A GRC-only reader therefore sees no CRM task, and a seller sees
  their CRM and GRC work in one place.
- **A link never reveals more than its record.** A link to another module's
  record is shown only to a reader who may read that record; anyone else sees
  the task with that link withheld. A task linked to payroll, bank or treasury
  data needs the matching key (U20), OWNER and ADMIN included.
- **Withdrawing a module hides, it does not delete.** Tasks of a module the
  workspace no longer holds return zero rows and their reminders pause; a new
  grant brings them back as they were.
- **Built in P02.2a.** The source module and its row policy, over `Task`,
  `TaskLink`, `TaskComment` and `TaskWatcher`, so every surface reading tasks
  inside a tenant transaction (the list, the board, search, `/api/tasks`, MCP
  `list_tasks`) is filtered by the database rather than by each reader. Still
  to build: the per-record read rule of a link, which waits for the first
  module link type (P05), and reminders, which run as jobs: a job binds no
  held modules, so inside a tenant transaction it sees no module task, and a
  job reading through the owning client is re-scoped in P02.3.

### D12. One admin console that every module plugs into

Owner decision U24, 2026-12-13: the admin console is Platform's and spans the
modules, as the task engine does.

- **One console, sections by registration.** Members, roles, SSO, SCIM, API
  keys, security, notifications, billing, the audit log and the agent engine
  settings are Platform sections, shared by every module. A module adds its
  own settings as a section its manifest declares, at `admin/<module root>…`
  (for example `admin/crm`), never nested under a module-picker page, so the
  route ownership map and the edge's admin gate read it as the module's.
- **A section shows only where its module is held.** A module's section is
  listed and reachable only in a workspace holding that module; the section's
  routes ask the module gate as every other route under the module does.
- **No module forks a Platform section.** A module needing a new member
  setting, notification channel or audit view extends the Platform section
  through a registered hook, never a copy.

### D13. One agentic engine that every module plugs into

Owner decision U25, 2026-12-13: modules share one lightweight, integrated
agent builder with admin configuration, not the compliance agent register.

- **The workspace chooses its engine once** (for example a Microsoft 365
  agent, or Inflect's own). Every module's agent capabilities run on that
  engine; no module brings its own.
- **A module plugs in by declaration.** Its manifest declares the tools it
  offers an agent (`src/lib/modules/<root>/agent-tools.ts`, importing only the
  shared tool types) and the task types its agents create, which are tasks on
  the shared engine (D11). Buying a module adds its tools and task types to
  the chosen engine and the one task list, with no reconfiguration.
- **Authority only narrows.** A module's tool runs through the same funnel as
  every agent tool: the agent's grants, the person's permissions and the
  module gate all apply. Payroll, bank and treasury tools need their keys
  (U20).
- **Not the register.** The heavy agent register, harness and recertification
  of the compliance product stay GRC's. A module's agent configuration is a
  section of the admin console (D12).
- **Built in P02.2b.** The one tool registry imports each module's
  `agent-tools.ts` (the reviewed seam in `eslint-rules/module-boundaries.js`)
  as `MODULE_READ_TOOLS` and offers a module's tools only to a request whose
  context holds the module; elsewhere the name does not resolve. Every module
  tool names a key of its own module in `authorize.keys`, and that key is
  switched off where the module is not held, so the funnel refuses the call
  even if the offer were wrong. The tool-scope, key-scope, shared-authorization
  and autonomy guards read module tools beside the built-in ones. Still open
  for the first module tool (P11): the build-wide tool lists that describe a
  Managed Agents agent and the harness register (`agent-profile-provision.ts`,
  `tool-definitions.ts`, `harness-tools.ts`) list built-in tools only.
- **Proposing** (P11.3c3; a change of a record since the PM module's 6.2b). A
  module declares its proposal actions in
  `src/lib/modules/<root>/agent-proposals.ts` (`ModuleProposalAction`), and the
  one queue stores, shows and approves them. `prepare` reads what an item names
  as the agent may see it, asking only keys that read, because an agent's key
  holds no other; the person the agent acts for is asked `permissionKey` by the
  tool, and the approver by the queue. `reviewFields` gives a line's `before`
  where a record changes, and the review shows both sides. `check` refuses,
  before the approval is recorded, what `apply` would refuse after it: a record
  gone or changed since leaves the proposal waiting to be rejected. A module
  whose readers are fewer than the module's holders names a key in
  `MODULE_PROPOSALS_KEY`, and nobody without it reads its proposals.

### D14. Module, organization, workspace

Owner decision U26, 2026-12-13: the hierarchy is module → organization →
workspace.

- An organization is granted a module; each of its workspaces inherits the
  grant and may opt out of it. Opting out is a workspace setting, audited, and
  hides the module there exactly as a withdrawal does (D11's "hides, it does
  not delete").
- The grant and opt-out routes are Platform's (`org-api:modules`,
  `org-page:modules`), never a module's.
- Built in P02.1. A grant is an `OrganizationModuleGrant` row (withdrawn by
  stamping `revokedAt`), written only by the platform operator on the platform
  key (`POST /api/admin/organizations/:slug/modules`): an organization that
  could grant itself a module could give itself a product it has not bought.
  An opt-out is a `TenantModuleOptOut` row, written by an organization owner
  or admin (`canManageModules`, `PUT /api/org/:slug/modules`). Every change is
  on the organization's audit trail (`ORG_MODULE_GRANTED`, `_REVOKED`,
  `_WORKSPACE_OPTED_OUT`, `_WORKSPACE_OPTED_IN`). One writer,
  `src/app-layer/usecases/org-module-grants.ts`, and one access reader,
  `src/lib/server/module-grants.server.ts`.
- A workspace holds a module only while the U19 release flag
  (`MODULE_PREVIEW_*_TENANTS`) also names it. The flag is the edge's half and
  is read with no database; the grant is the server's half, asked by the
  context builders, the module layouts and every module usecase. The flag
  stays until a module's general availability; removing it is a reviewed
  change to `src/lib/modules/tenant-modules.ts`.
- An organization holds a module when one of its live workspaces does, so an
  organization whose every workspace opted out shows no module page
  (`src/lib/server/org-modules.server.ts`).
- An audit-edition organization is refused a grant
  (`MODULE_NOT_OFFERED_TO_EDITION`), as the owner decided in U16 below.
- Audit log entries about a module's records stay readable after the module is
  switched off (owner decision, 2026-12-22): the trail is evidence, and the
  entries stay complete.
- PM, Islestone's module, is granted beside CRM, ERP or both, as they are
  beside each other (owner decision 862 in
  [islestone-module.md](islestone-module.md)).

### D15. Restricted keys: payroll, bank, treasury

Owner decision U20, 2026-12-13: an OWNER or ADMIN does not see payroll, bank
or treasury data by default; a person needs the matching key, granted
explicitly, with an audit row.

- **No role holds them.** `erp.payroll_view`, `erp.bank_view`,
  `erp.treasury_view` and `erp.medical_view` (medical details of an absence,
  P22) (`RESTRICTED_PERMISSION_KEYS` in
  `src/lib/permissions.ts`) are false for every built-in role, OWNER and ADMIN
  stated explicitly. A custom role cannot carry them: saving one that sets a
  restricted key is refused, and the parser never reads one from a stored
  role, so no role written before or after can grant them. No API-key scope
  reaches them, `*` included.
- **A person holds them by an owner's grant.** The grant is the membership's
  own list (`TenantMembership.restrictedAccess`), laid over the role's
  permissions by every context builder. One writer,
  `src/app-layer/usecases/membership-restricted-access.ts`, behind
  `PUT /api/t/:slug/admin/members/:membershipId/restricted-access`
  (`admin.owner_management`): an OWNER in person, by the built-in role, never
  a custom role, a key, an agent or a job. Adding needs an ACTIVE member who is
  not an External auditor or a Client, in a workspace that holds ERP; taking
  away is always allowed. Every change writes `MEMBER_RESTRICTED_ACCESS_CHANGED`
  naming the member by id. Two database CHECKs hold the list to the known keys
  and keep it off the two confined roles. The list ends with the membership:
  whatever ends or brings back a membership empties it in the same transaction
  and names what it held in the act's audit row
  (`usecases/membership-standing.ts`), so a person who returns holds a key only
  once an owner grants it again.
- **New keys use the same list.** The phases that build the data (P20 bank,
  P22 to P24 payroll) add their keys (for example preparing or releasing a
  payroll run) to `RESTRICTED_PERMISSION_KEYS` and the CHECK in one migration,
  and gate their reads on them. They never add a role default.
- Built in P02.1c. Since P02.2b a workspace that does not hold ERP reads all
  three keys false whatever the list says (`withHeldModules`), so a grant
  outlives a withdrawn module without reaching anything.

### D16. Background work follows the module

A module's work does not stop at the request: reminders, sweeps, automation
rules and agent runs act later, in the background. Each acts only where the
workspace holds the module when it acts, never where it held it when the work
was queued.

- **A job belongs to the module it is named for.** A module's jobs are named
  `crm-…` / `erp-…` (the boundary checks hold the name, and
  `tests/unit/module-registry.test.ts` holds every such job equal to its
  manifest's `jobs`). Every other job is Platform's or the legacy product's.
- **Admission is read when the job runs.** The executor registry, which every
  entrypoint (worker, scheduler, cron, CLI) executes through, asks
  `readModuleJobAdmission(module, payload)` before running a module's job. A
  module job always works for one workspace: a payload naming none is refused
  (`NO_TENANT`), and a workspace that does not hold the module now, because it
  was never granted, the grant was withdrawn or the workspace opted out, is
  refused (`MODULE_NOT_HELD`). A refusal is a pause, not a failure: the job
  does nothing, reports `pausedFor`, and is not retried, so the next scheduled
  run asks again. A read that fails is a failed run, retried as any other, and
  never runs the job.
- **A job's context holds what its workspace holds.** `buildSystemContext` and
  `buildDelegatedJobContext` take the modules a caller read and hold none
  otherwise. `buildTenantSystemJobContext`, `resolveMemberContext`,
  `resolveInitiatorContext` (and the API-key initiator) and the automation
  executor's rule actor read them when they build the context. Each context
  carries `heldModules`, so the row policy (D11) shows it a module's tasks only
  where the module is held, and masks every key of a module the workspace does
  not hold (P02.2b). `withTenantDb` binds no modules and sees no module task.
- **The owning client names the module.** The owning client is not under the
  row policy. A job that reads `Task` or a child table through it, by name or
  through a parameter typed for it, names `sourceModule` in the read: a where
  term (`sourceModule: null` for the legacy product's work) or a selected
  column it then filters with `keepRowsOfHeldModules`. The guard
  `task-engine-owning-client-reads-name-the-module` holds every such read
  outside the repositories, with no allowlist.
- **Uncertain effects.** A paused job wrote nothing, so there is nothing to
  undo. A job admitted before a withdrawal finishes the run it started, under
  the context it read; its writes to the task engine are still checked by the
  row policy against that context. The next run is refused.
- **Events and deduplication.** Today's automation bus hands an event on
  after the change commits, not inside its transaction; its consumer, the
  rule dispatcher, deduplicates per rule (the unique idempotency key on
  `AutomationExecution`), so a rule never acts twice, but an event can be lost
  if the process dies between the commit and the hand-off. A module's event
  must not be, so it goes through its own transactional outbox (P02.3b):
  - *Written with the change.* `appendModuleEvent(db, ctx, …)` takes the
    caller's transaction client, the one the change and its `logEvent` use,
    and writes a `ModuleOutboxEvent` naming the module, its consumer job, a
    model and a row id: identifiers only, never content. It refuses a job of
    another module or a context that does not hold the module (404,
    `MODULE_NOT_GRANTED`), and the row policy `module_visibility` and a CHECK
    refuse the same at the database.
  - *Published once, while held.* `module-outbox-dispatch` (every minute,
    Platform) claims unpublished rows `FOR UPDATE SKIP LOCKED`, enqueues each
    with the job id `module-event-<id>` and stamps it published in the same
    transaction. A workspace that does not hold the module then, or a job
    nothing registered consumes, is stamped held back with a code
    (`MODULE_NOT_HELD`, `UNKNOWN_JOB`) and never published later: re-granting
    a module does not replay what happened while it was withdrawn.
  - *Applied once.* The consumer reloads the record under the context the
    registry admitted and calls `consumeModuleEventInTx` in the transaction of
    its effect; a second run (a retry, a duplicate delivery) finds it stamped
    and rolls its effect back. One consumer stamps AFTER its effect instead:
    CRM's mailbox synchronisation (`crm-channel-sync`, P08.2) reads a
    provider page by page outside any transaction and writes each page in a
    transaction of its own, so no one transaction holds the whole effect. Its
    effect is idempotent on its own (one message per connection and provider
    id, the cursor moved only from the value it read), so a second run writes
    nothing twice, and the event is stamped once the run has finished.
    CRM's reply sender (`crm-mail-reply-send`, P08.2) spans two
    transactions too: it commits the reply SENDING before the provider is
    asked, and stamps the event in the transaction that settles the answer.
    Between the two the reply's own status holds the effect once (only a
    QUEUED reply is sent), so a second run sends nothing.
    CRM's campaign dispatch (`crm-campaign-dispatch`, P09.2a2) claims a
    batch of recipients in one transaction and settles each in a
    transaction of its own; one claim per recipient (a unique key), and a
    claim settled only while it is SUBMITTING, after asking whether the sink
    already holds its delivery key, hold the effect once, and the event is
    stamped in the run's last transaction. Its opt-out push
    (`crm-marketing-optout-push`) writes to the sink's own record, which
    keeps each fact once by its id, then stamps the event. Its sink-event
    reader (`crm-marketing-sink-events`, P09.3a) records each event the sink
    reported in a transaction of its own, once by the sink's event id under
    a lock per event, and consumes its request after the run, asking for
    another in the same transaction when events are left.
  - *Published contracts* (microservice enabler E1). Every event follows a
    contract its module declares in `src/lib/modules/<m>/events.ts`: a dotted
    name led by the module's root (`crm.deal.stage_changed`), a version from 1,
    the one consumer job and the records it may name. `appendModuleEvent`
    refuses an event no contract declares, and the row records the contract's
    name and version (a CHECK holds the pair and the module's prefix, and the
    one-way trigger freezes both). The contracts are published as an AsyncAPI
    3.0 document, [module-events.asyncapi.json](module-events.asyncapi.json),
    generated from the declarations and held equal to them by
    `tests/unit/module-event-contracts.test.ts`. A dispatcher that does not
    know a row's contract at its version leaves it for a newer build
    (`deferred_newer_contract`, never held back), as it leaves a newer policy
    revision. A change to what an event carries raises its version; a new
    event is a new contract. Rows written before contracts were recorded name
    none and are published as before.
  - *Across modules, by value.* An event names a consumer of its own module
    only, so one module tells another in two steps: its own job consumes its
    own event, copies what the other module's published contract asks for, and
    enqueues that module's job with the copy. The registry runs the second
    job only while the workspace holds the receiving module, and never replays
    one it left unrun. ERP answers a CRM invoice request this way
    (`erp-crm-request-answer`, then `crm-invoice-issued`): neither side reads
    the other's rows, and ERP's issue commits whatever CRM does.
  - *Policy revision.* Every event records `MODULE_POLICY_REVISION`, the
    revision of the module access rules its writer enforced, and so does every
    worker decision the registry logs. A dispatcher or worker running older
    rules leaves a newer event alone (`NEWER_POLICY`, retried, never paused),
    so a newer build in the same rolling deploy decides it.
  - *Uncertain effects are reported, not guessed.* A published event not
    consumed within an hour is counted (`modules.outbox.dispatch`, outcome
    `stale_unconsumed`) and logged by id; nothing re-publishes it, because
    whether its effect happened is the consumer's to say. Consumed events are
    deleted after 30 days; held-back and unconsumed ones are kept.
  The first writer is CRM's deal move (P04.1).
- **Legacy work about a module's record is checked when it acts (P02.H).**
  Three legacy surfaces can act or show later about a module's task, and each
  asks again:
  - *Automation.* Every action of every rule, whether fired by an event, a
    chain or a sub-flow, goes through `executeAction`, which reads the task's
    module first; where the workspace no longer holds it, nothing is sent,
    written or started, and the execution settles FAILED with
    `MODULE_NOT_HELD: …`, so the decision is on the record.
  - *Email.* An email about a module's task names its modules
    (`NotificationOutbox.sourceModules`, written by the task assignment
    emails, single and bulk). The outbox processor sends it only while the
    workspace still holds every one, and settles it FAILED (`MODULE_NOT_HELD`)
    otherwise.
  - *Bell.* A bell about a module's task names its module
    (`Notification.sourceModule`, written by the assignment, review-request,
    due and watcher bells and by an automation's NOTIFY_USER about such a
    task). The bell list shows it only while the workspace holds the module,
    and again once it does.
  Audit rows written while the module was held stay readable: the trail is
  immutable and names no module. That is a recorded residual of the P02
  review.
- **No session carries an entitlement.** Grants, opt-outs and restricted
  access are read from the database on every request and every job. The only
  module fact in a session is the `EXPLICIT` policy claim, which narrows the
  edge and cannot go stale: the mode is one-way and set only while the
  organization has no workspace (P02.1b). So a change in entitlement takes
  effect on the next request, with no session to invalidate.
- Built in P02.3 (jobs, contexts and owning-client reads), P02.3b (the
  outbox and the policy revision) and the P02 review (automation and email
  re-checked when they act).

### D17. Modules stay in one application, ready to be split

The owner's decision of 2026-12-19 stands: the modules are built in one
application, with one database and one identity; a module may run in its own
container from the same image, and none is extracted into a service. Each
phase still adds what a later split would need, where it fits, so that moving
a module out would be work on the boundary and not a rewrite:

- **E1. Versioned, published event contracts.** Every event a module hands to
  another process goes through its outbox under a named, versioned contract,
  published as AsyncAPI (D16, *Published contracts*). A consumer in another
  process could subscribe to the document as it is.
- **E2. A census of the shared tables each module reaches.** Module code
  already reaches no other module's tables and writes no shared GRC or Audit
  model (`tests/guardrails/module-data-access.test.ts`). Every Platform or
  shared model a module's code reads or writes directly is listed in
  [module-shared-tables.json](module-shared-tables.json) with the access kind
  and the reason, written as the service call that would replace it;
  `tests/guardrails/module-shared-table-census.test.ts` fails when a module
  reaches a new one, or a new kind of one, until the entry is written. The
  list is the inventory of what a split would turn into calls.
- **Already in place.** Cross-module calls only through a contract module
  (D8, the import rule); no foreign key between modules or from legacy code
  into one; consumers that apply an event once (D16); no transaction spans two
  modules' tables, because no module writes another's.

A later phase adds a contract for each new event and an entry for each new
shared table it reaches, in the same pull request.

## Module combinations (U16)

The owner decided U16 on 2026-12-22: an organization may hold any mix of GRC,
CRM and ERP, and an audit firm's organization is refused CRM and ERP. PM,
Islestone's module, joined the mix on 2026-12-29 (owner decision 862). The
conditions below still decide when each combination is switched on:

| Combination | Position | Condition |
|---|---|---|
| GRC alone (legacy Compliance) | Unchanged | Its baseline rows do not move |
| Audit alone (legacy audit firm) | Unchanged | Its baseline rows do not move |
| CRM alone | Allowed once P13 passes | Explicit mode, external books |
| ERP alone | Allowed once P27 passes | Explicit mode, CRM off |
| CRM + ERP (Business) | Allowed only after the D8 contract tests pass (P10, P13) | Explicit mode |
| CRM, ERP or both, with GRC | Allowed by U16 | The conditions of the CRM and ERP rows above |
| PM alone, or with any of the above | Allowed by decisions 836 and 862 | `tests/integration/pm-beside-business-modules.test.ts` passes |
| Anything + Audit in one workspace | Not offered | Audit independence: an audit firm's workspace never holds the client's books |

## Rollback

Each decision reverts to a hypothesis by itself, per the pack's recovery
rule: the affected integration stays off and prior evidence is kept. Because
no grant or route exists yet, reverting any P00 decision changes no
behaviour; the baseline test is what proves it.

## Roadmap (future direction)

| Phase | Builds | Gate |
|---|---|---|
| P01 | Done: `src/lib/modules` manifests and the deny-by-default module gate (D3, P01.1); the switcher, rails, scoped recents and cached-render guard (D4, P01.2); synthetic `crm/accounts` and `erp/accounting` slices (P01.3; since replaced by real records); the organization console's module switcher and module pages (D4, P01.4) | Met in CI: every row under `crm` and `erp` reads `REFUSE` for every legacy profile, and no other row moved. Production proof (a direct URL and an API key against each new root) is P01.H's |
| P02 | Policy mode and grant rows given to an organization, with per-workspace opt-out and an audited grant command (D2, D14); payroll, bank and treasury keys off for OWNER and ADMIN until granted (U20, D15); task visibility by source module (D11, P02.2a), by link with the first link type; module sections in the admin console (D12); module agent tools on the shared engine (D13; offered only where the module is held, P02.2b); background jobs and job contexts that follow the module (D16, P02.3) and a transactional outbox for module events (D16, P02.3b) | The two `it.todo` cases in the baseline test pass; legacy rows unchanged; a GRC-only reader sees no CRM task through any task surface |
| P05 | CRM follow-ups on the shared task engine (D11): account and deal link types, the daily view and reminders | One task list across CRM and GRC for a reader who holds both, and no CRM task for one who holds only GRC |
| P10, P13 | The CRM → ERP intent contract (D8); the CRM-only release | Contract tests for both directions with each grant revoked |
| P27 | Native books per entity (D5) | Reconciled cutover; ERP releases with CRM off |
