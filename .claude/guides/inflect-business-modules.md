<!-- Moved out of CLAUDE.md on 2027-01-01 so that the file every session loads
stays small. Read this guide before working in the area it covers; CLAUDE.md
keeps a short summary and a pointer here. -->

# Inflect Business modules (CRM, ERP, PM)

CRM and ERP are modules beside the legacy code (GRC, Audit, Platform), and each
must run alone. `docs/inflect-business/ownership-map.json` owns every route,
job, schema file, role and side door (P00, #6347). A file belongs to a module
when a segment of its path is `crm` / `erp` or starts `crm-` / `erp-`
(`eslint-rules/module-boundaries.js`, the ONE rule every check reads); any
other file is legacy, so misplaced module code can reach neither a module's
internals nor its tables. Seven checks hold the line, none with an allowlist
beyond the two empty, reviewed grant lists and the task look-alikes:

- **Imports** (`local/module-boundaries`): another module only through its
  contract (`src/lib/modules/<m>/contract.ts` or `contract/**`); a contract
  imports none of its own internals; legacy code imports no module code but
  through `SEAMS` (the registry reading manifests, the tool registry reading
  each module's `agent-tools.ts`); a module imports from `src/app-layer/` only
  `PLATFORM_APP_LAYER`, never a GRC or Audit usecase; a module loads no model
  or agent SDK (`AGENT_PACKAGES`) and takes from `src/lib/agentic`,
  `src/lib/mcp` and `src/lib/ai` only `import type` from
  `src/lib/mcp/tools/types`, in `src/lib/modules/<m>/agent-tools.ts`
  (`AGENT_ENGINE_SEAMS`).
- **Data** (`tests/guardrails/module-data-access.test.ts`): module code reads
  and writes its own and Platform models, reads a model shared with it through
  the delegate only (never a write, never raw SQL); legacy code touches no CRM
  or ERP model. Ownership is the map's `schemaFiles` + `modelOverrides`, so a
  new `crm.prisma` is judged the moment it is registered.
- **Relations and placement** (`module-schema-relations`,
  `module-route-placement`): no foreign key between CRM and ERP or from legacy
  into a module, none by cascade into a shared GRC/Audit model; a route's path
  and its owner agree; a schema file is named for its module; a module job is
  named `crm-…` / `erp-…`.
- **The task engine is the glue** (`module-task-engine`; owner decision
  2026-12-13): `tasks.prisma`, every `tasks` route and every `task-…` job are
  PLATFORM, so every module, current and future, reaches them. No model or
  enum outside `tasks.prisma` is a task of its own (a name that says task, or
  a due date plus an assignee); a module's work items are Tasks, attached to
  its records through `TaskLink` and the task usecases (which every module may
  import), never a key from a module model into a task table and never a
  delegate call or raw SQL on one. The engine grows no new key into a domain
  model either. The legacy look-alikes are listed with reasons and only shrink.
- **One admin console** (`module-admin-console`; U24, owner decision
  2026-12-13): the console and the Platform settings it names (members, roles,
  sign-in, keys, security, notifications, integrations, billing, workspace
  settings, AI) are PLATFORM. A module's settings are a section at
  `admin/crm…` / `admin/erp…`, never a `settings`, `admin` or `config`
  segment under the module's own pages, and never nested under another console
  root (`admin/modules` is OWNER-only by its route rule, and a nested section
  inherits that by prefix). The organization's module grants (U26) are
  PLATFORM when P02 adds them. Since P04.2b the module gate holds a section
  like the module's root: `classifyModulePath` reads `admin/<root>` and
  `admin/<root>-…` in the workspace tree as `kind: 'module'` with
  `adminSection: true` (`moduleOfAdminSection`), so the edge, the context
  builders and the `(app)` layout refuse it where the workspace does not hold
  the module, explicit mode admits it to that gate, and legacy profiles are
  REFUSE in the baseline. `moduleOfPathname` stays the module's PAGES only
  (the shell keeps the console's navigation in a section); ask
  `moduleOwningPathname` for "does this path need the grant". A section is
  declared in the manifest (`adminPages`, `adminApis`, held equal to disk by
  the registry test), owned by its module in the map (`api:admin/crm`), and
  each route carries a literal `requirePermission` of a key of its own module
  with a rule in `route-permissions.ts`. The console's own role gate still
  applies at the edge (OWNER and ADMIN), so a custom role carrying a module
  key on a non-admin membership does not open a section. A section's page
  (P04.2c) sits under `(app)/admin/<root>/`, its layout asks
  `modulePageRefusalTarget` (the grant) and the page `gateAdminPage` with a
  row in `ADMIN_PAGE_REQUIREMENTS` naming the module's key. The admin landing
  links a section only through the manifest's `adminNavigation` (each entry
  one of its `adminPages`, behind one of its own keys), read by
  `moduleAdminSections` (`src/lib/modules/admin-sections.ts`): a section
  titled by the module's name, shown only where the workspace holds the
  module and the person holds the entry's key. Never hand-write a module
  pill into the landing's legacy sections.
- **One agentic engine** (`module-agent-engine`; U25): runs, the proposal
  queue, the AI settings, the organization's engine switches and the engine
  jobs are PLATFORM; the full register (`agents`, `admin/agents`) stays GRC,
  since module users get the lightweight builder (P11), not the register. No
  module model, enum, job or route is agent machinery of its own (a name that
  says LLM, prompt, embedding, copilot, MCP, A2A, an agent's run, profile,
  tool or session, a model or tool call; "agent" alone never matches), and
  module code touches no `agentic.prisma` table, nor `AiDecisionLog` or
  `AgentActionReceipt`, whatever the map says their owner is.
  The lightweight builder (P11.3c) is `admin/agent-builder`, a PLATFORM root
  beside `admin/agents` (`usecases/agent-builder.ts`, every route a literal
  `requirePermission('admin.agent_registry')`, behind `AGENT_PROFILES`). It is
  not a second register: building calls the register's own usecases in
  order (`registerAgentInTx`, `grantAgentTool`, `createAgentProfile`,
  `submitAgentProfileVersion`), and approval, Test run, risk assessment and
  switch-on are the register's acts, four-eyes included. It offers only the
  held modules' agent tools (`builderToolsFor`, from
  `MCP_MODULE_READ_TOOL_NAMES`) and templates (each module's
  `src/lib/modules/<m>/agent-templates.ts`, read through
  `src/lib/modules/agent-templates.ts`, a SEAM), and it derives the
  register's answers (autonomy, data scope) from the tools, never from the
  caller; the EU AI Act questionnaire is the person's, all four answers. It
  shows and acts on only agents whose whole authority is module tools
  (`isBuilderAgent`); any other agent is a 404 (`AGENT_NOT_IN_BUILDER`) and no
  register act is called. Refusals are literal sentences at their throws, so
  the error dictionary carries their Bulgarian. A same-name build is refused
  under a per-workspace advisory lock (`AGENT_NAME_IN_USE`), so a second click
  makes no second agent.
- **Explicit module policy** (P02.1b): an organization in `EXPLICIT` mode
  (`Organization.modulePolicy`, one-way, set by the platform operator only
  while it has no workspace) reaches the Platform surfaces and the modules it
  holds, nothing of GRC or Audit, asked after the module gate and before the
  edition at the edge (claim `modules: 'EXPLICIT'`), in the three context
  builders and in the `(app)` layout. The allowlists in
  `src/lib/modules/policy.ts` are held equal to the map's `PLATFORM` roots
  (`tests/unit/module-policy.test.ts`); a new Platform root is decided there.
  A Platform surface that names a GRC record kind, permission domain, provider
  or job asks `module-policy-surface.server.ts` (a screen, `useOffersPage`, over
  the list the server computed), never a copied list; `legacy-surfaces.ts` maps
  each kind to its page, and a new kind is classified there.
- **A module's task is seen only where the module is held** (P02.2a, U23).
  `Task.sourceModule` (`GrantedModule`, NULL = the legacy product's) is set at
  creation and frozen by trigger; the RESTRICTIVE row policy
  `module_visibility` on `Task` and its three children shows a module's rows,
  and admits writing them, only when `app.held_modules` lists the module.
  `runInTenantContext` / `runInTenantReadContext` bind it from
  `RequestContext.heldModules` (`heldModulesSetting` in
  `src/lib/modules/gate.ts`), which `getTenantCtx`, `getLegacyCtx` and
  `finaliseApiKeyAuth` fill from `readHeldModules`, and the list and dashboard
  caches key on it. A context without it holds nothing: never default it to
  every module, and never read module tasks through the owning client to get
  round the policy. Since P05.1a the binding is the held modules the PERSON
  may read (`modulesReadableBy`: CRM needs `crm.view`, ERP either desk's view
  key, `erp_accounting.view` or `erp_inventory.view`; `MODULE_ROW_READ_KEYS`
  names each module's keys), so an auditor in a CRM workspace, or an API key
  without `crm:read`, sees no CRM task in any list, route or tool. A module
  task on a record private to its owner names that person in
  `Task.visibleToUserId` (only a module task may, CHECK), and the RESTRICTIVE
  `task_visible_to` hides it, and its children, from everybody else, the
  OWNER included, against `app.user_id`, which both contexts bind; a
  transaction naming no person sees none. A module task for a GROUP names an
  audience from a closed list in `Task.visibleToAudience` (P22;
  `src/lib/modules/task-audiences.ts` and a CHECK hold the same list), and the
  RESTRICTIVE `task_audience` hides it, and its children, from everybody whose
  `app.task_audiences` does not name it; an API key and an agent belong to
  none. A cached task read keys on the person and their audiences whenever a
  module is readable (`taskRowScopeKey`), and so does
  every cached payload carrying task rows or counts: the task, control and
  risk lists, an aggregate depending on `task` (`rowScope`; its `scopeKey`
  stays the bare tenant id, which names the counters writes bump) and every
  `cachedSsrPayload` page (`scope`). A cache hit skips RLS and the usecase's
  assertion, so both helpers also require `authorize`, run before the cache
  is read: the assertions the usecases behind `compute` make
  (`tests/guards/cached-reads-ask-for-every-reader.test.ts`,
  `docs/response-caching.md`). `TaskLinkEntityType` holds `ACCOUNT` and `DEAL`
  for CRM's own writer, and `PURCHASE_ORDER`, `STOCK_EXCEPTION` and
  `REORDER_PROPOSAL` for ERP's (P25.1a): the generic link path and its schema
  refuse all five.
- **A module's keys and agent tools follow the module** (P02.2b, U25). A
  permission domain named for a module (`erp`, `erp_…`, `crm`, `crm_…`;
  `moduleOfPermissionDomain` in `src/lib/permissions.ts`) holds only that
  module's keys, both ways (`tests/unit/module-permission-keys.test.ts`), and
  `withHeldModules` switches every one of them off where the workspace does not
  hold the module, AFTER the role and the restricted grant
  (`resolveTenantContext`, `finaliseApiKeyAuth`), so `requirePermission` needs
  no module branch. A module's agent tools live in
  `src/lib/modules/<root>/agent-tools.ts`, are joined to the registry only for
  a held module (`moduleReadToolsFor`), and each names a key of its own module.
  Never give a module key to a legacy domain or a legacy key to a module
  domain: the mask reads the domain name, nothing else.
  CRM's first tools (P11.3c) are `crm_get_sales_metrics`,
  `crm_list_sales_metric_records` and `crm_list_deals`: each the read a seller
  makes on a CRM screen, through that screen's usecase (so a private account is
  its owner's alone, an agent's key included), under `crm.view` and the key
  scope `crm:read`, with strict arguments. Their names are copied, by module,
  into the leaf catalogue (`MCP_MODULE_READ_TOOL_NAMES` in
  `src/lib/mcp/tool-catalogue.ts`, held equal to each module's list by
  `mcp-tools-use-shared-authz`), so a tool can be granted to an agent and
  named on its policy card. They are NOT in `MCP_READ_TOOL_NAMES`, which the
  auditor's remit reads. `grantAgentTool` refuses a module's tool where the
  workspace does not hold the module (400 `MODULE_NOT_HELD`), and the Tools
  tab offers one only where it does; a grant row left after a module goes
  still resolves nothing, because the registry offers the tool only for a
  held module.
  Customers, contacts and orders are five more, a signed-in person's assistant's
  alone (`MCP_MODULE_PERSON_TOOL_NAMES`), over narrow reads of their own
  (`usecases/crm/assistant-reads.ts`). A contact's e-mail address and telephone
  number never enter a tool result (owner decision, 2026-12-30): the model is
  told whether one is on record, and the card under the answer reads them in the
  browser. Never return either from a tool.
  A module PROPOSES through the one proposal queue (P11.3c3), never a queue
  of its own: kind `MODULE`, with the row naming `sourceModule` and
  `moduleAction` (CHECK-paired, frozen by trigger). A module declares its
  actions in `src/lib/modules/<root>/agent-proposals.ts` (read through the
  registry `src/lib/modules/agent-proposals.ts`, a seam): a strict item
  schema, `prepare` (reads what the item names as the proposer may see it; a
  private record is refused), a strict stored schema, the reviewer's fields
  and `apply`, which runs the module's own usecase AS THE APPROVER, keyed by
  the proposal so a retry opens one record. The tool name and key are copied
  into the leaf catalogues (`MCP_MODULE_PROPOSE_TOOL_NAMES`,
  `module-proposal-catalogue.ts`). Every queue read filters by
  `visibleProposalWhere` (the modules the reader may read), so a module's
  proposal is hidden, unreadable and unapprovable where the workspace stops
  holding it; approval refuses edits, re-parses the stored payload, and asks
  the approver for the record's own key (`MODULE_PROPOSAL_APPROVER_NEEDS_KEY`).
  Rows about a record the module has closed to the reader (PM: a private
  project) are left out too, runs of agents as well as proposals: a new reader
  of either asks `usecases/module-record-visibility.ts` (Islestone 8.4c).
  `MODULE_PROPOSALS_IMPLEMENTED` in `proposal-kind-rollout.ts` is the brake,
  released since deploy 2 (P11.3c3b, its own commit): set back to false it
  refuses proposing and approving and withdraws the tools, from runs and from
  the agent builder, while every reader keeps reading the rows. CRM's first
  action is `crm_propose_task` (key `crm.accounts_manage`, scope `crm:read`).
  The agent builder offers a held module's propose tools beside its read tools
  (`builderToolsFor`, each with its `capability`), derives autonomy 2 for
  them, and a version naming only propose tools runs no Test run
  (`profileNamesNoReadTool`).
- **A module's background work follows the module** (P02.3; contract D16).
  A job named `crm-…` / `erp-…` runs only for a workspace that holds the module
  WHEN IT RUNS: the executor registry asks `readModuleJobAdmission` first and
  pauses it otherwise (`pausedFor`, success, no retry; a payload naming no
  workspace is `NO_TENANT`; a failed read is a failed run). Job contexts read
  the workspace's modules when built (`buildTenantSystemJobContext`, the
  member and initiator resolvers, the automation rule's actor); a context
  built without that read holds none. A read of `Task` or a child through the
  owning client (by name, or a parameter or alias typed `PrismaClient`) names
  `sourceModule` in its argument, as a where term or a selected column filtered
  by `keepRowsOfHeldModules`, held by
  `tests/guards/task-engine-owning-client-reads-name-the-module.test.ts` with no
  allowlist. No session carries an entitlement, so nothing needs invalidating
  when one changes.
- **A module's event goes through its transactional outbox** (P02.3b; D16).
  `appendModuleEvent` (`src/app-layer/automation/module-outbox.ts`) writes a
  `ModuleOutboxEvent` with the caller's transaction client, beside the change
  and its audit row, naming a consumer job of the SAME module (a CHECK) and
  only for a context holding the module (the row policy). The every-minute
  `module-outbox-dispatch` publishes committed rows once (`FOR UPDATE SKIP
  LOCKED`, job id `module-event-<id>`), only while the workspace holds the
  module, and stamps the rest held back for good (`MODULE_NOT_HELD`,
  `UNKNOWN_JOB`); a consumer applies an event once by stamping it with
  `consumeModuleEventInTx` in its own effect's transaction. Every event and
  every registry decision records `MODULE_POLICY_REVISION`; raise it in the
  change that alters what a grant, an opt-out or a module key admits, and an
  older worker then leaves newer work alone (`NEWER_POLICY`, retried). Never
  publish a held-back event, and never re-publish a stale one: whether its
  effect happened is the consumer's to say. Every event follows a contract
  its module publishes (microservice enabler E1, D16/D17): a dotted name and a
  version in `src/lib/modules/<m>/events.ts`, naming its consumer and the
  records it may carry; `appendModuleEvent` refuses an undeclared one and
  records the name and version on the row (CHECK `…_contract_shape`, frozen by
  the one-way trigger), and a dispatcher that does not know a row's contract
  at its version leaves it (`deferred_newer_contract`). A new event is a new
  contract, a changed payload a raised version, and
  `docs/inflect-business/module-events.asyncapi.json` is regenerated with
  `UPDATE_MODULE_EVENTS_ASYNCAPI=1`. Each Platform or shared table a module's
  code reaches directly is listed with its reason in
  `docs/inflect-business/module-shared-tables.json`
  (`tests/guardrails/module-shared-table-census.test.ts`, E2): a new reach is
  a reviewed entry, the inventory a split would turn into calls.
- **Legacy work about a module's record asks again when it acts** (P02.H).
  `executeAction` reads a task's `sourceModule` before any automation action
  (every dispatcher comes through it) and refuses with `MODULE_NOT_HELD` where
  the workspace no longer holds the module; an email about a module's task
  names it in `NotificationOutbox.sourceModules`, and `processOutbox` settles
  it FAILED instead of sending it; a bell about one names it in
  `Notification.sourceModule`, and the bell list leaves it out while the
  module is not held. A new legacy side effect that can act or show later
  about a module's record names the module and asks the same way.
- **The bell's read and done times, and the module's types** (Islestone P9,
  owner decisions 812 and 842). `Notification.readAt` follows `read` by the
  trigger `notification_read_at_follows_read` for every writer (CHECK
  `Notification_read_at_with_read`), so never set one without the other in raw
  SQL; `archivedAt` is the Inbox's Done, and the bell (`listMine`) lists no row
  that has it. The PM module's types are `PM_`-prefixed values of Platform's
  `NotificationType` and `EmailNotificationType`. Since A12b the module's one
  bell writer (`src/app-layer/notifications/pm/bells.ts`) writes the bells, and
  nothing else does: `tests/guards/pm-notification-types-writers.test.ts` holds
  which files may name a type, that only that one creates the rows, and that it
  asks each person's own choice under the workspace's mute list (A12e). A new
  module's types take its own prefix.
- **The Islestone module's gate** (PM; module map, F1). Every PM usecase calls
  `pmGate` or `assertPm(ctx, [domain, action])` first
  (`src/app-layer/usecases/pm/policy.ts`): the workspace holds PM (404
  otherwise), then one key of the module's domains, which come from the role
  in the module, never an inflect role; a refusal writes `AUTHZ_DENIED`
  (`PM_<DOMAIN>_<ACTION>_REQUIRED`). A rail entry may name a heading
  (`sectionKey`) and a key (`permission`); the rail hides what the person
  cannot open, and the gate still decides. Client code reads the held modules
  through `heldModulesKey`, never by naming roots.
- **CRM's records** (P03.1a, `prisma/schema/crm.prisma`,
  `src/app-layer/usecases/crm/`). Every usecase asks `crmGate` /
  `assertCrm` first (the module gate, then one `crm.*` key; a WHO refusal
  writes `AUTHZ_DENIED`). A PRIVATE account or person is its owner's alone:
  every read, list and suggestion takes `visibleRecordWhere` /
  `visiblePersonWhere`, and an unseen record is a 404, never named. Who sees a
  TEAM account or person, and who owns it, is changed only by its owner or a
  `crm.team_manage` holder (`assertMayPlaceRecord`, 403 `CRM_RECORD_NOT_YOURS`;
  a record nobody owns is the manager's to give), and an account stays the
  team's while an open deal there is not the caller's own (409
  `CRM_ACCOUNT_HAS_OTHERS_DEALS`); its other fields stay any
  `crm.accounts_manage` holder's. A lead is
  its owner's, all leads a `crm.team_manage` holder's. Conversion claims the
  lead by a version bump FIRST, so a replay or a concurrent loser returns the
  first result; the database keeps one `LEAD_CONVERTED` per lead (partial
  unique) and a converted lead converted (trigger). A verified identifier is
  unique per workspace, kind and jurisdiction (partial unique), never across
  workspaces. The encrypted contact columns are named `emailAddress` /
  `phoneNumber` / `enquiry`, never a name other models use in plaintext
  (`email`, `phone`, `message`): a manifest field NAME is encrypted on every
  model outside the manifest, so listing `email` would have encrypted
  `User.email`. Their hashes are
  `hashForLookup('crm:email:' + v)`, a domain no sign-in lookup computes. The
  timeline is append-only (trigger admits only a key-rotation re-wrap of a
  note; `app_user` has no DELETE).
- **CRM's intake forms and consent** (P03.1b, `usecases/crm/intake-*.ts`,
  `usecases/crm/consent.ts`, `lib/crm/`). The public endpoint
  `/api/crm-intake/:publicId` (in `PUBLIC_API_REGEXES`, its own IP limits)
  takes the workspace, version, source and assignment from the FORM, never
  from the body, which is strict at every level. It is the one usecase on
  the global client (`intake-public.ts` in `no-direct-prisma`'s allowlist):
  it reads the form by its unguessable `publicId`, refuses (one 404) a form
  not published or a workspace not holding CRM, then works in that
  workspace's own context. A submission key is held under an advisory lock:
  the same key and body returns the first result, another body under it is
  409 `CRM_INTAKE_KEY_REUSED`; a second lock per contact hash makes
  concurrent enquiries from one person reach ONE open lead (same address or
  number AND same name key; a shared mailbox under another name is a new
  lead). A new lead goes to the first listed assignee who can still work
  leads, else to the review queue (no owner). Consent is a history per
  contact point (keyed hash) and purpose in `CrmConsentEvent`, never a flag
  on a person: any applicable withdrawal outranks every grant, earlier or
  later (`consentEligibility`; a `*` withdrawal covers every purpose), because
  a public form does not show that its sender holds the address: a form sent
  in after a withdrawal is recorded as evidence and makes nothing eligible.
  One database read returns the deciding fact (`readDecidingConsentFacts`),
  and every other reader orders as it does, the sink's record included. A grant
  exists only from a form, with the version and a hash of the words agreed
  to (CHECK `CrmConsentEvent_grant_evidence`), so an import, a seller or a
  merge can withdraw and never grant. Versions, submissions and consent are
  written once (trigger `crm_written_once`; no DELETE for `app_user`). The
  route is CRM's though it sits outside `crm/`: the baseline helper reads
  its usecase's module check (`moduleSelfGateOf`), so legacy profiles REFUSE.
- **CRM's seller API and search** (P03.2a, `src/app/api/t/[tenantSlug]/crm/`,
  `schemas/crm/seller.schemas.ts`, `usecases/crm/search.ts`). Every route is
  a literal `requirePermission('crm.<key>', …)`, so a workspace without CRM
  is a 404 before the key is read, and a body is strict: a `tenantId`,
  `createdByUserId` or `source` in it is a 400, never ignored. The manifest's
  `apis` lists every template on disk. A seller's lead takes an idempotency
  key (body `submissionKey`, else the `Idempotency-Key` header): a replay by
  the same person with the same input returns the first lead (200), any
  other input or person under the key is 409 `CRM_LEAD_KEY_REUSED`
  (`assertSameLeadReplay`), so a key never reveals another seller's lead.
  `searchCrm` is CRM's own search, asked through `assertCrm(…,'view')` and
  the same visibility wheres as the lists (a private record is its owner's
  alone, an OWNER included): names by `contains` on the folded keys (any
  case, any script, accents folded), an address or number only WHOLE by its
  keyed hash (never partial, and no contact detail or hash is returned), a
  company number only exactly, per workspace. Each type reads one past its
  cap and says `truncated`. Deals are found by their own title. The command
  palette asks it as a module's search provider (`crm.search.quick`,
  `src/lib/search/module-search.ts`, #6957), and only for a person holding
  `crm.view` (`MODULE_SEARCH_PERMISSION`): a refused request writes an
  `AUTHZ_DENIED` row for every search they type. A module that joins the
  palette names its keys there (any one is enough).
- **CRM's screens** (P03.2b, `src/app/t/[tenantSlug]/(app)/crm/`). The
  P01.3 synthetic accounts are gone: the home, the lead inbox, the customer
  list, the lead page, the account profile (People, Timeline, Deals,
  Documents), the person page and CRM search read the real records through
  the usecases the API uses, and a page computes an edit affordance as the
  usecase decides it (a PRIVATE record is its owner's alone). A list's first
  page is read on the server for the URL's filters, and the browser then
  reads the API with the SAME path (`accountListPath` / `leadListPath`), so
  a filter in the URL is the server's query, never a client-side filter. The
  home's counts are `getCrmOverview`, under the lists' visibility wheres; the
  review queue is counted only for `crm.team_manage` and is `null`, never 0,
  for anybody else. Conversion chooses a VERIFIED company-number match by
  default (`defaultAccountChoice`) and lists name, address and number matches
  as suggestions it never chooses. Deals and Documents are empty states
  until P04. The screens' value lists mirror the server's enums
  (`tests/unit/crm/screen-value-lists.test.ts`); one form adds and edits each
  record kind, so each carries one primary.
- **CRM's CSV import** (P03.3a, `src/lib/crm/import-{file,fields,rows}.ts`,
  `usecases/crm/import{s,-plan,-commit}.ts`). Staging takes `crm.import`
  and a stable import key: the same bytes, kind, source and reading under the
  key return the batch (`replayed`), anything else is 409
  `CRM_IMPORT_KEY_REUSED`. The file is read ONCE at staging (encoding by BOM,
  strict UTF-8, else windows-1251 by RUNS of high bytes, else 1252, with
  `encodingCertain: false`); cells live encrypted on `CrmImportRow`. Mapping
  is the dry run: `planCrmImport` plans every row with batched reads only
  (alias of the same source, then a VERIFIED identifier, or address AND name
  key; anything weaker is NEEDS_REVIEW; visibility wheres on every read, so a
  private record is never matched, suggested or named). A row's identity
  decision (`decideCrmImportRow`) is recorded once, with who and when; a
  SAME_AS_LINE row waits until its partner commits. Commit is chunked, takes
  the batch lock then the source lock, and is idempotent by row status, so a
  retry or two requests at once create each record once; an alias written by
  an earlier row wins over a CREATE plan. A match never overwrites a field:
  it adds identifiers (unverified), links and aliases. An import writes no
  GRANTED consent, ever: an opt-out cell records one `*` withdrawal
  (`IMPORTED_OPT_OUT`) unless the latest fact already is one, and an opt-out
  column whose header reads as consent is refused
  (`CRM_IMPORT_CONSENT_COLUMN`). Every effect is a `CrmImportJournalEntry`
  (one-way, no DELETE for `app_user`); reversal pauses the batch, undoes
  links, identifiers and aliases newest first, then deletes a created record
  only where its version, links, identifiers, aliases, converted leads and
  timeline are still the batch's own (`changedCreatedRecords`), keeps the
  rest as KEPT_CHANGED for review, and never undoes a withdrawal
  (KEPT_SUPPRESSION). Rejects export through `toCsv`, so a formula cell is
  neutralised. The routes (P03.3b) are under `crm/imports/`, each a literal
  `requirePermission('crm.import', …)` with a strict body
  (`schemas/crm/import.schemas.ts`); staging is multipart, one `file` and
  the known text fields once each, anything else or a declared length over
  the cap refused before the usecase. The screens (P03.3c) are
  `crm/imports` and `crm/imports/[importId]`, linked from the customer list
  for `crm.import` holders only; the upload dialog mints one import key per
  opening and keeps it across retries, and commit and reversal call their
  routes in a bounded loop until the batch leaves COMMITTING or REVERSING.
- **CRM's deal pipeline** (P04.1, `crm.prisma` `CrmPipeline` / `CrmStage` /
  `CrmDeal` / `CrmStageChange`, `usecases/crm/{pipelines,deals,deal-moves,deal-outcomes}.ts`).
  A deal's visibility is its account's (`visibleDealWhere`); working one takes
  `crm.deals_manage` and being its owner or a `crm.team_manage` holder
  (`assertMayWorkDeal`). Every workspace gets one default pipeline (partial
  unique, under an advisory lock) with New, Quote, Negotiation and ONE Won
  and ONE Lost outcome (partial unique per kind); only OPEN stages carry a
  position (CHECK), and a stage is retired, never deleted. Retiring a stage
  updates it FIRST (its row lock), then locks its deals `FOR UPDATE` and moves
  each with a MIGRATED change, or refuses `CRM_STAGE_HAS_DEALS` with no
  destination. `moveCrmDeal` takes `toStageId`, `expectedVersion` and a
  `commandId` (unique per workspace): the same command by the same person
  with the same input replays the first result, any other is 409
  `CRM_DEAL_COMMAND_REUSED`; a stale version is 409 `CRM_STALE_VERSION` with
  the latest deal in `details`. The move locks the destination stage
  `FOR SHARE`, bumps the version conditionally, writes the change, the
  timeline, the audit row and a `ModuleOutboxEvent` in one transaction. A
  move into another pipeline needs `transfer` (TRANSFERRED), LOST needs a
  reason code, leaving WON/LOST or correcting the latest move needs a note
  (`moveNote`, encrypted). The deal trigger holds `lostReason` iff LOST and
  `closedAt` iff not OPEN; the change CHECK holds the version chain
  (`toVersion = fromVersion + 1`); history is append-only. Amounts are `Int`
  minor units capped at 2,000,000,000 with an ISO currency (`lib/crm/money.ts`
  parses decimals by digits, never a float), and every total is per currency
  (`summarizeCrmPipeline`, BigInt sums, from the list's own where). Never make
  an amount `BigInt` or `Decimal`: the audit extension's `JSON.stringify` of a
  BigInt throws and the row is lost silently. `crm-deal-stage-changed`
  (`src/lib/modules/crm/jobs.ts`, a SEAM from the executor registry) makes a
  PROSPECT account a CUSTOMER when the deal is in WON when applied; it never
  demotes, never moves INACTIVE, and nothing reaches ERP. An import reversal
  keeps an account that has deals. The routes (P04.2a) are `crm/deals`,
  `crm/deals/[dealId]`, `crm/deals/[dealId]/moves`, `crm/pipelines` and
  `crm/reports/pipeline`, each a literal `requirePermission` with a strict
  body (`schemas/crm/deal.schemas.ts`). An amount is decimal TEXT, never a
  JSON number. A move takes `stageId`, `expectedVersion` and one command id
  (`commandId`, else the `Idempotency-Key` header; neither is a 400) and
  answers 201, or 200 for a replay. A transfer flag on a move that is not a
  transfer is refused, so the flag is part of what a retry repeats. The list
  and the report take the same filters (currency included), and the report
  answers its `filters` for the drill-down. Its `asOf` is answered only when
  no deal the caller may see changed since, because earlier amounts are not
  kept (409 `CRM_REPORT_HISTORY_UNAVAILABLE`, a time to come is a 400).
  Pipeline stage settings (P04.2b) are CRM's section of the admin console,
  under `/api/t/:slug/admin/crm/` (`schemas/crm/pipeline-settings.schemas.ts`):
  `pipelines` POST, `pipelines/[pipelineId]/stages` POST,
  `pipelines/[pipelineId]/stage-order` PUT, `stages/[stageId]` PATCH and
  `stages/[stageId]/retire` POST, each a literal
  `requirePermission('crm.team_manage', …)` with a strict body naming the
  pipeline version it read. Reading pipelines stays the seller API's.
  The page is `admin/crm` (P04.2c): one name dialog adds a pipeline, adds a
  stage and renames one; retiring asks a destination for the stage's deals
  (the previous open stage by default); a 409 `CRM_STALE_VERSION` reloads
  the pipelines and asks the person to make the change again, never retries
  it alone. Its client code that both surfaces need lives in `src/lib/crm/`
  (`send.ts`), because one route surface never imports another's.
  The board and the list (P04.3) are one page, `crm/deals`, reading ONE
  list (the same API pages, the same key) under one set of URL filters
  (owner, stage, expected close, outcome, currency, search; `view=list` and
  `deal=<id>` beside them), and the totals above them are the pipeline
  report for exactly those filters, per currency, EUR first, never
  converted: every deal on screen, the open pipeline and what was won. A
  column shows a total in every currency on screen, zero where it holds no
  deal. A move, by drag or by the card's Move menu (`role="menu"`, the
  keyboard path), is the move command alone: shown at once
  (`OPTIMISTIC_MOVES` in `use-deal-moves.ts`, the rollback switch), then
  laid over with the server's answer until the list reads the deal at that
  version; a stale refusal shows the deal as the server holds it
  (`details.latest`), and an unanswered move is sent again only by the
  person, under the SAME command id. A move needing a lost reason or a
  note opens the move dialog first; a correction sends `correctsChangeId`
  from the deal sheet. The totals are re-read after each answer, so a
  column total lags a move still on its way. A transfer between pipelines
  is the API's alone. The account's Deals tab reads `listCrmAccountDeals`
  under the same visibility.
- **A module task is written only by its module** (P05.1b, U23). The
  generic task usecases refuse a module task by name (409
  `MODULE_TASK_OWN_ROUTES`: edit, status, assign, delete, every bulk verb,
  links, comments, watchers, evidence (an upload naming the task included)
  and the checklist), through `refuseModuleTaskWrite` in
  `usecases/task-module.ts`, the Platform writer a module calls.
  `bindModuleTaskWriter` names the module for the transaction
  (`app.task_writer_module`, only for a held module and a person), and the
  RESTRICTIVE `module_task_writer_*` policies on `Task` and its three
  children admit an `app_user` write of a module row only under that name.
  A `FOR UPDATE` read applies the UPDATE policies, so it sees no module task
  without the writer: a caller that finds nothing asks
  `TaskRepository.moduleOfReadable` to refuse by name. `Task.version` and
  `dueVersion` are bumped by the trigger `task_versions_bump` (`dueVersion`
  only when the deadline moves). A date-only deadline is `dueOn` (a `date`)
  with `dueTimeZone`, due at the last instant of that local day; a timed one
  is `dueAt` with its zone (`src/lib/tasks/deadline.ts`). CRM's tasks are
  `usecases/crm/tasks.ts`: every command names the version it read (409
  `CRM_STALE_VERSION` with the latest task); a command that already happened
  replays its result, so two concurrent completions leave one
  `TASK_COMPLETED` fact (unique per task, version and kind on the account
  timeline); a create key is `Task.createKey` = `crm:<key>` with a
  fingerprint, replayed for the same input, 409 `CRM_TASK_KEY_REUSED`
  otherwise. A task on a private account is its owner's alone
  (`visibleToUserId`) and assigned only to them; making an account private
  hands its open tasks to the owner in the same transaction. Giving a task
  to somebody else takes `crm.team_manage`. Every module task write calls
  `moduleTasksChanged` (`usecases/task-module.ts`) AFTER it commits, which
  moves the task list cache version: the legacy list, the task metrics and
  MCP `list_tasks` are cached for a minute, and without it they showed a
  completed CRM task as overdue (P05.H). A new writer of a module task, or of
  anything that changes who sees one, calls it too. Private notes are
  `CrmPrivateNote`: encrypted, their author's alone (RESTRICTIVE
  `crm_private_note_author` against `app.user_id`, the OWNER included),
  never on the timeline, and no audit row carries the body; the import
  reversal learns only WHICH accounts carry one, through the SECURITY
  DEFINER `crm_accounts_with_private_notes`. The legacy due email and
  deadline digest skip module tasks (`sourceModule: null`), so a CRM task is reminded only by
  P05.3's per-due-version notices. The routes (P05.1c) are `crm/tasks`
  (GET list, POST create), `crm/tasks/[taskId]` (GET, PATCH title and
  description) and one POST per command (`start`, `complete`, `reopen`,
  `cancel`, `reassign`, `reschedule`), each a literal `requirePermission`
  with a strict body naming `expectedVersion`
  (`schemas/crm/task.schemas.ts`); a command already applied answers 200
  with `replayed: true`, a create takes `createKey` or the
  `Idempotency-Key` header (201, or 200 for a replay). Private notes are
  `crm/accounts/[accountId]/private-notes` and `crm/private-notes/[noteId]`,
  the account named by the path, never the body.
  The screens (P05.2) are `crm/tasks`: My day (due by the end of today in
  the workspace's zone, overdue included, and what was done today),
  overdue, open and done (a segmented view), for the person, the team,
  nobody or one colleague (the filter toolbar's `who`, mine when absent),
  as a list or a To do / In progress / Done board read from ONE list path
  (`tasksByColumn`, so a task is on the board exactly when it is in the
  list, under the same id). Every button is one command naming the version
  on screen, and the list, board and sheet read again after it. The
  account's Details tab shows `nextCrmAccountTask`, the earliest open task
  the reader may see.
- **A module task's reminder is written with the task** (P05.3, U23).
  `TaskReminder` is the notice outbox, one row per task, due version and
  channel (unique), written by `syncModuleTaskRemindersInTx`
  (`usecases/task-reminders.ts`) in the SAME transaction as every task
  command that can move it (create, deadline, assignee, status, reader), and
  planned by the pure `src/lib/tasks/reminder-schedule.ts`: an hour before a
  timed deadline, 09:00 local on an all-day one, in the assignee's zone
  (`UserNotificationPreference.timeZone`, Europe/Sofia by default) and moved
  out of their quiet hours. A change re-plans the row in place or settles it
  CANCELLED with its `outcome`, so a moved deadline leaves the old version
  cancelled and only the current one live. Only `IN_APP` is written (CHECK
  `TaskReminder_in_app_only`; email stays off), a SENT row is final
  (trigger), its module must be its task's (SECURITY DEFINER trigger), and it
  carries the task's row policies (`module_visibility`, the writer policies),
  with no DELETE for `app_user`. The every-minute `task-reminder-dispatch`
  takes due rows `FOR UPDATE SKIP LOCKED`, asks again AS THE RECIPIENT when
  it sends (module held, member, may read the module, may see the task,
  still the current due version and assignee, not closed, not past the
  deadline), re-points a row at a new assignee, and writes ONE bell
  (`dedupeKey` per task, version and channel), so a delayed duplicate job
  sends nothing twice. A row whose recipient has left, lost the module's
  read or cannot see the task goes to the task's current assignee, never to
  that recipient, and is declined only when the task has nobody
  (`handOnOrDecline`, P05.H): dropping it left the current person with no
  reminder for that due version. `TASK_REMINDER_DISPATCH_ACTIVE` is the
  brake, in the leaf module `src/lib/tasks/reminder-brake.ts` so a rehearsal
  can hold it without editing the dispatcher; the
  daily `task-reminder-rebuild` re-plans every open module task's row from
  its current version, which is the repair after a pause. A person sets
  their own zone and quiet hours (`notifications/task-reminders`, a person
  only, never a key), and CRM's My day follows that zone. Legacy tasks keep
  the daily due email. Owning-client declines run inside
  `runWithAuditContext` with the tenant, or the RLS tripwire logs them.
- **CRM's quotes** (P06.1, `crm.prisma` `CrmProduct` / `CrmQuoteSettings` /
  `CrmQuote` / `CrmQuoteRevision` / `CrmQuoteLine`, `src/lib/crm/quote-pricing.ts`,
  `usecases/crm/{quotes,quote-views,products,quote-settings}.ts`). A quote
  belongs to a deal and is seen and written as its deal is
  (`visibleDealWhere`, `assertMayWorkDeal`), only while the deal is OPEN. A
  REVISION is frozen at creation: a reprice is a NEW revision that
  supersedes the live one in the same transaction (one live revision per
  quote, partial unique), and a trigger admits only its status moving along
  the quote graph, never a total, a line, the buyer or the hash. Pricing is
  pure BigInt over decimal TEXT (never a float), each amount rounded once
  per line under the rule the revision names (`HALF_UP_PER_LINE/1`), totals
  the sums of the rounded lines; the rule is not finance-reviewed (U05). A
  product line copies its product's price as `listUnitPrice`, so a lowered
  price counts as a discount (`effectiveDiscountBp`, rounded up) and a later
  product edit moves no revision. The seller's legal details come from
  `CrmQuoteSettings` (409 `CRM_QUOTE_SELLER_MISSING` until named) and the
  buyer is snapshotted into the revision (`buyerJson`, a person column). The
  `contentHash` is SHA-256 of the canonical content (`quote-content.ts`), and
  every read re-prices the stored lines and recomputes it (`integrity`:
  VERIFIED, MISMATCH, RULE_UNKNOWN): P06.2's approval binds to that hash.
  Quote numbers are allocated under an advisory lock; opening takes a
  `createKey` (or `Idempotency-Key`) and a revision a `commandId`, each
  replayed for the same input and 409 otherwise. Expiry is read, not swept
  (`effectiveRevisionStatus`). An ACCEPTED revision is final, and its quote
  takes no new revision (usecase and trigger). Products and quote settings
  are CRM's admin section (`admin/crm/products`, `admin/crm/quote-settings`,
  `crm.team_manage`); the seller reads them at `crm/products` and
  `crm/quote-settings`.
- **CRM's quote approval** (P06.2, `CrmQuoteDecision`,
  `src/lib/crm/quote-approval.ts`, `usecases/crm/quote-decisions.ts`, route
  `crm/quote-revisions/[revisionId]/decisions`). A revision moves only by a
  recorded decision (SUBMIT, APPROVE, RETURN, PRESENT, ACCEPT, DECLINE and
  the server's own EXPIRE), each naming the revision's content hash, its
  from and to status and a workspace-unique command id; the revision trigger
  refuses a status move (supersession apart) that its newest decision does
  not name (`CRM_QUOTE_DECISION_REQUIRED`), and the decision trigger
  refuses another hash, another status, a step out of order, an approval by
  the author or the deal's owner, an acceptance of a revision that is not
  current, and any change after insert (a key-rotation re-wrap of its three
  encrypted columns apart). Within the workspace's limits
  (`CrmQuoteSettings.approvalDiscountBp`, a discount strictly ABOVE it needs
  approval; `approvalForCustomLines`; only a person changes either, a key is
  403 `CRM_QUOTE_LIMITS_NEED_A_PERSON`, and only a person adds a product or
  changes its price or currency, which the discount is measured against, a key
  is 403 `CRM_PRODUCT_PRICE_NEEDS_A_PERSON`) a SUBMIT goes straight to APPROVED;
  otherwise to PENDING_APPROVAL, refused at a PRIVATE account
  (`CRM_QUOTE_APPROVAL_NEEDS_TEAM_ACCOUNT`), where only `crm.quotes_approve`
  (OWNER and ADMIN by default, no API-key scope) approves or returns, and
  never a key, the author or the deal's owner. RETURN and DECLINE take a
  code from closed lists; ACCEPT takes how, when (not past now plus five
  minutes, not before the revision, not after its last valid day), who
  signed and the customer's reference (`signatoryName` is a person column;
  the note, signatory and reference are encrypted and in no audit row). A
  decision takes the quote row's lock and bumps its version, so a repricing
  from a stale page reloads and an acceptance and a repricing never both
  win; a live revision past its last valid day is stamped EXPIRED by the
  first decision that meets it (committed, then 409 `CRM_QUOTE_EXPIRED`).
  An acceptance moves no deal and creates no invoice.
  `CRM_QUOTE_PRESENTATION_ACTIVE` (`src/lib/crm/quote-brake.ts`) is the
  brake on PRESENT and ACCEPT. A read carries the decision panel
  (`quoteDecisionPanelInTx`): the approval need, the decisions and
  `canDecide`, computed as the usecase decides.
- **CRM's quote documents, customer links and presentation log** (P06.3a,
  `CrmQuoteDocument` / `CrmQuoteDocumentLink` / `CrmQuotePresentation`,
  `src/lib/crm/quote-document/`, `usecases/crm/quote-{documents,document-public,presentations}.ts`).
  A revision prints as a PDF in Bulgarian or English (pdfkit with an
  embedded Cyrillic font, `issuedAt` = the revision's `createdAt`, so the
  bytes are deterministic). A revision never approved prints as a
  watermarked DRAFT and is never stored; an approved one is an OFFER,
  rendered once per language, written to the object store OUTSIDE the
  transaction and recorded (a `FileRecord` and a `CrmQuoteDocument` naming
  its SHA-256, under an advisory lock per revision and language), and every
  later read serves those bytes after checking the file record and the
  bytes (409 `CRM_QUOTE_DOCUMENT_ALTERED`), so a product, settings or
  template change never alters what was offered. A document is written once
  and only for an approved revision (trigger). A customer link (`cql_…`,
  1 to 30 days) is made by a seller who may work the deal, to an APPROVED,
  PRESENTED or ACCEPTED revision that is current, while the brake is off;
  only its SHA-256 is kept, the token is shown once, and it is revoked once
  by its creator or a `crm.team_manage` holder. The public read
  `/api/crm-quote-document/:token` (in `PUBLIC_API_REGEXES`, its own IP
  limit) is the one CRM usecase on the global client besides intake: it
  reads the link by its hash, then works in the link's workspace AS ITS
  CREATOR (`resolveMemberContext`, `crm.view`, the deal's visibility), so a
  revoked or expired link, a workspace that stopped holding CRM, a creator
  who left or lost the read, a replaced revision or altered bytes all give
  the same 404. An open is counted by a conditional update the link trigger
  admits only on a live link (+1, stamped by the database) and audited as
  `system:crm-quote-document`. The presentation log records how and when a
  seller presented the revision (channel, time, whom, a note; the name is a
  person column and both are encrypted and in no audit row); its first
  entry on an APPROVED revision makes the PRESENT decision through
  `applyDecision`, in the same transaction. The brake pauses links and
  presentations and never the reading of what was stored. No email is sent
  and nothing is issued.
- **CRM's finance queue** (P06.3b, `CrmInvoiceIntent` /
  `CrmInvoiceIntentEvent`, `usecases/crm/invoice-intents.ts`, routes
  `crm/finance/intents…`). An accepted revision is offered to finance as an
  INVOICE INTENT, CRM.md's own model, one per workspace and revision (unique,
  under an advisory lock): a second offer, by anybody, or two at once, answer
  the one intent (`EXISTING`); P07's order path and batch preview extend it,
  never a parallel model. An offer takes 1 to 20 revision ids and answers one
  row per id, CREATED, EXISTING or EXCLUDED with a code (`NOT_ACCEPTED`,
  `INTEGRITY`, `ACCOUNT_PRIVATE`, `DEAL_LOST`, `NOT_YOURS`, and `NOT_FOUND`
  for anything out of sight, never named); it takes `crm.deals_manage` and
  being able to work the deal, stores the offer PDF in the asked language
  first, and names every stored document of the revision with its SHA-256.
  The trigger `crm_invoice_intent_guard` admits an intent only for an
  ACCEPTED revision, with that revision's quote, number, currency, amounts
  and hash, the quote's number and deal, the deal's account, the revision's
  own ACCEPT decision and only its own documents, and afterwards moves only
  the status, the hold reason and the version (one step at a time). Finance
  is `crm.finance_review` (OWNER and ADMIN by default, a person, never a key;
  `isCrmFinanceReviewer`), which reads the queue and every intent, also after
  its account is made private (the owner handed it over); anybody else reads
  an intent only where they see its deal. The detail's reconciliation
  re-prices the revision and compares the intent and every named PDF
  (`RECONCILED` / `NEEDS_REVIEW`). A seller who may work the deal, or
  finance, HOLDS a queued intent with a closed reason (`OTHER` needs a note;
  a CHECK holds the list); only finance RELEASES it. Both name the version
  read (409 `CRM_STALE_VERSION` with the latest) and a command id (replayed,
  or 409 `CRM_INVOICE_INTENT_COMMAND_REUSED`); the history is written once
  (trigger), its note encrypted and in no audit row. Nothing issues an
  invoice, sends a message or posts to a ledger, and the presentation brake
  does not stop the handoff (recovery routes errors to finance).
  ERP's answer (`usecases/crm/invoice-issued.ts`, job `crm-invoice-issued`)
  marks an intent nobody took LINKED with issuer `ERP`, once per ERP document
  (command id `erp-issued/<documentId>`, asked under the row lock); one handed
  off or linked goes IN_REVIEW (`ISSUED_BY_ERP`) whatever its figures, other
  figures HOLD a queued one, and a void is a VOIDED fact, also about its invoice
  waiting in review, which is then only dismissed (409
  `CRM_INVOICE_REVIEW_VOIDED`, and the link trigger). It never overwrites a reference or replays an answer
  missed while CRM was not held.
  An invoice ERP issued for an entry that could not take it (ISSUING, IN_REVIEW,
  held, or queued with other figures; owner decision 2026-12-31) is a
  `CrmInvoiceErpNotice` row beside it, one per ERP document, and while one is
  unsettled NOTHING ELSE ISSUES an invoice for the entry: a new attempt, a
  release from hold and a typed reference are 409 `CRM_INVOICE_ERP_ALSO_ISSUED`
  naming it (`assertNoOpenErpInvoice`, asked under the entry's row lock; the
  triggers `crm_invoice_{attempt,intent,link}_erp_notice` hold it for every
  writer). A new path to an invoice asks the same. Reconciling an open attempt,
  deciding a review and recovering a lost attempt stay possible (recovery takes
  an ISSUING entry; a HELD one is settled and released first). ERP voiding it
  settles it; otherwise finance does (`settleCrmInvoiceErpNotice`,
  `crm/finance/intents/[intentId]/also-issued`, version, command id, encrypted
  note): ERP_INVOICE_STANDS records it as its answer would have (the entry's own
  figures, no open attempt, no invoice of a book's, and never while CRM is held
  after a restore: a LINKED entry can no longer record its lost attempt, so the
  hold would never pass), LINKED_INVOICE_STANDS keeps
  the entry's own, OTHER needs a reason and only lifts the block
  (`src/lib/crm/invoice-erp-notice.ts` is the one rule, for the refusal and the
  sheet's `options`). A row is settled once (trigger) and never deleted
  (`app_user` has no DELETE). Only finance reads its amount. CRM never asks
  whether the workspace holds ERP. Answers from before the table are audit rows
  alone (`CRM_INVOICE_ERP_ISSUED_NOT_APPLIED`), and block nothing: ERP answers
  when it issues and when it voids, never again; `evidence-chain-prevalence` counts them.
  The screens (P06.3c) are `crm/quotes/[quoteId]`, reached from the deal
  sheet's quote list (a quote opens from its deal, never from the rail):
  the offer (buyer, seller, the stored lines and totals per tax rate, the
  integrity and approval notices, finance's handoff), the document (the
  PDF per language, customer links), the presentation log and the
  decision history. Every action is offered as the server decides it:
  the decisions by the read's `canDecide`, a presentation and a customer
  link by `canRecord` (`quoteDecisionPanelInTx`: the current, VERIFIED
  revision, a seller who may work the deal, the brake off; presenting
  only an APPROVED or PRESENTED revision on an OPEN deal), the finance
  offer by the read's `finance.offer`. The quote form prices its lines
  with the server's own `priceQuote` (`estimateQuote`), so the estimate
  and the approval need on screen are the revision the server would
  store; the form and every dialog keep one command id per opening, so a
  retry replays the first answer. A customer link's address is shown
  once, when it is made, and never again. Nothing on the page sends a
  message or issues an invoice.
  The finance queue (P06.3d) is `crm/finance`, linked from the CRM home
  for finance reviewers only and refused to anybody else; it is one list
  (the API's pages, its one status filter in the URL, `intent=<id>` beside
  it) and a sheet reading the intent's detail: the buyer, the gross, the
  acceptance, the reconciliation of the intent against the revision and
  every stored PDF, the lines and totals, and the history. Hold and
  Release are offered by the detail's `can`, each a dialog with one
  command id per opening naming the version on screen; a stale refusal
  reloads the sheet and asks the person to act again. The quote page and
  its PDFs are linked only when `can.openQuote` says the reader sees the
  deal, because finance keeps reading an intent whose account was made
  private and the quote stays its owner's. Nothing on the page issues an
  invoice.
  The product catalogue and the quote settings (P06.3d) are two more pages
  of CRM's admin section, `admin/crm/products` and
  `admin/crm/quote-settings`, each with a row in `ADMIN_PAGE_REQUIREMENTS`
  (`admin.view` and `crm.team_manage`), an `adminNavigation` entry and the
  section's module gate. The catalogue is one list (the seller read
  `GET /crm/products`, its search and its retired filter in the URL); a
  product is added and edited in one dialog, and retired by switching off
  "offered in new quotes", never deleted. The quote settings are one form:
  the seller printed on every offer, the default validity and tax rate,
  and the approval limits. Both send only what changed and the version on
  screen; a stale refusal reloads and asks the person to make the change
  again. Neither moves a written revision: it keeps the price and seller
  it was written with, and a submission records the limits it was judged
  by, so a changed limit applies from the next submission.
- **CRM's handoff to external books** (P07.1, `CrmInvoiceHandoffBatch` /
  `CrmInvoiceHandoffRow` / `CrmInvoiceLink`, `usecases/crm/invoice-{handoffs,links}.ts`,
  `src/lib/crm/invoice-reference.ts`, routes `crm/finance/handoffs…`,
  `crm/finance/intents/[intentId]/{references,review}`). Finance (a person
  holding `crm.finance_review`, never a key) turns queued intents into ONE
  INSTRUCTION each, in a numbered handoff (`H-0001`, contract
  `crm-invoice-handoff/1`): the preview plans 1 to 100 ids in order, INCLUDED
  or EXCLUDED with a closed code (`NOT_FOUND`, `HELD`, `HANDED_OFF`, `LINKED`,
  `IN_REVIEW`, `NEEDS_REVIEW` when `reconcileWith` is not RECONCILED), from
  three batched reads. The commit takes the workspace's handoff advisory lock,
  replays a command id for the same person and ids (409
  `CRM_INVOICE_HANDOFF_COMMAND_REUSED` otherwise), locks the named intents
  `FOR UPDATE` in id order, plans again, refuses a plan whose `contentHash`
  is not the preview's the commit names (`expectedContentHash`, required; 409
  `CRM_INVOICE_HANDOFF_PREVIEW_CHANGED` carrying the plan as a `preview`, and
  nothing written), refuses an empty plan (409
  `CRM_INVOICE_HANDOFF_EMPTY`), and writes the batch, its rows, every
  included intent's QUEUED to HANDED_OFF move and one `HANDED_OFF` event each.
  The move fixes the intent's `issuer` to `MANUAL` FOR GOOD (CHECK: an issuer
  exactly past QUEUED/HELD; trigger: set once), so an instruction stays with
  its original issuer; an intent is in at most one handoff (partial unique on
  INCLUDED rows), and a batch and its rows are written once (triggers; no
  UPDATE or DELETE for `app_user`), its instruction count checked at commit
  by a deferred constraint trigger. The CSV download re-reads each revision
  and refuses one that no longer checks out (409
  `CRM_INVOICE_HANDOFF_ALTERED`); cells go through `toCsv`. Finance then
  attaches the invoice's external reference by hand, only on a HANDED_OFF or
  LINKED intent (usecase and the link trigger): issuer and number compared by
  folded keys; the same reference again is `UNCHANGED` (no write); a different
  one on a linked intent (`REFERENCE_DIFFERS`), or a number effective on
  another intent of any issuer (`REFERENCE_ON_ANOTHER_INTENT`), is recorded
  IN_REVIEW and the intent waits IN_REVIEW, never replacing anything. One
  reference is EFFECTIVE per intent and per issuer and number in the
  workspace (partial uniques), recording takes an advisory lock per number
  before the intent's row lock, and a reference is never rewritten: only its
  state and the decision's stamps move once (trigger). A review decision
  CONFIRMS (the earlier effective reference is SUPERSEDED by it, first;
  refused while another intent's reference from the same issuer holds the
  number, 409 `CRM_INVOICE_REFERENCE_TAKEN`) or DISMISSES (back to LINKED, or
  HANDED_OFF), each with a closed reason (`OTHER` needs a note). The link's
  note is encrypted, so no audit row carries it, and the usecases' own audit
  rows name the batch, the intent and the link by id only.
  Nothing issues a fiscal document, sends anything, posts to a ledger or
  calls a provider. An offer may carry an optional `orderReferences` entry
  per revision (one line, up to 100 characters), frozen on the intent and
  copied to its handoff row.
  The screens (P07.1b) are on `crm/finance`. "Hand off" opens a dialog
  listing up to 100 queued entries, all chosen by default; every change of
  selection asks the preview route for the chosen ids in queue order (an
  answer for an older selection is dropped), so the exclusions and the
  totals per currency are what the commit would write now. The queued list
  is read once per opening (no re-read on focus or reconnect), and the commit
  names the preview shown; a `PREVIEW_CHANGED` refusal shows the preview it
  carries with a notice and waits for another click. Its command id follows
  the ordered selection (`handoffSelectionKey`): when no answer arrives (a
  dropped connection, a 5xx) the dialog offers "Send again", which sends the
  same body and replays the batch if one was made, never a re-read and a new
  command; a changed selection is a new command; the done step offers the
  batch's file. "Handoffs" opens a sheet
  of the batches, each with its file and its entries. The entry's sheet
  shows its issuer, the handoff that took it, the order reference and the
  invoice numbers with their states; Attach and Decide are offered by
  `can.recordReference` / `can.decideReview`, each a dialog with one command
  id per opening that names the version on screen, and a number in review
  links to the entry already holding it. The invoice date is a day, sent as
  its UTC midnight and never after now (`sourceTimestampOf`). Nothing on the
  page issues or sends an invoice.
- **CRM's accounting connections and links** (P07.2, `CrmAccountingConnection`
  / `CrmAccountingCustomerLink` / `CrmAccountingItemLink`,
  `src/lib/crm/accounting/`, `usecases/crm/accounting-{connections,links}.ts`,
  routes `admin/crm/accounting-connections…` and `crm/finance/accounting…`,
  all `crm.finance_review`, a person, never a key). A connection is a
  provider and finance's label and holds NO credential: none is collected.
  Every book is read through `accountingAdapterFor` (`resolve.ts`), the one
  place a provider gets a transport: `FIXTURE` is a synthetic test company
  answered in-process in Nula's documented shapes (`fixture.ts`, ids derived
  from the connection id, two customers sharing a name on purpose), and
  `NULA` gets `unreachableTransport`, so nothing in this phase opens a
  socket; do not hand a provider a real transport without the authorized
  test company the plan asks for. The readers (`nula.ts`) are strict: a
  shape they do not know is `UNEXPECTED_SHAPE`, a bounded body, a page
  whose numbers disagree refused, and an invoice-number answer in text
  (CRM.md: several examples are strings) is `answeredInText`, never a
  match. The CAPABILITY CHECK reads customers and a second page, one
  customer back, items, templates and an impossible invoice number, and
  records each result (`PASSED` / `FAILED` / `BLOCKED` with a code);
  INVOICE_CREATE passes only on the synthetic company and is BLOCKED for a
  real provider (`NO_AUTHORIZED_TEST_COMPANY`), and each provider lists its
  open questions. `writesEnabled` (used from P07.3) turns on only for
  `FIXTURE`, after a check that PASSED in the last 24 hours, while the
  connection is in use (`writesRefusal`; the CHECK
  `CrmAccountingConnection_shape` holds the same, less the time); a check
  that does not pass, and disabling, turn it off in the same write. A
  connection is disabled, never deleted; every change names its version.
  A link is checked against the book first, outside the transaction (a
  customer read back by id, an item found in its list): "no such id" is 409
  `CRM_ACCOUNTING_EXTERNAL_UNKNOWN`, a book this deployment cannot reach
  records the typed id as `TYPED`, any other failure is 409
  `CRM_ACCOUNTING_BOOK_UNANSWERED`, so a typed id never hides a failing
  book. It is written under the connection's advisory lock, naming the
  effective link it replaces (409 `CRM_ACCOUNTING_LINK_CHANGED` with the
  current one); an external id another record holds is 409
  `CRM_ACCOUNTING_EXTERNAL_TAKEN`. One link is EFFECTIVE per record and per
  external id on a connection (partial uniques); a link is REPLACED or
  UNLINKED, never deleted or rewritten (trigger; no DELETE for `app_user`),
  and a command id replays the first answer. Nothing links by itself: the
  book's page carries a suggestion (a verified company number, else a name
  only one record shares) only for a record open to finance and not yet
  linked on the connection. An account is open to finance when finance sees
  it or an invoice intent names it. An import reversal keeps an account
  with any accounting link. The invoice link gains its connection when
  issuance does (P07.3).
  The screens (P07.2b) are two pages, both `crm.finance_review`. CRM's
  admin section gains `admin/crm/accounting` (an `ADMIN_PAGE_REQUIREMENTS`
  row naming `admin.view` and the finance key, and an `adminNavigation`
  entry behind the finance key, so an ADMIN whose custom role lacks it sees
  neither): the connections, stopped ones too, one dialog to add one
  (provider and label; no credential field exists), and a sheet per
  connection with its link counts, the capability check (run on demand,
  each result in the check's order with its code, and the provider's open
  questions), the writes switch offered only as `can.enableWrites` says,
  rename, and stop or use again, each naming the version on screen (a stale
  refusal reloads the sheet and asks again). Finance's `crm/finance/accounting`,
  linked from the finance queue, reads the book of one connection at a time,
  customers or items, a page at a time: each book record shows the record it
  is linked to, or the server's suggestion, which a person confirms; the
  connection's links are listed beside it. Linking, replacing and unlinking
  are one command each with a command id kept while the change is the same
  (`commandFor`), so a lost answer sent again replays; before a replacement
  or a confirmed suggestion the page reads the record's current link, so the
  command names the link it replaces, and 409 `CRM_ACCOUNTING_LINK_CHANGED`
  shows the link the server holds and asks again under a new id. Unlinking
  asks first. A book this deployment cannot reach reads as such, never as
  empty. Nothing on either page issues an invoice or writes to a book.
- **CRM's invoice issuing through an accounting connection** (P07.3a,
  `CrmInvoiceAttempt` / `CrmAccountingFixtureInvoice`,
  `src/lib/crm/accounting/issue{,-policy}.ts`, `usecases/crm/invoice-issue.ts`,
  routes `crm/finance/intents/[intentId]/{issue,reconcile}` and
  `…/attempts/[attemptId]/candidates`, all `crm.finance_review`, a person,
  never a key). Finance issues a QUEUED intent's invoice through ONE
  connection whose writes are on (`writesRefusal`), naming the version read
  and a command id (replayed for the same input, 409 otherwise). The ATTEMPT
  is written BEFORE anything is sent (its number, the request's hash, the tag
  `inflect:<id>` sent with it, who and when; DISPATCHING), and the first
  attempt fixes the intent's issuer to `CONNECTION` with its
  `issuerConnectionId` (QUEUED to ISSUING, event `ISSUE_STARTED`) in the same
  transaction, so from then on a handoff excludes it (`ISSUING`), a typed
  reference is refused (409 `CRM_INVOICE_ISSUER_CONNECTION`) and so is another
  connection (409 `CRM_INVOICE_ISSUER_LOCKED`). The request goes out after the
  commit, outside any transaction, and the answer settles the attempt
  (`classifyIssueAnswer`): ACCEPTED only when the book named an invoice and
  CRM read it back with the intent's currency and gross (`confirmReadBack`;
  the invoice link, carrying the connection, the attempt and the book's id,
  and the intent's LINKED move are one transaction), REFUSED for a plain
  refusal, NOT_SENT when the request never left, and UNKNOWN for everything
  else: a timeout, a dropped reply, a server error, an answer in text. A
  status code alone never settles one. An attempt still DISPATCHING past
  `CRM_INVOICE_DISPATCH_GRACE_MS` (its caller died) reads UNKNOWN
  (`effectiveAttemptState`). An intent has at most one open attempt
  (DISPATCHING or UNKNOWN, a partial unique), so no retry, queue or second
  click sends another request while one may have reached the book (409
  `CRM_INVOICE_ATTEMPT_OPEN`); a REFUSED or NOT_SENT attempt lets finance try
  again on the same connection. Reconciling an UNKNOWN attempt decides from
  the book, never from what the attempt was told: LINK names the book's
  invoice id, which CRM reads back (currency and gross), `TAGGED_IN_BOOK` when
  it carries the attempt's tag, `MATCHED_IN_BOOK` with finance's note when it
  does not; NOT_ISSUED is `NOT_IN_BOOK` only after a COMPLETE search of the
  book from the attempt less `CRM_INVOICE_SEARCH_OVERLAP_MS` found neither the
  tag nor the figures, or `OTHER` with finance's written reason, and never
  while the tag is in the book. An invoice linked to another intent, other
  figures, a book that cannot be read in full or a found tag leave the attempt
  UNRESOLVED (audited with the reason, nothing else written); the candidates
  route shows what the search found, and nothing links by itself. An attempt
  only moves forward (trigger: its request, hash and tag are frozen, a settled
  attempt never changes, numbers follow on; no DELETE for `app_user`), its
  note is encrypted (`attemptNote`) and in no audit row. The synthetic
  company's book is `CrmAccountingFixtureInvoice`, each invoice written in a
  transaction of its own as a provider would, so a crash after it leaves the
  invoice in the book and the attempt DISPATCHING; `NULA` still has no
  transport, so nothing reaches a real book. `CRM_ACCOUNTING_WRITES_ACTIVE`
  (`issue-policy.ts`) is the brake on new attempts; reading and reconciling
  continue. Nothing issues a fiscal receipt or files a return, and no
  document is deleted or issued again by itself.
  After a restore, an invoice the book holds under a tag no attempt records is
  recorded again by finance (`usecases/crm/invoice-recovery.ts`, route
  `crm/finance/book-recoveries`): only while CRM is held (usecase and trigger),
  sending nothing, on the entry a person names, never by itself; the attempt
  keeps the tag and settles ACCEPTED as `RECOVERED_FROM_BOOK`
  (`recoveredFromBookAt`) with its link in one transaction.
- **CRM's issued invoice standing** (P07.3b, `CrmInvoiceBalanceObservation` /
  `CrmInvoiceStatusFact`, `src/lib/crm/invoice-status.ts`,
  `usecases/crm/invoice-status{,-view}.ts`, routes
  `crm/finance/intents/[intentId]/{balance/refresh,balance/checks,facts}`, all
  `crm.finance_review`, a person, never a key). An issued invoice reads as
  separate dimensions, never one status (`invoiceDimensions`): issued,
  delivered, payment (NOT_OBSERVED, UNPAID, PARTIAL, PAID, with what is
  settled), void and dispute, each from its own facts (evidence E11), so a
  delivered invoice is not thereby paid and a void one keeps its payment
  history. Payment comes from BALANCE OBSERVATIONS: a read of the connected
  book's closing operations (`CONNECTION_READ`, only for an invoice issued
  through a connection; one recorded by hand is 409
  `CRM_INVOICE_BALANCE_NOT_CONNECTED`) or a check finance recorded from its
  own books (`FINANCE_CHECK`, with the time its books show), each kept with
  its source time and where it came from. The book is read outside any
  transaction; an answer that cannot be read, or names another currency or
  amount than the intent's, records NOTHING (audited `…_UNREADABLE` /
  `…_MISMATCH`), so the last reading stands. The latest live observation by
  source time decides; one older than `CRM_INVOICE_BALANCE_STALE_MS` (24 h)
  is shown stale with its time, never replaced by a zero. A finance check is
  corrected by a NEW observation naming it with a closed code
  (`ENTERED_IN_ERROR` withdraws it and states no figures), never edited, and
  only a check by finance on the effective invoice that still counts can be
  corrected. Delivery, void and dispute are STATUS FACTS with when they
  happened and a closed code (a void may name its credit note; one void, one
  open dispute at a time); a fact recorded in error is RETRACTED by a new fact
  naming it, a dispute fact only while it is the last one (`factRefusal`). Only the intent's EFFECTIVE invoice reference counts: a row
  about a superseded one stays in the history and decides nothing. Each write
  takes a command id (replayed for the same input, 409 otherwise) and locks
  the intent; an intent keeps at most `CRM_INVOICE_STATUS_ROWS_MAX` (500)
  observations and facts each, and a write past it is 409
  `CRM_INVOICE_STATUS_HISTORY_FULL`. Both tables are written once (triggers:
  the row is the intent's, about one of its links, a correction or retraction
  names a row of the same invoice; no DELETE for `app_user`), and the notes
  are encrypted (`observationNote`, `factNote`) and in no audit row. The
  intent's detail carries the dimensions for every reader of the intent, and
  the AMOUNTS and the history for finance only (owner decision, 2026-12-31):
  `withoutAmounts` takes what is unpaid and settled away in `invoiceStatusInTx`
  for anybody `isCrmFinanceReviewer` refuses, an API key included (an agent run
  on a finance reviewer's own authority reads what they read), who reads
  paid, partly paid or unpaid with its time and source
  (`status.amounts: 'FINANCE_ONLY'`). The quote's finance card
  (`finance.invoice`) carries that state alone, for every reader. A new read of
  an observation asks the same, and joins the sweep in
  `crm-evidence-chain-side-doors.test.ts`. ERP's own receivables are not covered:
  `erp_accounting.view` opens them, and an Editor holds it. Only a count of the
  book's closing operations
  is kept, never what each one means: units, offsets, reversals and
  timestamp semantics are an accountant's question (CRM.md). Nothing here
  issues, voids or sends anything in a book.
  The screens (P07.3c) are the finance sheet on `crm/finance`. An Issue
  dialog offers the connections whose writes are on (fixed to the intent's
  issuer once one is set) and sends one command id per opening; an answer
  that never arrived is sent again only by the person, under the SAME id, so
  the server replays the attempt rather than sending another. The attempts
  list shows every attempt with its state, outcome and tag; an UNKNOWN one
  carries a notice and a Reconcile dialog that reads the book's candidates
  (the candidates route) and sends LINK with a named book invoice (an untagged
  one needs a note) or NOT_ISSUED with a reason, and shows an UNRESOLVED
  answer in place without closing. The standing panel shows the dimensions
  (payment with what is unpaid and settled, its source and time, stale or
  never observed, never a zero) and, for finance, the history, with Refresh
  (a book read), a finance check, a correction of one, a fact and a
  retraction of one. Every action is offered as the detail's `can` says
  (`issue`, `reconcile`, `refreshBalance`, `recordBalance`, `recordFact`),
  and the fact kinds, the correctable checks and the retractable facts are
  computed with the server's own pure rules (`factRefusal`, `liveFacts`,
  `liveObservations`). A stale refusal reloads the sheet and asks the person
  to act again. Nothing on the page sends a message, issues a fiscal receipt
  or files a return.
  The evidence chain (roadmap F5, `src/lib/crm/invoice-evidence-chain.ts`,
  `usecases/crm/invoice-evidence-chain.ts`, `crm/finance/evidence-chain`,
  `crm.finance_review`, no switch) is a read-only sheet on that page over the
  entries HANDED_OFF, ISSUING, LINKED or IN_REVIEW: `HANDED_OFF_NO_LINK` (14
  days from the HANDED_OFF event), `LINKED_NO_RECORD` (7 days from the
  effective reference's `recordedAt`, no live observation or fact),
  `ISSUING_NO_INVOICE` (14 days since the latest attempt settled with no
  invoice, refused, unsent or reconciled as not issued, and none open: the
  issuer is fixed, so nothing else can reach that entry), `ATTEMPT_UNRESOLVED`
  (at once), `ERP_ALSO_ISSUED` (at once: an unsettled `CrmInvoiceErpNotice`,
  which also brings in a HELD entry) and `IN_REVIEW_OPEN`; and over `ACCEPTED_NOT_OFFERED`: every
  accepted current revision at a TEAM account, on a deal not lost, with no
  intent 14 days after its acceptance was RECORDED (`statusChangedAt`),
  WHATEVER stops it. The queue's own exclusion (`exclusionOf`,
  `orderExclusionOf`) only chooses the next step and never hides the row; left
  out is only what somebody ended (a lost deal, a revision whose only order was
  cancelled) or finance may not see. Both populations empty is NOT_ASSESSED
  (counted, never read row by row; accepted quotes may still wait in the queue,
  so the sheet never says none does, and names what it does not list), a read past its cap INCOMPLETE listing
  nobody and logged, nothing written. Every read is the work
  OUTSTANDING, never history: a linked reference is read only with no record
  at all or with a correction or retraction (exact, by the two shape CHECKs);
  do not widen a read to all LINKED entries. The second gate,
  `REVISION_NOT_RECONCILED`, judges only entries still in flight (HANDED_OFF,
  ISSUING, IN_REVIEW) by the queue's own `reconcileWith`, at most
  `EVIDENCE_RECONCILE_MAX` (200, oldest first; one past it PARTIAL, never
  INCOMPLETE: that read feeds this code alone, so every other gap stays listed
  beside the warning, and a PARTIAL answer never reads "no gaps"; the accepted
  quotes' cap, `CRM_EVIDENCE_OFFERS_MAX`, is the same kind of cut), their
  revisions and stored documents read in batched statements; it carries the
  time of the reading, never an age. Each row names the customer, the issuer,
  the last thing confirmed and ONE next step from a closed list
  (`CRM_EVIDENCE_NEXT_STEPS`). The sheet prints when its answer was read,
  says when a refresh failed, and is dropped from the cache by any change to an
  entry (`entryChanged` in `FinanceQueueClient`).
  Never re-price LINKED entries here: that is the history read; their
  reconciliation stays on each entry's sheet.
- **CRM's mailbox and calendar connections** (P08.1a, `crm-channels.prisma`
  `CrmChannelConnection`, `src/lib/crm/channels/`,
  `usecases/crm/channel-connections.ts`, routes `admin/crm/channels…`). A
  connection is one address of a kind (MAILBOX or CALENDAR) at a provider,
  managed by a PERSON holding `crm.team_manage` (`assertCrmChannelManager`:
  an API key is refused `CRM_CHANNELS_NEED_A_PERSON`). The only provider is
  `SYNTHETIC`, in process, with no network: each real mailbox or calendar
  provider is a new sub-processor with its own notice window, so adding one
  is that step's diff and `channelAdapterFor` (`resolve.ts`) is the one seam.
  Access is scopes from three switches (`scopesFor`): the base scope always
  (mail headers, calendar free/busy), bodies (`content`), sending as the
  mailbox (`reply`, only with `content`) and writing events (`write`, a
  calendar's only); a switch a kind does not offer is a 400. A widening is
  granted by the provider FIRST, outside any transaction, and a refusal or a
  narrower grant stores nothing (409 `CRM_CHANNEL_GRANT_FAILED`); a narrowing
  the provider cannot make still turns the switch off and answers
  `providerNarrowed: false`. `channelAddress` and `grantToken` are encrypted
  (names unique to the model; never add `syncCursor`, which another model
  uses), the address is matched by `hashForLookup('crm:channel:' + address)`,
  one LIVE connection per kind and address (partial unique), at most 20 live
  per workspace, and the token is in no read (`channelConnectionSelect`) and
  no audit row. Every manager's change names the version it read (409
  `CRM_STALE_VERSION`) and moves it by one; a sync or a check records its
  result and moves NO version, so background work never makes a manager's
  page stale (the trigger `crm_channel_connection_guard` holds the split and
  admits the key-rotation re-wrap first). Assignees are ACTIVE members whose
  own membership reads CRM. Revoking clears the token and freezes the row in
  one transaction, then releases the grant at the provider; a release that
  fails is audited `CRM_CHANNEL_GRANT_RELEASE_FAILED`, never retried
  silently. Reading a mailbox is P08.2 (below) and a calendar P08.3.
  The page (P08.1b) is `admin/crm/channels`, a page of CRM's admin section
  (`ADMIN_PAGE_REQUIREMENTS`: `admin.view` and `crm.team_manage`, an
  `adminNavigation` entry behind the same key): one list, revoked
  connections included, and a sheet per connection. The sheet shows the
  access in use, the last sync and the last check, and offers each switch,
  the people, pause, check, rename and revoke as the server's `can` and
  `optIns` say (replies only once bodies are on; turning one off always
  offered). Every change names the version on screen; a stale refusal reads
  the connection again and asks the person to act again, never retries
  alone. The provider's own answers are said, not hidden: a narrowing it
  could not make, a release it could not confirm.
- **CRM's inbox** (P08.2a, `CrmMailThread` / `CrmMailMessage` /
  `CrmChannelFixtureMessage`, `usecases/crm/{mail-sync,mail-threads}.ts`,
  routes `crm/inbox/threads…` and `admin/crm/channels/[connectionId]/sync`).
  A manager asks for a mailbox to be read (`requestCrmChannelSync`,
  `channel-sync.ts`): ONE `crm-channel-sync` outbox event per connection at
  a time (a request while one waits joins it), and the job
  (`applyCrmChannelSync`, `channel-sync-job.ts`, which dispatches by the
  connection's kind) runs `syncCrmMailbox` as the workspace's system principal, the workspace taken
  from the outbox row. The read is page by page from the cursor OUTSIDE any
  transaction (at most 10 pages of 100 a run, `MORE_TO_READ` beyond); each
  page is written in its own transaction that locks the connection and asks
  again (live, unpaused, the same `grantedAt`, the same cursor), so a revocation or
  pause during a run writes nothing more. A message is stored once per
  connection and provider id (unique); an expired cursor is read again from
  the start, once. The event is consumed AFTER the run, not in its
  transaction, because the effect spans transactions and is idempotent on its
  own (module-contracts.md). Routing reads the OTHER side's addresses (an
  inbound sender, an outbound message's recipients, never the mailbox) by
  `crmEmailHash`: an address two people share, more than 20 counterparts, a
  private person or a person at a private account makes the conversation
  PRIVATE (`privateReason`); otherwise it is SHARED and linked to the one
  person it matched (and that person's one team account). A shared
  conversation that brings in a private or ambiguous address goes private
  again; a private one leaves only by a reviewer's share. Who sees a
  conversation is `visibleMailThreadWhere`: a member the mailbox names sees
  its SHARED ones, a member who also holds `crm.mail_review` (OWNER and
  ADMIN, never a key) its PRIVATE ones too; a key sees none, an unseen one is
  a 404. Subjects are metadata and kept; a body only while the content switch
  is on, checked under the lock, and turning the switch off or revoking
  removes every body of the connection in the same transaction. Removing a
  member from a mailbox unassigns their conversations. Triage (take, assign,
  link, unlink, close, reopen, share) names the version read (409
  `CRM_STALE_VERSION`), replays a command already in effect, and changes only
  CRM's association: the messages and the provider's mail are never altered.
  Addresses are `sanitizePlainText` and capped, and are person columns. The
  thread and message triggers freeze what the provider said (a message moves
  only by having its body removed); `app_user` has no DELETE. Replies, the
  reviewed outbox are the next bullet; a periodic read is deferred.
- **CRM's inbox replies** (P08.2a2, `CrmMailReply`,
  `usecases/crm/mail-replies.ts`, routes `crm/inbox/threads/[threadId]/replies`,
  `crm/inbox/replies/[replyId]/{cancel,resolve}`). A reply is a REVIEWED
  OUTBOX: queueing stores it QUEUED with a `crm-mail-reply-send` outbox event
  in one transaction, and nothing leaves CRM then. Only the conversation's
  assignee or a sales manager replies, only on an open conversation of a
  mailbox whose reply switch is on, and the recipient is the sender of the
  latest inbound message, never an address the caller names. The send job
  asks everything again under the connection's and the reply's locks (author
  still active, sees the conversation and may reply; mailbox live, unpaused
  and still allowed to send; text still kept; recipient not suppressed) and
  settles a refusal FAILED or SUPPRESSED with its code. Suppression is a
  withdrawal of the address from purpose `mail_reply` or `*`;
  no record is not suppression. Before the provider is asked the reply is
  committed SENDING, so the attempt is on record first. The answer settles it
  once: SENT (with the provider's id and an OUTBOUND copy on the
  conversation), FAILED only for the failures that say nothing was sent
  (`SEND_FAILURES_NOT_SENT`), UNKNOWN for anything else, a throw and a reply
  left SENDING past `CRM_MAIL_REPLY_SEND_GRACE_MS` included. An UNKNOWN
  reply is NEVER sent again on a guess: its author or a sales manager records
  what the mailbox shows (`resolveCrmMailReply`, RESOLVED_SENT or
  RESOLVED_NOT_SENT, keeping the unknown's code). Delivery is asked
  afterwards (after a send and after each sync); a bounce is delivery FAILED
  and audited, never a consent withdrawal. Queueing takes a command id
  (replayed for the same author, conversation and text, 409 otherwise);
  cancel (a QUEUED reply only) and resolve name the version read, by its
  author or a sales manager. The trigger `crm_mail_reply_guard` freezes the text, the
  author and the conversation, holds the version chain and the step graph,
  and lets delivery move only from PENDING; `app_user` has no DELETE.
  Turning the content switch off or revoking removes reply bodies with the
  messages'. Only the synthetic provider sends, inside Inflect.
  The page (P08.2b) is `crm/inbox`: one list (the API's pages, the view and
  the mailbox in the URL, `thread=<id>` beside them) whose views are mine,
  nobody's, open, closed and all, and private review for
  `crm.mail_review` holders only (a URL naming it reads as the inbox for
  anybody else). The mailbox filter lists the mailboxes the person is on
  (`listCrmInboxMailboxes`: labels only, never the address or the grant).
  The conversation sheet offers every command as the detail's `can` says
  (take, leave, assign, link, unlink, share, close, reopen, reply), each
  naming the version on screen; a stale refusal reads the conversation again
  and asks the person to act again. The reply box keeps one command id
  across retries of the same text and says a reply is queued, never sent; a
  reply's row says what the outbox did, and an UNKNOWN one offers "Record
  what happened" (sent or not sent, as the mailbox shows) to its author or a sales
  manager, never a resend. Unlinking keeps the mail and only drops CRM's link.
- **CRM's calendar busy times** (P08.3a, `CrmCalendarEvent` /
  `CrmChannelFixtureEvent`, `usecases/crm/calendar-sync.ts`, pure expansion
  in `src/lib/crm/calendar-busy.ts`). A calendar connection is read with
  free/busy access only: times, status and recurrence, never a title, a
  description or the people. It is synchronised exactly as a mailbox is
  (the same request, outbox event, job and per-page locked re-check), and
  an event is kept once per connection and provider id with the provider's
  revision: a change applies only when its revision is HIGHER (the trigger
  `crm_calendar_event_guard` refuses a lower one), so copies collapse and a
  delayed older revision never brings a cancelled time back. A cancelled
  event is kept as a tombstone; cancelling one occurrence is an exception row
  naming its series, so the series stays. A read from no cursor (the first,
  or after an expired cursor) is a full read: once every page is read, an
  event it did not see is marked removed (`syncFullReadSince`). Busy times
  are read only through `readCalendarBusyInTx`, over at most 92 days, and
  are offered only while FRESH (last sync succeeded, every page read, no
  full read pending, younger than `CRM_CALENDAR_FRESH_MS`); a stale calendar
  offers NO time, never the cached ones, and reading it asks for one
  coalesced sync until `CRM_CHANNEL_SYNC_RETRY_LIMIT` failures in a row
  (UNAVAILABLE, a manager's request still asks). Revoking deletes the
  connection's events in the revocation's transaction; the delete trigger
  refuses it for a live connection. Series repeat at the same wall time in
  their zone: a time in the spring gap moves an hour later, an ambiguous
  autumn time takes the first. Bookings (P08.3b) read these.
- **CRM's bookings** (P08.3b, `CrmBookingSchedule` / `CrmBooking` /
  `CrmBookingLink`, pure slots in `src/lib/crm/booking-slots.ts`,
  `usecases/crm/{booking-schedules,bookings,booking-public}.ts`). A
  schedule names a host, the calendar connection read for them, an IANA
  zone and weekly hours read on each local day in that zone, so a
  spring-gap start is never offered and an autumn-repeat start is offered
  once, at the earlier instant. Schedules are CRM's admin section
  (`admin/crm/booking-schedules`, `crm.team_manage`); the host must be an
  ACTIVE member who reads CRM and is named on the calendar connection. A
  seller (`crm.accounts_manage`) HOLDS an offered start for a person,
  taken only from FRESH busy times of that calendar (a stale calendar
  offers and holds nothing), and gets a `cbk_` CONFIRM link to hand on;
  nothing is sent and nothing is written to the host's calendar. The
  database holds one booking per host time: the exclusion constraint
  `CrmBooking_host_no_overlap` over the blocked range (meeting plus
  buffers) of every HELD, CONFIRMED, ATTENDED or NO_SHOW booking, so two
  holds of one slot leave one (409 `CRM_BOOKING_SLOT_TAKEN`). A hold and a
  customer's move take `lockHostBookingsInTx` (one advisory lock per host)
  before the lapsed-hold expiry and the insert: without it, racing inserts
  deadlocked in that constraint and a loser answered 500 (#6567). A hold
  lapses by the DATABASE clock (trigger `crm_booking_guard` refuses
  confirming a lapsed hold); the next hold needing its time stamps it
  EXPIRED a few seconds after it lapsed on CRM's clock, never sooner. A
  booking's time, host and person are frozen; a move is a new CONFIRMED
  booking naming the RESCHEDULED one. The public route
  `/api/crm-booking/:token` (in `PUBLIC_API_REGEXES`, its own IP limits,
  never cached) reads the link by its hash with the global client, then
  works in the link's workspace as `system:crm-booking` while the workspace
  holds CRM and the host may still read it; every refusal is one 404. A
  link shows the time, zone, schedule label and state only, and is
  single-use: using it is a conditional update the trigger
  `crm_booking_link_guard` refuses on a used, revoked or expired link, in
  the act's transaction, and posting to a used link replays, also a post
  that lost the claim to one made at the same moment (`claimOrReplay`,
  P08.H: a double click never reads "hold expired"). Confirming
  re-reads the calendar and cancels the hold (SYSTEM, CALENDAR_CONFLICT)
  rather than confirm over a busy time; a confirmed booking the calendar
  later takes is only flagged (`calendarConflict`), never moved by CRM.
  The link's column is `linkPurpose`: `purpose` is an encrypted manifest
  field name.
  The screens (P08.3c) are two pages. `admin/crm/booking-schedules` is a
  page of CRM's admin section (`admin.view` and `crm.team_manage`): one
  list of every schedule, archived included, and one form that adds and
  edits a schedule (calendar and host only when adding; weekly hours as
  local times in the schedule's zone, `24:00` allowed as an end; closed
  dates; the numbers the server bounds). It sends only what changed and the
  version on screen; pausing and resuming are a status change, archiving
  asks first and is final. `crm/bookings` is one list of the bookings the
  reader sees (upcoming, calendar clashes, the last 30 days), each time on
  its HOST's clock with the zone named, and a sheet per booking
  (`booking=<id>`). Holding a time picks a schedule, a person and one of
  the server's offered starts, a week at a time, under one command id per
  opening, so a retry replays; a slot taken meanwhile is cleared and the
  slots read again. Cancel, outcome and new customer links are offered by
  the read's `can`, each naming the version on screen. A customer link's
  address (`/crm-booking/<token>`) is shown once, when it is made; the
  customer's page is P08.3d. Nothing on either page sends a message.
  The customer's page (P08.3d) is `/crm-booking/<token>`, outside the
  tenant tree (`PUBLIC_PATH_PREFIXES`; owned by CRM, `public:crm-booking`,
  because a file under a `crm-` root is CRM's and may read its usecases).
  The edge limits it by address alone (middleware 0d2), never by the token,
  which no rate-limit key, log line or vital route may carry. On the server
  it asks the API's own link check (`readCrmBookingLinkPage`, the same
  `resolveLink`, so the workspace must still hold CRM): a link that opens
  nothing renders that sentence and reads nothing, and a link that opens
  renders its own catalogue in the workspace's language
  (`BOOKING_LINK_MESSAGE_PATHS`, every namespace the page reaches). That
  check is the page's module self-gate, so the baseline reads
  `public:crm-booking/[token]` REFUSE for a workspace without CRM
  (`moduleSelfGateOf` reads public pages as it reads flat routes). The
  booking itself comes from the rate-limited API in the browser, so the page
  says nothing the API would not. It is `noindex` and sends no referrer. A
  link offers its one act as the view's `can` allows: confirm a hold, move
  to one of the server's offered times a week at a time (never before the
  first week the link offers), or cancel. A refusal is a sentence of the
  page's own, read by reason (`refusalKeyOf`), never the server's English;
  one that may have moved the booking reads it again. The new links a
  confirmation or a move gives are shown once. Nothing here names a person,
  a host or a calendar, and nothing sends a message.
- **CRM's marketing audience** (P09.1a, `crm-marketing.prisma`
  `CrmMarketingList` / `CrmListSubscription` / `CrmSegment` /
  `CrmSuppression` / `CrmCampaign`, pure rules in
  `src/lib/crm/marketing-audience.ts`, `usecases/crm/marketing-*.ts`, routes
  `crm/marketing/…`). Preparing marketing is `crm.campaigns_manage` (OWNER
  and ADMIN by default), a PERSON, never a key (`assertCrmMarketer`). A list
  names one purpose code (never `*`) and the e-mail channel, both frozen. A
  subscription is a person on a list; added from consent it keeps its basis
  (the grant, its form and version as `policyVersion`, when), added by hand
  it has none and decides nothing. One ACTIVE subscription per list and
  person (partial unique); removal stamps it, never deletes or revives it.
  The AUDIENCE is never stored: `decideAudienceInTx` decides it on every
  read from the list's ACTIVE subscriptions, the segment's strict rules
  (languages, account statuses, subscribed between), and per address the
  deciding consent fact for the purpose (a withdrawal from `*` counts) and the
  latest suppression, each one batched read. Reasons are asked in one order
  (RESTRICTED, NO_ADDRESS, DUPLICATE_ADDRESS, SUPPRESSED, then consent), and
  anything not known is excluded (NO_CONSENT_RECORDED). A reviewer gets
  counts by reason and the eligible people a page at a time with a masked
  address (`addressHintOf`); an excluded or private person is only counted,
  never named, and adding another member's private person answers
  NOT_FOUND. More than `CRM_AUDIENCE_MAX` subscriptions is refused, never
  decided in part. A suppression is a written-once fact per address hash
  (`CrmSuppression`, no DELETE for `app_user`): any CRM reader records a stop
  (a repeat replays), only a person holding `crm.team_manage` lifts the
  latest one, naming it (409 `CRM_SUPPRESSION_LIFT_STALE` otherwise), under
  an advisory lock per address. The latest fact wins: a later grant does not
  undo a stop. A campaign is a DRAFT naming a list (its purpose copied and
  held equal by trigger) and optionally one of its segments; nothing is sent,
  frozen or approved in P09.1a. Lists, segments and campaigns name the
  version read (409 `CRM_STALE_VERSION`), and archived ones are final. An
  import reversal keeps a person on any list.
  The screens (P09.1b) are two pages, linked from the CRM home only for a
  reader of the suppression list (`isCrmSuppressionReader`: a marketer or a
  `crm.team_manage` holder, in person). `crm/marketing` is one hub whose view
  (lists, campaigns, suppressions), scope (in use or archived; for stops, in
  force or every fact) live in the URL; a reader sees the views the server
  lets them read (`MarketingAccess`: a sales manager who is neither a
  marketer nor an approver sees the suppression view alone), and Lift is offered only
  to a `crm.team_manage` person (`mayLiftCrmSuppression`) and only on a stop
  that decides now. `crm/marketing/lists/[listId]` is a marketer's: the
  audience (counts by reason, eligible people a page at a time, masked
  addresses, a warning when the totals do not add up), the people (taken off
  behind the Undo toast), and the segments. A segment's rules go out in the
  server's order with no rule for an empty choice, an edit sends only what
  changed with the version on screen, and a stale refusal reads the record
  again and asks the person to act again; unreadable rules offer no edit.
  Every page asks the usecase its API uses and the browser then reads the API
  with the same path (`marketing-ui.ts`). Nothing on either page sends a
  message.
- **CRM's campaign preparation** (P09.2a, `CrmCampaignRevision` /
  `CrmCampaignDecision` / `CrmCampaignTestSend` / `CrmCampaignRecipient` /
  `CrmMarketingSinkMessage`, pure rules in `src/lib/crm/campaign-{template,lifecycle}.ts`,
  `usecases/crm/campaign-{revisions,decisions}.ts`, `marketing-sink.ts`).
  A campaign's STATUS moves only by a `CrmCampaignDecision` naming the
  move, the current revision and its content hash and, from the freeze on,
  the audience hash (trigger `crm_campaign_guard`). Its message is a
  REVISION written once (subject and body in bg and en, encrypted, a
  `contentHash`); a new revision before sending withdraws any approval in
  the same write and moves the campaign back to READY. Merge fields
  (`{{first_name|fallback}}` …) render as text; `{{unsubscribe_link}}` is
  required in every body and is the system's; `{{form_link}}` links only a
  PUBLISHED form, on the https page the marketer names; `{{review_link}}`
  is a page the marketer names. FREEZING decides the audience once more and
  writes EVERY candidate as a recipient with its decision and its address
  HASH (never the address), the counts and an audience hash on the
  campaign: written once (no UPDATE or DELETE for `app_user`, trigger for
  the owning role), refused with nobody eligible. A person added, or a stop
  recorded, after the freeze leaves it as it was; dispatch (P09.2a2)
  rechecks each ELIGIBLE recipient when it sends. SUBMIT needs a test send
  of the current revision in BOTH languages; a test send renders for the
  marketer and goes only to the simulated sink (`CrmMarketingSinkMessage`,
  unique `deliveryKey`, the rendered hash and who it was for, never the
  text or an address). APPROVE is `crm.campaigns_approve` (OWNER and ADMIN,
  a person, no API-key scope) and never by the revision's author, the
  freezer or the submitter (403 `CRM_CAMPAIGN_SELF_APPROVAL`, and the
  trigger); it binds both hashes. RETURN and CANCEL take a code from a
  closed list, never a note. The campaign reads and the decisions route
  take `crm.view` and ask `assertCrmCampaignReader` (a marketer or an
  approver, in person); writes to the message and the audience stay
  `crm.campaigns_manage`. A revision, a freeze and a decision name the
  version read, a test send the revision it tests, and every write a
  command id (replayed for the same input, 409 otherwise). Nothing here
  reaches a mail provider (U06 is open).
- **CRM's campaign dispatch** (P09.2a2, `CrmCampaignDelivery` /
  `CrmMarketingSinkEntry` / `CrmMarketingSinkAccount` /
  `CrmMarketingDispatchState`, `src/lib/crm/campaign-{delivery,brake}.ts`,
  `usecases/crm/campaign-dispatch.ts`, `marketing-optout-push.ts`). START,
  PAUSE (`BY_PERSON`), RESUME and CANCEL are a marketer's or an approver's
  decisions; START, RESUME and a CANCEL of a sending or paused campaign
  append one `crm-campaign-dispatch` outbox event, and the job sends ONE
  batch per run as the workspace's system principal, then appends the next
  or records COMPLETE. Each eligible recipient is CLAIMED first (one
  delivery per recipient, `deliveryKey` = SHA-256 of workspace, campaign,
  recipient and revision, unique) and settled in a transaction of its own:
  campaign `FOR SHARE`, delivery `FOR UPDATE`, sink account, then the
  address's lock (`lockCrmContactPointInTx` in `records.ts`, which every
  writer of an address's stops takes); a key the sink already holds is
  ACCEPTED without sending, `recheckDelivery` skips in a fixed order
  (RESTRICTED, ADDRESS_CHANGED, UNSUBSCRIBED_FROM_LIST, SUPPRESSED, then the
  consent reasons), and the sink REFUSES an address its own record stops. A
  delivery settles once (trigger); a cancellation waits for the one in
  flight and its open claims settle SKIPPED `CAMPAIGN_CANCELLED`. Every
  e-mail suppression, lift, withdrawal and grant appends a
  `crm-marketing-optout-push` event in its own transaction, and the job
  tells the sink by fact id (`CrmMarketingSinkEntry`, numbered, written
  once), so the sink keeps the opt-outs a restore of CRM loses. A push
  whose job never ran (held back or paused while CRM was switched off, or
  lost) leaves its fact OWED, so every batch first hands the sink each
  e-mail suppression or consent fact it does not hold, read from the facts
  and never from the outbox (`pushOwedOptOuts`, at most
  `CRM_OWED_PUSH_RUN_MAX` a run; more waiting: the run pushes them and asks
  for another, sending nothing, `STOPS_PENDING`; P09.H). Every batch then
  reads the sink back (`reconcileMarketingSink`): a stop CRM lost is
  written back under its own id (`PROVIDER_RECORD`), a message CRM has no
  delivery for becomes a reconciled ACCEPTED delivery, and CRM found behind
  the sink HOLDS every campaign of the workspace (START and RESUME 409
  `CRM_MARKETING_DISPATCH_HELD`, refused by trigger too; a sending one
  pauses `WORKSPACE_HELD`). Only a sales manager (`crm.team_manage`, a
  person) releases the hold at `crm/marketing/dispatch-hold/release`,
  naming the version read, after a complete read-back; releasing sends
  nothing. A lift or grant the sink holds and CRM lacks is never recreated.
  `CRM_CAMPAIGN_DISPATCH_ACTIVE` is the brake (START and RESUME 409
  `CRM_CAMPAIGN_DISPATCH_STOPPED`, a sending campaign pauses
  `DISPATCH_STOPPED`). Only the simulated sink receives anything (U06).
  The screens (P09.2b): a campaign is its own page,
  `crm/marketing/campaigns/[campaignId]`, for a campaign reader (a marketer
  or an approver, in person); the hub's campaign list opens it, and an
  approver who is not a marketer sees the campaigns alone. The header offers
  each step as the read's `can` says, the first of approve, submit, freeze,
  start and resume as the ONE primary (`headerStepsOf` in `marketing-ui.ts`),
  return, withdraw, pause and cancel beside it; freeze, start, return and
  cancel ask first (freezing says how many can be reached now, starting how
  many will be written to, a return or cancellation takes a code from the
  closed list). Every step names the version on screen and a command id; a
  stale refusal reads the campaign again and asks the person to act again.
  The tabs are the message (the server's preview in either language, its
  links and test sends; the editor writes both languages, a published form
  and its page, a review page, checks them as the server does and shows the
  server's problems by part, keeping one command id while the message is
  the same), the audience (live before the freeze, for a marketer only;
  then the frozen counts by reason and the recipients a page at a time, a
  person since made private unnamed), sending (the frozen eligible count
  against what the sink took, refused or skipped, never a negative
  remainder, and why a paused campaign paused) and every decision and
  revision. The workspace's hold is shown above every marketing view and
  page, its release offered only where the read's `canRelease` says.
  Nothing on the pages sends a message to anybody.
- **CRM's campaign outcomes** (P09.3a, `CrmMarketingSinkEvent` /
  `CrmCampaignDeliveryEvent`, `src/lib/crm/campaign-outcomes.ts`,
  `usecases/crm/campaign-outcomes.ts`, route
  `crm/marketing/campaigns/[campaignId]/report`). The sink reports events
  about the messages it accepted as a provider's webhook would (delivered,
  soft bounce, hard bounce, complaint, unsubscribe) into its OWN log, which
  a restore of CRM does not touch; a report appends one
  `crm-marketing-sink-events` request (coalesced while one waits), and
  campaign dispatch also records them before every batch, after its
  read-back and before its claim, so a stop the sink reported is in force
  before CRM sends again (more than `CRM_SINK_EVENT_RUN_MAX` waiting: the
  run records them and asks for another, sending nothing, `EVENTS_PENDING`).
  CRM records each event ONCE (`CrmCampaignDeliveryEvent`, unique per
  provider event id, written once by trigger, no UPDATE or DELETE for
  `app_user`), under a lock per event and then the address's lock
  (`lockCrmContactPointInTx`). An event about a test send changes nothing.
  A hard bounce or a complaint suppresses the address (source
  `DELIVERY_EVENT`, CHECK-held to those two codes and no person), an
  unsubscribe withdraws consent for the message's purpose at the time it
  happened (`UNSUBSCRIBED`, never `*`); each is audited and pushed to the
  sink like every stop. A late event never overrides a later decision: a
  stop a person lifted AFTER the event stays lifted (`LIFTED_SINCE`). A form
  sent in after an unsubscribe is no such decision, so the withdrawal is
  recorded (`GRANTED_SINCE` is on older rows only), and an address already stopped or withdrawn is not
  stopped twice. The stop or withdrawal takes its id from the event
  (`deliveryEventFactId`), so recording an event again after CRM was
  restored finds the fact the read-back wrote back under that id
  (`ALREADY_STOPPED`) rather than writing a second one. Delivery is never
  read off a status code: a delivery, complaint or unsubscribe is
  DELIVERED, a hard bounce FAILED (it wins), a soft bounce alone is still
  awaiting a result. The report (`crm.view`, a campaign reader, a frozen
  campaign: 409 `CRM_CAMPAIGN_NOT_FROZEN`) is aggregates only: every
  recipient of the frozen audience in exactly one bucket (excluded,
  queued, sending, awaiting a result, delivered, failed, not sent, with
  the codes), and `reconciles` only when the audience is not empty and the
  buckets add up to it. No open or click is recorded, and no person's
  outcome is read out. The page (P09.3b) shows it on the campaign's
  sending tab once the audience is frozen (`CampaignResultsPanel`, read
  again after every step on the campaign and on request): the buckets in
  the server's order, whether they add up as the server decided (never
  recomputed in the browser), why messages were not sent (the sink's
  refusals first, then in the order dispatch asks), what the sink reported
  with the stops and withdrawals it caused, and the reports still waiting
  to be recorded. Before the freeze it reads no report.
- **CRM's sales orders and order policy** (P10.1a, `crm-orders.prisma`
  `CrmOrderSettings` / `CrmSalesOrder` / `CrmSalesOrderLine` /
  `CrmSalesOrderEvent`, `usecases/crm/{order-policy,orders}.ts`, routes
  `crm/orders…` and `admin/crm/order-settings`). A seller who may work the
  deal opens an order for an ACCEPTED revision whose content still checks
  out, at a TEAM account, on a deal not lost; the order copies the
  revision's figures and lines and is frozen (trigger
  `crm_sales_order_guard`, a deferred line count). One order that is not
  cancelled per revision (partial unique `CrmSalesOrder_live_revision_key`),
  so a second open answers `EXISTING`; a create key replays, 409
  `CRM_ORDER_KEY_REUSED` otherwise. Its status is its own (DRAFT, CONFIRMED,
  PARTIALLY_FULFILLED, FULFILLED, CANCELLED) and moves apart from the
  invoice intent's: confirming records how (a closed channel list) and when
  (not in the future, not before the revision); cancelling takes a closed
  reason (`OTHER` needs a note) and is refused once finance has the
  revision (409 `CRM_ORDER_INVOICE_INTENT_EXISTS`, and the database's
  `CRM_SALES_ORDER_INVOICE_INTENT`). Every step names the version read and
  a command id, takes the revision's finance lock
  (`crm-invoice-intent:<tenant>:<revision>`), and writes an event, a
  timeline entry and an audit row; the note is encrypted (`orderNote`) and
  in no audit row. The workspace's ORDER POLICY (`CrmOrderSettings`, DIRECT
  by default) is set on CRM's admin section by a PERSON holding
  `crm.team_manage`, naming the version read and the number of open orders
  reviewed (409 `CRM_ORDER_POLICY_REVIEW_STALE` when it moved). DIRECT
  offers an accepted revision straight to finance unless its order is a
  draft or its only order was cancelled; ORDER_REQUIRED only once an order
  is confirmed. Both paths end in ONE invoice intent per revision: the
  finance offer takes `orderIds` beside `revisionIds`, and
  `orderExclusionInTx` / the trigger `crm_invoice_intent_order_guard` decide
  the same exclusions (`ORDER_REQUIRED`, `ORDER_NOT_CONFIRMED`,
  `ORDER_CANCELLED`), a racing policy change read back from the database's
  refusal (`orderExclusionOfDbError`). `CRM_ORDER_CREATION_ACTIVE`
  (`src/lib/crm/order-brake.ts`) stops new orders and nothing else.
  Nothing here writes stock, books an invoice or sends a message.
  The screens (P10.1b) are `crm/orders`, one list under a status filter
  with the open order in the URL (`order=<id>`), and a sheet per order
  offering confirm, cancel and hand to finance as the read's `can` says,
  each naming the version on screen (a stale refusal reads the order
  again). An order is opened from its quote's page: the finance card shows
  the workspace's policy and the revision's order, or offers opening one as
  `finance.orderOpen` says (`quoteFinanceViewInTx` decides it as
  `createCrmSalesOrder` does, refusal codes included), with one create key
  kept across a retry of the same input. The finance sheet names the
  intent's sales order. The policy is CRM's admin page
  `admin/crm/order-settings` (`admin.view` and `crm.team_manage`): the
  change is saved only once the person ticks that they reviewed the open
  orders shown, and either refusal reads the settings again.
- **CRM's stock mirror** (P10.2, `crm-orders.prisma` `CrmStockConnection` /
  `CrmStockItemLink` / `CrmStockMovement` / `CrmStockMovementLine`,
  `src/lib/crm/stock/`, `usecases/crm/stock-{connections,links,availability,mirror,fulfilment}.ts`,
  routes `admin/crm/stock-connections…`, `crm/orders/[orderId]/availability`
  and `crm/stock-refresh`). CRM READS stock and writes none: no
  reservation, movement, adjustment or valuation reaches a stock system,
  and nothing here posts stock or cost. One connection is in use per
  workspace (partial unique), managed by a PERSON holding
  `crm.team_manage` (`assertCrmStockManager`); it holds no credential. The
  providers are `SYNTHETIC`, in process over CRM's fixture tables
  (`CrmStockFixtureBalance` / `CrmStockFixtureMovement`, read-only to
  `app_user`), and `ERP_INVENTORY`, the workspace's own ERP stock (P25.3c,
  below); each outside stock system is a new sub-processor, and every
  provider is added at `stockAdapterFor` (`resolve.ts`), the one seam. A
  product is linked to
  one provider item, checked against the provider first and recording the
  provider's unit and the product's unit label; a link is EFFECTIVE or
  RETIRED, never rewritten (trigger), one effective per product and per
  item, and every change names the link it replaces (409
  `CRM_STOCK_LINK_CHANGED`) and a command id. Availability is read per
  order line in ONE batched provider call, with the provider's own source
  time: FRESH within `CRM_STOCK_FRESH_MS` (15 min, at most 5 min of future
  skew), STALE keeps its figures and never says there is enough
  (`sufficient: null`), UNAVAILABLE carries no figure (a failed batch makes
  every linked line UNAVAILABLE), zero is a FRESH answer, and a line whose
  unit differs is UNIT_MISMATCH, never converted. Deliveries and returns
  are MIRRORED from the provider by a person who works deals
  (`refreshCrmStockMovements`, `crm.deals_manage`, never a key), inline, at
  most 10 pages of 50; each movement is kept once per connection and
  provider source id (unique) with a hash of its content: the same content
  again is REPLAYED, other content is SOURCE_CHANGED (the first reading
  stands, audited), and one with no usable source id stops the read with
  the cursor left where it was. The pure `planStockMovement` applies a
  movement or REJECTS it with a reason (unknown order or item, cancelled or
  unconfirmed order, a unit that differs, an item not on the order, a
  delivery reference already used, delivering more than ordered, returning
  more than delivered), never trimming it. A movement the order already
  counted under the same kind and source id through ANOTHER connection (the
  read adapter switched with events pending) is `DUPLICATE_SOURCE_ID`
  (P10.H: before it, such a movement with no delivery reference, or another
  one, counted twice and could be issued a second delivery note); the trigger
  `crm_stock_movement_line_guard` holds the same limits. Each movement is
  written in its own transaction under the connection's refresh lock, the
  order's revision lock (the one cancelling takes), the order's row and its
  stock lock, so a delivery and a cancellation never both win; the order's
  status follows the net quantities (CONFIRMED, PARTIALLY_FULFILLED,
  FULFILLED) with a FULFILMENT event, and the timeline gets
  ORDER_DELIVERED / ORDER_RETURNED. The cursor moves only after a whole
  page, by a conditional update (`CURSOR_MOVED` when another read moved it);
  an expired cursor is read again from the start once. The order read
  carries delivered, returned and net per line. `CRM_STOCK_REFRESH_ACTIVE`
  (`order-brake.ts`) stops reading availability and movements; what was
  mirrored stays.
  The screens (P10.2b) are the order sheet's deliveries panel
  (`crm/orders/FulfilmentPanel.tsx`) and a page of CRM's admin section,
  `admin/crm/stock` (`admin.view` and `crm.team_manage`, an
  `adminNavigation` entry behind the same key). The panel shows ordered,
  delivered, returned and net per line and every movement read for the
  order, counted or refused with its reason. "Check stock" and "Read
  deliveries now" are offered only by the order's `can.checkStock` (a
  connection in use, reading not paused) and `can.refreshStock` (that, by
  a person holding `crm.deals_manage`); availability is read only when
  asked, and a line with no figure says so, never zero. The admin page
  lists every connection, in use or stopped, and a sheet per connection
  lists the provider's items with the product each is linked to: an
  unlinked item offers "Link a product", a linked one only "Unlink", so an
  item is never offered to a second product. The link dialog reads the
  chosen product's current link (`links?productId=…`) and names it as the
  link it replaces; a lost answer is sent again under the same command
  id, and `CRM_STOCK_LINK_CHANGED` shows the link as the server holds it
  and asks again under a new one. Unlinking asks first, and every
  connection change names the version on screen.
  ERP's stock as the provider (P25.3c, `src/lib/crm/stock/inventory-provider.ts`):
  CRM never imports ERP code. It asks the Platform registry
  `src/lib/modules/stock-read.ts` over `src/lib/modules/erp/stock-read.ts` (a
  SEAM), which on EVERY call checks that the workspace holds BOTH modules in
  full and reads in a READ ONLY transaction of its own; otherwise the adapter
  answers `NOT_OFFERED`, never earlier figures. `CRM_ERP_STOCK_PROVIDER_ACTIVE`
  (`inventory-provider-brake.ts`) is `false`: until it is released no workspace
  is offered the provider (409 `CRM_STOCK_PROVIDER_NOT_OFFERED`). A dispatch
  is a DELIVERY and a customer's or undelivered return a RETURN, under the
  source id `erp-mv:<movement number>`, for an order ERP names by CRM's
  reference (`SO-0001`); an UNDONE movement is told as the opposite one under
  the correction's own number, never dropped, so CRM nets to the same count
  whenever it reads. A frozen warehouse's figure is of its freeze and promises
  nothing, and while any warehouse in use is kept by another system the answer
  is incomplete, so no line reads as enough.
- **CRM's fulfilment and delivery notes** (P10.3a, `crm-orders.prisma`
  `CrmDeliveryNoteTemplate` / `CrmDeliveryNoteTemplateVersion` /
  `CrmDeliveryNote`, `src/lib/crm/delivery-note/`,
  `usecases/crm/delivery-note{s,-templates,-views}.ts`, routes
  `admin/crm/delivery-note-templates…`, `crm/delivery-note-templates`,
  `crm/fulfilment/…` and `crm/delivery-notes/[noteId]/document`).
  `crm.fulfilment` is the warehouse's key (OWNER and ADMIN by default, a
  person, never a key; `assertCrmFulfilment`): it reads CONFIRMED,
  PARTIALLY_FULFILLED and FULFILLED orders WITHOUT a price (number,
  references, the buyer's name and billing address, lines' labels, units
  and quantities, the deliveries and returns read, the notes issued) and
  issues delivery notes, and a role holding it without `crm.view` reads
  nothing else of CRM, no quote, deal, campaign, mail or private note.
  Fulfilment keeps reading an order whose account was made private. CRM's
  tables bind their rows to the modules whose `view` key the person
  holds, so a fulfilment transaction is OPENED with
  `crmFulfilmentDbContext(ctx)` (`policy.ts`), which binds CRM for a
  fulfilment worker and is the first argument of `runInTenantContext`
  and nothing else (`tests/unit/crm/fulfilment-binding.test.ts` reads
  every use): never hand it to a policy or a usecase, its `crm.view` is
  the binding's. A sales manager (`crm.team_manage`) keeps TEMPLATES: a
  label (unique per workspace by its folded key) and numbered versions,
  each a closed definition (`fields.ts`: at most ten controlled fields of
  kind TEXT, NUMBER, DATE or CHOICE with both languages' labels and their
  bounds, a closing line per language, whether lines show warehouse and
  lot), written once and hashed; a change is a new version, retiring is
  final, and every change names the template's version (triggers
  `crm_delivery_note_template_guard` / `…_version_guard`). A template
  previews as a DRAFT over a made-up delivery and stores nothing. A NOTE
  is issued for ONE APPLIED delivery read onto a confirmed order (a
  return is 409 `CRM_DELIVERY_NOTE_NOT_A_DELIVERY`; one note per movement,
  unique), from the template's LATEST version the person read (409
  `CRM_DELIVERY_TEMPLATE_CHANGED` / `…_RETIRED`), in English or
  Bulgarian, with only the fields the version takes, each checked by
  kind, and an address (typed, else the buyer's billing address). It is
  numbered per workspace (`DN-0001`), rendered and stored OUTSIDE the
  transaction, then committed under the workspace's note lock with a
  `FileRecord`, the bytes' SHA-256, the content hash and an
  `ORDER_DELIVERY_NOTE_ISSUED` fact on the account timeline; a command id
  replays the first answer (409 `CRM_DELIVERY_NOTE_COMMAND_REUSED`
  otherwise). Its delivery date is the movement's own, apart from the
  order's, the confirmation's and any payment's dates, printed as its
  calendar day in Bulgaria (`deliveryDayOf`, Europe/Sofia; P10.H: a
  delivery at 01:30 in Sofia is not the day before). The address and
  field values are encrypted; a note and a version are written once and
  `app_user` has no DELETE (trigger `crm_delivery_note_guard` also admits
  a note only for an APPLIED delivery of its own order). Every read of the
  PDF checks the bytes against the note and its file record (409
  `CRM_DELIVERY_NOTE_ALTERED`); fulfilment reads any note, anybody else
  under `crm.view` where they see the order, which carries its notes.
  Nothing here writes to a stock system, sends anything or posts stock.
  Notes purge with the workspace: U21's statutory period after a tenant's
  deletion is not held yet.
  The screens (P10.3b) are two pages. `crm/fulfilment` is fulfilment's
  list of confirmed orders (its one status filter in the URL,
  `order=<id>` beside it), linked from the CRM home for a fulfilment
  worker, and the home sends a person who holds `crm.fulfilment` and not
  `crm.view` straight there, because its counts are over records they may
  not open. Its order sheet reads the priceless order: the deliveries
  panel (no stock reads offered: its `can` says no to both), the notes
  issued, and "Issue delivery note" only for a delivery the read lists in
  `issuableMovementIds`. The issue dialog checks the template's fields
  with the server's own `parseFieldValues` before sending, previews the
  note as a DRAFT PDF from the same body, and keeps one command id per
  opening, so an answer that never arrived is sent again only by the
  person under that id; a template that changed meanwhile reads the order
  again and never prints what was not seen. The seller's order sheet
  lists the notes with their checksum and stored PDF. CRM's admin section
  gains `admin/crm/delivery-notes` (`admin.view` and `crm.team_manage`):
  every template, archived included, one dialog that adds a template or
  a version (field keys made from the English label, refused in place by
  the server's own `parseTemplateDefinition`), samples of every version
  in each language, rename, and archive (asks first, final), each naming
  the template version on screen; a stale refusal reads it again.
- **CRM's sales metrics** (P11.1a, `src/lib/crm/sales-metrics.ts`,
  `usecases/crm/sales-metrics.ts`, routes `crm/reports/metrics`,
  `crm/reports/metrics/[metricId]/records` and `…/export`, each a literal
  `requirePermission('crm.view')`). The metric DICTIONARY
  (`CRM_SALES_METRIC_DICTIONARY`, versioned, pure and client-safe) names six
  figures (open value, closed win rate, stage age, overdue tasks, accepted
  value, outstanding invoices) with their owner, scope, time basis,
  denominator, exclusions, freshness, cash meaning, reopening and late-event
  rules; `docs/inflect-business/sales-metrics.md` is its reading for people,
  and a unit test parses its tables against the object, so change both or
  neither. Each figure is built from ONE where clause that its headline, its
  records page and its export all read (open value is the board's own
  `dealListWhere`, overdue tasks the overdue list's `crmTaskModuleQuery`
  counted by `countModuleTasksInTx`), so a headline never counts a record the
  caller cannot open and a drill-down sums to it. Money is per currency,
  EUR first, never converted. Won and accepted value are never cash: the only
  money received is the settled part of an issued invoice, from a balance
  reading, and settled and outstanding count only invoices holding money of
  that kind. Missing is not zero: outstanding invoices are `UNAVAILABLE`
  (`BALANCE_NOT_OBSERVED`, `BALANCE_STALE`) while any issued invoice has no
  fresh reading, a win rate with nothing closed is `null`, and a read past
  its cap (50,000 open deals, 2,000 invoices) is `TOO_MANY_RECORDS`, never a
  figure over part of the population. Deal figures read one pipeline (the
  default unless named); accepted value and invoices span pipelines unless
  one is named. A period is `from`/`to` (days in the caller's own zone) or
  `days` (1 to 366, default 90) ending today, so a saved relative period
  stays relative. Finance reads every issued invoice, anybody else those of
  deals they see, and there counts by payment state and no amount: the
  outstanding and settled totals and each record's are null
  (`amounts: 'FINANCE_ONLY'`, in the dictionary and on the answer), and the CSV
  has no such column; `currencies` still names the currencies of those invoices. Nothing is stored: every figure is rebuilt from source rows
  on each read. An export (at most 10,000 rows, `toCsv`) is audited
  `CRM_METRIC_RECORDS_EXPORTED` with the metric and the row count.
  The screen (P11.2) is `crm/reports`, a CRM rail destination (MAIN, no
  back link): six cards from the dictionary (`KPIStat`, a `ProgressBar` for
  the win rate, a `StatusBreakdown` of open deals by stage, `MoneyTotals`
  per currency) under one set of URL filters (`period` preset or `from`/`to`,
  `owner`, `pipeline`, `currency`, and `metric` for the open drill-down).
  `report-ui.ts` maps that query to the figures, the records and the export
  paths, so a card drills into its own rows and the CSV is the API's route
  under the same query, never an export of the screen's own. The period and
  owner are saved per workspace in the browser as RELATIVE presets and apply
  only to a visit whose URL names neither. A figure the API marks
  `UNAVAILABLE` says why instead of drawing a zero, and won and accepted
  value say they are not money received.
- **A module's automation rule is a row of the one backbone** (P11.3a,
  `crm-automation.prisma`, `src/lib/crm/automation-rules.ts`,
  `usecases/crm/automation-{rules,sweep,firings}.ts`, routes
  `admin/crm/automation-rules…`, each a literal
  `requirePermission('crm.team_manage', …)`). CRM's idle-deal rule is an
  `AutomationRule` whose `sourceModule` is CRM: set at creation and frozen,
  with its trigger (`CRM_DEAL_IDLE`, a MODULE event, never in the legacy
  catalogue), action (`{ module, kind }`), author and chain fields frozen by
  the trigger `automation_rule_module_guard`, and the RESTRICTIVE
  `module_visibility` on `AutomationRule` and `AutomationExecution` (bound by
  `app.held_modules`). Every owning-client read of rules names
  `sourceModule` (`null` for the legacy product's, else
  `moduleOfAutomationEvent(event)`), held by
  `tests/guards/automation-owning-client-rule-reads-name-the-module.test.ts`
  with no allowlist; the generic rule usecases refuse a module event
  (`MODULE_EVENT_OWN_RULES`). Its configuration is REVISIONS
  (`CrmAutomationRuleRevision`, one per changed config hash, numbered, written
  once; a relabel or a status change writes none); a change names the
  revision it read (409 `CRM_STALE_VERSION`). Paused is the backbone's
  DISABLED; archived is final. Only a PERSON holding `crm.team_manage`
  manages one, and a rule ACTS AS ITS AUTHOR: it reads only the deals the
  author sees, and stops (`AUTHOR_NOT_AUTHORISED`, a run row and a FAILED
  execution) once the author leaves or loses the key. The Platform's
  four-hourly `module-automation-sweep-dispatch` enqueues
  `crm-automation-sweep` per workspace with an enabled CRM rule (the executor
  registry pauses it where CRM is not held); the sweep writes one
  `CrmAutomationRun` per rule and emits one `CRM_DEAL_IDLE` per deal on the
  bus, creating nothing. The run's id is chosen BEFORE anything is emitted
  and named by every event (`runId`, also in its stable key), execution
  result, firing and `CRM_AUTOMATION_RULE_FIRED` audit row, and a run that
  stops part way is still recorded with what it sent (P11.H): never write the
  run row under an id of its own again. The event dispatcher claims an execution and hands a
  module rule to `runModuleRuleAction` (`src/app-layer/automation/module-actions.ts`,
  the ONE seam to each module's `automation-actions.ts`), which asks the
  module is held WHEN IT RUNS, then CRM's action decides everything again
  under a per-rule lock: brake, author, ENABLED, the event's revision still in
  force (`REVISION_SUPERSEDED`), the deal visible, open, unchanged since the
  event's idle period, in the pipeline, idle long enough, not fired for this
  period, out of its cooldown, under the daily limit. Only then one follow-up
  task (`createCrmTaskInTx`, the shared engine, keyed by rule, deal and
  period) and one `CrmAutomationFiring` (unique per rule, deal and idle
  period, the period being the deal's `updatedAt`) in one transaction; any
  change to the deal starts a new period. A skip settles the execution
  SUCCEEDED with its reason, a refusal of authority FAILED. Runs and firings
  are written once (`crm_written_once`, every role). The preview plans with
  the same pure rules and reads only. `CRM_AUTOMATION_ACTIVE`
  (`src/lib/crm/automation-brake.ts`) is the brake: runs record BRAKE and a
  queued event creates nothing. The page (P11.3a2) is
  `admin/crm/automation-rules`, a page of CRM's admin section (`admin.view`
  and `crm.team_manage`): one list, archived rules included, a dialog that
  makes or changes a rule and previews it first (the preview is shown only
  while the form is unchanged), and a sheet per rule with its revisions, runs
  and follow-ups. A new rule starts paused and is turned on from its sheet; a
  change sends only what differs with the revision on screen; a rule whose
  author lost the standing says it follows up nothing.
- **An organization's CRM rule templates** (P11.3b, `crm-automation.prisma`
  `CrmRuleTemplate` / `CrmRuleTemplateVersion` / `CrmRuleTemplateApplication`,
  pure merge in `src/lib/crm/rule-templates.ts`,
  `usecases/crm/rule-template{s,-apply}.ts`). A template is CONFIGURATION
  only (the rule's label, numbers and follow-up title; never a record, a
  person, a pipeline or a credential; text refused with the egress scanner's
  secret rules and the template's own address rules, an e-mail address or a
  telephone number, which the egress rules do not look for (P11.H),
  `CRM_RULE_TEMPLATE_SECRET`), kept by the ORGANIZATION (no
  `tenantId`) and changed only by a new numbered version, written once
  (trigger). The organization's administrators write it at
  `/api/org/:slug/crm/rule-templates…` (`canManageModules`; reading takes
  `canViewPortfolio`), refused `MODULE_NOT_HELD` unless the organization
  holds CRM, each change one `ORG_CRM_RULE_TEMPLATE_CHANGED` row carrying ids,
  numbers and the values' hash, never the text. Those routes are CRM's
  (`org-api:crm`, the manifest's `orgApis`): the module gate classifies an
  organization API under a module root as `org-module` with `api: true`, and
  the edge answers it 404 while no workspace holds the module, as it sends
  the organization's module pages home. Each WORKSPACE previews, applies and
  rolls back in its own admin section (`admin/crm/rule-templates…`, a
  person holding `crm.team_manage`), reading only its own organization's
  templates and its own rules, so nothing is copied between workspaces. Its
  acts on one template are a numbered history (the trigger
  `crm_rule_template_application_guard` holds the sequence, the
  organization and the rule's module); the latest act names the linked rule
  and the template values it last set (its BASELINE). The merge is three
  ways, per field: a field still at its baseline takes the template's value,
  any other is a LOCAL OVERRIDE and stays, reported as kept. The first apply
  makes a new PAUSED rule (the manager its author); the version applied last
  again writes nothing (`application: null`); a rollback undoes the latest
  act by the same merge, back to the act before it, or, undoing the act
  that made the rule, archives the rule where the workspace never changed it
  and otherwise only ends the link (`UNLINKED`), so a rollback never deletes
  or overwrites what a workspace wrote. An archived CRM rule is renamed
  `CRM (archived <id>): <label>`, because `AutomationRule` names are unique
  per workspace and a later apply makes the rule again. Each act names the
  latest act read (409 `CRM_STALE_VERSION`) and a command id (replayed), and
  takes turns under an advisory lock, then the rule's row lock. A retired
  template is applied nowhere new and still rolls back where it is linked.
  The screens (P11.3b2) are two pages. The organization's
  `/org/:slug/crm/templates` (a CRM page, `orgPages`, behind the module gate;
  `canViewPortfolio` reads it, `canManageModules` writes) lists every
  template, retired ones too, and opens one beside the list from
  `?template=`, read on the server: its newest values, each version with the
  fields it changed, and each workspace's standing as of its latest act (its
  version, outcome and whether its rule is still linked; nothing of the rule
  itself). Writing a template or its next version is one form whose command
  id is kept while the same change is sent again; a version names the one
  read, and a stale refusal reads the page again. Each workspace's
  `admin/crm/rule-templates` (CRM's admin section, `admin.view` and
  `crm.team_manage`) lists the templates it may apply with where it stands
  (not applied, a version in force, no longer linked) and a newer version
  when one is offered; a template's sheet shows the server's apply and
  rollback plans field by field, kept local fields marked, offers Apply only
  where the server would take it (not retired, the name free, not already in
  force), sends the act the preview followed, and keeps its command id across
  a lost answer. Their shared pure helpers are `src/lib/crm/rule-template-screens.ts`
  (one route surface never imports another's), and every outcome badge is
  keyed on the server's `CrmTemplateApplicationOutcome`, so a new outcome
  fails tsc.
- **ERP's stock, purchasing and sales orders** (P25, `erp-stock.prisma`,
  `erp-purchasing.prisma`, `erp-sales.prisma`, `usecases/erp/`, notes
  `docs/implementation-notes/2026-12-22-erp-*.md`). Stock is an append-only
  journal with ONE writer, `postStockMovementInTx` (`stock-journal.ts`);
  balances, reservations, serial receipts, cost events and every counter and
  receiving or dispatching status on an order are written by the journal's
  line triggers, never by code. Quantities are decimal text computed only in
  `src/lib/erp/quantity.ts`, and one that does not convert exactly is
  refused. A warehouse is written by one system at a time; an ERP window
  opens, and a movement is corrected or undone, only as a two-person act.
  A month's deliveries read names again, in `recordedLate`, what was written
  down after the month ended in Sofia; it moves no figure.
  Keys are `erp_inventory.*`: `view`, `warehouse` (moves stock), `purchasing`,
  `sales` (writes, confirms, cancels and closes sales orders: OWNER, ADMIN and
  EDITOR, a person, in no API-key scope), `manage` and `approve` (OWNER and
  ADMIN). A purchase order is approved by somebody who neither wrote,
  last edited (`revisedByUserId`, stamped on every edit by the guard trigger from
  `app.user_id`, so an older build cannot leave it stale) nor submitted it. A SALES ORDER is confirmed by whoever writes it, unless the
  workspace asks a second person (`ErpPurchasingPolicy.salesOrderSecondPerson`,
  off by default, set by a person holding `manage` on the sales orders page):
  then by an `approve` holder who wrote neither the order nor its last edit.
  The rule is read under the shared advisory lock
  `erp-sales-confirm-rule:<tenant>`, which a change of it takes alone, the
  confirmation records it (`confirmRule`), and the trigger
  `erp_sales_order_guard` holds both. An order sends only what is reserved for
  its own line; CLOSED ends one whose rest is not wanted (nothing still
  reserved, a closed reason), final for reserving and sending while returns,
  outcomes and undoing a dispatch stay possible. An invoice moves no stock,
  and a sales order shows no purchase cost. Prices are read through
  `seesPurchasePrices` / `seesSalesPrices` (`usecases/erp/policy.ts`): somebody
  who only handles goods gets `null` and `pricesShown: false`, never zero, in
  every read and command answer. A new answer that carries a price asks them.
- **ERP's records in the command palette** (#6957, `usecases/erp/search.ts`,
  `erp/search/quick`). Items and orders for `erp_inventory.view`, ledger accounts
  and assets for `erp_accounting.view`; a holder of one gets its groups alone.
  Employees, pay, the bank and payments are never searched, no figure is ever in
  the answer, and a customer's or supplier's name finds their orders, because
  neither has a page. 
- **Commercial rights are an organization's, per offer, and grant nothing**
  (P12.1a, `prisma/schema/modules.prisma` `OrganizationModuleSubscription` /
  `ModuleBillingEvent`, `src/lib/billing/module-plans.ts`,
  `src/lib/billing/module-subscription-transitions.ts`,
  `usecases/module-subscriptions.ts`). CRM and ERP are sold apart or
  together as Inflect Business (`OFFER_MODULES`); PM is not governed by them,
  and GRC and Audit keep the workspace plans of `entitlements.ts`. A
  module's commercial term (`commercialTermsOf`: FULL, READ_ONLY or NONE) is
  the best of the subscriptions covering it: hosted, none is NONE;
  self-hosted, none is FULL. Trial and a failed payment keep full use until
  their grace ends, then read only; a suspension reads only; an ended
  subscription is NONE, with export open until its exit window closes; a
  status or offer this build does not know is NONE. The term is eligibility
  only: it never grants a module, never switches one on for a workspace and
  never restores a withdrawn grant (the reader intersects it, from P12.1b).
  ONE writer, `recordModuleBillingEvent`, reached only by the platform
  operator's route (`admin/organizations/[slug]/module-subscriptions`,
  platform key, `SANDBOX` / `OPERATOR` events) and, for what a card pays
  for, by the Stripe webhook and once a day by the lifecycle job through
  `applyCardPayments` (`STRIPE`, 8.7a: the customer's subscriptions as Stripe
  holds them now, never the event's; a daily reading writes a difference only;
  `docs/billing.md`, "How a card pays for modules"; paid checkout itself is
  off while U07 is open). Under the organization's advisory lock it logs every event with
  its outcome beside the subscription it moved: the same provider and id
  again replays the first outcome, the same id with other content is 409
  `MODULE_BILLING_EVENT_ID_REUSED`, an event no later than the
  subscription's `lastEventAt` is STALE (so an upgrade replayed after a
  downgrade never returns), and every APPLIED or IGNORED event moves
  `lastEventAt` (trigger `organization_module_subscription_forward_only`:
  version plus one, a later event, offer and organization frozen). The log
  is written once (trigger); `app_user` deletes from neither table. It keeps
  what the planner read, `seatsStated` included (a stated NULL count is
  unlimited, an unstated one keeps the subscription's), so folding it
  through `planModuleBillingEvent` in received order gives the stored
  subscriptions again.
  `MODULE_PLAN_CHANGES_ACTIVE` (`module-plan-brake.ts`) refuses every event
  before it is recorded, so a redelivery applies once released.
  `tests/guards/module-subscription-single-seam.test.ts` holds the writer,
  and holds `module-grants.server.ts` as the subscriptions' one ACCESS reader.
- **The commercial term is the module gate's fourth term, and READ-ONLY
  reads and does nothing else** (P12.1b, `src/lib/server/module-grants.server.ts`).
  `accessByWorkspace` intersects flag, grant, opt-out and term and splits each
  workspace's modules into `full` and `readOnly` (NONE is not held). A request
  context (session and API key) carries every readable module in
  `heldModules` and the read-only ones in `readOnlyModules`;
  `withHeldModules(set, held, readOnly)` keeps only a read-only module's
  `view` / `*_view` keys (`isModuleReadKey`), and the API gate
  (`assertModuleAdmitsRequest`) admits only GET and HEAD under its root,
  refusing any other method with a 403 `MODULE_READ_ONLY` before the handler.
  The page gate (`tenantSlugMayReadModule`) and the data gate
  (`assertTenantHoldsModule`) admit it. Everything that ACTS stays on the
  FULL-only readers (`readHeldModules`, `readHeldModulesById`,
  `readHeldModulesByTenantIds`, `heldByWorkspace`, `tenantHoldsModule`): the
  job and system contexts, the automation executor, the email outbox, task
  reminders, the organization console and the public intake, booking and
  quote links. A read-only module's job pauses (`MODULE_READ_ONLY`), and its
  outbox events are held back with that code, never left waiting (they would
  fill the oldest-first claim) and never replayed when a payment restores the
  term. Never widen an acting reader to read-only: a lapsed term must stop
  work, not merely hide buttons.
- **A module bought by the seat is a PERSON's only with a seat that ranks
  within the count** (P12.1c; owner decision 2026-12-19, a named seat per
  person per module). `OrganizationModuleSeat` is an organization's: RESERVED
  for a pending invitation, CLAIMED by the person who redeems it or is given
  it, RELEASED for good (trigger `organization_module_seat_forward_only`; one
  live seat per person per module and one reservation per invitation per
  module, partial uniques; no DELETE for `app_user`). ONE writer,
  `usecases/module-seats.ts`, and every write that can add a live seat first
  asks the SECURITY DEFINER `organization_module_seat_count`, which takes the
  per-organization, per-module advisory lock for the rest of the transaction,
  releases a seat whose holder is no longer an ACTIVE, non-confined member of
  a live workspace of the organization (`HOLDER_LEFT`) and a reservation whose
  invitation closed (`INVITE_CLOSED`), then counts; for `app_user` it refuses
  unless `app.tenant_id` is a live workspace of that organization. The count
  is `commercialTermsOf`'s `seats` (the sum over the deciding FULL
  subscriptions; `null`, unlimited, needs no seat, nor does self-hosting with
  no subscription or a read-only module). The ONE access reader is
  `module-grants.server.ts`: given a person (`readModuleAccess(tenant,
  person)`), a module whose seats are finite moves from `full` to `unseated`
  unless they hold a CLAIMED seat ranked (claimedAt, then id, counting only
  seats whose holder still keeps one, `seatHolderMembership`) within the
  count: the SECURITY DEFINER `organization_module_seated_people` says who,
  asked in that file alone (`seatedAmong`). A module that offers, asks or
  tells people by itself leaves out those without one, in its own transaction
  (`peopleWithoutSeatInTx`; Islestone's `PmMemberRepository` does). So a
  lowered count takes the module from the latest seats first and
  gives it back when raised, with no sweep. A person is named by a session,
  an API key (its creator's seat), a member's or initiator's job, a rule's
  actor, the navigation and the module layouts; a workspace-only question (a
  job's own context, a public link, the organization's console) is the
  workspace's. Unseated: the API gate refuses the module's paths 403
  `MODULE_SEAT_REQUIRED`, its keys are off, its pages go to the edition home;
  GRC and Audit are untouched. An invitation may ask `seatModules` (CRM, ERP;
  `MODULE_SEATS_EXHAUSTED` refuses it whole, writing no invitation); a
  re-invitation releases the old reservation (`INVITE_REPLACED`), a
  revocation releases it (`INVITE_REVOKED`), redemption claims it, or
  releases it `ALREADY_SEATED`, and a confined role never takes one. The
  organization's owner or admin lists, assigns and releases seats at
  `/api/org/:slug/module-seats` (`canManageModules`), audited
  `ORG_MODULE_SEAT_CHANGED` with the person by id.
  `tests/guards/module-seat-single-seam.test.ts` holds the writer, the lock
  before every seat-adding write and the one access reader.
- **A workspace owner exports a module's records after its term, through the
  Platform, and only through the module's exporter** (P12.2a,
  `usecases/module-owner-export.ts`, `src/lib/modules/exports.ts`, route
  `admin/module-exports/[moduleId]`). The export is open while the
  organization's right to the module stands in any form (FULL or READ_ONLY)
  or its exit window is open (`commercialTermsOf`'s `exportOpen`), for a live
  grant and a released module. `readModuleExportStanding` in
  `module-grants.server.ts` decides, and it ignores a workspace opt-out, so an
  owner may recover what the workspace wrote before it switched the module
  off. A revoked grant closes it at once: a window never restores a withdrawn
  grant. It is a Platform route (`admin.tenant_lifecycle`; a person only, so
  an API key, an agent or a job is refused with an `AUTHZ_DENIED` row), so it
  answers while the module's own routes refuse. It reads in ONE read-only
  transaction whose context alone holds the module, read-only
  (`exportReadContext`, unexported), so the module's row policies admit that
  read and nothing else, and the person's own context never gains the module.
  Module code is reached only through the module's declared exporter,
  `src/lib/modules/<m>/exports.ts` (a SEAM from the registry), whose
  `readPage` loads the module's own usecase per page. CRM's contract is
  `inflect-crm-export/1`: accounts, people, account-person links, leads, deals
  and quote revisions, 200 a page by id, each record the owner may see (a
  seller's private record stays the seller's), amounts as decimal text.
  Timelines, notes, mail, bookings, documents and consent history are not in
  `/1`; a later version adds them. Every page is audited
  `MODULE_RECORDS_EXPORTED` with counts, never rows. ERP's contract is
  `inflect-erp-export/1`: customers, suppliers, items, journals and their lines,
  sales documents, bills, open items and stock movements, never payroll, people
  or bank accounts. PM is not governed. Nothing is purged when a window closes.
  `tests/guards/module-owner-export-single-seam.test.ts`
  holds the seam.
- **A payment nobody can confirm holds the subscription until the operator
  reconciles it** (P12.2b, `OrganizationModuleSubscription.paymentHeldSince`,
  `planModuleBillingEvent`). A `PAYMENT_UNCERTAIN` event (the kind was
  declared with the enum in P12.1a, so no deploy meets it unknown) holds the
  subscription from the event's time and changes nothing anybody holds: a
  module in use stays in use, a read-only one stays read-only. While held,
  an event that would give more (`raises`: ACTIVE from another status, more
  seats, NULL being unlimited) is REFUSED `PAYMENT_HELD` and logged, whoever
  sends it, the operator's own ACTIVATED included; an event that gives less
  applies and keeps the hold. Only the operator's payment result
  (`RECONCILING_PROVIDER`, PAYMENT_SUCCEEDED or PAYMENT_FAILED) ends it, in
  the same write as its usual effect. The doubt reaches the hold's modules:
  the writer counts the organization's other held subscriptions whose offer
  shares a module (`heldOnSharedModule`), and while one exists an offer may
  neither be created nor give more (`PAYMENT_HELD_FOR_MODULE`; a Business
  trial must not reopen a held ERP) unless the event is the operator's
  payment result. An offer sharing no module (CRM beside a held ERP) is not
  touched. The forward-only trigger holds the same for any writer: no raise
  while held, a hold keeps its start, only an `OPERATOR` write clears it, and
  a CHECK keeps the hold no later than `lastEventAt`.
- **A subscription's term moves by the calendar; the daily lifecycle pass
  only tells people and ends what nobody will pay** (P12.2c,
  `src/lib/billing/module-lifecycle.ts`, job `module-subscription-lifecycle`,
  07:35 UTC). Nothing has to run for a trial to end or a grace to lapse: the
  gate reads the term on every request. The pass ENDS a subscription lapsed
  read-only for `MODULE_LIFECYCLE.readOnlyDaysBeforeEnd` (30) days whose
  payment is not held, through the one writer as a `LIFECYCLE` `ENDED` event
  (`offboardLapsedModuleSubscription`, event id
  `lifecycle:ended:<subscription>:v<version>`, so a second pass or a stale
  row ends nothing twice); a SUSPENDED or held subscription is never ended
  by it, and the plan-change brake pauses it. `LIFECYCLE` is not an
  operator provider: the platform route's schema still takes SANDBOX and
  OPERATOR only. NOTHING IS PURGED, then or when the exit window closes: a
  purge is a retention decision. The pass also decides each module's notice
  once per organization (`moduleNoticesOf`: trial ending, either grace,
  read-only with its end day or until paid, suspended, ended, export
  closing; nothing while any covering subscription is ACTIVE) and rings a
  `GENERAL` bell, `sourceModule` NULL, once per notice
  (`MODULE_LIFECYCLE:` dedupe key with the notice's stored anchor) for the
  ACTIVE owners and admins of every workspace the module was given
  (`readModuleTermAudience`, the gate file's read: released, granted, not
  revoked); a workspace that opted out hears only about the export. The
  brake does not pause notices.
- **An organization's owner may start a module's trial; paid checkout stays
  off** (P12.2d, `startModuleTrialAsOwner` and `readModulePlansForOrganization`
  in `usecases/module-subscriptions.ts`, routes `/api/org/:slug/module-plans`
  GET and `/module-plans/trials` POST, both `canManageModules`; the trial is
  the ORG_OWNER's alone, refused to an org admin with an `ORG_AUTHZ_DENIED`
  row). A trial is a `SANDBOX` `TRIAL_STARTED` event through the one writer,
  audited `by: 'organization-owner'` with the owner as actor, event id
  `owner-trial:<org>:<commandId>`: the same command replays its first answer
  (a double click included, which re-sends at the recorded time), and the
  same id for another offer is 409 `MODULE_TRIAL_COMMAND_REUSED`. The pure
  `moduleTrialRefusal` (`src/lib/billing/module-trial.ts`) asks in order: an
  Audit edition, self-hosted billing, every module of the offer granted to
  the organization (`readOrganizationGrantedModules`), and no subscription,
  of any state, on an offer sharing a module, so a module is tried ONCE
  whichever offer carried it (a CRM trial then Business is refused). A trial
  carries no seat count, and the plan-change brake pauses it.
  `MODULE_PAID_CHECKOUT_ACTIVE` (`src/lib/billing/module-checkout-brake.ts`)
  is `false` and the plans read reports `paidCheckout: 'OFF'`: no price, no
  provider and no Stripe mapping exists until the paid terms (U07) are
  approved.
- **The organization's modules page shows the plans and the switches, and
  decides nothing itself** (P12.3a, `/org/:slug/modules`, the Manage group's
  "Modules and plans", shown and served only with `canManageModules`; the
  page answers `OrgForbiddenPage` before it reads anything). It reads, on the
  server, `readModulePlansForOrganization` and `getOrgModuleSettings`, and
  renders three things from them: each offer's plan (status, trial and grace
  ends, the exit window, seats, a payment hold), each module's term (access
  and phase, as the gate reads it), and one switch per workspace and granted
  module (the U26 opt-out). "Start trial" is offered exactly where the read's
  `trialRefusal` is null and `canStartTrials` (an org owner) is true, and the
  refusal is shown by its code otherwise; the dialog keeps one command id per
  opening, so a retry replays the first answer (`owner-trial:<org>:<id>`).
  Switching a module off asks first (nothing is deleted; the records come
  back when it is on again), switching on saves at once, both through
  `PUT /api/org/:slug/modules`, and a refusal is shown in that workspace's
  row. Paid checkout reads as off (`paidCheckout: 'OFF'`) and self-hosted
  billing as every held module open in full; no price is shown. Between the
  plans and the switches sit the seats (P12.3a2): per granted module, the
  count its plans buy and each live seat with its holder or invitation.
  "Seat" is offered only while the module is held in full and a seat is
  free; its dialog lists `GET /api/org/:slug/module-seats/candidates`
  (`listModuleSeatCandidates`: each ACTIVE, non-confined member of a live
  workspace of the organization without a CLAIMED seat of the module, which
  is exactly whom `assignModuleSeat` takes, read by id because names are
  encrypted, and sorted in memory). Releasing asks first. After either act
  the page is read again, so every count is the server's. The org edition
  rule is an allowlist, so an Audit firm never reaches the page.
- **A new workspace keeps the modules its creator chose, decided in the
  creating transaction** (P12.3b, `createTenantUnderOrg`, body `modules`).
  The choice is the U26 opt-out written at birth, by the grant writer
  (`org-module-grants.ts`, whose three new verbs have `org-tenants.ts` as their
  one caller): `planNewWorkspaceModulesInTx` takes the organization's grant
  lock and reads its live grants and mode BEFORE the workspace row,
  `applyNewWorkspaceModulesInTx` writes an opt-out per unchosen module after
  it, and a module the organization does not hold refuses the whole creation
  (409 `MODULE_NOT_GRANTED_TO_ORGANIZATION`, nothing created). Absent keeps
  every granted module, as before; the choice only narrows, and a module
  granted later still reaches the workspace. Each opt-out is audited
  `ORG_MODULE_WORKSPACE_OPTED_OUT` with `atCreation: true`, after the commit.
  The response then carries `access`, the server's review of the result
  (`readModuleAccess` for the creator: FULL, READ_ONLY, NEEDS_SEAT, NOT_HELD
  or SWITCHED_OFF per granted module, the mode, the admins provisioned),
  null when it cannot be read; the form shows it, and "Open workspace" goes
  to the first module held in full in explicit mode (else the workspace's
  tasks, never the dashboard that mode refuses), otherwise to the framework
  or dashboard as before. In explicit mode the form offers no framework.
- **The owner's export, agents by module and CRM's first lead are screens
  over the server's own reads** (P12.3c). `admin/modules` shows a section
  per module whose export is open or whose window closed
  (`ModuleRecordsSection`, three explicit reads of
  `admin/module-exports/<M>`), and a download reads EVERY page of one kind
  before it saves a file (`collectModuleExport`): a refusal, a failed or
  misshapen page, a changed contract, a repeated cursor or
  `MODULE_EXPORT_MAX_PAGES` saves nothing, never part of a kind. The AI
  features page shows "Agents by module" (`readModuleAgentUsage`, route
  `admin/module-agent-usage`, `admin.view`, a Platform root): per module the
  workspace holds in full or read only, its agent tools in this build, the
  agents not retired granted one, the module tool calls of the last 30 days
  from the funnel's `MCP_TOOL_INVOKED` rows, and its MODULE proposals by
  status. Counts only, the grant read capped and `truncated` past it. It is
  the Platform's read of the agentic tables; module code still reads none.
  An empty CRM (no account, no open lead) offers its first lead or an import
  on the CRM home, as the person's keys allow; `crm/leads?new=1` opens the
  new-lead form for a `crm.leads_manage` holder and the parameter is cleared
  when it closes. ERP has no opening balances to offer until its ledger
  phase.
- **ERP's bank reconciliation** (P20, `erp-bank.prisma`, `src/lib/erp/bank-*.ts`,
  `usecases/erp/bank-*.ts`). Reading any of it takes `erp.bank_view`, held by a
  person and never by an API key; writing takes the books' own key beside it.
  A STATEMENT comes from a file through a mapping or from a read-only feed
  under a recorded consent, and its lines are never changed.
  `ErpBankMovement` is one real transaction, and `bank-identity.ts` is the one
  place that decides whether a line is a new one: only ONE origin (a mapping, a
  feed connection) tells two transactions apart; between origins, equal
  amounts within three days wait for a person and count nowhere until
  decided. Never let an order of arrival, or a bank id from another origin,
  settle it. A feed page, its cursor and its checkpoint commit together,
  conditional on the cursor and consent as they were read; a balance that does
  not follow is a GAP a person rolls back or accepts. A suggestion or a
  proposal posts nothing. Approval is a second person's (never the
  proposer's, `ERP_BANK_SELF_APPROVAL`) unless the workspace's
  `ErpBankApprovalSetting` says one person may do both (owner decision,
  2026-12-22: off by default, switched either way by an approver in person at
  `admin/erp/bank-match-approval`, naming the version read, audited). What one
  person decided says so for good (`decidedAlone`, `unmatchedAlone`, the
  reversal journal's `approvedAlone`), and triggers refuse those marks while
  the setting is off, and on any journal that is not a bank match's reversal.
  Never let another posting borrow it. Approval posts through
  `postErpSourceEvent` with its allocations in the same transaction; undoing
  is requested and approved the same way, by a linked reversal. An approval,
  an undo and a returned payment take the book's lock first, or cash leaves
  the books twice. The reconciliation is computed on every read, names each
  outstanding item, and is never RECONCILED while a line waits. The brakes are
  `src/lib/erp/bank-brake.ts` (feeds; suggestions and agent proposals, never a
  person matching by hand). FEEDS SHIP OFF (`ERP_BANK_FEEDS_ACTIVE = false`,
  owner decision, 2026-12-22: statement files only), and the screens show no
  feed until one exists. The only feed
  provider is synthetic: a real one is a new sub-processor with its notice
  window, added at the feed's resolver, and nothing here starts a payment
  (U12). A match says nothing about a fiscal receipt or a filing.
- **ERP's employment records** (P22, `prisma/schema/erp-hr.prisma`,
  `usecases/erp/hr/`, `src/lib/erp/hr/`, routes and pages under `erp/hr`). A
  person is the HR directory's `Employee`, which ERP reads and NEVER writes,
  nor any directory table: a termination opens shared-engine steps and starts
  no leaver action. Every usecase asks `assertErpHr`
  (`policy.ts`), a PERSON, never a key, agent or job. Nobody changes their OWN
  employment record (owner decision 2026-12-22): `own.ts` decides whose it is
  by the linked account or the directory's work address, every write asks it,
  and `can` offers nothing; asking for one's own leave stays. Steps are tasks
  of the audience `ERP_HR` (whoever holds `erp_hr.manage`), or
  `ERP_HR_RESTRICTED` for a restricted employment. Pay, the ЕГН, a register
  record's contents and any restricted employment take `erp.payroll_view`; a
  sickness's kind and document take `erp.medical_view` (both held per person,
  U20). A manager (`team_view`) sees only the dates their CURRENT reports are
  away, never the kind. No refusal, audit row, task title, cursor or count may
  say more: audit rows carry ids, step titles an employment number, and a
  cursor a place in the list. Reads of pay, of a statutory record and of
  restricted absence details are audited (`ERP_PAY_READ`,
  `ERP_STATUTORY_RECORD_READ`). Contract versions are written once; an
  AMENDMENT or CORRECTION adds one, and `lib/erp/hr/contracts.ts` alone
  decides which is in force on a day. Each HIRE, AMENDMENT and TERMINATION is
  an `ErpEmploymentEvent` with its НАП deadline; a filing is an
  `ErpEmploymentSubmission` kept as filed, and nothing is sent (U17): a person
  files at the portal under a live mandate and records the result. An
  employment is ACTIVE only with an accepted hire record and the employee's
  copy (usecase and trigger). Correcting terms the register already accepted
  sets the event's `correctBy`, the day a correcting record is owed
  (`syncCorrectionOwedInTx`); an amendment is withdrawn only once the contract
  says again what it said before. A planned shift is confirmed as worked by
  recording a WORKED one naming it (`plannedShiftId`, once per plan), and
  the person who confirmed it never approves it. Shifts, absences and the insert-only
  `ErpLeaveEntry` ledger feed `ErpTimeMonthApproval`: a month is approved only
  after its last day, by somebody shown every line, against the content hash
  they read, and reopened only by a recorded act whose next revision pays the
  difference. Somebody whose start has passed by the month's end and whose hire
  is not registered is named as a warning, outside the content hash; a
  restricted one only to `erp.payroll_view`, with no unnamed line. Take `lockTimeMonthsInTx` before `lockEmploymentInTx`, both
  FIRST in the transaction. Every update bumps `version` by exactly one
  (triggers). Kept 50 years (U21): a DSAR erasure RESTRICTS
  (`src/lib/modules/erp/erasure.ts`), one way, and drops the account link; the
  tenant purge keeps the ten tables. Their write-once triggers admit a re-wrap
  under a new master key as well as to the workspace's. The brakes are
  `src/lib/erp/hr/brakes.ts`.
- **ERP's issuer routing** (P14.3, `usecases/erp/routing.ts`, trigger
  `erp_routed_source_guard`). A source revision is bound once to the issuer in
  force on its day, and a settled binding is final with ONE exception: a held
  EXTERNAL_HANDOFF source a reviewer CONFIRMED takes its document's reference
  afterwards, once, naming the version read, and stays REVIEWED
  (`takesReferenceAfterReview`; a voided or native one never). It counts as
  issued outside for the second-approver rule either way.
  Issuing or voiding the invoice of a `CRM_INVOICE_REQUEST` appends ERP's own
  event in the same transaction, whose job (`erp-crm-request-answer`) hands CRM
  a copy in CRM's contract `crm-invoice-issued/1`; ERP never asks whether CRM
  is held.
- **ERP's payroll** (P23, `prisma/schema/erp-payroll.prisma`,
  `usecases/erp/hr/payroll/`, `src/lib/erp/payroll/`, routes and pages under
  `erp/hr/payroll`). Preparing takes `erp_hr.payroll_prepare`, approving
  `erp_hr.payroll_approve`, and every act `erp.payroll_view` beside it
  (`gate.ts`): a PERSON, never a key, agent or job. Rules are code, dated by
  the month the work was done in (`rulesets.ts`); a month outside them has no
  payroll, a changed rule is a new hash and needs a new review, and no
  accountant has reviewed any of them (U10). The engine is pure: integer
  cents, each line rounded once (the state insurance funds once TOGETHER for
  each side, `roundedTogether`, as the declaration states them), and anything
  it cannot work out safely is ISOLATED by a code, never guessed. A change to what it computes is a new
  engine version that the rule set of its months names (`payrollEngineOf`), and
  the older ones stay, so a 2026 run reproduces and its correction uses 2026's
  rules; the 2026 hashes are pinned in `rules-2027.test.ts`. From January 2027
  (P29, `docs/implementation-notes/2027-01-01-erp-payroll-2027.md`) a month also
  freezes what its people stated for tax reliefs: `ErpReliefStatement`, one
  writer (`reliefs.ts`), written once, its children and disability sealed and in
  no audit row or refusal. What a day off does to a statutory day is
  `src/lib/erp/tax-days.ts` alone: never move the 10th or the 25th until an
  accountant says so. The minimum insurable income of each activity and group
  (`insurance-floors.ts`, P32.2) is offered in the form and never filled by
  itself; a typed floor under it is refused when proposed, and at calculation
  from 2027 only, because 2026's approved profiles keep their results. A new
  budget act adds a table there as it adds a rule set here. A run freezes its
  inputs and its posting map when prepared; approval
  (never the preparer or submitter) rebuilds every input, compares every hash
  and refuses with codes only. Inputs, payslips, obligations and approved runs
  are written once: a mistake is corrected by a DELTA run, never by an edit,
  and a PAY_RUN journal is never reversed by hand. Salary instructions are
  CUMULATIVE per person and month (approved net less what already stands);
  the preparer and submitter withdraw none, whoever withdrew one does not
  write its replacement, and `notPayable` ones are never paid. P21 reads them
  through `readSalaryInstructionsForPayment` and nothing here pays, files or
  sends. No amount, account or name goes into an audit row, a refusal, a
  journal memo or a plain column; hashes over pay are KEYED; totals of a run
  that paid fewer than three people are withheld from shared reports. The start
  of a sickness on a payslip takes `erp.medical_view`. Locks:
  `lockTimeMonthsInTx`, then `lockPayrollInTx`, then rows, the ledger's last.
  Owner decisions 2026-12-22: people left out do not stop a run (the approver
  confirms the names); a run of one or two people posts after a warning; an
  approver may be on the payroll, and it is shown. Kept 50 years (U21). The
  brakes are `src/lib/erp/payroll/brakes.ts`; reading and verifying approved
  payslips never stops.
- **The Labour Code's limits on overtime and leave** (P32.3,
  `docs/implementation-notes/2027-01-02-erp-labour-limits.md`;
  `src/lib/erp/hr/{labour-limits,leave-years,overtime-book}.ts`). Overtime that
  was WORKED is recorded and paid whatever it passes (КТ чл. 149, 262): a limit
  of чл. 146, a missing case of чл. 144 or a protected person is a FINDING, and
  from `LABOUR_LIMITS_FROM` (January 2027) the month waits
  (`OVERTIME_NOT_ACKNOWLEDGED`) until a second person answers with a reason for
  exactly those findings (keyed hash; a change asks again). Never turn one into
  a refusal to record hours. The limits are the PERSON's in a book, across
  employments, and a month's approval asks about every approved month of its
  year too (`unansweredOvertimeInTx`): a change in January can pass a limit in an
  approved March. A reader without the payroll key is never told that the law,
  and not a statement, forbids somebody's overtime: that is their age. Statements (the case and order, the answer, the
  service before, the years of an opening balance, a postponement) are
  `ErpLabourRecord`, one sealed column, written once and numbered; which
  protected group somebody is in is never stored. Employers may have up to 300
  hours a year by an `ErpOvertimeAgreement` a second person approved; ending
  one is a new proposal of 150. Time months carry `OVERTIME_REST_DAY` and
  `OVERTIME_HOLIDAY`, and `payroll-engine/3` with `BG-2027-01-R2` pays them;
  `BG-2027-01` stays, unused, in `REPLACED_RULESETS` with its hash. Leave is
  used in the order it lapses (чл. 176а) in `leaveYears`, derived on reading:
  the ledger's entries are never rewritten, and what lapsed is not paid at the
  end. Reading the book of overtime goes on record, so no screen reads it
  unasked; its report is a person's to file, and nothing is sent.
- **ERP's invoices, bills and protocols of a VAT month**
  (`docs/implementation-notes/2026-12-31-erp-vat-month.md`). A sales document's
  lines are priced by the server from quantity, unit price and discount
  (`src/lib/erp/pricing.ts`, client-safe), never from a stated amount, and it is
  printed in the layout it was issued in (`artifactRevision`). Seller and buyer
  addresses come from the SAF-T profiles, and a missing one refuses the invoice
  BEFORE a number is used. The protocol under чл. 117 is `ErpSelfChargeProtocol`,
  one writer (`self-charge-protocols.ts`), one live per bill, voided and never
  deleted; both registers take its number from it. The one under чл. 116 ал. 4
  (`sales-cancellation.ts`) belongs to a VOIDED document alone, until 30 June
  2028, and changes no register or journal. A bill in another currency
  is approved only with its euro rate. A ruleset is a new version per year:
  changing `BG_VAT_RULESET_2026` or `_2027` changes its hash, and so asks for a
  new accountant's review.
  `SalesContent` is built in two places, `contentOf` and the reader in
  `renderErpSalesDocument`: a new printed member goes in both, and only when
  present, or stored documents read as altered. Goods and private persons
  abroad, cash and cards are refused by name before a number is used (P31,
  `docs/implementation-notes/2027-01-01-erp-sell-abroad-and-collect.md`), and
  an EU customer VIES does not confirm waits for named proof. Late interest
  (`src/lib/erp/late-interest.ts`) is information: never posted, never invoiced,
  never used for late tax, and a missing half-year rate gives no figure. A
  reminder is sent only with the `reviewHash` of the text a person read. НАП's
  bank accounts are never stored, and a tax payment is never proof of a filing.
- **ERP's fixed assets, month close and annual statements (P18)**
  (`src/app-layer/usecases/erp/{assets,close,statements}`, pure rules in
  `src/lib/erp/{assets,close,statements}`). Every write is a person's, takes the
  book's lock (`erp-book:<id>`, `lockTaxBook`) before it reads what it decides
  on, and four eyes are a refusal AND a CHECK.
  The one-person setting is P18's own (`close/approver.ts`,
  `ErpCloseApproverSetting`, per book, the workspace OWNER's alone, two people
  by default; P17's `tax-approver.ts` does not reach here). Every self-approval
  site asks `approvedAloneInTx` under the book's lock: `null` refuses, `true`
  marks the record `approvedAlone` for good. The CHECK is an equality with the
  mark, and `erp_close_one_person_guard` refuses the mark without the setting.
  - `closeErpFiscalPeriod` closes only an EMPTY month; any other goes through
    its `ErpCloseRun` (freeze by one person, lock by another), and
    `erp_fiscal_period_guard` refuses the rest for every writer. Widen
    `erp_period_needs_close_run` with every new kind of unposted document.
  - A checklist signature holds the `watermark` of the reading it was given
    on. A line that moved is STALE until a person signs again, even when the
    figures move back. A source is a reading in `close/sources/`; it agrees
    only with no blocker and every difference zero, and a source with no ERP
    subledger (stock, a bank account without statements) needs
    balances one person stated and another approved once its accounts hold
    anything; it is never assumed. A bank account with statements is read from
    them (`close/sources/bank.ts`): stating its balance is refused
    (`ERP_CLOSE_IMPORT_RECONCILED`), every transaction must be in the books by
    the month's last day, and a close names ledger accounts, never the bank's,
    whose view key it does not ask. A month the bank moved money in closes only
    through its run (`erp_period_holds_bank_items`, a function and trigger of
    their own: never fold them into `erp_period_needs_close_run`).
  - A reading may carry `warnings` (`withWarnings`): what somebody should know
    that holds nothing, such as a VIES statement not prepared
    (`erp/tax-standing.ts`) or a pay run that left somebody out. It is kept out
    of the watermark and of what a freeze hashes, so it moves no signature;
    the reading stored with a signature holds it.
  - A bill claimed straight in a later month explains its own month's VAT
    movement only through `claimedLaterMinor`
    (`src/lib/erp/vat/claimed-later.ts`): the claimed part, and only while the
    bill stands in the books for exactly its tax or its claim. Never explain a
    posting because an entry exists for it.
  - A month with any pay run in ERP that was not discarded is read from its
    runs (`sources/payroll.ts`), by accrual date, and takes no stated balance
    (409 `ERP_CLOSE_PAYROLL_IN_ERP`); a month with none keeps it, and waits
    with `PAYROLL_MISSING` while somebody was employed. Totals per liability
    only. One run of too few people (`paysTooFew`) withholds the whole month's
    amounts, because the rest could be subtracted: a signature, a freeze, a
    refusal and an audit row keep "matches" or "differs" for everybody, and
    only `revealPayrollReadingInTx` shows amounts, on screen, to a holder of
    `erp.payroll_view`, on record. An approved run without a posted journal
    holds its accrual month and every later one.
  - A refusal commits what it found: the lock stales lines, a depreciation
    batch is DISCARDED, a statement set INVALIDATED, and the 409 is thrown
    AFTER the transaction. Never throw inside it.
  - An asset, batch or closing entry posts through `postErpSourceEvent` in the
    ledger's own transaction and is stamped after. Approving again finishes a
    half-done one (`journalToFinishInTx`); never post under a new event id.
  - Charges are CUMULATIVE (due to date less charged), so a rerun is due
    nothing and a late asset catches up. Tax charges are stored, never posted;
    a rate above its cap is refused, never lowered.
  - A freeze stops no posting. A changed freeze or a reopening calls
    `invalidateStatementsInTx` for that year and EVERY later one: open sets go
    back, an approved set is kept and marked `correctionRequiredAt`. Approved
    statements and VAT packages are never edited; a correction is a revision.
  - A set is prepared from `inputHash` and read again at submit and approval;
    an unmapped balance or failed check blocks both. A signature and a
    publication package name the exact `contentHash`. A signature stores a
    reference and a SHA-256, never the signatory's name.
  - Only the latest closed month reopens, on another person's approval; the
    old run stays, REOPENED. P19 reads a frozen month through
    `readProvisionalCloseInTx`, never the live ledger.
  - `ASSET_TAX_RULESET`, the statement catalogue and the omission rules are
    NOT_REVIEWED, the publication facts TO_BE_CONFIRMED: only an accountant's
    recorded answer changes that. Nothing is sent to the Registry Agency;
    `ERP_PUBLICATION_ACTIVE` stops new packages, and `ERP_POSTING_ACTIVE` stops
    these journals with every other. No table has a DELETE for `app_user`.
- **ERP's tax and SAF-T filings (P19)** (`erp-filing.prisma`,
  `src/app-layer/usecases/erp/{filing,cit,saft}`, pure rules in
  `src/lib/erp/{filing,cit,saft}`). The annual corporate tax return and the
  SAF-T files. Every write is a person's and takes the book's lock first
  (`lockTaxBook`). Nothing is sent to НАП.
  - A PACKET is frozen once built and bound to hashes: `contentHash` over every
    file, `packetHash` over that, the sources, the rules' version and hash and
    the accepted warnings. Approval names the hash and every warning. The
    sources are read again at each step, at submit, approval, attempt and
    handoff; a change commits INVALIDATED and the 409 is thrown AFTER the
    transaction.
  - The frozen close (`readProvisionalCloseInTx`) is the only source of
    figures, classified from its own account lines, never the live ledger or
    chart. A packet needs it LOCKED.
  - An ATTEMPT is committed DISPATCHING before anything leaves. UNKNOWN is
    never repeated and blocks the filing until a person records, with
    evidence, what the official channel shows. A receipt is a number, never
    acceptance: ACCEPTED comes only from RECEIVED, on НАП's notice.
  - `ERP_FILING_DISPATCH_ACTIVE` is false and `approvedTransportFor` answers
    `null` for every service: U17 is open. `SAFT_VALIDATOR_STATUS` is
    UNRESOLVED: U11 is open. A SAF-T handoff, one of a tax form НАП has not
    published and an on-demand file without a stock source are refused by
    name. Never turn one of these to make a step pass.
  - Each НАП service has its own adapter (`adapters.ts`); proof of one channel
    is never proof of another. No signing key, PIN or portal password is ever
    asked for or stored, only hashes of what a person signed.
  - The SAF-T validator shares no code with the exporter. The published schema
    is pinned by SHA-256 and its bytes are never edited; the one repair is in
    memory, after the hash check. A finding stores a code and a place, never
    the text it found. VALID is not НАП's acceptance.
  - Whether a filing applies is an `ErpFilingScope`: the rules propose, one
    person states it with proof, another decides. No packet without one.
  - The one-person setting is `ErpFilingApproverSetting`, separate from P17's
    and P18's, the workspace OWNER's alone. Without it nobody approves what
    they prepared, submitted, built a step of or stated a fact for.
  - The rulesets are NOT_REVIEWED: approval, attempt and handoff need the
    LATEST review of the exact version and hash to be an approval. Changing a
    rule changes its hash, and so asks for a new review.
  - The calendar says `changedSinceFiled` of an accepted month and never that a
    correction is owed: a VAT return by the documents it names, a VIES statement
    by its rows, a SAF-T file by whether anything was posted in the month, or
    before it, after the file was prepared. Never compare an answered file by
    its source hash: one new name in the master records marks the whole year.
  - A correction is a new revision on a basis worked out again at every step.
    A WRITTEN_NOTICE packet gets no attempt. The purge keeps every table.
- **ERP's payments and cash** (P21, `erp-treasury.prisma`, `src/lib/erp/{payments,payment-file,payment-brake,cash-forecast}.ts`,
  `usecases/erp/{payment,cash}-*.ts`). Everything here takes `erp.treasury_view`,
  held by a person and never by an API key; salary names, accounts and single
  amounts also take `erp.payroll_view` (null when withheld, and never in an
  audit row). A payee, a spending limit, an amount to pay, a cash voucher and a
  batch are each decided by somebody who did not make them; whoever created,
  edited or submitted a batch neither approves nor releases it, while its
  APPROVER may release it (owner decision, 2026-12-22). A drawer count that
  matches the books needs nobody else, and one that is off needs a third person
  (owner decision, 2026-12-22). An approval covers the batch's content hash and
  carries a keyed seal; release reads the rows again and recomputes both,
  with each approver's standing, the limits and each payee's account against its
  keyed hash. Any edit is a new revision and voids the approvals. A batch is
  dispatched ONCE, recorded before anything is sent; an unanswered line is
  UNKNOWN, held by a person, keeps its reservation and is never sent again. Only
  a REJECTED or RETURNED line is paid again, by a new line in a new batch with
  new approvals, and the released bank file stops downloading then
  (`ERP_PAYMENT_FILE_OUT_OF_DATE`). An older notice never overrides a newer one,
  whoever recorded it, unless the line is UNKNOWN. A line is SETTLED only by an
  approved bank match (P20), in that match's transaction; a provider's "settled"
  is an acceptance. Filing and paying are apart: an accepted declaration creates,
  approves and releases nothing (`guide/NAP.md`). A cash box's ledger account
  takes only vouchers, counts, bank matches, openings and reviewed reversals
  (`ERP_CASH_BOX_ACCOUNT`, and a trigger), so do not let another posting reach
  it. The forecast is computed on every read and keeps balances, promised
  payments and expected ones apart. Every batch is a TEST one (CHECK), the only
  provider is synthetic, and `ERP_LIVE_PAYMENTS_ACTIVE` is false: a real bank or
  provider is a new sub-processor with its notice window (U12).
  `ERP_PAYMENT_RELEASE_ACTIVE` stops new releases and nothing else.
- **ERP's payroll declarations and benefits** (P24, `prisma/schema/erp-declarations.prisma`,
  `usecases/erp/hr/{declarations,benefits}/`, `src/lib/erp/{declarations,benefits}/`).
  НАП's declarations 1 and 6 and НОИ's annexes 9 and 10. Every act takes
  payroll's keys and `erp.payroll_view` (НОИ: `erp.medical_view`), a PERSON,
  and two people always: P17's to P19's one-person settings do not reach here.
  Nothing is sent. `ERP_DECLARATION_DISPATCH_ACTIVE` is false and no adapter
  names an address (U17). The official files a person uploads are the next
  bullet's.
  A receipt is a number, never an acceptance; acceptance comes from the kept
  protocol. An UNKNOWN attempt is never repeated; a person records what the
  portal shows. The planner (`plan.ts`) files only what the authority has not
  ACCEPTED: an accepted record or column keeps its first reference for good, a
  refused person is filed again alone, a decrease replaces the newest column in
  full. One cent between the records, declaration 6 and payroll's liabilities
  is a blocker. Stored content is re-hashed (keyed) before each approval,
  hand-off and answer. НОИ is its own channel: only the live mandate's signer
  reads a certificate, and nobody files or decides their own. A filing outcome
  never creates, approves or releases a payment, and a payment never settles a
  filing. A declared liability, and each payable salary instruction, becomes
  ONE `ErpPaymentObligation` by its source key (`ERP_DECLARATION_PAYMENTS_ACTIVE`
  stops new ones); `withdrawErpSalaryInstruction` refuses once one exists. An
  amount covering fewer than three people whose pay moved is payroll's, hidden
  without the key. An open `ErpDeclarationDispute` holds the month's filings
  and its releases. Locks: `lockTimeMonthsInTx`, `lockPayrollInTx`, then
  `lockErpBook`. The purge keeps every table (50 years, U21). The rules are not
  read by an accountant (U10).
- **The official files of payroll and benefits** (P32, `src/lib/erp/official/`,
  `usecases/erp/hr/official-files.ts`,
  `docs/implementation-notes/2027-01-02-erp-official-files.md`): declarations 1
  and 6, the employment register's record, the чл. 73 ал. 6 statement and НОИ's
  annexes 9 and 10. ERP writes the file, a person checks it in the authority's
  own program, signs and uploads it. Nothing is sent, and no certificate,
  password or КЕП is ever asked for.
  - **Never write or change an exporter from memory.** Each layout is pinned to
    the bytes of the authority's document (`pins.ts`), and a file is written
    only from a pinned one: the schema's own bytes, or the field table's digest.
    A new form is a newly downloaded document, a new pin and a new reading.
    Every file is checked against the published schema before it is kept.
  - `acceptedBy` is null for every layout: nobody has loaded a file into the
    authority's program yet, and the screens say so. Set it from that program's
    report, never because our own check passed.
  - A file is `ErpOfficialFile`: written once, sealed, with its SHA-256, found
    again by what it states (keyed hash). Never regenerate a filed one; once the
    authority answered, no other is written for it (`ERP_BENEFIT_ANSWERED`).
    Raise the writer's code when the same content gives other bytes. A
    rehearsal's file is named `TEST_…`.
  - A refusal names the FIELD and what is wrong, never the value. Names go in
    Cyrillic only; ERP transliterates nothing.
  - НОИ's file is the live mandate's signer's alone, to write, list and take
    away. What changes after НОИ accepted one (`ErpBenefitChange`, due three
    working days after the employer learned of it) is certified on section II of
    a certificate of its own; a correction of the paper itself is still CORRECT
    or DELETE. The end of the contract is believed only from the employment
    record. The log of papers names people with sickness papers, so each read of
    it goes on record.
  - The codes НОИ takes together (who asks, for which leave, which change) are
    `benefits/noi-codes.ts`, read from its published lists. Certificates made
    before P32 (`isPreparedAnew` false) carry no codes: discard and prepare
    again, never fill them in.
- **ERP's stock costing and Audit export (P26)** (`erp-costing.prisma`,
  `src/app-layer/usecases/erp/costing/`, pure rules in `src/lib/erp/costing/`;
  notes `docs/implementation-notes/2026-12-24-erp-stock-*.md`). A person starts
  the valuing (`run.ts`); every write takes the book's lock first.
  - A value entry is append-only and history is never re-costed. A late cost, a
    price difference or a count is a NEW entry, in the first open day when its
    own month is closed (`late`). Never move an earlier entry.
  - What cannot be valued is a HOLD, never a zero. A cost a person states is an
    `ErpCostAdjustment` another person approves.
  - A stock-cost journal is posted through `postErpSourceEvent`, a day at a
    time, and is never reversed by hand (`ERP_JOURNAL_KEPT_BY_STOCK`): stock is
    corrected in stock. A transfer between two companies' warehouses is refused.
  - The close reads live stock figures from the month of the first warehouse's
    opening day (`close/sources/inventory.ts`), and the trigger
    `erp_period_stock_costed` refuses a month with stock not valued or not
    posted, for every writer. It is P26's own: do not fold it into
    `erp_period_needs_close_run`.
  - The Audit export is `inflect-business.audit-evidence/1`
    (`docs/inflect-business/audit-evidence-format.md`): a manifest and five
    CSVs, pinned to an entry number, approved by a second person against the
    manifest's hash after the stored bytes are read back. A finished set never
    changes; an edit makes a new REVISION naming what changed, and a withdrawn
    one keeps its hash. `verifyStockExport` decides from the bytes alone.
    ERP never calls Audit and Audit never writes back: no import either way.
    It shares no code, key or record with SAF-T or the N-18 annex.
  - When a finishing commit's answer is lost, delete only files no record names
    (`exports-build.ts`), and nothing while that is unknown.
  - Values take `erp_accounting.view`, never a warehouse key.
    `ERP_STOCK_COSTING_ACTIVE` and `ERP_STOCK_EXPORT_ACTIVE`
    (`costing-brake.ts`) stop new work; released sets stay readable.
- **ERP's move from a former system (P27)** (`erp-cutover.prisma`,
  `src/app-layer/usecases/erp/cutover/`, pure rules in `src/lib/erp/cutover/`,
  runbook `docs/runbooks/erp-cutover.md`). In each AREA of a book (SALES,
  PAYMENTS, FILINGS, PAYROLL, STOCK) there is one writer: the former system, or
  ERP once a cutover made the area NATIVE and its first day has come.
  - Every act that issues, pays, files or approves pay asks
    `assertErpEffectsOpenInTx` after its own locks and its replay, and before it
    writes (stock movements ask it for the hold and the rehearsal only).
    Earlier, a done act is refused instead of answered; later, a freeze reads
    figures that still move. A new act of this kind asks it too.
  - That check shares the book's `erp-effects` lock; a freeze takes it ALONE,
    holding no other lock, and commits before it reads a figure. Never read the
    closing figures in the freeze's own transaction.
  - A workspace is marked a REHEARSAL before its first book and never unmarked.
    Its numbers start with `TEST`, its papers are watermarked, and SEND is
    refused. Real records never go into it.
  - A cutover has a set-up kind, fixed when it is planned (trigger). BY_HAND is
    the shorter checklist of a company that brings no records over and uploads
    its own files: SALES and FILINGS only, no former system, no CRM (usecase,
    CHECK and trigger). It leaves lines out and nothing else: the freeze, the
    signatures, the accountant's review of the rules and a second person's
    approval of each return are the full move's. Never move one of those into it.
  - A migration pack is frozen once signed (trigger): a mistake is a new pack,
    never an edited row. A row ends LOADED, HELD or SET_ASIDE, and a second
    person accepts once the records read back equal what was signed. Amounts in
    lev stay as signed beside the euro figure.
  - Signatures and certificates name the hash of what they saw. Any change to
    the figures or the checklist asks for new signatures; a parallel month's
    certificate is sealed with a keyed hash. A failed drill stays on record.
  - An area goes back only before its first live effect
    (`ERP_CUTOVER_LIVE_EFFECTS`); after it, correct forward. The issuer route
    follows the SALES area (`ERP_ROUTE_NEEDS_CUTOVER`, and a trigger).
  - After a restore an operator places ERP's HOLD (`scripts/erp-restore-hold.ts`)
    from a manifest; everything above answers `MODULE_DISPATCH_HELD` and what was
    on its way is UNKNOWN, never sent again. What the database lost is an
    `ErpLostEffect` a person settles with evidence. A lost invoice keeps its own
    number, and `ErpNumberFloor` keeps every later one above it. Only the owner
    releases, once all six checks pass. ERP's hold and CRM's are apart.
  - `erp.effect.unconfirmed` and `erp.authority.changed` open a task and nothing
    else: they never send, repeat or settle.
  - There is no brake of its own: the hold stops a workspace, a freeze stops an
    area, and the earlier phases' brakes still apply. A cutover turns on no
    bank, filing or payment channel (U08, U10, U11, U12, U17 stay open).
- **The company papers list is tasks and evidence, never a record type (P38)**
  (`lib/company-papers/`, `usecases/company-papers*.ts`, page `/company-papers`,
  the compliance product's: refused in EXPLICIT mode and in an audit firm). A
  round is a `Task` whose `createKey` is `company-paper:<paper>:<n>`, which no
  request can write. Finishing one opens the next in the same transaction
  (`reconcileTaskSource`), and a leaver's papers go to the longest-standing Owner
  in the transaction that ends the membership (`stopLeaverAccessInTx`); the daily
  `company-papers-sweep` finds what reached nobody and rings for what is late or
  has no task or date. Nothing it shows may read as the law being met
  (`tests/unit/company-papers/wording.test.ts`), and no lawyer has reviewed it.
  Evidence on such a task refuses a sick note or an ЕГН in its words, on every
  writer and on a linked record too (`assertPaperEvidenceNamesNobody`); the file
  itself is never read. Dates owed to an authority are not on it.
- **ERP's checks and deadlines (P30)** (`erp-checks.prisma`, `src/lib/erp/{checks,duties}`,
  `usecases/erp/{vat-checks,reference-rates,duties}.ts`). Both look-ups are on
  by the owner's decision of 2027-01-01 (U33); their brakes are constants
  (`checks/lookup-brake.ts`), and setting one back to `false` is the rollback.
  - An answer of VIES counts only when it is a plain yes or no about the number
    asked. Everything else is UNKNOWN, never INVALID, and no answer blocks or changes
    a document. Two VAT numbers leave, nothing else; the bank gets the same request
    whoever asks.
  - A document's check is read at its own moment from the checks, which never change.
    A rate is proposed with its day and taken by a person; the bill keeps its source.
  - A duty is done only on a recorded result, never on a closed task. Filing and
    paying are separate duties. Where a register of ERP has a line, it answers;
    where it has none, a person does.
  - A date whose text or moving rule nobody read whole says so (`doubts`). A new duty
    needs its text, address and grade.
  - Payroll's, medical and restricted records give everybody without the key the same
    answer for every month. `PRIVATE_DUTIES` follow the medical key in the list, the
    history, the record, the task and the audit row.
- **A Bulgarian year's end (P35)** (`erp-year-end.prisma`, `src/lib/erp/{activity-report,year-end}`,
  `src/lib/erp/cit/{expense-tax,profile,xml}`, `usecases/erp/year-end`, page
  `/erp/year-end`). It records the yearly count, the activity report's number, the
  owner's decision and the route of the published statements. It sends and posts
  nothing.
  - A corporate tax packet is blocked until the statistics' number stands.
    `activity-standing.ts` is its one reader; "no activity" in the year's facts is
    the one exception. Never take a number from anywhere else.
  - A worksheet is bound to the approved statements' hash. Taking them back closes
    an unfiled one (INVALIDATED) in the same transaction and marks a filed one to be
    corrected; the return then waits for the correction or a recorded reason.
  - НАП's layout is generated from its schema (`scripts/erp-cit-schema.ts`, pinned
    hash) and never edited by hand. A year with none of its own is a rehearsal
    file, refused at handoff. A new year is a new generated layout.
  - Personal numbers live encrypted in `ErpCitProfile`, are shown by four digits and
    are written into the file alone.
  - A tax regime of an asset (double rate for AI equipment, electric cars, the
    1,000 euro threshold) belongs to the day it was ACQUIRED, and a calculated month
    keeps the rule it was calculated under.
- **Change class**: the files that decide module access (edition rule, the
  files directly in `src/lib/modules/`, `app-layer/context.ts`,
  `lib/auth/guard.ts`, the `(app)` layout, the ownership map) are SIGNIFICANT,
  and `scripts/check-legacy-access-widening.mjs` fails a PR that widens a row
  of `legacy-access-baseline.tsv` without listing it under a "Legacy access
  changes" heading, or that adds or widens a module row admitting a workspace
  without the module (never declarable). A new profile column must be
  classified in its `PROFILE_MODULES` first.

See `docs/implementation-notes/2026-12-13-module-boundary-checks.md` and
`docs/implementation-notes/2026-12-13-module-admin-and-agent-engine.md`.
