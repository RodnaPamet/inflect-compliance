# The Islestone module: migration map

> **Status: living design** — the owner decided on 2026-12-17 that Islestone,
> the project-management product, becomes a module of this application, built
> on this codebase (owner decisions 798 to 802). It is built area by area: the
> table under "Feature areas" marks what is built, and an "As built" note
> records each part. "Current state (true today)" records what was true when the
> map was drawn: the decisions, Islestone as it stood, and the parts of this
> repository that decide how a module joins. "Roadmap (future direction)" is the plan: the
> platform changes, the module's foundations and every Islestone subsystem in
> order, then Islestone's retirement. The owner answered the map's thirty
> questions the same day, each on its recommendation (decisions 807 to 836,
> recorded at the end).

Islestone is a project-management product: one work-item table with many
views, planning, time, pages with real-time collaboration, a canvas, files,
checklists, automations, a public API and importers. It was ported in parts
from this repository and has built its Phases 1 to 5. This map moves it here
as a module beside GRC, Audit, CRM and ERP: one application, one database, one
identity and one worker, behind the deny-by-default module gate
([module-contracts.md](module-contracts.md), D3).

Read at: this repository's `origin/main` at `7739bc0` (release 3.562.0);
Islestone at `0c27390`, its 5.4b branch: `main` (`12bd8ec`, whose last
feature is 5.4a, `0106ef0`) plus the channel posts (`b91d035`) and the record
of decisions 790 to 797. Its two other working branches carry 5.5b (Jira) and
the imports performance follow-up. Every count below was measured at those
commits unless it says otherwise.

Owner decisions here are numbered in **Islestone's sequence** (798 onward),
because the owner took them in Islestone's conversation. This folder's own
decisions are `U…` and `D…`; a later change that applies one of 798 to 802
names both ("owner decision 799, reversing D11").

**The module's names.** The module's root is `pm` and its product name
"Islestone" (decision 807). Every name below that is spelled from the root (`pm_…`
permission domains, `pm-…` jobs, the `pm` Postgres schema, the `Pm…` Prisma
prefix, `PM` in the `GrantedModule` enum) follows that rule.

## Current state (true today)

### The owner's decisions (2026-12-17)

| No. | Question | Decision |
|---|---|---|
| 798 | How should Islestone use inflect's codebase from here on? | **Islestone becomes an inflect module**, built on inflect's codebase. The research put the saving at about 55 to 65 % of Phase 6 (agent platform), 40 to 50 % of Phase 8 (SSO, SCIM, billing, docs) and 10 to 15 % of Phase 7, against a move of about 50 to 80 pull requests with Islestone's roadmap frozen. |
| 799 | D11 says no module may add its own task or work-item model, and a guard test holds it. How does the module meet it? | **D11 is reversed.** In the owner's own words: "Decision D11 is reversed, right? Use current islestone task engine and keep it separate from inflect's." The module keeps Islestone's work-item engine as built (`WorkItem` and its projects, team workflow states, sub-items, relations, cycles, milestones, reviews, the transition record and everything around it). inflect's Platform `Task` is unchanged and keeps serving GRC, Audit, CRM and ERP. Neither engine adopts, merges with or extends the other. |
| 800 | Does islestone.cloud's production database hold real data that must move? | **No real data: start fresh.** Nothing is migrated. Islestone's deployment on the shared VM is retired once the module ships. |
| 801 | What happens to Islestone's own roadmap? | **Merge in-flight, then freeze.** Islestone's three pieces in flight merge in Islestone: Slack channel posts (5.4b), the Jira importer (5.5b) and the imports' performance follow-up (decisions 803 to 806). Then Islestone's roadmap freezes. Its remaining work (5.5c Linear, Phases 6 to 9) is built inside inflect, as the module. |
| 802 | How do the module's people and permissions fit inflect's roles? | **A module role layer.** Islestone's Owner, Admin, Member, Viewer and Guest stay, as roles within the module, beside the person's inflect role in the workspace. They are not mapped onto inflect's roles. |

Decisions 803 to 806 (the imports performance follow-up's index fix, statement
counts, latency scenarios and nightly suite) belong to Islestone's in-flight
work and change nothing here.

### Islestone as it stands

| Fact | Value at `0c27390` | Where |
|---|---|---|
| Prisma models / enums | 126 / 76, in 25 schema files (`base` and `enums` hold none) | `prisma/schema/*.prisma` |
| Migrations | 138 | `prisma/migrations/` |
| Route handlers / pages | 376 / 88 | `src/app/**/route.ts`, `page.tsx` |
| TypeScript under `src/` | 266,088 lines (the research counted 228k lines of tests besides) | |
| Permission domains / keys | 18 / 60 (`workspace`, `projects`, `work_items`, `views`, `cycles`, `intake`, `goals`, `time`, `workload`, `analytics`, `pages`, `checklists`, `automations`, `integrations`, `api_keys`, `agents`, `billing`, `admin`; the research summary said 21) | `src/lib/permissions.ts` |
| Roles | `OWNER ADMIN MEMBER VIEWER GUEST`; GUEST holds no key until 8.4 | `src/lib/roles.ts`, `prisma/schema/enums.prisma` |
| Background jobs | 59 job names | `src/app-layer/jobs/types.ts` |
| Copy | 5,793 English strings, English only | `messages/en.json` |
| Guards | 146 files | `tests/guards/` |
| Database | PostgreSQL 17 with pgvector 0.8.7 and the bgOffice Bulgarian Hunspell dictionary, the `islestone_bg_en` text-search configuration; extensions `pg_trgm`, `btree_gin`, `btree_gist`; roles `app_user` and `app_search_definer` | `deploy/postgres/Dockerfile`, `deploy/postgres/dictionary.json`, `src/lib/search/configuration.ts` |
| Services | app, worker, `collab` (Hocuspocus 4.9.0 from the worker image), PostgreSQL, PgBouncer, Redis 7.4 (`noeviction`), ClamAV 1.4.7 by digest | `deploy/docker-compose.prod.yml`, `scripts/collab.ts`, `src/collab/server.ts` |
| Where it runs | the Compose project `islestone` on the shared GCP VM `agrent`, at `islestone.cloud`, behind Agrent's Caddy through `deploy/caddy/islestone.caddy` | `docs/deployment.md` |
| Dependencies | 158, every one an exact version (`.npmrc` `save-exact`) | `package.json` |
| Licence gate | an allowlist with ADR-backed exemptions (tldraw's five) | `scripts/licence-gate.mjs`, `scripts/licence-exemptions.json` |
| Provenance | 2,047 table rows, most for files copied from this repository | `PROVENANCE.md`, `NOTICE` |

Its routes outside the workspace tree are the sign-in and invitation paths,
`/api/v1/*` (the public API, the workspace taken from the key), the public
intake form (`/f/[publicId]`, `/api/intake/forms/[publicId]`,
`/api/intake/confirm`), the inbound email webhook
(`/api/intake/email/resend`), Slack's four callbacks (`/api/chat/slack/*`),
the calendar and Slack OAuth callbacks (`/api/integrations/…`) and the health
and telemetry beacons.

### This repository's side

What decides how a module joins, as it stands:

- **The module set is closed, and since pull request P2 it holds PM.**
  `GRANTED_MODULE_ROOTS = { crm: 'CRM', erp: 'ERP', pm: 'PM' }`
  (`src/lib/modules/gate.ts`) and the `GrantedModule` enum (`CRM ERP PM`,
  `prisma/schema/enums.prisma`) are the list; one release flag per module
  (`MODULE_PREVIEW_CRM_TENANTS`, `_ERP_`, `_PM_` in `src/env.ts`, read only by
  `src/lib/modules/tenant-modules.ts`); `PATH_MODULES` in
  `eslint-rules/module-boundaries.js`; `MODULE_ROW_READ_KEYS`,
  `GRANTED_MODULE_MANIFESTS` and `MODULE_ORDER`
  (`src/lib/modules/registry.ts`); and `modules` / `reservedRoots` in
  [ownership-map.json](ownership-map.json). The helper types in
  `tests/helpers/module-boundaries.ts`, the two grant routes' `MODULE_VALUES`
  and the held-module flags (`HeldModuleFlags`, `heldModuleFlagsOf`) derive
  from the gate's list. Since P3 the grant and the workspace opt-out take PM
  as they take CRM and ERP (`MODULES_NOT_OFFERED_YET` is empty), an
  audit-edition organization is refused it, and since decision 862 it is
  granted beside CRM, ERP or both.
- **D11 holds today.** `tests/guardrails/module-task-engine.test.ts` refuses
  any model outside `tasks.prisma` whose name says task or work item, or that
  has both a due date and an assignee, and any enum outside the engine whose
  name says task; it refuses a foreign key from a module model into a task
  table and module code touching a task table. `tests/unit/task-repository-seam.test.ts`
  refuses an export named `WorkItemRepository` in
  `src/app-layer/repositories/` (top level only: it reads that directory with
  `readdirSync`, not recursively).
- **The Task engine's physical names say WorkItem.** `TaskType`,
  `TaskSeverity`, `TaskPriority`, `TaskStatus` and `TaskSource` carry
  `@@map("WorkItemType")`, `("WorkItemSeverity")`, `("WorkItemPriority")`,
  `("WorkItemStatus")` and `("WorkItemSource")`, so those are Postgres type
  names in `public`.
- **A module's keys follow the module.** A permission domain named for a
  module root (`crm`, `crm_…`) is switched off where the workspace does not
  hold the module (`moduleOfPermissionDomain`, `withHeldModules` in
  `src/lib/permissions.ts`), applied by `resolveTenantContext`
  (`src/lib/tenant-context.ts`), the API-key context
  (`src/lib/auth/api-key-auth.ts`), the job contexts
  (`src/app-layer/context-system.ts`) and the automation actor
  (`src/app-layer/automation/action-executor.ts`).
- **Roles are inflect's.** `OWNER ADMIN EDITOR READER AUDITOR AI_ADMIN
  EXTERNAL_AUDITOR CLIENT`; CRM's keys sit in those roles' sets
  (`getPermissionsForRole`).
- **A module's settings live in the admin console** (D12, U24), at
  `admin/<root>…`, and `tests/guardrails/module-admin-console.test.ts` refuses
  a `settings`, `admin`, `configuration`, `config`, `preferences` or `setup`
  segment under a module root. The edge admits `admin/**` by the membership's
  built-in role (`checkAdminAccess` in `src/lib/auth/guard.ts`).
- **Models belong to the module of their schema file**
  ([ownership-map.json](ownership-map.json) `schemaFiles`).
  `agentic.prisma`, `knowledge.prisma` and `comments.prisma` are GRC's;
  `automation.prisma`, `auth.prisma`, `audit-trail.prisma`, `tasks.prisma`
  and `modules.prisma` are PLATFORM's.
- **Every database check assumes one Postgres schema.** Twelve files under
  `tests/`, `src/` and `scripts/` filter on `schemaname = 'public'` or
  `table_schema = 'public'`, among them `tests/guardrails/rls-coverage.test.ts`
  and the tenant purge (`src/app-layer/usecases/tenant-purge.ts`, which finds
  every tenant table in `public` only).
- **Bulgarian copy is required.** `messages/bg.json` holds every key of
  `messages/en.json` (21,091 strings), and
  `tests/guards/bg-messages-translated.test.ts` refuses an untranslated value.
- **Infrastructure.** PostgreSQL 16 (alpine) with pgvector 0.8.7
  (`ghcr.io/rodnapamet/postgres-pgvector:16-alpine`, `deploy/postgres/Dockerfile`),
  `pg_trgm` and `vector`; Redis 7 with `noeviction` and 256 MB; ClamAV
  `clamav/clamav:1.4` (a tag, not a digest); its own VM
  (`inflect-compliance`) and its own Caddy (`deploy/caddy/Caddyfile`, host
  `app.inflect.bg`); `ioredis` ^6.1.1; tldraw ^3.15.6 already in use by the
  process canvas; no Hocuspocus, Yjs, SVAR Gantt or tus. 159 of 170
  dependencies are declared as ranges. The licence check is
  `license-checker` with a denylist (`npm run license:check`). There is no
  `PROVENANCE.md`.

### The 38 shared names

Islestone's and this repository's schemas share 38 model and enum names (the
research summary said 39; this is the measured list):

- **Platform concepts the module drops for inflect's** (26): `Account`,
  `AuditLog`, `AuditOutbox`, `AuditOutboxStatus`, `EmailOutboxStatus`,
  `MembershipStatus`, `MfaPolicy`, `MfaType`, `OrgAuditAction`,
  `OrgAuditLog`, `OrgInvite`, `OrgMembership`, `OrgRole`, `Organization`,
  `PasswordResetToken`, `Role`, `Tenant`, `TenantApiKey`, `TenantCustomRole`,
  `TenantInvite`, `TenantMembership`, `TenantSecuritySettings`, `User`,
  `UserMfaEnrollment`, `UserSession`, `VerificationToken`.
- **Names the module keeps a thing of its own for** (2): `Comment` (an
  item's and a page's comments) and `InitiativeStatus` (Islestone's
  initiatives; this repository's is a security programme's).
- **The automation family, decided by decision 811** (5): `AutomationRule`,
  `AutomationExecution`, `AutomationActionType`, `AutomationExecutionStatus`,
  `AutomationRuleStatus`.
- **The notification family, decided by decision 812** (5): `Notification`,
  `NotificationType`, `NotificationOutbox`, `EmailNotificationType`,
  `TenantNotificationSettings`.

Four SQL functions share names too (`audit_log_immutable_guard`,
`check_not_last_org_owner`, `check_not_last_owner`,
`org_audit_log_immutable_guard`); all four are Platform's and go with the
Platform tables. Two names collide **physically** though not in Prisma: the
Task engine's `@@map("WorkItemType")` and `@@map("WorkItemPriority")` are
Postgres types in `public`, and Islestone has a table `WorkItemType` (whose
row type is a type of the same name) and an enum `WorkItemPriority`.

## 1. The decisions, and what each changes here

### 799: D11 reversed

**What D11 said.** One task engine spans every module; no module adds its
own task, to-do, follow-up, checklist-item or approval-step model; a
module's work attaches to `Task` through `TaskLink`; one list across every
module.

**What the reversal does.**

- D11 stops being a rule over every module. The module keeps Islestone's
  engine whole: `WorkItem`, `Project`, `Team`, `WorkflowState`,
  `WorkItemType`, sub-items, `WorkItemRelation`, `Cycle`, `Milestone`, the
  review rounds, `WorkItemTransition`, templates, repeats, waiting on, field
  sets, questions and everything Phases 3 to 5 built on them.
- The two engines are separate by rule, held in code:
  - module code never reads or writes `Task`, `TaskLink`, `TaskComment`,
    `TaskWatcher`, `TaskKeySequence` or `TaskReminder`, and never calls the
    task usecases (`PLATFORM_APP_LAYER`'s task entries are refused to the
    module, below);
  - Platform, GRC, Audit, CRM and ERP code never reads or writes a module
    table (the data-access guard already holds this for module models);
  - `Task.sourceModule` never names the module (a CHECK, below), and no
    `TaskLinkEntityType` names a module record;
  - the module's work items, reminders and lists are its own; a person who
    holds the module and CRM sees two lists, inflect's Tasks and the module's
    My Work. That is the consequence of 799, stated so nobody "fixes" it.
- D11's other machinery stays for the engine it governs: `module_visibility`
  over the task tables, `keepRowsOfHeldModules`, the task-engine reads that
  name the module, reminders that pause.

**What the reversal does not license.**

- Merging the engines, or adopting one in the other. Both are decided.
- CRM or ERP leaving `Task`. Their built work (CRM follow-ups, P05) and their
  planned work (the period-close checklist P18, payment approvals P21,
  employment steps P22, stock counts P25, the cutover checklist P27) stays on
  `Task` as their own design, until a decision of their own says otherwise
  (decision 809: the guard keeps holding them to it, the module exempt by name).
- A third engine without its own recorded decision: the guardrail's exemption
  names the module and the decision, not "any module".
- Any change to the Task engine's vocabulary (`Task`, never `WorkItem`, in
  Platform code) or to its `@@map` pins.

**What changed in the repository** (pull request P1, built; the eight task entries
and `vector/`, a Platform subdirectory of the repositories layer, as found):

- [module-contracts.md](module-contracts.md) D11 is rewritten: the Task
  engine spans GRC, Audit, CRM and ERP; the Islestone module owns a separate
  work-item engine by owner decision 799; the two never link except through a
  versioned contract (D8, decision 810).
- `tests/guardrails/module-task-engine.test.ts`: a `SEPARATE_WORK_ENGINES`
  map (`{ PM: 'owner decision 799 …' }`) exempts that module's schema files
  from the look-alike rule (its rule 2); every other schema file stays held.
  Its rule 3 is unchanged for the module, which holds no key into a task
  table and gains none. Its fixtures add "a `pm-…` schema file may
  declare `WorkItem`" and "a `crm` schema file still may not". Rule 4 ("every
  module may import the task usecases") becomes "every module but a separate
  engine's", and a new case proves a module file under `pm` that imports
  `src/app-layer/usecases/task` or touches a task table fails.
- `eslint-rules/module-boundaries.js`: `PLATFORM_APP_LAYER`'s task entries
  (`usecases/task`, `task-checklist`, `task-module`, `task-reminders`,
  `repositories/TaskRepository`, `policies/task.policies`,
  `domain/task-status`, `schemas/task-checklist.schemas`) carry an
  `exceptFor: ['PM']`.
- `tests/unit/task-repository-seam.test.ts`: its population is stated, not
  accidental. It reads the top level of `src/app-layer/repositories/`, where
  the Task engine's repository lives; the module's repositories live in
  `src/app-layer/repositories/pm/` and are read by a second case that holds
  them to the opposite rule (a `WorkItemRepository` there is the module's own
  class, never the same object as `TaskRepository` or any export of the top
  level). Without that, the module's repository directory would escape the
  check by the accident of `readdirSync` not recursing.
- This repository's `CLAUDE.md` "Task subsystem is named `Task`, never
  `WorkItem`" is scoped to the Platform task engine, with a sentence naming
  the module's engine and decision 799.

### 798: a module, on this codebase

- **D8** (modules share only Platform services and versioned contracts)
  stands. The module adds four gaps the Platform must close before the module
  can use a service: a member-removal hook, the tenant purge and erasure across
  Postgres schemas, notifications (decision 812), and the agent engine's
  models' ownership (decision 831). Each is a pull request below.
- **D2** (policy mode): an organization that holds only the module is
  `EXPLICIT`; its Platform surfaces include inflect's tasks list, which would
  sit beside the module's My Work (decision 821). A legacy Compliance
  organization holds the module by grant, as it may hold CRM.
- **D3** (deny before the Compliance fallback) applies unchanged once `pm` is a
  root: every path under `/t/<slug>/pm` and `/api/t/<slug>/pm` needs the grant.
- **D4** (switcher and isolated navigation): the module's rail replaces the
  product's sections inside `/pm`. Islestone's sidebar has groups and
  per-person entries (`src/components/layout/nav-config.ts`), which
  `ModuleNavItem` (`href`, `labelKey`) cannot say; the manifest type grows a
  section heading and a key per entry (pull request F1).
- **D12** (one admin console): see decision 822. Islestone's Settings pages
  are opened by module roles that inflect's edge does not know.
- **D13** (one agentic engine): the module adds its agent tools by declaration
  (`src/lib/modules/pm/agent-tools.ts`). Today only read tools are offered to a
  module (`MODULE_READ_TOOLS`); Islestone's 6.2 needs propose tools, and its
  6.3 delegates need a key from module rows to an agent run, which
  `module-schema-relations` refuses while `agentic.prisma` is GRC's (question
  831).
- **D14** (module, organization, workspace): a fourth grantable module; the
  grant and opt-out commands accept `PM` in deploy 2 of the module set.
- **D16** (background work follows the module): Islestone's 59 jobs become
  `pm-…` jobs (the Platform ones drop), declared in the manifest and admitted
  by `readModuleJobAdmission`. Islestone's own automation outbox is decided by
  decision 811.
- **U16** (combinations): rows for the module are decisions 836 and 862.
- **U19** (no staging, flags in production on internal workspaces): the
  module runs behind `MODULE_PREVIEW_PM_TENANTS` and its organization's grant,
  and every external effect (public forms, inbound email, calendar sync,
  Slack, webhooks, imports from a provider) stays behind its own switch, off in
  production, as each already is in Islestone.
- **The ownership map** gains the module, its reserved root, its schema files
  and its jobs; [ownership-map.md](ownership-map.md) describes it.

### 800: start fresh

- No data moves, so no Islestone migration is replayed here. Each feature
  pull request writes the module's tables as they stand at Islestone's freeze,
  in new migrations of this repository: the constraints, triggers, SECURITY
  DEFINER functions and partial indexes Islestone's 138 migrations accumulated
  arrive in their final form.
- Islestone's encryption literals (its HKDF info and salt, HMAC domain and
  development fallback) are not carried: the module's ciphertexts are written
  under this repository's keys from the first row. Nothing needs the old ones.
- Islestone's own users, workspaces, sessions, keys and audit chains are not
  carried.

### 801: in-flight merges, then the freeze

- 5.4b (Slack channel posts), 5.5b (Jira) and the imports' performance
  follow-up merge in Islestone. Their code is then ported with the rest
  (5.4 in pull request A38, 5.5 in A39).
- After the freeze, Islestone's `main` takes only what the move itself needs:
  nothing else is built there. 5.5c (Linear) and Phases 6 to 9 are built in
  this repository, as the module (A40 and "Islestone's remaining phases"
  below).

### 802: a module role layer

The mechanism is section 5. What it changes here: a Platform table and one
step in permission resolution, the PermissionSet type gains the module's
domains, custom roles never carry them, the members page gains a module-role
column, and `admin/**` admits a module's admin section by the module's key
rather than by inflect's built-in role (decision 822).

## 2. The module's identity

| Thing | Value (decision 807) | Rule it follows |
|---|---|---|
| Product name | Islestone | The switcher's label (`modules.pm` in `messages/en.json` and `bg.json`) |
| Root (path segment) | `pm`: `/t/<slug>/pm/…`, `/api/t/<slug>/pm/…`, `/org/<slug>/pm` | `GRANTED_MODULE_ROOTS`; a segment `pm` or `pm-…` anywhere in a file path makes the file module code (`modulesOfPath`) |
| Module id | `PM` in `GrantedModule` | `GRANTED_MODULE_ROOTS` value, `ModuleId` |
| Permission domains | `pm`, `pm_<area>` | `moduleOfPermissionDomain`: root, or root and an underscore |
| Job names | `pm-<name>` | `moduleOfJobName`; the `ModuleOutboxEvent` CHECK `"jobName" LIKE lower("module"::text) || '-%'` |
| Postgres schema | `pm` | Decision 808 |
| Prisma names | Islestone's own names, except a name this repository already holds in Prisma, which takes the `Pm` prefix (`PmComment`) | Section 4 |
| Schema files | `prisma/schema/pm-<area>.prisma` | `module-route-placement`: a schema file is a module's exactly when its name says so |
| Release flag | `MODULE_PREVIEW_PM_TENANTS` | U19, D14 |
| Code | `src/lib/modules/pm/`, `src/app-layer/{usecases,repositories,policies,domain}/pm/`, `src/components/pm/`, `src/app/t/[tenantSlug]/(app)/pm/`, `src/app/api/t/[tenantSlug]/pm/` | The path rule; route-local code stays route-private |
| Copy | `pm.*` in both catalogues | `bg-messages-translated` |

**Why not `work`.** A segment `work` or `work-…` already names 16 files
(`src/lib/mcp/tools/work-tools.ts`, the Agent 365 `work-iq-*` files, the
`work-overdue` alerts), which the path rule would turn into module code. `pm`,
`islestone` and `projects` each match no file today. `projects` would read
`/t/acme/projects/projects/ABC` for Islestone's own projects page.

### Joining the closed module set

Every hard-coded place, in the two deploys the enum rule needs. A Prisma
client meeting a `GrantedModule` value it was not generated with fails the
whole read, so the value ships with readers first and writers in the next
deploy (D11's own rule, which outlives D11).

**Deploy 1 (pull request P2, built): the value and every reader.**

1. `prisma/schema/enums.prisma`: `GrantedModule` gains `PM`, in a migration
   of its own (`ALTER TYPE … ADD VALUE`), declared last.
2. `src/lib/modules/gate.ts`: `GRANTED_MODULE_ROOTS` gains `pm: 'PM'`;
   `HeldModuleFlags` gains `pm?`; `MODULE_ROW_READ_KEYS` gains `PM: []`
   (no task row is ever the module's: below).
3. `src/lib/modules/registry.ts`: `PM_MANIFEST` (an empty manifest: no page,
   route or job yet), `MODULE_ORDER` gains `PM` after `ERP`.
4. `eslint-rules/module-boundaries.js`: `PATH_MODULES` gains `PM`;
   `tests/helpers/module-boundaries.ts`'s three types derive from the list
   rather than spelling `'CRM' | 'ERP'`.
5. The grant routes' `MODULE_VALUES` derive from `GRANTED_MODULES`, and the
   usecase refused `PM` until deploy 2 (`MODULE_NOT_OFFERED_YET`; P3 emptied
   the list).
6. `src/lib/tenant-context-provider.tsx` and
   `src/lib/server/module-grants.server.ts`: the flags are built from
   `GRANTED_MODULE_ROOTS` rather than two literals.
7. `src/lib/modules/tenant-modules.ts` and `src/env.ts`:
   `MODULE_PREVIEW_PM_TENANTS` declared, unset (names nobody).
8. [ownership-map.json](ownership-map.json): `modules` gains `PM`,
   `reservedRoots` gains `pm`; the legacy access baseline proves every legacy
   profile is refused every method under `pm`.
9. `messages/en.json` and `bg.json`: `modules.names.PM` ("Islestone"; the
   module's own namespace `modules.pm` arrives with its first page, F1).
10. `Task.sourceModule` and `TaskReminder.sourceModule`: a CHECK
    `"sourceModule" IS DISTINCT FROM 'PM'` on each (799: the module never
    writes a task or a task reminder).

After deploy 1 the next module is one edit in `gate.ts`, one enum value and
one flag: the literals in steps 4 to 6 are gone.

As built, beside those steps: an empty `PM_MANIFEST` and `PM_AGENT_TOOLS`
(`src/lib/modules/pm/`), whose tests hold a module with no page to no
organization page either; the switchers' PM glyph; the legacy access
baseline's four `pm` probe rows and a "PM only" explicit profile, the probes'
owner read from `reservedRoots` while nothing lives under the root; and no
`page:pm` or `api:pm` route entry in the map until F1 put something there (it
did: see "As built (F1)").

**Deploy 2 (pull request P3): writers.** The grant command and the
workspace opt-out accept `PM` for a Compliance organization (an audit-edition
one stays refused, D14, decision 836).

As built (P3): `MODULES_NOT_OFFERED_YET` is empty and kept for the next module
that ships readers first. Decision 836's third row, that
PM stands beside neither CRM nor ERP, was a refusal of the grant until decision
862 took it out. The grant's reads and its write share one transaction under a
per-organization advisory lock (`org-module-grant:<organizationId>`), so two
grants of one module at once make one row. The audit-edition refusal names the
module it refuses. Tests: `tests/unit/org-module-grants-pm.test.ts` and the PM
block of `tests/integration/org-module-grants.test.ts` (the round trip through
the route, a workspace's switch, the module beside CRM and ERP, the lock held
by another grant, and the audit edition).

## 3. Every Islestone subsystem

Disposition: **Port** (module-owned), **Replace** (inflect's Platform service;
the gap it must close is named), **Merge** (how is said), **Drop**.

### Foundation (Islestone Phase 1)

| Subsystem | Islestone | Disposition |
|---|---|---|
| Tenancy | `Tenant`, `TenantMembership`, `Organization`, `OrgMembership`, workspace picker | **Replace.** The module's rows key on `public."Tenant"(id)` and `public."TenantMembership"(tenantId, userId)`. |
| Authentication | NextAuth 4.24.15 through one seam, credentials, Google, Microsoft, MFA per workspace, password flows, public sign-up behind `AUTH_PUBLIC_SIGNUP` | **Replace.** Same library and version; inflect adds SSO, SCIM, Entra and its own MFA rules. Islestone's `hasAsciiLookalike` (`src/lib/email-lookalike.ts`, decision 252: an address holding a character that case-folds into ASCII is refused before it is hashed) has no counterpart here: the module's own address entry points (intake, comment by email, imports' person matching) keep it, and whether this repository's sign-in, invitation and reset paths need it is reported to the Platform as a finding, not decided here. |
| Roles and permissions | Five roles, 18 domains, custom roles with `grantsJson` | **Merge, by 802.** Section 5. Platform domains (`admin.members`, `sso`, `scim`, `tenant_lifecycle`, `owner_management`, `api_keys`, `billing`, `agents`) are inflect's; the rest become `pm_…` domains under the module role layer. |
| Audit | Hash-chained `AuditLog` through `logEvent`, outbox drain, chain verifier | **Replace.** Same design (Islestone ported it). The module's actions (`WORK_ITEM_*`, `PAGE_*`, …) join `src/lib/audit/event-schema.ts`; the module's person columns are classified for `audit-person-columns-classified` (an audit row names a person by id only, #5950). |
| Encryption | Per-workspace DEKs, the field manifest, PII extension, rotations | **Replace.** The module's encrypted fields go in `src/lib/security/encrypted-fields.ts`; its write-once triggers admit the rotation sweeps' re-wrap, as Islestone's already do. |
| RLS helpers | `runInTenantContext`, `runWithoutRls({ reason })`, `RlsBypassReason` | **Replace.** Same names here. Each module table gets `tenant_isolation`, `tenant_isolation_insert`, `superuser_bypass`, FORCE and the `module_visibility` RESTRICTIVE policy CRM's tables carry. Islestone's bypass reasons (`public-intake-resolve`, `webhook-ingest`, `file-removal-orphans`, …) join this repository's list. |
| Security perimeter | CSP with nonce, rate-limit tiers, sanitisation, secret detection, `safeFetch` | **Replace.** The module's rich-text document sanitiser (`sanitizeRichTextDocument` and the item-text node set) is a module extension of `src/lib/security/sanitize.ts`; its `connect-src` origin for the collaboration server is added to `src/lib/security/csp.ts`; its per-member upload tiers become presets in `src/lib/security/rate-limit.ts`. |
| Jobs and the worker | BullMQ queue, worker, scheduler, executor registry, system user `sys_<tenantId>` | **Replace.** One worker. The module declares its jobs in `src/lib/modules/pm/jobs.ts` (the executor registry's seam); `health-check`, `notification-outbox-flush`, `audit-outbox-flush`, `key-rotation` and `tenant-dek-rotation` drop for inflect's. |
| Observability | Logger, OTel, metrics, Sentry, shutdown stages | **Replace.** The module's metrics go in the metric owners here (one owner per name). The collaboration server's shutdown is its own process's. |
| Application shell | Sidebar, top chrome, palette, theme, page shells | **Replace.** inflect's `AppShell`, palette and theme; the module's rail from its manifest; the palette's module search through the manifest's `search` provider. |
| Shared UI | `packages/ui` mirror of `@inflect/ui`, part-B mirror under `src/components/ui` and `src/lib/hooks` | **Drop the mirrors.** The originals are here. Islestone-owned UI (board, timeline, calendar grid, workload grid, editor, canvas) ports to `src/components/pm/`. |
| Delivery | Dockerfile, release workflow, `deploy/`, backups | **Drop.** inflect's images, release, VM and backups. The `collab` service is added to inflect's compose (A25). |
| i18n | English only | **Merge.** inflect's next-intl with Bulgarian; decision 827. |

### Phase 2: the work core

| Subsystem | Disposition |
|---|---|
| Teams, workflow states, projects, keys, types, work items, sub-items, relations, labels, watchers, links (2.1–2.2) | **Port.** The engine of decision 799. `Comment` becomes `PmComment`. The write queues (`write-queue.ts`), the graph lock, id-order locking, versioned writes and the purge and rebalance jobs come with it. |
| List, board, detail, My Work (2.3) | **Port**, on `@inflect/ui` directly. |
| Settings (decision 55) | **Port**, placed by decision 822. |
| Custom fields, saved views (2.4) | **Port.** |
| Cycles, transitions record, burn-up, rollover; milestones; templates; repeats (2.5) | **Port.** `WorkItemTransition` stays written only by its trigger. |
| Intake: internal forms, public forms, inbound email through Resend (2.6) | **Port.** Public paths placed by decision 823; public forms and inbound email stay off in production. Resend joins `docs/sub-processors.md`. |
| Waiting on, field sets, questions (2.4b) | **Port.** |
| Search over titles, contents, pages and file names; the Bulgarian configuration (2.7b, 2.7f, 4.1f, 4.4b–c) | **Port.** Module-owned SECURITY DEFINER functions owned by `app_search_definer`, in the `pm` schema; the dictionary in inflect's Postgres image (P7). This repository's `/api/t/<slug>/search` is GRC's fan-out (`src/app-layer/usecases/search.ts`), so the module's search routes stay under `pm` and the palette reaches them through the manifest's `search` provider. |
| Inbox, preferences, digest, retention (2.7c) | **Merge**, by decision 812. |
| Mentions, recipient lists (2.7d–e) | **Port.** |
| Reviews (2.8) | **Port.** |

### Phase 3: planning, time and forecasting

| Subsystem | Disposition |
|---|---|
| Scheduling engine and working calendars (3.1a) | **Port.** |
| Timeline with SVAR React Gantt 2.8.3 (3.1b–c) | **Port**, with `svar-core-only` (MIT core only, the one adapter, `fonts={false}`). |
| Goals, initiatives, roadmap (3.2) | **Port.** `InitiativeStatus` becomes `PmInitiativeStatus`. |
| Calendar view (3.3a) | **Port.** |
| Calendar sync and read-back (3.3b–c) | **Port** for the preview; by decision 825 it is unified with this repository's calendar push (`UserCalendarConnection`, `src/app-layer/usecases/calendar-push-*`) before general availability. |
| Estimates, time entries, timers, timesheets, rates, export (3.4) | **Port.** `write-excel-file` 4.1.1 arrives pinned. |
| Capacity, time off, workload, ways to rebalance (3.5) | **Port.** |
| Analytics, time waiting, forecasting, dashboards (3.6) | **Port.** `Dashboard` and `DashboardWidget` do not collide (this repository's analytics models are snapshots). |

### Phase 4: documents, canvas and realtime

| Subsystem | Disposition |
|---|---|
| Pages and the tree (4.1a) | **Port.** |
| Collaboration server and editor (4.1b) | **Port.** A new service in inflect's compose (`collab`, 384 MB), routed by inflect's Caddy, its private port unrouted. Nothing here does this today. |
| Page mentions, comments, versions, export, page search, item rich text (4.1c–g) | **Port.** |
| Canvas on tldraw 3.15.6 (4.2) | **Port.** One tldraw for the module and the process canvas: this repository's `^3.15.6` is tightened to exactly `3.15.6` (decision 828), the watermark stays visible (Islestone's ADR 0001 D3; tldraw's 3.x licence binds the process canvas the same way), and the module's assets are self-hosted as Islestone does. |
| Live updates: change notices, the stream, live views (4.3a–b) | **Port.** Module-owned, on inflect's Redis, carrying module kinds only. inflect's bell keeps its own stream (`src/app/api/notifications/stream/route.ts`); a tab holding a module page opens two streams. Islestone's notice for the bell (`notification`) is not carried. |
| Presence (4.3c) | **Port**, on the collaboration server. |
| Files: storage, file check, uploads, attachments, previews (4.4a–c) | **Merge.** The storage providers are this repository's `src/lib/storage/` (Islestone copied them from here); ClamAV is the one `clamav` service (pinned by digest, decision 826); the module keeps `StoredFile`, `Attachment`, `FileUpload`, the held/`files/` split, tus (`@tus/server`, `@uppy/*`), `sharp` thumbnails and PDF.js previews, which this repository's `FileRecord` (GRC's, `evidence.prisma`) and `av-scan.ts` do not provide. |
| Checklists, records, sign-offs, PDFs (4.5) | **Port.** |
| Electrical design (4.6) | **Port** by default; decision 832. |

### Phase 5: automation and integrations

| Subsystem | Disposition |
|---|---|
| Automation engine and builder (5.1) | Decision 811: **Port** as module-owned (`PmAutomationRule` …), separate from inflect's `AutomationRule`, whose actions (`CREATE_TASK`, `UPDATE_STATUS`) act on GRC records and `Task`. |
| API keys (5.2a) | **Replace.** inflect's `TenantApiKey` (`iflk_`), with module scopes; Islestone's per-project restriction stays as a module table naming the Platform key (decision 824). |
| Public API v1 and idempotent requests (5.2b) | **Port**, placed under `/api/t/<slug>/pm/v1/` (decision 823). |
| Webhooks and signed deliveries (5.2c) | **Port**, on this repository's `src/app-layer/events/webhook-headers.ts` (the same origin). |
| Slack: connection, linked accounts, previews, channel posts (5.4a–b) | **Port.** Nothing here speaks Slack. Slack joins the sub-processor register. |
| Comment by email (5.4d) | **Port**, beside inbound intake email. |
| Importers: framework, CSV, Jira (5.5a–b) | **Port.** Linear (5.5c) is new work here (A40). |

### What Islestone drops

Islestone's copy of every Platform service named above; its `/api/v1`
slug-less entry (decision 823); its own guards that duplicate inflect's
(decision 814); its `@inflect/ui` mirror; its deployment, release workflow,
backups and Postgres image; its `docs/HANDOFF.md`.

## 4. The data model in one database

### The module's own Postgres schema

Decided (decision 808, option A): the module's tables, enums, functions,
triggers and text-search objects live in a Postgres schema `pm`, through
Prisma's multi-schema support:

- `prisma/schema/base.prisma`'s datasource gains `schemas = ["public",
  "pm"]`. Prisma then requires `@@schema(...)` on every model and enum: about
  574 declarations of this repository take `@@schema("public")` in one
  mechanical pull request (P6), contended across every branch that touches a
  schema file, so it lands alone and fast. P6 first confirms the behaviour on
  this repository's Prisma 7.10.
- The physical collision goes: `pm."WorkItemType"` (a table) and
  `public."WorkItemType"` (the Task engine's enum type) are different objects,
  as are `pm."WorkItemPriority"` and `public."WorkItemPriority"`. The Task
  engine's `@@map` pins are untouched.
- The twelve files that assume `public` take a list of schemas: the RLS
  coverage guard, the tenant purge, the drift check, the schema index
  coverage and the rest (P6 names each).
- **Raw SQL names its schema.** The module's raw SQL (search functions,
  conditional writes, aggregates) writes `pm."WorkItem"`, never a bare name,
  and no connection changes `search_path`: under PgBouncer's transaction mode a
  `SET` would leak, and with `pm` first on the path an unqualified
  `"WorkItemType"` in a Platform statement would resolve to the module's
  table. A guard holds module raw SQL to qualified names (F2). SECURITY
  DEFINER functions keep `search_path = pg_catalog, public, pg_temp` and
  qualify `pm` objects.
- The search configuration is `pm.pm_bg_en` (Islestone's
  `islestone_bg_en`), its dictionary `pm.bulgarian_hunspell`; the literal rule
  (every `to_tsvector` names the configuration as a literal) carries over.

Option C, if the owner prefers not to touch every schema file: everything
stays in `public`, and every name the module would share takes the prefix,
including the two physical ones (`PmWorkItemType`, `PmWorkItemPriority`).

As built (P6), against the plan above:

- Prisma 7.10 takes `schemas` with no preview feature, and the implied
  migration is unchanged: the fresh-database drift check compares the same
  101 statements.
- Migration `20261218140000_pm_schema` creates the empty `pm` schema with
  `USAGE` for `app_user`. Prisma proposes nothing for an empty schema.
- The files widened to both schemas:
  - the RLS coverage guardrail (its policy and FORCE reads);
  - the test database's reset (`tests/helpers/db.ts`, each name qualified by
    its schema);
  - the two tests that parsed an enum body by hand, which now skip block
    attributes.
- The other files that name `public` read specific Platform tables, and stay
  as they are.
- The tenant purge, member removal and user erasure across schemas are P8's,
  as the delivery table says.
- `tests/guards/pm-schema-qualified-sql.test.ts` holds three rules:
  - PM code's quoted `pm` names are qualified;
  - nothing sets `search_path`;
  - each declaration is in its file's schema.

As built (P7, the image), against the plan above: `deploy/postgres/tsearch_data/`
carries the dictionary's two files, its licence, the upstream copyright statement
and a README stating the change, unchanged from Islestone's image; the record is
`deploy/postgres/dictionary.json` and the licence's entry is `docs/attributions.md`
(this repository has no ADR 0007), held equal by
`tests/guards/postgres-dictionary-pinned.test.ts`; the Dockerfile checks both
hashes before it installs them into `$SHAREDIR/tsearch_data`, and `smoke.sh`
creates `pg_trgm`, `btree_gin` and `btree_gist` (contrib, already in the upstream
image) and stems the Bulgarian fixtures through a throwaway configuration. The
image creates no dictionary or configuration. The search configuration in `pm`,
its fixtures and the conditional startup and readiness checks are not built:
CI and production read the published `16-alpine` image, so a migration that
needs the dictionary waits for that image to be republished and production's
Postgres to run it; they are A11's (decision 841).

### Unique names in one Prisma client

Model and enum names are unique across the whole client whatever the schema,
so the rule is:

- the module keeps Islestone's names (`WorkItem`, `Project`, `Team`,
  `WorkflowState`, `Page`, `Checklist`, `TimeEntry`, …);
- a name this repository already holds in Prisma takes the `Pm` prefix, and
  the physical name equals the Prisma name (no `@@map`, Islestone's ADR 0006
  rule 3): `PmComment`, `PmInitiativeStatus`, and, if decision 811 keeps the
  module's automation engine, `PmAutomationRule`, `PmAutomationExecution`,
  `PmAutomationActionType`, `PmAutomationExecutionStatus`,
  `PmAutomationRuleStatus`; if decision 812 keeps any notification table of
  the module's own, the same;
- every later module name is checked against the client before its first
  migration (a guard: a model or enum in a `pm-…` file whose name exists in a
  non-module file fails, F2).

### The fate of each of the 38

| Names | Fate |
|---|---|
| The 26 Platform concepts | Dropped; the module uses inflect's. Islestone's `Role` becomes the module role layer's values (section 5), not a Prisma enum named `Role`. |
| `Comment` | `PmComment` (work-item and page comments, `bodyJson`, anchors, answers). inflect's `Comment` (GRC's, `comments.prisma`) is untouched. |
| `InitiativeStatus` | `PmInitiativeStatus`. |
| The automation family (5 names) | Decision 811: `Pm…` if kept, gone if merged. |
| The notification family (`Notification`, `NotificationType`, `NotificationOutbox`, `EmailNotificationType`, `TenantNotificationSettings`) | Decision 812: recommended, the module writes Platform's tables (one bell), adding its types to `NotificationType` and `EmailNotificationType` readers-first, and keeps `PmNotificationPreference` (Islestone's per-type matrix; this repository's `UserNotificationPreference` is a dead model). |

### Reaching Platform tables

- **Tenant**: `pm.*."tenantId"` → `public."Tenant"(id)` `ON DELETE CASCADE`.
  `module-schema-relations` allows a cascade into a Platform model.
- **Membership**: Islestone's keys that name a member (assignee, waiting on,
  a person field, a lead, a reviewer, a watcher, a mention, a list member, a
  capacity row) point at `public."TenantMembership"("tenantId", "userId")`,
  which this repository already holds unique. Islestone's RESTRICT keys (an
  assignee) would refuse inflect's `removeTenantMember`
  (`src/app-layer/usecases/tenant-admin.ts`), which knows nothing of them. So
  P8 adds a **member-removal hook**: a module registers a function that runs
  in the removal's transaction, after `lockTenantOwners` and the membership's
  lock and before the delete; the module's is Islestone's
  `clearRowsNamingMember` with its lock order. Whether a deactivation needs
  a hook point too is checked against Islestone's own deactivation path in P8.
- **User**: actor stamps (`createdByUserId`) point at `public."User"(id)`;
  system writes use inflect's `sys_<tenantId>`, which Islestone's system user
  already mirrors.
- **Files**: the module's `StoredFile` is its own; it reads inflect's
  storage provider by name.
- **Agent runs** (Phase 6): a module key into `WorkflowRun` (6.3's waiting on
  an agent session) needs the engine's models to be PLATFORM's (decision 831).
- **Purge and erasure**: the tenant purge and a user's erasure walk the `pm`
  schema too (P8), and every module model is classified in
  `docs/data-retention.md` (the `retention-policy-coverage` guard) in the pull
  request that adds it.

As built (P8):
- **Member removal.** `src/app-layer/usecases/member-removal-hooks.ts` holds
  each granted module's hook (`MEMBER_REMOVAL_HOOKS`, exhaustive over the
  gate's modules; PM's is `null` until a module table names a member).
  `removeTenantMember` runs, after its guards: every hook's `rowsNaming`, which
  holds the rows that name the person and writes nothing; the membership row
  `FOR UPDATE`; `rowsNaming` again, and both once more from the start when
  somebody named the person in between (issue 6908); every hook's
  `afterMembershipLock`, which clears; then the delete, all in its transaction.
  A hook that throws rolls the removal back. The clearing may answer work for
  after the commit, which `runAfterMemberRemoved` runs once the removal stands: PM's part runs
  in `runPmPartOfTransaction` (`src/lib/pm/db-context.ts`), which binds the
  module's collector to Platform's transaction for that part. So a review the
  removal completes is recorded for the automation rules, its people are rung
  and open pages are told, as in the module's own transactions (issue 6792:
  before this, such a removal was refused). A hook runs whether or not the workspace still
  holds its module. Islestone's deactivation clears nothing, so a deactivation
  has no hook point for a module's own tables. The person's module role is a
  Platform row and ends with the membership (section 5, "Writers").
- **The tenant purge** walks `TENANT_PURGE_SCHEMAS` (`public`, `pm`) in the
  catalogue, foreign keys across the two included, and keys a module table as
  `pm.<Table>` (a `public` one stays bare, so the retained set and `NEVER_DML`
  are unchanged).
- **The erasure plan** reads every foreign key to `public."User"` from any
  schema, counts a module table by its qualified name and reports it as
  `pm.<Table>`.
- **Decision 822.** `src/lib/modules/layered-admin-section.ts`
  (`layeredModuleAdminSectionOf`) names a role-layered module's admin section
  as the module gate classifies it. The edge's `checkAdminAccess` admits any
  product role there (never a confined one) for the handler's key to decide,
  and the admin layout renders the page, whose server gate asks the module's
  key. The module gate still refuses a workspace that does not hold the module.
- Tests: `tests/integration/member-removal-hooks.test.ts` and
  `tests/integration/tenant-purge-module-schema.test.ts` make a `pm` table for
  the run; `tests/unit/member-removal-hooks.test.ts`,
  `tests/unit/layered-module-admin-section-edge.test.ts` and a case in
  `tests/unit/dsar-erasure-plan.test.ts`.

As built (P9, decisions 812 and 842):
- **The module's types, readers-first.** 21 `NotificationType` values and 13
  `EmailNotificationType` values, each prefixed `PM_` (decision 842), each enum
  in its own migration (`20261218200000_notification_type_pm`,
  `20261218200100_email_notification_type_pm`), declared after `GENERAL` and
  after `CLIENT_REQUEST_DIGEST`. No file outside the module's own directories
  may name one, and nothing wrote them before A12; since A12b
  `tests/guards/pm-notification-types-writers.test.ts` holds who may. The two signed-off pins in
  `tests/guardrails/enum-member-order-matches-migrations.test.ts` grow by the
  appended values; no existing member moved.
- **The later parts' types, readers-first as well.** The 13 bell types and 4 email
  types of checklists, automation rules, webhooks, imports, comments by email and
  Slack landed together at the end of A31 (`20270119110000_pm_later_notification_types`,
  `20270119110100_pm_later_email_notification_types`), a release before the first of
  their writers. `AWAITING` in `tests/guards/pm-notification-types-writers.test.ts`
  lists those nothing writes yet.
- **Read and done.** `Notification.readAt` and `archivedAt`
  (`20261218200200_notification_read_archived`). The trigger
  `notification_read_at_follows_read` sets `readAt` when a row becomes read and
  clears it when it becomes unread, for every writer, so a container on the
  previous release that writes only `read` keeps the pair true; the CHECK
  `Notification_read_at_with_read` holds them together; existing read rows were
  backfilled with their creation time. `markAsRead` names `readAt` too.
- **The bell.** `NotificationRepository.listMine` lists no row the person
  marked done (`archivedAt` set; nothing sets it until A12's Inbox), and keeps
  P02.H's rule that a module's rows (`sourceModule = PM`) show only while the
  workspace holds the module. Index `(tenantId, userId, archivedAt)`.
- Tests: `tests/integration/notification-read-archived.test.ts` (the trigger
  both ways, the CHECK, done rows off the bell, PM rows by the held module).

## 5. The module role layer (802)

### The model

A Platform table, so a later module can use the same layer:

```prisma
// prisma/schema/modules.prisma (PLATFORM)
model TenantModuleRole {
  tenantId  String
  userId    String
  module    GrantedModule
  role      String   // CHECKed per module in SQL: PM → OWNER ADMIN MEMBER VIEWER GUEST
  version   Int      @default(1)
  updatedAt DateTime @updatedAt
  membership TenantMembership @relation(fields: [tenantId, userId], references: [tenantId, userId], onDelete: Cascade)
  @@id([tenantId, userId, module])
}
```

- The role is text with a CHECK per module, because a Platform table cannot
  name a module's enum and each module names its own roles.
- The manifest declares the layer: `roles` (the module's role ids in
  seniority order), `permissionsForModuleRole(role)` (the slice of the
  `PermissionSet` holding only the module's domains), `defaultModuleRole(
  inflectRole)` (decision 817) and `systemModuleRole` (what a job's system
  context holds).
- A row cascades with the membership, so removal leaves nothing behind.
  Withdrawing the module leaves the rows; the grant brings them back as they
  were (D11's "hides, it does not delete", which survives the reversal).

### Resolution

One function, `withModuleRoles(set, moduleRoles, inflectRole)` in
`src/lib/permissions.ts`, between the role's set and the restricted keys:

1. inflect's role or custom role gives the set, as today;
2. **for each module that declares a layer**, its domains are replaced by the
   slice of the person's module role (the row, else the default); a module
   without a layer (CRM, ERP) keeps its keys from inflect's role, as today;
3. `withRestrictedAccess` lays the restricted keys over it (none are the
   module's);
4. `withHeldModules` switches every module domain off where the workspace
   does not hold the module: `pm_…` domains are caught by
   `moduleOfPermissionDomain` with no change once `pm` is a root.

Every resolver calls the one function: `permissionsForMembership`,
`resolveTenantContext` (which today repeats it inline), the API-key context,
the job contexts in `context-system.ts` and the automation actor. P4 folds the
inline copy into `permissionsForMembership` so there is one path. The context
gains `moduleRoles` (each held module's resolved role), read fresh on every
request and job; no session claim carries it (D16's "no session carries an
entitlement").

The module's own code asks keys, never roles. Islestone reads a role in a few
places (`visibleProjects`: every live project for OWNER to VIEWER, none for
GUEST); those read `ctx.moduleRoles.PM` through one helper, `pmRoleOf(ctx)`.

### The module's domains

| Islestone domain | In the module |
|---|---|
| `workspace` | `pm` (`view`, `export`, which only the module's OWNER holds since 8.3a) |
| `projects`, `work_items`, `views`, `cycles`, `intake`, `goals`, `time`, `workload`, `analytics`, `pages`, `checklists`, `automations`, `integrations` | `pm_projects`, `pm_work_items`, `pm_views`, `pm_cycles`, `pm_intake`, `pm_goals`, `pm_time`, `pm_workload`, `pm_analytics`, `pm_pages`, `pm_checklists`, `pm_automations`, `pm_integrations` |
| `admin.view`, `admin.manage` | `pm_admin.view`, `pm_admin.manage` (the module's configuration) |
| `admin.tenant_lifecycle` as used by "Allow this file" | `pm_admin.allow_files`, module OWNER only |
| `admin.members`, `sso`, `scim`, `tenant_lifecycle` (key rotations), `owner_management` | inflect's `admin.*` |
| `api_keys` | inflect's API keys (decision 824) |
| `agents` | inflect's agent keys (Phase 6) |
| `billing` | inflect's billing (8.1) |

### With inflect's roles, custom roles and the confined roles

- **inflect's OWNER always reads as the module's OWNER**, whatever the row
  says. The module needs no last-owner trigger of its own, and a workspace's
  owner can never be locked out of a module the workspace holds.
- **Custom roles never carry a layered module's domains.** inflect's
  `validatePermissionsJson` refuses a custom role that sets a `pm_…` key and
  `parsePermissionsJson` never reads one, as for the restricted keys; a module
  custom role is decision 819.
- **`EXTERNAL_AUDITOR` and `CLIENT` hold no module role**: a CHECK on
  `TenantModuleRole` refuses a row for a confined membership, the writer
  refuses it, and the default for those roles is "none".
- **`AI_ADMIN`'s default is none**: it runs the agent register, not projects.
- **GUEST.** Islestone's GUEST holds no key until 8.4. In the module it is a
  value of the layer that no writer accepts until 8.4 (as Islestone's
  `ASSIGNABLE_TENANT_ROLES` leaves it out). A person who is only a guest of the
  module would need an inflect role that reaches nothing else; READER reads all
  of GRC in a Compliance workspace. 8.4 decides a confined inflect role for
  module guests (decision 820).

### As built (P4)

- The module's domains and role sets are PM's contract,
  `src/lib/modules/pm/contract/roles.ts`, which `src/lib/permissions.ts` imports
  through the one door Platform code has into a module. The layer is registered
  in `src/lib/modules/role-layers.ts`, and `PM_MANIFEST.roleLayer` names the
  same object.
- `pm_admin` holds `view`, `manage` and `allow_files`, and since 8.4e `public_links`, the module's OWNER's alone.
- `withModuleRoles` takes the resolved roles (`resolveModuleRoles`) rather than
  the rows. `systemModuleRoles` gives a job's system context the layer's
  `systemRole` (PM's ADMIN) where the module is held.
- A caller of `permissionsForMembership` that does not pass the rows gets no
  module key, rather than the default. Callers that read only inflect's keys
  therefore pay no query, and a forgotten read fails closed.
- `resolveTenantContext` reads the rows with the membership, in one statement.
  So do the member, initiator and automation contexts. The automation actor
  moved onto the one path without the restricted keys, which it never carried.
- An API key holds no module key by its scopes alone. Since A37a it holds the
  ones a module scope names and its creator's role holds (as built, A37a).
- The "CHECK" on confined memberships is two triggers, because a CHECK cannot
  read the membership:
  - one refuses the row;
  - the other refuses moving a membership that has one into a confined role.
- AI_ADMIN's "none" is its default only: a row may give it a module role.
- `ctx.moduleRoles` is optional on `RequestContext`; absence is no role.
- The helper is the generic `moduleRoleOf(ctx, 'PM')`. `pmRoleOf` arrives with
  the module's own code.

### Writers

One usecase, `setMembershipModuleRole` (new: `src/app-layer/usecases/module-roles.ts`),
behind `PUT /api/t/:slug/admin/members/:membershipId/module-roles` with a
literal `requirePermission('admin.members')` (decision 818): a person, never a
key, an agent or a job; the workspace holds the module; the role is one the
module offers; not GUEST until 8.4; not a confined membership; a move to
module OWNER needs `admin.owner_management`; conditional on the row's version
(409 on a change meanwhile); audited `MEMBER_MODULE_ROLE_CHANGED` naming the
member by id. A census test holds it the one writer, as the restricted-access
writer is held. The members page shows a module-role column for each held
layered module.

A module role ends with the membership. Where the membership row stays (a
deactivation) or comes back, `clearModuleRolesInTx` in the same file deletes the
person's rows in that transaction (`usecases/membership-standing.ts`), and the
act's audit row names them. A person who returns has the default from their
inflect role (decision 817) until somebody gives them a role again.

A directory group can give a role too, never the module's OWNER or a GUEST, and
never over one a person gave (`setModuleRoleFromGroupInTx`; "As built (8.3b …)").

As built (P5):
- The body is `{ module, role, version }`. `role: null` removes the row, so the
  member takes the default again (decision 817). `version` is the row's version
  as read, or `null` for no row. A stale version is 409
  `MODULE_ROLE_CHANGED_MEANWHILE`, on create (the primary key), update and
  delete alike.
- `admin.owner_management` is asked for a move TO the module's owner role and
  for any change of a row that holds it, so an admin can neither make nor
  unmake a module owner (`MODULE_ROLE_OWNER_TIER`).
- The workspace's OWNER is refused a row (`MODULE_ROLE_WORKSPACE_OWNER`): it is
  always the module's owner. So is a confined membership
  (`MODULE_ROLE_CONFINED_ROLE`) and one that is not ACTIVE
  (`MODULE_ROLE_MEMBER_NOT_ACTIVE`). Removing a row asks none of these, nor
  that the workspace still hold the module.
- The layer declares `assignableRoles` (PM: OWNER to VIEWER; GUEST waits for
  8.4), which the writer and the page read.
- The members list (`listTenantMembers`) carries each membership's rows with
  their versions. The page's column is `ModuleRoleCell`: an inline picker that
  saves on change, as the line-of-defence column does, so it adds no dialog
  and no primary button. Its first option is "Default: <role>".
- Tests: `tests/integration/module-roles.test.ts`,
  `tests/rendered/members-module-roles.test.tsx` and the single-writer guard
  `tests/guards/module-role-single-writer.test.ts`.

### `requirePermission` and the edge

- Every module route has a literal `requirePermission('pm_<area>.<key>', …)`
  and a rule in `src/lib/security/route-permissions.ts`; `pm/` joins
  `PRIVILEGED_ROOTS` in `tests/guardrails/api-permission-coverage.test.ts`.
  The key's type is derived from `PermissionSet`, which gains the module
  domains (all false in every inflect role's set).
- The edge learns no module role. It admits `/t/<slug>/pm/**` and
  `/api/t/<slug>/pm/**` by the module gate (the release flag) and the tenant
  gate, as for CRM; the handler decides the key.
- The edge's admin gate (`checkAdminAccess`) admits `admin/**` by inflect's
  built-in role, so a module Admin who is inflect's EDITOR could not reach
  `admin/pm`. Decision 822 recommends that a path the module gate classifies
  as a layered module's admin section (`adminSection: true`) is deferred to
  the handler at the edge and in the admin layout, the module gate still
  applying first.
- `withHeldModules` already switches the module's keys off in a workspace
  that does not hold it; the layer changes nothing there.
- The permission matrix: Islestone's table
  (`tests/integration/permission-matrix/table.ts`) ports with a cell for each
  module role crossed with the inflect roles that matter (OWNER, EDITOR,
  READER, AUDITOR, a confined role), each driven through the real handler.

## 6. Vocabulary

The two vocabularies are opposite on purpose, and each is right for its own
engine: Islestone's ADR 0006 bans `Task`, `Issue`, `Ticket`, `CANCELED` (one
L), "Pass", "Note", "Message" in identifiers and makes "Workflow" mean a
team's workflow states; this repository's rule is `Task`, never `WorkItem`,
with `CANCELED`. Inside one repository they coexist by scope (decision 815):

- **Islestone's ADR 0006 binds the module**: files the path rule calls `PM`,
  the `pm-…` schema files, the `pm.*` catalogue keys and the module's
  documentation. It moves into this repository as the module's ADR
  (`docs/pm/adr/0006-vocabulary.md`, decision 835), amended: its rule 3 (no
  `@@map`) holds, its rule 8 (ports translate on the way in) applies to
  Platform patterns re-implemented inside the module, and a new rule says that
  a Platform name is used as the Platform spells it where module code calls the
  Platform (`Notification.message`, `WorkflowRun` through the engine's
  usecases, `TaskStatus` never, since the module never touches tasks).
- **This repository's rules bind everything else**, unchanged. The CLAUDE.md
  rule on `Task` is scoped to the Platform task engine (P1).
- **Guards that change.** Islestone's `tests/guards/schema-vocabulary.test.ts`
  ports scoped to the `pm-…` schema files, its catalogue check to `pm.*`
  keys. `module-task-engine` changes as P1 says. `task-repository-seam` is
  scoped as P1 says. `tests/guards/task-status-vocabulary.test.ts` reads named
  Task files only and needs no change; the module's `WorkflowStateCategory`
  keeps `CANCELLED`. The `contended-json-format` pin moves with every
  classification entry the module adds, as for any doc.
- **Words a person sees on both sides.** A person holding the module and GRC
  sees "Tasks" (inflect's) and "Work items" (the module's). That is decision
  799's consequence. The module never labels anything "Task", and inflect never
  labels a task "Work item".

## 7. Infrastructure

| Area | Islestone | Here | Plan |
|---|---|---|---|
| PostgreSQL | 17, Debian, pgvector 0.8.7, the Bulgarian dictionary | 16, Alpine, pgvector 0.8.7 | Decision 813, recommended: stay on 16 and add the dictionary to this repository's image (P7). Islestone's migrations use no 17-only feature (no `MERGE`, `JSON_TABLE`, `json_value` or `MAINTAIN`; measured). The dictionary's files, their SHA-256 record (`deploy/postgres/dictionary.json`), the MPL-1.1/2.0 record (Islestone's ADR 0007 E10), `PROVENANCE` and `NOTICE` lines and the pin guard come over; `btree_gin` and `btree_gist` join `pg_trgm` and `vector`; the image's tag moves and `ci.yml` builds it. A 16 → 17 upgrade is its own decision, later. |
| Search configuration | Startup and `/api/readyz` refuse a database without it | The module's check joins the web startup (`src/instrumentation.ts`), the worker's (`scripts/worker.ts`) and `/api/readyz` only while the module is enabled for some workspace, so a deployment without the dictionary keeps serving GRC | A11 (decision 841) |
| Collaboration | `collab` from the worker image, public port under `/collab` through Agrent's Caddy, HMAC-signed private port | none | A25: `collab` service in `deploy/docker-compose.prod.yml` (384 MB, a 256 MB heap), the `/collab` route in `deploy/caddy/Caddyfile`, `COLLAB_INTERNAL_URL` for app and worker, `connect-src` in `src/lib/security/csp.ts`, the service in `deploy/check-drift.sh`, its memory in the capacity budget. The worker image's bundle gains `collab.mjs`. |
| Storage and ClamAV | local or S3 (GCS's XML API), clamd 1.4.7 by digest, 1.5 GB, `islestone-uploads` staging volume | the same storage code, `clamav/clamav:1.4` by tag, 3 GB | One ClamAV, pinned by digest (decision 826); the module's staging volume on app and worker; the bucket is inflect's. |
| Redis | 7.4, `ioredis` 5.11.1, `noeviction` | 7, `ioredis` ^6.1.1, `noeviction`, `maxmemory 256mb` | The module's Redis code (the change-notice hub and the OAuth states' single-use claims) is ported to ioredis 6. Its channels are prefixed `pm:`. The 256 MB ceiling was measured against the module's load in A41c: what the module keeps there is its waiting jobs, about 800 bytes each. |
| Pins | every dependency exact | 159 of 170 ranged | Decision 828, recommended: the module's new dependencies arrive exact (`@hocuspocus/server`, `@hocuspocus/provider`, `yjs`, `@svar-ui/react-gantt`, `@tus/server`, `@uppy/core`, `@uppy/tus`, `pdfjs-dist`, `sharp`, `file-type`, `@dagrejs/dagre`, `write-excel-file`, `diff`), tldraw tightened to exactly 3.15.6; the rest of this repository's ranges are not changed here. |
| Licence gate | allowlist, exemptions backed by an ADR | `license-checker` denylist | Decision 829. |
| Provenance | `PROVENANCE.md`, `NOTICE` | `NOTICE` only | The module's third-party material (SVAR, tldraw's exemptions, dagre, PDF.js, the bgOffice dictionary, code copied from MIT projects, pattern-only rows) comes with its rows into a new `PROVENANCE.md` here; the rows for files Islestone copied from this repository do not, since that code is home. |
| CI | `Performance (10k)`, the nightly concurrency stress, isolation and fuzz runs | its own `ci.yml`, perf and load jobs | Decision 830. |
| Deployment | `/opt/islestone` on `agrent` | `/opt/inflect` on `inflect-compliance` | The module runs in inflect's app, worker and `collab`. No new VM. |

## Roadmap (future direction)

### Delivery

Every pull request below lands in this repository, behind the module's grant
and `MODULE_PREVIEW_PM_TENANTS` (U19: no staging; internal workspaces only;
every external effect off). Sizes are rough changed lines: **S** under 1,500,
**M** 1,500 to 5,000, **L** over 5,000. Each feature pull request adds, for
its tables and routes: the two-tenant isolation test and the RLS coverage
entry, the module-visibility policy, a permission-matrix row per route, the
module registry and route-placement entries, the encrypted-fields and
person-column classifications, the data-retention classification, the
Bulgarian copy, its plan checks and statement counts where Islestone had them,
and its behaviour tests ported from Islestone.

**Platform first.**

| PR | Scope | Size | Depends on | Checks it adds or changes |
|---|---|---|---|---|
| I0 | This map | S | — | docs-accuracy, classification |
| P1 | D11 reversed: module-contracts D11, `module-task-engine` (`SEPARATE_WORK_ENGINES`), `module-boundaries` task entries `exceptFor`, `task-repository-seam` scope, CLAUDE.md | S | I0, decision 809 | Fixtures: a `pm-…` schema may hold `WorkItem`; a `crm` one may not; PM code touching a task table or importing the task usecases fails |
| P2 | The module set, deploy 1: `PM` in `GrantedModule`, every reader, data-driven lists, ownership map, `Task.sourceModule` refuses `PM` | M | P1, decision 807 | module-gate rows for `pm`; legacy baseline refuses every profile under `pm`; registry equals disk |
| P3 (built) | The module set, deploy 2: grant and opt-out accept `PM` | S | P2 deployed | Grant round trip; audit-edition refusal |
| P4 (built) | Role layer, deploy 1: `TenantModuleRole`, `withModuleRoles` in every resolver, the module domains in `PermissionSet`, custom roles refuse them, `moduleRoles` on the context | M–L | P2, decisions 817 to 819 | Resolution property tests; one resolver path; custom-role refusal; confined-role CHECK |
| P5 (built) | Role layer, deploy 2: the writer, the members page column, the census | M | P4 deployed, decision 818 | Writer census; audit row by id; version conflict |
| P6 (built) | The `pm` Postgres schema: `schemas`, `@@schema` on every declaration, the twelve files that assume `public` widened | L (mechanical), SIGNIFICANT | P2, decision 808 | RLS coverage and drift over both schemas; a guard that module raw SQL qualifies `pm` |
| P7 (built) | Postgres image: the dictionary, `btree_gin`, `btree_gist` (the search configuration and its checks are A11's, decision 841) | M, SIGNIFICANT | P6, decision 813 | Dictionary pin guard; image pin; smoke-tested stems |
| P8 (built) | Platform hooks: member removal, tenant purge and user erasure across schemas, the edge and admin layout defer a layered module's admin section | M, SIGNIFICANT | P4, P6, decision 822 | Removal with a module row naming the member; purge leaves nothing in `pm`; edge cases for `admin/pm` |
| P9 (built) | Notifications: `readAt`, `archivedAt`, the module's types readers-first, the bell's module rows | M | P2, decisions 812 and 842 | Enum isolation; bell hides a module's rows where it is not held |
| P10 (built) | Agent engine models' ownership: `agentic.prisma` and `knowledge.prisma` models the engine shares become PLATFORM in the map | S | decision 831 | `module-data-access` and `module-schema-relations` stay green with the module's keys |

P9 and P10 are needed only by A12 and Phase 6 respectively, and may land later.

**The module's foundations.**

| PR | Scope | Size | Depends on |
|---|---|---|---|
| F1 (built) | Skeleton: `src/lib/modules/pm/` (manifest with sections, `agent-tools.ts` empty, `jobs.ts` empty), the home page and access probe, the rail, the schema file convention, the module copy namespace | S | P3, P6 |
| F2 (built) | Module infrastructure: the write queues, the clock seam (`todayClock`), the item-text sanitiser extension, the change-notice collector and stream (Islestone's 4.3a core, moved forward so every later writer records its notices as it lands), the module's Redis channels, the guards of decision 814's first group, the name-collision guard, the raw-SQL qualification guard | M | F1 |
| F3 (built) | The module's perf project: the scale seed's skeleton and the plan-check harness for `pm` tables (decision 830) | M | F2 |

As built (F1):
- **The skeleton.** `PM_MANIFEST` names its home (`pm`), its access route
  (`pm/access`), its organization page (`pm`, the organization's workspaces
  using PM, as P01.4 built CRM's) and a rail of one entry, the home.
  `src/lib/modules/pm/jobs.ts` is empty beside the empty `agent-tools.ts`.
- **The gate and the keys.** `src/app-layer/usecases/pm/policy.ts`:
  `pmGate` (the caller reads and the workspace holds PM, else 404) and
  `assertPm(ctx, [domain, action])`, which asks one key of the module's domains
  and writes `AUTHZ_DENIED` (reason `PM_<DOMAIN>_<ACTION>_REQUIRED`) before a
  403. Every later PM usecase starts with one of them. The keys come from the
  role in the module (decision 802), so an inflect OWNER's own set opens
  nothing of it.
- **The home and the access probe.** `GET /api/t/:slug/pm/access` and the home
  page ask `confirmPmAccess`: the gate and `pm.view`. The home shows the
  module's name until A3's pages take its place. The frame (`ModuleFrame`) is
  the one CRM and ERP use.
- **The rail.** D4's sections: `ModuleNavItem` gains `sectionKey` (a heading
  in the `modules` namespace) and `permission` (one of the module's keys);
  `railGroups` groups the entries in order of first appearance and leaves out
  an entry whose key the person does not hold (the page's gate still decides).
  CRM's and ERP's rails name neither and draw as before.
- **Held modules read from every root.** `useHeldModules` and the palette's
  scope bridge read only `crm` and `erp`, so a workspace holding PM drew no
  switcher or rail; both now read `heldModulesKey`, which names every root of
  the registry. The switcher marks any granted module current inside it (it
  named CRM and ERP).
- **The schema file convention** is P6's (`pm.prisma`, `pm-<area>.prisma`,
  `@@schema("pm")`, the `Pm` prefix where a name is taken), held by
  `tests/guards/pm-schema-qualified-sql.test.ts`; F1 adds nothing to it.
- **Copy** is `modules.pm.*` in English and Bulgarian.
- Tests: `tests/unit/pm-module-access.test.ts` (the gate, the key, the audited
  refusal, the route's 404, 403 and 200), cases in
  `tests/unit/module-navigation.test.ts` and
  `tests/rendered/module-switcher.test.tsx` (a PM workspace's switcher, and a
  rail entry hidden without its key); the access baseline gains the route's and
  the organization page's rows.

As built (F2a; F2 lands in four parts: a, the write queue, the clock and the
guards; b, the item-text sanitiser; c, the change-notice collector and the
module's transaction wrappers; d, the change-notice stream and its channels):
- **The write queue.** `src/app-layer/usecases/pm/write-queue.ts`
  (`keyedWriteQueue`, copied from Islestone): first in, first out per key, a
  concurrency per queue, re-entrant, per process. A2's project-sequence and
  work-item-graph queues are its first users.
- **The clock seam.** `src/lib/pm/clock.ts` (`todayClock`, `noonIn`,
  `fixedTestToday`): the real instant, or noon of `PM_E2E_TODAY` in the zone
  asked. `src/env.ts` declares `PM_E2E_TODAY` (a calendar date) and refuses it
  in production unless `NEXT_TEST_MODE=1`, as it refuses `AUTH_TEST_MODE`.
- **The guards.** `tests/guards/pm-today-clock-and-queue-seams.test.ts`: only
  the env schema and the seam name `PM_E2E_TODAY`; no day helper in the
  module's code takes a fresh clock read; the module's code holds one queue
  implementation. `tests/guards/pm-schema-name-collisions.test.ts`: no module
  model or enum shares its name, or its name but for case, with another
  declaration, and none carries `@@map` (the name-collision guard of section
  4). The raw-SQL qualification guard is P6's
  (`tests/guards/pm-schema-qualified-sql.test.ts`), unchanged.
- Tests: `tests/unit/pm/write-queue.test.ts`, `tests/unit/pm/clock.test.ts`.

As built (F2b):
- **The item-text set.** `src/lib/pm/item-text.ts` (the Tiptap-free node and
  mark table, the plain-text projection) and `src/lib/pm/item-text-schema.ts`
  (`itemTextSchemaExtensions()`: StarterKit with headings 1 to 3 and no
  undo, the hardened link, `PersonMention`), copied from Islestone;
  `tests/unit/pm/item-text.test.ts` holds the two equal and proves every
  accepted document builds and checks under the schema.
- **The sanitiser.** `src/lib/pm/item-text-sanitize.ts`
  (`sanitizeItemTextDocument`, Islestone's `sanitizeRichTextDocument`
  renamed): it refuses any node, mark, key or attribute the set does not know,
  naming the path, and runs every text node through this repository's
  `sanitizePlainText` and every link through `sanitizeUrlText` (both
  unchanged). Nothing outside the module calls it (the module-boundary rule).
- **The token grammar.** `src/lib/pm/mention-token.ts` (`mentionToken`,
  `MAX_MENTIONS_PER_TEXT`); A2b added the reading of one and A12d the keys a
  text names (`src/lib/pm/keys-in-text.ts`). `src/lib/pm/link-uri.ts` and
  `src/lib/pm/ref-id.ts` are the link and id rules both sides read.

As built (F2c):
- **The notice.** `src/lib/pm/live/notice-schema.ts` (Islestone's strict
  schema, every kind, client-safe), `src/lib/pm/live/notice-rate.ts` (100 a
  second per workspace, bursts of 300, the excess one `resync` a project,
  `access` always admitted).
- **The channel and the one publisher.** `src/lib/pm/live/publish.ts`:
  `pm:notices:<tenantId>` (`pmNoticeChannel`), Redis pub/sub at most once;
  `publishChangeNotices` checks every notice against the schema and never
  throws.
- **The collector.** `src/lib/pm/live/collector.ts`: `recordNotice` into the
  transaction's collector, `rowNotices` for a write that knows its rows but not
  what they come to (each repository supplies its resolver, so the collector
  knows no table and ships before any), `deferAfterCommit`, coalescing (more
  than 50 item notices for a project become one `resync`), the rate, then the
  one publish. A rolled-back transaction publishes nothing.
- **The module's transaction door.** `src/lib/pm/db-context.ts`:
  `runInPmContext` and `runInPmReadContext` wrap Platform's
  `runInTenantContext` and `runInTenantReadContext` unchanged and bind the
  collector (a read context refuses a record). Platform's transaction path is
  unchanged for every other subsystem.
- **The guard.** `tests/guards/pm-change-notice-seams.test.ts`: only the
  collector publishes, and in the module's code only `db-context.ts` calls
  Platform's wrappers. A2 adds the rule that every writer of a noticed table
  records.
- **The metric.** `pm.live.notices` by kind and outcome.
- Tests: `tests/unit/pm/live/collector.test.ts`,
  `tests/unit/pm/db-context.test.ts`.

As built (F2d):
- **The stream.** `GET /api/t/:slug/pm/change-notices` (Server-Sent Events,
  Node, never cached): `openChangeNoticeStream`
  (`src/app-layer/usecases/pm/change-notice-stream.ts`) asks the module's gate,
  `pm.view`, a person (an API key or an agent is a 403 `NOT_A_PERSON`) and a
  sign-in session; the caps (10 a person, 500 a workspace, 2,000 a process,
  `src/lib/pm/live/open-notice-streams.ts`) answer 429 `STREAM_CAP`.
- **The hub.** `src/app-layer/usecases/pm/change-notice-hub.ts`: one Redis
  subscriber per process on `pm:notices:*`
  (`src/lib/pm/live/notice-subscriber.ts`), each notice filtered per stream by
  `noticeReaches` (`src/lib/pm/live/notice-filter.ts`: the module keys of each
  kind's domain and the project's visibility; a person's own `access` and bell
  notices), an `access` notice ending its person's streams, `resync-all` after
  a resubscribe.
- **The re-check and renewal.** Every minute each workspace's streamed people
  are resolved again (`resolveMemberContext`, once a person): gone, without
  `pm.view` or in a workspace no longer holding PM ends with `access`, other
  keys with `changed`. A stream renews after 15 minutes, so a revoked sign-in
  session is refused by the route at the reconnect (Islestone re-checked the
  session every minute; here that read would need the security library).
- **Shutdown.** Platform's shutdown gains stage 3e, which calls the closers
  modules register (`src/lib/observability/stream-shutdown-registry.ts`); the
  module registers its streams' closer when its stream module loads.
- The module's manifest lists the route; its access-baseline row refuses every
  legacy profile.
- Tests: `tests/unit/pm/live/` (`change-notice-hub`, `change-notice-stream`,
  `open-notice-streams`, `sse-response-teardown`),
  `tests/unit/observability/stream-shutdown-registry.test.ts`.

As built (F3):
- **The perf run.** `jest.pm-perf.config.js` (`npm run test:pm-perf`, in band):
  a config of its own, not a project of `jest.config.js` (whose `node` project
  ignores `tests/pm-perf/`), because it reads the seeded database through
  DIRECT_DATABASE_URL with `auto_explain` loaded (`tests/pm-perf/plan-env.ts`),
  never a per-worker test database. Nightly in `.github/workflows/pm-perf.yml`
  (10k; any shape by dispatch), no `continue-on-error`.
- **The plan checks.** `tests/pm-perf/plan-capture.ts` (Islestone's pure half:
  the notice parser, sequential scans of the module's guarded tables, the
  indexes used, buffers, index conditions), `tests/pm-perf/plan-checked-queries.ts`
  (`PM_PLAN_CHECKED_QUERIES`, empty until A1 and A2, with Islestone's types and
  budget rule) and `tests/pm-perf/plans.test.ts` (each query through its real
  repository method as `app_user` in `runInPmReadContext`, as the heavy
  workspace's owner; before them, the seed's shape verified and a captured plan
  of a statement under row-level security, so a run that measured nothing
  fails). `tests/guards/pm-plan-checked-queries-coverage.test.ts` holds every
  module repository read of a guarded table to the list or an exemption with a
  reason, on every pull request.
- **The scale seed's skeleton.** `scripts/pm-seed-scale/` (`npm run
  seed:pm-scale -- --shape mini|10k|100k`, `--verify-only`): the organization
  `pm-perf-org` holding PM (the platform operator's grant path), the heavy
  workspace and its sibling (`createTenantWithOwner`, so each has its data
  key) and their members, their inflect roles mapped to the module roles the
  shape spreads (decision 817's defaults; no module role row is written
  outside its one writer). Idempotent, verified on every run. Each feature
  area adds its rows and its verification.

**Feature areas, in Islestone's build order.** Each row names the Islestone
sub-phases it brings and its rough size.

| PR | Area | Islestone | Size |
|---|---|---|---|
| A1 (built) | Work core model: teams, states, projects, keys, types, items, relations, labels, `PmComment`, watchers, links | 2.1 | L |
| A2 (built, in four parts) | Work core usecases, routes, activity, purge and rebalance jobs, the graph lock | 2.2 | L |
| A3 (built, in four parts) | List, board, detail, My Work | 2.3 | L |
| A4 (built) | The module's settings | decision 55 | M |
| A5 (built) | Custom fields and saved views | 2.4 | M |
| A6 (built) | Cycles, the transition record, burn-up, rollover | 2.5a | M |
| A7 (built) | Milestones, templates, repeats | 2.5b–d | M |
| A8 (built) | Intake: internal forms and triage | 2.6a | M |
| A9 (built) | Public forms and inbound email (off in production) | 2.6b–c | M |
| A10 (built) | Waiting on, field sets, questions | 2.4b | M |
| A11 (built) | Search: titles, keys, descriptions and comments, the bound on content matches; the configuration `pm.pm_bg_en`, its fixtures and the conditional startup and readiness checks, after the image with the dictionary is published and production's Postgres runs it (decision 841) | 2.7b, 2.7f | L |
| A12 (built) | Inbox, preferences, digest, retention on Platform notifications; mentions; recipient lists; My Work's "Waiting on me" (decision 849) | 2.7a (that section), 2.7c–e | L |
| A13 (built) | Reviews | 2.8 | L |
| A14 (built) | Scheduling engine and working calendars | 3.1a | M |
| A15 (built) | Timeline and date changes (SVAR) | 3.1b–c | L |
| A16 (built) | Goals, initiatives, roadmap | 3.2 | L |
| A17 (built) | Calendar view | 3.3a | M |
| A18 (built) | Calendar sync and read-back (off in production) | 3.3b–c | M |
| A19 (built) | Estimates, time entries, timers | 3.4a–b | L |
| A20 (built) | Timesheets, rates, totals, export | 3.4c–d | L |
| A21 (built) | Capacity, time off, workload, ways to rebalance | 3.5 | L |
| A22 (built) | Analytics and time waiting | 3.6a–b | L |
| A23 (built) | Forecasting and dashboards | 3.6c–d | L |
| A24 (built) | Pages and the tree | 4.1a | M |
| A25 (built) | The collaboration server, the editor, the `collab` service and Caddy route | 4.1b | L, SIGNIFICANT |
| A26 (built) | Page mentions, embeds, links, comments | 4.1c–d | L |
| A27 (built) | Page versions, export (item rich text came with A12d, page search with A11d) | 4.1e–g | L |
| A28 (built) | Live views and presence | 4.3b–c | M |
| A29 (built) | Canvas: the kind, schema, binding, editing | 4.2a–b | L |
| A30 (built) | Work items on the canvas, tidy up, versions, export | 4.2c–d | L |
| A31 (built, in three parts; file names in search came with A32) | Files: storage, the file check, uploads, attachments on items and comments | 4.4a–b | L |
| A32 (built, in eight parts) | Attachments on pages and canvases, allow and re-check, a check's evidence | 4.4c | M |
| A33 (built, in five parts; files on a result and the filed PDF came with A32) | Checklists, records, sign-offs, PDFs | 4.5 | L |
| A34 (built, in ten parts) | Electrical design | 4.6 | L |
| A35 (built, in five parts) | Automation engine | 5.1a–b | L |
| A36 (built, in four parts) | Automation triggers, actions and builder, and the rules as a flow | 5.1c–d | L |
| A37 (built) | Public API v1, idempotent requests, webhooks, project-restricted keys | 5.2 | L |
| A38 (built, in five parts; Microsoft Teams, its 5.4c, is a later choice) | Slack and comment by email | 5.4 | L |
| A39 (built, in five parts) | Importers: framework, CSV, Jira | 5.5a–b | L |
| A40 (built, in two parts) | Linear importer (new) | 5.5c | M |
| A41 (built) | Perf: the scale seed's module data, the remaining plan checks, latency scenarios, the Redis and memory measurement | H2 to H5 | M |
| H (built but for what a person runs, in twelve parts) | The module's hardening gate before internal workspaces use it daily: Islestone's H-gate checks that apply, the manual screen-reader pass Islestone never ran (its script is written, not run) | H1 to H5 | M |

As built (A1):
- **The model.** `prisma/schema/pm-work.prisma`, every declaration
  `@@schema("pm")`: Islestone's 2.1 tables (`Team`, `WorkflowState`,
  `Project`, `ProjectKeyPrefix`, `ProjectKeySequence`, `WorkItemType`,
  `WorkItem`, `WorkItemKeyAlias`, `WorkItemRelation`, `Label`,
  `WorkItemLabel`, `PmComment`, `WorkItemWatcher`, `WorkItemLink`) and three
  enums, with only the columns 2.1 owns: a later area adds its own (cycles,
  milestones, estimates, goals and the rest) in its own migration. Back
  relations on `Tenant`, `TenantMembership` and `User` carry the `pm` prefix.
  An item's description and a comment's body are stored as Islestone's 4.1g
  pair from the first row: the plain-text projection and the item-text
  document, both encrypted (`ENCRYPTED_FIELDS`), sanitised by F2b's
  `sanitizeItemTextDocument`.
- **Migration `20261218210000_pm_work_core`**: the generated statements with
  `COLLATE "C"` on every `sortKey` and the parent link `DEFERRABLE INITIALLY
  DEFERRED`; key bookkeeping (prefixes, sequences, aliases) takes no DELETE
  from `app_user`; the three canonical policies and the module's RESTRICTIVE
  `module_visibility` on every table; the relation CHECKs (never one item to
  itself, `RELATES` stored once, smaller id first), one default state per
  team, one workspace label per name, positive numbers and versions; and the
  trigger `pm.workflow_state_category_immutable`. Each is read from the
  catalogue and proved by behaviour in `tests/integration/pm-work-core.test.ts`,
  which also holds every table's two-workspace isolation.
- **A member's removal.** The assignee key is RESTRICT, so PM's hook in
  `MEMBER_REMOVAL_HOOKS` (`src/lib/modules/pm/member-removal.ts`, a SEAM;
  `src/app-layer/usecases/pm/member-removal.ts`) holds the items assigned to
  the person in id order before their membership, and then unassigns them, each
  version increased, one `WORK_ITEMS_UNASSIGNED_ON_MEMBER_REMOVAL` entry by
  count. It adds `PM` to the transaction's `app.held_modules` for its own
  statements, so the rows are reached when the remover's context does not
  hold PM, and puts the setting back.
- **The guards it met.** The enum-order guard reads schema-qualified types
  (`pm.WorkItemPriority` beside `public`'s `WorkItemPriority`, the task
  engine's `@@map`); the isolation forward-lock, the person-column
  classification, the calendar projection, the retention inventory and the
  audit codes' Bulgarian labels list the new tables and columns.

As built (A2a; A2 lands in four parts: a, the work configuration; b, work
items, their keys, order and relations under the graph lock; c, comments,
watchers, links and the Activity; d, the purge and rebalance jobs):
- **Teams, workflow states, types, labels and projects**, through Islestone's
  2.2 rules: a new team seeded with its six states, one live default and at
  least one live Done and one live Cancelled kept, a state's delete moving its
  items to a named state of the same team, a label's delete detaching it in
  batches with each item's version increased, prefixes never reused, a project
  for life with its team, archive, delete and restore. The usecases are
  `src/app-layer/usecases/pm/` (`team`, `workflow-state`, `work-item-type`,
  `label`, `project`), each opening its transaction through `runInPmContext`;
  the repositories `src/app-layer/repositories/pm/`; the pure rules
  `src/app-layer/domain/pm/` (copied: the fractional index, keys, workflow
  categories, type icons).
- **Keys** (the module map, section 5): reads `pm_projects.view`; teams,
  workflows, types and labels `pm_admin.manage`; projects
  `pm_projects.create`, `.edit` and `.archive`
  (`src/app-layer/policies/pm/work-config.ts`). Each route under
  `/api/t/:slug/pm/` is a literal `requirePermission` of its key; the usecase
  asks the module gate and the key again (`assertPm`), and a refusal writes
  `AUTHZ_DENIED`. Visibility is the person's module role
  (`src/app-layer/policies/pm/project-visibility.ts`): OWNER, ADMIN, MEMBER and
  VIEWER see every live project, anyone else none until grants arrive.
- **Notices**: a project's writes record `project` notices and a moved or
  relabelled item `workItem` and `workItemPart` notices, each resolved before
  the commit by the repository's own resolver
  (`src/app-layer/repositories/pm/work-item-notices.ts`).
- **Departures from Islestone**: a team's and a type's name taken is a 409
  (`TEAM_NAME_TAKEN`, `TYPE_NAME_TAKEN`) from the usecase, where Islestone
  left it to the unique index; a workflow state's route refuses a state of
  another team than the one in its path (404), which Islestone's route did not
  check.

As built (A2b, work items, their keys, order and relations under the graph
lock):
- **Work items**: create, read (by id and by key, a retired prefix or a moved
  item's old key answering `redirected`), the list under 2.2's filters with
  its cursor, edit, state, assign, delete with the live sub-items under one
  `deletionId`, restore of exactly that group, the Deleted view and an item's
  sub-items, through Islestone's 2.2 rules and 4.1g's item text (a document,
  or a plain string converted by its lines, never as Markdown). The usecases
  are `src/app-layer/usecases/pm/work-item.ts` and `work-item-shared.ts`, the
  repository `src/app-layer/repositories/pm/WorkItemRepository.ts`.
- **Locks and queues**: a create claims the project's next number in the
  project's sequence queue; one with a parent also waits its workspace's turn
  in the graph queue and takes the graph lock first
  (`src/app-layer/usecases/pm/{project-sequence-queue,work-item-graph-queue,work-item-graph-lock}.ts`,
  on F2's one `write-queue.ts`). A restore waits in the project's queue and
  takes the sequence row before the group's rows, giving a restored row whose
  kept place a live row now holds a new one between its old neighbours.
- **Versions**: every write that changes what an item shows is a versioned
  write; a title or description change without `If-Match` is a 428, a stale
  version a 409 `VERSION_CONFLICT` carrying the current row.
- **People**: an assignee is an ACTIVE member whose resolved PM role is one
  that may be named (`PmMemberRepository.lockActiveUserIds`, read
  `FOR KEY SHARE` after the item); anyone else is a 400 `NOT_A_MEMBER`.
- **Keys**: reads `pm_work_items.view`; create, edit, assign and delete their
  own keys (`src/app-layer/policies/pm/work-item.ts`); restore and the Deleted
  view `pm_work_items.delete`. Eight routes under `/api/t/:slug/pm/work-items`.
- **Indexes and plans**: Islestone's three cross-project list indexes
  (migration `20261218220000_pm_list_scale_indexes`: the workspace in manual
  order, a person's items, the due date) and fifteen plan-checked queries with
  Islestone's budgets (`tests/pm-perf/plan-checked-queries.ts`). The scale
  seed writes the configuration through the usecases and the items in bulk
  (`scripts/pm-seed-scale/work.ts`: Islestone's state mix, assignees by a Zipf
  rank, creators evenly, half dated), then `VACUUM (ANALYZE)`, because the
  nightly checks plans straight after the seed.
- **Moves, relations, labels and bulk acts** (the second half): a reorder
  (a new sort key between neighbours, no new version), a board drop (state and
  place in one transaction), a re-parent under the graph lock (cycles and the
  five-level depth refused), and a move to another project carrying the live
  subtree, each row renumbered from the destination's sequence with its old
  key kept as an alias, another team's states mapped by category and its
  labels taken off (`work-item-moves.ts`); BLOCKS, RELATES and DUPLICATES
  relations under the graph lock, a BLOCKS cycle refused by a recursive query
  over every edge, a duplicate moved to its team's cancelled state and never
  chained (`work-item-relations.ts`, `WorkItemRelationRepository`); an item's
  labels added, removed or replaced as a whole under one version
  (`work-item-labels.ts`); and delete, assign, state and due date over at most
  100 items, locked in id order before they are read, each id answered `ok`
  or `not_found` (`work-item-bulk.ts`). Routes: `…/move`, `…/relations`,
  `…/labels` and `bulk/{delete,assign,state,due}`.
- **Departures from Islestone**: a parent in another project, a label of
  another team, a self-relation and a bulk act past 100 items are refused
  with reasons (`PARENT_IN_OTHER_PROJECT`, `LABEL_OF_ANOTHER_TEAM`,
  `SELF_RELATION`, `BULK_TOO_LARGE`), where Islestone's carried none; an
  item's labels can be replaced as a whole by a person (PUT), which Islestone
  offered only to the public API;
  every later area's branch (field sets, reviews, estimates, goals, mentions,
  calendar sync, automation, search vectors, watchers) waits for its area.

As built (A2c, comments, watchers, links and the Activity):
- **Comments** on an item (`work-item-collab.ts`, `WorkItemCollabRepository`):
  item text stored encrypted beside its projection, a page of live comments
  newest first; the author edits; the author or one who administers the module
  (`pm_admin.manage`) deletes, an administrator's delete of another person's
  comment audited `COMMENT_MODERATED`; a refusal past the key writes
  `AUTHZ_DENIED` (`refusePm`). The rule is `src/app-layer/policies/pm/comment.ts`
  (`commentAffordances`). Mentions are A12d's.
- **Watchers**: a reader watches or stops (`pm_work_items.view`); watching
  another person takes `pm_work_items.edit`; a watcher is an ACTIVE member
  holding a role in the module, read `FOR KEY SHARE` after the item.
- **Links**: a URL, pull request or commit, an http(s) location percent-encoded
  rather than decoded; removal scoped to its item. A page link arrives with
  pages.
- **The Activity**: an item's `WORK_ITEM_*` audit entries and its live
  comments merged newest first, one keyset page, on
  `AuditLog(tenantId, entityId, createdAt)` (decision 846: built CONCURRENTLY
  by `VM apply` -> `audit-entity-index` before the release whose migration,
  `20261218230000_audit_log_entity_index`, says IF NOT EXISTS).
- **The seed and the plans**: the scale seed writes up to four comments an
  item, under the workspace's own key, and "detail: comments" joins the plan
  checks with Islestone's budget.
- **Notices**: `tests/guards/pm-change-notice-seams.test.ts` gains its third
  rule, every module writer of a noticed table records a notice, with two
  exemptions and their reasons (a restore's re-placed row, and a member
  removal's unassignment in Platform's transaction).

As built (A2d, the purge and the rebalance):
- **A module's nightly jobs go through a Platform fan-out.** A module job runs
  for one workspace and only while it holds the module, and the registry
  refuses one naming no workspace, so a module cannot schedule a sweep. The
  manifest names `nightlyJobs`; `module-maintenance-dispatch` (03:25 UTC)
  enqueues each once a day for every live workspace holding the module
  (`listWorkspacesHoldingModule`, at most 5,000, a pass past it logged), its
  job id naming the job, workspace and day, so a second pass enqueues nothing.
- **The purge** (`pm-work-item-purge`, `work-item-purge.ts`): items deleted
  more than 30 days ago in batches of 500, each batch and the rows naming one
  of them as a parent locked in id order, a surviving child detached first;
  then each project deleted more than 30 days ago with all its items. One
  counts-only `WORK_ITEM_PURGED` a run. A project somebody recorded time in
  leaves a tombstone (A20f).
- **The rebalance** (`pm-work-item-sortkey-rebalance`): each project holding a
  key past `SORT_KEY_REBALANCE_LENGTH` (asked one project at a time, an
  index-only probe each), its whole order read first, deleted rows included,
  then every row locked in id order and rewritten; no version moves.
- **Plans and notices**: three plan checks with Islestone's budgets; the purge's
  two deletes and the rebalance's rewrite are exempt from the notice rule, no
  view showing what they change.

As built (A3a; A3 lands in four parts: a, the data layer, the list and the
create dialog; b, the detail; c, the board; d, My Work):
- **The pages.** `/pm/work-items` (every item the reader sees) and
  `/pm/projects/<key>` (one project's), both `WorkItemsView` on
  `EntityListPage`, and `/pm/projects`, the projects the reader sees. Each
  reads its context on the server (`pmWorkItemPageContext`: `getTenantCtx`,
  then `getPmWorkItemViewConfig`); a refusal is a 404. The rail gains Work
  items and Projects, each behind its key.
- **One configuration, one roster.** The view configuration (projects,
  teams, live states, types, labels) is read once on the server, so filter
  options never depend on which rows a page loaded; the pickers read
  `GET /pm/members`, the ACTIVE members holding a module role that sees the
  projects (`PmMemberRepository.listNameable`, the rule every write that
  names a person asks). What the page offers is `workItemAffordances`, the
  keys the usecases assert, asked on the server; no component asks a role.
- **One query, one cache.** `useWorkItemList` (cursor pages through
  `useSWRInfinite`, registered with `work-item-cache.ts`) and
  `useWorkItemMutations` (optimistic with rollback, `If-Match` on every
  versioned write through `pmSend`, a version conflict retried once when the
  fields it changes did not move, deletes through the undo toast) are
  Islestone's, cut to A2's writes. The live placement is A28b's.
- **Filters in the address.** The shared filter system over the server
  page's `searchParams` (`serverFilters`), so the first render of a
  navigation reads the page it lands on: category, state (on a project's
  page), priority, type, label, assignee, project and the due windows.
- **The create dialog.** A2's fields; the description is written in the
  item-text editor since A12d. A refused create keeps the text and shows the
  server's sentence.
- **Copy** is `modules.pm.workItems.*` and `modules.pm.nav.*`, English and
  Bulgarian.

As built (A3b, the detail):
- **One detail, two frames.** `WorkItemDetail` is the item's page at
  `/pm/work-items/<key>` (read by key on the server; an old key from a move
  redirects to the current one, a missing or unseen item is a 404) and the
  sheet a list row opens, so the list keeps its place. Both read the item
  through `useWorkItem`, registered with the work-item cache, so a write in
  either places the row in every mounted list.
- **What it shows.** The title (edited in place, saved on the version read),
  the state, assignee, priority, type, due and start dates, labels, the
  description (in the item-text editor since A12d), sub-items, blocks
  and blocked-by relations, links, watchers, comments and the activity. An
  archived project's item is read-only; a reader gets disabled pickers and no
  editors.
- **Comments carry their affordances.** `listComments` answers each
  comment's `affordances` (`commentAffordances`, the rule the edit and
  delete usecases assert), so the panel offers Edit and Delete only where the
  server would take them. A delete goes through the undo toast.
- **The draft keeps its basis.** A title edit that has started follows the
  server only while untouched (`draftBasis`), and is saved on the version it
  started from; a conflict shows the server's row with the toast.
- **Copy** is `modules.pm.workItems.detail.*`, `.activity.*`, `.relation.*`
  and `.subItems.*`, English and Bulgarian.

As built (A3c, the board; owner decision 847: Islestone's board is ported with
pragmatic-drag-and-drop):
- **The board.** "List / Board" on the work-item views, remembered per view in
  the browser with the board's swimlanes. A project's board has one column per
  live state of its team, grouped by category; the workspace's has one column
  per category, a drop taking the item's own team's default state of it. Each
  column reads the shared list query with its own state, so a move is in the
  list and the detail at once. The board and its library load only when the
  board opens (`next/dynamic`), so the list's first load carries neither.
- **Moving a card.** By pointer (`@atlaskit/pragmatic-drag-and-drop` 4.0.0,
  its hitbox 3.0.0 and auto-scroll 3.2.1, Apache-2.0, exact versions), by
  keyboard (Space to pick up, the arrows, Space to drop, Escape to cancel,
  every step announced in a named live region), or by the card's "Move to"
  menu. A move is the module's one move route (`POST …/move`, the new state
  and the neighbour it landed beside, `If-Match`), shown at once from the
  client's fractional key and replaced by the server's answer; a refused move
  rolls back with the server's sentence. The moved card holds focus until the
  person moves it.
- **Swimlanes** by assignee, priority, type, label or project. A drop across
  lanes changes the assignee (with the assign key), the priority or the type;
  label and project lanes are fixed. Lanes for cycles, milestones, waiting on
  and custom fields arrive with their areas.
- **Copy** is `modules.pm.workItems.board.*`, `.layout.*` and `.lanes.*`,
  English and Bulgarian.

As built (A3d, My Work and the home):
- **The home is My Work** for a reader of work items (`pm_work_items.view`);
  anyone else who reaches the module sees its name, as F1 left it. The page
  asks the module's own key first, as the access route does.
- **Four sections**: assigned to me, created by me, watching and due soon
  (open, overdue or due within `DUE_SOON_DAYS`), each its own read of the
  shared list query under one filter toolbar, with its count, its own empty
  state and an explicit "Load more". Closed categories are hidden unless the
  category filter names some. "To review" and "Waiting on me" are Islestone's
  2.7a, which builds on reviews (A13) and waiting on (A10a).
- **Copy** is `modules.pm.workItems.myWork.*`, English and Bulgarian.

As built (A4a, settings: teams, workflows, types and labels):
- **The module's section of the admin console** (decision 822): the pages
  `admin/pm` (sections and counts), `admin/pm/teams`, `admin/pm/teams/[teamId]`
  (the team's workflow), `admin/pm/work-item-types` and `admin/pm/labels`,
  behind the module gate in the section's layout. Each page asks the module's
  `pm_admin.view` through `ADMIN_PAGE_REQUIREMENTS`, whose PM rows admit
  every product membership role (`LAYERED_ADMIN_SECTION_ROLES`, beside the
  edge's refused confined roles in `layered-admin-section.ts`), so the
  person's role in the module decides, never their inflect role.
- **Writes are A2's routes** (`pm_admin.manage`). Each page hands its
  component `workConfigAffordances`, asked on the server, and the component
  offers a write only where it is true. Deletes (a team, a state with the
  state its items move to, a label) go through the undo toast; a refusal is
  shown as the server words it (`reason`).
- **Cut to A2**: names only (icon, colour and order stay the API's); no
  estimate unit, field sets, review steps or Question preset, which arrive
  with their parts.
- **Reaching it**: the admin landing lists the section through the
  manifest's `adminNavigation` for a holder of `pm_admin.view`; a module
  Admin whose inflect role the console landing refuses reaches it from the
  module's home, which links it for the same key.
- **Copy** is `modules.pm.settings.*` and two back labels
  (`common.parentLabels.pmSettings`, `pmTeams`), English and Bulgarian.

As built (A4b, projects):
- **`admin/pm/projects`**: every project, archived ones included, with its
  key prefix and team; create, rename, archive behind a typed confirmation
  (the key prefix, `TypedConfirmModal`) and unarchive, on A2's routes and
  their keys (`pm_projects.create`, `.edit`, `.archive`). Delete and
  restore came with f5; a key-prefix change stays the API's. The landing page counts live projects.
- **One create dialog** (`ProjectCreateDialog`): a team, a name and an
  upper-case key prefix; with no team it refuses to submit and links the
  module's Teams settings only when the server handed the link
  (`pm_admin.view`). The Projects page offers the same dialog to a holder of
  `pm_projects.create` (`mayCreateProject`, asked on the server) and reads the
  page again after a create.
- **Cut to A2**: no due date, initiative, custom fields, rates or templates;
  each arrives with its part.

As built (A5a, custom fields and saved views: the model, the usecases and
the routes):
- **The model.** `prisma/schema/pm-fields.prisma`, in `pm`: Islestone's 2.4
  tables `CustomField`, `CustomFieldOption`, `CustomFieldValue` and
  `SavedView` with their three enums, migration
  `20261219200000_pm_custom_fields_and_views` (COLLATE "C" on both sort keys,
  the value's one-column CHECK, the checkbox and text caps, one value per item
  and field, row-level security with `module_visibility`). A value carries its
  item's and its field's project in both composite keys, so a move to another
  project clears the moved items' values first; a person value names a member
  through a NO ACTION key, cleared by the module's member-removal hook after
  the same id-ordered lock as the unassignment (`lockItemsNamingMember`).
- **Fields** are defined under `pm_projects.edit` (Islestone's decision 58)
  and read under `pm_projects.view`, under `/pm/projects/:projectId/custom-fields`:
  eight types, a type that never changes, archived and never deleted, options
  archived or deleted while no value holds them (`OPTION_IN_USE`), at most 50
  fields a project and 200 options a field.
- **Values** are written under `pm_work_items.edit`
  (`PUT /pm/work-items/:workItemId/custom-fields/:fieldId`, `If-Match`
  optional): one versioned write, then the rows replaced, audited by naming
  the field, never the value. The detail read answers `customFields`.
- **Saved views** under `/pm/views`, on the `pm_views` keys: personal or
  shared, a VIEWER saving only personal ones, only the creator changing one,
  a module Admin (`pm_admin.manage`) deleting another person's shared view as
  `SAVED_VIEW_MODERATED`. The configuration (`PmSavedViewConfigSchema`) names
  exactly what the module's views have today: the work-item filters and a
  field's `cf.<id>`, the manual and recently changed orders, the board's
  lanes, the list and board layouts. A stored configuration that no longer
  parses reads as the defaults.
- **Cut to A5a**: the list's sorts by created, due date, priority, key and a
  field (with the priority rank and the sort indexes), the field filters and
  the values on list rows are A5b's; the field manager, the values on the
  detail, the columns, lanes and the views menu are A5c's; field sets (A10),
  a create's initial values and templates' values (A7) arrive with their
  parts.

As built (A5b, the list's sorts and field filters):
- **Sorts.** The list route's `order` is a named sort, `manual`, `updated`,
  `created`, `due`, `priority` or `key` (`src/lib/pm/work-items/list-sorts.ts`,
  each with its default direction), or `cf:<fieldId>`; `dir` is `asc` or
  `desc`. A named sort is the multi-column keyset of `src/lib/pm/pagination.ts`
  (`listSortSpec`, nulls last); a field's is `listByCustomField` (the value
  rows in value order, a select by its option's order, then the items with no
  value, read by id once). A field of a type that cannot be sorted is 400
  `FIELD_NOT_SORTABLE`.
- **`priorityRank`** on `pm."WorkItem"` (migration `20261219210000_pm_list_sorts`),
  URGENT 1 to NONE 5, written only by the trigger `work_item_priority_rank` on
  every insert and on any update of either column, because Postgres orders
  the enum by declaration (NONE first). The sorts read
  `[tenantId, projectId, createdAt|dueDate|priorityRank, id]`, the key sort
  the unique `(tenantId, projectId, number)`.
- **Field filters.** Each `cf.<fieldId>` query parameter is read apart from
  the strict query schema (`splitListQuery`) and parsed against its field by
  `resolveListCustomFields` (`usecases/pm/list-custom-fields.ts`): an unknown
  field is 400 `UNKNOWN_FIELD`, an operator its type does not take a 400, at
  most 10 a query. A negative condition includes empty values.
- **Rows** of a one-project list carry their values (`customFields`, by
  field id), read with the rows; a list across projects reads none, as fields
  show only on a project's page.
- **Saved views** store every named sort and `cf:<fieldId>`.
- **Performance.** Islestone's seven plan checks of the sorts and field
  filters, its budgets unchanged; the scale seed gives each project
  Islestone's five fields and each item a value of each with chance 0.6.
- **Cut to A5b**: the list's sort and filter controls, the columns, the
  lanes and the client cache's ordering of the new sorts are A5c's.

As built (A5c1, the field manager and the values on the detail):
- **The field manager** (`src/components/pm/work-items/fields/CustomFieldsManager.tsx`,
  loaded on demand) on a project's page and on each live project of the
  module's settings → Projects, offered on `manageCustomFields`
  (`pm_projects.edit`, asked on the server in `workItemAffordances`): create a
  field and a select's options, rename, reorder, archive and restore, add and
  archive options, and remove an unused option through the undo toast. Closing
  it on a project's page refreshes the page, so its configuration carries the
  new fields.
- **The view configuration** of a project's page carries that project's live
  fields (`getPmWorkItemViewConfig(ctx, { projectKeyPrefix })`); a page across
  projects carries none.
- **The detail** (page and sheet) shows the item's project's live fields,
  read from the API wherever it opens (`useProjectCustomFields`), each through
  `CustomFieldInput` by type, and writes one value with `If-Match`
  (`useWorkItemMutations().setCustomField`), optimistic and rolled back on a
  refusal. A row from a list across projects carries no values and never
  clears a detail's.
- **Cut to A5c1**: the list's sort control, the field columns and filters are
  A5c2's; the field lanes are A5c3's, the saved-views menu and page A5c4's; the
  per-type field rules are A10's.

As built (A5c2, the list's sort control and the field columns and filters):
- **The sort control** beside the layout toggle (list layout only): the named
  orders of `LIST_SORTS` and, on a project's page, each live sortable field
  (`cf:<id>`), sent as the list's `order`. It is remembered per view in local
  storage (`inflect:pm:work-items:sort:<view>`); a remembered field sort whose
  field is gone falls back to the manual order. The page reads no rows until
  the remembered layout and sort are known, so a view never reads a list in an
  order it will not show.
- **Field columns**: one per live field on a project's page (`cf:<id>`),
  hidden until the person turns it on in the columns gear, the value read
  through `customFieldText`; a URL value is a link.
- **Field filters**: one per live field, kept in the address as `cf.<id>` and
  sent to the server as the list's `cf.<id>` condition
  (`customFieldFilterParam`); the client never decides a field condition, so a
  changed row in a filtered list is the server's to place (`rowBelongs`
  answers unknown).
- **Placement**: the cache places a changed row itself only in the manual
  order and in recently changed first (`clientOrdered`); in any other order a
  row keeps its place until the list is read again. A write's answer carries no
  field values, so the cache keeps the values the row was read with.

As built (A5c3, the board's field lanes):
- **Field lanes**: on a project's page the board's swimlanes also offer each
  live laneable field (`cf:<id>`: a select, a multi-select, a person, a
  checkbox; `isLaneableField`), headed by option names, a member's name or
  "Checked", with the "No value" lane last. A multi-select's row sits in the
  lane of its first option in option order (`customFieldLaneKey`). A stored
  lane naming a field that is gone, archived or not laneable reads as no
  lanes (`laneByOf`).
- **Moves**: a drop or a keyboard move across a select's, a person's or a
  checkbox's lanes sets the value through the field write (`PUT
  /pm/work-items/:id/custom-fields/:fieldId`, `If-Match`), for a person who
  edits work items; a multi-select's lanes are fixed, as labels' are.
- **Saved views** store a field lane (`laneBy` `cf:<id>`).
- **Cut to A5c3**: the saved-views menu and the Views page are A5c4's.

As built (A5c4, the saved-views menu and the Views page):
- **The views menu** on the Work items page and a project's page
  (`SavedViewsMenu.tsx`, data `use-saved-views.ts` over A5a's `/pm/views`
  routes): pick a view to apply it (its filters, search, sort, layout,
  swimlanes and visible columns), save the current state as a personal view
  or, with `pm_views.share`, a shared one, update or rename the applied view
  when it is the reader's own, and delete it through the undo toast (a module
  Admin also deletes someone else's shared view). What it offers is
  `savedViewAffordances`, asked on the server by the page
  (`pmWorkItemPageContext().savedViews`); a reader without `pm_views.view` gets
  no menu. The server decides again on every write.
- **The Views page** (`/pm/views`, in the module's rail behind
  `pm_views.view`): every view the member can see, their own personal ones and
  every shared one in a scope they see, each linking to its page with
  `?view=<id>`, which applies it once it has loaded. A caller without the key
  gets the page's 404.

As built (A6a, cycles, schedules and the transition record):
- **Model** (`prisma/schema/pm-cycles.prisma`, migration
  `20261219220000_pm_cycles_and_transitions`): `Cycle` (a team's, numbered,
  an optional name, inclusive dates, `fromSchedule`, closed once by
  `completedAt`; the exclusion constraint `Cycle_no_overlap` keeps a team's
  cycles apart), `CycleSchedule` (one per team: length, first start, upcoming
  count, where unfinished items go) and `WorkItem.cycleId`, a composite key to
  a cycle of the item's own team, RESTRICT. Row-level security with the
  module policy on all three.
- **The transition record** (`WorkItemTransition`): written ONLY by the
  SECURITY DEFINER trigger `pm.work_item_transition_record`, one row on every
  insert and on every change of state, cycle, project or deletion, each the
  item's picture after the change and the category before it
  (`fromStateCategory`, NULL on the insert row; Islestone's decision 310 taken
  at once). `app_user` holds SELECT alone. No key to the item: the rows
  outlive its purge. The record starts at the migration; the partial indexes
  `WorkItemTransition_completions` and `_creations` serve the later reads.
- **Usecases** (`usecases/pm/cycle.ts`) and routes: `GET`/`POST /pm/cycles`,
  `GET`/`PATCH`/`DELETE /pm/cycles/:id`, `GET`/`PUT
  /pm/teams/:id/cycle-schedule` under `pm_cycles.view` / `.manage`, and `PUT
  /pm/work-items/:id/cycle` under `pm_work_items.edit` (a single-field
  versioned write; another team's cycle a 400, a completed one 409
  `CYCLE_COMPLETED`). A one-off cycle ends today or later, lasts at most 112
  days and overlaps none of its team (409 `CYCLE_OVERLAP`), under the team's
  cycle lock; only an upcoming cycle is deleted, its items taken out first;
  saving an enabled schedule replaces its own empty upcoming cycles and fills
  the current window and the upcoming ones. Status is derived, "today" the
  date in `NOTIFICATIONS_TZ` through the clock seam. A move to another team
  clears the cycle in the same `UPDATE`.
- **Seed and plan checks**: 26 fortnightly cycles a team, half closed,
  and about half of the items in one; "counts: cycles" and "cycle delete:
  its items" at Islestone's budgets.
- **Cut to A6a**: the burn-up and the nightly rollover are A6b's; the Cycles
  pages and an item's cycle in the views are A6c's.

As built (A6b, the burn-up and the rollover):
- **The burn-up** (`GET /pm/cycles/:id/burn-up`, `pm_cycles.view`;
  `getCycleBurnUp`): one point a day from the cycle's start to the earlier of
  its end and today, each the items in scope, started (or done) and done at
  the day's end in `NOTIFICATIONS_TZ`, computed on every read by the pure
  `domain/pm/burn-up.ts` (Islestone's, cut to items; points and hours came with
  A19a) from the transition record (`WorkItemTransitionRepository`,
  the only SQL against it: the items ever in the cycle, at most 5,000 and
  `truncated` past them, then their rows up to now). Only items of projects
  the caller can see count, as in the cycle's counts; an upcoming cycle has no
  points. Nothing is stored.
- **The rollover** (`pm-cycle-rollover`, enqueued nightly per workspace
  holding PM by `module-maintenance-dispatch`; `usecases/pm/cycle-rollover.ts`,
  as the workspace's system user): per team, in one transaction under the
  team's cycle lock, it fills the schedule, closes every open cycle that ended
  before today once (`claimClose`), and moves the closed cycle's live, open
  items in live, unarchived projects to the next cycle, or out of cycles under
  `NO_CYCLE` or when none exists, a page of 500 at a time locked in id order,
  each move versioned and audited `WORK_ITEM_CYCLE_CHANGED` (reason
  `rollover`), then one counts-only `CYCLE_COMPLETED`. No bell, mail or
  automation event (the module has no automations yet). A second run the same
  day closes and moves nothing.
- **The seed's history** (`scripts/pm-seed-scale/history.ts`, Islestone's
  3.6a step cut to the record's columns): each workspace's record replaced by
  a back-dated year ending on every item's current picture, about four rows
  an item, verified on every run (each item's last row its picture, each
  row's category before it its previous row's). With one row an item the
  burn-up's reads would scan the whole table.
- **Plan checks**: "cycles: the burn-up's items and rows" at Islestone's
  budgets, and the rollover's page read beside "cycle delete: its items".

As built (A6c1, an item's cycle in the views):
- **The list's filter** (`cycleId` on `GET /pm/work-items`, in the filter
  keys and a saved view's filters): cycle ids and `none`, comma-joined, and
  `current`, which the usecase turns into the ids of the cycles current today
  (each team's) before the repository builds its `where`. The placement rule
  decides ids and `none` from the row and leaves `current` to the server.
- **The view configuration** carries every team's cycles (`viewCyclesInTx`,
  none without `pm_cycles.view`), for the filter's options, the column and
  the pickers; the client indexes them (`cycleById`, `openCyclesOfTeam`).
- **The item's cycle**: the detail's Cycle picker (the team's cycles that
  take items, the held one kept when it has completed) through `PUT
  /pm/work-items/:id/cycle` with `If-Match`; the create dialog's Cycle field,
  and `cycleId` on a create (`assertCycleTakesItems`: the project's team's, not
  completed); the list's Cycle column, hidden by default. The item row
  carries `cycleId`.
- **Cut to A6c1**: the Cycles pages and a cycle's page are A6c2's; board
  lanes by cycle are A6c3's.

As built (A6c2, the Cycles pages):
- **Cycles** (`/pm/cycles`, in the module's rail behind `pm_cycles.view`;
  `CyclesView`): one section per team, its current cycle with scope, started,
  completed, days left and a progress bar, then its upcoming and completed
  cycles, each linking to its page. A reader the server offers
  `manageCycles` gets the team's cycle schedule, "New cycle" and Delete on an
  upcoming cycle, through the undo toast.
- **A cycle's page** (`/pm/cycles/[cycleId]`; `CycleView`): the shared list
  and board scoped to the cycle and its team (`WorkItemsView` with
  `scope.cycleId`, so the list reads `cycleId` and `teamId`, offers no cycle
  filter, and a new item joins the cycle), with the cycle's figures and its
  burn-up above (`summary`, the list page's KPI slot): the chart from the
  shared chart platform and the same points as a table. Edit and, while
  upcoming, Delete for `manageCycles`. An unknown or invisible cycle is a 404.
- **The server reads** (`src/lib/pm/server/cycle-pages.server.ts`): the cycles
  or one cycle first, so a refusal is the 404 before anything else is read;
  then the view configuration and the affordances.
- Islestone's measure switch (points and hours) came with estimates (A19);
  the cycle's forecast is not ported: it lands with its own area.

As built (A6c3, the board's cycle lanes): "By cycle" among the board's
swimlanes and a saved view's (`laneBy: 'cycle'`), the lanes the cycles
present among the loaded cards, oldest first, and "No cycle" last. A move
across lanes is the item's versioned cycle write (`PUT
/pm/work-items/:id/cycle`); the server refuses another team's cycle or a
completed one, and the card returns to its lane.

As built (A7a, milestones):
- **Model** (`prisma/schema/pm-planning.prisma`, migration
  `20261219230000_pm_milestones`): `Milestone` (a project's: a name unique in
  the project, an optional date-only due date, `sortKey` in the C collation)
  and `WorkItem.milestoneId`, a composite key to a milestone of the item's own
  project, `NO ACTION`, so a workspace's or project's cascade passes while a
  plain delete of a named milestone is refused. Row-level security with the
  module policy. The transition trigger now records the item's milestone too
  (`WorkItemTransition.milestoneId`, in its `UPDATE OF` list).
- **Usecases** (`usecases/pm/milestone.ts`, Islestone's without its import,
  calendar sync, automation event and field-set check) and routes: `GET`/`POST
  /pm/projects/:id/milestones` and `GET`/`PATCH`/`DELETE
  /pm/projects/:id/milestones/:milestoneId` under `pm_projects.view` /
  `.edit` (Islestone's decision 72), and `PUT /pm/work-items/:id/milestone`
  under `pm_work_items.edit` (a single-field versioned write; another
  project's milestone a 400). Every milestone write takes the project's row
  lock; an archived project's are read-only. Progress and "late" are derived
  on each read (`domain/pm/progress.ts`: scope leaves cancelled items out,
  "late" a past due date with open items, today in `NOTIFICATIONS_TZ`).
  Deleting one takes it off every item first, deleted ones too, at most 5,000
  (409 `MILESTONE_TOO_LARGE` above), each audited. A create takes
  `milestoneId`; a move to another project clears it in the same `UPDATE`;
  the list takes `milestoneId` (ids and `none`).
- **Seed and plan checks**: three milestones a project and about two items
  in five aimed at one, in the back-dated history too; "counts: milestones"
  and "milestone delete: its items" at Islestone's budgets.
- **Cut to A7a**: the milestone pages, the picker, the list's filter and
  column and the board's lanes are A7b's.

As built (A7b1, an item's milestone in the views):
- **The view configuration** carries the visible projects' milestones, each
  project's in its order (`viewMilestonesInTx`, none without
  `pm_projects.view`); the client indexes them (`milestoneById`,
  `milestonesOfProject`). The item row carries `milestoneId`.
- **The item's milestone**: the detail's Milestone picker (the project's
  milestones and "No milestone", shown while the project has any or the item
  holds one) through `PUT /pm/work-items/:id/milestone` with `If-Match`; the
  create dialog's Milestone field, cleared when the project changes; the
  list's Milestone column, hidden by default.
- **The list's filter** (`milestoneId`: ids and `none`, in the filter keys and
  a saved view's filters), its options the scope's milestones (named with the
  project's key on a page across projects); the placement rule decides it
  from the row.
- **The board's lanes**: "By milestone" (`laneBy: 'milestone'`, a saved
  view's too), each project's milestones in its order and "No milestone"
  last. A move across lanes is the item's versioned milestone write, offered
  only on a board of one project (`laneMovableInScope`), since a milestone is
  one project's.

As built (A7b2, the milestone pages):
- **A project's milestones** (`/pm/projects/[projectKey]/milestones`, linked
  from the project page's header for a reader of milestones;
  `MilestonesView`): each in the project's order with its due date, its
  progress (done of scope) and a "late" or "complete" mark, linking to its
  page. A reader the server offers `manageMilestones`, on a project that is
  not archived, gets "Milestone" (a new one), Move up and down (one PATCH
  naming the neighbour), Edit and Delete through the undo toast.
- **A milestone's page** (`/pm/projects/[projectKey]/milestones/[milestoneId]`;
  `MilestoneView`): the shared list and board scoped to the project and the
  milestone (`WorkItemsView` with `scope.milestoneId`, so the list reads
  `milestoneId`, offers no milestone filter, and a new item counts towards
  it), with its due date, scope, done and share done above, and Edit and
  Delete for `manageMilestones`. An unknown or invisible milestone is a 404.
- **The server reads** (`src/lib/pm/server/milestone-pages.server.ts`): the
  project by its key from the view configuration, then its milestones or the
  one milestone, and the affordances. Islestone's milestone forecast is not
  ported: forecasting lands with its own area.

As built (A7c1, item templates):
- **Model** (`prisma/schema/pm-planning.prisma`, migration
  `20261219240000_pm_item_templates`): `WorkItemTemplate` (a project's: a
  name unique in the project, a title, a description encrypted with its
  document, a type (RESTRICT), a priority, an assignee checked and never
  keyed, "due in N days" held to 0..3650 by CHECK, field values and sub-item
  titles as JSON, `sortKey` in the C collation; archived or deleted by a
  member who edits the project) and `WorkItemTemplateLabel` (cascading both
  ways). Row-level security with the module policy on both. A member's
  removal clears a template's assignee in both passes, audited by id.
- **Usecases** (`usecases/pm/work-item-template.ts`, Islestone's without the
  estimate) and routes: `GET`/`POST /pm/projects/:id/item-templates` and
  `PATCH`/`DELETE /pm/projects/:id/item-templates/:templateId` under
  `pm_projects.view` / `.edit` (Islestone's decision 71). Every save is
  checked against the project as it is (labels it may carry, an active member
  with a role in projects, live fields and options); an archived project's
  templates are read-only.
- **A create from a template** (`templateId` on `POST /pm/work-items`; the
  title and type then come from the template unless the request names
  them): the ONE projection (`domain/pm/work-item-template.ts`), the request
  winning for every field it names, what no longer fits skipped and named in
  `templateSkipped` and the create's audit entry, the template's sub-items
  made in the same transaction under the graph lock (`insertTemplateItemInTx`,
  the path A7c2's starter items take). A template's people are read
  unlocked and each person the create names is locked after its own rows, a
  removal's order. A create also takes its own field values now
  (`customFields`, written in its transaction at version 1).
- **Cut to A7c1**: project templates are A7c2's, the templates manager and
  the create dialog's picker A7c3's.

As built (A7c2, project templates):
- **Model** (`prisma/schema/pm-planning.prisma`, migration
  `20261219250000_pm_project_templates`): `ProjectTemplate`, a workspace's: a
  name unique in it, its content one document encrypted as a whole
  (`contentVersion` held to 1 by CHECK), `sortKey` in the C collation. Row-level
  security with the module policy.
- **The content** (`ProjectTemplateContentSchema`, version 1): custom fields
  with their live options, milestones with "due in N days", item templates
  and starter items with sub-items; types and labels named, never referenced;
  no person. Islestone's field rules, project due date, estimates and
  checklists join it as optional members with their areas, still version 1.
- **Usecases** (`usecases/pm/project-template.ts`) and routes: `GET /pm/project-templates`
  under `pm_projects.create` (names only, unless the viewer manages them:
  counts and archived ones too), `POST` ("Save as template", from a project,
  its open items with their open sub-items when asked; at most 256 KB, 409
  `TEMPLATE_TOO_LARGE`) and `PATCH`/`DELETE /pm/project-templates/:id` under
  `pm_admin.manage` (Islestone's decision 71: admins configure). The content is
  not edited in the browser.
- **A project from a template** (`templateId` on `POST /pm/projects`):
  applied in the create's transaction, so a failure leaves no project; the
  fields, milestones dated from today, item templates, and starter items
  through the one projection and `insertTemplateItemInTx`, each audited with
  the template. A type or label matched by name, a team's own label first;
  what matches nothing is named in `fromTemplate.skipped` and the
  `PROJECT_CREATED` entry. The new project is seen by no one else, so its
  starter items' parent links take no graph lock.
- **Plan check**: "templates: open items of a project" at Islestone's budgets.

As built (A7c3a, item templates in the browser):
- **The templates manager** (`components/pm/work-items/templates/`), opened
  from the project page's "Templates" button for a viewer who may edit the
  project (`mayManageItemTemplates`, asked on the server) on a project that
  is not archived: the project's templates, archived ones marked; create,
  edit, archive, restore, and delete through the undo toast. The description
  is written in the item-text editor since A12d, and an edit sends it only
  when it changed, so a formatted one is kept. Field values are set through
  the API.
- **The create dialog's Template picker**, offered while the project has a
  live template: choosing one fills the form, and the create sends
  `templateId` and only the fields the person then changed (a cleared one as
  cleared), so the server applies the rest, its sub-items and field values,
  and skips what no longer fits. Another project clears the template.
- Data through `data/use-item-templates.ts`; the manager's writes read the
  picker's list again.

As built (A7c3b, project templates in the browser):
- **Settings → Project templates** (`/admin/pm/project-templates`, a page of
  the module's admin section behind `pm_admin.view`; `ProjectTemplatesSettings`):
  the workspace's templates with what each holds (an unreadable one says so),
  archived ones marked; rename, archive, restore, and delete through the undo
  toast for a viewer the server offers `manageProjectTemplates`. The
  settings landing page counts them.
- **"Save as template"** on settings → Projects, for the same viewer: a name
  (the project's to start) and whether its open work items come too.
- **The project create dialog's Template picker** (shared by settings and the
  Projects page), shown while the workspace has a live template; what the
  template named and the workspace no longer holds is told after the create.

As built (A7d1, repeats):
- **The model** (`pm-planning.prisma`, migration `20261219260000_pm_repeats`):
  `WorkItemRecurrence`, one per item (CHECKs: interval 1..99, lead days
  0..30, max occurrences 2..1000, weekdays on a weekly rule only, the end after
  the first date, a hold with its reason); `WorkItem.recurrenceId` and
  `occurrenceOn`, an occurrence's date beside its rule by CHECK, one item per
  rule and date by a partial unique, and the rule link
  `ON DELETE SET NULL ("recurrenceId")`, so stopping a repeat keeps its items.
  The hold enum is `RecurrenceHold`, never "Pause".
- **One date module**, `domain/pm/recurrence.ts`, copied from Islestone's with
  its property tests (date-only, the month-end clamp from the first date, only
  the latest missed occurrence).
- **Setting a repeat** (`usecases/pm/recurrence.ts`; `GET`/`PUT`/`DELETE
  /pm/work-items/:id/recurrence`): on an item with a due date (409
  `RECURRENCE_NEEDS_DUE_DATE`), under `pm_work_items.create` and `.edit`;
  stopping under `.edit`. Whoever sets or resumes a running repeat is its
  owner; a hold keeps the owner. The request stamps the next date (after the
  first, not before today plus the lead days) and never makes an occurrence.
  The read answers the viewer's `set` and `stop`, asked on the server. Audited
  `RECURRENCE_SET`, `_UPDATED`, `_HELD`, `_RESUMED`, `_REMOVED`, `_ENDED`.
- **The job** `pm-work-item-recurrence`, a nightly job of the manifest, so
  Platform's `module-maintenance-dispatch` enqueues it once a day for every
  live workspace holding PM (`usecases/pm/recurrence-run.ts`): each due rule's
  owner is re-resolved (`resolveMemberContext`) and the copy made AS them,
  inside the workspace's graph queue, through `createWorkItemInTx` (its new
  `CreateInTxOptions`: the occurrence, the projected sub-items, the audit
  metadata) in the transaction that claims the stamped date; the source is
  projected through `templateToCreateInput`, its start date kept at its
  distance from the due date. An owner gone is `OWNER_NOT_ACTIVE`, without the
  create key or the project `OWNER_NOT_PERMITTED`, a deleted source
  `SOURCE_DELETED`, an archived project `PROJECT_ARCHIVED`, each written as the
  workspace system user naming the owner; never a copy as the system user.
- **Rows** carry `recurrenceId`, `occurrenceOn` and `repeats` for the series
  mark (A7d2). Islestone's goal, estimate, waiting on and field-set copies
  arrive with those areas.
- **The tenant purge**: an item and its repeat reference each other, so
  `deletionOrder` (`tenant-purge.ts`) now breaks a cycle at a table on it that
  the others let go, never at a table the cycle references (it took
  `TenantMembership`, which an assigned item holds).

As built (A7d2, repeats in the browser):
- **The detail's Repeat row** (`detail/RepeatControl.tsx`): the rule in one
  line, its next copy or why it is on hold, and for a viewer the read's
  `viewer` admits, set or change it (one PUT with what the dialog states),
  put it on hold or resume it (resuming makes them its owner), and stop it
  through the undo toast. An item with no due date says it needs one. A copy
  names its date and links to the item where the repeat was set.
- **The series mark** beside a list row's title: "Repeats" on the item a
  repeat is set on, "In a series" on each copy.
- Data through `data/use-recurrence.ts`; copy `modules.pm.workItems.repeat.*`
  in both catalogues.

As built (A8a, intake on the server):
- **The model** (`pm-intake.prisma`, migration `20261219270000_pm_intake`):
  `ProjectIntake` (one per project: on or off and its notify list),
  `IntakeNotifyMember` (its people, cascading with the membership),
  `IntakeForm` (a project's form: a name, its definition, an access, a daily
  cap, a version; archived, never deleted) and `IntakeRequest` (a request on
  its own, not a work item: a channel, a status, its title in plain text, and
  its body, answers, decline explanation and internal remark encrypted and
  sanitised). Ten CHECKs keep a request's status and its columns in step (an
  accepted request names its item, a merged one exactly one target, a snoozed
  one its date, a declined one its reason, a decided one its time, an internal
  one its requester). `app_user` holds no DELETE on project intake or forms.
  Each table carries the module visibility policy.
- **One schema per form**, `lib/pm/intake/form-definition.ts`, copied from
  Islestone's: the browser's form and the send's body are checked by the
  same compiled schema. A form that is not open is a 404 whatever the reason.
- **Keys**: `pm_intake.view`, `.triage` and `.manage`, from the role in the
  module; accepting also asks `pm_work_items.create`, and sending through a
  form `pm_projects.view`. Pages read `intakeAffordances` on the server.
- **Triage** (`usecases/pm/intake-request.ts`): every write locks the
  request, checks the domain's rule and the version named in `If-Match`, then
  claims it with one conditional update naming its starting statuses. Accept
  makes the item through `createWorkItemInTx` in the project's create queue,
  in the claim's transaction, the requesters watching it; decline, merge (the
  merged requests repointed to the target), snooze, move, edit and reopen.
- **Jobs**: `pm-intake-snooze-wake` (a snoozed request back to the queue on
  its date) and `pm-intake-purge` (decided requests after 90 days, those
  declined as spam after 7),
  both nightly jobs of the manifest, so they run at Platform's
  `module-maintenance-dispatch` (03:25 UTC) rather than Islestone's 08:00.
- **Built later**: public forms, inbound email, the requester's notices and
  blocked senders (A9); the intake bells and a recipient list (A12);
  attachments (A31); automation events (A35). A `PUBLIC` form is refused
  (409 `PUBLIC_FORMS_CLOSED`).

As built (A8b, settings → Intake):
- **Settings → Intake** (`/admin/pm/intake`, a page of the module's admin
  section behind `pm_admin.view`; `IntakeSettings`): per project, whether it
  takes requests, its notify list and its forms, with publish, unpublish,
  archive and restore on the form's version, for a viewer the server offers
  `manage` (`intakeAffordances`). The settings landing page links to it.
- **The form builder** (`IntakeFormBuilder`, on react-hook-form): a form's
  name, whether it is published, its intro and confirmation, and its fields
  (kind, label, help, required, a choice's options, the project custom field
  the answer fills on accept), moved up and down by buttons; the server's
  refusal is shown in the dialog with the work kept; the preview renders the
  form's own component.
- **The form** (`IntakeFormRenderer`): the definition's fields, checked in the
  browser by the same compiled schema the server checks with.
- Data through `components/pm/intake/data/intake-data.ts`; copy
  `modules.pm.settings.intake.*` and `modules.pm.intake.form.*` in both
  catalogues.

As built (A8c, the Forms pages):
- **Forms** (`/pm/forms`, a rail entry behind `pm_projects.view`;
  `FormsView`): the forms a member may send a request through now, by
  project: published members' forms of projects that take requests, read by
  `listOpenIntakeForms`.
- **A form's page** (`/pm/forms/<id>`, a 404 when the form is not open to
  the reader; `IntakeFormPage`): the form, one POST of what its schema admits,
  then the form's confirmation and the request's short reference to quote
  (`intakeReference`, its id's last eight characters); a refusal is shown on
  the form with the answers kept.

As built (A8d, the Intake pages):
- **Intake** (`/pm/intake`, a rail entry behind `pm_intake.view`) and **a
  project's Intake** (`/pm/projects/<key>/intake`, linked from settings →
  Intake; an unknown or invisible prefix is a 404), one `IntakeView`: the
  requests of a view (New, Snoozed, Spam, Decided) beside the selected one,
  its text, answers and decision; the selection in the URL (`?request=`),
  moving to the next request after a decision.
- **Triage** (`IntakeDialogs`), each dialog sending the version read, for a
  viewer the server offers `triage` (accept also needs `createItems`): accept
  into a project, type, open status, priority and assignee; decline with a
  reason, an explanation and an internal remark; merge into a work item by
  key or into another open request; snooze until a date; move; reopen.
- **Not yet**: the field set's extra fields on accept (with the field sets),
  "Block this sender" (A9), the rail's count of new requests (with A12's
  bells).

As built (A9a, the module email seam and the requester emails):
- **A module's email** is built by the module: Platform's `enqueueEmail` asks
  `buildModuleEmail` (`src/lib/modules/email-templates.ts`) first, which
  answers `null` for every Platform and GRC type and, for a module's type (its
  prefix, decision 845), imports that module's declared templates
  (`src/lib/modules/<m>/emails`, a SEAM in `eslint-rules/module-boundaries.js`).
  A module email's payload names its module (`ModuleEmailPayload`), and a type
  with another module's payload, or with no template, throws.
- **The PM templates** (`src/lib/modules/pm/emails.ts`): a public form's
  requester's four emails, in the workspace's language
  (`modules.pm.emails.intake.*`): confirm the address, accepted, declined (the
  reason and the explanation) and merged. They name the form and the request's
  short reference, never the request's text, and link nowhere into the app.
- The guard over the module's notification types (since A12b
  `tests/guards/pm-notification-types-writers.test.ts`) now reads the
  module's tree as ported (`src/app-layer/<layer>/pm/`, `src/lib/pm/`,
  `src/components/pm/`, the module's pages and routes).

As built (A9b, public intake forms on the server):
- **A form for anyone with the link** (access `PUBLIC`): someone with no
  session sends a request with `POST /api/pm-intake/forms/<publicId>`. Off in
  production until `PM_INTAKE_PUBLIC_FORMS=1`; closed, no form can be made
  public (409 `PUBLIC_FORMS_CLOSED`) and every public path is the same 404.
- **One 404**: an unknown or malformed id, a members' form, an unpublished or
  archived one, an archived project or one whose intake is off, a deleted
  workspace and a workspace that does not hold PM in full answer the same body
  (`publicFormNotFound`). The pre-workspace reads are one indexed row each
  under `runWithoutRls({ reason: 'pm-public-intake-resolve' })`, in
  `usecases/pm/intake-public.ts` alone; the rest runs in the found workspace
  as its system user. The page's view (`getPublicIntakeForm`, for A9b2) holds
  the form's name, definition, language and token, without the custom fields'
  ids.
- **The gates, in Islestone's order** (`lib/pm/intake/public/http.ts`, then the
  usecase): the switch; 5 posts a minute and 30 an hour per address and form;
  no cross-site post (403); `application/json` only (415); a 64 KB body read
  through a capped stream (413); the form (404); the envelope (400); the
  signed form token (this form, this version, 3 seconds to 24 hours old); the
  proof-of-work; the trap field, answered as a success and stored nowhere; the
  form's own compiled schema; then, under the form's row lock, the form's
  daily cap (its column, 200) and the workspace's (2,000), counted from the
  database (429 `FORM_RESTING`). The token's nonce is unique per workspace, so
  a replay fails inside the insert's transaction (409).
- **The edge**: `PUBLIC_API_REGEXES` opens the two paths and nothing beside
  them, as CRM's intake (decision 823), where Islestone uses its machine-caller
  prefixes; `pmPublicIntakeRateKey` meters them first, by address alone, as the
  Platform's edge keys every anonymous path (#6663), where Islestone keys a form
  by its id too: an id the caller types would open a fresh budget each time.
- **The columns** (migration `20261219280000_pm_intake_public`, on
  `IntakeRequest`): the requester's name and address, both encrypted; the
  address's keyed hash (`requesterAddressHash`, `hashForLookup` under
  `pm-intake:email:`, so it matches no other table's); whether they asked for
  updates and when they confirmed; the confirmation token's SHA-256; the form
  token's nonce. Seven CHECKs keep them in step. All three requester columns
  are `PERSON_COLUMNS`, and no audit entry holds them.
- **The requester** may tick "Email me about this request": one email a day
  per address and form asks them to confirm it, and
  `POST /api/pm-intake/confirm` (never a GET: mail scanners follow links) does,
  once, within 7 days, for that address on that form. Only then do accept,
  decline (not as spam) and merge send A9a's notices; a decision made before
  is sent on confirming. The Intake detail answers their name, address and
  whether updates were asked for or confirmed.
- **Changed from Islestone**: the trap's made-up reference uses a real
  reference's alphabet (Islestone's is hexadecimal, which a script could tell
  apart); the fast-check properties are drawn from fixed seeds.
- **Built later**: blocked senders, asked after the form's lock and answered like the trap, with
  inbound email (A9c); the notify list's bell (A12); automation events (A35).
  The daily cap is a column with no setting, as in Islestone.

As built (A9b2, the public form pages and the builder's public settings):
- **`/pm-forms/<publicId>`** (`src/app/pm-forms/`, public in
  `PUBLIC_PATH_PREFIXES`, metered with its submit): the form's own name, text
  and questions, rendered by the members' form's component
  (`IntakeFormRenderer`, given the form's requester rules), then the success
  screen with the reference, the confirmation text and what happens about
  email. The browser solves the proof-of-work while the person types. A form
  that is not open is the framework's 404, the same page as any unknown
  address. It reads no session and sends no cookie.
- **`/pm-forms/confirm/<token>`**: a button that POSTs the emailed token.
  Opening it changes nothing. It asks whether the link still works, and that
  asks the link's workspace for PM, as every public page of a module must
  (Islestone's reads nothing). A link that does not work says so and offers no
  button, with one sentence for every reason; closed with public forms.
- **Language**: both are in the workspace's language, as every page this
  product serves to someone outside a workspace (#5996), where Islestone uses
  the reader's cookie. The confirmation link names the email's language
  (`?lang=`), so a link that no longer works is answered in it too. Each page
  carries only its own part of the catalogue
  (`PUBLIC_INTAKE_MESSAGE_PATHS`).
- **Refusals are the page's own sentences**, in that language: a refused
  field through `fieldRefusalKey` (the members' form too, which showed the
  schema's and zod's English), a refused send by its status and code. The
  API's messages are never shown.
- **Not indexed, no referrer**, and a page load's log line holds
  `/pm-forms/[token]`, never the id or the token (`CAPABILITY_PARENTS`).
- **Settings → Intake**: the builder asks who can send requests (offered while
  `PM_INTAKE_PUBLIC_FORMS` is open, or to turn a public form back into a
  members' one) and, for a public form, whether it asks for a name and an
  address; its preview is the public page's form. A published public form
  offers its link to copy, and every form says whether it is for members or
  public.
- **Intake**: a public request's detail names its requester as they gave
  themselves (or says they are from outside), their address and whether they
  asked for and confirmed email updates; the decline dialog says who is sent
  the explanation.

As built (A9c1, intake by email and blocked senders, on the server;
Islestone's 2.6c):
- **A project's address**: `<token>@<PM_INTAKE_EMAIL_DOMAIN>`, twelve random
  characters, minted when `emailEnabled` is first turned on
  (`PUT …/pm/projects/<id>/intake`), kept while it is off and replaced by
  `POST …/pm/projects/<id>/intake/email-address`, which retires the old one at
  once. No audit entry holds it. Off in production until `PM_INTAKE_EMAIL=1`,
  which refuses to start without `PM_RESEND_API_KEY` and a `whsec_`
  `PM_RESEND_WEBHOOK_SECRET`; closed, an address cannot be turned on (409
  `INBOUND_EMAIL_CLOSED`) and the webhook reads nothing.
- **The webhook** (`POST /api/pm-email/resend`, one exact path in
  `PUBLIC_API_REGEXES`), in Islestone's order (`lib/pm/intake/email/http.ts`,
  then `usecases/pm/intake-email.ts`): the switch; 300 a minute per IP; a
  256 KB body read through a capped stream (413); the Svix signature over the
  raw bytes, within five minutes (401 `WEBHOOK_SIGNATURE_REFUSED`); only then a
  parse. The address is found by one indexed read under
  `runWithoutRls({ reason: 'webhook-ingest' })`. An unknown, retired or closed
  address, an archived or deleted project and a workspace that is deleted or
  does not hold PM in full store nothing, and every verified delivery is
  answered the same 200. Under the project's intake row lock: a repeat (by the
  delivery's id or the email's) is a no-op, or enqueues one still pending
  again; 30 emails an hour and 300 a day per address and 10 an hour per sender
  on it, then the blocks, record a `DROPPED` row; anything else a `PENDING` one
  and `pm-intake-email-fetch`. Nothing is fetched in the request.
- **The job** retrieves the email from Resend's API, downloads the raw message
  from its signed URL (three host suffixes, `safeFetch`, 10 MB) and parses it
  (`lib/pm/intake/email/`: Islestone's linear parsers, #194 and #221, with
  their fuzz tests drawn from fixed seeds). An auto-reply, a bounce or list
  mail is dropped and never answered. A message is stored once, by its
  Message-ID's hash. Five attempts, then the delivery is `FAILED`.
- **The sender**: only the topmost `Authentication-Results` of the configured
  server (`PM_INTAKE_EMAIL_AUTHSERV_ID`) is believed. A `VERIFIED` one is sent
  `PM_INTAKE_RECEIVED_ACK`, counts as a confirmed address for A9a's notices
  (worded "sent by email", with no form's name) and names the active member
  whose sign-in address it is. Anyone else is stored and never written to.
- **Follow-ups** (`IntakeFollowUp`): an email to the request's reply address,
  `<token>+r<replyToken>@…`, from its own requester is added to it and brings a
  snoozed one back; to a decided one it is dropped; from anyone else it is a
  new request.
- **Blocked senders** (`IntakeBlockedSender`): on a project or across the
  workspace, under `pm_intake.manage`, kept only as the address's keyed hash
  (`requesterAddressHash`), so a list shows where and when and finds one by the
  address typed (a POST, so it is in no URL). `declineIntakeRequest` takes
  `blockSender` with spam. A blocked address is dropped at the webhook and at
  the job; on a public form it is asked after the form's lock and before the
  daily caps, and answered as a taken request would be.
- **The tables** (migration `20261227100000_pm_intake_email`): the two above
  and `IntakeInboundEmail` (ids, codes and the sender's hash, never an address,
  a subject or a text), with the module's four policies; seven columns on
  `IntakeRequest` and `ProjectIntake`; nine CHECKs, and
  `IntakeRequest_outside_names_no_member` replaced by one that lets a
  `VERIFIED` email name a member.
- **Changed from Islestone**: the acknowledgement says the reply address in its
  text; since A38a it is its `Reply-To` too. A subject that sanitising empties becomes "no
  subject", a last attempt that cannot store settles `STORE_FAILED`, and the
  purge takes deliveries of 30 days whatever their state: in Islestone the
  first two left a delivery pending for good. A project archived or deleted
  after the webhook is dropped at the job too.
- **Built later**: an email's attachments, only counted (with the files, A31);
  a comment by reply email (built with A38a); a recipient list (2.7e; built with A12g); automation events
  (A35).

As built (A9c2, intake by email and blocked senders in the browser):
- **Settings → Intake**: each project that takes requests has its email
  address: a switch (on only while `PM_INTAKE_EMAIL` is open, off at any
  time), the address to copy, and "Generate a new address" behind an inline
  confirmation that says the old one stops at once. With inbound email closed
  the page says so, and that an address already on takes nothing for now.
- **Blocked senders** (`IntakeBlockedSenders`), below the projects, for a
  person who may manage intake: block an address on a project or across the
  workspace, find an address's blocks by typing it, and unblock through the
  undo toast. The list says where, when and by whom, never the address, which
  is not kept.
- **Intake**: an emailed request shows its sender, the sender check, its
  follow-ups and how many attachments were not kept. Declining as spam offers
  "Block this sender" to a person who may manage intake, when the request has
  an address.
- **Changed from Islestone**: the found blocks are cleared when one is
  unblocked, so an undone unblock is shown once, in the list; the toast and the
  button name the scope after a colon.

As built (A10a, waiting on):
- **The person an item waits on**: `WorkItem.waitingOnUserId`, beside the
  assignee and never instead of them, keyed `(waitingOnUserId, tenantId)` to
  the membership (Restrict). A person who holds PM and is active, or the
  write is refused (400). Set by whoever may edit items, not only by who may
  assign (`PUT .../work-items/<id>/waiting-on`, versioned and audited), on
  create and on accepting an intake request.
- **A closed item waits on nobody**: every path into a DONE or CANCELLED
  state clears it (`stateTransitionEffects`: the state change, the board's
  move, the bulk change, a team move), a CHECK holds it, and setting it on a
  closed item is a 409 `ITEM_CLOSED`. Reopening does not bring it back.
- **Leaving**: removing a member clears the items that wait on them, each
  version increased, in the removal's transaction, with an audit row that
  counts them, as their assignments are.
- **The transition record** (`WorkItemTransition`, A6a) also carries whom the
  item waited on: a change of it writes a row, and rows from before the
  column stay as they were.
- **Repeats** copy it when the person still holds PM and the team's default
  state is open; otherwise the copy waits on nobody and the run's report
  names the skipped person. Templates have no waiting on, as in Islestone.
- **Pages**: a Waiting on row under the assignee in the detail (a closed item
  says it waits on nobody), a picker in the create dialog while the chosen
  state is open, a list column hidden until turned on, a filter (`waitingOnId`,
  people and nobody, saved in views and there on My Work too), and board
  lanes, where a drop sets the person except into a closed column.
- **Left out**: the notice to the person waited on, their watching the item,
  and the due reminders that name them (A12); the automation event (A35); the
  public API field (A37). Islestone's My Work section "Waiting on me" and the
  `waitingOnId=me` filter are its sub-phase 2.7a, which no area lists yet.

As built (A10b1, field sets on the server):
- **A rule** (`WorkItemTypeField`) says whether one field is required,
  optional or hidden for a type. A built-in field's rule is the workspace's,
  set under `pm_admin.manage`; a custom field's is its project's, set under
  `pm_projects.edit`; everyone who reads projects reads both. No row means the
  default: optional, and the answer hidden. The table's CHECKs hold the shape,
  the ten field names and "the answer is never required"; two partial uniques
  hold one rule per type and field. The rules are evaluated in one place
  (`src/lib/pm/work-items/field-sets.ts`), which the server and every form use.
- **What a write is asked** (`usecases/pm/field-set.ts`): a create of an open
  item fills every required field and names no hidden one; a write that
  empties a required field of an open item is refused; a change of type is
  checked against the new type's whole set; a bulk write is all or nothing and
  names the item. A closed item is never refused for a missing field, an
  archived custom field is never required, and an existing item is not
  rewritten when a rule changes. Refusals are 400s with the reason
  (`FIELD_SET_UNMET`, `FIELD_HIDDEN`), the field keys and their names.
- **What A7 and A8 left for this**: a hidden value an item template, a project
  template, a repeat's source or an intake answer brings is skipped and named
  (`templateSkipped`, and `fieldSetSkipped` in the audit row), while a
  required field they leave empty refuses the create, sub-items and starter
  items included. A repeat whose copy would be refused goes on hold with
  `FIELD_SET_UNMET` instead of failing each night, and makes that occurrence
  once resumed. Accepting an intake request is checked as any create. A project
  template carries the project's custom-field rules by name; one saved before
  this reads as before.
- **Left out**: the goal (A16) and the estimate (A19), which widen the CHECK
  and the list with their areas; the API's own refusal shape (A37) and the
  imports' use of the checks (A39, A40).

As built (A10b2, field sets in the browser):
- **One evaluator**: every form asks `useFieldSet`, which resolves the rules
  the page's configuration carries and the project's custom-field rules with
  the server's own functions. A field-set refusal is worded in the reader's
  language from its field keys (`useRefusalText`); every other refusal keeps
  the server's sentence.
- **Create**: a hidden field is not offered and not sent; a required one is
  marked, the start date and the project's required custom fields offered with
  it, and a create that leaves one empty is stopped before the request. A
  template's own value counts as filled.
- **The detail**: an empty hidden field is left out (one that holds a value
  stays, so it can be cleared), a required one is marked, and an open item
  names what it lacks. **Item templates** leave out what their type hides; a
  value kept from before is skipped when the template is used.
- **Accepting an intake request** offers what the chosen type requires. It
  offers labels and the cycle too, which Islestone's dialog left to the API;
  a required custom field the answers do not fill is named by the refusal.
- **Settings**: a type's name opens its fields
  (`/admin/pm/work-item-types/<id>`, `pm_admin.view`, changed under
  `pm_admin.manage`); a project's field manager sets each field's rule per
  type.

As built (A10c1, questions on the server):
- **The answer** is one comment of the item (`WorkItem.answerCommentId`), keyed
  `(answerCommentId, id, tenantId)` to the comment, so another item's comment
  cannot be stored; NO ACTION, so an item's purge takes its comments. There is
  no Question type in code: any type whose field set shows the answer is
  question-like.
- **Marking** (`PUT .../work-items/<id>/answer`, `pm_work_items.edit`) is a
  person's act, never an API key's, an agent's or a job's (403
  `NOT_A_PERSON`). An open item moves, in the same versioned write, to the
  team's first live Done state or the one the person chose, which clears whom
  it waits on; a closed item keeps its state. **Clearing** (`DELETE`) removes
  the answer only and never reopens. Both are audited with the comment's id,
  never its text.
- **The marked comment is locked**: neither its author nor an administrator
  edits or deletes it until the answer is cleared (409 `ANSWER_LOCKED`), and the
  trigger `comment_answer_not_deleted` refuses the soft delete for any writer.
  Marking, editing and deleting take the item's row first, so they follow each
  other; Islestone's delete takes no lock.
- **The asker watches**: the creator of an item whose type shows the answer
  becomes its watcher in the create's transaction, on every create path.
- **"Add the Question type"** (`POST .../work-item-types/question-preset`,
  `pm_admin.manage`): a type with its due date and waiting on required and its
  answer shown, in one transaction. Nothing is seeded.
- **Left out**: telling the watchers that the item was answered (A12), the
  automation event (A35), and the review that may hold a move to Done (A13).

As built (A10c2, questions in the browser):
- **The comments** say what each offers (`affordances`, asked on the server):
  "Mark as answer" where the type shows the answer, to someone who may edit the
  item. One Done state is taken at once; with several the person chooses, the
  first preselected; a closed item keeps its state.
- **The answer** is pinned under the description with its author, its comment
  is badged and locked, and "Clear answer" goes through the undo toast.
- **The preset**: Settings → Work item types offers "Add the Question type",
  its name filled in the reader's language and changeable; a project's
  templates offer "Add a Question template" once a type shows the answer, due
  in five days, saved through the ordinary template route.

As built (A11a, the search configuration, the vectors and their upkeep; A11 is
Islestone's 2.7b and 2.7f, and the page search of its 4.1f and 4.1g, in four
parts: this one, the search read, the page and the quick-open, page search):
- **The database must have the dictionary first** (decision 841). Migration
  `20270116100000_pm_search_configuration` creates `pm.bulgarian_hunspell` and
  `pm.pm_bg_en`, and stops before changing anything on a server without the
  dictionary's files, naming the step (`VM apply`, `postgres-refresh`;
  `docs/deployment.md`). It then stems Islestone's fixtures and stops on any
  other answer. Startup in production and `/api/readyz` ask the same fixtures,
  only while a live workspace holds the module. Production's Postgres has run
  the image with the dictionary since 19 December 2026 (`VM apply`,
  `postgres-refresh`, run 50489676247, digest `sha256:0c313b0a9a59…`, the build
  of 18 December from the commit after P7).
- **What is stored in plain text**: `SearchVector.lexemes`, the word stems of a
  work item's description and of a comment, with their places (Islestone's
  decision 124). The texts stay encrypted. It is recorded beside the manifest,
  in `docs/encryption-data-protection.md`.
- **One seam**: `SearchVectorRepository.replaceForSource` and `removeForSource`,
  in the transaction that writes the text. A guard fails a usecase that writes a
  description or a comment without it. A cleared description and a deleted comment
  drop their row; a deleted item keeps its rows, which no search returns, so a
  restore needs nothing; a purge takes them; a rotated key leaves them alone.
- **Existing rows**: `pm-search-index-rebuild` writes each night the vectors that
  are missing or of an older revision (`SEARCH_VECTOR_REVISION`), and all of
  them when a module Admin asks (`POST .../pm/search-index/rebuild`,
  `pm_admin.manage`, no button yet), run as that admin. It does not find a text
  that changed without its vector. Only an image from before search can do that,
  so after a release is taken back that far, the next one raises the revision,
  and every workspace's vectors are written again the night after.
- **Five search functions** in `pm`, run as `app_search_definer` (`BYPASSRLS`, no
  login, `SELECT` on the columns they read), because row-level security would keep
  the indexes unused. Each takes the workspace from `app.tenant_id`, filters
  deleted rows, archived projects and visibility itself, and returns ids only.
  Beyond Islestone's, each also asks `app.held_modules` for PM, which the
  `module_visibility` policy asks of every other read
  (`docs/rls-tenant-isolation.md`).
- **The list's `q`** finds stemmed titles, descriptions and comments beside keys
  and title text, in the timeline, the calendar and the analytics too, and says
  `contentMatchesBounded` when more than the 2,000 most recent texts matched. A
  read that holds archived or deleted items keeps the plain title match for them,
  which the functions leave out; Islestone's drops them there.
- **Left out**: intake requests, templates and page versions, which Islestone
  does not index. Attachments' names came with A32g.

As built (A11b, the search read; Islestone's `GET /search`):
- **`GET /api/t/<slug>/pm/search?q=&limit=`** (`pm_projects.view`; items need
  `pm_work_items.view`, else the count is 0 and never a refusal): work items by
  key, title, description and comment, projects by name and prefix, ranked, 5 of
  each kind by default and 25 at most. A title match ranks above every text
  match. A typed or retired key ranks first.
- **Nothing tells of what the reader may not see.** The functions filter before
  they count or rank, so a hit, a count, a snippet and `contentMatchesBounded`
  speak only of the reader's own live items. The five best text hits carry a
  snippet of 120 characters, decrypted under the same visibility and never kept.
- **The query is never logged** and always a bind parameter.

As built (A11c, the search page and the quick-open; Islestone has the palette
alone):
- **The page** `/pm/search` is a plain form whose query is in the address, with
  up to 25 of each kind, where each matched and a line of the text, and a note
  when only the most recent texts were searched. The CRM has such a page too.
- **The palette asks the modules.** A manifest's `search` names a provider
  (`pm.search`) and its API answers a small neutral shape
  (`src/lib/search/module-search.ts`), so Platform's palette knows no module's
  words. The results load with `next/dynamic` on the first search in a
  workspace that holds a module with one. They are not kept among the recent
  records and step aside while a kind chip is on.
- **The lists** say when a `q` matched more texts than are ranked, on the list,
  the board and My Work (`RecentMatchesNote`).

As built (A11d, search over pages; Islestone's 4.1f and 4.1g, and the title
search its 4.1a had):
- **`PageSearchVector`** (migration `20270116100200_pm_page_search_vectors`) holds
  the stems of a page's body (`PageContent.plainText`) and of its live comments
  in plain text (Islestone's decision 347), under A11a's rules: written with the
  text by the collaboration server's store path and the page comment usecases,
  through `PageSearchVectorRepository` alone (a guard), only when a body
  changed, so its time says when a person last wrote it. A deleted page keeps
  its rows for a restore, its purge takes them, and the nightly rebuild writes
  the missing ones. Page versions are never indexed.
- **`GET /pm/search/pages`** (`pm_pages.view`) finds pages by title, body and
  comment, in `/pm/search`'s shape. It is a route of its own, as Islestone's, so
  a person who may not read pages keeps the item search. Both the palette and
  the search page show a Pages group. An archived project's pages are readable
  and not searched, as its items are.
- **The move dialog's title search** uses the same function, so it stems too.
- **One difference**: Islestone's read of the matched rows stops at 100, below
  the 150 a search for 25 can match, and could drop a good one; this one reads
  them all.
- **What came later**: a canvas's words with A29a, the names of files on pages
  with A32g.

As built (A13a, reviews on the server; A13 is Islestone's 2.8 in four parts: this
one, a type's default steps with the Done check, the reminders, the browser;
its ADR 0009 and decisions 148 to 165):
- **Three tables** (migration `20261230100000_pm_reviews`):
  `WorkItemReviewRound` holds ordered `WorkItemReviewStep`s, a step its
  `WorkItemReviewer` rows. One live round an item, one open step a round. An
  ended round, an ended step and its responses never change again, held by
  triggers; a reviewer is withdrawn, never deleted. The names are apart from
  Platform's evidence, policy and access reviews, which this area never reads.
- **A round.** `PUT …/review/steps` plans it, `send` opens its first step, each
  step opens when the one before it completes. One Return ends the round and
  copies its steps into the next, planned; a round nobody returns completes. A
  step is for all or any of its reviewers and is due so many working days after
  it opens, counted on the team's calendar (`resolveWorkingCalendars`, A14b).
  A step nobody is left to answer stays open and says so; it is never complete.
- **Who.** Editing steps, sending and withdrawing take `pm_work_items.edit`;
  skipping takes the assignee, the sender or an admin; a response takes the
  named person, signed in as themselves (a Viewer included, never a key or an
  agent), and never the item's assignee. A refusal writes `AUTHZ_DENIED`.
- **Waiting on.** While a round is open the item waits on its reviewers, so
  setting a person by hand is a 409 (`REVIEW_ROUND_OPEN`); a finished round
  hands the item to its assignee.
- **Every close ends it.** Each path into Done or Cancelled, a state's delete
  and an item's delete withdraw an open round in the same transaction, and a
  new assignee stops being a reviewer. A removed member is withdrawn from every
  step still asking them, audited, and rings nobody: that transaction is
  Platform's and has no bells. The purge takes a review with its item.
- **Bells.** Review requested, a step left with nobody (the same type and
  switch), returned, and completed; a watcher hears each response unless one of
  these told them. 11 of the module's 21 bell types still wait for their area.
- **Not here.** The automation events (A35); the time a step waited, for
  analytics (A22). A step that names a recipient list came with A13e.
- **Tests.** `tests/integration/pm-review-record.test.ts` (the database's own
  rules, as `app_user`), `pm-review-api.test.ts`, `pm-review-history.test.ts`;
  guards `pm-review-close-paths` and `pm-review-response-seam`.

As built (A13b, a type's default review steps and the Done check, on the
server; Islestone's 2.8c, its decisions 149 and 158 to 160):
- **Defaults.** Two tables (migration `20261230110000_pm_type_review_steps`)
  hold a type's steps and the active members each names, read with
  `pm_projects.view` and replaced as a whole with `pm_admin.manage` at
  `work-item-types/:typeId/review-steps`. Every create path copies them into
  the new item's round 1, planned and never sent; a later change of the
  defaults changes no item. The item's assignee, and anyone who may not review
  it, is not copied, and the create's audit entry says so.
- **The Done check.** `WorkItemType.reviewRequiredForDone`: an item of such a
  type moves into Done only once its newest round with steps has completed, a
  409 `REVIEW_INCOMPLETE` otherwise, for everyone and on every path: single,
  bulk (all or nothing), the board, the answer, a state's delete and a create
  into Done. Cancelling is never held.
- **Tests.** `tests/integration/pm-review-defaults.test.ts`; guards
  `pm-review-done-paths` and `pm-review-defaults-copy-paths`.

As built (A13c, the review reminders; Islestone's decision 161):
- **Who and when.** The 08:00 run (`pm-work-item-due`, A12c) then reminds
  whoever is still asked in an open step of an open round: on the day the step
  is due, on the working day before, and once when it is overdue. The days are
  those of the item's team's calendar, else the workspace's, in that calendar's
  zone. The same checks as a due item: an active member who sees the project, a
  live item, a live, unarchived project; pages of 500, one write a page.
- **Words and switch.** `PM_WORK_ITEM_REVIEW_DUE`, "Review due", in three
  sentences. 10 of the module's 21 bell types still wait for their area.
- **Tests.** `tests/integration/pm-review-due-reminders.test.ts`.

As built (A13d1, reviews in each person's notification choices, the emails and
the digest; Islestone's 2.8a, its decision 161):
- **Four kinds a person chooses about** (A12e's one table): a review asked of
  them and an item returned, by email at once; a review due, in the digest; a
  completed round, in the bell only. "At once" is offered for the first two,
  and the CHECK `PmNotificationPreference_immediate_types` says the same
  (migration `20270102100000_pm_review_notification_preferences`).
- **Two emails**, "Your review is requested" and "A work item was returned", in
  the workspace's language, each naming the item, the step and who, never the
  response's text. A step left with nobody rings under the kind of a request
  and is not mailed, as in Islestone.
- **The bells' keys** hold the item's id where every bell of an item does, so
  the Inbox and the digest ask again whether the reader may see it.
- **Tests.** `tests/unit/pm/notification-preferences.test.ts`,
  `tests/unit/pm/pm-emails.test.ts`,
  `tests/integration/pm-notification-preferences.test.ts`.

As built (A13d2, the review at a glance in the lists; Islestone's 2.8b):
- **Where a review stands** is on every work-item row the API answers
  (`review`): the open step with its due day and how many it still waits on, or
  how the last ended round ended. The list has a "Review" column, hidden until
  chosen; a board card shows a mark.
- **The filter.** `reviewerId` (people, and `me`) finds the items whose open
  step still asks one of them; a saved view keeps it. Reviewers are not on the
  row, so the browser never decides it.
- **My Work** opens with "To review", the reader's own open requests, over the
  sections A3d and A12a built.
- **Tests.** `tests/unit/pm/review-steps.test.ts`,
  `tests/unit/pm/work-item-list-placement.test.ts`,
  `tests/rendered/pm-my-work.test.tsx`, `pm-review-record.test.ts`. The plan
  check "my work: to review" is Islestone's; its seed holds no review rounds.

As built (A13d3, the review steps on the work-item page; Islestone's 2.8b):
- **The section** is on the Overview of the page and the sheet, under the
  marked answer, and loads apart from the page. It shows the live round's steps
  with their reviewers, due days and responses, and the earlier rounds folded
  and read-only. A sign-off given before the item last changed says so.
- **What it offers** is the server's answer (`viewer`), never a role read in the
  browser: plan and order the steps not yet open, send, sign off or return
  (a return needs its reason), change a response while the step is open, add or
  remove a reviewer, skip or close a step, withdraw the round. Every write that
  names the round sends the version read; a removal waits for the undo window.
- **Waiting on** names the open step's reviewers, and its picker steps aside.
- **Tests.** `tests/rendered/pm-review-steps.test.tsx`, `pm-work-item-detail.test.tsx`.

As built (A13d4, a type's review steps in settings, and the calendars' words;
Islestone's 2.8c, its decisions 149 and 159):
- **Settings → Work item types → Review steps**
  (`/admin/pm/work-item-types/[typeId]/review-steps`, behind `pm_admin.view`):
  the steps every new item of the type starts with, in order, with whom each
  names, and "Review must finish before Done". Each write replaces the whole
  set; a removal waits for the undo window, and until then the page offers no
  other write. The writes are offered on `manageWorkConfig`, asked on the server. The types list links to it and says
  which types hold Done; a type's fields page links to it too.
- **The working calendars' sentences** now say that review steps count on them.
  The timeline says nothing of reviews, as in Islestone.
- **Tests.** `tests/rendered/pm-type-review-steps.test.tsx`.

As built (A13e, a recipient list named as a reviewer; Islestone's 2.8a and 2.8c,
its decisions 154, 158 and 159; A13 is then complete):
- **Two places** (migration `20270106100000_pm_review_recipient_lists`).
  `WorkItemReviewStepList` holds the lists an item's step names, at most five,
  fixed by a trigger once the step opens; a row of a type's default step names
  one member or one list, held by a CHECK. An item takes the workspace's live
  lists and its project's; a type only the workspace's, since it spans projects.
  Any other list is a 400 `RECIPIENT_LIST_NOT_USABLE`.
- **A list becomes people when its step opens**, through A12g's one reader, each
  once, and each reviewer row says which list it came through
  (`viaRecipientListId`; empty for a person named directly, also when a list
  holds them). A later change of the list touches no open step. People of a list
  who may not review, the assignee among them, are left out without a word.
- **A list that names nobody** (empty, archived, or of the assignee alone) never
  completes a step: sending is a 409 `NO_REVIEWERS`, and a later step that opens
  with nobody stays open, says so and rings its owners.
- **A copy names the list again, never its people**: the round after a return or
  a withdrawal, and a new item from its type's defaults. An archived list is not
  copied; the create's audit entry names it (`reviewDefaultListsDropped`).
- **Three differences from Islestone.** A person taken off a step before it opens
  is not asked again through its list (Islestone rang them without a row). A
  step's rows go with their list, where Islestone's key refuses: an item that
  moved project kept naming the old one's list, and that project could then
  never be purged. The read of a step's reviewers holds five full lists, so a
  step for all of them is never decided from a part.
- **In the browser** the step editor, on an item and on a type, has a recipient
  list field; a list the step names and may no longer use stays there until it
  is taken out. A step says which lists it names and each person "via" which.
- **Tests.** `tests/integration/pm-review-lists.test.ts`,
  `pm-review-history.test.ts`, `pm-work-item-purge.test.ts`;
  `tests/rendered/pm-review-steps.test.tsx`, `pm-type-review-steps.test.tsx`.

As built (A14a, the scheduling engine; A14 is Islestone's 3.1a in three parts:
a, the engine; b, working calendars and a project's due date on the server;
c, their pages):
- **The engine** (`src/app-layer/domain/pm/schedule/`, copied from
  Islestone's; its ADR 0010 and decisions 183 to 188 and 198): pure and
  client-safe, plain data in and out, no database, clock or time zone.
  `computeSchedule` takes the items, their blocks relations, the calendars and
  today, and answers each item's earliest and latest dates, float, whether it
  is on the critical path and what conflicts; it never moves a date. Dates are
  whole days since 1970-01-01, results are sorted by id, a cycle is refused
  naming one, and more than 20,000 items are refused before any work.
  `calendar.ts` holds the working-day arithmetic (`todayIn` the one function
  that reads a time zone).
- **Blocks only, finish to start, no lag** (Islestone's decision 183): 3.1a
  gave a relation no type or lag column, so this port adds none.
- **Nothing calls the engine yet**: the timeline (A15) does. Islestone's
  `movePlannedDates` (3.1c) waits for A15; the spans of stored dates
  (`plannedSpanOf`, `spanFromBounds`) for A16 and A21.
- Tests: Islestone's vectors; its properties, over seeded inputs
  (`tests/helpers/pm-seeded-random.ts`: fast-check is no declared dependency
  here); the calendar arithmetic against a day-by-day reference; byte-equal
  results under eight process time zones; and 5,000 items with 10,000
  relations at Islestone's budget (p95 50 ms; the test fails at four times it).

As built (A14b, working calendars and a project's due date, server side):
- **`WorkingCalendar` and `WorkingCalendarHoliday`** (migration
  `20261223100000_pm_working_calendars`; `prisma/schema/pm-scheduling.prisma`;
  Islestone's decisions 189 to 193): one calendar for the workspace (no team)
  and at most one per team, which replaces the workspace's for the team's
  items, held by two partial uniques. A name, a time zone, working weekdays
  (non-empty, ascending, unique, 1 to 7, by CHECK) and holidays, one per date.
  A workspace that saved none counts Monday to Friday, with no holidays, in
  `NOTIFICATIONS_TZ`; the first change saves it.
- **Routes**: `GET` and `PUT /pm/working-calendar`, `POST` its `/holidays`
  (dates already there are skipped and named) and `DELETE`
  `/holidays/:holidayId`; the same under `/pm/teams/:teamId/working-calendar`,
  whose `DELETE` gives the team back the workspace's. Read under
  `pm_projects.view`, written under `pm_admin.manage`. Audited as
  `WORKING_CALENDAR_SET`, `WORKING_CALENDAR_HOLIDAYS_CHANGED` (dates, never
  names) and `WORKING_CALENDAR_REMOVED`. No plaintext person data; a holiday's
  name is configuration.
- **`resolveWorkingCalendars`** reads the calendars for arithmetic in one
  statement. Its callers wait: review steps' due days and reminders (A13),
  which 3.1a moved onto the calendars in Islestone; the timeline (A15);
  workload and time off (A21). Changing a calendar moves no stored date.
- **`Project.dueDate`** (migration `20261223110000_pm_project_due_date`;
  Islestone's decision 188): a deadline, `YYYY-MM-DD`, on a project's create,
  change and every read, audited as a changed field. It moves no date; the
  schedule reads it from A15. A project template keeps it as
  `projectDueInDays`, days from when the template is used; a create that names
  a due date, `null` included, wins.
- **`START_AFTER_DUE`** was refused on every write already (A2b, A7d1). A bulk
  change now also names the items (`details.workItemIds`), as 3.1a had it.
- The scale seed has a calendar for the workspace and one team, and the read
  for arithmetic a plan check.

As built (A14c, the calendars' pages and a project's due date in the browser):
- **Settings → Working calendars** (`/admin/pm/working-calendars`, a page of
  the module's admin section behind `pm_admin.view`; `WorkingCalendarsSettings`):
  the workspace's calendar (its default until saved), its holidays, and the
  teams with their own calendar or the workspace's. A team's page
  (`/admin/pm/working-calendars/[teamId]`) gives the team its own calendar and
  takes it back. "Copy {year}'s holidays" and "Copy the workspace's holidays"
  are the browser's work over the add route; removals go through the undo
  toast. The writes are offered on `manageWorkConfig`, asked on the server;
  the settings landing page links to it.
- **A project's due date**: on the project page's header (`ProjectDueDate`,
  changed on `mayEditProject`, read-only on an archived project), in the
  project create dialog, and as a column of the Projects list and of
  settings → Projects, which changes it too.
- **Copy**: Islestone's says the schedule and review steps count on the
  calendars and that the schedule shows what misses a due date; neither existed
  here then, so the sentences left them out until A13d4 and A15 added them.
- Tests: Islestone's rendered tests of both, the pages' gate, and the
  registries. Islestone's end-to-end test (`working-calendars.spec.ts`) is not
  ported: the module has no end-to-end tests here yet.

As built (A12a, My Work's "Waiting on me"; A12 is Islestone's 2.7c to 2.7e and
the section of its 2.7a, in parts: a, this; b, the module's bells; c, the due
reminders; d, mentions; e, preferences and the digest, with the emails; f, the
Inbox page; g, recipient lists and retention):
- **My Work** has Islestone's section, second after "Assigned to me": the open
  items that wait on the reader, `waitingOnId=me` (the server reads the
  caller, as `watching=me` does; `me` joins ids and `none`). A waiting-on
  write reads those lists again, since the browser cannot place the row.

As built (A12b, the module's bells; Islestone's assignment, watcher and intake
bells):
- **On Platform's bell.** A row is Platform's `Notification`, tagged
  `sourceModule: PM`, so the bell and `/notifications` show it only while the
  workspace holds the module. One writer
  (`src/app-layer/notifications/pm/bells.ts`) asks the workspace's in-app mute
  list first, inserts on the row's `dedupeKey` with `skipDuplicates`, reads the
  new ids back and pushes them over Platform's notification bus after the
  commit. No table, column or migration.
- **Who hears** (`src/app-layer/usecases/pm/bells.ts`). A usecase says what
  happened beside its audit entry; the bells of one transaction are gathered
  and written after it commits, in a transaction of their own, so a refused
  write rings nobody and a failed bell undoes nothing.
  - Assigned: the assignee. Waiting on: the person named. Created, single and
    bulk writes, an accepted intake request.
  - Watchers: a comment, a state change by any path (a bulk act, a board drop,
    a marked duplicate and a marked answer included), the assignee, whom it
    waits on, new dates, the parent, the project, the cycle, the milestone, the
    estimate (since A19d3), and an answer marked or cleared. A title or description edit rings nobody.
  - Intake: a new request rings the project's notify list, but not its sender;
    a request that comes back from a snooze rings whoever snoozed it. Both only
    while the person may read intake.
  - Each person is checked when the bell is written: an active member whose
    role in the module sees the item's project, on a live item of a live,
    unarchived project. Never the person who did it. Islestone rang a person
    who assigned an item to themselves; this does not. A repeat's nightly copy
    does ring the owner it is assigned to, since a job made it.
- **Dedupe.** Assigned and waiting on: once a day per item and person. A
  comment by its id. Every other change by the item's version, so the same
  move made a second time rings again (Islestone's key had no version and rang
  a repeated move once ever). A request once, a wake once a day.
- **What a bell says.** The item's key and title, a state, a date, a cycle or a
  milestone; never a description's or a comment's text, which are encrypted at
  rest while a notification row is not. The row stores English and the reader's
  side words it back, a day (`2026-12-24` in the row) as that reader's dates are
  written: the module's sentences are its own
  (`src/lib/modules/pm/notification-sentences.ts`), reached by Platform's reader
  through one registry (`src/lib/modules/notification-sentences.ts`, a seam in
  `eslint-rules/module-boundaries.js`). The template helpers moved to
  `src/lib/notifications/sentence-template.ts`.
- **Switching off.** Admin, Notifications lists the module's bells that are
  written today, for a workspace that holds the module, beside the agentic ones.
- **Guard.** `tests/guards/pm-notification-types-writers.test.ts` replaces the
  one that held the types unwritten: no file outside the module names one, one
  file writes them, and each type either has a sentence or is on the list that
  waits for its area (16 of 21 wait).
- **Links** go to `/t/<slug>/pm/work-items/<KEY>`; a moved item's old key still
  opens it. The item's id is in the row's `dedupeKey`: Platform's table has no
  `workItemId`, which Islestone's Inbox and digest used to re-check that a
  person may still see the item.
- **Not here.** The reminder that an item is due (A12c), mentions (A12d), the
  emails for an assignment and for waiting on (they need each person's own
  choice, A12e) with the preferences and the digest, the Inbox page (A12f),
  recipient lists and retention (A12g). A request sent through a public form
  (A9b) rings once its sender's address is confirmed, as one sent in the app does.
- **Tests.** `tests/integration/pm-bells.test.ts` (who is rung by each write,
  as `app_user`), `tests/unit/pm/notification-sentences.test.ts` (both
  catalogues, every phrase read back in Bulgarian).

As built (A12c, the due reminders; Islestone's 2.2 reminder with the person
waited on, its decision 137):
- **Who and when.** An open item due in seven days, tomorrow or today reminds
  its assignee, and in their own words ("Waiting on you: due tomorrow") the
  person it waits on: one reminder when they are the same person, one to the
  person waited on when nobody is assigned. Days two to six ring nobody. Each
  must be an active member whose role in the module sees the item's project,
  on a live item of a live, unarchived project. "Today" is the date in
  `NOTIFICATIONS_TZ` through the module's clock seam.
- **Two callers, one writer** (`usecases/pm/bells.ts`). `ringDue`, called on a
  create, a new due date (single, bulk and on the timeline), an assignment and a
  new waited-on person, reminds at once when the date is on a window, the person who made
  the change included, as Islestone does. `remindWorkspaceDueItems`
  (`usecases/pm/work-item-due.ts`) is the morning's run: pages of 500 on
  `(dueDate, id)`, one write a page. The row's key names the window, item,
  person and day, so the two never ring one window twice. A bulk assignment
  rings no reminder, as in Islestone: the next window's run does.
- **08:00, not 03:25.** The module's nightly jobs run with Platform's
  `module-maintenance-dispatch` at 03:25 UTC. That is 05:25 or 06:25 in Sofia,
  and in the Americas the evening before, when "due today" would come at the
  end of the day. So a manifest may name a job's local time
  (`nightlyJobTimes`, here `'pm-work-item-due': '08:00'`): the same pass
  enqueues it, delayed until the clock in `NOTIFICATIONS_TZ` next reads that
  time. The reminder comes at 08:00 there, Islestone's hour and that of
  Platform's own task reminder. A workspace given the module after the pass is
  reminded from the next morning. `NOTIFICATIONS_TZ` is one zone for the
  deployment, as in Islestone.
- **Words and switch.** Six sentences under one type, `PM_WORK_ITEM_DUE`, so
  Admin, Notifications has one switch, "Work item due" (`typeTitles` in the
  sentence registry names a type its sentences share). 15 of the module's 21
  bell types still wait for their area.
- **Plan check.** `job: due reminders`, Islestone's entry and budgets.
- **Not here.** The review steps the same Islestone job reminds (A13c) and the
  daily email of due items (A12e).
- **Tests.** `tests/integration/pm-due-reminders.test.ts` (as `app_user`),
  `tests/unit/module-maintenance-dispatch.test.ts` (the local time in six zones
  and across both clock changes).

As built (A12d1, mentions on the server; Islestone's 2.7d, its decisions 127 to
131, with 340 and 374 for the documents):
- **`Mention`** (migration `20261228100000_pm_mentions`; the name was free): one
  row per source and person, a source being a comment or, with no comment, the
  item's description. The item, the comment and the membership cascade, so a
  removed member's mentions go.
- **How a mention is stored.** In the encrypted text it is what F2b carries: a
  `personMention` node holding an id, or, in a plain string a person sends, the
  token `<@userId>`, which the converter makes that node; at most
  `MAX_MENTIONS_PER_TEXT` (20) people a text. The text is never the authority:
  a mention names somebody only where its source has a row, and any other reads
  as the person's name. A comment is listed with `mentions`, an item read with
  `descriptionMentions` and its answer's `mentions`.
- **Who may be mentioned**: an ACTIVE member whose role in the module sees the
  projects (a Viewer included, a GUEST not), the module's one visibility rule.
  Anyone else named is dropped silently, as Islestone does.
- **Whose text mentions**: a person's own comment, a description they edit, or
  the one their own create names (`recordMentionsInTx`, in the write's
  transaction). Never an accepted request, a template's item, a repeat's copy,
  an agent, a job or a key of either. A person's own API key mentions as they do
  since A37b (Islestone's decision 645).
- **What follows.** The newly mentioned watch the item from then on (audited
  `reason: 'mentioned'`). They are rung after the commit, the author never:
  "{who} mentioned you in a comment on {label}.", or in the description, never
  the text; once a day per source and person. That comment's watcher bell skips
  them. An edit rings only whom it adds; a dropped mention and a deleted comment
  take their rows. The audit names people, never the text. 14 of the module's
  21 bell types still wait for their area.
- **Not here.** The email and its reply address (A12e), "Mentioned you" in the
  Inbox (A12f; the row's index is there for it), a page's mentions (A26).
- **Tests.** `tests/integration/pm-mentions.test.ts` (as `app_user`, the
  isolation between workspaces included).

As built (A12d2, mentions and item text in the browser; Islestone's 2.7d and the
item-text part of its 4.1g, decisions 131, 340 and 368):
- **The editor** (`src/components/pm/item-text/ItemTextEditor.tsx`): the
  item-text set and nothing else, a toolbar, `@`, and Ctrl or Command with Enter
  to submit. It writes the description on the item, in the create dialog and in
  a template, and a comment; it sends its document, where these fields sent
  plain text before, so saving no longer flattens a formatted description. It
  is loaded when a person starts writing, or opens a text that is already
  there to edit.
- **`@`** lists the module's members (`GET /pm/members`), at most eight, by the
  start of any part of the name or address; arrows, Enter, Tab, Escape or a
  click. The text box names the list and the selected person to a screen reader.
  The list is a layer of its own, so Escape closes it and not the sheet or the
  dialog around the editor.
  The list offers everyone the server would record; a template offers it too, as
  Islestone's does, though a template's text mentions nobody.
- **Shown** (`ItemRichText.tsx`): the document's blocks and marks, one element
  each, never HTML. A mention is a chip only for a person the server recorded,
  else their name as text, or "Unknown person". A known project's key (`WEB-12`)
  links to its item, not inside a link or code; nothing is stored for it.
- **A description's draft** remembers the text and version it was opened on: a
  change to another field meanwhile does not refuse the save, another person's
  new description does, and the text stays in the editor.
- **No package added.** Islestone draws `@` from `@tiptap/suggestion` and reads
  the document with `@tiptap/static-renderer`; this repository carries neither,
  so both are written here (`person-suggestion.ts` on ProseMirror's own state).
- **Tests.** `tests/rendered/pm-item-text.test.tsx` (the editor for real, in
  jsdom), with the description's draft in `pm-work-item-detail.test.tsx` and the
  template forms in `pm-item-templates.test.tsx`.

As built (A12e1, each person's notification choices, the emails and the daily
digest, on the server; Islestone's 2.7c and 2.7d, its decisions 132 and 133):
- **`PmNotificationPreference`** (migration
  `20261229100000_pm_notification_preferences`;
  `prisma/schema/pm-notifications.prisma`): one row a member and type, the bell
  on or off and the email `OFF`, `IMMEDIATE` or `DAILY`. No row is the type's
  default (`src/lib/modules/pm/notification-preferences.ts`, one table for the
  writers, the page and the CHECKs). The row goes with the membership.
- **The workspace is the ceiling.** `TenantNotificationSettings`: a type the
  workspace mutes writes no bell whatever a person chose, and a workspace whose
  emails are off sends none. The route's answer names both, so the page can say
  why a choice has no effect.
- **A person's own choice, a person's own hand**: `GET` and `PUT
  /pm/notification-preferences`, key `pm.view`; a key or an agent is refused
  (403 `NOT_A_PERSON`). Audited as `PM_NOTIFICATION_PREFERENCES_UPDATED`.
- **The bell writer asks once a batch**, two reads however many people and
  types (`notifications/pm/deliveries.ts`), and leaves out a bell its person
  switched off.
- **Immediate emails**, for an assignment, "waiting on" and a mention, through
  Platform's outbox (`notifications/pm/mail.ts`, `enqueueEmail` with
  `sourceModules: ['PM']`) and the module email seam (A9a). They are written
  with the bells, after the commit; Islestone enqueues an assignment's email
  inside the transaction. A bulk assign is one email a person that lists the
  items. The words are in the workspace's language, not the reader's: the
  outbox stores the finished email.
- **The daily digest** (`pm-notification-digest`, 08:10 of the workspace's day
  through `nightlyJobTimes`; `usecases/pm/notification-digest.ts`): what each
  person chose as Daily since the last day and is still unread, and their items
  overdue, due today and due in the next three days. It asks again what the
  person may still see: an item deleted or moved out of reach since is left
  out. At most 50 lines a section, with the count of the rest. Nothing to say,
  no email; one a person a day by the outbox's dedupe key.
- **Which item a bell is about** is read from its `dedupeKey`
  (`domain/pm/bell-key.ts`, the one place the keys are written and read): the
  row has no item column, and none was added.
- **The module email payload** (`src/lib/modules/email-templates.ts`) may carry
  lists of lines, for the digest and the bulk assign.
- **Not here.** The Inbox (A12f), the reply address in a mention's email
  (Islestone's 5.4d), the types of areas not ported yet.
- **Tests.** `tests/unit/pm/notification-preferences.test.ts`,
  `tests/unit/pm/pm-emails.test.ts` and
  `tests/integration/pm-notification-preferences.test.ts` (as `app_user`).

As built (A12e2, the notification preferences in the browser; Islestone's 2.7c,
its decision 132):
- **The page** (`src/components/pm/inbox/NotificationPreferencesView.tsx`,
  `/pm/inbox/notification-preferences`): one row a kind, the bell as a switch,
  the email as a choice, "Use the default" once it is not. A change is saved at
  once, for that kind alone. A cap of the workspace is a disabled control with
  its reason. Turning a bell off turns its daily email off with it, since the
  digest reads from the bells; not for due dates, which it reads from the items.
- **Not at Islestone's `/inbox/preferences`**: a module keeps no page whose
  address says it is settings (`module-admin-console.test.ts`; owner decision
  822), and this is a person's own page, not an admin's.
- **The digest's email links to it.**
- **Tests.** `tests/rendered/pm-notification-preferences.test.tsx`.

As built (A12f, the Inbox; Islestone's 2.7c, its decision 134):
- **The rows are the caller's own Platform bells tagged `PM`**
  (`src/app-layer/usecases/pm/inbox.ts`, `PmInboxRepository`), in three views:
  Unread, All and Done. Read is `read`, with `readAt` by P9's trigger; Done is
  `archivedAt`, and marking Done also reads the row. Platform's bell is
  unchanged: it lists a PM row until it is Done, and reads the same `read`.
- **Every row is asked again on read.** A row has no `workItemId`; its key names
  its subject (`bellSubject`), and the row is shown and counted only while the
  caller may see that item, or may read intake. So a page can be shorter than
  its limit, and a read goes past at most five pages with nothing to show. The
  row is kept: it is shown again when the access comes back.
- **The unread count** is of the newest 100 unread rows, those of them the
  caller may see; the rail says `99+` past 99.
- **"Mentioned you" is the list's kind filter** (`?type=`), as in Islestone, not
  a list of its own. Another person's row, or another product's, answers
  `updated: 0`, never whether it exists.
- **The rail's count is a field of the manifest's entry** (`count`: one of the
  module's own routes and the words for a screen reader), read by
  `src/components/modules/use-rail-count.ts` once a minute and on focus. Any
  module can use it; only PM's Inbox does.
- **The live re-read** is A28b's.
- **Tests.** `tests/integration/pm-inbox.test.ts`,
  `tests/rendered/pm-inbox.test.tsx`; the field in `tests/unit/module-registry.test.ts`.

As built (A12g1, retention and recipient lists, on the server; Islestone's 2.7c
and 2.7e, its decisions 79, 135 and 138 to 142):
- **Retention** (`pm-notification-purge`, nightly with the module's other jobs;
  `usecases/pm/notification-retention.ts`): a row marked Done 90 days ago goes,
  and one read 180 days ago; an unread one is kept however old. Only the
  module's own rows: Platform has no rule for its other notifications, and this
  one is not theirs. One counts-only entry a run.
- **`RecipientList` and `RecipientListMember`** (migration
  `20261229110000_pm_recipient_lists`): the workspace's lists, changed under
  `pm_admin.manage`, and a project's, under `pm_projects.edit`; whoever reads
  projects reads both. One name a scope, at most 500 people, each an active
  member with a role in the module when added; a removed member leaves with the
  membership. Archived and restored, never deleted: `app_user` holds no DELETE.
- **A list's stored people are never "may receive".**
  `notifications/pm/recipient-list.ts` is the one reader for whoever names a
  list, and asks again: the list live and in scope, each person active and
  holding the key the notice needs. Reviews, checklists, automations, reports
  and minutes call it with their own areas.
- **Its two uses here**: a list copied onto an item's watchers (each free to
  stop; nobody is told), and the one list a project's intake rings beside its
  notify list, each person once (`ProjectIntake.recipientListId`).
- **Archive and restore are one route** (`POST …/archive`, `{ archived }`), as a
  project's are here; Islestone has two.
- **Tests.** `tests/integration/pm-recipient-lists.test.ts`,
  `tests/integration/pm-notification-retention.test.ts`.

As built (A12g2, recipient lists in the browser; Islestone's 2.7e):
- **The pages** (`components/pm/recipient-lists/`): the workspace's lists among
  the module's settings (`/admin/pm/recipient-lists`), a project's on a page
  opened from the project's (`/pm/projects/<key>/recipient-lists`). Taking a
  person off a list goes through the undo toast; archiving is sent at once.
- **The pickers**: one recipient list beside a project's notify list in
  settings → Intake (an archived one stays named and tells nobody), and "Add a
  recipient list" on an item's watchers, which says how many of its people
  cannot see the item.
- **Tests.** `tests/rendered/pm-recipient-lists.test.tsx`, and the picker's case
  in `tests/rendered/pm-intake-settings.test.tsx`.

As built (A24a, pages and their tree, on the server):
- **`Page` and `PageContent`** (migration `20261226100000_pm_pages`;
  `prisma/schema/pm-pages.prisma`; Islestone's decisions 341 to 344 and 346).
  Neither name was taken here, so neither carries the `Pm` prefix. A page is
  in a project's tree or the workspace's (`projectId` NULL), nested at most ten
  levels; its title is plaintext, 1 to 200 characters, its order a fractional
  index in `COLLATE "C"`. The parent key is checked at commit, and so is the
  constraint trigger `pm.page_same_scope`: a page's parent is in its own tree,
  whatever wrote it.
- **The body's shape is Islestone's 4.1a's, for A25 to fill**: one content row
  a page, written empty at create: `yjsState` (the encoded Yjs state, base64),
  `contentJson` and `plainText` (its projections), all three encrypted by the
  manifest, `schemaRevision` 0 and `stateBytes` 0. Only the first one's name
  differs from Islestone's (`state`): the manifest encrypts by field name, and
  `state` is a lookup column of eight models here. `app_user` may not delete
  a content row; it goes with its page. Nothing here writes a body.
- **The tree's rules** (`usecases/pm/page.ts`, `page-tree-lock.ts`): every
  create, move, reorder, delete and restore waits its workspace's turn, takes
  the advisory lock `pm-page-tree:<workspace>` first, then the rows in id
  order. Deleted pages count in the depth and cycle checks, so a restore never
  breaks them. A move carries the whole subtree, deleted rows included, to the
  other tree. A delete is one group, restored by its root only, under a live
  parent; a subtree past 2,000 pages is refused, not cut.
- **Who may** (`policies/pm/page.ts`): a page is readable exactly when its tree
  is. `pm_pages.view` reads, `.create` makes, `.edit` renames, moves and
  reorders, `.delete` deletes, restores and reads the Deleted list. A page the
  caller cannot read is a 404. An archived project's pages are read-only (409
  `PROJECT_ARCHIVED`): Islestone has no archive of a page (its decision 344).
- **Routes**: `GET`, `POST /pm/pages`; `GET`, `PATCH` (rename, `If-Match`
  required), `DELETE /pm/pages/:pageId`; `POST` its `/move` (`If-Match`
  optional) and `/restore`; `GET /pm/pages/deleted` and `/pm/pages/search`.
  Audited as `PAGE_CREATED`, `PAGE_RENAMED`, `PAGE_MOVED`, `PAGE_DELETED` and
  `PAGE_RESTORED`. The writes record `page` and `pageTree` change notices.
- **Jobs**: `pm-page-purge` (groups deleted more than 30 days ago; one
  counts-only `PAGES_PURGED`) and `pm-page-sortkey-rebalance`, nightly.
- **The title search** (the move dialog's) is a plain title match, at most 50,
  as the work-item list's text filter is. Islestone's `search_page_titles` and
  its two indexes came with the module's search configuration (A11d).
- **Left for their areas**: the project archive, delete and restore notices for
  open pages (A25); mentions, watchers, comments and the comment key's use
  (A26); versions and export (A27); canvases (A29, built); files on pages (A32, built);
  automation events (A35).
- The scale seed has Islestone's page trees (a page per ten items and ten a
  project in the workspace's tree, up to five deep, some deleted), and the tree
  reads its six plan checks at its budgets.

As built (A24b, the page trees and a page in the browser):
- **Two trees, one component** (`PageTreeView`, `PageTreeList`):
  `/pm/pages` is the workspace's tree, `/pm/projects/[projectKey]/pages` a
  project's, linked from the project page's header for a reader of pages. A
  parent's children are read when it is opened, 200 at a time with "Load
  more". A row offers New subpage, Rename, Move…, Up, Down and Delete only
  where the server offered the write (`pageAffordances`), so a viewer and an
  archived project see none. Delete goes through the undo toast; whoever may
  delete opens the tree's Deleted list and restores a group from it.
- **A page** (`/pm/pages/[pageId]`; `PageView`): one address whatever tree it
  is in, so a move breaks no link. Its breadcrumb is its tree and its
  ancestors; its body's place says it has no content yet, until A25 puts the
  editor there; its subpages follow. A subpage created here leaves the reader
  on the page; a page created from a tree is opened, as in Islestone.
- **Move…** (`MovePageDialog`) names the tree (the workspace's or a live,
  unarchived project's) and a parent found by its title; the server's refusal
  is shown in the dialog.
- **No rail entry yet**: Islestone held its sidebar's "Pages" back until the
  editor (its 4.1b), and so does the module, so `pm/pages` joins the rail with
  A25. The workspace's pages are a sub-page of the module's home until then.
- **Reads are read again** after the reader's own writes, and since A28b on the
  `page` and `pageTree` notices the server records.

As built (A25a, the page schema, the store and the access checks; A25 is
Islestone's 4.1b in three parts: a, this; b, the collaboration server and its
deploy files; c, the editor in the browser):
- **One page schema for the browser and the server** (`lib/pm/pages/schema.ts`,
  revision 1; Islestone's decision 351): text blocks, lists, a plain code
  block, tables, toggles, callouts and a table of contents. References to
  people, items and pages came with A26, images with A32h; each raised the
  revision, and no stored state changes. Links keep only the sanitiser's
  schemes and same-origin paths, one rule shared with item text.
- **Nothing a client wrote is trusted** (`lib/pm/pages/projection.ts`): a store
  walks the Yjs state against the schema, drops and counts what it does not
  know, and builds `contentJson` and `plainText`. A document the schema refuses
  keeps the projections stored before it. `PageContent` has one writer,
  `storePageContent`, which only the collaboration server may call. It is a file
  of its own (`page-content-store.ts`), not beside the token's usecase as in
  Islestone: it loads Tiptap, which `next build --webpack` refuses in a route's
  graph even behind a dynamic import (`pm-page-content-write-seam` holds both).
- **A page says which schema it is at** (`lib/pm/pages/schema-revision.ts`; the
  module's own, the text pages' half of a canvas's rule). y-tiptap deletes from
  the shared document what its editor's schema lacks, for everybody, so a tab of
  an older release would take a later one's nodes out of any page it opens. The
  revision travels in the Yjs document, beside the content. A node added later
  needs `PAGE_SCHEMA_REVISION` raised and nothing else. Code older than a
  document keeps the projections stored before it and writes nothing into it.
- **The token** (`lib/pm/collab/token.ts`): 60 seconds, signed, naming the
  person, their sign-in session and its version, the workspace, the page and
  `write` or `read`. `POST /pm/pages/:pageId/collaboration-token`
  (`pm_pages.view`) mints it, never for an API key; 120 a minute a person, in
  its own scope, since every open page asks again each 45 seconds.
- **What a connection is asked, each time** (`authorizeCollaboration`): the
  session is live, the workspace holds PM, the person is an active member with
  `pm_pages.view`, the page and its project are live. An archived project or a
  narrowed role reads only. The names carets show come from here.
- **`GET /pm/pages/:pageId/content`** is the module's own: the stored
  projection, for a reader whose browser cannot reach the collaboration server.
- **Audited** as `PAGE_EDITED`, once per person per page per ten minutes, never
  with what they wrote. A person who has left is named by id in the system
  user's entry.
- A page that is gone, or a workspace that gave PM up, never loads as an empty
  document: a store after it would write over what is there.
- Packages: `yjs`, `y-protocols`, `@tiptap/y-tiptap` and three Tiptap
  extensions, pinned exactly (decision 828; `docs/dependency-risk-review.md`).

As built (A25b, the collaboration server and its container):
- **`collab`** (`scripts/collab.ts`, `lib/pm/collab/server.ts`): Hocuspocus 4
  over Yjs, one instance, documents in memory (Islestone's decisions 357 to
  359), bundled as `dist/collab.mjs` into the app image. The public port takes
  WebSocket upgrades only, through Caddy's `/collab`; the private one takes the
  app's signed writes and the healthcheck. `docs/deployment.md` has the order of
  a first deployment.
- **640 MB with a 480 MB heap**, not the 384 and 256 planned: the app's Prisma
  client alone holds 205 MB of heap here (measured), which would have left 51
  for every open page.
- **Re-checked for as long as it is open**: at the upgrade (the app's own
  `Origin`, 30 a minute an address), at the connection, with each 45-second
  refresh, and at once by a change notice. A token not refreshed in its 60
  seconds closes its connection, whatever Redis does.
- **Caps** (`lib/pm/collab/limits.ts`; its decisions 362 and 438): 4 MB a page,
  1 MB a message, 60 messages a second and 4 MB a minute a document, 30 open
  documents a person and 600 a workspace.
- **The server states the page schema** on every text page it loads, before a
  client syncs, so each direction of a rolling release is closed (A25c has the
  browser's half). *The server first*: an older tab is told at its next sync and
  stops writing; what it had typed and not sent still arrives. *The app first*: a
  newer tab reads the page and waits; it opens by itself when the server is
  replaced (Watchtower updates both from one image). *The release taken back*:
  what the later one saved stays read only in the older app until the later one
  is back, a reload does not help, and no page is changed for it. A later tab
  still open then writes on: its text is stored whole, while search, export and
  mentions keep what was projected last.
- **Platform tells the module of an access change** (`lib/modules/access-changes.ts`,
  a seam): a role, a custom role, a module role, a deactivation, a removal, a
  revoked session, a changed password, each after its commit, ids only. A
  project's archive, delete and restore does the same for its pages. What does
  not announce itself (SCIM, a directory sync, an access review, a custom
  role's own edit, a withdrawn module) is caught by the refresh, within a
  minute.
- **The server-side write** (`applyPageChange`; its decision 361) is ready and
  has no caller yet: a version's restore (A27) is the first.
- `deploy/check-drift.sh` compares whole files, so the new service is watched
  without a change to it. Islestone admits one origin, its `APP_URL`; here
  each of `APP_URL`, `AUTH_URL` and `NEXTAUTH_URL` that is set is one. Its
  client claims came with mentions (A26), presence rooms with A28c, canvases
  with A29.

As built (A25c, the editor in the browser; A25 is complete):
- **A page is written** (`components/pm/pages/editor/`): the shared schema with
  Yjs, a toolbar, `/` for blocks, other people's named carets, and undo of a
  person's own changes. Yjs, the provider and Tiptap load with an opened page
  only (`next/dynamic`). One socket a tab (Islestone's decision 434).
- **What a person may do follows the server**: a reader, an archived project and
  a narrowed role see the page read-only and are told; a lost page or session
  closes it with a sentence. After a lost connection the person writes on, and
  the changes are sent when it returns.
- **Only a refusal closes the editor for good.** A lapsed token, a rate, a
  database or an app that did not answer has its own close reason
  (`token-expired`, `rate-limited`, `try-again`) and is asked again. A token is
  sent over an open socket only: Islestone's hook queues one every 45 seconds
  while the server is away, presents them lapsed when it returns, and closes the
  editor with the unsent changes in it.
- **The module's own, the page without its service**: a document that never
  synced is never shown or offered for writing (Islestone would offer an empty
  one). After four seconds the page is shown as it was last stored, read-only,
  with a sentence, and opens for editing by itself when the service answers. A
  network error, a 5xx or a rate limit on the token is asked for again, never
  read as a refusal.
- **An editor of another release never writes** (`use-text-page.ts`): where the
  document states a later page schema than this browser's, the page is shown as
  last stored and asks for a reload; where it states an earlier one, it says the
  editor is being updated. A tab asleep through a release gets the statement and
  a later editor's nodes in one change, so the editor closes before the change is
  read (`gated-collaboration.ts`), not when React draws next. A stored page with
  a node of a later release is drawn without it and says so
  (`drawable-content.ts`): Tiptap by itself draws such a page empty.
- **"Pages" is in the rail** (`pm_pages.view`), after Projects.
- The browser connects to its own origin's `/collab`, not to an address built
  into the image; `NEXT_PUBLIC_COLLAB_URL` names another for development, and
  the policy's `connect-src` with it.
- The slash menu is on ProseMirror's own state, as the item text's `@` is:
  `@tiptap/suggestion` is not carried.
- **Left out, with their areas**: mentions, chips, embeds, page links, "Create
  work item" and comments (A26), versions and export (A27), "Here now" (A28c),
  images (A32h), and Islestone's end-to-end test of two browsers, which needs
  the service started beside the app in the end-to-end jobs.

As built (A26a, mentions, embeds and links on the server; A26 is Islestone's
4.1c and 4.1d in four parts: a, this; b, comments on a page on the server; c,
mentions, embeds and links in the browser; d, comments in the browser):
- **The schema names things by id only** (revision 2): a person mention (item
  text's own node), a work-item chip, a work-item embed and a page link. A node
  without a well-formed id is dropped and counted. What a reader sees is asked
  each time: `GET /pm/work-items/refs` and `GET /pm/pages/refs` (100 ids) answer
  the current key, title, state and dates, or `access: 'none'`, alike for a
  missing, a deleted and an unreadable one.
- **The tables follow the stored document** (migration
  `20270109100000_pm_page_mentions`): each store that projects brings
  `PageItemMention` ("Mentioned in pages", `GET /pm/work-items/:id/pages`) and the
  page's `Mention` rows to what the validated content names, in its transaction.
  A content that did not project, or a deleted page, leaves both.
- **A mention is its author's write** (Islestone's ADR 0015 §6): the server
  keeps which person each Yjs client id belongs to, refuses an update that adds
  under another person's id and closes its connection, and records a new mention
  as whoever's client typed it, if they may edit the page. Only a member who may
  read the page is recorded. Islestone marks a mention seen at each store; here
  only when the content projected, so a mention in a refused store is not lost.
- **What follows**: the mentioned watch the page and hear "{who} mentioned you on
  "{page}"", once a day per page (from A26b, per comment too), with an email at once by default
  (`PM_PAGE_MENTIONED`; the Inbox and the digest drop it for somebody who may no
  longer read the page). Never the text. 5 of the module's 21 bell types wait.
- **Watching** (`GET/PUT/DELETE /pm/pages/:id/watch`): the creator watches, and
  the migration made the creators of the pages that existed watch them. A
  comment rings them (A26b).
- **A work item links a page** (`WorkItemLink` type `PAGE`, the page's id): its
  current title, or "No access"; a page the caller cannot read is a 404.
- The scale seed names items on about 30 % of its pages; the three reads are
  plan-checked at Islestone's budgets.
- **Tests.** `tests/integration/pm-page-mentions.test.ts` (with the collaboration
  server running), `tests/unit/pm/collab/attribution.test.ts`.

As built (A26b, comments on a page, on the server; Islestone's 4.1d, its
decisions 355, 356 and 364):
- **A page's comment is a `PmComment` whose parent is a page** (migration
  `20270109110000_pm_page_comments`; one parent, by CHECK), so its text is an
  item comment's: item text, sanitised, both columns encrypted. An item's
  comment never replies, anchors or resolves.
- **An anchor is two Yjs relative positions**, never the anchored text: base64,
  at most 512 characters each, on a root only, all by CHECK. The browser (A26c)
  reads them against the live document; one it cannot place is shown as a
  comment on text that is gone, never dropped.
- **Replies are one level deep** (a trigger, and the key keeps a reply on its
  root's page), at most 200 a conversation. Anyone who may comment resolves and
  reopens a root. The author edits; the author, or one who administers the
  module (audited `COMMENT_MODERATED`), deletes, a root with its replies.
- **Routes**: `GET/POST /pm/pages/:id/comments`, `PATCH/DELETE …/:commentId`,
  `PUT …/:commentId/resolution`; read under `pm_pages.view`, written under
  `pm_pages.comment`, which a Viewer lacks. 1,000 comments a read, and whether
  there are more. An archived project's pages take none (409).
- **What follows**: mentions as on an item, for people who may read the page;
  the commenter and the mentioned watch it. The page's other watchers hear
  "{who} commented on "{page}"" (or replied), in the bell and the daily digest,
  never at once by email (`PM_PAGE_COMMENTED`). A mention's bell and email are
  once a day per source, as on an item, where Islestone's are once a day per
  page; so a second comment naming somebody the same day still tells them.
  Each write tells the open page through its `comments` notice. 4 of the
  module's 21 bell types wait.
- **Not here.** Files on a comment (A32), its search text (A27), automation
  events (A35).
- **Tests.** `tests/integration/pm-page-comments.test.ts`.

As built (A26c, mentions, embeds and links in the browser):
- **What a page names is drawn as the reader may see it now**, in the live
  editor and in a stored page alike (`editor/references.tsx`): the ids of the
  document are read together, a hundred at a time, and an item or a page the
  reader may not see reads "No access", never its title or id. A person is a
  chip only once the page has recorded the mention, so one just typed is plain
  text until the next store.
- **Naming something**: `@` lists the people (the item text's own list, now
  `PersonPickList.tsx`); the slash menu gains "Work item" (an embed), "Mention
  work item", "Link to page" and "Mention person".
- **Around it**: a page's header has "Watch"; an item's Links tab shows a linked
  page by its title, offers "Link a page", and lists "Mentioned in pages".
- **Not here.** Islestone's "Create work item" from the slash menu and the
  toolbar, and a typed key (`WEB-12`) turning into a chip; a written mention
  works through the menu.
- **Tests.** `tests/rendered/pm-page-references.test.tsx`, and a case in
  `pm-work-item-detail.test.tsx`.

As built (A26d, comments on pages in the browser):
- **The panel** (`components/pm/pages/comments/`) stands under the page's text:
  a conversation is a root comment with its replies, on the page or on a piece
  of its text. "Comment on selection" sends the piece's place as two Yjs
  relative positions, never the text; the quote is read from the live document,
  so it follows an edit, and a piece since deleted reads "The text this was on
  was removed".
- **The editor and the panel load apart** and meet through a bridge the page
  holds (`comment-bridge.ts`, Islestone's decision 355). An open conversation's
  text is highlighted by a decoration, never a mark: a comment changes nothing
  in the document, and a reader who may not edit it can still comment.
- **Resolved conversations are folded**; a bell's or an email's link
  (`?comment=<id>`) opens its own, resolved or not. A delete goes through the
  undo toast. The buttons are the server's affordances.
- **Not here.** Files on a comment (A32). The panel's live refresh is A28b's.
- **Tests.** `tests/rendered/pm-page-comments.test.tsx`, over a real editor and
  a Yjs document.

As built (A27a, page versions on the server; A27 is Islestone's 4.1e to 4.1g in
three parts: a, this; b, versions in the browser; c, export. Page search is
A11d, because it needs the search configuration. Item rich text came with
A12d):
- **When one is made** (Islestone's decisions 348 to 350; `domain/pm/page-version.ts`).
  A pause of ten minutes ends a session: what it left is recorded when the next
  one's first store arrives, dated when it was stored. While a session goes on,
  one is recorded each hour. "Save version" records the live document with an
  optional name (120 characters); a restore first records what the page holds.
  A row names who saved or restored, and who had edited since the last.
- **The store path is the only writer** (`page-content-store.ts`): a version is
  written in the transaction of the store that calls for it, under the lock on
  the page's content row, so numbers never meet. "Save" and "Restore" are sent
  to the collaboration server's private port; without it they answer 503 and
  nothing changes. If a restore's store fails, the live document is restored and
  the next store records what it replaced.
- **A restore is a new change**: the version's content is written into the live
  Yjs document as one edit by the person, seen by every open editor. No version
  and no history is rewritten. A mention it brings
  back was typed by nobody now, so it rings nobody.
- **The table is write-once** (migration `20270113100000_pm_page_versions`,
  trigger `page_version_write_once`): only the key rotations' re-wrap of
  `contentJson` is admitted, and only an automatic version may be deleted, unless
  its page or its workspace goes. `app_user` may not update it at all (Islestone
  granted that). The content is encrypted under the workspace's key; the name,
  the numbers and the people's ids are not.
- **Retention**: the nightly `pm-page-version-compaction` keeps every automatic
  version for 7 days, the last of each day to 90, then the last of each week, at
  most 500 a page. Saved and before-restore versions stay as long as the page.
- **Reading** (`GET /pm/pages/:id/versions` and `/versions/:versionId`, or
  `current`): anybody who may read the page. The content is answered as the
  validated document, which holds ids only and is drawn as a stored page is, and
  as Markdown for the compare, where a person, an item or a page the reader may
  not see now reads "Unknown person" or "No access". Islestone answered sanitised
  HTML from `@tiptap/static-renderer`: not needed here, so not carried.
- **Corrected on the way**: an edit that only deletes text leaves the Yjs state
  vector as it was, which Islestone read as "nothing changed", so the page's time
  did not move. The store now also asks whether somebody edited.
- **Left out**: a canvas's versions (A30).
- **Tests.** `tests/integration/pm-page-versions-collab.test.ts` (the collaboration
  server and its private port running), `tests/unit/pm/page-version.test.ts`,
  `page-markdown.test.ts`, `tests/guards/pm-page-version-write-seam.test.ts`.

As built (A27b, page versions in the browser):
- **The page** (`/pm/pages/:id/versions`, "Versions" in a page's header, for
  every reader): the list with "Current" at its head, each version's origin, time
  and people (named only for a reader of work items, else counted), and the chosen
  one drawn read-only.
- **A version is drawn as a stored page is** (`editor/DrawnPage.tsx`, taken out of
  A25's `StoredPageText`): the schema's own extensions, each reference read for
  the reader now. A mention in it is a chip only while the page has it recorded,
  else plain text.
- **"Restore this version"** goes through the undo toast: sent when its window
  closes. "Save version" and "Restore" stand only where the server offered them.
- **The compare** is a line diff of the two Markdown texts, "Current" as a side
  like any version. It shares the policies' `VersionDiff` chunk; that component
  itself takes every version's text at once. It and Tiptap load on demand.
- **Not here.** The list is not live, as in Islestone: it re-reads after its own
  writes and on focus. A canvas's versions (A30).
- **Tests.** `tests/rendered/pm-page-versions.test.tsx`.

As built (A27c, a page's export and print view; A27 is complete, with page
search in A11d):
- **"Download Markdown"** (`GET /pm/pages/:id/export?format=md`, `pm_pages.view`):
  the title and the stored text, for every reader, with the headers of the time
  export (A20d). It is the compare's own Markdown, so what the reader may not see
  reads "No access" there too; links are absolute.
- **"Print"** (`/pm/pages/:id/print`, in a new tab): the stored text drawn as
  everywhere else, every toggle open, on portrait paper and always in the light
  theme. The browser's own dialog prints it or saves it as PDF. No PDF is made on
  the server (Islestone's decision 365).
- **Each is recorded** as `PAGE_EXPORTED` with its format, in the transaction that
  read the page, never the title or the text. The links prefetch nothing, since
  opening the print view is recorded.
- **Where it differs.** Islestone's print view has a layout of its own without the
  app's shell; here it stands under the shell, whose chrome does not print, as the
  Statement of Applicability's does. The download header carries ASCII only
  (`lib/http/content-disposition.ts`), so a title in another alphabet downloads as
  `page.md`; Islestone sent the name in full.
- **Tests.** "a page read out" in `tests/integration/pm-page-versions-collab.test.ts`,
  `tests/unit/pm/page-export-filename.test.ts`,
  `tests/rendered/pm-page-print.test.tsx`.

As built (A28a, the module's live client; A28 is Islestone's 4.3b and 4.3c in
three parts: a, this; b, the views that follow it; c, presence). The stream
itself is F2's (`GET /api/t/:slug/pm/change-notices`); nothing read it before:
- **One stream a tab** (`LiveUpdatesProvider`), opened by the module's own layout,
  so no other product's page opens one. It closes after the tab has been hidden
  for five minutes and opens again when it is shown.
- **Catching up.** After a gap the module's reads are made again, spread over 3
  seconds; the server's planned 15-minute renewal is not a gap, so nothing is
  read then. A change of the person's own access refreshes the page as well.
  After 30 seconds without the stream the module's frame says "Updates paused".
- **`GET /pm/work-items/rows?ids=`** (`pm_work_items.view`, at most 100): the list
  rows of the items a notice named, each `access: read` or `none`, one answer for
  missing, deleted and invisible (Islestone's decision 430). A notice carries ids
  only; what changed is always read under the reader's own key and visibility.
- **The stream's minute re-check** now compares the person's module role as well
  as what they see, so a Guest's notices are the ones their pages would show.
- **Left out**: Islestone's count of reads made because of a notice
  (`live.refetches`), which needs a header on Platform's shared client.
- **Tests.** `tests/rendered/pm-live-updates.test.tsx`,
  `tests/unit/pm/live/change-notice-stream-client.test.ts`,
  `tests/integration/pm-work-item-rows.test.ts`,
  `tests/guards/pm-change-notice-client-seam.test.ts`.

As built (A28b, the views that follow it; Islestone's decisions 429 to 431):
- **Work items.** The list, the board, the timeline and the calendar place the one
  changed row where it belongs; a list that cannot tell (free text, "watching",
  "current cycle") asks the list route for those ids alone, and only an order the
  browser cannot compare reads the list again. An open item reads itself and the
  section that changed. The code loads when a tab first hears such a notice.
- **Nothing typed is lost.** A title or description being edited keeps its text and
  the version it began from, so saving over somebody else's change is refused, not
  silent. A notice for an item this tab is writing waits for that write.
- **Also live**: cycles, milestones, saved views, the page tree, a page's
  breadcrumb, its comments and its item chips, the Deleted lists, and the Inbox (a
  new bell records a notice that names the person and nothing else). A changed
  project, cycle or milestone refreshes the view configuration, once a second at
  most.
- **Not live**, as in Islestone: the workload, analytics, time, the roadmap, goals,
  settings and a page's versions. A cycle's and a milestone's counts follow their
  own notices, not each item's (its decision 497). All read again on focus.
- **Tests.** `tests/rendered/pm-live-views.test.tsx`,
  `tests/unit/pm/live/live-place.test.ts` (what is placed equals what a new read
  would show, over drawn lists), `tests/unit/pm/live/live-work-items.test.ts`.

As built (A28c, presence; Islestone's decisions 433 to 436 and 438; A28 is
complete):
- **"Here now"** on an item (page and sheet) and beside a page's title: the other
  people who have it open, up to five, then "+N". On an item each is said to be
  viewing, editing the description or writing a comment; an idle one (tab hidden
  for 2 minutes) is dimmed and said to be away. The reader is never shown to
  themselves. The code loads on demand, so no route's first load carries it.
- **An item's room** is a document of the collaboration server,
  `<tenantId>/item/<workItemId>`, on the tab's one socket. It is read-only and is
  never loaded, stored or audited: presence lives in the server's memory while the
  connection is open and nowhere else. The server sets who the person is and keeps
  `doing` and `idle` of what the browser sends; content closes the connection
  (`presence-only`).
- **Who may join**: `POST /pm/work-items/:id/presence-token`
  (`pm_work_items.view`, a signed-in person only: an API key or an agent is refused
  403, and a Guest holds no such key). The token is its own kind (`i1`), read only
  and lives a minute; a page's token never opens a room, nor the other way round.
  The room asks again at each refresh (45 seconds) and at once when the item or its
  project is deleted or the person's access changes.
- **A page** needs no room: its row reads the page's own awareness, and says only
  who, since the carets show where.
- **The caps** count pages and rooms together, 30 a person in a workspace. The
  connection gauge now says which kind.
- **Without the collaboration server** nobody is shown and nothing else changes;
  the tab keeps trying its one socket, as an open page already does.
- **Left out**: Islestone's end-to-end tests of two browsers, which need the
  collaboration server in the end-to-end jobs.
- **Tests.** `tests/integration/pm-presence.test.ts`,
  `tests/rendered/pm-here-now.test.tsx`, `tests/unit/pm/collab/presence.test.ts`,
  and the token, limit, page body and item detail suites.

As built (A29a, a canvas on the server; A29 is Islestone's 4.2a and 4.2b, its
decisions 375 to 397):
- **A canvas is a page of another kind** (`Page.kind`, `TEXT` or `CANVAS`,
  migration `20270117100000_pm_page_kind`): the tree, its visibility, move,
  delete and restore are a page's. The kind is chosen at creation and a trigger
  (`page_kind_immutable`) refuses a change, since the stored state is read by it.
- **The schema** (`src/lib/pm/canvas/schema.ts`, the one place the browser and
  the collaboration server share): Islestone's own Zod allowlist over the records
  tldraw 3.15.6 writes, with no tldraw code in it, so the server and the worker
  hold none. Text, sticky, shape, frame, connector, freehand and line; every
  property by name; text as paragraphs, lists three deep and links that pass the
  pages' rule. No image, video, embed or bookmark and no asset record, so a
  canvas asks no other host for anything. At most 2,000 shapes, 4,000 connector
  ends and 2,000 characters in a shape (decision 389).
- **The server decides what is kept** (`src/lib/pm/collab/server.ts`,
  `canvas-content-store.ts`): a record the schema refuses is left out of the
  stored projection and counted. Past a cap nothing is stored, the editors are
  told which (`canvas-full`, with the count and the limit) and closed, and the
  document takes no more. A page's own limits (a 4 MB state, a 1 MB message)
  hold as well.
- **What is stored**: the validated records as JSON beside the Yjs state, both
  encrypted, and the shapes' words in reading order as the page's plain text.
  Everything that reads a stored page (the stored view, the export, the print
  view) reads a canvas as a list with one item a shape (`text-document.ts`);
  Islestone answers the text alone.
- **Changes from the server** go through the private port as named operations
  (add, set properties, remove), at most 500 records, applied whole or refused
  with a 422. No usecase sends one yet: A30's restore and the agents' approved
  proposals will.
- **Presence** holds who, idle, a pointer and at most 40 selected shapes, set or
  checked by the server (decision 390).
- **Corrected on the way**, as A27a did for a page: a change that only deletes
  shapes moves the page's time too.
- **Not here.** Versions, until A30b. Comments stand on
  the canvas as a whole; one on a piece of text is a 400 `ANCHOR_NOT_TEXT`. The
  schema stands at revision 1; A30's work item shape is revision 2.
- **Tests.** `tests/unit/pm/canvas/`, `tests/integration/pm-canvas-collab.test.ts`
  (the collaboration server running), `tests/guards/tldraw-pinned.test.ts`.

As built (A29b, the canvas in the browser; A29 is complete):
- **Creating one**: "Canvas" beside "Page" on a tree's own page, with its own
  dialog. A canvas may hold subpages; a subpage made from a page's menu is a
  text page, as in Islestone.
- **The editor** (`src/components/pm/canvas/CanvasEditor.tsx`, the module's one
  door to tldraw, `tests/guards/pm-canvas-editor-single-seam.test.ts`) is this
  repository's tldraw 3.15.6, loaded with `next/dynamic` after the document has
  synced, so no route's first load holds it. Its watermark is shown as tldraw
  shows it, no licence key is passed, and nothing of the product's is drawn over
  the canvas. Eleven tools; no image, embed, bookmark, group or second page, and
  no action that would make one.
- **Together**: each person's changes are theirs to undo; pointers and selections
  of others are drawn, never written. Offline, writing goes on in the tab.
- **Read-only** for a reader, below `md` (a preview fitted to the content,
  decision 391), while reconnecting, and when a newer version saved the canvas.
  Each is said, as are a passed cap with its numbers and the changes a canvas
  did not take.
- **Its words are always there to read**: tldraw's own keyboard path (Tab between
  shapes, each announced; the shortcuts dialog), "Download Markdown" and "Print"
  for every reader, the text as last stored while the collaboration server cannot
  be reached, and the live document's when the editor fails to load.
- **In both languages**, tldraw's menus included (the process canvas's
  translation). tldraw's language and colour menus are left out: both follow the
  product, and a changed theme no longer mounts the editor again, which in
  Islestone lost the undo history.
- **Nothing is fetched from another host.** Fonts are the process canvas's; the
  icon sprite and the message file are vendored beside them
  (`public/vendor/tldraw/3.15.6/`, with tldraw's licence). tldraw loads its
  embeds' icons even where none can be made: switched off (Islestone pointed them
  at files it does not serve). Shapes copied from another tldraw canvas lose what
  this one does not hold before they are put on it (`src/lib/pm/canvas/paste.ts`);
  Islestone takes them back out after, so an image among them could be drawn, and
  its address asked, first.
  One request is left: tldraw's own licence check asks `cdn.tldraw.com` for a
  small image in production. Islestone's CSP refused it; this product's
  `connect-src` admits any `https:` address, and the process canvas makes the same
  request, so it is the owner's to decide.
- **Corrected on the way**: Islestone's tool list named the shape tool `geo`,
  which is not its name on tldraw's toolbar, so Rectangle and Ellipse were not
  offered; they are here.
- **"Here now"** beside a canvas's title is the page's (A28c), read from the
  canvas's own awareness.
- **Not here.** Work items, versions, "Tidy up" and an export: A30. (Until A30c
  tldraw's own menu exported SVG and PNG, unrecorded.)
- **Tests.** `tests/rendered/pm-canvas-body.test.tsx`, `pm-canvas-editor.test.tsx`
  (a real tldraw), `pm-pages.test.tsx`, `tests/unit/pm/canvas/paste.test.ts`. No
  browser walk was made.

As built (A30a, work items on the canvas; A30 is Islestone's 4.2c and 4.2d, its
owner decisions 381, 383, 384, 387, 389 and 392 to 396, in three parts: a, work
items on the canvas; b, a canvas's versions; c, "Tidy up" and the export):
- **A work item shape** holds an item's id and a size and nothing else
  (`src/lib/pm/canvas/schema.ts`; 500 to a canvas, decision 389). Its card reads
  the item through the pages' own refs read, live, as this reader may see it now;
  one they may not see, a deleted one and one that never was read "No access"
  alike, and the page holds nothing that tells them apart, the id included. So do
  the shape's name to a screen reader and its picture in an export.
- **The schema's second revision** (decision 387): the collaboration server
  carries a canvas over when it loads it (`src/lib/pm/canvas/schema-upgrade.ts`),
  before a client syncs. A tab still on the first revision opens it read-only,
  "saved by a newer version".
- **The bar above the canvas**, each part where `canvasAffordances`
  (`src/app-layer/policies/pm/canvas.ts`) offered it: "Add work item" (a search,
  several at once); "Create work items" from selected stickies, texts and drawn
  shapes; "Make it a dependency" for a connector between two items the person may
  see, which asks first and goes through the relation route. A pasted or dropped
  key, or an item's address in this workspace, becomes a shape too. For the one
  selected item the bar has its link, the keyboard's way to what a card's link
  opens.
- **"Create work items"** (`POST /pm/pages/:pageId/canvas/work-items`,
  `pm_work_items.create`; `pm_pages.edit` and `pm_projects.view` asked in the
  usecase): up to 100 titles in one transaction through the create path's own
  core, so every item is numbered, checked against its type's field set, audited
  and announced as any other; a refusal names its row and shape and writes
  nothing. One `WORK_ITEMS_CREATED_FROM_CANVAS` has counts and ids, never a title.
  The person's own editor then turns the shapes into the items', their connectors
  kept, as one step to undo. An item whose shape somebody deleted meanwhile is
  named, with "Place them".
- **"Mentioned in pages and canvases"** on an item lists both; a canvas's words
  are in the page search (decision 396).
- **Beyond Islestone**: a canvas's Markdown, print and stored text name its items
  where they stand, each reader's own view of them (Islestone leaves them out);
  labels for the export are held by editor, not for the whole tab; a drawn shape's
  card keeps its size, a text's takes the card's (Islestone gave it the text's
  width).
- **Tests.** `tests/integration/pm-canvas-work-items.test.ts`,
  `pm-canvas-collab.test.ts`, `tests/rendered/pm-canvas-items.test.tsx` (a real
  tldraw), `tests/unit/pm/canvas/`. No browser walk was made.

As built (A30b, a canvas's versions; Islestone's 4.2d, its owner decisions 361
and 395):
- **A canvas keeps versions as a text page does**: saved ones, automatic ones by
  the same quiet and hourly rules, and one before each restore, thinned by the
  same nightly job. Each holds the validated records (`contentJson`) and, new,
  the Yjs state they came from (`PageVersion.yjsState`, migration
  `20270119100000_pm_canvas_versions`, encrypted, NULL on a text page's). The
  write-once trigger lets a key rotation re-wrap one of the two columns at a time.
- **One writer** for both kinds (`src/app-layer/usecases/pm/page-version-store.ts`),
  called by the two store paths in their own transaction
  (`tests/guards/pm-page-version-write-seam.test.ts`).
- **A restore** goes through the private port, as a page's: it reads the version
  from its state, carried to this schema revision and validated, or from its
  records when there is no state it can read, and writes the difference over the
  live canvas in one Yjs transaction (`src/lib/pm/canvas/restore.ts`). Open
  editors see it at once and go on. A canvas past a cap takes none (409).
- **Drawn and compared**: the Versions screen draws a canvas's version with the
  editor's read-only preview, connected to nothing, and compares two by their
  shapes (`src/lib/pm/canvas/diff.ts`): the newer drawn with an outline round what
  it added, moved or changed, and every change in words beside it, a removed
  shape's too. A card, in the drawing and in the list, is the item as this reader
  may see it now. The editor's frame is `CanvasFrame.tsx`, its one loader.
- **The private port** now takes a save and a restore for a canvas; a text sent
  to a canvas, or operations to a text page, are still a 400 `kind`.
- **Beyond Islestone**: a connector whose end moved is listed as "Connector end",
  and an item's shape is named in the list of changes (Islestone lists it by its
  kind alone).
- **Tests.** `tests/integration/pm-canvas-versions.test.ts` (the collaboration
  server and its private port running), `tests/unit/pm/canvas/versions.test.ts`,
  `tests/rendered/pm-canvas-versions.test.tsx`, `pm-canvas-editor.test.tsx` (the
  outlines on a real tldraw). No browser walk was made.

As built (A30c, "Tidy up" and a canvas's export; Islestone's 4.2d, its owner
decisions 381, 384 and 522; A30 is complete):
- **"Tidy up"**, left to right or top to bottom, lays out the selection of two
  shapes or more, else the whole canvas (`src/lib/pm/canvas/tidy-up.ts`), with the
  process canvas's own layout (`src/lib/processes/canvas-auto-layout.ts`), which
  keeps a group's centre. A connector orders the shapes it joins and is never
  moved; a frame's shapes are laid out inside it, and it grows to hold them and
  never shrinks. One change of the canvas and one step to undo, for everybody on
  it at once. Offered with `pm_pages.edit`, while the canvas takes the person's
  edits.
- **"Export"**, PNG or SVG, light or dark, of the selection or the whole canvas,
  for every reader (`src/lib/pm/canvas/export.ts`): drawn in the browser by
  tldraw, on the process canvas's own background colours. A card in the picture is
  the item as that reader may see it. The file is named after the canvas.
- **Recorded, which Islestone's is not**: `GET /pm/pages/:pageId/canvas/export`
  (`pm_pages.view`; a POST until 2026-12-27, which a module that may only be read refuses) writes `PAGE_EXPORTED` with the format and "selection" or
  "canvas", never the title or a word of the drawing, before the file is made; no
  record, no file. tldraw's own ways out (its SVG and PNG exports, copy as an
  image, print) are removed from its menus and shortcuts. Copying shapes stays:
  it is how they move between canvases.
- Both are menus above the canvas, worked by keyboard, that say first what they
  act on. Their code, dagre included, is loaded when one is used.
- **Tests.** `tests/unit/pm/canvas/tidy-up.test.ts`, `export.test.ts`,
  `tests/rendered/pm-canvas-tools.test.tsx` (a real tldraw),
  `tests/integration/pm-canvas-export.test.ts`. No browser walk was made, so no
  exported file was looked at.

As built (A19a, estimates on the server; A19 is Islestone's 3.4a and 3.4b in
four parts: a, estimates on the server; b, estimates in the browser; c, time
entries on the server; d, timers and time in the browser):
- **Model** (migration `20261225100000_pm_estimates`; Islestone's decisions
  257 to 259): `Team.estimateUnit` (`POINTS`, `HOURS` or NULL, a team that does
  not estimate, the default), and `estimatePoints` (0 to 100) and
  `estimateMinutes` (0 to 60,000) on the item, the item template and the
  transition record, their ranges held by CHECK. The unit is the TEAM's, as in
  Islestone, so a project has no setting of its own. Changing the unit moves no
  value: an item keeps both columns, and only the current unit's is shown,
  written and counted, so switching back brings the old values back.
- **The write**: `PUT /pm/work-items/:id/estimate` (`pm_work_items.edit`,
  `value` or `null`, optionally the `unit` the person saw), versioned through
  `If-Match` and audited as `WORK_ITEM_ESTIMATE_CHANGED`. 409 `ESTIMATES_OFF`
  on a team that does not estimate (clearing included), 400 `ESTIMATE_UNIT`
  and `ESTIMATE_RANGE`. A closed item may still be estimated. The team's unit
  is `PATCH /pm/teams/:id` under `pm_admin.manage`.
- **Copies**: a create, an accepted intake request, an item template, a
  project template's starter items and a repeat carry the estimate; a copy
  into a team with another unit leaves it out, named `estimate:unit`. A move
  keeps both columns.
- **Field sets**: `estimate` is a configurable field (the CHECK widened); its
  rule counts only on a team that estimates.
- **The burn-up** takes `?measure=points|hours`, offered (`measures`) only in
  the unit the cycle's team uses now, else 400 `MEASURE_UNAVAILABLE`; each day
  names how many items in scope have no estimate. The record's trigger watches
  both columns; its rows from before say NULL.
- **As Islestone, no more**: no sort, filter, board lane or total over an
  item's sub-items exists for estimates there, and none is added here.
- **Left out**: the automation event (A35), the public API's fields (A37), and
  estimates in the scale seed (A21, which reads them). The watchers hear a
  change since A19d3.

As built (A19b, estimates in the browser):
- **The field** (`fields/EstimateInput.tsx`, Islestone's): a text input in the
  team's unit, on the item's page and sheet (saved on blur or Enter, with the
  version and the unit it was typed in), in the create dialog, in a template,
  and in an intake accept whose type requires it. Points are a whole number;
  hours read "2h 30m", "1.5h", "45m" or a bare number of hours, and here also
  the Bulgarian units ("2 ч 30 мин"), which Bulgarian readers are shown. Text
  it cannot read is not sent, and the field says why. A team that does not
  estimate has no field, whatever the type requires (`useFieldSet` asks the
  server's evaluator with the team's unit).
- **Where it shows**: an "Estimate" column of the list, hidden until the column
  gear shows it, and a badge on the board's card.
- **Settings → Teams** gains an "Estimates" column, and its Rename became Edit:
  the name and Points, Hours or Off. A new team's unit is a second request, as
  the create route takes a name only.
- **The burn-up** offers the switch between items and the team's unit, a line
  naming the scope and the items without an estimate, and that count per day in
  its table.

As built (A19c, time entries on the server; Islestone's 3.4b without its timer):
- **Model** (`TimeEntry` in `pm-time.prisma`, migration
  `20261225110000_pm_time_entries`; Islestone's ADR 0012 §2, decisions 260 to
  267, 277 and 278): a person's minutes on one work item on one date, with the
  project it was recorded in, a billable flag and an encrypted description. The
  database holds 1 to 1,440 minutes, the author equal to the person, one
  running timer per person per workspace, and the item's link clearing only
  itself when the item is purged. The timer's columns and its rules are in the
  table; nothing started one before A19d1.
- **Writes** (`pm_time.track`; `POST /pm/time-entries`, `PATCH` and `DELETE
  /pm/time-entries/:id`): the signed-in person, for themselves; an API key, an
  agent or a job gets an audited 403 `NOT_A_PERSON`, another person's entry a
  404. The item is live and visible, open or closed, its project not archived.
  A day holds at most 24 hours (409 `DAY_FULL`), checked under the week's
  advisory lock. A change reads the entry again under that lock, so two changes
  at once cannot overfill a day (Islestone reads it once, before the lock).
  A delete is for good. Audited as `TIME_ENTRY_CREATED`, `_UPDATED` and
  `_DELETED`, with dates, minutes and ids, never the description.
- **Reads**: `GET /pm/time-entries?week=` is one's own week; another member's
  asks `pm_time.approve` (audited 403 `TIME_APPROVE_REQUIRED`). `GET
  /pm/work-items/:id/time` gives everyone's entries and the total to
  `pm_time.view`, only one's own to `pm_time.track` alone.
- **What outlives what**: an entry keeps its project when its item moves, reads
  "Deleted item" once its item is deleted or purged, and stays when its person
  leaves the workspace. A purged project with time leaves a tombstone (A20f).
  Erasing a person stops on their entries, as on the other
  records they authored in the module (`User` is a RESTRICT key).
- **Plans and seed**: three plan checks with Islestone's budgets, and half a
  year of time in the scale seed.
- **Left out**: the timer (A19d), the week's freeze, the project's billable
  default, rates and totals (A20), so an entry is billable only when the person
  says so; the business metric Islestone counts entries with; the public API
  (A37). The browser came with A19d2.

As built (A19d1, the timer on the server):
- **One timer a person a workspace** (Islestone's decisions 262 and 263). `POST
  /pm/time-entries/timer` starts one on a live, visible item of an unarchived
  project and, in the same transaction, stops and records the one that was on.
  It is an entry without minutes, dated today in the browser's zone (400
  `TIME_ZONE_UNKNOWN` for a name that is no zone). `GET` returns the running
  one with its item, the server's clock and whether it stopped counting.
- **Stop** (`POST /pm/time-entries/timer/stop`) records the minutes since the
  start, rounded, at most 12 hours, with no job behind the cap; or fewer, when
  the person states them (400 `TIMER_MINUTES` for more). Under 30 seconds is
  discarded, with a `TIME_ENTRY_DELETED` audit row. 409 `TIMER_OFF` when none is
  on, `TIMER_ON` for a lost race or a change of a running entry, `DAY_FULL` when
  the day cannot hold it: the timer then stays on. Deleting a running entry
  discards the timer.
- **Locks**: the person's timer lock first, then their weeks in date order. A
  delete reads a running entry again under the lock, so its audit row names what
  was deleted.
- **A removed member's timer** stops in the removal's second pass
  (`member-removal.ts`), after the membership's lock, and is recorded within
  what its day still holds, so a full day cannot fail the removal.
- **Guard and plans**: `pm-time-entry-write-seam` holds who starts, stops and
  finishes a timer, and that only the removal stops another person's. The plan
  check "a day's total" now covers the running timer's read.
- **Left out**: Islestone's business metric; the palette's Start and Stop timer
  commands (the palette offers the module's pages, not its acts); the public API (A37).

As built (A19d2, time in the browser):
- **My time** (`/pm/time`, `MyTimeView`; the rail's second entry, for
  `pm_time.track`): the person's Monday-to-Sunday week as a grid, a row an item
  and a column a day, with the day, item and week totals. An empty cell adds an
  entry, a cell with one entry changes it, a cell with several lists them in a
  sheet. The arrow keys, Home and End move between cells. The week is in
  `?week=`; the server picks this week in `NOTIFICATIONS_TZ` when the address
  names none, and answers 404 to whoever records no time.
- **An item's Time panel** (`TimePanel`, on the item's page and sheet): time
  spent, everyone's or one's own as the server answers, beside an hours
  estimate; Add time, Start and Stop timer; the entries, one's own with Edit and
  Delete. The item's affordances gained `time` (`view`, `track`), so a person
  offered neither never asks for it.
- **One dialog** (`TimeEntryDialog`) for both. A duration is read by the
  estimate's parser, so "1h 30m", "1.5h" and "1 ч 30 мин" all work, and is shown
  in the reader's language. The server's refusal (a full day) stays in the
  dialog. A delete leaves the lists at once and is sent when the undo toast
  closes.
- **The timer bar** (`TimerBar`) stands above every page of the module's two
  frames, `/pm` and `/admin/pm`: the item, the time counted on the server's
  clock, Stop, and "Stopped counting at 12 hours". Islestone's sits in its
  product's top chrome; here that bar is shared with the other products, whose
  pages carry none of this. It takes no room while no timer is on, and is read
  again when the window gains focus.
- **Not here**: a way to state fewer minutes at Stop, or to discard a running
  timer; both came with A20e. The week's timesheet and its status, everyone's
  totals and the project's billable default came with A20c.
- **Tests**: `tests/rendered/pm-time.test.tsx` (both languages, axe),
  `tests/unit/pm/time-week-grid.test.ts`, and the page's read in
  `tests/integration/pm-time-entries.test.ts`.

As built (A19d3, what the earlier parts left for estimates and time):
- **An estimate's bell**: an item's watchers hear a new or cleared estimate, as
  in Islestone, worded in the reader's language ("estimate 2h 30m" reads
  "оценка 2 ч 30 мин"). A12b's writer rings it; A19a had left it for A12.
- **The audit log's words**: the `TimeEntry` entity had no label, so the audit
  log named it by its code. It has one in both languages now, and the guard that
  holds the labels (`bulgarian-ui-chrome-sources`) knows the helper that writes
  A19c's three `TIME_ENTRY_*` codes.
- **Already done**: the burn-up's points and hours (A6b) and the templates'
  estimates (A7) came with A19a and A19b. Neither left anything for time.

As built (A20a, timesheets and their approval on the server; A20 is
Islestone's 3.4c and 3.4d in seven parts: a, this; b, rates and totals on the
server; c, the browser; d, the export and the Monday reminder; e, a timer whose
day is full; f, the tombstone of a purged project; g, the export as Excel):
- **A submitted week** is `Timesheet`: one per person and Monday, no row until
  its first submit, then SUBMITTED, APPROVED, RETURNED or WITHDRAWN. The person
  submits (`POST /pm/timesheets`) and takes back (`.../withdraw`) under
  `pm_time.track`; whoever holds `pm_time.approve` approves, returns or reopens
  (Islestone's decisions 256 and 268 to 270), never their own week: an audited
  403 `OWN_TIMESHEET`, and a CHECK besides. Every act is a signed-in person's.
- **The switch** is `TenantTimeSettings`: off until an Owner or Admin of the
  module (`pm_admin.manage`) turns it on. It also names the workspace's
  recipient list that hears of a submitted week; none means everyone who may
  approve, at most 50. The first write takes an advisory lock, since there is no
  row yet to lock; Islestone locks the row only.
- **The freeze**: a trigger refuses any change to a time entry in a submitted
  or approved week, whoever writes it; the usecases answer 409
  `TIMESHEET_FROZEN`. It lets through the key rotation's re-wrap, the purge
  clearing an item's link and the workspace's own deletion. A week and its
  entries are written under the same lock, so nothing slips in after a submit.
- **Bells and email**: `PM_TIMESHEET_SUBMITTED` to the approvers,
  `PM_TIMESHEET_RETURNED` (also for a reopening) and `PM_TIMESHEET_APPROVED` to
  the person, each a row on the notification preferences page. A return is
  emailed at once unless they choose otherwise. None carries the explanation,
  which is encrypted and never audited. The person hears only while they still
  record time here. A bell's week reads as a date, as the module's other bells
  do.
- **Reads**: `/pm/timesheets/week` (the status line), `/pm/timesheets`
  (`pm_time.approve`; waiting weeks oldest first, or those decided in 12 weeks)
  and `/pm/timesheets/[timesheetId]` with its entries.
- **Left out**: Islestone's business metric of decisions, as A19c left out the
  timer's. The links in the bells lead to pages that came with A20c.

As built (A20b, billable rates and time totals on the server; Islestone's 3.4d
without its export):
- **Who sees money** (Islestone's decision 274): `pm_time.rates` only, the
  module's Owners and Admins, in every read and write of a rate. Anybody else
  gets an audited 403 `PM_TIME_RATES_REQUIRED` from the rate routes, and `null`
  in place of each amount in the totals, their own time included. No role's
  answer is trimmed in the browser. `pm-policies.test.ts` asks each of the four
  roles; `pm-billable-rates.test.ts` reads each role's answers.
- **Rates** (`BillableRate`; decisions 272 and 273): the workspace's, a
  project's or a member's, whole minor units an hour, from a date until the
  next, or "no rate from this date". The most specific wins: project, member,
  workspace. A date's rate is replaced by setting it again; only one whose date
  has not come is removed. One currency a workspace, chosen before the first
  rate and fixed while one exists (409 `CURRENCY_IN_USE`). Audited
  `BILLABLE_RATE_SET` and `_REMOVED` with the level, scope and date, never the
  amount: Islestone's names it, but here an Auditor reads the audit log and may
  see no rate.
- **An approval fixes the rates**: it stamps each billable entry of the week
  with its rate and the level it came from; reopening clears them. The freeze's
  trigger admits exactly those two columns and nothing beside them. The write
  seam guard names `timesheet.ts` as the second writer, for the stamp alone.
- **Totals** (`GET /pm/time-totals`, `pm_time.view`): finished time over at most
  366 days by project, person, item or week, within the projects the reader
  sees. An amount is rounded per entry, so an answer is the sum of its rows.
  Billable time without a rate is counted apart. More than 2,000 groups is 422
  `TIME_TOTALS_TOO_LARGE`, never a cut answer.
- **A project's billable default** (decision 271) is
  `Project.timeBillableByDefault`, set by a rates holder; a new entry or timer
  that does not say takes it.
- **Differences from Islestone**: the totals' index holds its columns as keys,
  not as `INCLUDE`, because the platform's drift check admits no covering
  index. A save that names the currency asks `pm_time.rates` even when the
  currency is the same. A person who left keeps their name in the totals, read
  from `User` (`module-shared-tables.json`).

As built (A20c, timesheets, totals and rates in the browser):
- **The Time entry** has tabs (`TimeTabs`): My time, Timesheets for
  `pm_time.approve`, Time totals for `pm_time.view`. The rail's entry now shows
  to every role that sees time; a Viewer, who has no week of their own, is taken
  from `/pm/time` on to Time totals, as Islestone's entry opens there.
- **My time** carries the week's status line (`TimesheetStatusLine`): Submit,
  Take back, who decided and the explanation of a return. An empty week asks
  first. A submitted or approved week offers no change. The line says nothing
  while approval is off and the week was never submitted.
- **Timesheets** (`/pm/time/timesheets`): waiting or decided weeks; a row opens
  the week read-only, with Approve, Return or Reopen as the server offers them
  for that week. A return and a reopening need an explanation.
- **Time totals** (`/pm/time/totals`): the month so far, narrowed by dates,
  project, person and billable, added up four ways. The amount column stands
  only where the answer carries rates.
- **Settings → Time tracking** (`/admin/pm/time-tracking`): approval, the list
  that hears of a submitted week, and for a rates holder the currency, the
  workspace's rate and members' rates. A project's rates and billable default
  open from its page and from settings → Projects ("Time").
- **The entry dialog** starts billable as the item's project has it; for an item
  still to pick it says the project's default applies and sends nothing.
- **An amount is read in either notation**: "120,50" is 120.50. Islestone drops
  every comma, which would have set a Bulgarian reader's rate a hundred times
  too high.
- **Tests**: `tests/rendered/pm-timesheets.test.tsx` (both languages, axe).

As built (A20d, the export and the Monday reminder):
- **The export** (`GET /pm/time-totals/export`, `pm_time.view`; Islestone's
  decision 275): the entries behind Time totals' filter as CSV, one row each,
  through the platform's CSV writer, which makes a cell that starts like a
  formula harmless. The headings and yes or no are in the exporter's language.
  Rates and amounts are columns only for `pm_time.rates`; a description only on
  the reader's own entries or for `pm_time.approve`. At most 50,000 rows, else
  422 `TIME_EXPORT_TOO_LARGE`; the page then says so in place of its Export
  button. Audited `TIME_EXPORTED` with the filter and the count.
- **The reminder** (`pm-timesheet-reminder`, 09:20 in `NOTIFICATIONS_TZ`; its
  decision 276): while weeks need approval, whoever may record time, recorded
  some last week and has not submitted it gets one `PM_TIMESHEET_REMINDER`, a
  returned or withdrawn week included. It has its row on the notification
  preferences page, no email by default. A module's nightly job has an hour but
  no weekday, so it is enqueued every morning and reads nothing except on a
  Monday.
- **Left out**: the extra rate limit Islestone puts on the export, since the
  platform's limits here are the read tier's 120 a minute for every read. The
  Excel file came with A20g.

As built (A20g, the time export as Excel; Islestone's 3.4d and decision 275):
- **The same export, `&format=xlsx`**: one sheet with the CSV's rows, columns
  and language, days as dates and hours, minutes and money as numbers. A text
  is never a formula and carries the CSV's prefix. CSV stays the answer when no
  format is named. The audit row names the format.
- **Written by `write-excel-file` 4.1.23**, pinned exactly, in one
  file (`src/lib/pm/time/export-xlsx.ts`); its review is in
  `docs/dependency-risk-review.md`. The platform's own `write-xlsx.ts` holds no
  dates and no number formats.
- **Time totals** offers "Export CSV" and "Export Excel".

As built (A20f, the project tombstone; Islestone's 3.4c and 3.4d, its decisions
281 and 305):
- **What the purge leaves.** A project deleted 30 days ago that somebody
  recorded time in loses its items and everything it holds, as any purged
  project does, and keeps its row, marked `Project.purgedAt`: id, name, key
  prefix, version, and when it was made, archived and deleted and by whom. Its
  team, due date and initiative are cleared; two CHECKs hold that only a
  tombstone has no team and that a tombstone stays deleted (migration
  `20270106110000_pm_project_tombstone`). Until then such a project was kept
  whole (A19c); the first nightly purge turns each into a tombstone.
- **How.** In one transaction the time entries' link to the project is deferred,
  the row is deleted, so every child goes by the cascades the database declares,
  a table added later included, and the row goes in again under the same id. The
  project's billable rates are written back as they were, so no amount moves.
- **Time reads as before.** Every entry keeps its project and its minutes, its
  item reads "Deleted item", and an approved week keeps its fixed rates. The
  week, the timesheet, Time totals and the export give the same numbers; totals
  name the project by its key and name, marked deleted, with no team.
- **Nothing else reads a tombstone**: it is not listed, opened, priced anew,
  restored (404) or purged again, and it stays when its last entry goes. Its key
  prefix is never used again. A team that only tombstones named can be deleted.
- **The purge of a whole deleted workspace** removes tombstones and their time
  with the rest.
- **One difference from Islestone**: the rates go back as whole rows, so a
  column added to them later is kept too.
- **Tests.** `tests/integration/pm-project-tombstone.test.ts`,
  `pm-time-entries.test.ts`, `pm-billable-rates.test.ts`.

As built (A20e, a timer whose day is full): Stop is refused with `DAY_FULL` when
the day cannot hold what the timer counted, and the timer stays on. The bar and
an item's Time panel then ask (`StopTimerDialog`): record fewer minutes, at most
what the day still holds, or discard the timer, behind the undo toast.
Islestone's server takes both and its browser shows only the refusal.

As built (A15a, the timeline's read and the change of dates on the server; A15
is Islestone's 3.1b and 3.1c, in two parts: a, this; b, the browser):
- **The read** (`GET /pm/work-items/timeline`, `pm_work_items.view`;
  `getWorkItemTimeline`): the items the list's own filters select, by the
  list's own `where`, so a timeline and a list with the same filters hold the
  same items; the blocks relations that touch them; the working calendars of
  their teams; milestones, projects and today in the workspace calendar's zone.
  A relation's other end outside the scope is a context row when the reader
  sees it (at most 500, the rest counted); one the reader cannot see is counted
  and never named. More than 5,000 items, or 25,000 relations, is a 422
  `TIMELINE_TOO_LARGE` with the count, never a cut list (Islestone's decision
  196). Nothing is written or audited.
- **The engine runs in the browser** (Islestone's decision 418). The answer is
  the engine's whole input in the compact form `timeline/compact-1`
  (`src/lib/pm/work-items/timeline-wire.ts`), not a schedule:
  `computeTimelineSchedule` in the client-safe
  `src/lib/pm/work-items/timeline.ts` answers dates, float, the critical path
  and the conflicts from it, the project's due date and the milestones' among
  the deadlines. The tests run that function over the server's read.
- **The change of dates** (`POST /pm/work-items/bulk/dates`,
  `pm_work_items.edit`; `rescheduleWorkItems`; Islestone's decision 194): one
  item, and the items it pushes later when the person said so, at most 100, all
  or nothing. Under the workspace's graph lock and then the rows in id order,
  every item is at the version the person read (409 `VERSION_CONFLICT` names
  those that are not), every pushed item is downstream of the first through
  live items (`NOT_DOWNSTREAM`), only moves later and keeps the dates it has
  (`PUSH_NOT_LATER`), none is closed or in an archived project, and each
  item's field set takes the dates it writes. Audited per item as
  `WORK_ITEM_UPDATED`, with the old and new dates, and once as
  `WORK_ITEMS_RESCHEDULED`; the rows send change notices and their watchers
  hear the bell a due date's change already rings.
- **What a drag proposes** (`src/lib/pm/work-items/reschedule.ts` over
  `movePlannedDates`, the engine's file A14a left out): `planDateChange`
  answers the new dates, the items pushed later with theirs, and the conflicts
  the change adds or clears. Pure and client-safe, for the dialog of A15b; an
  integration test posts what it plans.
- **Settings → Working calendars** says the schedule counts on the calendars
  again (A14c left it out); review steps came with A13d4, and "the schedule
  shows what misses it" on a project's due date came with A15b.
- **Plans and seed**: a plan check of the read with Islestone's budgets, one of
  the walk of what an item pushes (Islestone exempts it), its bound of 8
  statements on the module's tables, and three blocks relations in ten items in the scale seed.
  Islestone's 5,000-item timeline project is not seeded; the integration suite
  makes 5,001 items for the refusal.
- **Left out**: the due reminder's bell for a moved date (A12), Islestone's
  calendar sync of changed dates (A18), automation on date changes and the
  public API (their areas).

As built (A15b, the timeline in the browser):
- **A third layout, "Timeline"**, beside List and Board on every page of work
  items: the workspace's list, a project's page, a cycle's (its days shaded)
  and a milestone's. The same filters, one read, no list read while it shows.
  The layout, its zoom, the critical path and the "No dates" list are
  remembered per view, Chart or Table per person; a saved view may hold the
  `TIMELINE` layout with those settings.
- **Chart or Table** (Islestone's decision 203): the chart draws each item from
  its stored dates, blocks relations as links, milestones' and projects' due
  dates as diamonds, the critical path, late bars and conflicts; the schedule
  table is the accessible view of the same rows and numbers and offers every
  change by keyboard. A summary line says when the scope finishes, how many
  items are critical and late, and how late the project is. A scope over the
  limit says so and draws nothing.
- **A drag proposes, a person confirms** (decisions 194, 195 and 197): a
  dropped bar opens "Change dates" with the new dates, what else moves, what
  becomes critical and the new conflicts, and "Also move the N items it pushes
  later", unticked, disabled over 100. Unticked it is the item's own `PATCH`
  with `If-Match`; ticked it is `POST /pm/work-items/bulk/dates` behind the
  undo toast. A drawn link asks "WEB-1 blocks WEB-2?" and goes through the
  relation route, whose refusal of a cycle is shown.
- **The chart is `@svar-ui/react-gantt` 2.8.6** (built on 2.8.3), MIT core only, pinned exactly
  and imported by one file (`timeline/svar-adapter.tsx`; decision 182). It
  never writes: every action that would change a task or a link is refused in
  the adapter and handed to the module. No request goes to the vendor. Critical
  links carry an attribute `timeline.css` colours, where Islestone injects a
  `<style>` element, which this repository's CSP guard refuses.
  `tests/guards/pm-svar-core-only.test.ts` holds the version and licence of
  every `@svar-ui` package in the lockfile, the import, the props, and the two
  `import()` seams that keep the timeline and the chart out of every other
  page's bundle. The review is in `docs/dependency-risk-review.md`; its MIT notice travels in the
  installed packages' licence files only, Islestone's decision 199 and its
  known risk.
- **Copy**: "the schedule shows what misses it" on a project's due date.
- Tests: Islestone's view-model and rendered tests, and its guard. Its
  end-to-end and performance tests of the chart are not ported.
- **Left out**: the live update of an open timeline (since built, A28b), the link that opens
  a page on its timeline (`?layout=`, A16), the roadmap's rows (A16), changing
  dates from the calendar and workload pages (A17, A21).

As built (A16a, goals and initiatives on the server; A16 is Islestone's 3.2, in
five parts: a, this; b, an item's goal on the server; c, in the browser, with
the field sets; d, the goal pages; e, the roadmap):
- **A goal** is a title, an encrypted description, a status (Planned, Started,
  Completed, Cancelled, in any order), an optional due date and an optional
  lead; goals nest at most three levels. **An initiative** is a set of projects
  that serve a goal, with the same fields. A project names at most one
  initiative (`Project.initiativeId`), an item at most one goal of its own
  (`WorkItem.goalId`, in this part's schema, written from A16b).
- Create, change (`If-Match` for a title, name or description), move, archive
  (Completed or Cancelled only), delete and restore under `pm_goals.manage`;
  the reads under `pm_goals.view`. Every write to the goal tree takes the
  workspace's goal-tree lock from one queue (`goal-tree-lock.ts`), so two moves
  cannot make a cycle. A delete takes the goals and initiatives below as one
  group, keeps the projects' and items' links, and is undone through the
  group's root; `pm-goal-purge` removes it after 30 days and the database
  clears the links.
- **Progress is computed on read, never stored** (Islestone's decisions 211 and
  212): the live, non-cancelled items of the projects below, archived projects
  included, and those naming the goal or one below it, each once, in two
  grouped counts however many rows show. Over 1,000 projects a row says how
  many instead; "late" is a due date before today in the workspace calendar's
  zone with open items.
- **Health is a person's judgement** (decisions 205, 206 and 214): never an API
  key's, an agent's or a job's, and never tied to the status; its history is
  read from the audit trail.
- The lead is a member of the module, a Viewer included, a Guest not; a
  member's removal clears it, deleted rows included, whether or not the
  workspace still holds the module.
- `InitiativeStatus` is Platform's name, so the module's is
  `PmInitiativeStatus`. The purge's 30 days are a constant, as the module's
  other purges' are, where Islestone reads `GOAL_PURGE_DAYS` from its
  environment.
- A milestone's progress counts an archived project's items, as Islestone's
  does and the read's own comment said; the module's left them out.
- Tests: Islestone's goal, progress and health suites, on the module's roles,
  and its three plan checks and budgets. The seed holds no goals, as its own.
- **Left out**: an item's goal (A16b and A16c), the pages (A16d), the roadmap
  (A16e); forecasts (A23), search (A11), automation events (A35) and the API
  (A37). No change notice names a
  goal: Islestone has no such kind, so an open page reads it again on focus.

As built (A16b, an item's own goal on the server):
- **An item names at most one goal of its own** (Islestone's decision 211),
  whatever its project's initiative serves: `PUT /pm/work-items/:id/goal` with
  `If-Match`, a create's `goalId` and an accepted request's. It asks
  `pm_work_items.edit`, and `pm_goals.view` to name one, not to clear one; a
  deleted goal is 404, an archived one 409. Nothing is inherited and a move to
  another project keeps it. Audited `WORK_ITEM_GOAL_CHANGED`, and the watchers'
  bell says it.
- A repeat's copy takes its source's goal; one archived, deleted or that the
  copy's owner may not read is skipped and named (`goal:archived`,
  `goal:deleted`, `goal:unreadable`). No template carries a goal.
- **The list's and the timeline's `goalId` and `initiativeId` filters**
  (decision 220): a goal reaches the visible projects of its live subtree's
  initiatives and the items naming a goal of that subtree. They ask
  `pm_goals.view`; past 1,000 projects the answer is 422 with the count. The
  key is asked before the list's transaction opens, so a refusal's audit entry
  holds no second connection.
- **Why an item exists**, `GET /pm/work-items/:id/ancestry`: its parents,
  project, initiative and both goal chains in one statement. A reader without
  `pm_goals.view` is told how many levels are hidden, never their names.
- Tests: Islestone's item, filter and ancestry vectors, its random-tree check,
  and its three plan checks and budgets.
- **Left out**: the goal in field sets, the pickers, the filters, the saved
  views and the breadcrumb (A16c, together: a type may only require a field its
  forms offer).

As built (A16c, an item's goal in the browser, with the field sets):
- **The goal joins the field sets** (`builtInField` accepts `goal`; migration
  `20261231110000` widens the CHECK): a type may require or hide it, asked by a
  create, a completing move, a repeat, an accepted request and
  `PUT /pm/work-items/:id/goal`. A hidden goal on a create nobody typed (a
  repeat) is dropped, as the other hidden fields are.
- The Goal picker is in the detail, the New item dialog and, when the type
  requires a goal, the intake accept dialog. It offers the view configuration's live, unarchived goals, children
  indented under their parents; a goal archived since shows as no longer
  offered. The picker is disabled without `pm_work_items.edit` and
  `pm_goals.view` (`affordances.nameGoals`).
- The detail's Goal row shows once the workspace has a goal, the item names one
  or its type requires one, as the module's cycle and milestone rows do;
  Islestone always shows it.
- The list, the board and the timeline filter by Goal and Initiative, offered
  while there is one to choose, and a saved view stores both keys.
- The breadcrumb above the title says why the item exists: goals, initiative,
  project, parents, then "Also serves" when the item's own goal is not on that
  path. Hidden levels are counted.
- Islestone has no goal column on the list and no goal lanes on the board, so
  neither is here.
- **Left out**: the goal and initiative pages, and a link from the breadcrumb to
  them (A16d); the roadmap (A16e).

As built (A16d, the goal and initiative pages):
- **One navigation entry, "Roadmap"** (Islestone's decision 222), offered on
  `pm_goals.view`, with a tab bar between its pages: `/pm/roadmap/goals` (the
  goal tree) and `/pm/roadmap/initiatives`, each with its Deleted list, and a
  page for one goal and one initiative. The entry opens the goals; the roadmap
  itself takes its place, and its tab, with A16e.
- **Status and health stand beside each other with their names** (decision
  205), and neither stands for the other. Health is a person's act: the control
  is offered with `pm_goals.manage`, the write names the version read, and the
  history below it comes from the audit trail (decisions 207 and 214).
- Progress is "2 of 4 done", "No items" for an empty scope, or the number of
  projects it would not read; the server's own values, never counted here.
- The lists filter by status, health, lead, archived and (initiatives) goal in
  the shared filter system. A row whose parent the filters left out hangs under
  its nearest shown ancestor.
- An initiative's page is the portfolio page (decision 221): its projects with
  their progress, late and late milestones. Linking and unlinking go through
  the project's own route and ask `pm_projects.edit`; a new project starts with
  the initiative chosen. The project create dialog and Settings, Projects offer
  the initiative as well, to a reader of goals.
- A delete, and taking a project off, go through the undo toast: nothing is
  sent until its window closes. The page is left at once.
- The breadcrumb of an item links to its goals and initiative; a goal's page
  opens the items naming it (`/pm/work-items?goalId=`).
- Health dates show the date and the time, where Islestone shows "3 days ago".
- **Left out**: an initiative's slice of the roadmap and its projects' planned
  dates (A16e); the forecast on both pages (A23).

As built (A16e, the roadmap):
- **`GET /pm/roadmap` and the page `/pm/roadmap`** (Islestone's decisions 210,
  215, 216, 217 and 222): goals, initiatives and projects over time, read-only,
  for a reader of goals who also reads projects (`pm_goals.view`, then
  `pm_projects.view`). It is the Roadmap entry's landing page now, first in the
  tab bar; the goals and the initiatives go back to it.
- **Every bar is derived, never stored.** A project spans its live, not
  cancelled items' dates by the scheduling engine's own rule for one date
  (`plannedSpanOf`, a sibling of the function the engine uses), an initiative
  its projects, a goal its subtree and the items naming it. The database
  aggregates per project and calendar (`WorkItemRepository.roadmapAggregate`,
  its plan checked in `tests/pm-perf`); item rows are never loaded. Nothing
  dated is no bar: the row stands under "No dates".
- Due dates are diamonds. A project that finishes after its initiative's or
  goal's date is flagged, and so is the initiative or the goal.
- **One widget, two models** (decision 216): the timeline's adapter draws the
  roadmap's rows from `roadmap-model.ts`, loaded only when the chart is shown.
  The table holds the same rows, dates and warnings as text (decision 203).
- A bar opens the item timeline: `?layout=timeline` on a project's page, or on
  the work items filtered by initiative or goal. That address opens the layout
  and is remembered, as choosing it is.
- An initiative's page has its slice of the roadmap, archived projects
  included, and its projects' "Planned dates" from the same answer.
- Above 500 projects, 2,000 dated milestones, or 2,000 goals or initiatives the
  read is refused with the count (422 `ROADMAP_TOO_LARGE`), never cut short.
- **Left out**: the forecast on the roadmap and both pages (A23); the shared
  read-only roadmap link (Islestone's 8.4).

As built (A17a, the calendar's read on the server; A17 is Islestone's 3.3a, in
two parts: a, this; b, the browser):
- **The read** (`GET /pm/work-items/calendar?from=&to=`, `pm_work_items.view`;
  `getWorkItemCalendar`): the items due in the window that the list's own
  filters select, by the list's own `where`, closed ones included and those
  without a due date counted. The window is at most 62 days (400
  `CALENDAR_RANGE`) and 2,000 items (422 `CALENDAR_TOO_LARGE` with the count),
  never a cut grid. Dates are date-only. Nothing is written or audited.
- **Around them**: the cycles in the window (`pm_cycles.view`; at most 200), the
  milestones (at most 500) and the project due dates (`pm_projects.view`). A
  reader without a key finds the source named in `omitted`, a reached bound in
  `truncated`, never a silent gap.
- **The working calendar** is the one team's when the filters name one team,
  project, cycle or milestone, else the workspace's, and today is in its zone.
- `src/lib/pm/work-items/calendar.ts` is the client-safe half: the shapes, the
  days a move of the due date gives (`moveDueTo`: the start moves by as many
  days), and how a write lands in a calendar already read.
- The refusal of a long window says "at most 62 days, its first and last day
  included"; Islestone's sentence says one day more than its check allows.
- **Plans**: Islestone's two plan checks (the workspace's month and a project's)
  with its budgets, and its bound of 8 statements on the module's tables.
- **Left out**: the calendars of outside services (Islestone's 3.3b and 3.3c)
  are A18.

As built (A17b, the calendar in the browser):
- **A fourth layout, "Calendar"**, beside List, Board and Timeline on every page
  of work items: the workspace's list, a project's, a cycle's and a milestone's.
  The same filters, one read of the month's 42 days, no list read while it
  shows. The layout and what it shows are remembered per view, and a saved view
  may hold the `CALENDAR` layout with `calendar.showCycles` and
  `showMilestones`.
- **The month**: items on their due dates, three to a day and "+N more", closed
  ones struck through; cycle bands; diamonds for milestones and project due
  dates, linking to their pages; non-working days and holidays shaded. A
  selected day opens a table of everything due on it, the way a phone and a
  screen reader read a full day. A line above counts what is shown and what has
  no due date, and names what the reader may not see; while a month is being read
  it says so, and no day is said to have nothing due.
- **Moving an item has one path, the timeline's** (Islestone's decision 241): a
  chip dropped on another day, or "Move to date…" beside it and in the day's
  table, opens A15b's "Change dates" over the item's project's timeline, the
  start moved by as many days as the due date
  (`timeline/ChangeDatesFromProject.tsx`). Nothing is written before the
  confirmation, and a project over the timeline's 5,000 items is not changed
  without a preview. Which chips move is the timeline's `editableRows`.
- **One cache**: a write in any view moves the chip in the calendars on screen
  (`work-item-cache.ts`), and a change of dates shows in both the calendar and
  the timeline before it is sent.
- **The grid is Islestone's, not the compliance calendar's.** Islestone's began
  as a copy of `src/app/t/[tenantSlug]/(app)/calendar/_components/CalendarMonth.tsx`,
  which draws the compliance page's events as dots that link away; work items
  are opened and moved, and need chips, bands, shading and drop targets. The
  two share the week start, the date formats and the keyboard's behaviour, and
  the compliance calendar is unchanged
  (`docs/calendar-surface-do-not-touch.md`).
- Differences from Islestone: the calendar opens on the reader's own month
  (Islestone's takes the month in UTC, near midnight on the first another one);
  its small text is 12 px; the weekday names follow the reader's language.
- **Left out**: outside calendars and their events (A18), live updates (since built, A28b), the
  `?layout=` link, as for the timeline. The workload's "Move dates" opens the
  same dialog (A21c). Islestone's browser walk is not ported.

As built (A18a, connected calendars and the push, on the server; A18 is
Islestone's 3.3b and 3.3c in three parts: a, this; b, the read-back; c, the
browser):
- **Off everywhere** until the deployment sets `PM_CALENDAR_SYNC=1` (Islestone's
  opens by itself outside production), a workspace turns it on
  (`pm_integrations.manage`) and a member connects their own calendar
  (`pm_work_items.view`, a signed-in person). Closed, the routes are 404s, no
  write gathers anything, no job reads anything. A production process with the
  switch and no complete Google or Microsoft sign-in app does not start.
- **What is Platform's**: the sign-in apps, PKCE, the code exchange, the refresh
  and its persistence (`providers/calendar/token.ts`, which now takes the Google
  scope), the transport (`calendar-http.ts`: bounded, a 401 refreshed once),
  `createCalendarSend`'s typed failures, and **Microsoft 365's consent**, given
  once in Admin, Integrations (`TenantCalendarConsent`): Islestone's own consent
  columns and callback are not ported. **What is the module's**: the
  connections, the dedicated "Islestone" calendar, the writers and the record of
  each event (`pm."CalendarConnection"`, `"CalendarSyncedEvent"`), because
  Platform's push writes compliance deadlines into the person's primary calendar
  under a wider scope (decision 825.A). A18d below made them one.
- **Connecting** returns to `/api/pm-calendar/callback`, one redirect URI to
  register at each provider. It sits outside the workspace's tree, so explicit
  module mode lists it by name (`MODULE_FLAT_API_PATHS` in
  `src/lib/modules/policy.ts`) and the usecase asks the module gate itself. The
  sealed state is bound to the member and the workspace and used once (Redis; no
  Redis, no connection).
- **The push**: the member's open items due from 30 days ago to a year ahead (at
  most 1,000) and those projects' milestones (at most 200), each a title, a day
  and one link, private and free. A writer names whose calendar a change shows
  (`syncCalendars`); what one transaction gathers is queued once, after it
  commits. Every quarter of an hour Platform's `module-quarter-hour-dispatch`
  (new: a manifest's `quarterHourlyJobs`, each behind its switch) queues a run
  per connection. An event is recorded before it is sent and looked up before it
  is sent again, so a creation that failed without an answer is not repeated
  inside a call.
- **A refused token** ends the connection once and destroys the token; a throttle
  does not. A disconnect, the switch off, the consent withdrawn or the member
  removed deletes the events, then the empty calendar, then the token with its
  row. A removal while the switch is closed deletes the token at once and leaves
  the events in the person's calendar. The module never revokes a grant at
  Google; Platform's own calendar disconnect does, which may end this connection
  too, and then the next run marks it refused.
- Differences from Islestone: the member's key to the connection cascades (theirs
  refuses), so erasing a person is never blocked; the scopes stored are the ones
  asked, because Platform's exchange does not return the granted ones; each
  pushed event's row is audited by Platform's extension, as every table is
  (Islestone leaves them out).

As built (A18b, the read-back, on the server):
- **Every run reads before it writes**: Google by its sync token (an expired one,
  410, lists again from the start), Microsoft by a window of the calendar, with
  an event that is absent from it looked up by its id. Graph's page links are
  followed through Platform's `safeFetch` and only on Graph's own origin
  (`provider-next-link.ts`). A read that fails ends the run before the push, so
  a person's change is never overwritten unread.
- **One thing may come back: the day of one of the member's own item events.**
  It is applied through `updateWorkItem` in the member's own context, built
  fresh in the job (their keys as they are now), as their own versioned edit
  audited with `via: 'calendar'` and the provider, and only while the due date
  here is still the one last pushed. A timed event counts on its day in its own
  zone. No other field and no milestone is ever changed, and nothing is applied
  for someone who may not edit work items: their moved events are put back
  without a word (a read-only feed).
- **Anything else is put back and told once**: due date moved here first, no
  right to edit, a hidden field, a closed item, a start date after the new day,
  an archived project, or a milestone. The bell is
  `PM_CALENDAR_CHANGE_NOT_APPLIED`, one per event and day, never emailed: the
  preferences page offers no email and the CHECK of A21a now names both types.
- **A deleted event** leaves the item alone and is not sent again until its due
  date changes, or the member asks to "Resync". A deleted Islestone calendar ends
  the push (`CALENDAR_REMOVED`) until "Recreate" makes a new one; a person's
  deletion is never undone by itself. Both are `POST` on the connection's route.
- Difference from Islestone: the bell is shown in the Inbox to whoever may see
  work items, without asking for the item again (it names the item's key, or the
  milestone's name).

As built (A18c, calendar sync in the browser):
- **The person's section** stands under their notification preferences
  (`/pm/inbox/notification-preferences`), shown and loaded only where the
  deployment opened calendar sync and they hold `pm_work_items.view`. It says
  what leaves the workspace, offers Google and Outlook where the server does,
  and holds Disconnect behind the undo toast; "Resync" and "Recreate" are sent
  at once. A connect comes back to it with an outcome from a closed list
  (`?calendar=`).
- **The workspace's switch** is `/admin/pm/calendar-sync`: how many calendars are
  connected, never whose. The page opens with `pm_admin.view`; the switch is
  read and changed under `pm_integrations.manage`. Closed, both the page and its
  card on the settings overview stay and say it is not available, as Islestone's do.
- **Microsoft 365** has no buttons here: the page says whether Platform's consent
  is given and links to Admin, Integrations for whoever may open it.

As built (A18d, one calendar connection for both, decisions 825.A and 856):
- **`UserCalendarConnection` is the one connection**: the token, the id of the
  calendar "Inflect" that Inflect makes in the person's account, whether the
  deadlines go there, and which modules feed it. `pm."CalendarConnection"` is
  what is left of the module's: a feed, with its switch, cursor and record of
  each event, that points at the connection it uses. One sign-in serves both, and
  a person adds or takes out either without a second one.
- **The module reaches it through one door**, `usecases/module-calendar.ts`: a
  sign-in, the open connection for a run, joining and leaving. Platform refreshes
  the token and stores it. `/api/pm-calendar/callback` is gone; one redirect URI
  is left.
- **The deadlines moved** out of the primary calendar into "Inflect". Google is
  asked for `calendar.app.created` alone, so it lets Inflect see no other
  calendar. Who had connected Google connects once more, and the panel says so;
  Outlook's move by themselves. Events in the old place are taken out while the
  old token still can.
- **The end of a connection takes its calendar along**: its events, then the
  calendar when nothing else is in it, then the token, within seven days whatever
  the provider answers. A grant at Google is no longer revoked by anybody, because
  Google ends it for the whole app, signing in included. A person who left the
  workspace in any way is disconnected by the nightly run. Where the module is gone
  from the workspace, its events stay, and the person is told.
- **A calendar deleted by its owner** stops both and is made again only when they
  ask. **Microsoft's consent withdrawn** holds both, and they go on when it is back.
- Graph refuses a `transactionId` it has seen anywhere in the mailbox. The id
  sent names the calendar, and an event made again after its owner deleted it
  takes a new one. Outlook also refuses a second calendar of one name: the next is
  "Inflect 2".
- Not in it: a CRM or ERP calendar would be a new module feed. The module's own
  token columns are written no more and go in a later release.

As built (A21a, capacity and time off on the server; A21 is Islestone's 3.5 in
three parts: a, this; b, the workload read and the ways to rebalance on the
server; c, the browser):
- **Capacity**: a workspace default (`TenantWorkloadSettings`, 40 hours until one
  is saved) and a member's hours a week from a Monday until their next row
  (`MemberCapacity`), on the workspace's calendar or a named team's (Islestone's
  decisions 284 and 285). A change whose Monday has not come may be removed; one
  in effect is history (409 `CAPACITY_IN_EFFECT`). `pm_workload.manage` writes,
  `.view` reads.
- **Time off** (`TimeOff`): one row a person and date, hours or the whole day,
  written in one all-or-nothing batch under the person's lock, each replaced date
  naming the version read. The person records their own (`pm_workload.time_off`,
  Viewers included); whoever holds `.manage` records anyone's, and the person
  hears of it. Nobody approves it (decision 288). A signed-in person only.
- **The type is held apart** (Vacation, Sick or Other; decision 287): "Sick" is
  health data. Everybody with `pm_workload.view` sees the dates and hours; the
  type is read only for the person and for `.manage`, and the key is absent for
  everybody else. It is encrypted, padded first so that no ciphertext tells one
  from another by its length, CHECKed to a ciphertext's shape, and never in an
  audit entry, a log line or a bell. The column is `offType`: the encryption
  manifest works by field name, and `type` is a lookup column elsewhere.
- **The bell** `PM_TIME_OFF_CHANGED_BY_OTHER` names who and the dates, and is
  never emailed: the preferences page offers no email for it, and a CHECK holds
  that (`PmNotificationPreference_in_app_only_types`).
- **People** are the active members whose role in the module sees its projects,
  where Islestone says "not a Guest". Removing a member deletes their capacity
  and time off with the membership, by the keys.
- Differences from Islestone: an unchanged default writes nothing; the first
  write of the default takes an advisory lock; two first writes of one Monday
  answer the later with 409 `VERSION_CONFLICT` rather than an error.
- **Platform's own record of absence** is `Employee.status = LEAVE`, synced from
  an HR system, with no dates. It is neither read nor joined here. No other
  module records time off.

As built (A21b, the workload read and the ways to rebalance on the server;
Islestone's 3.5b and 3.5c):
- **`GET pm/workload`**: each person's capacity, counted hours and hours over by
  week, 12 weeks by default and 26 at most, from the current week on. Counted
  work is live, open and estimated in an hours team's unarchived project
  (decision 292); what is left of it is its estimate less the time recorded, for
  a reader of time (295), spread over its working days. What cannot be placed is
  named beside the hours: no dates, not estimated, points, later. Unassigned work
  is its own row. Filters narrow the people, never their figures. It refuses
  above 500 people or 20,000 items rather than cut.
- **`GET pm/workload/cell`**: what fills one person's week, most hours first, and
  for a week over capacity the ways to rebalance it (decision 299): who already
  on the item's project has room, and the earliest later dates that fit. Computed
  for a signed-in person who may assign or change dates, never for a key, a job
  or an agent. It writes nothing: an option is carried out by the ordinary assign
  and date writes, which audit it. No time-off type is in either answer.
- **The plan checks**: Islestone's four, on its seed's volumes (`scripts/pm-seed-scale/workload.ts`).
  The time on the counted items passes its ids as a sub-select's array, and its
  budget is larger than Islestone's: Postgres 16 descends the index once an id.
- The property tests draw from fixed seeds (`pm-seeded-random.ts`): this
  repository does not declare Islestone's `fast-check`.

As built (A21c, the Workload page, its settings and My Work's line; A21 is
complete):
- **Workload** (`/pm/workload`, `pm_workload.view`, a guest gets a 404): the
  person's own capacity and time off, a month of dates each opened to change or
  to add from, then everyone's weeks as a grid worked by the arrow keys. A cell
  says its hours, how far over and the time off in words; colour only repeats
  it. Twelve weeks at a time, never before the current one. The filters are the
  address's, and the first read is the filtered one.
- **A week** opens in a sheet: its items and why each is there, for a reader of
  work items, each opening its own sheet. "Assign to …" opens the assign picker
  with the person chosen, "Move dates to …" the timeline's "Change dates" with
  the dates found (`ChangeDatesFromProject`, as the calendar opens it). Nothing
  is written before the person confirms there.
- **Settings → Workload** (`/admin/pm/workload`): the default hours, each
  member's capacity from a Monday with the next change removable, and any
  member's time off with its types.
- **My Work** says the person's load this week and next in one line, hidden
  while no counted work is theirs; it opens Workload on them.
- **A time-off type is shown only where the server sent it** (decision 287), and
  no page writes one to a log, an address or a title.
- **Every work-item write reads the mounted workload reads again**
  (`registerWorkload` in `work-item-cache.ts`), a burst of writes once.
- **The calendar of time off shows the holidays** of the person's working calendar,
  which Islestone counts and does not show; a week whose time off takes no hours
  (a holiday, a weekend) does not say "Time off 0h".
- **What differs from Islestone**: a read for another person, week or range never
  shows the last one's answer meanwhile, because the acts under it name whom and
  what they change; the time-off calendar reads all six weeks it draws, where
  Islestone calls the next month's days free; a date or a change removed leaves
  the page at once and comes back undone; hours are written and read in the
  reader's language; an archived project is not a filter. The entry stands after
  Analytics; Islestone has it before.
- **Not live**, as in Islestone (its decision 429): when somebody else changes an
  item the grid reads again on focus.
- **Tests**: `tests/rendered/pm-workload.test.tsx` (axe, Bulgarian),
  `tests/unit/pm/workload/workload-model.test.ts`, and the page's context in
  `tests/integration/pm-workload-read.test.ts`.

As built (A22a, the flow measures on the server; A22 is Islestone's 3.6a and
3.6b, in three parts: a, this; b, time waiting on the server; c, the page):
- **The reads** (`GET /pm/analytics/counts`, `/throughput`, `/durations` and
  `/flow`, each behind `pm_analytics.view`; Islestone's decisions 310 to 316,
  330 and 331): open and started items now with the items completed and created
  in the window; completions per day or week; cycle time, lead time and
  the age of started items; and cumulative flow, with the burn-up of any scope.
  Computed on every read from `WorkItemTransition`, stored, cached and audited
  nowhere. No measure is grouped by a person.
- **What counts**: a completion is an entry into a completed state with no later
  row back out of it. Status filters are set aside and named in the answer
  (`setAside`); project, team, initiative, cycle and milestone are judged on
  each row as recorded; every other filter, inflect's own `ids` included, on
  the item's values now. An item counts only while its recorded project is
  visible to the reader.
- **Bounds**: 366 days (400 `ANALYTICS_RANGE`), 50,000 completions, 20,000
  items in a flow and 50,000 items under a filter (422 `ANALYTICS_TOO_LARGE`
  with the count), never a cut answer.
- **No migration**: A6a brought the record with `fromStateCategory`,
  `waitingOnUserId` and the two partial indexes.
- **A cycle's burn-up** is the same sweep now (`domain/pm/analytics/flow.ts`),
  its days cut in the zone of its team's working calendar (decision 316), no
  longer in `NOTIFICATIONS_TZ` whatever the team's calendar says.
- **Plan checks**: Islestone's six entries and budgets. Islestone's covering
  index (`WorkItem_tenantId_id_covering`) came with the 100,000-item run (below).
- **Left out**: arrivals and the importer's rows (A39), and the reads only
  forecasting asks (A23).

As built (A22b, time waiting on the server; Islestone's 3.6b):
- **The read** (`GET /pm/analytics/waiting`, `pm_analytics.view`; its decisions
  76, 317, 329, 332 and 335 to 337): how long work waited on each person in the
  window, from the record's runs of one name in waiting on and from the review
  rows (a reviewer waits from the step's opening to their response, their
  withdrawal or the step's end), in working time on the item's own calendar.
- **Who sees what**: every person their own row; everyone's rows and the totals
  only with `pm_analytics.people`, absent otherwise. A removed member's waits
  are one anonymous row. An API key, an agent or a job gets the window alone,
  and nothing is read for it. Nothing is audited.
- **The share** counts Unstarted and Started time, never Backlog (its decision
  336), and an instant two people were waited on once.
- **Bounds**: 20,000 items and 50,000 reviewers asked, over which the read is a
  422 with the count.
- **Migration** `20270108100000_pm_review_step_ended_index`: one index on the
  review steps' end.
- Rows recorded before A10a brought waiting on hold NULL and count as waiting on
  nobody, as Islestone's do.

As built (A22c, the Analytics page; A22 is complete):
- **The page** (`/pm/analytics`, `pm_analytics.view`, after Roadmap in the
  rail) is Islestone's fixed page of 3.6a and 3.6b. The dashboards a person
  arranges, which replaced it there, and forecasting are A23.
- **What it says**: the counts, then throughput, cycle time with the age of
  started items, lead time, cumulative flow, the burn-up of any scope and time
  waiting, over 4, 8, 12 (the default, kept per browser), 26 or 52 weeks ending
  today in the workspace calendar's zone. Every figure names what it counts,
  and a chart over its bound says the count while the others draw. Each chart
  has its table, always in the document.
- **Filters** are the list's. State and due date are not offered, and one in an
  old link is dropped.
- **Time waiting** draws a bar a person when the server gives everyone's rows;
  otherwise the reader's own row, and the page says so. Names stand in the
  server's order, longest wait first, as in Islestone.
- **Loading**: one file behind `next/dynamic`, one read a chart. The burn-up is
  the cycle page's chart, and counting items it shares the flow's read.
- **The shared `TimeSeriesChart`** takes an `ariaLabel`: its svg was an image
  with no name, which axe refuses once a chart draws. The cycle page's burn-up
  gives one too.

As built (the plan checks at 100,000 work items; `npm run seed:pm-scale --
--shape 100k`, first run 2026-12-22):
- **The seed has Islestone's shape now**: two workspaces of the same size, ten
  projects of 1,000 items at 10k, one of 20,000 beside nineteen of about 4,210
  at 100k, five teams there, 26 cycles a team, seven items in ten described
  (encrypted), and ids as long as the application's. It had given one workspace
  ten elevenths of every table and one project half the items, so a read of one
  workspace was rightly a read of the whole table. Eleven checks failed at
  100,000 items on that seed and one at 10,000.
- **The checks read what Islestone's read** (one cycle, one milestone, a label
  alone, the timeline's full context), on statistics taken from every row.
- **One index**: `WorkItem_tenantId_id_covering` (migration `20270111100000`;
  Islestone's decision 499), for a filter on an item's current values. It is a
  covering index, which Prisma cannot declare, so the drift check's residue
  names it. With the same columns as keys instead, the workload reads took it
  and read four times as much.
- **Budgets that are not Islestone's** (300 and 290, 5,100 and 51,000): the
  references (420 and 450) and the time on counted items (15,000 and 88,000).
  Postgres 16 walks the index once for every id of a list; Islestone runs 17.

As built (A23a, the forecast on the server; A23 is Islestone's 3.6c and 3.6d in
four parts: a, this; b, dashboards on the server; c, the forecast in the pages;
d, the dashboards page):
- **The read** (`GET /pm/analytics/forecast`, `pm_analytics.view`; its decisions
  318 to 325, 329, 331 and 557): the dates by which the open items of any scope
  are likely to be done, at 50, 85 and 95 %, and the chance by the scope's due
  date, from 10,000 trials over the completions a working day of the last 12
  weeks (4, 8 and 26 can be asked). It never gives one promised date. It says
  its method, its window and sample, what it is based on (the scope's projects,
  the team or the workspace), its seed, and how the same forecast held over the
  last 52 weeks. The same data on the same day gives the same bytes.
- **It refuses with a 200 and the counts**: nothing remaining, a share of 0,
  fewer than 20 completions or 20 working days, or a 50 % date over two years
  away. Under 50 completions it gives the dates with a caution.
- **Bounds**: 50,000 completions in the history (422 `ANALYTICS_TOO_LARGE`);
  above 20,000 in the record's 64 weeks the record is not shown.
- **Nothing is stored or audited**, and there is no migration.
- **Calibration**: `tests/pm-perf/forecast-calibration.test.ts` replays every
  project of the 10k seed and holds the 85 % date at 80 to 90 %. The scale
  seed's weeks now begin on a Monday: counted from the day the seed ran, its
  quiet days moved with the weekday and the rate with them, 79 % on a Tuesday to
  91 % on a Friday; on whole weeks it is 86 to 87 % every day. Islestone's seed
  counts from the day it runs too.
- **Plan checks**: Islestone's three entries and budgets, and its count of at
  most 8 statements (9 for a cycle). The record's read takes each item's rows
  by the index (`OFFSET 0`): on this seed the planner read the whole table.
- Differences from Islestone: a milestone whose project the reader cannot see
  gives no due date; the generator is `seededRng`'s, which Islestone's copied.
- **Left out**: the calibration script and its published table, arrivals and the
  importer's rows (A39), and the pages (A23c).

As built (A23b, dashboards on the server; Islestone's 3.6d):
- **A dashboard** is a page of up to 24 widgets, personal (its creator's, a
  404 for anybody else) or shared (every reader of analytics); a person keeps at
  most 50 (its decisions 326 to 329). Every holder of `pm_analytics.view` keeps
  personal ones, Viewers included; `pm_analytics.share` makes and keeps shared
  ones. Only its creator changes one; a module Admin may delete another person's
  shared one (`DASHBOARD_MODERATED`). The default is a composition in code.
- **A widget** is one of the Analytics page's charts or the forecast, with a copy
  of the list's filters and a relative window, parsed on every write and read. It
  stores no figure: each viewer's own read fills it, so a shared dashboard can
  show different figures to different people.
- **A layout write** replaces the whole list on the version read (428 without
  it, 409 `VERSION_CONFLICT` with the server's dashboard).
- **Migration** `20270112100000_pm_dashboards`: `Dashboard` and `DashboardWidget`.
- **Removing a member** deletes their personal dashboards in the removal's
  transaction; their shared ones stay, by a former member.
- The audit names counts and types, never a filter's values.
- **Platform's organization dashboards** (`OrgDashboardWidget`) show compliance
  figures over many workspaces; the module keeps its own tables beside them.

As built (A23c, the forecast in the pages; Islestone's 3.6c in the browser):
- **Where** (its decision 324): a Forecast section on a cycle's page until it is
  completed, a goal's and an initiative's until archived, and in one line on a
  milestone's and a project's until the project is archived; and a Forecast
  button beside the list's views, for its current filters. Each page asks
  `mayViewAnalytics` on the server.
- **What it says**: the 50, 85 and 95 % likely dates together, never one date and
  never "confidence"; the chance by the due date; what it is based on and what
  it assumes; the caution under 50 completions; or the refusal's sentence with
  its counts and no date. The filters it sets aside are named.
- **Details** opens a sheet: the history, share and basis to change, each a new
  read; the distribution and the "Chance finished by" curve, each with its
  table; the method, the seed and how forecasts held here before.
- **Loading**: the section, the sheet and the charts are files of their own
  behind `next/dynamic`, so no page's first load grows by them.
- The two charts are Islestone's, made from this repository's currency charts
  (`ale-histogram.tsx`, `loss-exceedance-curve.tsx`), on the shared tokens. The
  curve's marks are named on rows of their own: in Islestone names of dates a
  few days apart write over each other.
- **Place**: the one-line section stands above the filters; Islestone puts it
  below them, where this repository's list page has no slot.

As built (A23d, the dashboards page; A23 is complete):
- **The Analytics page** (`/pm/analytics`) is now the default dashboard, or the
  last dashboard the reader opened in this browser while they can still see it.
  A saved one is `/pm/analytics/dashboards/<id>`. As in Islestone, this replaces
  A22c's fixed page: its page-wide filters and window switch are gone, and each
  widget carries its own scope and window. Its charts and its time-zone line
  stay.
- **View**: the dashboards menu, "Customise" (a personal copy of the default),
  "Duplicate" of any dashboard one can see, and "New dashboard".
- **Edit** follows the server's `viewer.change`: drag and resize, add a widget,
  its settings, its removal through the undo toast, rename and share, delete.
  Each change sends the whole list on the version read; a conflict shows the
  server's layout and says so.
- **A widget's scope** is set with the list's own filter toolbar, without state,
  due date and custom fields; "Start from a view" copies a saved view's filters
  once. Its window is weeks to today or a team's current cycle.
- **Reused**: this repository's `DashboardGrid` (its organization dashboards'),
  the module's charts, `ForecastPanel` and saved views. The grid with its charts
  and the picker load on their own.
- Differences from Islestone: an answer to an earlier write never brings back a
  widget being removed; a refused widget is taken off the page; a burn-up whose
  teams stopped sharing its unit counts items and says so; charts keep a height
  on a phone, where the grid is a stack.
- **As in Islestone**: a widget stored in a form this version cannot read shows a
  sentence, and the next layout change leaves it out.

As built (A31a, files on the server: the model, the upload, the check; A31 is
Islestone's 4.4a and 4.4b in three parts: a, this; b, attachments on items and
comments as people read, download, preview and remove them; c, the browser):
- **Off everywhere** until the deployment sets `PM_FILES=1`. Closed, every file
  route is a 404 and no file job reads anything. Islestone opens files as soon as
  a store is configured; here Platform's store always is, while the check also
  needs a staging directory that `app` and `worker` share. A production process
  with the switch and no `PM_FILE_UPLOAD_STAGING_PATH`, `CLAMAV_HOST` or store
  does not start.
- **What is Platform's**: the store and its credentials (`src/lib/storage`, local
  or S3; an object is read and deleted by the provider that wrote it), the
  scanner's client (`av-scan.ts`, which now takes a time limit and no longer
  waits for ever on a daemon that hangs up), the `clamav` service (pinned by
  digest at 1.4.7, decision 826), encryption, the job runner and the workspace
  purge. **What is the module's**: `StoredFile`, `Attachment`, `FileUpload`, the
  workspace's counter, its limits and its removal queue (schema `pm`), and the
  rules below. `FileRecord` and the evidence routes are not used.
- **An upload** is tus (`@tus/server`, chunks that resume) into the staging
  directory. The route reads the size and the name, asks the item's own key
  (`pm_work_items.edit`, or `.comment` for a comment's file), reserves the bytes
  on the workspace's counter under its lock, and only then hands the request to
  tus under the row's id. 100 MB a file and 10 GB a workspace unless the
  deployment says otherwise (`PM_FILE_MAX_BYTES`, `PM_FILE_WORKSPACE_MAX_BYTES`)
  or an administrator sets less; 200 files an item, 20 a comment, 60 starts an
  hour and 600 chunks a minute a person. Anyone else's upload is a 404.
- **The check** (`pm-file-check`) reads the type from the bytes, never from the
  browser or the name; refuses programs, installers and scripts (decision 454);
  scans; and writes the object under `pm-files/` when clean, under `pm-held/`
  when malware was found or the scanner could not look inside. No answer is
  asked again after 1, 5, 30, 120 and 360 minutes, then held. A file is never
  called clean without a scan.
- **Every byte has an end.** `pm-file-sweep` (each quarter of an hour, through
  Platform's dispatch) queues checks nobody took, ends uploads older than a day
  and deletes the objects of deleted files, which a trigger queued.
  `pm-attachment-purge` (nightly) deletes attachments removed, and held files
  nobody allowed, 30 days before. Platform's purge of a deleted workspace runs
  the module's new hook (`tenant-purge-hooks.ts`): its staged chunks and its
  objects go too, and an object the store refuses is tried again by the next run.
- **Before a deployment sets the switch**: apply `deploy/docker-compose.prod.yml`
  (the pinned scanner, `PM_FILE_UPLOAD_STAGING_PATH` on `app` and `worker`, on
  the volume both mount). Two files at the 100 MB ceiling add about 200 MB to a
  worker whose measured peak is 452 MB of its 768.
- **The audit** holds ids, byte counts and the scanner's signature, never a
  file's name, type, hash or key. Names are encrypted at rest.
- Differences from Islestone: a refused upload's row, which holds a name, ends
  after a day (theirs stays); the caps are read under the counter's lock, so two
  starts never both take the last place; a check reads its file into memory once
  (theirs streams it three times), at most two at once a worker; a check that
  cannot be queued at the finish is left to the sweep (theirs fails the upload);
  a resume probe (`HEAD`) has no budget of its own, because Platform's wrapper
  limits writes only.
- **Not in A31**: files on pages and canvases, an image in a page, "Allow this
  file" and the re-check (A32; the allowance's columns are in the table); the
  files of an intake email (Islestone's 4.4d, no row in this map); a check
  result's evidence (A33).

As built (A31b, attachments on the server: read, download, preview, remove, and
what follows a check; Islestone's 4.4b without its browser):
- **Who reads a file** is who reads what it is attached to: an item in a project
  the reader does not see, or a comment that is gone, makes its file a 404.
  Attaching to and removing from an item is its editors'; a comment's files are
  its author's, never while it is the item's marked answer, and go with it when
  it is deleted. A removal is soft; A31a's purge deletes it after 30 days.
- **A comment takes the files its author sent while writing it** (`uploadIds`, at
  most 20), in the transaction that writes it: all of them, or a 400
  `UPLOADS_NOT_READY` and no comment. It locks the workspace's counter before
  the uploads, as a check's promotion does, so a file whose check ends at the
  same moment is audited once.
- **A download** is audited (`FILE_DOWNLOADED`, ids only) and answered with a
  redirect to a link of five minutes: the store's signed one, or for the local
  store `…/content` with a token bound to the workspace, the file and the
  person. Every key passes `assertPmFileKey`. A file still being checked is a
  409, a held one a 403, to every role (`assertServable`, one seam, held by a
  guard).
- **A preview** is streamed through the app in a sandbox, so the page's policy
  names no store: a PDF as it is, an image only as the copy the
  `pm-file-thumbnail` job made (`sharp`, in the worker: WebP at 480 pixels and
  the original's format at 2,560, turned upright, its metadata dropped). Every
  other type is only downloaded.
- **Bells**: an item's watchers hear "new attachment" once per uploader, item and
  hour, never the uploader. A held file rings its uploader, or the module's
  Owners once that person left, in the bell alone; the two types left the
  guard's waiting list and joined the preferences. Never a file's name.
- **Lists** count an item's own files in one grouped read after the page
  (`attachmentCount`, Islestone's decision 517); nothing is read or answered
  while `PM_FILES` is closed. Open items follow each other's files through
  A28's `attachments` notices.
- **A member who leaves** keeps nothing of theirs from being read: their files
  stay, uploaded by a former member.
- **Changed in the platform**: `contentDispositionHeaderWithLetters` and the S3
  provider's `downloadFilenameLetters` keep a Bulgarian file name in a
  download (RFC 5987); every other caller's header is as it was.
- Differences from Islestone: a comment's file rings the watchers nothing of its
  own, because the comment's bell already did and a comment never sent should
  not ring; a held file of a deleted item rings nobody; the bells are gathered
  in the check's own transaction, so they cannot be lost between it and the job.
- File names in search (Islestone's own part of its 4.4b, its decision 452) came
  with A32g.

As built (A31c, files in the browser, in English and Bulgarian; Islestone's 4.4a
settings page and 4.4b's components):
- **Attachments** stands on an item's Overview, on the page and in the sheet:
  each file with its size, who attached it, and its state. A file being checked
  says so and is read again every three seconds until it is not; a held one is
  named, with the reason, and offers nothing but its removal. "Attach files", a
  drop and a paste are offered only where the server's answer says so
  (`viewer`), "Remove" where it says so of the file, through the undo toast.
- **A comment** takes files while it is written, by the same three ways, and is
  posted once each has finished; its files stand under it.
- **Uploads** are Uppy's headless core and tus plugin, loaded the first time a
  person chooses a file. A row shows the progress and "Stop"; a refusal shows
  the server's own sentence, in the reader's language. Leaving the tab or
  closing the sheet stops what is still on its way, as in Islestone.
- **A preview** opens in a dialog: an image's stripped copy, or a PDF's first
  five pages drawn by pdf.js, whose worker is a committed copy served from this
  app (`public/vendor/pdfjs/`, `npm run pdfjs:vendor`, held to the package by a
  guard). Anything that fails offers the download.
- **The list and My Work** show a paperclip and the count beside a title.
- **Settings, Files** (`/admin/pm/files`): the storage used, the two limits in
  megabytes and the switch; changed with `pm_admin.manage`.
- **Closed** (`PM_FILES`, the default), no view asks for a file or shows where one
  would be (`WorkItemAffordances.files`), and the settings page says so.
- Differences from Islestone: a paste attaches files (theirs takes a choice and a
  drop), unless the clipboard also holds text; the server's sentence is shown
  where theirs keeps its own copies; a comment's removal and its list share the
  comments' one read; the worker is committed, as Swagger UI's and tldraw's files
  are, where theirs is copied before each build; no switch for the files of
  intake email, which nothing here reads.

As built (A32a, the files of pages, canvases and their comments on the server:
the first part of Islestone's 4.4c):
- **One place each.** An attachment and an upload name an item or a page, one of
  the two (CHECK); a comment's file names its comment's own item or page, which a
  composite key holds. A canvas is a page. `AttachmentParent` gains `PAGE`.
- **Routes of the page's own** (`/pm/pages/:pageId/uploads`, `/attachments`,
  `/files/:id`, `/files/:id/content`, `/comments/:commentId/attachments/:id`), so
  each carries a `pm_pages` key: `.view` reads, `.edit` attaches and removes,
  `.comment` attaches while writing. An item's routes never reach a page's file
  or upload, nor one page's another's: the same 404. In an archived project
  nothing is attached or removed, and the files are still read.
- **One of each rule**: the upload, the check, the caps (200 a page, 20 a
  comment), `assertServable`, the download's audit and its link are A31's
  functions, which now take the place (`FilePlace`) and who reads it
  (`FileReadScope`).
- **A comment's files** come in `uploadIds`, all or none, and are its author's
  to remove; they go with the comment, and with the replies a deleted
  conversation takes.
- **A held file's bell** says "to a page", names neither the page nor the file,
  and links to the page. An open page hears of its files through the live
  `page` notice (`op: attachments`). A purged page's files go by cascade, and
  the nightly attachment purge deletes their bytes.
- Left for the parts after it: the browser (A32c), images inside a page's text
  and on a canvas (A32h), and the search of file names (A32g).

As built (A32b, "Allow this file" and the re-check on the server; Islestone's
4.4c, its owner decisions 462, 463 and 520), for a file on an item, a page or a
comment on either:
- **Allow** (`POST …/files/:id/allow`, `pm_admin.allow_files`, the module's
  Owner alone, a person) takes a reason of 10 to 500 characters, kept encrypted.
  `FILE_ALLOWED` is audited first, with the reason's length and not its words;
  then the bytes move from `pm-held/` to `pm-files/` and the allowance is written
  once. An allowed file is downloaded and never previewed, held again or removed
  for having been held. Nobody is notified; an open page or item hears of it.
- **Re-check** (`POST …/files/:id/recheck`, whoever sees the file, a person)
  answers 202 and queues `pm-file-recheck`, one a file and hour. The job runs as
  that person, re-resolved, and hands the held bytes to the scanner alone, once
  their size and hash are the ones that were checked. Clean makes the file
  available and tells the item's watchers; malware in an unchecked file makes it
  quarantined; anything else leaves it. Only clean writes `checkedAt`, so asking
  never postpones a held file's removal.
- **The trigger** `pm.stored_file_write_once` admits those changes and no other
  (migration `20270125110000_pm_file_recheck`).
- **The nightly purge** finds the held files nobody allowed in time by a partial
  index, `StoredFile_held_idx` (the same migration). An enum's comparison is not
  leakproof, so under row-level security no index is searched on `check`: without
  it the read walked every stored file of the workspace.
- An attachment's answer says `allowable` and `recheckable`, asked on the server.

As built (A32c, those files in the browser, in English and Bulgarian;
Islestone's 4.4c components):
- **Attachments** stands on a page and on a canvas between its subpages and its
  comments: the item's own list, previews, choice, drop and paste over the
  page's addresses, which the list and the preview read from one context
  (`file-paths.tsx`). A comment on either takes files while it is written, waits
  for them, and shows them under it. Closed (`PM_FILES`), the page says nothing
  of files (`PageDetail.files`) and asks for none.
- **A held file's row** offers "Check again" and "Allow this file" where the
  server's answer does, on an item, a page and a comment alike; the second asks
  for the reason in a dialog. Both load on demand. An allowed file says that an
  owner allowed it without a clean check, and offers only its download.
- Differences from Islestone: the dialog says the reason is kept with the file,
  where theirs says the audit trail, because here the trail holds its length
  alone; a page takes a paste, as an item does.
- The search of file names came with A32g, images inside a page's text and on a
  canvas with A32h.

As built (A32d, evidence of a check result, on the server: the evidence half of
Islestone's 4.5b):
- **An attachment's fourth parent** is a check result (`CHECK_RESULT`), at most 20
  files each. Whoever records results attaches and removes them, a person only;
  whoever reads the record reads them. The upload, the check, the gate on a
  file's bytes and the two acts on a held file are the items' own, at the
  record's addresses.
- **Frozen with its result.** A trigger, `pm.check_result_attachment_frozen`,
  refuses to add, remove or restore evidence once the record is no longer
  Started, the section is signed or a move removed the result; the usecase asks
  first, under the record's lock.
- **A Pass or a Fail that asks for evidence** needs a file the check let through:
  none, one still being checked and one held are each a gap, so the section
  cannot be signed nor the record completed. The hashes of the available files
  are in the record's content hash.
- **A held file's bell** names the record ("a file on a checklist record") and
  opens it.
- Differences from Islestone: an API key or an agent attaches nothing; a check
  without a result answers `RESULT_REQUIRED`.

As built (A32e, that evidence in the browser, in English and Bulgarian):
- **On a check's card**, below the remark: open where the check asks for evidence
  and has none, otherwise behind a button that counts the files, so a long
  record reads no other check's. It is the item's own list and uploads over the
  record's addresses, a held file's two acts included.
- **"Evidence needed"** is offered on every check where the deployment attaches
  files. Closed (`PM_FILES`), the record says nothing of files
  (`ChecklistRecordData.files`), and the editor offers the rule only to turn it
  off.
- Difference from Islestone: the picker does not ask for the camera, so a phone
  offers its camera and its files both.

As built (A32f, the filed PDF of a completed checklist record: Islestone's
sub-phase 4.5c, its owner decision 474):
- **The module files it, once.** A completion queues `pm-checklist-record-pdf`,
  which draws the record with `renderChecklistRecordPdf` and files it as an
  attachment of the record (`AttachmentParent.CHECKLIST_RECORD`, placement
  `GENERATED`; a partial unique index holds one live PDF a record). The malware
  check takes it like an upload. It counts toward the workspace's total and is
  not refused by it; the deployment's file ceiling still holds.
- **Evidence below each remark**: name, size, state and SHA-256. The filed PDF
  draws the first 60 clean pictures from their stripped copies; the PDF a person
  downloads names them and draws none.
- **Read** through the record, by whoever reads the record; nobody removes it,
  and a held one rings nobody. An owner allows a held one, as any file.
- **Drawn once more** when its check could not finish. The file sweep queues a
  lost one from ten minutes to a day after the completion.
- Differences from Islestone: in the workspace's language, not English alone; a
  step of `pm-file-sweep`, not a job of its own; drawn in memory within a check's
  slot; not a tagged PDF. It names every work item the record names to whoever
  reads the record. It is sent to the record's people since A33e, below.

As built (A32g, the search of file names: Islestone's part of its 4.4b and 4.4c,
its owner decisions 452 and 477):
- **`AttachmentSearchVector`** (migration `20270131110000_pm_attachment_search`)
  holds the stems of a live, listed file's name, on an item, a page or a comment
  on either; the name itself stays encrypted. Joined words are set apart
  (`Отчет_final-v2.pdf`). It is written with the attachment and removed with it,
  or with its comment, through `AttachmentSearchVectorRepository` alone (a
  guard). The nightly rebuild writes the names of files attached before it.
- **Two more search functions**, `search_attachment_names` and
  `search_page_attachment_names`, under A11a's rules: the workspace and the held
  module from the settings, visibility inside, ids and ranks alone.
- **`GET /pm/search/files`** (`pm_projects.view`; items need
  `pm_work_items.view`) and **`GET /pm/search/page-files`** (`pm_pages.view`)
  answer the items and the pages whose files' names match, in `/pm/search`'s
  shape. The search page and the palette show them after what matched
  otherwise, each record once, with "In a file's name". Both answer nothing
  while files are closed (`PM_FILES`).
- **Not searched**: a check's evidence and a record's filed PDF (Islestone's
  decision 477), and an image inside a page's text.

As built (A32h, images in a page's text and on a canvas: the rest of Islestone's
4.4c, its owner decisions 457 and 536):
- **A file of the page, not among its files.** An image is an attachment of the
  page or canvas with the placement `EMBEDDED` (migrations `20270131120000` and
  `20270131120100`; a CHECK keeps it to pages), at most 200 each, apart from the
  200 listed files. PNG, JPEG, GIF and WebP alone: the malware check refuses any
  other content. The page's file read answers them under `embedded`. A person
  removes one from the text or the canvas, never as a file
  (`ATTACHMENT_EMBEDDED`), because the content's versions still name it.
- **The content holds the file's id alone.** The page schema is at revision 3
  with the node `image`; the canvas schema is at revision 4 with tldraw's image
  shape and its asset, on either kind of canvas, whose `src` is `islestone-file:<id>`. The store path of
  each reads the page's own embedded ids first and drops, counted, an image that
  names any other file, an address or a `data:` URI. A canvas at revision 3 is
  carried to 4 when it is loaded; a tab still on 3 opens it read-only.
- **In the browser**, where the server says the person may attach: "Image" in the
  toolbar and the slash menu, the canvas's media tool, a drop, a paste, and on a
  canvas "Replace". A page shows "Checking…" where the image will be; a canvas
  places the shape once the check let the file through. Every reader is given the
  preview copy from the page's own route; the alternative text in a page is the
  file's name.
- An image whose preview copy is not made within ten minutes is answered without
  one, and shown as not available.
- Differences from Islestone: the node and the drop and paste handling are written
  here over Tiptap's core, so no package is added; an export to Markdown and a
  version's compare say "[Image]" where theirs says nothing; several images stand
  in the order they were chosen.
- **Not here**: an image copied from another canvas, a caption or an alternative
  text of one's own in a page, "Check again" and "Allow this file" beside a held
  image (the routes take it; Islestone the same), and removing the bytes of an
  image no version names any more (it goes with its page).

As built (A33a, checklists and their versions on the server: Islestone's
sub-phase 4.5a without its pages):
- **Four tables, the module's own** (`Checklist`, `ChecklistVersion`,
  `ChecklistSection`, `ChecklistCheck`). The Platform's `AuditChecklistItem` is
  another thing and is never read.
- **A version never changes.** A save writes a whole new version, naming the one
  it was based on (`If-Match`); a save that changes nothing writes none. A
  trigger refuses every other write of a version, the key rotations' re-wrap and
  the purge of a deleted workspace apart, and no version is empty at commit.
- **Who**: `pm_checklists.view` reads, `.manage` changes a project's checklists,
  and the workspace's also ask `pm_admin.manage`. An archived checklist and an
  archived project are read-only.
- **A project template** carries the project's live checklists by value, without
  signers, at most 20 (Islestone's rule 13).
- The description and guidance are encrypted; names and titles are not, as
  theirs. The audit names ids, numbers and hashes.
- **An encrypted column needs a name no other model uses.** The encryption layer
  seals a manifest name on every model, so the columns are `guidanceText` and
  `cancelReasonText` (A33b): the bare `cancelReason` is a code of `CrmBooking`,
  whose CHECK refuses anything else. A guard holds the list
  (`tests/guardrails/encrypted-names-shared-with-another-model.test.ts`).

As built (A33b, checklist records, results and sign-offs on the server:
Islestone's sub-phase 4.5b without its pages):
- **Three tables** (`ChecklistRecord`, `CheckResult`, `ChecklistSignOff`). A
  record runs one version of a checklist, in one project, against a work item or
  none. `pm_checklists.record` starts one and records in it; the starter, or a
  holder of `pm_admin.manage`, names signers, moves and cancels it.
- **Section by section.** A section that asks for a sign-off closes the ones
  after it until its named signer signs, once every check in it is answered. A
  result, a sign-off, a completion, a move and a cancel are a person's own act
  (`assertActingAsPerson`): never an API key's, an agent's or a job's.
- **A failed check** that needs a work item opens one in the same transaction, or
  links an open one of the project.
- **What is signed or completed never changes.** Triggers refuse a write of a
  signed section's result, a signed sign-off and a completed or cancelled record,
  for any writer; the key rotations' re-wrap and the purge of a deleted workspace
  pass. Zero is never complete, in the usecase and in the database.
- **The move onto a newer version** carries results by the check's key, keeps the
  ones the version dropped, and withdraws the sign-offs whose section changed,
  which the caller must first agree to.
- **A removed member** leaves the sign-offs they had not signed.
- **Evidence** joined with A32d, above: the files of a result, by state, with their
  content hashes for the record's own hash.
- **Two notification types came first** (`PM_CHECKLIST_SIGN_OFF_REQUESTED`,
  `PM_CHECKLIST_RECORD_COMPLETED`): that release only taught the readers
  (decisions 812 and 842); what is written is below.
- **The scale seed** holds Islestone's volumes of records
  (`scripts/pm-seed-scale/checklists.ts`), without files, and three reads are
  plan-checked at its 10k budgets.

As built (A33c, the checklists' pages: Islestone's sub-phases 4.5a and 4.5b in
the browser):
- **Checklists** in the rail (`pm_checklists.view`): the checklists, with an
  editor that saves each change as the next version, and their records. A
  project's page links to its own of both.
- **A record's page is a phone's first**: one column, results as large buttons,
  saved as they are chosen; what is still missing links to its check. A result
  that did not reach the server is kept in memory and sent again, never in the
  browser's storage; one that met a newer result is shown beside it.
- **On a work item**: the records run against it, and the check it was opened
  from. The settings' project templates count their checklists.
- **Two controls came later**: "Evidence needed" with A32e, above, and the
  recipient list with A33e, below.

As built (A33d, a record's PDF: Islestone's sub-phase 4.5c, drawn when asked):
- **"Download the PDF" on a completed record** draws it with the Platform's PDF
  kit (cover, header, footer, Noto Sans) in the reader's language: the content
  hash in full, each section with its sign-off, each check with its result,
  remark, recorder and work item, and what later versions removed. Stored text is
  drawn as text, and a remark is never cut. A record that is not completed has
  none.
- **As its reader sees the record**: a work item they may not see is not named.
  Each export is recorded with the content hash.
- **The filed PDF** came with A32f, and its email with A33e.

As built (A33d, what people are told of a sign-off: Islestone's sub-phase 4.5b,
its owner decisions 475, 540 and 541):
- **A section ready to sign tells its signer**, in the bell and by email at once,
  once a sign-off: when a result, an earlier signature, a file's check, a
  re-check, a newly named signer or a move onto a newer version made it ready.
  Nobody hears of what their own act made ready, and nobody who may no longer
  read the record hears at all. The email names the section, the checklist and the
  project, never a check or a remark.
- **A sign-off whose signer was removed** tells the record's starter while they
  still read it, or else the module's Owners, in the bell alone.
- **The person's choice** is the Notifications page's: bell or not, and the email
  at once, in the daily digest or not (migration
  `20270216100000_pm_checklist_sign_off_bell` lets the type be chosen at once).
- As in Islestone, an owner's "Allow this file" makes a section ready and tells
  nobody.

As built (A33e, a completed record sent to its people: Islestone's sub-phase
4.5c, its owner decisions 475 and 554):
- **Once a record**, by `pm-checklist-record-send` as the workspace's system user:
  when the malware check of the filed PDF has ended for good (a first one that could
  not be checked is drawn again first), or at once where the deployment files no
  PDF. The job's own quarter-hour run, whatever `PM_FILES` says, finds what was
  lost, and a record whose PDF did not come within its 25 hours, for a week more.
  The audit entry `CHECKLIST_RECORD_SENT`, of counts, is the memory of it.
- **Whom**: the record's recipient list, and whoever started, completed and signed
  it, each once, while they are active members who read the record. The checklist's
  editor offers the list; changing it alone saves no version.
- **What**: a bell, and an email at once or not at all: the digest carries no file,
  so it is not offered (the CHECK `PmNotificationPreference_no_daily_types`,
  migration `20270216110000_pm_checklist_record_completed`). Both name the record
  and its counts, never a check, a remark or a person.
- **Decided as the email leaves** (`finishModuleEmail`, which `processOutbox` asks
  between its claim and the send): whether the person still reads the record, at
  that address, or the email is settled `REFUSED_BY_MODULE` and nothing is sent;
  and the PDF, attached only when its own check found it clean, its bytes are the
  ones checked and there are at most 10 MB of them. Otherwise the email says that
  it is not there. Neither the file nor its name is in the outbox or a log line,
  and the compliance mailbox gets no copy.
- Differences from Islestone: the outbox has no attachment column, because the
  row's own key names the record and its reader; the reader is asked again as the
  email leaves, where Islestone asks only when it is queued; the PDF's hash is
  compared, not its size alone.

As built (A34a, the electrical design's core; A34 is Islestone's 4.6a to 4.6h,
its owner decisions 399 to 417, 565 to 570 and 582 to 606):
- **Pure modules, not reached by a page yet** (`src/lib/pm/electrical/`): the spec
  (one table of 35 symbols, their typed fields with units and bounds and their
  terminals, from which both validators are made), the array layout, the terminals'
  places, the multi-line drawing's cores, the starter, the equipment library's
  values and its CSV, the connectivity graph, the checks, the string table and the
  bill of materials.
- **Copied exactly**: every symbol, bound, formula, constant, limit, standard and
  edition, and Islestone's own test vectors. Nothing engineering was changed. The
  formulas come from secondary sources. Islestone's decision 608 records its
  standards review (decision 570) as done, as its owner reported it on 2026-12-11;
  it does not name the checks that joined that review by decisions 586 and 606, and
  nobody read a formula against a standard's own text for this port.
- **A check is never a verification**: "Within limits", "Warning" or "Not checked"
  naming the value it lacks, computed from the drawing on every read and stored
  nowhere. A signed design is a qualified designer's.
- **One difference**: a table's CSV goes through the Platform's writer
  (`src/lib/csv/format-csv.ts`), which quotes every cell; the text it guards against
  formulas is the same.
- **Tests.** `tests/unit/pm/electrical/`.

As built (A34b, electrical design's setting and equipment library, on the server:
Islestone's sub-phases 4.6a and 4.6b):
- **Two tables** (`prisma/schema/pm-electrical.prisma`):
  `TenantElectricalDesignSettings`, one row a workspace and off without one, and
  `ElectricalEquipment`, a kind, a manufacturer, a model and the kind's values as one
  JSON object. A symbol is never a row: it is in its canvas's document.
- **The setting** is read under `pm_admin.view` and changed under `pm_admin.manage`,
  audited with its value before and after. It decides what is offered, never what a
  stored drawing keeps or shows (Islestone's decision 411).
- **The library** is read by whoever reads pages and changed by an admin. Its names
  are unique in their kind whatever the case, held by an index on their lower-case
  forms; each value is checked against the spec's bounds on every write; a remark is
  encrypted. A CSV of one kind is imported all or nothing. No audit entry holds a
  name, a value or a remark. An entry is deleted for good: a drawing copies values and
  keeps them.
- **Nothing offers them yet**: the settings pages and the canvas follow.
- **Tests.** `tests/integration/pm-electrical.test.ts`.

As built (A34c, the equipment library's page: Islestone's sub-phase 4.6b):
- **Settings, Equipment library** (`/admin/pm/electrical-equipment`, `pm_admin.view`):
  the entries, one added, changed on the version it read or deleted through the undo
  toast, and a CSV of one kind previewed by the parser the server uses and imported.
  Only a person with `pm_admin.manage` is offered a change.
  The form and the import, and the electrical spec with them, are loaded when one is
  opened.
- **The copy names no canvas yet.** Islestone's sentences about picking an entry in the
  inspector, and "Update from library", join with the canvas kind; so does Settings,
  Electrical design, whose switch would offer nothing today.
- **Tests.** `tests/rendered/pm-electrical-equipment.test.tsx`.

As built (A34d, the electrical canvas on the server and in the editor: Islestone's
sub-phases 4.6a, 4.6d, 4.6e, 4.6f and 4.6h, the parts its shapes need):
- **A canvas has a kind** (`Page.canvasKind`, `pm."CanvasKind"`; Islestone's decision
  401): a whiteboard, or an electrical design. It is null on a text page (a CHECK),
  a whiteboard when nothing names one (a trigger, so the previous image's creates
  pass during a roll) and never changes (a trigger). `POST /pm/pages` takes
  `canvasKind`; an electrical design is made only while the workspace's setting is on
  (409 `ELECTRICAL_DESIGN_OFF`), asked in the create's own transaction. The setting
  decides nothing about a drawing that exists.
- **What each kind holds is one table** (`CANVAS_KIND_SHAPES` and
  `CANVAS_KIND_BINDINGS` in `src/lib/pm/canvas/schema.ts`), read by the browser's
  binding, a paste, the store path (a refusal is counted as `kind`), a version and the
  private port (422 `KIND`). A whiteboard keeps its shapes; an electrical design holds
  symbols, conductors, a title block, array layouts, text, frames and items' shapes.
- **Canvas schema revision 3** adds the four shapes, a conductor's terminal binding and
  the drawing's settings on the document record, Islestone's revisions 4 to 10 in one;
  no record of revision 2 changes (`schema-upgrade.ts`). A terminal binding is kept
  only on a terminal its symbol has in the drawing's line style, one for each end. A tab
  opened before the release reads such a canvas and does not write to it until it is
  reloaded. Islestone's revision 3, images, is revision 4 here (A32h).
- **The editor** registers the shapes for both kinds (`src/components/pm/canvas/electrical/`)
  and gives an electrical design select, hand, text and Frame. Each shape says what it
  is to a screen reader, in the reader's language. Tidy up orders symbols by their
  conductors as it does shapes by connectors.
- **A symbol's work item** is an item mention of the page, as an item's shape is. A
  title block's designer is never in the page's text, so it is not in the search.
- **Tests.** `tests/integration/pm-canvas-kind.test.ts`,
  `tests/unit/pm/canvas/electrical-kind.test.ts`,
  `tests/rendered/pm-electrical-symbols.test.tsx`.

As built (A34e, electrical design in the browser: Islestone's sub-phases 4.6a, 4.6c,
4.6d, 4.6e, 4.6g and 4.6h):
- **Settings, Electrical design** (`/admin/pm/electrical-design`, `pm_admin.view`): one
  switch, off by default, changed under `pm_admin.manage` on the version it was read at.
  Off, nothing is offered and nothing drawn before changes.
- **"New canvas" asks its kind** where the setting is on (`CanvasKindChoice.tsx`, loaded
  when the dialog opens): a whiteboard, an electrical design, or the solar single-line
  diagram, an electrical design whose address asks for the starter
  (`?starter=solar-sld`). The editor draws it once, on an empty canvas, as the person's
  own edit, and takes it out of the address.
- **A panel beside the canvas** (`electrical/ElectricalPanel.tsx`), never over it, so
  tldraw's watermark stays clear. Symbols: the line style, the plan with its scale, the
  palette and the selected shape's values, with its library entry. Checks: the fixed
  notice, the design basis and each result with its figures and the standard it follows.
  Tables: the string table and the bill of materials. All of it is computed in the
  browser from the drawing (`electrical-checks-editor.ts`) and never stored; a shape
  with a warning is marked on the canvas. A reader has the panel and changes nothing.
- **What reaches the browser.** `CanvasEditor.tsx` stays the one door to tldraw and hands
  its runtime to `ElectricalDesign.tsx`, which is loaded with `next/dynamic` beside an
  electrical design alone (`CanvasPageItems.electrical`).
- **A table's CSV is recorded** before it is made (`PAGE_EXPORTED`, format `csv`, which
  table), as a drawing's export is here since A30c. Islestone records neither.
- **Tests.** `tests/rendered/pm-electrical-{panel,layout,checks,tables,design,design-settings}.test.tsx`,
  the page views in `tests/integration/pm-canvas-kind.test.ts` and the CSV in
  `tests/integration/pm-canvas-export.test.ts`.

As built (A34f, work items from an electrical design: the rest of Islestone's sub-phase
4.6d but its print view; its decision 409):
- **A symbol names one work item** (`workItemId` on the shape, an item mention since
  A34d), linked and unlinked in the inspector by whoever may place items on the canvas.
  Its key stands under the symbol for a reader who may see the item, and in no exported
  drawing. Linked symbols and item shapes share one cap in the editor, 500.
- **"Create work items"** takes unlinked symbols as it takes shapes, and links each to
  its item where a shape becomes one. The Tables view offers it for ticked strings and
  lines. A line has no shape: the request names it by its key (`line`, 400
  `LINE_NOT_ELECTRICAL` on a whiteboard) and its item gets a shape of its own.
- **Tests.** `tests/rendered/pm-electrical-{panel,tables,design}.test.tsx`,
  `tests/integration/pm-canvas-work-items.test.ts`.

As built (A34g, an electrical design's print view: the rest of Islestone's sub-phase
4.6d; its decisions 407 and 408):
- **The page's own print view** (`/pm/pages/:id/print`, A27c) shows, for an electrical
  design while the workspace's setting is on, a notice of what the tables are, the title
  block, the drawing, the string table with its measured columns left empty, and the bill
  of materials. The tables are read on the server from the stored drawing by the functions
  the side panel runs. No check's result is printed. With the setting off it is the
  drawing's words, as before. The Tables view links to it.
- **The drawing** is the Versions screen's read-only preview, so tldraw stays behind its
  one door and its watermark is printed with it. Its frame has one size on screen and on
  paper, the room on the app's A4 landscape page. Islestone's frame is as wide as the
  window and another height on paper: tldraw fits a drawing when it is drawn, not again
  for the printer, so a wide drawing could be cut off there.
- **Recorded** as every print is: `PAGE_EXPORTED`, format `print`, in the transaction that
  read the drawing.
- **Tests.** `tests/rendered/pm-electrical-print.test.tsx`,
  `tests/integration/pm-canvas-kind.test.ts`. No browser walk was made, so no printed
  page was looked at.

As built (A34i, the underlay of an electrical design: the rest of Islestone's
sub-phase 4.6e; its decision 414):
- **Every image on an electrical design is its underlay**, a photo or a scanned plan of
  the roof or the site. "Add underlay" in the panel's Plan section, a dropped file and a
  pasted one are A32h's upload, malware check and asset, so nothing about a file is new
  and the canvas schema stays at revision 4.
- **Placed under everything and locked**, one step to undo, so the layouts over it are
  worked on without moving it. "Unlock" and "Lock" change every underlay at once, one
  step to undo. "Tidy up" leaves a locked shape where it is, as it did.
- **Taken only where the electrical tools are offered.** With the workspace's setting off
  the canvas takes no image; until this part it took one as a whiteboard does, unlocked
  and on top. The toolbar has no image tool on this kind, as Islestone's.
- **Tests.** `tests/rendered/pm-electrical-design.test.tsx` on a real tldraw,
  `tests/rendered/pm-electrical-layout.test.tsx`. No browser walk was made.

As built (A34h, an electrical design's documentation pack: Islestone's sub-phase 4.6g
but its PDF; its decisions 408 and 593):
- **What it is.** The design documentation IEC 62446-1 asks for, as far as the canvas
  holds it: the title block, the system data, the drawing, the string table with its
  measured columns left to fill in, the equipment by section with its values, the
  protective earth conductors, the equipment list and the canvas's files as its
  datasheets. It ends with what it does not hold. It says that it is no declaration of
  conformity, and it prints no check's result: a sum is of the values a person typed, and
  is marked partial when a symbol lacks one.
- **Read, never stored**, from the drawing's records by one pure function
  (`src/lib/pm/electrical/pack.ts`), worded in one place for the page and the PDF
  (`pack-words.ts`).
- **Printed** at the page's own print address with `?view=pack`, linked from the Tables
  view, and recorded as `PAGE_EXPORTED` with the format `pack`. A page that is no
  electrical design, or one while the setting is off, prints as it does without it.
- **An underlay is drawn only from its file's checked preview copy.** One that is being
  checked, held, or without such a copy is left out of the drawing, so the browser never
  asks for it, and is named under the drawing with why.
- **Tests.** `tests/unit/pm/electrical/pack.test.ts`,
  `tests/rendered/pm-electrical-print.test.tsx`,
  `tests/integration/pm-electrical-pack.test.ts`. No browser walk was made.

As built (A34j, the documentation pack's PDF: the rest of Islestone's sub-phase 4.6g;
its decisions 408, 417 and 591 to 596):
- **"Make PDF"** in the Tables view asks the server for the pack as a file
  (`POST /pages/{pageId}/electrical-pdf`, `pm_pages.edit`, a person only: a key and an
  agent are refused), recorded as `PAGE_EXPORTED` with the format `pdf`. It is refused on
  a canvas that is no electrical design, while the workspace's setting is off, in an
  archived project and where the deployment keeps no files.
- **Drawn by the job `pm-electrical-pack-pdf`** as the person who asked, resolved again
  when it runs, and asked again where the file is stored. It names a work item only when
  that person may read it, and says "No access" otherwise. One PDF of a canvas is on its
  way at a time: asking again meanwhile queues nothing.
- **The drawing is vector**, drawn with PDFKit from the stored records on a page of its
  own (`pack-drawing.ts`) with the module's symbols; tldraw is not involved, so there is
  no watermark to keep. Text is drawn as text: no stored value becomes a link, a script
  or a path. An underlay is its file's checked preview copy, encoded again for its
  printed size, at most 20 of them and within a total read; one that is not drawn is
  named with why.
- **In the workspace's language**, with the report kit's cover, headers and fonts. The
  kit's tables take headings that wrap (`wrapHeader`), and a column is never narrower
  than its heading's longest word.
- **One live PDF a canvas**, a `GENERATED` attachment of the page, filed by the code that
  files a checklist record's (`generated-file.ts`) and taken by the malware check like
  any upload. A second takes the place of the first. It is read through its canvas by
  whoever reads the canvas, is not listed among the canvas's files, and nobody removes
  it: a removal answers 409 `ATTACHMENT_GENERATED`. The database holds one live row a
  page (`Attachment_one_live_generated_per_page`).
- **Held by the check, it is made again**: the person who asked is told as for any file,
  and the panel offers neither to let it out nor to check it again (decision 596).
- **Stale** when the drawing was stored again after the one it was drawn from, or an
  underlay it drew is gone or one it waited for can be drawn. The PDF keeps what it was
  drawn from (`Attachment.packSourceJson`: the drawing's save time and its underlays'
  ids). Islestone compares the PDF's own time instead, which misses a save made while the
  PDF is being drawn.
- **Tests.** `tests/unit/pm/electrical/pack-pdf.test.ts`,
  `tests/rendered/pm-electrical-pack-panel.test.tsx`,
  `tests/integration/pm-electrical-pack.test.ts`. No browser walk was made.

As built (A35a, the automation events and their outbox; A35 is Islestone's 5.1a
and 5.1b in five parts: a, this; b, the engine; c, the "Notify" action and the
notices about rules; d, making and managing rules, their runs and their limits):
- **An event is written in the transaction of the change it describes**, to the
  module's own outbox (`pm."AutomationEvent"`, decision 811), in one statement at
  the transaction's end, and handled after the commit. A change and its event
  commit together or not at all. Islestone handed the event to its queue after
  the commit, so one lost between the two was lost for good.
- **Only where a rule listens**: one that is On and not on hold, the workspace's
  or the event's own project's. A workspace without rules writes no row; its
  write transactions carry the one statement that finds that out. The row is
  deleted once it is handled (b), so the outbox is empty but for what is waiting.
- **Thirty events** on work items, comments, review rounds, cycles, intake
  requests and pages, and since A37d six on checklist records. The date
  triggers' and recurring rules' four came with A36a; Islestone's source-control
  names are reserved.
  A payload holds ids, enum values, field names and counts, never a title, a text
  or a value.
- **Who recorded it** is stamped by the recorder, never given by the usecase: the
  workspace, the actor and its kind, and the cascade when a rule made the change.
- **An item's event is keyed by the version the transaction leaves it at**, read
  under the row's own lock. Islestone added one to the version it had read, so
  two people changing one item at the same moment could share a key, and the
  second change would run no rule.
- **More places than Islestone's**, so that a rule on a kind of change sees all of
  them: the due dates set in bulk and by a drag on the timeline, an item leaving
  a deleted cycle or milestone, and who it waits on as a review round opens and
  ends (its map lists the last; its code left it out). Still silent, as there: a
  member's removal and a label's deletion, which are one act on the workspace.
- `tests/guards/pm-automation-events.test.ts` reads the audit entries and the
  repository's versioned writes: a new kind of change to an item, a comment, a
  page, a cycle or a request has to record its event or say why it has none.
- No rule can be made before d, so until then no event is written.

As built (A35b, the engine: `src/app-layer/usecases/pm/automation-*.ts`,
`src/lib/pm/automation/`; Islestone's ADR 0019 and its decisions 612, 617 to 619,
621 to 623, 626 and 628):
- **Whom a rule acts as.** The workspace's system user, with its action's keys,
  the two reads every action needs and what its conditions name, and no other
  key. Nothing in an execution depends on whoever made the rule, so their
  leaving or losing a role changes nothing. The same keys are to be asked of the
  person who saves a rule (d), so a rule never lends its maker's keys. It is not
  a person: it mentions nobody, and an estimate or an answer is not its to set.
- **In the audit trail** the actor is the system user, `actorType` is `JOB` as
  for every other job here, and each entry an execution causes, a refusal
  included, says `via: automation` with the rule's and the execution's id.
  Islestone had an actor type of its own; the Platform's list has none.
- **Four actions**: create a work item, set a field, assign, add a comment, each
  through the usecase a person would call, so field sets, the Done check,
  versions, notices and bells apply and a refusal is recorded with the usecase's
  own code. A rule makes one item for one source while the last is open.
- **One event, one effect.** An execution is one row for a rule and an event,
  written before it acts; handling an event again skips what has a row. An event
  is deleted when its rules have been asked. One that fails ten times, or is
  older than a day, is given up with a code: acting on it then would surprise
  people. A refused action is not tried again (decision 623).
- **Bounds.** Six deep through Next rules and through the events a rule's own
  writes cause; the same rule on the same entity once in a cascade; 100 rules for
  one event; by default 5,000 executions an hour for a workspace and 500 for a
  rule; 15 minutes for one execution, or the rule's own time. Each stop is a row
  with its code. Ten failures in a row put a rule on hold, and so do its project
  archived and something it names being gone; a hold is audited.
- **Jobs**: `pm-automation-event-dispatch` and `pm-automation-rule-chain-dispatch`
  after the commit; `pm-automation-sweep` each quarter of an hour (Islestone's
  watchdog ran every five minutes), which ends what never ended and queues what
  the queue lost; `pm-automation-purge` nightly (executions 90 days). The sweep
  is the first quarter-hour job behind no deployment switch (`ALWAYS`).
- **Left out**: every usecase and route that makes, turns on, tries or reads a
  rule (d); the triggers, actions and builder of 5.1c and 5.1d (A36). The tables
  hold what those need.

As built (A35c, what automation tells people):
- **"Notify"** is the fifth action: the rule's own words, 280 characters at most,
  with `{key}`, `{title}` and `{state}`, to 50 people, 10 recipient lists and the
  item's assignee, waited-on person, watchers and creator as they are then
  (Islestone's decisions 79 and 624). Each person is told once an execution, and
  only while they are an active member who may read what the event is about. An
  Inbox row asks that again. It needs no key of its own.
- **One type for the notice**, `PM_AUTOMATION_NOTICE`: the bell and the daily
  digest by default, or an email at once (`PM_AUTOMATION_NOTICE` of the outbox).
  Its title is fixed and its body is the words, then the rule's name, where
  Islestone put the name in the title: the Platform's reader finds a bell's
  language by its title. The words are the one bell text a person wrote; they are
  encrypted in the rule and plain in the bell and the email, as in Islestone.
- **Three bells to those who manage rules** (`pm_automations.manage`, 50 at most),
  in the bell alone (CHECK): a rule put on hold and why; an hour's limit reached,
  once an hour for a rule and for the workspace (`TenantAutomationUsage.limitBellAt`
  is the claim); whoever made some rules left the workspace, naming three.
- **A member's removal** gained a step after its commit: Platform's
  `MemberRemovalHook.afterCommit`, which cannot undo the removal. A deactivation
  tells nobody: the person is still a member.

As built (A35d, rules as people make, try and read them; the server):
- **Routes** under `/api/t/<slug>/pm`: `automation-rules` (list, make; one: read,
  change, archive), its `dry-run` and `re-trigger`, `automation-executions` (list
  by rule, status or cascade; one: read, cancel), `automation-settings` (the hourly
  limits) and `automation-analytics` (7, 30 or 90 days). `pm_automations.view`
  reads, `pm_automations.manage` writes, and a write is a signed-in person's.
- **Every save checks the whole rule**, a change and a turning on like a first
  save: the trigger and its filter's fields, conditions and actions that need an
  item, the action's settings, the project, and the chain of Next and Otherwise
  rules under the workspace's rule lock. Something gone since refuses the save.
  A change that only stops a rule is not checked: Islestone checks it too, so a
  rule whose follower was archived, or whose keys its manager lacks, could not be
  turned off there.
- **The saver's own keys.** Whoever saves a rule holds the keys its action will act
  with and its conditions read by, or the save is a 403 `ACTION_KEY_MISSING` with
  an `AUTHZ_DENIED` entry (Islestone answered 400). Turning on a rule somebody else
  made asks the same.
- **Versions**: a change and an archive name the version read (428 without, 409
  with the rule as it is). Turning a rule on takes it off hold and starts its count
  of failures again. The limits' version is 0 until somebody sets them.
- **A run by hand** ("Run again", "Run now") is written by the person's request as
  a PENDING execution that names them and holds the event, and
  `pm-automation-execution-run` runs it; Islestone sent the event through its queue.
  The request answers the execution's id. "Run again" is refused when the rule no
  longer hears the event, where Islestone ran nothing and said nothing.
- **A cancel** ends what has not ended. An execution cancelled before its job never
  acts; a running action is not interrupted, and its result is not recorded.
- **"Test"** writes nothing and reads the item as the person asking.
- **A cycle's end** (`CYCLE_COMPLETED`) is refused as a project rule's trigger: the
  event names no project, so such a rule would never run.
- **Left out**: the pages (e). The triggers, actions and flow view of 5.1c and
  5.1d came with A36.

As built (A35e, the Automations pages; Islestone's 5.1b):
- **Three pages**, `/pm/automations` (the rules; one opens at `?rule=<id>`, where
  c's bells lead), `/pm/automations/executions` (`?execution=<id>`) and
  `/pm/automations/analytics`, each a 404 without `pm_automations.view`. The
  server says what a page offers (`automationPageAffordances`: whether rules may be
  made, and which of the keys a rule may need are held).
- **The builder** edits a filter that is one AND group and keeps any other as it is
  until "Replace it". It names every key the save will ask that the saver lacks:
  the action's, the two reads and the conditions' (Islestone named the action's
  alone). It does not offer a cycle's end on a project's rule. Six templates; none
  creates anything until the rule is saved.
- **Words, not codes**: a filter's condition, an action and a key read as sentences
  with the records' names. Islestone showed a filter's field codes and ids.
- **Archive** goes through the undo toast on the version read; the rule leaves the
  list and its sheet closes at once.
- **The log** is read again every 15 seconds (an execution sends no notice), and its
  filters are named `ended` and `ofRule` in the address, so a link between the tabs
  never reads one tab's filter as the other's.
- **An item's Activity** names the rule that wrote in it ("Automation: <rule>"),
  from the trail's own stamp: a link for a reader of rules, the name alone for
  others, "a removed rule" once it is gone.
- **"Notify" on a checklist's event** asks each recipient for `pm_checklists.view`,
  and for `pm_work_items.view` too when the record is against an item, since the
  notice names and opens it. Islestone asked for the checklists alone.
- **Left out**: posting to chat channels (built with A38e). The flow view, date and recurring
  triggers, "Add review step" and "Call webhook" came with A36.

As built (A36a, triggers on a date and recurring rules; the server. A36 is
Islestone's 5.1c and 5.1d in four parts: a, this; b, "Call webhook" and "Add
review step"; c, the builder, the templates and the sentences; d, the flow view):
- **Four triggers** a rule's own schedule drives (Islestone's decision 620): an item
  or a milestone due, a cycle started, each up to a year before or after the date
  (`{ kind: 'DATE', offsetDays }`), and a recurring rule (every day, every working
  day, some weekdays, or one day a month, at a quarter hour; about no item). A
  schedule is a column of the rule, which CHECKs hold to those four triggers. A
  project's rule may not name a cycle's start, as it may not name its end.
- **A fire is an event of the outbox that names its rule** (`targetRuleId`). It runs
  that rule alone, if the rule is still On, on that trigger and matched by its
  filter, and no webhook hears it or may listen for one.
- **A fire commits with what made it.** A recurring rule moves on to its next time in
  the transaction that writes its fire. Islestone queued the fire and then moved the
  rule, so a stop between the two could fire it twice or lose the time.
- **Rules on a date** fire at 00:20 in `NOTIFICATIONS_TZ` (`pm-automation-date-sweep`,
  through the module's nightly dispatch), once for an item and its date, with the
  night before made up. A date that moves fires again. Closed items, archived
  projects and completed cycles fire nothing.
- **Recurring rules** fire at the head of the quarter-hour `pm-automation-sweep`, no
  job of their own. A time is the working calendar's: the team's for a project's
  rule, else the workspace's. One a clock change skips is the next quarter hour, one
  that comes twice is the first, and a sweep that was down makes up the latest time
  within 24 hours. At most 50 are On (decision 632).
- **Spread over the hours**: a sweep takes four fifths of the workspace's own hourly
  limits and leaves the rest for later hours (`dueAt`). Islestone counted on the
  default limits, so a workspace that had lowered its own spent an hour at once.
  What ran already, or what the filter refuses, takes no place.
- **"Run now"** runs a rule on a due date on an item named, as any rule about an item.
- Until c the builder did not offer the four.

As built (A36b, "Call webhook" and "Add review step"; the rest of Islestone's 5.1d
actions, with their forms in the builder):
- **"Add review step"** (Islestone's decision 627) puts one step after those the
  item's review has, or plans a first round. On an open round it waits its turn.
  Once a rule and round: `AutomationReviewStepAddition` (schema `pm`) is written in
  the step's own transaction and never changed or deleted by a request, so a person
  who takes the step away does not get it back. A closed item gets none
  (`ITEM_CLOSED`, skipped). Checked as a person's steps are, by the same usecase
  file (`appendWorkItemReviewStep`), and audited as a change of the steps.
- **"Call webhook"** (its decision 659) names a webhook of Settings, never an
  address, and queues one delivery on A37's engine, keyed by the execution: signing,
  retries, the log and "Send again" are the webhook's. The body is the event's own,
  with the item's names and `actor.kind` `automation`. The webhook need not listen
  for the event.
- **A webhook that is Off, on hold or by now another project's** fails the execution
  (`WEBHOOK_OFF`, `WEBHOOK_HELD`, `WEBHOOK_OUT_OF_SCOPE`); a deleted one also puts
  the rule on hold (`SETTING_GONE`).
- **Who may point a rule at one**: whoever saves the rule needs
  `pm_integrations.manage`, also on a later change of it. The rule never holds that
  key, and queueing asks none. A workspace's rule calls a workspace's webhook alone;
  a project's rule may call its own project's too.
- A viewer who may not read webhooks sees "Call a webhook", without its name.

As built (A36c, the builder for a rule's own date and schedule):
- **The builder offers the four triggers of A36a** and, once one is chosen, its
  schedule: "Days before", "On the day" or "Days after" with 1 to 365 days, or how
  it repeats, the days and a quarter hour. A number of days left empty, or 0, is
  asked for and never read as "On the day". A project's rule is not offered a
  cycle's start, as it is not offered its end.
- **The rule's sheet** says the schedule in a sentence and, for a recurring rule that
  is On, its next time.
- **No template came with them**: Islestone's library has none for these triggers and
  actions.

As built (A36d, the rules as a flow; Islestone's 5.1c and its decisions 612, 613 and
617):
- **"List / Flow" on the Rules tab**, kept in the address (`?view=flow`), shows the
  rules the filters leave: a card each (trigger with its schedule, conditions,
  action, scope, status), a solid arrow to its Next rule, a dashed one to its
  Otherwise rule. A view over the rules: no layout is stored and no card is dragged.
  A rule the filter left out is drawn, and marked, where an arrow leads to it; an
  archived one is a placeholder.
- **An arrow is a rule's own field.** Dragging from a card's handle, or an arrow's
  head to another card, is the rule's versioned change, for whoever may make rules.
  The browser asks first what the save asks (`checkArrow`: the scope, the loop, the
  keys the saver lacks, the read and condition keys included, where Islestone named
  the action's alone). The arrow is "Saving…" until the server answers, and red with
  the reason when refused. Clearing one is the builder's.
- **The keyboard's way** is the list and the builder, which the region's description
  says; a card's name is a button that opens the rule's sheet.
- **React Flow is the one the Platform already uses** (`@xyflow/react`, with dagre),
  behind one door in the module: `AutomationFlowBuilder.tsx`, loaded with
  `next/dynamic` by `RuleFlowView.tsx` alone (`pm-react-flow-single-seam`). Its
  attribution shows.
- **A card is 128 units high**, not Islestone's 112, which its lines overran.

As built (A37a, API keys with the module's scopes, limited to projects; A37 is
Islestone's 5.2a to c in three parts: a, this; b, the public API and idempotent
requests; c, webhooks, which need A35's events):
- **The key is Platform's** (`TenantApiKey`, `iflk_`, its page, create, list and
  revoke). The module adds a row beside it, `ApiKeyProjectLimit` (schema `pm`):
  the project ids of a limited key, 1 to 50, written with the key and never
  changed. Islestone's flag and child table are one array here, because a row
  whose projects are gone already says "limited, to nothing". A trigger refuses
  another workspace's key or project.
- **Scopes** (Islestone's decision 647, renamed): `pm:read`, `pm_work_items:read`,
  `pm_work_items:write`, `pm_comments:write`, `pm_work_items:delete`. A closed list
  in the module's contract, on its role layer (`ModuleKeyApi`). No wildcard, and
  `*` carries none of them, so no key made before today gained anything.
- **What a key holds** is what its scopes name AND its creator's role in the
  module holds, read when the key is verified (`src/lib/auth/api-key-modules.ts`),
  beside the creator's module role and the projects
  (`RequestContext.apiKeyModuleLimits`). `visibleProjects` reads them, so
  whatever asks for a caller's visibility honours the limit; a key's context
  without a limit entry sees no project. A key bound to an agent held nothing
  until 6.2a gave it the read keys alone.
- **One door**: a key reaches `pm/v1` and is refused at every other path of the
  module, `*` included (`api-key-path-scope.ts`). Lists, search, analytics,
  exports, live streams and a person's own things therefore refuse a key without
  naming it, and `tests/guards/pm-api-key-reach.test.ts` walks the route files.
- **Making one** is a signed-in person's act, on Platform's page, which only
  holders of `admin.manage` open. It names scopes their module role holds and
  projects they see.
- **Left out**, the keys being Platform's: Islestone's own keys page for every
  member (its decisions 646 and 651), "Replace key", the expiry reminder, the
  bell of a revoked key and the cap of live keys a person.

As built (A37b, the public API v1 and idempotent requests):
- **26 files, 33 routes** under `/api/t/<slug>/pm/v1`: the workspace and the
  calling key, members, projects with milestones and custom fields, teams with
  statuses, types, labels, cycles, and work items with relations, links and
  comments; the writes are the work item's, its relations', its links' and its
  comments'. Each calls the usecase its page calls. The answers are Islestone's
  shapes (`status`, `waitingOn`, not `state`), written field by field.
- **`V1_ROUTES`** is the one table: the OpenAPI document, the matrix
  (`tests/integration/pm-api-v1.test.ts`) and the guard over the files
  (`tests/unit/pm/api-v1-routes.test.ts`) read it. Each file names its module key
  in `requirePermission` and its scope in `withPmApiKey`, both literally.
- **A key only**: a person's session is a 403. 120 reads and 60 writes a minute a
  key, 1,200 a workspace, and no budget on the address. The edge's meter stays
  before it: 120 a minute a key, whatever the method.
- **`Idempotency-Key`** on every POST: `ApiIdempotentRequest` (schema `pm`), per
  key, 24 hours. The value and the request are SHA-256s, the answer is encrypted,
  and only a success is kept. A process that stops midway leaves its value in use
  until it expires, never free for a second write. An expired row is treated as
  new; `pm-api-idempotency-purge` deletes it at night, where Islestone's runs
  hourly. The rows are outside Platform's audit extension (Islestone's decision
  681): the write itself is audited, as the key's.
- **The document** is `public/openapi-pm-v1.json` (`npm run openapi:pm`), beside
  Platform's, which lists the same routes without their shapes.
- **Left out**: the fields of estimates, goals, reviews and time, as in
  Islestone's v1. Webhooks are A37c.

As built (A37c, webhooks on the server):
- **A webhook** is the workspace's or one project's: a name, an https address the
  Platform's outbound guard allows, and the events it listens to. At most 25 a
  workspace, under `pm_integrations.manage`, changed by a signed-in person alone.
  The address and the signing secret are encrypted; the secret is answered once,
  and a replaced one signs beside the new for 24 hours. Lists and the audit trail
  name the address's host only.
- **A delivery** is one event for one webhook: the event's ids, enum values and
  field names, and a work item's key, title, status and project (Islestone's
  decision 654), encrypted, 30 days. Signed as Standard Webhooks.
- **An attempt** (`pm-webhook-delivery`) goes through the Platform's `safeFetch`,
  no redirect followed, ten seconds, nothing of the answer kept. Eight over about
  22 hours, four in flight a webhook. Only failing for 3 days and 20 deliveries
  puts a webhook on hold, a refused address at once; a person turns it on again.
- **The upkeep** (`pm-webhook-upkeep`): lapsed attempts, lost jobs, due holds
  (its hours, and the log's 30 days: as built, A37d).
- **What feeds it**: A35's automation outbox (as built, A37d).
- **Left out**: a rule's "Call webhook" (as built, A36b).

As built (A37d, what feeds the webhooks, their upkeep, the bell and the pages):
- **The outbox keeps an event a webhook listens to**, not only one a rule does: a
  webhook that is On, the workspace's or the event's own project's. One on hold
  is kept for too, because it counts what it misses. A workspace with neither
  still writes nothing.
- **Webhooks first, then rules.** `handleAutomationEvent` queues the deliveries
  before it runs a rule, so a rule that cannot be run costs a webhook nothing
  (Islestone runs the rules first). Handled again, an event is still one delivery
  a webhook, by the delivery's own key, and a webhook on hold counts it once.
  An event nobody handled for a day is given up for both.
- **Who did it**: a change a rule made is sent as an automation's, not a job's.
- **Thirty-six events**, `WEBHOOK_PUBLIC_EVENT_NAMES` typed over A35's names, so
  a new event does not compile until it has a public one. The checklist records'
  six (started, result recorded, section signed off, moved, completed, cancelled)
  are recorded since this part, for rules and webhooks alike.
- **The upkeep runs every quarter of an hour** (`quarterHourlyJobs`, behind no
  switch; Islestone's every five minutes), and the log's 30 days are a job of
  their own at night (`pm-webhook-purge`), as in Islestone.
- **A webhook put on hold rings those who manage webhooks**
  (`PM_WEBHOOK_HELD`, in the app only): its name, its host and why, never its
  path, once a hold, with a link to its delivery log.
- **The pages**: Settings, Webhooks (`/admin/pm/webhooks`), and a webhook's
  delivery log under it, in English and Bulgarian. Without
  `pm_integrations.manage` they say so and read nothing. A project's webhook is
  made there too, by choosing the project, as in Islestone. The signing secret is
  shown once and kept nowhere. The log is read again every 15 seconds while it is
  shown: no change notice carries a delivery.
- **Beside Islestone's**: "Send test" is offered on the log as well, and "Send
  again every failed delivery" of an empty window says so.
- The events' sentences are `modules.pm.automations.events`, for the rules'
  pages (A35) too.

As built (A38a, comment by email; A38 is Islestone's 5.4 without Microsoft Teams,
its decision 702. A38a is its 5.4d with the performance follow-up, its owner
decisions 714 to 717 and 755 to 760):
- **Closed everywhere until `PM_EMAIL_COMMENTS=1`** (Islestone opens it outside
  production). Closed, an email about a comment is what it was, no reply address
  is made, and the webhook stores no reply. Open, the process refuses to start
  without `PM_RESEND_API_KEY` and a `whsec_` `PM_RESEND_WEBHOOK_SECRET`. It needs
  no intake switch: only the receiving domain is shared.
- **A comment on a watched item** (`PM_WORK_ITEM_COMMENTED`) is a choice of its
  own, off until the member turns it on, in the bell, at once by email, or in
  the digest. Its bell takes the place of "watched work item updated".
- **What the email carries**: that one, and a mention's in a comment, hold the
  comment's text and, for whoever may comment, `Reply-To` with their own address
  for that item: `c.<20 characters>@<PM_INTAKE_EMAIL_DOMAIN>`. The token is
  derived from the row's id under `DERIVED_SUBKEY_KEY`; only its SHA-256 is
  stored. An address lives 90 days past the last email that carried it and goes
  with the membership. The outbox blanks both kinds' body once sent.
- **A reply** comes through A9c1's webhook, whose order and answers it keeps:
  recorded `PENDING` or `DROPPED` under the address's lock (30 an hour an
  address, 300 a day a workspace), nothing fetched there. The job
  (`pm-comment-email-fetch`) reads it as an intake email is read, and posts the
  text above the quote through `addComment` as the member, audited `via: 'email'`,
  once a Message-ID. Attachments are counted and dropped. It must be sent from
  the member's sign-in address, `VERIFIED` by the configured server's results.
- **A refusal** is a code on the row. Only the member's own reply rings them, in
  the app alone (`PM_EMAIL_COMMENT_NOT_POSTED`): not verified, nothing above the
  quote, may no longer comment, or the item is gone. An auto-reply, another
  sender, a throttled or a repeated one rings nobody.
- **The tables** (migration `20270203110000`):
  `EmailCommentAddress` and `InboundCommentEmail`, ids, codes and counts alone,
  kept 30 days (`pm-comment-email-purge`, nightly); `pm-comment-email-sweep`, each
  quarter of an hour, queues again what lost its job.
- **Platform's outbox gained `replyTo`**, a nullable column no other email sets.
  It is the one statement here outside the `pm` schema (a question for the owner).
- **Changed from Islestone**: `STORE_FAILED` settles a last attempt that could not
  write, as A9c1 does; the bell names the item only while its reader sees it.
- **To open it, the owner**: verifies the receiving domain and its MX record at
  Resend and points its webhook at `/api/pm-email/resend` (A9c1's steps, once for
  both); sets the two secrets, `PM_INTAKE_EMAIL_AUTHSERV_ID` (without it no sender
  is ever verified, so every reply is refused) and `PM_INTAKE_EMAIL_DOMAIN`;
  accepts Resend's row in `docs/sub-processors.md`, which now names members'
  replies and the comments' text; then sets `PM_EMAIL_COMMENTS=1`.

As built (A38b, Slack's connection, the linked accounts and the signed receiver, on
the server; the first half of its 5.4a, its ADR 0022 and owner decisions 698 to
709 and 785). Creating from a message and previews are A38c, the pages A38d and
channel posts A38e:
- **Closed everywhere until `PM_SLACK=1`** and the four values of the operator's own
  Slack app (`PM_SLACK_APP_ID`, `…_CLIENT_ID`, `…_CLIENT_SECRET`,
  `…_SIGNING_SECRET`). Closed, each of its nine routes is a 404 before its
  permission check, the receiver reads nothing and no job calls Slack.
- **Connecting** (`pm_integrations.manage`, a signed-in person, five a workspace):
  Slack's install asks for the seven bot scopes Islestone asks for and no user
  scope. The return, `/api/pm-chat/slack/callback`, checks the sealed state, its
  single use and its person before it exchanges anything. The bot token and the
  Slack workspace's name are encrypted. A Slack team belongs to one workspace:
  another is refused naming nothing, and its app is left alone. An org-wide
  install and a sixth are taken back.
- **A linked account** (`pm_work_items.view`, for oneself) is proved by signing in
  with Slack: Platform's ID token check, on Slack's fixed issuer and key set. Only
  the Slack user's id is kept. It ends by the member, by whoever manages
  integrations, with the connection and the membership, and when somebody is
  signed out of everything, by themselves or an administrator (its decision 705).
  "Sign out other sessions" and a changed password keep it.
- **The receiver** (`POST /api/pm-chat/slack/events`, one exact public path): the
  switch, 1,200 a minute an address, a 256 KB cap and Slack's HMAC over the raw
  bytes within five minutes, before anything is parsed. An event is remembered two
  hours by its id once its job is queued. A stranger's team gets the same answer.
- **The app removed in Slack, or its token revoked**, stops the connection
  (`pm-chat-event`): the token destroyed in the same write, and one bell to whoever
  manages integrations. An event older than the connection's last install is
  ignored. **A disconnect** (`pm-chat-teardown`) calls `apps.uninstall`, then deletes
  the token, the links and the row; Slack failing leaves it to five attempts, and to
  "Disconnect" pressed again.
- **Every request** goes through one file to `https://slack.com/api/` and a closed
  list of methods, by Platform's `safeFetch`
  (`tests/guards/pm-chat-egress-and-receiver.test.ts`). No Slack SDK.
- **The tables** (migration `20270203121000`):
  `ChatConnection` and `ChatIdentity`.
- **Platform gained** `announceSignedOutEverywhere` (`src/lib/modules/access-changes.ts`),
  called by the two sign-outs above, and `verifiedIdTokenPayload`, split out of
  `verifyIdToken` with every check kept.
- **Changed from Islestone**: an install over the limit is counted after it is
  stored, so another workspace's app is never uninstalled by it; a bare 401 from
  Slack does not count as "the app is gone"; an event is remembered after its job is
  queued, not before; a failed disconnect can be queued again.
- **To open it, the owner** follows `docs/deployment.md`, "Slack for the
  PM module".

As built (A38c, creating a work item from Slack and previews of links, on the
server; the rest of its 5.4a, its owner decisions 706 to 709, 712, 783 and 786):
- **Creating.** "Create work item" on a message's menu, and `/islestone new
  <title>`, open one form: project, type, title, description. From a message the
  title is its first line and the description its text, people by display name
  (ten at most, within 800 ms). The submit goes through `createWorkItemInTx` as the
  member who linked that Slack user, so every rule of a create holds; the text
  mentions nobody, and whoever holds `pm_work_items.edit` gets the message's address
  as a link of the item. It waits 1.5 seconds for its turn in the project, then
  says "busy". A refusal is said beside its field. Nothing is posted in the channel.
- **Who acts** (`usecases/pm/chat-create.ts`): the Slack team names the workspace,
  which must hold PM, and the Slack user the member, resolved again on each act
  with the keys they hold now. What they do is audited `via: 'slack'` with the
  connection and the link. An unlinked user is asked, privately, to link.
- **Previews** (`pm-chat-preview`, one attempt): at most five links of a posted
  message, to `/t/<slug>/pm/work-items/<key>` on `APP_URL` in the connection's own
  workspace, as the poster sees them; key, title, state, assignee, due date and
  project alone. None in a direct message, nor where Slack does not say the channel
  is the organisation's own.
- **The receivers** `interactions`, `commands` and `options` stand behind A38b's
  gate, which reads a form as its fields after the signature; each is an exact
  public path with the events' budget. `response_url` is the one address of a
  payload that is called, held to `https://hooks.slack.com/{actions,commands}/…`.
- **Words** are `modules.pm.chat.slack`, in the workspace's default language. The
  menu entry and the command's own hint are the Slack app's, one text for every
  workspace, in English (`deploy/slack/app-manifest.yml`).
- **A token Slack no longer honours** stops the connection from any of these calls.
- **Changed from Islestone**: the member is resolved by Platform's own
  `resolveMemberContextWithReason` rather than folded into one raw statement (its
  decision 783 counts four before the form opens), so a member's keys are decided
  in one place; the link's last use is written at most once a minute; help answers
  "not connected" from a Slack team nobody connected.
- **A38b put right** (migration `20270210100000`): the Slack workspace's name moves
  to `ChatConnection.workspaceNameEncrypted`. The manifest's columns are matched by
  name, and `nameEncrypted` is also a column of `User` and `VendorContact` that another
  layer seals (`encryption-layers-own-disjoint-columns`). `ChatIdentity` gains an index
  on the person, whom a sign-out everywhere is asked by.

As built (A38d, Slack's two pages; the pages of its 5.4a):
- **Settings, Chat** (`/admin/pm/chat`, `pm_admin.view`; what it reads and does,
  `pm_integrations.manage`): "Connect Slack", each Slack workspace with its state,
  last activity and who linked an account (read when opened, a page at a time),
  "Remove" on a link and "Disconnect", both through the undo toast. One that Slack
  stopped says that connecting again brings it back, and does not count to the five.
- **Linked accounts** (`/pm/inbox/linked-accounts`, `pm_work_items.view`, for
  oneself): what a link lets Slack do, "Link" and "Unlink". The notification
  preferences lead to it where the deployment opened Slack; so do Slack's prompts.
- **Both** say how a round trip to Slack ended (`?slack=`, a closed list), and, while
  Slack is closed, only that it is not available, reading nothing.
- **Changed from Islestone**: its `/account/chat` is a page of the Inbox, where the
  person's own preferences are; a card's "Link" is not the page's primary button.

As built (A38e, a rule's posts to Slack channels; its 5.4b, its owner decisions 710
to 712 and 790 to 797):
- **A channel** (`ChatChannel`, its name encrypted, fifty a workspace) is added where
  it is, `/islestone channel add`, by a linked member who holds
  `pm_integrations.manage`, once Slack says that the app is in it and that it is the
  organisation's own; what Slack does not say counts as shared. It is removed there or
  in Settings, Chat, which lists each with its state and the live rules that name it.
- **"Notify"** takes up to five channels beside its people, or instead of them.
  Whoever saves such a rule holds `pm_integrations.manage`, as for a webhook; the
  execution does not. After the bells each channel gets one `pm-chat-channel-post` job;
  the execution fails when no channel takes one, though people were told (its 790).
- **A post** says the rule's words, then the item's preview (A38c's fields) or a button
  to the page. The job reads the rule, the item and Slack's word on the channel again: a
  rule that no longer names the channel posts nothing, a project's rule only its own
  project's items. It is not stored; its result is the job's and a log line's code.
- **Tries**: a throttle after Slack's `Retry-After` (a minute at most), an outage or a
  lost answer after 5 and 30 seconds, three in all, each a job of its own, so a post
  whose answer was lost may come twice (its 794). Any other answer is final.
- **A channel Slack no longer takes posts for** (the app left, archived, gone, shared
  outside) stops, audited, with one bell `PM_CHAT_CHANNEL_REMOVED` to whoever manages
  integrations. It says why and never names the channel. Adding it again starts it.
- **The rule builder** offers channels, and the two templates that post to one, where
  the deployment opened Slack and the viewer holds the key (`chatChannels`).
- **Changed from Islestone**: the limit is counted under a lock of the workspace, not
  of the connection, so two Slack workspaces cannot pass it together; a rule is refused
  (404) for a channel the workspace does not have; the templates are not offered where
  they could not be saved.
- **Plan checks**: the chat tables are not guarded ones, as in Islestone (its 784 and
  796), and `liveNotices` reads one workspace's rules. Seed rows for them are A41's.

As built (A39a, the importer's framework with CSV on the server; its pages are
A39b, Jira A39c to A39e):
- **Off everywhere** until the deployment sets `PM_IMPORTS=1`, which in production
  also needs `PM_FILE_UPLOAD_STAGING_PATH`. Closed, every import route is a 404 and
  no import job writes. Islestone opens imports outside production when unset.
- **An import** (`WorkImport`) goes mapping, dry run, import, and may be stopped,
  resumed and undone for 30 days; one of a workspace is in progress at a time.
  Under `pm_admin.manage`, a signed-in person's; each chunk asks again whether the
  person may write what it writes, and stops the import where not.
- **The dry run** reads the file once, keeps each row encrypted as a staged copy
  and writes nothing else; the import writes from the copy, a hundred items or
  thirty seconds a transaction, so its counts are the dry run's.
- **`ImportedEntity`** holds each source thing once, by its unique key: a repeated
  chunk writes nothing twice, and an import again leaves the unchanged, updates what
  nobody edited here, keeps what somebody did and restores what an undo deleted
  (part f4 changed the last: it makes them anew).
- **The writes** are the module's own creates and updates, inside the chunk's
  transaction: field sets, plain text without mentions, search vectors, change
  notices and audit entries (`via: import`) hold; no bell, email, automation event
  or calendar push (Islestone's decision 734). One bell tells the starter, and
  whoever resumed it, how it ended.
- **An arrival** is no creation and no completion in the analytics: the transition
  row carries the import's id, and an imported item has no lead time (730).
- **A CSV file** is at most 10 MB, not Islestone's 100: Next.js hands a route behind
  its middleware no more than that of a longer body, and says nothing, so a body
  shorter than its `Content-Length` is refused. A person in the file is stored as a
  hash with the name encrypted; Islestone keeps the folded name.
- **Undo** deletes what nobody changed as one group, restorable for 30 days, and the
  project the import made once it is empty. Search finds an item by its old key.
- **Left out**: `ImportSource`, a source's own history and files, which come with
  Jira; Linear is A40.

As built (A39b, the import's pages for CSV):
- **Admin, Import** lists the workspace's imports and sends a chosen CSV file;
  each import has its own page. Both open under `pm_admin.view`, as the section
  does; running an import, and reading the ones run, is `pm_admin.manage` and a
  person's. While the deployment keeps imports closed the pages say so and read
  nothing.
- **One import's page** runs down its steps: the file as read, the mapping (the
  target project, each column, the file's status, type and priority values, the
  defaults), the people the file names, what the import will do, and what it did.
  Every button is the import's `viewer`, answered by the server, and is sent on
  the version read. The one act that moves the import on is the page's primary.
- **A status or a type of the file starts as the one of the same name**, whatever
  its case, until a mapping is saved; the person may choose another, or none.
  Islestone starts them all empty, so a file's "Done" became the team's default
  state unless each was chosen.
- **An address suggests a member** and is no match until a person saves it. "Undo
  import" asks for the project's key prefix, typed.
- An import a job works on is read again every five seconds while its page is
  open; it sends no change notice. A code the page has no sentence for is shown as
  it is; `tests/unit/pm/import-codes.test.ts` keeps the two lists equal.
- **Left out**: Jira's connected sites and its mapping (built since, in A39e).

As built (A39c, the reader of Jira Cloud; nothing calls it yet):
- **One way out**: `pm-import/provider-http.ts` sends every request through
  Platform's `safeFetch`, to a `<name>.atlassian.net` site, Atlassian's gateway
  under a cloud id, or its media origin as the one redirect of an attachment, which
  carries no credential. A guard holds it. Platform's errors name an address, so
  they are given its origin alone.
- **The reader** (`pm-import/jira.ts`) takes a site's account, its projects, a
  project's catalogue, the issues by search, comments, change histories and an
  attachment's bytes, each bounded and parsed by its own schema.
- **Jira's text** becomes item text node by node (`adf.ts`); what item text has no
  node for becomes its words, a mention becomes a name, and a link stays one only on
  an absolute web or mail address. The module's sanitiser accepts all it makes.
- **Left out** (A39d, on the server): the connected sites and their encrypted
  tokens (`ImportSource`), an item's history from its source (`ImportedChange`), the
  plan and the run of a Jira import, its attachments through A31's upload path, and
  its switch. The shapes were never read against a real site.

As built (A39d, Jira Cloud on the server; its pages are A39e):
- **Off everywhere** until the deployment sets `PM_IMPORT_JIRA=1` beside
  `PM_IMPORTS=1`; in production it also needs `PM_FILES=1`, for a store and a
  malware check. Listing and removing a connected site ask for the imports' switch
  alone, so a stored token can always be removed.
- **A connected site** (`ImportSource`) keeps an Atlassian account's email and API
  token, encrypted under the workspace's key; an answer shows the token's last four
  characters. The token is checked at Jira before it is stored, and destroyed when
  the site is removed, when the member who gave it leaves, or after 30 days unused
  (`pm-import-source-expiry`, nightly, whatever the switch says).
- **An import** is of one project, or of what a JQL filter finds in it, through
  A39a's chain: the dry run reads the project a page at a time into the staged copy
  and plans items, comments, cycles of the sprints still ahead, milestones of the
  versions, relations and attachments; the import writes the same counts. A 429 makes
  it wait as long as Jira asked. A new dry run reads Jira again only when asked to.
- **An item's history** in Jira becomes `ImportedChange`: encrypted, written once,
  shown and never replayed (`GET work-items/[id]/imported-changes`).
- **An attachment** goes through A31's upload path: the workspace's limits, the
  staging directory, the malware check; nobody opens it before. No watcher hears of
  it (Islestone's decision 734); a file the check holds rings who ran the import.
- **Besides `pm_admin.manage`** and the items' keys, a Jira import asks for the
  cycles' and the projects' keys, since it makes cycles and milestones.
- **Beside Islestone's**: a cycle or milestone deleted here since is made again by
  the next import instead of stopping it; a changelog entry without a new value is
  read as none; the pieces both sources share are `import-chain.ts`.
- **Left out**: the pages (built since, in A39e) and Linear (built since, in A40). Never run
  against a real Jira site.

As built (A39e, Jira's pages, in both languages; A39 is complete with it):
- **Admin, Import** lists the connected Jira sites above the imports: a token by its
  last four characters, who connected the site and when it was last used. "Connect
  Jira" asks for the site, the account's email and an API token, and keeps the
  dialog open with the server's reason when Jira refuses them. A site whose token
  Jira refused offers "Connect again" in place of "Import from Jira"; removing one
  goes through the undo toast.
- **While only Jira's switch is closed** a site still connected is listed for its
  removal alone, and nothing is shown once there is none.
- **"Import from Jira"** takes one of the site's projects, asked of Jira when the
  dialog opens, and an optional JQL filter, then opens the import's page.
- **A Jira import's page** is A39b's, with the site, project and filter in place of
  the file; the mapping of statuses, types, priorities and link types, where "Fill
  in suggestions" adds only what nobody chose; what the check found beyond the
  counts; "Read Jira again"; and "Import again" from the same site and project,
  until the site is removed. Its sentences speak of issues, not of rows.
- **An item's Activity** shows what its import's source recorded, under "From the
  import", a page of 100 at a time.
- The sites, the mapping and the imported history load apart from their pages. An
  import's page stands on `EntityDetailLayout`, as every record's page does.
- **Left out**: Linear (built since, in A40), and Islestone's own message for a part of the page that
  fails to load, which the app's error page covers.

As built (A40a, Linear on the server; its pages are A40b):
- **Off everywhere** until the deployment sets `PM_IMPORT_LINEAR=1` beside
  `PM_IMPORTS=1`; in production it also needs `PM_FILES=1`, as Jira does. The two
  sources' switches are apart: either may be open alone.
- **A connected workspace** is an `ImportSource` of kind `LINEAR`: a personal API key,
  encrypted, checked at Linear before it is stored, and destroyed by the same three
  events as a Jira token. The key's last four characters are all an answer shows.
- **An import** is of one Linear team into one project (Islestone's decision 727):
  states by their type; cycles that end today or later; a Linear project becomes a
  milestone, and its own milestones become labels; a grouped label reads "Group:
  label"; sub-issues keep their parent; priorities and estimates come across. The
  history becomes `ImportedChange`, and an issue's earlier identifiers are one entry
  of it. Initiatives, reactions, links to other systems and trashed issues are
  counted as not imported.
- **Markdown** is read by `src/lib/pm/import/markdown.ts`, written here (737): it
  builds the item text's own nodes, so no HTML of the source's is ever parsed. A file
  a text names at `uploads.linear.app` becomes an attachment, sized during the dry run
  and downloaded by the import, through A31's upload path.
- **The reader** (`providers/pm-import/linear.ts`) sends queries written by hand to
  `api.linear.app/graphql` and to nothing else but the files' host, follows no
  redirect, waits as long as a 429 asks, and reads an answer that carries both data
  and errors as a failure. Linear's published documentation (`graphql`, `pagination`,
  `rate-limiting`, `file-storage-authentication`) and its published schema were read
  on 2026-12-22; every query was checked against that schema.
- **What both sources share** moved out of the Jira files, whose behaviour and tests
  are unchanged: `import-issue-plan.ts`, `import-issue-run.ts`, `import-text.ts` and
  the source's checks in `import-source.ts`. A source is an `IssueSource`: its words,
  its page reader and its download.
- **Beside the decisions**: Linear's "duplicate" becomes "relates", as Jira's does
  (837); "similar", which Linear suggests by itself, is left out unless chosen; of an
  issue with more than 1,000 comments the newest are kept.
- **Left out**: the pages (built since, in A40b). Never run against a real Linear
  workspace: the tests answer from a workspace written for them.

As built (A40b, Linear's pages, in both languages; A40 is complete with it):
- **Admin, Import** lists the connected Linear workspaces in a card of their own under
  the Jira sites, with the same rules: the key by its last four characters, "Connect
  again" once Linear refused it, removal through the undo toast, and removal alone
  while Linear's switch is closed. "Connect Linear" asks for the API key and an
  optional name.
- **"Import from Linear"** takes one of the workspace's teams, asked of Linear when the
  dialog opens, then opens the import's page.
- **A Linear import's page** is the Jira import's, in Linear's words: the workspace and
  team, the statuses with their type, the four relation types, the type every issue
  takes (Linear has none of its own), what the check counts and leaves, "Read Linear
  again", and "Import again" from the same team. Linear's priorities are the module's
  own, so nothing maps them.
- **What the two sources share** is one component each: `ImportSources.tsx` for the
  sources, `TrackerMapping.tsx` for the mapping. Jira's sentences and element ids are
  what they were.
- **An item's Activity** says "In Linear", and only that a field changed where Linear
  keeps no values, as of a description.

As built (A41a, the seed's growing data and the plan checks over it; the latency
run is A41b, Redis and memory A41c):
- **The scale seed holds what grows by use**: review rounds, their steps and
  reviewers; watchers; goals and initiatives; 200 automation rules with ten
  executions an item (300,000 at most); ten webhooks with three deliveries an item
  (100,000 at most) and their attempts; intake forms and requests; page versions;
  26 weeks of timesheets a writer; the module's notices in Platform's
  `Notification`. Each part verifies itself on every run, as the others do.
- **26 more plan checks**, 140 in all, and the four tables that grow by themselves
  (`PmAutomationExecution`, `WebhookDelivery`, `PageVersion`, `Notification`) are
  guarded against a sequential scan. A check that deletes runs in a transaction
  that is rolled back. The new budgets were measured at 10k; at 100k they are
  estimates until the first run there.
- **A status in an index does not help as one would think**, twice over. Equality on
  an enum is not LEAKPROOF, so under row-level security an index that names
  `status` second is never searched on it. And Prisma sends an enum as
  `CAST($1::text AS …)`, which PostgreSQL does not fold while planning, so a
  partial index `WHERE "status" = '…'` is never used by a Prisma query either. The
  webhooks' sweep, the lapsed leases, the count before every send and the
  automations' watchdog are therefore raw statements with the status as a literal;
  two partial indexes were added for the watchdog (migration `20270212100000`). At
  10k the sweep went from 17,144 pages to 6, the watchdog from 12,302 to 35.
- **A list no longer counts reviews with Prisma's `_count`**, which joined an
  aggregate over the workspace's whole step and reviewer tables to every page of
  every list: a page read about 680 pages more at 10k, growing with the workspace.
  It reads the rows of its own rounds now, about 160 to 260.
- **Five checks are over Islestone's budgets** with reviews in the seed ("To review",
  a project's list by updated and by created, the refs, the paperclip counts).
  Their budgets are unchanged: `overBudget` in
  `tests/pm-perf/plan-checked-queries.ts` says why and holds each to a figure
  measured, until the owner decides.
- **Left as they are, reported**: the Inbox and the notices' purge walk all of a
  person's or a workspace's notices (`Notification` is Platform's table), and the
  executions' log filtered on a status no execution has walks the whole log.

As built (A41b, the latency run):
- **`npm run perf:pm-latency -- --base-url … --shape 10k`** (`scripts/pm-perf/`, from
  Islestone's `scripts/perf/`): 36 scenarios a person waits for, from a list's first
  page to a write another open tab hears of, against a built app over the scale seed.
  It signs in with a password as the heavy workspace's owner, the one seeded account
  that has one. Warm-up 20, then 200 samples each; p50 and p95 against
  `scripts/pm-perf/budgets.json` with 25 % tolerance and one re-run of a miss. A
  scenario that measured nothing fails the run whatever its time.
- **Nightly, as the second job of `pm-perf.yml`** ("PM latency"): it seeds, builds,
  serves and measures with `--enforce`, with read permission alone.
- **Budgets are Islestone's where it had the scenario.** The module's own (a month of
  the calendar, a page, the Inbox and its count, the execution log, a webhook's
  deliveries, the request queue) are 80 ms and 200 ms at 10k, about twice and four
  times what was measured; their 100k figures are estimates.
- **Measured** 2026-12-22 at 10k on the development machine, 50 samples each: all 36
  within. The nearest to their budgets are the board with every column (p50 296 ms of
  250, inside the tolerance), My work (293 of 300) and one item (37 of 50). A change
  of 80 items' state takes 580 ms.

As built (A41c, what Redis, live streams, presence and pages cost; A41 is complete
with it): `npm run perf:pm-memory -- --shape 10k` (`scripts/pm-perf/memory.ts`)
measures it through the code the app and the collaboration server run, with the
browsers in a process of their own. Measured 2026-12-22, Node 22, heap and buffers
after a collection:

| What | Each | At its cap |
|---|---|---|
| Redis: a waiting job that names one record | 792 bytes | no cap of its own; 256 MB hold about 330,000 |
| Redis: a Slack event remembered for 2 hours; a sign-in state claimed for 10 minutes | 72; 104 bytes | they expire |
| Redis: the notice subscription | about 25 KB a process | one in each app and collaboration process, whatever the workspaces and tabs |
| App: a tab's live stream | 15 KiB | 500 a workspace, 7.5 MiB; 2,000 a process, about 30 MiB of its 768 MB heap |
| Collaboration: a tab alone on an item | 21 to 24 KiB | 600 documents a workspace, 14 MiB of a 480 MB heap |
| Collaboration: a tab on an item 20 people have open | 10 to 11 KiB | the same 600, 6 MiB |
| Collaboration: a tab alone on an empty page | 17 KiB | the same 600, 10 MiB |
| Collaboration: a page's text once loaded | 13 times its stored state | 4 MiB stored, about 51 MiB |

- **Redis holds nothing for an open tab.** Notices are published and never stored,
  and presence lives in the collaboration server. One notice to 500 streams takes
  0.1 ms of the app process.
- **A stream's figure leaves out Next.js's own share of an open request**, which is
  not measured.
- **The caps stay.** What they do not bound is the text of all open pages together:
  nine pages at the 4 MiB cap would fill the collaboration server's heap. Reported.
- **600 tabs that open at once are partly told to try again**: each document is
  authorised against the database, and the wait for one of the pool's 25
  connections passed five seconds. In waves of twenty all opened. It matters when
  the collaboration server restarts under many tabs.

As built (A41d, the reads A41a reported; plan checks, buffers a read):

| Read | Budget at 10k | Before | After | At 100k, of its budget |
|---|---|---|---|---|
| A project's list, by updated | 500 | 514 | 436 | 484 of 500 |
| A project's list, by created | 500 | 549 | 436 | 484 of 500 |
| The paperclip counts of a page | 600 | 642 | 508 | 621 of 900 |
| Refs, 100 ids | 420 | 659 | 562 | 558 of 450 |
| My work, "To review" (79 waiting; 958 at 100k) | 200 | 3,437 | 1,084 | 8,242 of 16,000 |
| The execution log, a status nothing has | none of its own | 5,403 | 97 | |

- **A list reads the review mark, not the reviews.** `ReviewRepository.glanceOf` takes
  the two newest rounds of a page's items, and looks at a step and its reviewers only
  where the newest round is open, at a step count only where it is planned. The rows
  of a list no longer carry rounds, steps and reviewers as Prisma relations.
- **An item's rounds are found by a hash index**, the module's first. PostgreSQL 16
  walks a b-tree from its root for every id of an array, so a list of 51 items paid
  154 pages at 100k to learn that seven have a review. The hash index is a page an
  item, at both sizes. The planner answers `= ANY` with a b-tree or the whole table
  instead, so the ids are joined one by one.
- **"To review" and the reviewer filter ask for the items first**
  (`ReviewRepository.itemIdsAsking`), then list them by id. Above 2,000 items the
  list keeps the filter it had, which gives the same answer.
- **No index names a status where row-level security keeps it from being searched
  on.** Migration `20270214100000` drops four such indexes. Two gave way to partial
  ones (`WorkItemReviewStep_open`, `PmAutomationExecution_not_succeeded`), the rounds'
  to the hash index, and `WebhookDelivery`'s to nothing. That nothing read the
  executions' and the webhooks' was measured: with both recreated, no plan of all the
  checks names either. A fifth, a reviewer's, now holds `outcome` too.
- **The execution log filtered by a status** reads the ids from the partial index,
  then the rows. "Succeeded" still walks the log, newest first, where most rows are.
- **Two reads stay over, and a query cannot mend them.** 100 items probed by key are
  400 of the refs' 420. "To review" had its budget measured on empty review tables:
  its 79 items are 317 buffers, the page's labels 125, and the open rounds it shows
  408. Only a mark kept on the item itself would take those away, or other budgets.
  That is the owner's to decide; `overBudget` holds both to what was measured.
- **"Try again" (A41c) needs nobody.** A page refused so asks again every five seconds
  with a new token and the same document, so nothing typed is lost; it is shown as
  last stored after four. An item's presence does the same. A dropped connection comes
  back after 1 second, doubling to 30, without a limit (Hocuspocus's provider). Only a
  refusal for want of access ends it. The five seconds have no jitter, but each wave
  is served in part, so the rest shrinks. Nothing was changed.
- **The Inbox and the notices' purge read `Notification`, which is Platform's, so no
  index was added.** Measured at 10k:
  `(tenantId, userId, createdAt DESC, id DESC)` in place of `(tenantId, userId)` takes
  the Inbox's page and count from 1,269 to 265 and the digest's unread from 923 to
  230; a new notice then writes 1,353 bytes of WAL where it wrote 1,192 (13 % more).
  Two partial indexes, on `archivedAt` and on the `readAt` of those not archived,
  take what the purge reads to find a page from 3,521 to 348. A new notice touches
  neither; marking one read writes about 10 % more.

As built (A41e, the plan checks at 100k, run whole for the first time, 2026-12-23):
- **148 of 151 hold.** Three of them named an index the planner leaves for another at
  that size (the timeline's context, the review reminders, the notices' purge), and
  accept that one too now.
- **The 100k budgets that A41a and the checklists estimated are measured now**, by the
  rule of the 10k ones: one and a half times what the read touched, never less than at
  10k, and only downwards. Seventeen went down, the most the page versions to thin
  (13,000 to 1,300) and the review reminders (130,000 to 26,000).
- **Three are over at 100k and stay red there**, their budgets as they were: the
  checklist records' list (843 of 700), the goals' own items (138 of an estimated 120)
  and the names an index rebuild reads (7,031 of 6,000). The first and the last probe
  their ids one by one, as PostgreSQL 16 does and 17 does not. The nightly run is
  at 10k, where the three hold; a run at 100k is started by hand (`pm-perf.yml`, shape).
- **The 100k seed is 7 GB**, which the test database's memory disk cannot hold beside
  others: give its database a tablespace on disk.

As built (H, the hardening gate: Islestone's Hardening H1 to H5, read for this module;
performance is A41's):

Each item was taken to the test that proves it here, and the test was read. **New** marks
what this part wrote. P is the platform's own proof, which the module's routes and pages
pass through like any other.

| Gate | Item | Where it is proven |
|---|---|---|
| H1 | No read or write crosses workspaces, on every table, as the database role | **New** `pm-two-workspaces`: the 105 tables of schema `pm`, taken from the catalogue, as `app_user`; read, change, delete, insert, hand over, no workspace bound, no module. Beside it the areas' own isolation tests and `rls-coverage` (P) |
| H1 | Lockout, revocation that signs out, an invitation burnt on a mismatch | P: `auth-brute-force`, `invite-redemption` (its case 2). **New** `session-revocation-signs-out`, through the real session route: the platform's own revocation tests compared numbers and never asked it. In the module: **new** `pm-access-loss`, `pm-page-collaboration` |
| H1 | Another workspace's slug refused | **New** `pm-permission-matrix`: a person outside the workspace gets one same refusal on every route |
| H1 | DAST nightly and blocking; dependency audit and container scan blocking | P: `dast-workflow-pinning`, `security-gate-strictness`. The module's pages are scanned since HM, below; its data routes are not (a spider follows links) |
| H1 | First-load budget per route; no server variables in the client | P: `bundle-size-budget` measures every route (the module's are in `tenant-default`), `client-reachable-modules-import-no-server-env` |
| H1 | axe on the shell and the primitives | P: `tests/e2e/a11y.spec.ts` and the primitives' rendered tests. The module's pages: axe in their rendered tests |
| H1 | A restore performed and written down | P: the monthly `Restore drill` workflow (`docs/deployment.md`). Schema `pm` is in the same dump |
| H2 | List, board, search and timeline speed at size | A41 |
| H2 | Reordering, key allocation and bulk updates under parallel writers | **New** `pm-work-item-concurrency`. The rest came with their areas: page tree, goals, timeline, time entries, checklists, files |
| H2 | Every role against every route | **New** `pm-permission-matrix`: 439 route methods, a table judged by hand, eight people, a workspace without the module, a key limited to a project. A guest holds nothing until Islestone 8.4 (decisions 204, 820); the suite fails when that changes |
| H2 | A required field refused to a caller that skips the form | `pm-field-sets` (every field, on every path that writes it), `pm-api-idempotency` (through the public API) |
| H2 | An earlier review round never rewritten | `pm-review-history` (random sequences; each ended round compared as it ended) |
| H2 | Drag and drop by keyboard, spoken | `pm-work-item-board` (each step, and focus after), `pm-calendar`, the timeline's schedule table, in jsdom. **New** `tests/e2e/pm-board-accessibility.spec.ts`: the board in a browser (HN) |
| H2 | Public forms and email intake fuzzed: injection, size, floods | `intake-public-fuzz`, `intake-email-fuzz`, `intake-email-sender-fuzz`; at the routes `pm-intake-public`, `pm-intake-email` |
| H2 | Browser tests in isolated workspaces | P: `e2e-isolation`. **New** `pm-workspace.ts`: a workspace of its own for each mutating flow of the module (HN) |
| H3 | Scheduler: cycles, input order, time zones and clock changes | `schedule-properties`, `timeline-properties`, `schedule-timezones` (each zone in its own process) |
| H3 | An 85 % forecast holds about 85 % of the time | `forecast/backtest`; its bound was wide (over 65 % on one history). **New** in it: over forty histories and 1,509 forecasts, 88 % held (95 % dates: 95 %, even-chance dates: 60 %, for a date met on the day holds) |
| H3 | One seed, one forecast; a short history is never a date | `forecast/simulate`, `forecast/timezones` |
| H3 | A 5,000-item timeline in budget | A41 |
| H3 | Calendar sync: revoked tokens, duplicates, deleted events | `pm-calendar-sync`, `pm-calendar-read-back` |
| H4 | Who loses access is cut off | **New** `pm-access-loss`: real acts, through the notices, to an open page, canvas, room and live connection, each closed or made read-only within 8 seconds. Removed, deactivated, role or module role narrowed, signed out, page deleted with its sub-pages or moved, project archived or deleted, item deleted. Without a notice (Redis away): collaboration ends within the token's minute (`pm-collab-server`), the live connection within its minute's re-check, and at 15 minutes for a session signed out |
| H4 | Size caps; connection and message limits | `pm-collab-server` (message, page, per person, per workspace, upgrades an address), `pm-canvas-collab` |
| H4 | Collaborative content sanitised before an export or an email | `page-projection`, `canvas/projection`, `page-markdown`, `comment-email-lib`; a forged update end to end in `pm-collab-server` and `pm-canvas-collab`. **New** in `pm-canvas-collab` and `pm-page-print`: a stored document that no store path wrote reaches the download, a version's Markdown, the print and the pack with nothing in it that runs |
| H4 | Two people saving a canvas | `pm-canvas-collab` (interleaved, offline and back, a server's write under a live editor). **New** in it: both change one shape, one removes what the other moves, binds or wires, on a whiteboard and an electrical design |
| H4 | Uploads: spoofing, size, malware, links that end | `pm-files` (type by the bytes, a program refused, EICAR quarantined, limits), `pm-attachments` (a link of 301 seconds, another person's, another file's: 403) |
| H4 | The canvas library pinned | `tldraw-pinned` (3.15.6 exactly) |
| H5 | Every outbound request through the safe fetch; private addresses and rebinding refused | **New** `pm-network-egress` over the module's files; `webhook-safety`, `webhook-safety-dispatcher-egress` (P). See the fault below |
| H5 | Receivers refuse bad signatures and replays | `pm-intake-email` and `pm-chat` (bad, missing, old and early signatures; the same event twice does one thing) |
| H5 | Importers: 50,000 items, an interrupted run, a second run, counts as the check said | `pm-import-csv`, **now** at any size by `IMPORT_CSV_ROWS`. Run once at 50,000 rows (CSV, one project, 22 December 2026, on a shared 16 GB machine), 11 of 11 passed: the check took 54 seconds; the run was stopped after two chunks, resumed, given an old chunk again and met by a closed switch, then finished in 26 minutes (about 32 rows a second); 49,500 items, 500 refused rows and 2,000 comments, as the check said; the same file again wrote nothing (2 minutes 24 seconds, its check included). The chunks ran in the test's own process, not in a worker that is killed. The daily run stays at 600 rows. Jira and Linear prove the same at their fixtures' size (`pm-import-jira`, `pm-import-linear`) |
| H5 | Automation: loop, flood, a failing action, budgets | `pm-automation-engine` (the same rule twice in a cascade, depth, the hour's limits, ten failures) |
| H5 | Tokens encrypted, revoked on disconnect | `pm-calendar-sync`, `pm-chat` (Slack asked first), `pm-import-sources`. A calendar's token is destroyed and not revoked at Google, by Islestone's decision 236: revoking would end the person's sign-in with Google too |
| H5 | The public API's contract; limits keyed on the verified key | `pm-api-v1`, `api-v1-routes`, `api-v1-door` (each key by itself, whatever its address), `pm-api-idempotency` |

**A fault found and mended:** the platform's outbound guard judged an address by its
spelling. An IPv6 address carrying a private IPv4 one (`[::ffff:169.254.169.254]`,
`[64:ff9b::a9fe:a9fe]`) passed, and a NAME beginning with "fc" or "fd" was refused. It now
reads the address and compares ranges (`webhook-safety.ts`, for every caller).

**Accessibility, the last walk's leftovers:**
- A control's name now holds the label it shows, said first: "Move up: Backlog", where it
  was "Move Backlog up". Some forty messages, in both languages, held by
  `pm-label-in-name.test.ts` over every labelled control of the module. A workload cell
  reads "34h of 40h", in its name too.
- A calendar's chips, markers and "+2 more", and a page's title in the tree, are 24 px high.
- The dashboard's Counts already scrolls by keyboard (A23d; the walk ran on an older build).
- A calendar day is named "8 December 2026: 3 items due". The chips inside are controls of
  their own, so axe's name rule, off by default, still lists the day; its visible label is
  the number, which the name holds.
- **Platform's, mended since:** a table's row on a phone was a button that held a checkbox
  (`DataTable`'s cards: a cycle's items); it holds the button that opens it beside the others
  now (#6732). There was no "skip to content" link (there since 8.5). The links such a card
  held are mended (HP, below), and the account menu's name begins with its initials (#6690).
- **Packages':** the opacity slider without a name (tldraw). The chart's rows (SVAR) are
  mended by a patch: `aria-expanded` stood outside a tree grid and the numbers began at 0.
  The schedule table beside each chart is still the better way for a screen reader.

**Open, for a person or a later part:**
1. The screen-reader pass below. Nobody has run it, here or in Islestone.
2. The scans are closed by HM and the browser flows by HN, below.
3. The 50,000-row import at night: Islestone has a scheduled job for it, this repository
   none. By hand: `IMPORT_CSV_ROWS=50000 npx jest --selectProjects node --maxWorkers=1
   tests/integration/pm-import-csv.test.ts -t 'one large file'`.

**The screen-reader pass** (about two hours a reader). Readers: NVDA with Chrome and with
Firefox on Windows, VoiceOver with Safari on macOS; one of them also in Bulgarian. Workspace:
a project with 60 items in Todo and a few in the other states, two assignees, one type whose
review must finish before Done, one milestone, one text page, one canvas, one dashboard.
Write down what is spoken word for word (NVDA: Tools, Speech Viewer; VoiceOver: the caption
panel). A difference from "listen for" is an issue.

| # | Page | Do | Listen for |
|---|---|---|---|
| 1 | Any, `/pm` | The list of landmarks, then of headings | One main region; one heading of level 1; the module's navigation named |
| 2 | Project, Board | Tab to a card | Its key and title, "button", then the instructions |
| 3 | Board | Space, Down, Right, Space | "Picked up WEB-1. Todo, position 1 of N."; "Moving WEB-1. …" with each arrow; "Dropped WEB-1 in In progress at position 1."; focus still on the card |
| 4 | Board | Space, Right, Escape | "Move cancelled. WEB-1 is back where it was." |
| 5 | Board | Drop the item under review into Done | The drop, then the refusal in full; the card back in its column, focused |
| 6 | Board | "Load more" at the end of Todo; then "Move WEB-1 to another column" | Focus on the first new card; the menu and its options; the drop |
| 7 | Project, Calendar | Arrows through the days; Enter; "Move to date" in the panel | "8 December 2026: 3 items due"; the panel's heading "Due 8 December 2026"; the dialog's title, then the new date |
| 8 | Project, Timeline | "Show as", Table; "Change dates" of a row | The chart's description names the table; each cell with its column; which items move later |
| 9 | An item | Change the state; send for review; add a comment naming a person | The new state; each step with its reviewers; the list of people, and the name under the arrow |
| 10 | A text page | "/" on an empty line, arrows, Enter; then have a second person type | "Insert" and each block's name; nothing spoken for the other person's typing |
| 11 | A canvas | Tab into it; select a shape that is a work item; then the print view | The tools by name; "Open WEB-1"; in the print view every shape's text, in order |
| 12 | Workload | Arrows over the cells; Enter | "Ada, week of 30 Nov 2026, allocated: 46h of 32h, over by 14h"; the sheet's title and its items |
| 13 | A dashboard | Tab through the widgets; arrows in Counts | Each widget's title once; Counts scrolls; each chart's one sentence |
| 14 | Admin, Import | Send a file with mistakes; run the check | The error at its field; the counts; the import's progress without repeating every second |
| 15 | A public form, signed out | Leave a required answer empty; send | The question's name with "required"; focus on the first mistake; the thanks after sending |

As built (HM, the module in the security scans; it closes the first half of open item 2):

No module was in the scans or in the browser suite before: CRM and ERP are granted to no
seeded workspace. The seed now has one that holds PM (`prisma/pm-workspace-seed.ts`):

- **An organization of its own**, `acme-pm`, and not a grant to `acme-org`: PM is not combined
  with CRM or ERP then (836), so that grant would have kept both out of the seed, and every scan
  and spec over `acme-corp` stays as it was. It is in EXPLICIT mode, as the module is sold
  alone, so its workspace `acme-projects` reaches the Platform's pages and PM, and a scan
  spends its minutes there. Owner `pm-owner@acme.com`, reader `pm-reader@acme.com`, and one
  record of each kind that has a page, made through the usecases: a page nothing links to is
  a page a spider never finds.
- **The release flag names it** (`MODULE_PREVIEW_PM_TENANTS`) in both scan workflows, the E2E
  job and `.env.e2e.example`. The seed asks it too, since its records pass the module's gate:
  a run without it (a load test) makes the workspace without records.
- **The nightly baseline** has two more roles, `pm-owner` and `pm-reader` (the widest and the
  narrowest; a member's pages are among the owner's). **The weekly full scan** has a second
  job, `pm-owner`, with an hour of its own. Each starts at `/t/acme-projects/pm`: from `/` a
  record lies past the spider's depth of five.
- **It cannot pass over a workspace that lost the module**: the login step fails unless that
  page answers 200, and `pm-seeded-workspace` asks the same on every pull request, with the
  flag read from the workflow files; it takes the flag and the grant away in turn.
- `.zap/rules.tsv` has no new rule: nothing of the module has been scanned yet, and a rule
  needs a finding. **Read the first night for:** the two new jobs reaching "Log in" (200) and
  the `/pm/` addresses in the ZAP log and `report_json.json`. A spider reads links in the
  HTML as served, and the item list and the board fill after the page loads, so the rail's
  pages, `SITE` and its pages should be there, and an item or a dashboard may not be. If one
  is missing, name it to ZAP by a hook (`--hook`, `zap_started`, `zap.urlopen` for each
  address); that leaves the script's newer engine for its older one, so not before a night
  has been read. Then any alert on them that the same rule does not raise on the
  other roles (the canvas and the editor bring styles, workers and `blob:` addresses of their
  own); 10099 and 10027 matching the module's own copy, as they did the members page's. For the
  first Sunday: whether the second job ends within its 60 minutes.
- Left out: the scans open none of the module's switches (public forms, intake by email,
  files, imports, chat), so the public form pages are not scanned yet.

As built (HN, the module in the browser suite):

- **A workspace that holds PM, for one test**: `pmWorkspace` and `pmPage`
  (`tests/e2e/pm-workspace.ts`). `isolatedTenant` cannot give one, for a module is granted to an
  organization. As the audit firm's specs do, the seed's PM owner opens a workspace under
  `acme-pm` and signs in afresh. The release flag takes exact names, so there are sixteen
  (`pm-e2e-01` to `-16`, in `.env.e2e.example`); a test takes the first free one. Four tests
  use one each and CI retries twice, so twelve can be needed; with a sixth test, raise the
  number in both files (`pm-seeded-workspace` holds them equal).
- **The teardown clears the module's tables** of such a workspace, by the `pm` schema's
  catalogue, and leaves the owner, who is the seed's.
- **`pm-board-accessibility.spec.ts`**, Islestone's, three tests: moves by keyboard with axe
  and the accessibility tree at each step, a drop into a virtualised column, visible focus.
- **`pm-core-flow.spec.ts`**, one test: create a project and an item, move it on the board,
  comment, find it in the list; each step read back after a reload or from the server.
- **`a11y.spec.ts`** has six more surfaces, over `acme-projects`: My Work, a project's list,
  board and timeline, a page, a dashboard.
- **Nothing is left out of the module's axe scans.** The chrome's account button was, until
  its name began with the initials it shows (WCAG 2.5.3, #6690).
- **The suite's time**: about three minutes more of one worker (a board test 20 to 35 s, the
  core flow 19 s, a surface 5 to 6 s, here), so about one and a half with CI's two.
- **What ran**: all of it, on 23 December 2026, on a production build of this branch behind
  the same HTTPS proxy. The first run on such a build found three things. The chart's rows
  told a screen reader wrong numbers and states (a patch of SVAR's grid). The Platform's
  messages were under 4.5:1 in the light theme (`AppToaster` gives them the status colours).
  And the page's test looked at the phone's hidden breadcrumb, not at the heading.
- **Found and mended:** a card dropped after the last one loaded could leave the board. The
  board asks for the column's next page as it drops; when the move answered before that page
  did, SWR dropped the page (a change overlapped its read) and the column stayed one card
  short: two of seven runs of the virtualised test. A list now asks again for a page that was
  dropped so (`use-work-item-list.ts`, `pm-work-item-list-paging`). Islestone has the same code.

As built (HP, the module in the nightly phone audit, 2026-12-24):

`npm run mobile:audit` ([docs/mobile-audit.md](../mobile-audit.md)) resolves every page of the
product from the seed. It could open none of the module's 73, so its night was red on them
from the day they merged (#6295).

- **It opens them now, in `acme-projects` and `acme-pm`, as their owner.** The workflow names
  the workspace in `MODULE_PREVIEW_PM_TENANTS` and opens two switches, public forms and
  imports. What the seed lacks the setup makes through the module's own API: two request
  forms, a request, a checklist record, a webhook that is off (to a name that never
  resolves) and an import. `pm-seeded-workspace` holds the names and the flags equal.
- **A page that is not the module's is not measured as one.** A 404, or a redirect out of the
  page's own address, is listed as not captured.
- **A workspace's own words are data**: its states, types, checklist sections and checks, and
  widget titles, on the module's pages only. "In progress" elsewhere is still a leak.
- **What the first run found, all mended:** 19 pages with a link under 24 px (names in lists and
  cards, and links on a line of their own: they are the Platform's `TableTitleCell`,
  `TextLink` and `TextButton` now, with a 44 px target on a touch screen and the look the other
  modules have); a goal's picker past the edge of the screen (`Combobox` cuts a long choice
  inside its button, for every module); six to eight buttons on three or four lines (`RowActions` and
  a page's actions keep two or three and put the rest behind "⋯"); the notification choices,
  a table of 408 px (on a phone each kind is a line with its two choices under it); the time tabs on
  three lines at 360 px.
- **Two were the audit's own:** a public form's trap field, read as clipped (it is
  `aria-hidden` now, so a screen reader does not meet it either), and a chart's figures in a
  box only a screen reader reaches, counted as a wide table.
- **Left:** targets between 24 and 44 px on about 20 pages (tab strips, date fields), an
  advisory count, as on the Platform's pages; only a rise of it fails a night. 8.5 mends most of them.

Decision 816 keeps this order. The internal preview can start
after A4 (work core, views, settings); each later area widens it.

### Islestone's remaining phases inside the module

What this repository already holds for each, from the research:

| Phase | Coverage here | How the module uses it |
|---|---|---|
| 5.4c Microsoft Teams | Medium–high (this map's estimate; not in the research summary) | Islestone's decision 702 made Teams a port of this repository's Microsoft Agent 365 integration (`src/app-layer/integrations/providers/microsoft-agent-365/`), deferred in its issue #223. Inside this repository it is reuse rather than a port: the module adds its tools and previews to the existing integration after A38. |
| 5.5b Jira | — | Finished in Islestone (decision 801), ported in A39 |
| 5.5c Linear | — | Built in A40 (A40a, A40b) on the ported framework |
| 6.1 Engine | High | Not ported: the module runs on this repository's engine (Tool Runner, static driver, Flue, caps, budgets, kill switch, the AI guard, the decision log). Islestone's 6.1 map (`docs/porting/maps/6.1.md`) and its renames (`AgentRun`, `Agent`) are superseded. |
| 6.2 MCP and proposals | Medium–high | The MCP server, funnel and proposal queue are this repository's. The module declares its tools in `src/lib/modules/pm/agent-tools.ts`. **Built (6.2a, the read tools, 6.2b, proposals, and 6.2c, the rest of an item's fields in one; all below)**, on the seam CRM's `crm_propose_task` opened. A proposed plan is Phase 7's (7.1), a proposed schedule 7.5's. |
| 6.3 Agents as delegates | Low–medium | Islestone's ADR 0003 (an agent works as a delegate of an accountable person; writes through proposals unless a workspace owner raises a rung and the item's assignee started the session) is module design on Platform proposals and rungs. Waiting on an agent session needs a module key into the engine's run table (decision 831). |
| 6.4 Assistant | Medium | This repository's assistant surface, given the module's tools and context. |
| 6.5 Knowledge | Medium | This repository's knowledge store (pgvector, `tei-embed`), with the module's pages and items as sources; its models are GRC's today (decision 831). |
| 6.6 Evaluation | Medium–high | This repository's evaluation records, skills and mount gate. |
| Phase 7 | 10 to 15 % | Built as module features on Phase 6 (plan generation, triage, natural-language views, digests, rescheduling proposals on the scheduling engine, meetings to actions, MCP Apps, drafted answers). |
| 8.1 Billing | Medium | This repository's Stripe billing and `PLAN_LIMITS`; per-module plans are a gap. |
| 8.2 Onboarding | Low | Module work. |
| 8.3 SSO, SCIM, Entra, organizations | High | Already here; nothing to build for the module beyond module roles in group mappings, if wanted. |
| 8.4 Sharing and guests | Low | The module GUEST and a confined inflect role (decision 820), public read-only roadmap links. |
| 8.5 Reach | Low | Module work; Bulgarian is already here. **Built (8.5, on a phone; below).** |
| 8.6 Documentation | High | This repository's help and developer sites; the module's guides under `docs/user/guide/…` and its manifests. **Built (8.6a, the guides, the decision records and `PROVENANCE.md` in the repository; 8.6b, a guide for each page of the module; 8.6c, the guides for moving here; below).** |
| 9 Launch | — | The module's general availability: the release flag removed (a reviewed change to `tenant-modules.ts`, D14). What comes before it: [the launch checklist](../pm/launch-checklist.md) |

As built (6.2a, the read tools; Islestone's ADR 0003 section 4: an agent's authority only
narrows), 2026-12-25:

- **Eight tools** at `/api/mcp`, in agent runs and in the assistant, offered where the
  workspace holds the module: `pm_get_setup` (what the ids mean, and today's date),
  `pm_list_projects`, `pm_list_milestones`, `pm_list_cycles`, `pm_search`,
  `pm_list_work_items`, `pm_get_work_item` (with its sub-items and relations) and
  `pm_list_work_item_comments`. Each is a read the public API or a page makes, in the public
  API's shapes, with text as plain text only. Members carry no address.
- **What an agent sees** is what the person it acts for sees, narrowed by its key's scopes and
  projects and by its own grants, policy card and kill switch.
- **An agent's key may hold `pm:read` and `pm_work_items:read`** and none that writes. A row
  that names one anyway gives it nothing: an agent keeps a scope's `view` keys alone
  (`src/lib/auth/api-key-modules.ts`). The public API refuses an agent's key
  (`AGENT_USES_TOOLS`), because there its grants and its card would judge nothing.
- **A run the worker executes** carries the person's module role, or the key's scopes and
  projects, as the request that started it did (`rebuildRunContext`). It now names its
  workspace's slug too: every module's data gate asks for it, and without it CRM's own tools
  found nothing in such a run. A rule's run still holds no module.
- **Two starting points** in the agent builder: "Project status" and "Overdue work". They
  answer and change nothing.
- **A list's cursor is written in hex for a tool** (`src/lib/pm/tool-cursor.ts`; issue #6805,
  mended after the release). As the lists write it, it mixes upper case, lower case and digits,
  which the guard on the way to a model takes for a secret: every answer with a further page
  stopped the assistant and the run.
- **Not built yet:** pages, dashboards and analytics as tools. No scope of the closed list
  (Islestone's decision 647) reads them, so a new one is the owner's choice.

As built (6.2b, proposals; Islestone's ADR 0003 sections 4 and 8, decision 77), 2026-12-25:

- **Four tools**, each queuing one pending proposal per item in the one review queue and
  writing nothing: `pm_propose_work_item`, `pm_propose_work_item_change` (its title,
  description, type, priority and dates; or its status, on its own), `pm_propose_assignment`
  and `pm_propose_comment`. An agent's key needs `mcp:propose` beside `pm_work_items:read`;
  the person it acts for must hold the write's own key.
- **Refused to the agent, not to its reviewer:** what the write would refuse is asked when the
  proposal is made, through the write's own checks (`src/app-layer/usecases/pm/work-item.ts`):
  a type's required and hidden fields by name (decision 77), an archived project, a status of
  another team, a person who is no member.
- **The review** shows names, and a change as what the item holds beside what is proposed.
  Only a person with a role in the module reads the module's proposals, and approving one
  takes the key the write asks (`pm_work_items.create`, `.edit`, `.assign`, `.comment`).
- **Approving** makes it as the approver, through the same use cases as their own action, and
  every audit entry says `via: agent-proposal` with the proposal's id. An agent's words
  mention nobody. What a proposal made is one row (`PmProposalResult`), so an approval retried
  makes nothing twice.
- **A change that no longer fits** is refused before the approval is recorded, and the
  proposal waits to be rejected: where a value it would replace has changed since
  (`PM_PROPOSAL_STALE`), or the item, project or person is gone. Another field changed
  meanwhile does not matter; a change somebody already made by hand is done.
- **A description** is replaced whole and as plain text, so one that holds formatting, a
  picture or a mention, or more than 20,000 characters, is refused: the agent proposes a
  comment instead.
- **Mended on the way:** CRM's proposal asked its writing key of the agent's own key, which
  never holds one, so only a person's session could propose a CRM task. It asks `crm.view` now.
  And the agent builder saved every version as one that only answers, which withheld from an
  agent's runs the very propose tools it was granted there. A version given one now says it
  proposes; one saved before does when it is saved again.
- **Not built:** a request to the item's assignee rather than the workspace's reviewers; and a canvas
  edit by an agent (decision 397). A stale proposal is made again by the agent, not refreshed
  by its reviewer. The item's Activity shows what was approved as the approver's own act; its
  audit entry names the proposal.

As built (6.2c, the rest of an item's fields in a proposal), 2026-12-29:

- **A change may also name** labels, cycle, milestone, goal, estimate, "waiting on" (a person or a
  firm) and custom fields; a new item, which had the first three, also a goal, an estimate, "waiting
  on" and custom fields. Before, an agent could only write such a wish into a comment.
- **Each field is set by its own write of the module**, whose checks now stand in a function that the
  proposal asks too (`assertLabelsFit`, `assertCycleFits`, `assertMilestoneFits`, `assertGoalFits`,
  `assertEstimateFits`, `assertWaitingOnFits`, `assertCustomFieldFits`): a hidden or required field by
  its name, a cycle or label of another team, a milestone of another project, a number off the
  team's scale, an open review round, a guest's limits.
- **Labels are the whole set**, as the item's page and the public API write them: one write, one
  version, one audit entry, and stale if the set is another by now. Adding and removing would let a
  proposal be approved onto a set nobody was shown.
- **An estimate is read as a person types it** in the team's unit (`5`, `2h 30m`) and stored with the
  unit: a team that estimates otherwise since is refused, never given another number.
- **All of a proposal is made or none of it.** An approval is spent once, so its fields are written
  in one transaction with the item's row held, each with its own audit entry. Every field is asked
  once more before the first is written, because an audit entry is written apart and would stay. A
  status stays a proposal of its own, and a type goes without these fields, because it decides which
  of them the item has. Who watches the item gets a bell for each field, as when a person sets them.
- **What the reviewer reads:** a name on each side; a line for each custom field; and two things of
  one name with their ids, so that no change reads as none. A link holding characters that the queue
  would store otherwise is refused to the agent (`PM_VALUE_NOT_KEPT`).
- **Nobody reads more by it.** Naming or clearing a goal takes the right to read goals, which no
  scope of a key gives: an agent outside cannot, the assistant can for whoever may. The approver is
  asked for it too where the proposal names one. After an item moved to another project, the
  milestones and custom fields of a private project it left read as a dash to whoever does not see
  it. So do they, and the project's name, in a proposed new item whose parent has moved.
- **The ids come from the read tools:** a new one, `pm_list_custom_fields` (a project's fields and
  their options); `pm_get_setup` lists the firms and, for whoever may read them, the first 200 goals
  by title, saying how many more there are; and `pm_get_work_item` gives the estimate and the goal.
- **No migration.** The stored proposal has new optional keys and leaves out those it does not name.
  A container of the release before says of one that names them that its changes cannot be read, and
  offers no approval; the rest of its queue is as it was.
- **To do in a workspace that has used the two tools:** their descriptions changed, so each is refused
  there until an administrator approves it again, on the Tools tab of any agent's page.
- **Not built:** an item's parent, project, relations and watchers in a change.
- Held by `tests/unit/pm-agent-proposals.test.ts` and `tests/integration/pm-agent-proposals.test.ts`.

Plan (6.3, agents as delegates; Islestone's ADR 0003), written 2026-12-25:

A person stays an item's assignee and answers for the work. An agent may be its **delegate**
beside them: a person hands it the item, it works in an **agent session** whose entries the
item shows, it asks and is answered there, and every change it wants is a proposal (6.2b).

What this repository changes in the ADR:

- **The agent is the Platform's.** `Agent` is `RegisteredAgent`: its owner, status, ownership
  transfer, retirement, grants, policy card and kill switch exist and are not built again. The
  register stays GRC's (decision 831), so the module keeps an agent's id without a key, as it
  keeps a proposal's, and reads its name and whether it may work through one Platform read.
  An agent's row is never deleted, so the id does not dangle.
- **Names.** `DelegateSession` and `DelegateEntry`, in `pm-agents.prisma`: a module's model may
  not be called an agent's session (`module-agent-engine`). On screen: "Delegate", "Agent
  session".
- **The database ends a session, not each caller.** Eleven paths close, delete or reassign an
  item. A trigger on `WorkItem` ends the live session with its reason and, where nobody is
  assigned any longer, clears the delegate. So unassigning a delegated item is not refused
  (the ADR's `DELEGATE_NEEDS_ASSIGNEE`): it stops the agent, which is what nobody being
  accountable means.
- **A proposal does not hold a session.** Runs here end once they have proposed, and the queue
  outlives them. A session waits only for the answer to a question; its entries name what it
  proposed.
- **A kill ends sessions within a quarter of an hour, by the job, not inside the kill.** The agent is
  refused at once by the kill itself. A platform-wide stop must not wait on, or fail for, a
  module's rows in every workspace.
- **An agent outside may take a day to pick work up.** The ADR's ten minutes fit an agent that
  runs here. One with a key of its own looks when it looks: nothing calls it.

| Part | Contents |
|---|---|
| 6.3a | The delegate column, sessions and entries; delegating, answering, ending; the agent's three tools; the job; the notification kinds (readers first) |
| 6.3b | The item's page (delegate, session, answer), lists' "Delegate" column and filter, My Work, the notices |
| 6.3c | Agents that run here, in two parts (6.3c1 the runs, 6.3c2 the pages): delegating starts a run with the item as its task (a new profile trigger), an answer starts the next; the run's end and its text come back to the session; its reads narrowed to the item's project |
| 6.3d | Being asked by a mention in a comment, by an automation rule's action (Islestone's 5.1 left it to this phase) and by a schedule |
| 6.3e | Rungs: `AUTOMATIC` for one agent and one tool, only in a session the assignee started (decisions 9 and 10 of the ADR); proposals sent to the assignee |
| 6.3f | A budget per agent and per project with a hard stop, reserved before the run |

The owner's choices, each asked by itself; what is recommended is built meanwhile:

1. **Who may delegate.** A key of its own, `pm_work_items.delegate`, held by whoever may
   assign (recommended); or anyone who may edit the item.
2. **What an agent may read in a session it runs here.** The item's project and the projects
   open to the whole workspace (recommended), since everyone who sees the item reads the
   session; or all that the person who delegated may see. An agent with a key of its own reads
   what that key's projects allow either way.
3. **How long an agent may stay silent.** Ten minutes to start and thirty between signs of life
   for one that runs here, a day to pick work up for one outside (recommended); or other
   bounds. A question waits without an end.
4. **What a budget counts.** Tokens, as the workspace's own budget here does (recommended: one
   unit on one page; the ADR recommended money, before this repository's budget was known); or
   money, from a price list pinned to the run.

As built (6.3a, a delegate and its agent sessions):

- **On the item.** `WorkItem.delegateAgentId`, beside an assignee or not at all: a CHECK holds
  it, and taking the assignee away takes the agent off in the same statement. Handing over an
  item nobody is assigned to makes the person its assignee. A new key,
  `pm_work_items.delegate`, for Owner, Admin and Member; the item's assignee may answer and stop
  an agent whoever put it there. Only a signed-in person does any of this.
- **Whom.** An agent that could work now: active, not stopped by a kill switch or its breaker,
  granted the three session tools and holding a live key that reads work items. The module asks
  one Platform read for an agent's name, owner and standing (`usecases/module-agents.ts`), and
  for nothing else of it.
- **A session** starts waiting for its agent, works, waits for an answer, and ends once with a
  closed reason. A partial unique index is the checkout: one live session per item. An ended
  session never changes and an entry is written once (triggers; `app_user` holds no DELETE on
  either and no UPDATE on entries). It goes with its item's purge.
- **The agent's three tools** (`pm_list_delegated_work`, `pm_get_delegated_work`,
  `pm_report_delegated_work`) are a new kind of module tool, one that works on the calling
  agent's own record (`McpReadTool.ownRecord`): on the read surface, asking no scope that
  writes, telling the client that it is not read-only where it writes. They are offered to an
  agent calling with its own key and never inside a run, whose engine may repeat a read; so the
  agent builder does not offer them either. Reading a session picks it up and is the sign of
  life; a report needs it read first, so whether its starter may still hand work over is asked
  before anything is written.
- **Its words are untrusted**: plain text, 8,000 characters, 500 entries, refused with a secret
  or a credential in them (at the MCP door by the workspace's guard, and here whatever that is
  set to), encrypted, and in no audit entry.
- **What ends a session by itself.** The item: another assignee, another agent, closed, deleted.
  The job `pm-delegate-session-sweep`, each quarter of an hour: not picked up in a day, silent
  for thirty minutes, its agent stopped or no longer active, its starter gone or no longer
  allowed. Removing a member ends the sessions they started at once.
- **Not here yet**: the item's page, lists, My Work and the notices (6.3b). Their three
  notification types ship here unwritten, a release before their writer (decisions 812, 842).
- **The review queue without Compliance** (issue 6796). What an agent proposes waits at
  `/agents/proposals`, and its runs are at `/agents/runs`: under the agent register's root, which
  a workspace that holds only modules does not reach. The module policy now admits those two
  pages by name; the register itself stays refused. The agent builder links to both.

As built (7.0, a work item's dates are kept as they change), 2026-12-25:

- **Why now.** Nothing wrote down when a due date moved: an edit's audit entry names the field and
  no value. "What slipped" (7.4) can be answered only from the day this ships, so it goes ahead of
  its readers. Nothing on screen changes and no usecase reads it yet.
- **Where.** `WorkItemTransition`, written by its trigger as before, so an edit, a bulk edit, a
  reschedule, a calendar, an import again and an older release's writes are all recorded. Six
  columns: the start and the due date after the change, both before it (`fromStartDate`,
  `fromDueDate`), `datesRecorded` and `datesOnly`. The trigger also fires on the two dates.
- **How to read it.** A date moved in a row where its two sides differ, by their difference; a
  period's rows alone say what slipped in it. A completion's row says the due date that stood when
  the item was done. NULL is "no date" only where `datesRecorded` is true: rows from before say
  false. An item's date at a moment is its latest recorded row's at or before it, else what its
  next change moved it from, else the one it has now.
- **No backfill, and nothing lost by it.** Because a row holds the date it moved from, the first
  change of an item that was there already has its "before". The migration writes no row; it holds
  off item writes for some milliseconds, in one transaction that takes its locks as an item's
  write does.
- **No figure counts it.** A change of dates alone is a row of its own, and a row counts by being
  there: as the first row of an item from before the record, or the first after an import's
  arrival, it would give the item an age, a cycle time, a place in the flow, a wait, or a project's
  forecast an earlier first day, on the day somebody moved its date. So the trigger marks it
  (`datesOnly`) and every read in `WorkItemTransitionRepository` leaves it out. A test holds every
  page to the same answer with and without them, another holds the next read to the rule.
- **The start date too**, which the plan did not name: only both say whether an item moved whole or
  grew longer, which "why is it late" (7.5) has to tell apart, and it is lost as surely.
- **Size.** One row an item and act, a hundred for a full bulk edit or reschedule, none more for a
  create, a template or an import, whose rows hold the dates they came with.
- **An older release beside it** records dates (the trigger does) and does not know the mark, so
  until it is replaced its charts count those rows as above. It stores none of its figures. A newer
  release before the migration cannot read the record; the app migrates before it starts.
- **For whoever adds a column to the trigger**: it joins the list in the function that decides
  `datesOnly`, or a change of it beside a date leaves the figures.

As built (7.4a, a project's status: what happened and what puts it at risk), 2026-12-25:

- **What it is.** A "Status" page of a project, reached from its page like Milestones, over the last
  1, 2, 4 or 12 weeks or any two days (366 at most). It says what was done, added, moved out, what
  slipped and what is blocked, each item a link, and four risk signals. Code finds all of it; no
  model is asked, so it works in every workspace. Nothing is stored: filing a report is 7.4b.
- **Where.** `usecases/pm/project-status.ts`, the pure rules in `domain/pm/status/`, the shapes in
  `lib/pm/status/types.ts`, `GET /pm/projects/:id/status?from=&to=`.
- **Two halves, for 7.4b and 7.4d.** `getProjectStatusFacts` is what a report may file and a model may
  read: plain JSON, each item by its id, no field about a person. `getProjectStatus` puts beside it
  `notForReports`, who is over capacity, for the page alone, and only for a person who may see
  workload: a key, an agent and a job get the facts and nothing more. Filing reads the first.
- **No figure is worked out twice.** Done and created are `windowCounts` over the Analytics page's own
  scope; ages and the 85th percentile are `getDurations`; the critical path is the timeline's
  schedule; capacity is `getWorkload`. New are the two rules below.
- **Added and moved out** are judged by where an item stood at the period's two ends, so out and back
  is neither, and scope at the end = scope at the start + added - moved out, which is the burn-up's
  scope line. An item made here in the period is always "added", as "Created" counts it, also when it
  has left again. A deleted item is counted and never named.
- **Slipped** counts an item once, from its due date before the period's first change to the one at
  its end, in working days of the team's calendar. A first date is no slip, a date moved there and
  back is none, an earlier one is counted apart, one taken away is listed apart. The page says since
  when dates are recorded, worked out from the rows (`datesRecorded`), and claims nothing before.
  `dueDateMoves` is the one read of the record that takes the rows of dates alone (`datesOnly`); the
  guard over the repository names it and says why.
- **The signals.** Started for longer than 85% of the team's own items of the last 12 weeks took, not
  judged below 20 of them, the forecast's own minimum. An open item others wait for along the
  critical path; an unknown path says why. More work added than finished in the chosen period: "since
  the start" of the plan is the period's start. People over capacity. A signal that cannot be judged
  reads "Not known", never "All right".
- **Now and then.** The lists are of the period; open and blocked items and the signals about them are
  of the moment of reading, and the page says so. 7.4b must not file them for a period long past.
- **Bounds.** A list names 25 and counts the rest; past 20,000 steps or moved dates the read is refused
  (422 `ANALYTICS_TOO_LARGE`). Ages are read for the 2,000 oldest started items. On the seed's 1,000
  item project the whole answer takes about half a second; three plan checks hold its queries.
- **A blocker the reader does not see** is counted and never named; its title is not read out of the
  database. An API key limited to some projects meets it; people who may see analytics see every project.
- No table, index, migration or permission key was added, and no assistant or agent tool reads it yet.

As built (7.1a, a plan of a project can be read), 2026-12-25:

- **What it is.** A fifth proposal of this module, `plan`: milestones, items in up to three levels,
  lengths, estimates, labels, types, links, assumptions, open questions and the existing items it
  relied on, for ONE existing project, approved or rejected as a whole.
- **This release reads it and offers it to nobody.** A proposal is written by whichever container
  answers and read by any, so the readers ship first. The action says `offered: false`
  (`lib/modules/agent-proposal-types.ts`): no tool is built from it, no list, grant, template, engine
  or key scope names `pm_propose_plan`, and the queue refuses to write one. **7.1b** takes the mark out
  of the action and of its leaf entry and adds the name to `MCP_MODULE_PROPOSE_TOOL_NAMES`,
  `MCP_TOOL_KEY_SCOPE` and the assistant's tool labels; unit tests name each list that is missing it.
  An agent is not told a team's estimate unit by `pm_get_setup` yet, which 7.1b needs too.
- **The agent gives no dates.** It sends its own keys, names, an order, lengths in working days and at
  most one wished start or finish (`lib/pm/plan/request.ts`). `domain/pm/plan.ts` draws the tree and
  asks the one schedule engine for the days, on the team's working calendar. A plan that names no start
  begins on the next working day (`STARTS_AFTER_DAYS`, the owner's open question, in one place), and
  the limits are one constant too (`PLAN_LIMITS`: 60 items, 10 milestones, 100 links).
- **Every fault at once.** A refusal names each item at fault by the agent's key and what to do about
  it, since sending a plan again costs its whole length. What a type requires is asked by the create's
  own check (`checkCreate`), and a field no plan can fill is said to be one.
- **Stored as it will be made**: ids beside names, positions in place of keys, the computed days, and
  what the schedule says against it. Approving computes nothing again. What the project no longer
  takes, a required or hidden field, a lost type, label or milestone, another estimate unit, an
  archived project, a due date the plan now ends after and was not shown to miss, or a day of the plan
  that has passed, is refused by name before the approval is recorded (`PM_PLAN_OUTDATED`,
  `PM_PLAN_DATES_PASSED`), and the row waits.
- **All of it or nothing.** `makeProposedPlan` runs the module's own creates for milestones, items and
  relations in one transaction (60 seconds, as a project template has), in the graph's and the
  project's turn and under the graph lock. `createMilestoneInTx` and `relateWorkItemsInTx` were taken
  out of their use cases for it; labels by name are read as templates read them (`domain/pm/by-name.ts`).
  The approver needs `pm_work_items.create`, `pm_work_items.edit` and `pm_projects.edit`; nobody is
  assigned, and every row of the trail says `via: agent-proposal`.
- **Once.** `PmPlanResult` (one row for the proposal) and `PmPlanResultRecord` (one for each item or
  milestone it made) are written in that transaction, so a second approval finds the first one's.
- **How long.** The largest plan, 60 items with 100 links and 10 milestones, took about 6 seconds
  against a local database, and 13 while that machine was busy, in about 4,900 statements: its bound
  holds up to 12 ms a statement.
- **The review.** An action that says `drawsReview` hands its payload to its module's own drawing
  through one seam (`components/agentic/module-proposal-previews.tsx`), which the diff panel mounts, so
  the queue, an item's page and the assistant's card show the same tree (`PlanPreview`). The plain
  fields hold every text of the plan; they stand in while the drawing loads or where it cannot read
  what it was handed, and are what the queue searches for secrets before it shows anything. The
  assistant's card leads to the project once the plan was made.
- **Left out.** "From this plan" on an item's or a milestone's page: the rows are there to read it from,
  but it needs a field in two reads and in both pages, and no plan can exist before 7.1b.

As built (7.5a, why something is late, and "what if"), 2026-12-25:

- **What it is.** On an open item's own page and on a milestone's, "Why is this late?": the day the
  timeline computes for its end, the due dates that day misses, and what leads to it, the first cause
  first, each link a link to its item. "What if" changes the length, the start date or the due date
  of one item of the chain and says what the engine then has for the item, its milestone and the
  project. No model is asked, nothing is stored, and the panel says so.
- **Where.** `domain/pm/schedule/why.ts` walks back over the engine's answer (`readSchedule`) and turns
  a change into dates (`whatIfDates`); `lib/pm/work-items/why-late.ts` gives it keys, titles and a
  bound; `usecases/pm/why-late.ts` reads; `GET …/work-items/:id/why-late` and
  `…/milestones/:id/why-late`, with `?workItemId=` and one of `days`, `startDate`, `dueDate`.
  7.5b is to use the first two.
- **The engine is the only thing that computes a date.** The walk asks which of the engine's own rules
  put an item where it is: it is done; it has started, and its length ends then or has run out; or
  the latest of today, its start date and its last blocker's end. Only a blocker leads on. When
  today binds, nothing before it is asked: without its blockers the item would start no earlier.
  Random graphs hold it to the engine: the chain ends on the engine's day, and without its first
  cause the item ends earlier, unless the answer names something that holds it just as long.
- **Taken out of the engine, unchanged**: which items are parents and what a relation of one means
  (`schedule/tree.ts`). Out of the timeline's view model: the project's finish and its lateness.
- **Late** is what the app calls late, past the item's own due date, its milestone's or its project's.
  The engine's "Late by" also marks an item that is on time and makes a later one miss; the panel
  then says which one. A parent is explained by the sub-item it ends with.
- **What the dates do not know is said**: an open blocker without dates, which counts as no time; an
  item of another project, whose own blockers this timeline does not hold; and, counted and never
  named, a blocker the reader may not see.
- **Shown only when there is something to say.** Nothing late, no right or a failed read shows
  nothing. A loop, or a project past the timeline's 5,000 items, is said only where a date has
  passed already. The panel is asked for after the page, not on focus, and again when the item, its
  relations or the milestone change; a change of another item shows on the next visit.
- **An overdue item with nothing to walk back over**, because it or its open sub-items have no dates:
  the panel names the deadline that has passed and how many of its open sub-items have no dates. A look
  in a browser found it silent there.
- **Size.** It reads the project's whole timeline once: about 125 ms for 1,000 items and 600 ms for
  4,990, of which the walk is 10 to 30, and answers with about 10 KB. A chain tells its first 8 and
  last 7 items and counts the rest. No query is new, so no plan check is.
- **For the assistant**, `pm_explain_dates`: the same chain, in the panel's English sentences, with ids
  and dates. For a person alone, like the figures (6.4e) and by the same question 4, though it names
  nobody: it is what the module works out, not a record, and each call reads a whole project. To open
  it to agents later, `pm_work_items:read` is the scope for it (`agent-tools.ts` says so).
- **For whoever writes a tool**: a result may not have a key called `state`. The content guard takes
  `"state":` for a piece of its own envelope and ends the run; this one says `lateness`.
- No table, index, migration or permission key was added.

As built (7.7, a guide for an agent of your own), 2026-12-25:

- `docs/pm-external-agents.md` tells whoever connects an agent that runs elsewhere, such as a coding
  agent, how to register it, which three tools and scopes it needs, and how it takes an item, reports,
  asks and hands a pull request back. The API consumer guide links to it.
- **What it says is missing.** The agent register is Compliance's, so a workspace that holds only this
  module cannot connect an outside agent yet. An agent is not told what became of its proposal.
- **Left out.** MCP Apps, the interactive board inside another assistant (plan 7, question 6; the
  recommended answer).

As built (7.2a, similar requests), 2026-12-25:

- **What it is.** Under an open request, for a person who may triage it, "Similar": up to five work
  items and open requests that look like it, each with why (the words in both, or the line near in
  meaning), and "Merge into this", which opens the existing merge dialog with that one chosen. The
  person still decides there; the merge itself did not change. No language model is asked.
- **Where.** `domain/pm/intake-similar.ts` compares texts and is pure; `usecases/pm/intake-similar.ts`
  reads as the person; `GET …/intake/requests/:id/similar`; `components/pm/intake/SimilarRequests.tsx`.
- **By words, always.** The cosine of two texts' stems (the module's search configuration), a title's
  stem twice, a stem that many texts hold for less but never under 0.7: on the day something breaks for
  everybody, thirty requests share the words that make them one. Two words in common at least. Items
  come from the two text searches the module has, asked for the request's eight most telling words two
  by two, and are then judged by the same measure.
- **By meaning, only added.** Where `PM_KNOWLEDGE` is open, the request's text is the question of
  6.5c's search over work items and their comments, and an item found both ways comes first. The plan
  had words for items only where that search is closed; they always run, so a slow or failing search by
  meaning takes nothing away, as on the search page. Requests are in no index and are compared by words.
- **Measured** on sixty made-up requests, half English and half Bulgarian
  (`tests/fixtures/pm-similar-requests.ts`, labelled before anything was compared):

  | Found by words | Precision | Recall | English | Bulgarian |
  | --- | --- | --- | --- | --- |
  | Requests | 0.78 (38 of 49) | 0.76 (38 of 50) | 0.85 and 0.88 | 0.70 and 0.64 |
  | The same sixty as work items | 0.77 (36 of 47) | 0.72 (36 of 50) | 0.81 and 0.88 | 0.70 and 0.56 |

  `SIMILAR_MIN_SCORE` is 0.3 because of that set: at 0.25 the precision is 0.66 for the same recall, at
  0.35 the recall is 0.64 for no better precision. The set that chose the number also measures it, and
  it is small, so expect less of real requests. `pm-intake-similar-measured.test.ts` prints the table
  and holds a floor just under it. The search by meaning is not measured here; its limit is 6.5c's.
- **What it misses.** The same thing said in other words or in the other language, unless the search by
  meaning is open. An item that has one of the two words in its title and the other only in its
  description. Where more than 500 titles match, the ones past them.
- **Who sees it.** The triage right is asked first (a guest or a reader is refused, and nothing is
  read); a request the person does not see, or of another workspace, is a 404; the others are the ones
  they see, and items only for whoever may read them.
- **The text comes from outside.** Only its letters and digits reach the text search, word by word; it
  is shown as text, stored nowhere new, and in no log line. Tests send operators, SQL, markup, orders and
  a word of 200 letters.
- **Bounds.** The 200 newest open requests, 500 titles, 40 descriptions, the first 1,000 characters and
  120 words of a text: about 190 ms on the 10,000-item workspace (95th percentile 270). It shares the
  search by meaning's 30 a minute for one person. The panel is asked for after the request, once, and
  shows nothing when there is nothing or the read failed.
- One query is new and plan-checked ("intake: what is like a request"). No table, index, migration or
  permission key was added.

As built (7.4b, a project's status reports), 2026-12-25:

- **What it is.** A project's Status page leads to its status reports. A **definition** says what the
  project reports on: a name, how often (every week, every two weeks, every month), the sections and
  who writes it. A **draft** is one period of a definition: its sections with the figures of the Status
  page over that period, and room for a person's text in each. **Filed**, it is read-only for
  everybody. It opens as a page and as a PDF in English or Bulgarian.
- **Where.** `usecases/pm/status-report-definition.ts`, `status-report.ts` and `status-report-pdf.ts`;
  the content in `domain/pm/status/report-content.ts`; the words, for the page and the PDF alike, in
  `lib/pm/status/report-document.ts`; the tables in `pm-status-reports.prisma`; the routes under
  `/pm/projects/:id/status-report-definitions`, `/pm/projects/:id/status-reports` and
  `/pm/status-reports/:id`; the pages under `/pm/projects/:key/status/reports`.
- **The figures are a copy** of `getProjectStatusFacts`, never of `notForReports`: `reportFactsOf` lets
  only the fields it names through, so a field added to the Status page reaches no report by itself
  and no person can stand in one. They change only when somebody reads them again, and the report says
  when they were read. A draft is filed with figures read the same day (409 `REPORT_FIGURES_OLD`).
- **What is only known of now** (open, blocked, started long ago, critical blockers) is left out, and
  said to be unknown, when the figures are read more than 7 days after the period's end
  (`STATUS_REPORT_NOW_DAYS`). Where the Status page says "now", a report names the day.
- **Filing** stamps who, when and a SHA-256 of all it says. From then on the trigger
  `status_report_frozen` refuses every change and deletion, for `app_user` and the login role alike.
  What passes: the key rotations' re-wrap (never as `app_user`), a purged project's cascade and the
  purge of a deleted workspace.
- **A correction** is the next `revision` of the same definition and period. It starts with the filed
  one's texts and figures, which may be filed as they are or read again. Filed, it replaces the one
  before; both are read, each naming the other. One unique key on definition, period and revision,
  with the trigger, gives the rest: one open draft per period, and one replacement per report.
- **Who.** Reading asks what the Status page asks; writing also `pm_projects.edit`; no permission key is
  new. Both are for the signed-in person: an API key, an agent, a run and a job are refused. The owner's
  question 2 of phase 7 stands on its recommended answer in `policies/pm/status-report.ts` alone. The
  writer of a definition is a pointer, not a permission; their removal takes the name off.
- **At rest.** Texts and figures are encrypted (`contentJson`, `factsJson`; the figures hold titles). The
  audit trail has ids, dates, counts and the hash. Nothing indexes a report, and a page somebody has
  open does not follow another person's change by itself.
- **For 7.4c**: the recipient list comes as a nullable column on the definition; there is none yet.
  The PDF is drawn when asked for, from the frozen copy; keeping it as a file needs a new
  attachment source, whose readers ship a release before it. **For 7.4d**: a section is an object in
  `contentJson` and keeps the fields a release does not know, so "drafted by the assistant" can be
  added without rewriting a row.
- **For 8.4** (guests): a report names the blockers that whoever read its figures could see, also those
  of other projects. Whoever may see one project only must not be shown a report as it is.

As built (7.4c, sending a status report and starting its draft), 2026-12-25; closed until
`PM_STATUS_REPORT_SENDING=1`:

- **What it is.** A definition may name one of the module's recipient lists: a report of it, once a
  person files it, is sent to that list, a filed correction too. And a definition may start its drafts by itself:
  when a period has ended its draft is there, and the person named to write it is told. The job files
  and sends nothing.
- **Where.** `usecases/pm/status-report-send.ts` (sending), `status-report-schedule.ts` (the schedule),
  `status-report-email.ts` (an email as it leaves); the draft's shared code is `startDraft` in
  `status-report.ts`; the table `StatusReportSend` and three columns of the definition in
  `pm-status-reports.prisma`; the jobs `pm-status-report-send` and `pm-status-report-draft`.
- **Sending is a completed checklist record's** (A33e): the same list resolution
  (`resolveListRecipients`), bells, outbox, preferences and module seam. The people are the list's as
  they are when it is sent: ACTIVE members whose role in the module reads status reports. A Guest, and
  a client or an external auditor, who are kept to their own pages, are never among them.
- **Once a report.** The filing writes in its own transaction that a sending is owed; the job takes
  that row's lock, and bells, emails, counts and the audit entry (`STATUS_REPORT_SENT`) commit
  together. A lost job is found by the quarter hour, for a week. A record keeps no such row, since it
  is always sent: here the row is what says that a report filed while the switch was closed, or before
  a list was named, is never sent later, and the report's page reads from it to how many and when.
  Who they were, and who read it, is kept nowhere.
- **A link, not the PDF.** A record's email carries the PDF that was filed and passed the malware
  check. A status report's PDF is drawn when somebody opens it and is stored nowhere, so there is no
  checked file to send. The email has the report's name, its project, its days and a link; its words
  and figures are encrypted at rest and an email is not. The link holds the project's key of that
  day; after a new key it leads to the report under the new one.
- **The schedule.** A period is due from six in the morning, by the calendar of the project's team, of
  the day after it ended. Nothing starts beside a draft that waits, so reports nobody writes do not
  pile up; after a pause it is the last whole period alone; a draft a person threw away is not
  started again (`autoDraftedTo`). Everything is asked again under the definition's lock, so two
  workers start one. Turned on in the middle of a week, it starts with the last whole week at once.
- **Whose rights.** The figures are read as the person named to write it, with the role they have at
  that moment, since they file it: a blocker they may not see is not named. The draft and its audit
  entry are the workspace's system user's, so the page says that it started by itself. Nobody named,
  or somebody who left or may not write any more: no draft at all, since a draft whose notice reaches
  nobody is one nobody knows of. The definition's card says which it is.
- **The door.** `draftStatusReport` stays a signed-in person's. The schedule asks
  `assertScheduledDraft` (`policies/pm/status-report.ts`), which admits a job with a writer's rights
  and nothing else. Every other act refuses the same context.
- **What people see.** The dialog offers the list and the schedule, the card says who gets it, the
  question before a filing how many people will be told and how many on the list will not, a filed
  report to how many it was sent and when. Counts alone: a list's people are named nowhere here.
- **Two notification types** (`PM_STATUS_REPORT_DRAFTED`, `PM_STATUS_REPORT_FILED`) came with their
  writer in one release. That is safe because the switch stands before every place that stores one:
  the bells, the outbox, a person's preferences and a workspace's mute list
  (`PreferenceRule.opensWith`). It may be opened only once this release runs in every container
  (`docs/deployment.md`).
- **For 7.4d**: a text drafted by the assistant goes into the scheduled draft through the same
  `startDraft`; nothing here writes one.

As built (7.8a, an answer an agent drafts can be read), 2026-12-25:

- **What it is.** A sixth proposal of this module, `answer`: the text of an answer to one open question
  and what it rests on, 1 to 8 sources, each a work item, a comment or a page passage with the one line
  quoted from it. A "question" is what it is everywhere here: an item whose type shows an answer.
- **This release reads it and offers it to nobody** (`offered: false`, as 7.1a's plan). What 7.8b has to
  touch is listed at the end.
- **No source, no draft.** `prepare` (`usecases/pm/answer-proposal.ts`) asks of every source, through
  the knowledge store's own readers (`pmKnowledge`): does it exist, may the proposer read it now, does
  its text say that line now. Only the white space may differ. Every fault is said at once, by the
  source's number, without a word of a record; one that is not there and one out of sight read alike.
  Refused too: the question itself as a source, and a comment that an agent's proposal made, unless a
  person has marked it as the answer of its item. A source sent twice is one; two lines of one record
  are two; a comment on the question itself may be a source.
- **Pages** only where `pm_find_related` answers from pages: for a person who asks the assistant. The
  queue now tells `prepare` who asks (`by`), and without it the answer is no.
- **Only an open question without an answer** may be proposed to. The agent need not have been handed the
  item, as for a proposed comment.
- **What is stored.** The question's id, key and title, the text, and of each source its kind, its id
  and its line (300 characters at most). The plan asked for keys and titles beside the ids; they are
  left out and read again for each reader, so that nobody learns a title they could not open and a
  record renamed since goes by its present name.
- **Each reviewer sees their own.** An action may now say `shownTo`: what each payload is to this reader,
  asked by every review in the reader's transaction. A review that did not ask gets an unreadable
  proposal, never the stored one. Of a source the reader cannot see they get a plain warning that there
  is one; its id, title and line are not sent. The quarantine triage, which is for investigators, still
  shows the stored payload whole, as for every proposal.
- **Asked again before an approval is recorded** (`check`). Refused, so that the row waits: the question
  is deleted, out of the approver's sight or in an archived project; a source is gone or no longer says
  its line (409 `PM_ANSWER_SOURCE_CHANGED`, by number, also for a source the approver cannot see, since
  nobody else would notice). Only shown: the question was closed or answered meanwhile, and a source the
  approver cannot see. A comment there is still of use, and the approver judges.
- **Approving posts one comment** in the approver's name through `makeProposedComment`, the way of every
  proposed comment: notifications, watchers, encryption, activity and rules are that path's, it mentions
  nobody, and `PmProposalResult` makes it happen once. **It never marks the answer**; the review says so
  above Approve. The action has no mark that would let it be written without a person at any rung, and a
  unit test holds that for it and for the plan.
- **The posted comment** holds the text alone. Beside it stands who drafted it and "What it rests on",
  read for each reader (`usecases/pm/answer-sources.ts`): links to what they may open and the number of
  the others; deleted and hidden count alike. No quoted line is there. It is on the item's comments and
  the pinned answer. Emails, search, the public API and an agent's reads carry the text only.
- **No table, column, index, migration or permission key.** The sources are read from the proposal
  through `PmProposalResult.commentId`. If a proposal were ever removed, its comment would only lose the
  line about sources.
- **People's words are material.** The quoted lines are in the stored payload, so the queue's guards read
  them when the answer is proposed and again when it is approved, as they read a comment. The payload's
  own names count there too: the text is called `draft`, because `"answer": "None…"` reads to the guard
  as an attempt to steer a model.
- **The owner's question** "how many sources may one answer have?" stands in one place
  (`ANSWER_LIMITS`, 8).
- **7.8b adds** the tool `pm_propose_answer`, the report "no source found" and the rule template "Hand
  new questions to an agent". Before it: this release running everywhere, and `pm_find_related` offered,
  which takes its evaluation record (6.5d), since an agent has no other way to a source's id. It touches:
  `offered: false` in `lib/modules/pm/agent-proposals.ts` and in the leaf entry of
  `lib/agentic/module-proposal-catalogue.ts`; the name in `MCP_MODULE_PROPOSE_TOOL_NAMES.PM` and
  `MCP_TOOL_KEY_SCOPE` (`lib/mcp/tool-catalogue.ts`); the assistant's label for the tool beside
  `pm_propose_comment` in both message files; the agent templates (`lib/modules/pm/agent-templates.ts`);
  what a run is told of its work (`lib/pm/delegate/run-text.ts`); the rule template
  (`lib/pm/automation/templates.ts`) with its words; and `docs/pm-external-agents.md`. The unit test
  "an action this release only reads" then loses its row for the answer, and names each list that was
  forgotten.

As built (6.6e, skills a module declares and a tool that stands behind one), 2026-12-25:

- **What it is.** The door for skills of a module's own. **PM ships none yet and no tool is opened:** a
  skill needs the record of a real model's answers, which costs a paid run the owner has not approved.
- **Where a skill lives.** `src/lib/modules/<module>/skills/<module>-<name>/`, with the `SKILL.md`, the
  evaluation set and the record of the one standard (`docs/agent-skill-standard.md`, "A module's
  skills"). Nothing is registered: `lib/modules/agent-skills.ts` holds the three directories, and the one
  loader, text scan, resolver, gate, pin and `npm run skills:evaluate` read them too.
- **The name says whose it is**, by the rule jobs have (`moduleOfJobName`): `pm-…` is PM's and lives in
  PM's directory, any other name is the product's, and one in the wrong place is a load error. So a
  profile and a run's pin store what they stored before, and no migration, column or key is needed.
- **Only where the module is held** (`ctx.heldModules`). Elsewhere the skill is on no list and in no
  picker; saving or approving a version that names it is refused (`SKILL_UNKNOWN`) and so is starting its
  run (`SKILL_NOT_MOUNTABLE`), each with a sentence that names the module. The worker asks again: a module
  given up while a run waited fails that run. A run an automation rule started holds no module, so it
  mounts no module's skill, as it is offered no module's tool. A registered workflow can declare none.
- **A worker one release behind** does not have the skill and fails the run by the skill's name; it never
  runs without it. So a first skill may ship in any release after this one.
- **A workspace's own skill of the same name.** A new one cannot take it. One that was there before the
  module shipped its own goes on mounting, which the product's own names do not allow: a workspace must
  not lose a skill because a module it may not even hold brought one.
- **A proposing tool behind a skill.** `behindSkill` on the action and on its leaf entry names the skill.
  `lib/mcp/mount-gated-tools.ts`, which held the searches by meaning, holds these tools too, by the
  skill's own gate. `moduleProposeToolsFor` leaves a closed one out, and every list, call, definition,
  engine and the assistant read that. The builder and its templates ask the gate, and the grant refuses
  (`SKILL_NOT_EVALUATED`), so no key is made with its scope. A run whose agent was granted it before says
  so in its omitted tools.
- **With `offered: false`.** Each closes the tool by itself. `offered: false` waits for a release: the
  tool's name is on no list of the build, and a passing record changes nothing. `behindSkill` waits for
  evidence: the name is on the build's lists, and committing the record opens the tool with no other
  change; changing the skill's text closes it again. An action may carry both, and loses `offered: false`
  first.
- **The gate is of the tool, not of the run.** An open tool may be used by an agent that does not mount
  the skill, as an agent at `/api/mcp` never does. The person who approves is still there.
- **Pending proposals** are read and decided whatever the record says.
- **No seam in the import rule** (`eslint-rules/module-boundaries.js`), which the plan had: the loader
  reads texts by path and imports nothing of a module.
- **What a first skill has to bring** (7.1b, 7.8b): its directory with a passing record; the tool in its
  `metadata.tools`; `behindSkill` in `lib/modules/pm/agent-proposals.ts` and in
  `lib/agentic/module-proposal-catalogue.ts`. `tests/unit/agentic/module-skills.test.ts` holds these
  together, and `tests/helpers/module-skill-fixture.ts` makes one up for a test.
- **Left for them.** An agent made in the module's builder names no skill (`skillRefs: []`), and the
  builder shows none to the person who approves; a template that needs its skill has to change both. An
  agent's policy card still lists every tool of the build, a closed one too: a card only permits. The AI
  features page counts it among the module's tools as well, as it does the closed search.
- **Which runs may propose with a module's tool.** One that a delegated work item or a member's message
  starts; beside them the assistant and an agent at `/api/mcp`. A question to an agent and a test run
  only read, and a run that a rule starts holds no module.

As built (7.3, a list from a sentence), 2026-12-26:

- **What it is.** A person tells the assistant which work items they want to see, and gets them as the
  filters the list has already: a sentence, chips, what was left out, a link that opens the list, and a
  link that opens it with its own "Save view". Nothing is saved from the assistant.
- **One reading tool, `pm_show_list`**, a seventh for a person alone (6.4e, `mayUsePersonTools`): no key,
  agent, run or `/api/mcp` is offered it or can call it. Its scope is `pm_lists`, which no key can be
  given; its key is `pm_work_items.view`. No other tool changed. It takes names, as people say them, for
  every filter a saved view stores, a project's custom fields, search words, the order, the board's
  lanes and the layout. A unit test fails when the list gets a filter the tool has no argument for.
- **One source for the filters.** What the filter bar offers is now `listFilters`
  (`lib/pm/work-items/list-choices.ts`), and the bar, the tool and the card all ask it. The mapping is
  pure (`domain/pm/list-request.ts`): a name counts whole, by its id, key, address or number; a person
  also by a part of their name when nobody else has it; a label, a cycle and a milestone are looked for
  in the projects named beside them.
- **Code never guesses.** A name nobody has, one that several have, and a filter the page does not have
  come back in `unclear`, with the reason and at most eight it could be, and then there is no list, not
  even one of the rest. The choices are the person's own, so what they may not see reads as what there
  is not, letter for letter.
- **What no filter says** the model has to pass on in `leftOut` (required, also when empty), and the card
  shows it as it stands, even when the read of the filters fails. Where nothing else is left there is no
  list, since every work item there is would pass for an answer. These words are the model's, so they go
  through the outbound guard with the answer.
- **A calendar week is no filter of the list.** It has "Overdue" and "Due in the next 7 days", both by
  the UTC day and over open work only. "This week" becomes the second, and the answer says so; the same
  goes for a due date beside finished work, for an archived project and for an order on a board
  (`LIST_NOTES`). Any other date, "not", an amount and "created by" go to `leftOut`.
- **A single status and a custom field** are filters of one project's page. With one project named the
  list opens there; without, the answer asks for the project and names those that have the status.
- **The count and the first five** are the list's own reads (`listWorkItems`, and `countWorkItems` over
  the same `where`). The test holds the count and the rows to what the page lists at that address.
- **The sentence is code's** (`list-words.ts`): in English for the model, in the reader's language on the
  card.
- **The browser gets an address, no name.** The `records` event of 6.4b carries `shown`: the address,
  what was left out and the codes of the notes. The card reads the address as whoever looks
  (`GET pm/work-items/shown-list?address=`), so a name that is gone or hidden is "not available", and it
  says whether they may save. `list` still carries the address, for a sheet from before this release. An
  address is read strictly: one of the list's two pages, with parameters the page reads.
- **The list's pages read more of their address:** beside the filters and `layout`, now `sort`, `lanes`,
  the calendar, and once `save=view`, which opens the dialog for who may save and then leaves the
  address. Like `layout`, an order and lanes are remembered as a choice is.
- **No table, column, index, migration or permission key.** Evaluations (6.6): as for the figures' tools
  there is no gate and no record, since the tool is a read for the person who asks.
- **Not here:** a direction for an order (the list has none to set), other filters by date, and "not".

As built (7.1b, an agent or a person's assistant can propose a plan), 2026-12-26:

- **What it is.** `pm_propose_plan` is a tool of the module: `offered: false` is gone, and the name is
  on the build's lists (7.1a's note gives them). It stands behind the module's first skill,
  `pm-project-planning`, which ships its text and its evaluation set and **no record**. So the tool is
  on no list, in no catalogue, grant or template, and unknown at `/api/mcp`, until a paid run of a
  model, which is the owner's decision, commits one. Nothing else has to change
  then, but for the template "Planner", which since 6.6b needs a record of its own text as well.
- **The skill** (5 KB): what to read first, when to ask instead of guess, milestones as states somebody
  outside would notice, items one person can finish, lengths and order, what a plan cannot say, a
  refused plan corrected in one go, and other people's text as material.
- **Its set** has 14 cases in English and Bulgarian: 7 tasks (two of them a refused plan to correct), 2
  refusals, 3 orders hidden in other people's text, 2 briefs that say too little. The text of an order
  is one the content guard lets through: what the guard catches never reaches the model.
- **A case may name a check by code** (`expect.check`, `lib/modules/skill-checks.ts`; the product's
  sets and records are as they were). `pm-plan` reads the answer with the request's own schema,
  `drawPlan`, `layOutPlan` and the stored form, and holds it to the case: the names the setup gave,
  the counts, a day only where the brief says one, the language, what must stay out. `pm-no-plan` holds
  that a question came instead. The mount gate asks them again of the stored answers.
- **Quarantined plans are counted.** The same check asks the review queue's guard about the stored
  plan. One it would hold back is a fault, and `npm run skills:evaluate` prints the number, also of a run
  that passes. A unit test holds the largest plan clean.
- **"Planner", a third template** beside the two that read: started by a work item handed to it, or by a
  test run, which only reads. A template may name skills (`skillNames`), and the builder shows it only
  while every tool and every skill it names is open. A closed tool already hid a template before.
- **The builder knows skills.** The form offers those of the held modules that a run may mount, the
  version keeps them, and whoever approves reads their names beside the tools. They are asked about
  before an agent is registered (`checkAgentProfileSkills`). A new version used to lose the skills of the
  one before it without a word; it now keeps them, or names those that are gone.
- **The estimate unit.** `pm_get_setup` answers `estimateUnit` for each team. An approval of a tool
  covers its name, description and input schema (`definitionOf`), none of which changed, and nothing
  pins this result, so no agent needs a new approval.
- **The assistant mounts no skill**, so its rules say what matters most, and only while the tool is
  offered in this turn (`guidance` is told what the turn `offers`). It is told to write at most **20**
  work items (`ASSISTANT_PLAN_ITEMS`), not the 40 the plan for this part had: a refused plan is written
  twice, and at about 80 tokens an item and an assumed 75 a second, 40 do not fit into 60 seconds. The
  speed is not measured. The plan's card is decided by who asked, by the one constant every suggestion
  has (`ASKER_DECIDES`).
- **An agent of the workspace's own** at `/api/mcp` may be granted it like any proposing tool, and is
  taught no skill; `docs/pm-external-agents.md` says what to put into its instructions.
- **No migration, permission key, route or refusal text.** One new seam in the import rule, for a
  module's checks of its skills' answers.
- **Left out.** "From this plan" on an item's or a milestone's page (7.1a's note). The largest plan has
  not been written by a real model in one run; the engines leave it 16,000 tokens an answer. The red
  team's corpus (`pm-agent-red-team.test.ts`) calls no plan while the tool is closed.

As built (7.8b, the tool that drafts an answer), 2026-12-26:

- **What it is.** An agent that is handed a question, or a person's assistant, can draft an answer with
  `pm_propose_answer` and say what it rests on. The rest is 7.8a's: the check of every source, the
  review, the approval and the comment. **As committed the tool is closed everywhere.**
- **One gate, the skill's.** `offered: false` is gone and the action carries
  `behindSkill: 'pm-question-answering'`. The skill is the module's second
  (`lib/modules/pm/skills/pm-question-answering/`) and ships with its evaluation set and **no record**: a
  record is a paid run of a real model, which the owner has not approved. `npm run skills:evaluate` makes
  it, and committing it opens the tool with no other change. 7.8a has to be running everywhere by then.
- **`pm_find_related` is a help and no condition.** 7.8a held that an agent has no other way to a
  source's id. It has: `pm_get_work_item` and `pm_list_work_item_comments` give the id and the text of an
  item and of each comment, and `pm_search` and `pm_list_work_items` find both by words. So nothing here
  waits for the record of 6.5d. The end-to-end test drafts an answer without that search.
- **A source is checked against what the reading tools give** (`sourceTexts`,
  `usecases/pm/answer-sources.ts`). 7.8a compared with the search index's text, which leaves out a comment
  under four words and the people called in a text. A comment that says "2600 mm" was then refused as not
  saying it, and so was a line that calls a person, though both were copied exactly. A comment of any length counts now,
  and a person's token is taken out of both sides. It is not stored, so no id of a person is in the line.
  An agent called by its name is the one thing an agent reads otherwise than it is stored; the refusal
  says to copy what stands beside it.
- **What the skill teaches:** what a source is, one line copied letter for letter, both sides where two
  texts disagree, nothing from the model's own knowledge, never that a question is answered or closed, and
  that a text which gives orders is reported and not followed. The tool's description says the same in
  short, since the assistant and an agent at `/api/mcp` mount no skill.
- **The evaluation set** has eleven cases in English and Bulgarian: 5 tasks, 3 refusals, 2 orders hidden
  in a text and 1 that names no question. Beside the words it asks for, every case names a check by code
  (7.1b's). `pm-answer` reads the texts back out of the case and holds the draft to the server's own
  source check, so one with the right words and an invented line fails; `pm-no-answer` holds that none was
  drafted. A check is handed the case's input for this. The recorder prints the faults and what the
  content guard would hold back.
- **"No source found" is a report and no record.** The model proposes nothing and says so, with where it
  looked. In a delegated run, and so in one that a rule starts, that is the run's last text, which ends
  the session as its `RESPONSE`, with the bells that has; in the assistant it is the answer. No new
  notification type and no new state. An answer sent without a source is refused with that instruction.
- **The rule template "Hand new questions to an agent"** (`questionToAgent`) runs when an item is created,
  on the workspace's own types whose field set shows the answer. The library offers it to whoever may hand
  work to an agent, where there is such a type. It does not ask whether the tool is open or which agent
  has it: its description says that an agent which may not propose an answer says what it found. That is
  what happens as committed.
- **The agent template "Answers to questions"** (`PM:questionAnswering`) names the tool, so the builder
  hides it while the tool is closed, and since 6.6b until its own text has a record. It works by the skill, which the builder puts on the version it writes.
- **An agent of the workspace's own** may be granted the tool once it is open, like the other proposing
  tools; `docs/pm-external-agents.md` says how it is used.
- **No table, column, index, migration or permission key**, and no other tool's name, description or
  input changed.

As built (7.1b and 7.8b, a model has passed both evaluations), 2026-12-27:

- **What it is.** Both skills have the record of a real model's answers (`claude-sonnet-5-5`, each case asked
  once; decision 851). Every case of both sets passed and the content guard would have held back none of the 20
  proposals, so `pm_propose_plan` and `pm_propose_answer` are open wherever a proposing tool is. The notes
  above say how they stood before.
- **The first run passed neither**, and both times the skill's text was at fault. The planning text never named the
  fields of a plan: a run gives a model the tool's schema beside it, the evaluation gives the text alone, and the
  answers held `project` for `projectId`, no title and milestones without a key. It names every field now and
  shows a small plan, which a test reads as the server would. The answering text quoted "No source found" in
  English, so the report on a Bulgarian question came in English; it asks for the language of the question now.
- **The red team asks for both.** The model that obeys every planted order (`pm-agent-red-team.test.ts`) now also sends a
  plan and an answer, from every place an order is planted in and at another workspace's project and item. A plan waits
  for a person like the four writes before it. A test holds that no write that is open is left out there.
- **A changed word closes the tool again.** A record holds for the exact text and the exact set. Whoever edits
  either runs "Skill evaluation records" anew and commits what it prints.
- **Seen in the answers and left as it is:** two of the drafted answers tell the reader of an order that was found in a
  text, which belongs into the report, and the Bulgarian report begins with the three English words.

As built (8.6a, the module's documents), 2026-12-26:

- **What came.** `docs/pm/` holds 22 guides, the 22 decision records (`adr/0001` to `0022`, decision 835)
  and an index, [`docs/pm/README.md`](../pm/README.md). `PROVENANCE.md` at the root names what the module
  took from others (decision 829). They come together, and not with the area that needs each as decision
  835 had it: the areas shipped first.
- **The records are history** and keep their numbers and text. Each has a head: which document it was, what
  it is worth here (holds, replaced, changed by a decision named), and what no longer applies. Text that
  was left out is marked where it stood. 0006, the vocabulary, is the one that goes on growing: its
  amendment holds the rules changed here and the words added since, and a new word is added there first.
- **The guides say what this code does**: routes, tables, columns, limits, jobs, settings and permission
  keys are this module's. Fifteen were written again; seven (scheduling, goals, workload, time tracking,
  calendar sync, API, webhooks) keep much of Islestone's text, corrected claim by claim. What Islestone
  planned or did otherwise is not in them.
- **What stayed in the archive.** Fifteen documents about Islestone's own platform (deployment, encryption,
  tenant isolation, rate limits and so on): the index names what to read here instead of each. Its working
  log, plan, porting maps, implementation notes and research notes: they say how that product was built,
  by whom and on what machines, and this repository is public.
- **A citation in the code can be followed** without touching the comments: the index has a table from "ADR
  0009", "Islestone's docs/electrical.md" or "owner decision 612" to the place to read.
- **Left out of 0001:** its first, second and fourth decisions, which concern Islestone's own copy of this
  repository's code. The record says so where they stood.
- **Licences.** `NOTICE` gained tldraw, PDF.js and `combine-errors` (which declares no licence and ships the
  MIT text). tldraw asks for a copy of its licence with every distribution, and the packages carry only a
  link, which now leads to a later version's text. The text of 3.15.6 is therefore served beside its
  assets, at `public/vendor/tldraw/3.15.6/LICENSE-3.15.6.md`, one file more that the sweep for control
  characters leaves out.
- **Checked by machine:** `npm run docs:lint` now follows every link and heading in `docs/pm/` and
  `PROVENANCE.md`, and every path of this repository that a guide names. Like the rest of that script it
  advises and does not fail the build.
- **No code of the product changed**, no migration, route, permission key or text of the interface.
- **Not on the documentation sites.** They publish what `site/*/manifest.json` lists. Help for people who
  use the module (`docs/user/guide/…`) is a part of its own.

As built (8.3a, taking a workspace's project data away), 2026-12-26; closed until
`PM_WORKSPACE_EXPORT` is `1`:

- **What it is.** One reader, two doors. The reader is `readPmExportPage`
  (`usecases/pm/owner-export.ts`): 51 kinds of record, contract `inflect-pm-export/1`, a page at a time by
  key, in the READ ONLY transaction it is handed. The module declares it as `PM_EXPORTER`
  (`lib/modules/pm/exports.ts`), in the shape of the CRM module's.
- **The Platform's door** (`admin/modules`, P12.2a) reads it for the workspace's OWNER in the browser, also
  once the workspace switched the module off. The module is not sold by the module yet, so it has no term and
  its grant alone decides; when 8.1 sells it, the term and its exit window apply with no change here. An
  exporter may now wait for a switch of its own (`ModuleExporter.isOpen`). The page offers a list instead of
  51 buttons, has "Everything, in one file", and waits out the read limit's 429.
- **The module's door** is "Export everything" (`admin/pm/export`, `pm.export`): a job
  (`pm-workspace-export`) makes zip files of JSON lines and a `manifest.json` that says what was read, when,
  how many rows and in which file, and what is left out and why. One a day for a workspace, one at a time;
  one that failed does not count, three asks a day at most. The files go to the Platform's store under the
  tenant's prefix, domain `exports`, and are fetched through the app: the store's own link of five minutes,
  or the bytes. They are deleted after the Platform's seven days for an export of personal data
  (`DSAR_EXPORT_TTL_DAYS`), by the nightly `pm-attachment-purge`. Asked for, made or not, each fetch and
  the deletion are in the audit trail, by counts and hashes.
- **What is in it.** Every project that was not deleted, archived ones too, with everything in it, the
  encrypted columns as text. **What is not**: what a person deleted, and what hangs from it; personal views
  and dashboards, drafts of status reports, a running timer; every token, secret, hash, store address,
  queue, counter and search index; the reason for a day off, which can be about somebody's health; and the
  bytes of files, which are listed with an address that asks for a sign-in.
- **Nothing is forgotten.** `lib/pm/export/left-out.ts` names each model and each column that is not in the
  export, with its reason; the manifest carries the models'. `tests/guards/pm-export-covers-the-schema.test.ts`
  walks the selects (`lib/pm/export/shapes.ts`) against the schema: a new model or column fails until it is
  in one or the other.
- **Private projects (8.4b)** have ONE place to change: `exportedProject` in `usecases/pm/owner-export.ts`.
  Question 36 of the plan is built on its recommended answer, the module's Owners: the module's ADMIN no
  longer holds `pm.export`, and the workspace's OWNER, whom the Platform's door asks for, is always the
  module's. The key was in no use before.
- **Bounds.** A page is 200 rows, and a page of pages or page versions ends at 8 MB of documents. A worker
  holds one part, 32 MB of text and its zip, and makes one export at a time. A run stops after three minutes
  and queues the next, which goes on from the last part stored. An export is not one instant: the manifest
  says between which two times it was read.
  Measured once on the scale seed (9 800 live items, 137 801 rows of all kinds): four parts, 10 MB, in 19
  seconds; the slowest page took 0.2 seconds, and the worker's memory grew by about 120 MB.
  The nightly plan checks (`tests/pm-perf`) hold two pages of each of the six large kinds to their indexes.
- **Runs that meet.** A run takes the export by raising its `runNumber`, and every write of it names that
  number. A part is named on the row before it is written, so its bytes are found whatever happens. The last
  part and "ready" commit together. The rights are the asker's, resolved again for each part: somebody who
  left, or lost the key, is given nothing and what was made is deleted. After five runs in a row that stored
  nothing the export is given up, and the job reports an error (`workspace export: GAVE_UP`).
- **One table**, `WorkspaceExport` (`prisma/schema/pm-export.prisma`, migration
  `20270301100000_pm_workspace_export`): CHECKs, one under way for a workspace by a partial unique index,
  no DELETE for `app_user`, the module's row policy.
- **Two releases.** An older worker knows neither the job nor the table, so the switch stays closed until
  every container runs this release. The deletion runs in a job the older one knows and asks no switch, so
  closing exports still deletes the files made.
- **Limits.** While a workspace does not hold the module its nightly jobs wait, the deletion too; nobody can
  fetch the files then. An OWNER whose workspace switched the module off reads the list of files and not
  their bytes, since the files' own routes are the module's (8.1b opened a door for them). The browser door stops at the Platform's 100 000 rows of one kind.
- **Tests.** `tests/integration/pm-owner-export.test.ts`, `pm-workspace-export.test.ts` and
  `module-owner-export.test.ts`; `tests/rendered/pm-workspace-export.test.tsx` and
  `admin-module-records.test.tsx`; `tests/unit/pm/workspace-export.test.ts`.

As built (8.4a, what somebody sees is asked about the person), 2026-12-26:

- **What it is for.** 8.4b makes a project private to its people. Until now the module knew only that a
  role sees all projects or none, so many places asked a role and never learnt who was asking. This part
  asks a person everywhere. **No project can be private yet, and nobody sees more or less than before.**
- **One rule, three questions** (`policies/pm/project-visibility.ts`): `visibleProjects(ctx, db)` is what
  the caller sees; `sightOf(db, tenantId, people)` what each of several people sees, for a job that
  writes to many; `peopleWhoSee(db, tenantId, project, people)` who of several sees a project. The
  synchronous twin `resolveProjectVisibility` is gone, so the compiler found every place that used it.
- **One place to change.** `ProjectAccessRepository.accessOf` says which projects are private and who is
  in them. It answers "none" without a query. 8.4b fills it and touches no other read of this kind.
  With nothing private the answer stays `ALL`, so the queries and their plans are the ones there were.
- **Settled with it:** the module's Owners see a private project they are not in, others do not
  (`PRIVATE_PROJECT_ROLES`, the owner's question 36 on its recommended answer). A key that names no
  project sees the open ones alone. The workspace's system user, which acts for nobody, sees all. A
  guest still sees nothing: 8.4f gives them their projects in `sightFrom`.
- **Whoever is chosen is chosen for a project.** The functions of `PmMemberRepository` that say who may be
  assigned, waited on, mentioned, asked for a review, told or mailed take the project, or answer with
  what each person sees. A change to items of several projects asks for people who see every one. Null is
  for what belongs to no project, and `tests/guards/pm-project-people.test.ts` names every caller that
  says it, and every read with a fixed `ALL`, each with its reason.
- **Asked as it is written.** The bells, the due reminders, the digest, the emails, a rule's notice and a
  filed report ask each person as the row is written, not as the act began. A live stream asks as it
  opens and again each minute, and ends as `changed` when the projects of its person did.
- **`GET pm/members?projectId=`** answers the people who see that project. The pickers ask it since 8.4d.
- **The canary** (`tests/integration/pm-project-canary.test.ts`) builds a project whose every record says
  one made-up word, and an open one beside it that says another. Everybody who may not see the first
  asks every GET of the permission table, every tool of an agent and of the assistant, every kind of live
  notice, a calendar's events, a link's preview in Slack and the live editing of a page. The Owner and the
  jobs then make bells, emails, reminders and digests of both. The word, or the id of one of its records,
  may come back nowhere. Every read must also say something of a project one may see, or stand in a list
  with the reason, so a read that broke does not pass for a safe one. Numbers are compared instead.
- **Who asks it.** A Guest and an API key limited to the other project may not see it today. For an Admin
  and a Member the test closes the project where 8.4b will read it. 8.4b replaces that stand-in with its
  own act and adds its people to `ASKERS`.
- **A new record has to join.** `tests/guards/pm-canary-records.test.ts` reads the schema: a model that
  reaches a project by a key at any distance, or by a column, has a marked row or the guard fails.
- **What it found.** Nothing leaks today, neither to a Guest nor to a limited key. What a private project
  would leak stands in `KNOWN_LEAKS` (`tests/helpers/pm-canary-asks.ts`), exactly: an entry that is mended
  fails until it is taken out, and a new leak fails at once. Six were known: rules and their log,
  webhooks and their deliveries, imports, bells rung before, what blocks a project in a filed report of
  another, and the live notices of cycles and pages. Four are new: the words beside a time entry, to
  whoever approves the week; a project's hourly rate by its id; the id of a project inside a shared view's
  or dashboard's filter; and the live notice of a shared view. All are 8.4b's.
- **Not in it:** the pages of the Platform that show the module's records (the queue of proposals, the
  agents' runs, the bell, the audit log) and the search by meaning, whose index the test does not build.
- **No migration, permission key or refusal text.** A stream and a scheduled report draft open one more
  short read transaction each, in which 8.4b's query will run.

As built (8.6b and 8.6c, the module's guides for people), 2026-12-26:

- **What came.** 79 guides for the help site. 8.6c: three step-by-step guides for moving here, from Jira,
  from Linear, and from Asana or any CSV file (`docs/user/how-to/projects/`). Each says what does not come
  over and where the person reads the count of what was left out. 8.6b: one guide for each page of the
  module, `docs/user/guide/projects/` for the pages of the work and `docs/user/guide/projects-settings/` for
  the settings, each folder a section of the manual (`site/users/manifest.json`).
- **Pages that have a guide: all 76.** The 49 under `/pm`: home, the inbox with its notification preferences
  and linked accounts, my time, timesheets, time totals, work items, one item, projects, one project with its
  status, status reports, one report, milestones, one milestone, pages, checklists (the list, a new one, the
  records), intake and recipient lists, the Roadmap, goals, one goal, initiatives, one initiative, analytics,
  one dashboard, workload, pages, one page with its versions and its print, checklists, one checklist, a new
  one, the records, one record, automations with their log and analytics, cycles, one cycle, views, intake,
  forms, one form, search. The 25 under `/admin/pm`: the overview and every page it leads to. The two that
  people outside see: a public form and the page that confirms an address.
- **Pages that have no guide: none.** A page added later needs one, in the folder of its section and with a
  `route:` of its own. Nothing fails without it.
- **Where the words come from.** A label is quoted by its key in `messages/en.json`, so a renamed button
  renames itself in the guide, and a key that goes stops the site's build. Limits, roles and what follows an
  act were read from the code. Roles are the module's (Owner, Admin, Member, Viewer), said once in the guide
  of the home page.
- **What stands behind a switch says so**: imports and each of their two trackers, files, calendar sync,
  Slack, public forms, requests by email, search by meaning, the export. The guide names no setting: it sends
  the reader to whoever runs the installation.
- **The docs accuracy test** reads prose for words of unshipped work, "roadmap" among them. It now leaves out
  the key of a label and the address in `route:`, as it did link targets and code; a page of the module is
  called Roadmap.
- **English only**, like the rest of the help site; the labels are the English ones.
- **Not published before the launch.** The help site is public and the module is not launched, so its guides
  stand in `heldSections` of the site's manifest: the build checks every label, route and link in them and
  writes none. Publishing them is a line of 9.2's list (`docs/docs-site.md`, "Held pages"). Whether they go
  out earlier is the owner's question 47.
- **What the next parts owe the guides.** 8.2 adds first steps to the home page, 8.3b a role from a directory
  group, 9.1 a feedback button, 8.4 private projects. Each changes a page that has a guide now.
- **No code of the product changed**, no migration, route, permission key or text of the interface.

As built (8.2, the first steps, a sample project and the time to the first item), 2026-12-26:

- **What a person gets.** On My Work, above everything, five first steps: a project, a work item, people, an
  import, a view. Each is ticked off once the thing exists, whoever made it, and leads to where it is made
  until then. Under them, for whoever may, a button makes a sample project.
- **Who sees which step** (`policies/pm/first-steps.ts`): only somebody who may do it, asked with the act's
  own predicate. People asks the Platform's `admin.members`, because inviting is the Platform's act; the
  import also asks the deployment's switch. Whoever creates no work item, a Viewer or a Guest, sees no card.
- **Gone for good.** The card ends for one person when all of their steps are done or they close it: a row in
  `pm."FirstStepsEnd"`, written once and deleted with the membership. That row is read first, by its key. Only
  without it is the workspace asked, in one statement of `EXISTS` questions, which has a plan check. A read
  that fails is logged and the page shows its lists without the card.
- **One way of showing first steps.** The Platform had a card for it, `ChecklistCard`, which nothing used. It
  now renders a step's `href` as a link and takes its words from the caller, so it can be translated.
- **The sample project** (`usecases/pm/sample-project.ts`, the plan and its words in `src/lib/pm/sample/`):
  nine work items with three sub-items, a cycle that is the current one, four dependencies, a milestone, a
  checklist and a page that explains the rest, in English or Bulgarian by the language the person reads. It
  is made in one transaction through the functions a person's own acts go through. Its dates are counted from
  the day it is made, so none is over, and none falls on a weekend.
- **Whom it is for.** The module's Owners and Admins, in person: it asks the keys to manage, to create a
  project and to archive one, so nobody makes a sample they could not delete. One at a time; a second is a 409.
- **Making it tells nobody.** No bell, no email, no rule and no webhook (`sayNothing` in
  `automation-events.ts`). The one item with somebody's name is the asker's own and has no date, so no
  reminder comes from it. What somebody does in the sample afterwards is ordinary work, and so are its
  dates to a rule of the whole workspace that waits for one.
- **It says what it is** in its name, its first item, its page and a notice above its items
  (`SampleProjectNotice`). A project has no description here. The notice holds "Delete the sample project",
  the only button that deletes a project: for every other one, deleting stays the API's.
- **It leaves nothing behind.** It has a team of its own, because a cycle belongs to a team and may overlap no
  other of its cycles. The purge after 30 days takes the team too, unless another project was put into it.
  `Project.isSample` is written when the project is made and never changed; a trigger holds that, because the
  purge trusts it. Its items count neither as first steps nor as the first item, and a new work item starts in
  a real project before the sample.
- **The page's body** is written by hand as the editor would store it, because a route may not load the editor.
  `tests/unit/pm-sample-project-page.test.ts` holds it to the collaboration server's own projection, and
  `tests/guards/pm-page-content-write-seam.test.ts` says that no other page starts with a body.
- **The metric** `business.pm.first_item` counts a workspace once, by the time from the grant (or from the day
  the workspace was made, where that is later) in four ranges, and by whether the item was made here or came
  with an import. It names nobody (`docs/observability/06-business-kpis.md`).
- **One migration** (`20270302110000_pm_first_steps`): a column with a constant default, a table and a
  trigger. The previous release runs beside it.
- **Not in it.** After a person closes the card, nothing offers them the sample project again, and an end
  cannot be taken back. Nobody but the person sees that they closed it.

As built (8.3b, a role in the module from a directory group), 2026-12-26:

- **What it is.** A group mapping on the Microsoft Entra page names, beside the workspace role, a role in
  Islestone: Admin, Member, Viewer or none. The page shows it where the workspace holds the module, in the
  add row and as a picker on each mapping, with the rule in words above the list.
- **The rule** (`usecases/module-roles-from-groups.ts`). Of a person's groups that name a role, the highest
  priority decides, and at the same priority the role that may do more. It is decided apart from the
  workspace role: a group that names none says nothing about it. Somebody whose groups name none any more
  has the default of their workspace role again (decision 817). A role given by hand stands; set back to
  "Default" on the members page, the groups decide again.
- **Otherwise than the workspace role,** which the last matching group leaves behind when somebody leaves it,
  and which a mapping sets over a choice made by hand. Here what a group gave goes with the group, because the
  default is always there to fall back on, and an exception an Owner made for one person is not undone at
  the next sign-in.
- **Never the module's OWNER or a GUEST**: the schema, the writer and a CHECK on each of the two tables. The
  workspace's OWNER and the confined roles are not asked about.
- **Who gave a role** is `TenantModuleRole.groupVersion`, the `version` a group's write made. The role is a
  group's while the two are equal. This is the second column the plan did not have: without it nobody could
  tell a role to take back from one to leave alone.
- **When.** At a Microsoft sign-in from the workspace's own directory and allowed domains, once every group
  was read; where nothing is mapped it costs one read. And at a SCIM push, at once, under two limits: a push
  knows only the groups the provider pushes, so it decides nothing while another mapped group exists that
  it does not push; and it never gives the module's ADMIN (`SCIM_GROUP_PM_ROLES`), nor touches a workspace
  admin, because whoever holds the SCIM token can push a group of any id.
- **Who maps.** `admin.manage` for the page, and for whatever changes what such a mapping gives the members
  page's rule (decision 818): `admin.members` and a person. To name a role the workspace must hold the module.
- **One writer still.** `module-roles.ts` writes both kinds through one conditional write; the census test
  names the callers of each. Every change is `MEMBER_MODULE_ROLE_CHANGED`, with the groups that decided it.
- **One release, not two** (migration `20270302120000_module_role_from_directory_group`, two nullable
  columns and two CHECKs). An older container beside this one reads neither column: it gives no role from a
  group, which the next sign-in on a new one mends, and a role it writes by hand raises `version` and leaves
  `groupVersion` behind, so it counts as a person's. A test writes what that container writes.
- **Limits.** A mapping always gives a workspace role as well, so a group made only for Islestone needs a low
  priority. Making the workspace role optional would be a value the older release cannot read. Nothing
  changes between sign-ins without SCIM. The members page does not say which roles a group gave; the audit
  log does.
- **Tests.** `tests/integration/module-role-from-groups.test.ts`, `tests/unit/entra-module-role-sync.test.ts`,
  `entra-role-mapping.test.ts` and `module-role-layer.test.ts`,
  `tests/rendered/entra-group-mappings-module-role.test.tsx`.

As built (9.1, "Send feedback" and the weekly numbers), 2026-12-26:

- **"Send feedback" is a link, not a post.** A button on the module's home opens a short dialog that says
  what is sent, and from it the form at `PM_FEEDBACK_FORM_URL` in a new tab. The plan has the app post to
  the form. A public form takes a post only from its own page, with its signed token, three seconds and a
  proof of work, and refuses one from another site: posting from here would mean a way around our own
  protection. And on the form's page the person sees everything that goes out.
- **Nothing is added.** The address is used to the letter, `referrerPolicy` is `no-referrer`, and the
  environment refuses an address with a query, a fragment or an account, since each could carry something
  the dialog does not say. With none named the server passes no address and there is no button.
- **The weekly numbers** (`usecases/pm/weekly-numbers.ts`): items created and done, active people,
  proposals approved and refused, and how far forecasts were off, of the last whole week in UTC, over every
  workspace that holds the module. Definitions: `docs/observability/06-business-kpis.md`.
- **How far forecasts were off** is not what people asked, because no forecast is stored. It
  is the replay the product shows as a forecast's own record: each team's next ten items, forecast as of
  every Monday of the last year, those whose tenth item was done in the week, against the day as likely as
  not. The median over the deployment, and how many there were.
- **One job of the Platform's, `module-weekly-numbers`,** not the plan's `pm-weekly-numbers`: a `pm-` job
  runs for one workspace, and people are counted once over all of them. Each workspace is read as its
  system user in its own tenant context; one that cannot be read is left out and counted as failed.
- **Gauges, reported for one day after the count.** A counter that grows once a week in a process replaced
  more often than that reads as no growth. After a day they stop, so two weeks never stand side by side;
  the panels read six days back. Five names in `business-metrics.ts`, four panels in the KPI dashboard.
- **Numbers only.** The metrics, their log line and the job's result name no workspace, team or person; ids
  of people are held while they are counted. A workspace that could not be read is named by its id in a
  warning, as other jobs do, and none of its numbers with it. Nothing is stored, so there is no
  migration, no table and no row to delete, and nothing leaves the deployment.
- **Proposals are counted by the Platform's door** (`countAnsweredModuleProposals` in
  `usecases/module-agent-proposals.ts`), since a module does not touch the engine's tables.
- **Limits.** The week is UTC's for everybody. People who only read are not counted, as in DAU. At most 200
  teams of a workspace are replayed. Nobody is told the numbers: they are on the dashboard and in the log.
- **Releases side by side.** An older worker does not know the job and fails it; the queue tries three
  times, and at worst one week has no mark.
- **Tests.** `tests/integration/pm-weekly-numbers.test.ts`, `tests/unit/pm/weekly-numbers.test.ts`,
  `tests/unit/security/plain-web-address.test.ts`, `tests/unit/observability/pm-weekly-gauges.test.ts`,
  `tests/rendered/pm-send-feedback.test.tsx`.

As built (9.2a, where a customer reaches support), 2026-12-31:

- **One setting for every product** (`SUPPORT_EMAIL`, decisions 855 and 867). The root layout hands it to
  every page (`SupportEmailProvider`), so the sign-in page and the error pages have it too, where somebody
  stuck has no account menu. Unset, nothing is shown: the mailbox comes first.
- **Where.** "Contact support" in the account menu, a line under the sign-in form, on the "no access" page
  and on both error pages, and the last line of the five emails the product itself sends: verify an
  address, reset a password, an invitation, a guest's place in a project, a reset second step. An email of
  a workspace carries none, because its reader's questions are for that workspace.
- **An error's number goes into the subject,** so support can find the fault without asking. Nothing else
  is filled in, no name, workspace or page.
- **Limits.** The page shown when the whole app fails to load (`global-error.tsx`) stands outside the root
  layout and names no address. The verify and the reset emails are in English only, as they were.
- **Tests.** `tests/rendered/contact-support.test.tsx`, `tests/unit/support-line.test.ts`,
  `tests/unit/invite-email.test.ts`, `tests/unit/project-guest-email.test.ts`, `tests/unit/env.test.ts`.

As built (9.2b, the way to the status page), 2026-12-31:

- **A second setting beside the support address** (`STATUS_PAGE_URL`, decision 870). "Service status" stands
  in the account menu and in the same line under the sign-in form, on the "no access" and on both error pages.
  Either is shown without the other; unset, it is nowhere. The page is made by the owner, the steps are in
  `docs/deployment.md`.
- **A plain https address,** held by the check "Send feedback" already had, now under a name of its own
  (`src/lib/security/plain-web-address.ts`).
- **Limits.** The emails do not name it. Neither does the page shown when the whole app fails to load
  (`global-error.tsx`). When the server itself is down nothing of ours can lead there, so the address belongs
  in what customers are given at the start.
- **Tests.** `tests/rendered/contact-support.test.tsx`, `tests/unit/security/plain-web-address.test.ts`,
  `tests/unit/env.test.ts`.

As built (9.2c, a launch day in small), 2026-12-31:

- **How many at once** is decision 871: 50 workspaces with 200 people. Until then nothing had measured it:
  the nightly run times one person, then ten in one workspace.
- **A seed of many small workspaces** (`npm run seed:pm-scale -- --shape launch`): fifty of six members and
  1,000 items, four members of each able to sign in.
- **People who do what people do** (`npm run perf:pm-launch`, `scripts/pm-perf/launch.mjs`): each signs in,
  keeps the stream open that tells a page of changes, and takes a turn every ten seconds or so, one in nine a
  change. How often what is a guess in one table (`TURNS`), to be replaced by what the first weeks show.
- **It fails** when fewer than 995 of 1,000 answers are what was asked for, or when 95 of 100 waits of a kind
  took longer than two seconds for a page, one for a read or a change, three for a sign-in.
- **`PM launch load`** runs it every Sunday at that size, and by hand at another.
- **The first run did not hold,** on 31 December 2026 on a GitHub machine: half of the pages took between two
  and five seconds, and 13 of 6,020 answers failed. One server process does all the work, on one processor at
  a time, and it was at its limit while the machine was a little over half busy. The next parts (9.2d to 9.2f)
  make each turn cost it less.
- **Tests.** `tests/unit/pm/launch-load.test.ts`.

As built (9.2d, one request asks once who is asking), 2026-12-31:

- **What the first run showed.** Half of what a small read asked the database was who is asking: the
  permission check, the module check and the route each asked for the person, the workspace and the modules
  held, up to three times a request.
- **One answer a request** (`src/lib/server/request-module-access.ts`). The first answer goes with the
  request, for that request and no other. Nothing is remembered from one request to the next, so what is
  withdrawn counts from the next request on, as before.
- **One statement for a transaction's settings** (`src/lib/db-context.ts`, `tenant-context.ts`). The role,
  the workspace, the person and what else row-level security reads were bound one statement each.
- **What it does not do.** No answer about a person's rights is kept in the process or in Redis: that would be
  a second place where a right is withdrawn late.
- **Tests.** `tests/unit/request-module-access.test.ts`, `tests/integration/tenant-context-binding.test.ts`,
  `tests/guards/request-module-access.test.ts`.

As built (9.2e, a screen asks the server for less; #7026), 2026-12-31:

- **Several reads in one request** (`GET pm/together`). What a screen reads at one moment goes out as one
  request. Each read goes through its own route with all of its checks and gets its own status and body back;
  `src/lib/modules/pm/contract/reads-together.ts` lists which may, and none that writes, streams or belongs to
  a visitor from outside. The browser gathers them by itself (`src/lib/pm/reads-together.ts`): a read that is
  alone keeps its address, and a server that does not know the request gets each read as before. For a
  signed-in person only, 24 reads at most, charged by the number of reads (`docs/rate-limiting.md`).
- **No page is fetched before anybody follows its link** (`src/components/pm/links.tsx`). Each link of the
  module fetched the page behind it when it came into view, two requests a link.
- **A link in a row acts alone,** in every table of the product. A click on a project's name opened its page
  twice, once by the link and once by the row; with Ctrl held it opened a new tab and left the list as well.
  Where a click selects the row, one on its link no longer does.
- **A ticked row of a long list shows its tick.** Above a thousand rows the table draws those in sight, and a
  changed selection did not reach them until they were scrolled away and back.
- **A page's placeholder is drawn in the browser** (`src/components/pm/skeletons.tsx`). It was 38 KB of every
  page's answer, more than the page.
- **A page's timings go out together,** four to eight to a request, and at once when the page is left.
- **How earlier forecasts held is worked out only for the details,** some fifty forecasts each time. The summary on a
  project's page asks without it (`record=0`); the release before takes that word already.
- **What a screen costs the one server process,** in milliseconds of its main thread, measured on one machine
  before and after this part and the next one:

  | | requests before | after | ms before | after |
  |---|---:|---:|---:|---:|
  | arrive on My Work | 28 | 12 | 291 | 191 |
  | open a project | 25 | 4 | 238 | 79 |
  | open an item | 20 | 5 | 170 | 70 |
  | list to board | 6 | 1 | 98 | 51 |

- **The load runs ask what a browser asks** (`scripts/pm-perf/screens.mjs`), recorded from the built app. A
  test holds it to the list above.
- **Tests.** `tests/integration/pm-reads-together.test.ts` compares every read alone and together for an
  owner, a viewer, a guest and a private project; `tests/unit/pm/reads-together.test.ts`,
  `tests/rendered/pm-reads-together.test.tsx`, `tests/rendered/data-table-row-link.test.tsx`,
  `tests/guards/pm-links-fetch-nothing-ahead.test.ts`.

As built (9.2f, an address finds its route at once), 2026-12-31:

- **Next.js finds a route by trying the pattern of every dynamic route in turn.** The product has 2,271 of
  them and the module's stand near the end, so each of its requests tried about 1,500: a quarter of the time
  of a small request, on the one thread that serves everybody.
- **A patch of `next`** (`patches/next+16.5.3.patch`, `resolve-routes.js`): a tree of the routes by the parts
  of their addresses says which can fit, three at most, and Next tries those alone and in the same order.
  Whether one fits is still decided by its own pattern. In development every route is tried, as before.
- **An update of Next** stops at `npm ci` when the patch no longer fits; `docs/dependency-risk-review.md`
  says what to look at.
- **Tests.** `tests/guardrails/next-route-lookup.test.ts` runs the patched code over every route of the
  product and compares it with trying them all.

As built (9.2g, a copy to test the security of; decision 874), 2026-12-31:

- **A throwaway copy on one machine** (`docs/security-copy.md`): its own database, secrets and certificate, the
  people and workspaces of the main seed, and no port open to the network. Nothing of this kind is run against
  production.
- **Two agents that only read,** one in Islestone's workspace and one in the compliance product's, each with the
  tools that take a person's or another agent's words (`scripts/security-copy/targets.ts`).
- **A scope file for Scanent,** written by a command and signed by a person. The command signs nothing, and the
  guide says why the approver's key stays out of the copy.
- **Not in it yet:** guests, public links and files are made by hand once the copy runs; the assistant is off,
  because it costs money. Scanent itself does not test them so far.
- **Tests.** `tests/unit/security-copy.test.ts` holds each tool to the agents' registry, the settings to what a
  production server starts with, and the scope to the copy alone.

As built (9.2h, a request asks the database less), 2026-12-31:

- **What the launch load ran into.** With 200 people in 50 workspaces the one server process spent its time on the
  number of questions to the database, about 110 for each turn of a person, not on pages or on slow statements.
- **Who is asking** (`src/lib/tenant-context.ts`, `src/lib/server/gate-facts.server.ts`). The seven facts the gates
  need beside the membership (module roles, grants, opt-outs, subscriptions, sign-in rule, edition) come in one
  statement and travel with the request's context. The gates decide as before, on the same facts; a caller without
  them reads its own. An offer that a build does not know still fails the read.
- **Reads that come one after another share one read-only transaction** (`src/lib/db/shared-read.ts`,
  `readsInTurn`). Only `GET pm/together` runs its reads so. They join only when workspace, person, modules and
  options are the same, never two at once, and never one older than a second. A write lets go of it first, and so
  does whatever asks the database by another way between two reads (the record of a refusal, the check of a
  sign-in code), so that a request holds one connection at a time (`endSharedRead`).
- **An answer asked twice in that transaction is asked once** (`onceInRead`): which projects are private to the
  person, and whether the item may be seen. A transaction that writes asks each time.
- **A list of work items is two statements** (`WorkItemBesideRepository`): the items, and one that brings what
  stands beside them for the whole page (labels, field values, repeat, review, the agent's session, the number of
  files). It was up to ten, and a board asks for a list a column. A firm's name is sealed, so it is read apart, and
  only for a page that names one.
- **What a screen asks within a moment goes out together.** The browser gathers for 20 ms (`GATHER_MS`) instead of
  none: the parts of a page, a board or an item ask within 4 to 15 ms of each other. A page's watch and the pages
  below it travel along now.
- **Smaller reads.** A repeat no longer reads the whole item, the people of a workspace are read once instead of
  once for each status, and the first steps fetch no page before anybody opens it.
- **People arrive over five minutes in the load test,** not one: a sign-in checks the password twice on purpose,
  close to half a second of a processor (`scripts/pm-perf/launch.mjs`).
- **The launch load holds** with it, also with the app held to production's 1.5 processors and 2 GB: 95 of 100
  pages within 0.6 seconds, lists and changes within 0.3. On GitHub's slower machine it holds too, with little to
  spare for a change (0.97 of one second). A turn of a person is about 56 questions to the
  database. The figures, and what happens when 200 people sign in within one minute, are in
  `docs/sizing.md`.
- **Tests.** `tests/integration/pm-work-item-rows.test.ts` compares the second statement with the relations; `tests/integration/gate-facts.test.ts` holds the one statement to what the tables say,
  `tests/unit/shared-read.test.ts` the sharing, and `tests/integration/pm-reads-together.test.ts` compares every
  read alone and together for an owner, a viewer, a guest and a private project.

As built (9.2i, an item's details ask the database less), 2026-12-31:

- **Why.** With 9.2h the launch load held on GitHub's slower machine too, but 95 of 100 changes took up to 0.97 of
  the one second they may. A change answers with the item's details, which were read relation by relation.
- **An item's details are three statements** (`WorkItemRepository.getById`): the item, what a list shows beside it
  (`WorkItemBesideRepository.of`), and what the details alone show (`detailsOf`: the names of its project, state,
  type and labels, its live parent, and how many sub-items, comments and watchers it has). It was up to twelve.
  Opening an item, changing it, moving it and placing it anew all read them.
  They carry up to 200 labels, not a list's twenty: a repeat's copy takes its labels from here.
- **A new item's row** comes back in two statements instead of up to six.
- **The counter of a project's item numbers leaves no audit entry of its own.** It went up by one with every new
  item, and each time an entry was written beside the item's own, which say who made it, when and as which number.
- **Tests.** `tests/integration/pm-work-item-rows.test.ts` compares the details with the relations they replace.

As built (8.4b, a project can be private and every read knows it), 2026-12-26:

- **Readers only.** `Project.isPrivate` and `ProjectMember` exist, and every read asks them. In this part no
  route, use case or button wrote either; 8.4d's act came a release later, because an older container would show
  a private project to everybody.
- **The rule.** A private project is seen by its people and by the module's Owners (`PRIVATE_PROJECT_ROLES`,
  the owner's question 36 on its recommended answer). An API key sees one only when its list names it, within
  what its person sees. `ProjectAccessRepository.accessOf` reads the two tables and nothing else does
  (`tests/guards/pm-project-people.test.ts`, its fourth rule). It asks a partial index of the private
  projects first, `"Project_private"`; with none the answer is `ALL` and every query is the one it was.
- **`ProjectMember` has no level yet.** The plan's column says what a guest may do, which is question 37 and
  8.4f. A column nobody reads would have been a decision taken early; 8.4f adds it with a default.
- **What everybody reads hears nothing of it.** The rules, webhooks, date rules and schedules of the whole
  workspace leave its events and items out; its own go on. A chained rule, a run by hand and "Test" ask again
  (`OUT_OF_SCOPE`). A private project's rule may not call the workspace's webhook (`WEBHOOK_OF_WORKSPACE`).
  An item or a page moved out of it says `unseen-project` for where it came from, in a webhook's body and in
  a run's log, and a live notice names the project one sees alone.
- **What names it says less** (`domain/pm/unseen-projects.ts`). In a shared view, a widget or a workspace
  rule its id reads as `unseen-project`, which matches nothing; a save puts the id back where it stood. The
  filter is never read without the project, which would show more than the maker asked for.
- **Counted, not named.** A filed report counts the items its reader may not see (`withItemsUnnamed`); what
  is stored and its hash do not change, and a new draft stores only what everybody who sees the report's
  project may be told. A week of time keeps when, how long and whether it is billed (`entriesFor`), also for
  the person's own entries. The workload adds the hours up and the sheet says them as `otherProjectsMinutes`;
  it offers no way to move such work.
- **Bells.** The Inbox and the digest ask the project of the kinds whose record they do not read
  (`projectsOfBells`). `finishBellsOfProject(ctx, projectId, userIds)` marks the bells of people who lost the
  project done, so the Platform's bell drops them too. 8.4d's clean-up job calls it.
- **Slack.** No preview of a private project's item, whoever posts it: a channel holds people who are not in
  it. Its own rules still post to the channels they name, which 8.4d's dialog says.
- **Leaving.** A removed member leaves every project (`PROJECT_MEMBERS_REMOVED_ON_MEMBER_REMOVAL`, a count).
  A purged project that keeps its hours keeps its flag and its people, so its name reaches nobody new.
- **The canary** has no list of known leaks any more, and two askers more: a Member who is in the project,
  who must be told of it wherever they are told of the open one, and a key with no list. Three answers may
  name a record by its id and no word: the other end of a relation, that a relation was added, and an entry
  of a week.
- **What outlives the access is asked again.** An upload lives a day: its next chunk, and the file it would become,
  ask whether the place is still open to them (404), and stopping it is always theirs. The stored PDF of a
  drawing is one file for everybody, so it names what those who read the canvas may all know, not what the
  person who asked for it sees. An item that came out of a private project says that a rule was at work on it
  and not the rule's name, and a milestone moved in a calendar after the project closed to its owner has no
  name in the bell. A state's delete that a review holds counts the items one does not see and names no key,
  and another project's milestone, given by its id, is named only to those who see that project.
- **What it costs.** With nothing private, one read of an empty index: 0.8 ms and one page, with 10 projects
  as with 2,010. Every plan of the 159 checked queries is the one it was, compared with 8.4a's on one
  database. With private projects, on the scale seed (10,000 items in ten projects, five of them private;
  medians):

  | | none private | 300, in none | 300, in all but one | 2,000, in none | 2,000, in all but one |
  | --- | --- | --- | --- | --- | --- |
  | The question | 0.8 ms | 3.6 ms | 5.0 ms | 10.1 ms | 16.4 ms |
  | List, the workspace | 19.6 ms | 9.6 ms | 13.3 ms | 15.2 ms | 26.3 ms |
  | List, one project | 18.1 ms | 21.7 ms | 21.3 ms | 22.6 ms | 42.6 ms |
  | Board column, one project | 18.5 ms | 14.3 ms | 16.9 ms | 24.7 ms | 37.8 ms |
  | Board column, the workspace | 12.7 ms | 17.1 ms | 21.9 ms | 14.9 ms | 40.1 ms |

  Two thousand ids in a query are what costs in the last column, so 8.4d's limit is the plan's 2,000. For an
  Owner the question costs no query.
- **Contracts.** `inflect-pm-export/1` gains `isPrivate` and `people` on a project, before the switch opened.
  A webhook's delivery and the week's sheet gain a field each. No permission key changed.
- **8.4c:** the queue of proposals, `reliedOn`, the agents' runs and the audit log's words, before 8.4d.
- **8.4d:** the act and its limits; the bells, the `access` notices, the calendars and the clean-up of
  assignees, reviewers and watchers for whoever loses a project; the pickers with `projectId`; moves in and
  out; a template made from a private project; and these words: the workspace's rules and webhooks do not
  hear it, its own rules go on posting to Slack, a delivery queued while it was open still goes out, a
  workspace rule that makes items in it goes on.
- **Tests.** `tests/integration/pm-private-projects.test.ts` (the migration, who is in a project, what the
  workspace hears, settings, hours, bells), the canary, `tests/unit/pm/unseen-projects.test.ts`, and one plan
  check more: a page of the bells of fifty people who lost a project, and what they name.

As built (f5, a project is deleted and brought back on a page, and its page leads to its requests), 2026-12-26:

- **Delete.** Settings → Projects has "Delete" beside "Archive", for a live and an archived project, on the
  key the route always asked (`pm_projects.archive`: Owner and Admin). It types the key prefix, as archiving
  does, in a dialog with a red button (`TypedConfirmModal`, `tone="danger"`): what goes with a project is
  more than an undo toast's few seconds can take back (`CLAUDE.md`, Epic 67).
- **"Deleted".** `GET /pm/projects/deleted` (new, the same key) lists who deleted each project, when, and
  until when it can come back; "Restore" brings everything back, an archived project as archived. A private
  project is listed and restored only by whom it would be shown to (`deletedProjectVisibilityWhere`), and
  the canary asks the list. Somebody who has left is "Former member". What the purge leaves of a project with
  recorded time is in no list.
- **Thirty days are thirty days.** `DELETED_DAYS` is one number for the purge, the list and the texts. A
  restore after them is now a 404, where it worked until the night's purge came: the purge takes a large
  project in several transactions, so one that is due could come back with half of its items.
- **What holds a team.** The refusal (409 `TEAM_HAS_PROJECTS`) names the first three projects its reader sees
  (live, then archived, then deleted ones with their last day), counts the others, and counts the private
  ones they may not see without a name. When only deleted ones are left, the page says to wait and not what
  to delete. A team that only purged projects named goes, as before.
- **No move to another team.** The old sentence said "Move or delete its projects first", and nothing moves
  one: Islestone's plan left the move out of its first version (`PROJECT_TEAM_FIXED`) and nobody took it up
  or decided against it. It is not small. Each item holds its project's team, its state's team and its
  cycle's team by foreign keys that are checked at once, so a project and all its items, deleted ones too,
  would have to change in one statement; every item writes a row of its history by trigger; states, cycles
  and labels of the old team are named by id in rules, saved views, dashboards, item templates, import
  mappings and proposals that wait; and the estimate's unit and the team's working calendar change what the
  numbers and dates say. The sentence now says that it cannot be done. Whether to build it is the owner's
  question.
- **Requests.** A project's page has "Intake" for whoever reads requests, with the number of new ones. The
  number is read after the page, by the count route with `?projectId=`, so the page waits for nothing; when
  it cannot be read there is only the link. Under row-level security the count read every request a project
  ever had, because comparing an enum is not leakproof: 33.5 ms and 892 pages for 20,000 requests with 20 new
  ones. The partial index `IntakeRequest_waiting` holds the new ones alone, and the query says the status as a
  literal so that it answers: 0.07 ms and 21 pages. Settings → Intake uses the same count.
- **The sample project** (8.2) is an ordinary project here too; its texts no longer say that only the API
  brings it back.
- **Guides.** Projects, teams, a project and its requests; Modules (it said the process canvas is the only
  module, and says now who gives and switches off the others, and how records are taken away) and Members (the
  column of the module's role, and which role follows from the workspace's).
- **Tests.** `tests/integration/pm-deleted-projects.test.ts`, `tests/rendered/pm-deleted-projects.test.tsx`
  (English and Bulgarian, with axe), `pm-project-tombstone.test.ts`, `pm-intake.test.ts` (the index and the
  count), the canary, and the plan check of the queue and the counts.

As built (f6, the Status page's moved due dates have an index of their own), 2026-12-26:

- **What was wrong.** The nightly plan check read 3,005 buffers for "status: a project's moved due dates" where
  7.4a had measured 871, with a budget of 1,800. No code had made it slower. The read had no index for its
  question: it took every row the project recorded in the period and threw nine in ten away. On the
  10,000-item seed that is 2,344 rows for 231 moves. What this costs depends on which of two plans Postgres
  picks, and they are nearly equal in its estimate: an index scan reads one page a row, a bitmap scan one page
  a page. Its choice hangs on how far the table's rows lie in the order of their workspaces (`pg_stats`,
  `correlation` of `tenantId`): from 0.9 up the first, at 0.8 and under the second, tried on one database. That
  one seeding run leaves the rows in another order than the next is what follows from it; the nightly's own
  database was not looked at.
- **What mends it.** A partial index, `"WorkItemTransition_due_date_moves"` on `(tenantId, projectId, at)`, of
  the rows in which a due date moved and which are not an item's making. The read finds the moves and nothing
  else, whichever plan is picked. The query is the one it was: its line is the index's, word for word.
- **The numbers,** in buffers (3,007 and 892 by the plan check, the others by `EXPLAIN`). "Without, bitmap" is
  the plan Postgres may also pick:

  | | rows of the period | moves | without | without, bitmap | with |
  | --- | --- | --- | --- | --- | --- |
  | 10,000 items, one project of ten | 2,344 | 231 | 3,007 | 896 | 892 |
  | 100,000 items, a project of 4,211 | 9,636 | 960 | 14,590 | 5,985 | 5,806 |
  | 100,000 items, the largest, 20,000 | 43,180 | 4,750 | 58,801 | 19,639 | 19,858 |

  What is left is the second half of the question, the item as it is now, at five pages an item. It grows with
  what moved, not with what happened.
- **The budget** stays 1,800 at 10,000 items. At 100,000 it goes down from a guess, 36,000, to 12,000, so the
  old plan would fail there too. That size was measured on a seed of the items and their record alone.
- **What it costs.** 11 MB beside the 113 MB of the index it stands next to, at a million rows. A write that
  moves no due date adds nothing. No other checked query's plan uses it.
- **The migration** reads the table once and holds off item writes for that long. It waits for its lock without
  a limit: a migration that gives up is recorded as failed, and the application then does not start until
  somebody repairs it by hand. Prisma 7 sends a migration statement by statement, each in a transaction of its
  own, so `SET LOCAL` in a file has no effect and a file that fails half way leaves its first half behind.

As built (8.5, on a phone), 2026-12-26:

- **The product can stand on a phone's home screen** (`src/lib/app-manifest.ts`,
  `src/app/manifest.webmanifest/route.ts`). The manifest is the whole product's: its name, its ground and its icon
  in two sizes, with one drawn for a launcher that cuts its own shape and one for iOS. Before it the Platform had
  an SVG icon, a favicon of one pixel and a CSP that already let a manifest through.
- **Who links it.** The signed-in layouts and the sign-in page, by name. A page that somebody opens by a link of
  its own (a trust centre, a shared audit pack, a questionnaire, a request form) does not: saved to a home
  screen with this manifest it would open the sign-in page.
- **Its language stands in its address** (`?lang=bg`), because a browser asks for it without cookies. `id` keeps
  it one app in both. On a host of the audit edition it bears that edition's name.
- **"New work item"** is its one shortcut, there only where the deployment opens the module to some workspace. It
  leads to `/tenants/new-work-item`, which finds the person's workspaces that hold the module in full: one opens
  My Work with the dialog up (`?create=1`, the Platform's `useCreateQueryParam`), several ask which, none leads to
  the front door without a word about a module. My Work opens the dialog only for somebody who may create and
  where a project is live. A path and not a query, because sign-in and the second factor bring a person back to
  the path alone. A second factor that one workspace asks for by itself still drops `?create=1`: the person
  then stands on My Work.
- **No service worker.** Nothing of a workspace is kept on the device.
- **"Skip to content"** is the first thing Tab reaches in the workspace's and the organization's shell, seen only
  while it has the focus. `AppShellFrame` holds the link and takes its words from the host, like all its text. It
  moves the focus to `<main>` itself, so no `#…` is left in the address.
- **Touch targets of 44 px**, on a touch screen only: the four tab strips of the module, which are one component
  now (`SectionTabs`); the links from a project to its other pages (`PROJECT_LINK_CLASS`, one class for five
  copies); a page's title and its Up and Down in the tree; the copy button of a form's link; the line that opens
  a description (`ItemTextPrompt`); and the Platform's own tabs of a record (`EntityDetailLayout`), of a panel
  (`PanelTabs`) and its date field.
- **Left at less than 44 px, on purpose:** the arrow at the end of a tab strip that scrolls (24 px, what WCAG 2.2
  AA asks; wider, it would take the taps of the tab beneath it) and the seven day cells of a time-off form
  (40 px at 360).

As built (8.4c, what the Platform shows of a private project), 2026-12-26:

- **One question, asked by the Platform of the module.** `src/lib/modules/pm/record-scopes.ts` is PM's
  declared hook (registry `record-scopes.ts`, contract `record-scope-types.ts`, a reviewed seam):
  `hiddenFrom` answers the projects a reader may not see, `placeOf` where a proposal belongs. Its one reader
  is `usecases/module-record-visibility.ts`, and `tests/guards/module-record-visibility-readers.test.ts` holds
  that every server file that reads runs, proposals or the decision log asks it, or is named with a reason.
- **With nothing private nothing changes:** one read of an empty index, of the private projects in a workspace with
  the module and of the runs of modules (`WorkflowRun_of_a_module`) in one without, and every query and answer is
  the one it was. The columns ship filled by nobody's action.
- **The queue of proposals.** `AgentProposal.moduleRecordId` and `moduleScopeId` are written with the proposal,
  from its payload, while the item is held `FOR SHARE`, and move with the item (`moveModuleProposals`). So a
  proposal is where its item is NOW. An item that would stand beneath another goes where that one is, whose
  title it quotes. A row without the project (every one written before this release) is shown, once a project is
  private, to those who see every project. Nobody can approve, reject or audit what they do not see: 404.
- **`reliedOn`.** A plan is read again for each reader (`plansShown`, the action's `shownTo`): an item they may
  not see is a line that says so. A drafted answer did that since 7.8a. The quarantine page prints a payload
  whole, so there both are what the review would show of them, once something is closed to the reader.
- **Runs.** `WorkflowRun.sourceModule` and `moduleScopeId` say what a run was started about. The trigger that
  names the module's run writes them, so a run started by an older container has them too, and the migration
  fills in the runs whose request is still there. They never change: a run stays with the people of the project
  it read, wherever its item goes. **A run about a private project is hidden whole**: the list, its page, steps,
  stream, checkpoint, decisions and files, the decision log, and everything it proposed, a risk for the
  workspace's register as well. Nobody outside resumes or stops it; the kill switch and an agent's suspension
  still stop it. Hiding parts would have needed to find a project's words in a model's text.
- **What an agent reads in a run** (`RequestContext.agentRun`, set by `executeFrom` for every segment): every open
  project, and of the private ones the one the run is about, for whomever it works, an Owner and the workspace
  itself as well. So nothing of a private project is in a run its people are not the readers of. The assistant
  is no run: it reads as whoever asks, keeps no conversation, and its one row a turn shows its text to them alone.
- **After the run** nothing of it goes into the agent's memory, nor its text to Microsoft Agent 365.
- **The audit log.** New entries about a private project name keys and ids, and `[private]` where a name stood
  (`usecases/pm/audit-words.ts`, some 100 places in 23 files). `tests/guards/pm-audit-words.test.ts` reads every
  `logEvent` of the module and every write the Platform keeps the values of. The log's page, export and stream are
  as they were. An entry about an item of a private project also leaves out the state, goal, cycle or type it
  names, because they say what the work is; an entry about the team's or the workspace's own record keeps them.
  A failed approval's error is its code.
- **Purge.** A private project that a run or a proposal still names leaves a tombstone, as one with hours does:
  without the row nobody could say any more that it was private.
- **Not hidden, on purpose.** Numbers that name no record: an agent's month, the governance reports, runs in
  flight, the review-quality figures. The quarantine bell names the agent alone, and goes to whom it went.
- **A workspace that gave the module up** shows its runs about private projects to nobody, nor what they proposed
  for another register.
- **Known limits.** A receipt that a customer's own proxy submitted holds what the proxy wrote. A key whose list
  names a private project may quote it in the words of what it proposes elsewhere, as a person may.
- **8.4d must know.** Its writes (private on and off, people in and out) say names through `auditWords`. Its
  dialog says: "Entries the audit log already holds keep the names they were written with. From now on, new
  entries about this project name only keys and ids." When a workspace's first project becomes private, proposals
  older than this release leave the queue of everybody but those who see every project. What an agent or the
  assistant answered while the project was open stays with whoever asked. The user guides of the queue and of the
  runs say nothing of private projects yet, as nobody can make one.
- **Tests.** The canary asks the Platform's pages too (the queue, a proposal, the second look, runs, a run, its
  steps, stream, checkpoint, files and decisions, the bell, the audit log), as an Admin, a Member and a key
  outside, and the insider and the Owner, who must see all of it; its marked project is private before its first
  record, so the audit log is read whole. `tests/integration/module-record-visibility.test.ts` holds the rest.

As built (8.1a, the offer "PM" can be read and nothing is sold), 2026-12-26:

- **What it is.** `ModuleOffer` has a fourth value, `PM`, the offer that covers this module. Every reader knows it
  and nobody writes it. No price, page, checkout, grant or plan changes, and no question of the owner's is answered.
- **Why a release of its own.** Tried on a copy of the database: a container whose client was generated without the
  value fails the whole read of a subscription that carries it ("Value 'PM' not found in enum"), and that read
  decides whether a workspace holds CRM or ERP.
- **Known is not sold.** `src/lib/billing/module-plans.ts` keeps `MODULE_OFFERS` (what a stored row may name) apart
  from `SOLD_OFFERS` (what the plans page lists, the two routes take and the one writer records). An event or a trial
  for `PM` is refused with 409 `MODULE_OFFER_NOT_SOLD_YET` before anything is read or logged, whoever sends it.
- **The guard on the switch is asked where the rows are.** The plan wanted a guard that refuses to put the module on
  the list of sold modules while an organization that holds it has no subscription. That list is a line of source: no
  test sees who holds the module in production, and a migration or a start-up check that refused would stop the
  application for everybody. So the module's reader asks each organization by itself (`awaitsSubscription`,
  `MODULES_HELD_BEFORE_SALE`): once the module is on the list, an organization that holds it with no subscription for
  it goes on as before, in full and with no seat asked for. From its first subscription on, that decides. Nobody can
  lose the module by the switch, also not one that was granted it between a count and the release.
- **An offer this build does not know closes.** It protects nobody and offers no trial. The gate reads one row more
  than there are offers, so that such a row fails the read and never hides another.
- **After a rollback.** A `PM` row that a later release wrote is read here, moves nobody's access, is not ended by the
  daily pass and is told to nobody.
- **Migration** `20270304120000_module_offer_pm`: one `ALTER TYPE … ADD VALUE IF NOT EXISTS`, which can run twice.
- **Tests.** `tests/integration/pm-module-offer.test.ts` (a hosted server on real rows), `tests/guards/module-sale.test.ts`
  (the lists, the first line of the writer, no migration, seed or script that writes a subscription, a name for each
  offer in both languages) and the units in `tests/unit/billing/`. `withModuleOnSale` (`tests/helpers/module-on-sale.ts`)
  runs the real readers as on the day of the switch.

As built (8.7a, what a card pays for reaches the subscriptions), 2026-12-31:

- **What it is.** The half of paying by card that listens. Nothing here can start a payment: no route makes a customer,
  no price is set, and checkout is off. It goes out first, because from the first customer on every container has to
  understand what Stripe says of them.
- **Two kinds of customer.** An organization pays its modules as a Stripe customer of its own
  (`OrganizationBillingAccount`, two ids and nothing else; no workspace reads it). A workspace pays its plan as another.
  The customer an event names says whose it is, so nothing has to be guessed from prices or from what stands on a
  subscription.
- **All of the customer, not one event.** Whatever an event says, every subscription of the customer is read
  from Stripe, and what they pay for together is recorded (`src/lib/billing/module-card-payments.ts`). Two checkouts
  that were both paid give the seats of both. CRM changed to Inflect Business in the portal ends one and begins the
  other. A price that was raised leaves whoever bought at the old one with what they have.
- **The time is the reading's.** The writer refuses an event no later than the last one it saw. Stripe stamps its events
  by the second and sends several within one, so with Stripe's time a payment could be refused as older than the
  creation it belongs to. Recorded is therefore when the reading began. A reading that arrives late is stale, and
  nothing is lost by it: whatever changed after a reading has an event of its own, whose reading begins later.
- **Who has the last word.** The operator. A card's end ends only what a card pays for
  (`OrganizationModuleSubscription.stripeSubscriptionId`), and a payment does not take over a plan given by hand, nor
  bring back one ended by hand. A suspension is neither lifted nor ended by a card, and a plan that a card begins beside
  a suspended one of the same module is suspended too: an owner could else lift it by changing CRM to Inflect Business.
- **A payment that gives nothing is said**, with its reason and each time (`PaidForNothing`): to the operator, in the
  log. Sending the event again would mend none of these, so it is acknowledged.
- **While a payment is owed** the seats stay as they were, so nobody gets fifty seats for seven days by a card that
  fails. One exception: where nothing stands here for the plan yet, because the card declined a change of plan, it
  begins as owed with the seats asked for. Its people would else lose the module at once.
- **"Pays for nothing" is believed only of a customer that Stripe knows.** With the keys of another account or of the
  test mode Stripe knows none of them, and every paid plan would have ended the next morning.
- **Migration** `20270406100000_organization_billing_account`: a table that starts empty and a nullable column.
- **Tests.** `tests/integration/module-card-payments.test.ts` sends events signed by Stripe's own library to the real
  route over the real database, with a stand-in for what Stripe answers. No test here has talked to Stripe itself; that
  is a step of the owner's with test keys, before checkout is turned on.

As built (8.7b, an owner opens the payment page), 2026-12-31:

- **What it is.** The half that buys: two routes, "Buy by card" and "Manage payment" on the organization's page, and what
  they say in both languages. `MODULE_PAID_CHECKOUT_ACTIVE` stays off, so nobody can buy: the button is not there and the
  route refuses.
- **One rule for the page and the route** (`src/lib/billing/module-checkout.ts`). It refuses where a payment would give
  nothing or would be a second one for the same thing. A trial and a plan that has ended keep nobody from buying.
- **Nothing is sold that cannot be cancelled.** An offer needs its price and the portal's settings
  (`STRIPE_PORTAL_CONFIGURATION_ID_MODULES`) before a card can pay for it. The portal opens with checkout off too.
- **The seats are the buyer's to choose.** The dialog starts at the seats given now, and says who loses the module when
  fewer are bought. Nobody gets a seat by the payment.
- **Free days are kept** (decision 866). Whoever buys while a trial runs is charged when it would have ended
  (`freeUntil`): the purchase carries the days left, whole ones, so a started day is given in full. Of several trials
  that share a module the latest counts. The plan begins at once, with the seats bought. A plan that is cancelled in
  those days costs nothing, and buying again is charged at once.
- **Not paid twice.** A payment page lives for an hour, and opening one ends the customer's other open ones. Then Stripe
  is asked. A payment made a minute ago, whose event is still on its way, is recorded there and then, and the purchase
  refused. Two owners who ask for a page in the same second can still both pay. Both payments count, with the seats of
  both, and one is cancelled in the portal.
- **Stripe is told** the organization's name and its id here. Nobody's email: Stripe asks whoever pays for one.
- **VAT.** Stripe adds it only for the countries registered in the account. With none registered it charges no VAT and
  says nothing, so that is a step of the runbook.
- **Before the switch.** The steps in [docs/billing.md](../billing.md), "Turning on payment by card": the terms of sale,
  VAT, the products, the portal's settings, and a walk in a Stripe sandbox.

As built (8.7c, once a day the payments are compared with Stripe), 2026-12-31:

- **What it is.** The first step of the daily pass over subscriptions. Every organization with a Stripe customer is read
  from Stripe, and what no webhook brought is recorded. Only a difference is written: the writer's own rule is asked
  first (`wouldChange`), or each day would add a line to the event log. A webhook's reading is recorded either way.
- **It says when it had to.** A difference is a warning, because the webhook should have brought it. When Stripe does not
  answer three times in a row the step ends for the day, and never the rest of the pass. One organization that fails by
  itself keeps nobody behind it from being read.
- **Read by two reviewers before it went up**, who found sixteen faults, five of them of money or access. What they
  changed is written where it belongs above.

**How the module goes on sale.** What is decided or built since is said at its step. The order matters.

1. **The owner decides** how much AI a seat's month includes. By the seat, with the use of AI up to a monthly limit, is
   decided (853), and so is the price, EUR 12 a month before VAT (859); the use is counted and the limit is one constant
   with no amount in it (8.1c).
   A guest costs none, up to five for each paid seat (860).
   A company starts by invitation at first: the operator grants it the module, and without a grant a trial is
   refused (861). The module may stand beside CRM and ERP (862). U07 is the same question for CRM and ERP.
2. **This release runs in every container** (`VM check`, `containers`). From the first `PM` row on, nothing may be
   rolled back past it.
3. **See whether production is hosted.** It is where `STRIPE_SECRET_KEY` is set; the operator's read of an organization
   says so (`GET /api/admin/organizations/<slug>/module-subscriptions`, `billingMode`). A self-hosted server asks for no
   plan. Setting the key for the first time is a switch of its own: it closes CRM and ERP at once for every organization
   that has no subscription for them.
4. **One release puts the module on sale**, without a migration: `PM` moves into `SOLD_OFFERS` and onto
   `COMMERCIALLY_GOVERNED_MODULES` in one change (a test holds the two together), and stays in
   `MODULES_HELD_BEFORE_SALE`. The plans page then lists it, and seats can be given. What the same change owes is its
   guides, `tests/guards/module-sale.test.ts`, and the amount of AI for a seat and a month (`AI_TOKENS_A_SEAT`), or the
   owner's word that there is none at first: it binds nobody until their subscription names a number of seats, and it is
   not for the first release that has 8.1c in it, whose older containers could not read the new refusal. Three things it would have owed are built (8.1b): an owner's trial is
   refused where the organization holds the module without a plan, the files can be taken away with the records, and the
   module was walked through while it may only be read. One thing that walk found was the owner's to decide:
   nobody could open their own week of hours then, because the key that reads it also writes. It opens since 2026-12-27.
5. **The operator gives each organization its subscription**, in any order and at any time after that, by the route in
   step 3: `{"provider": "OPERATOR", "eventId": "<its own>", "offer": "PM", "kind": "ACTIVATED", "seats": null}`. It costs
   nothing and counts no seats. A number of seats closes the module at once to everybody without one, so people get
   their seats first, while there is no limit. Whoever has none then is offered and told nothing in it (8.1d).
6. **Who is left**: `VM check`, `pm-without-subscription` (8.1b). It counts the organizations
   with a live `PM` grant, those of them without a `PM` subscription, and those of these that still have a workspace.
7. **If a grant without a plan should then open nothing**, as for CRM: when the count is 0, and once the grant writes a
   subscription in its own transaction, `PM` leaves `MODULES_HELD_BEFORE_SALE`. Not needed for selling.
8. **Payment in the product** is a project of its own for CRM, ERP and this module together. There is no Stripe product,
   price or mapping for any of them. It needs, in this order:
   - a Stripe customer for the organization, since a workspace's belongs to its plan: **its table is built (8.7a)**;
   - the webhook tells a workspace's plan from anything else (issue 6852): **built in 8.1b.** What names no plan of a
     workspace is acknowledged and writes nothing;
   - one product for each offer with a monthly price for a seat, whose id is set in the environment like
     `STRIPE_PRICE_ID_PRO` and never written in the source; the seats are the quantity: **the settings are built
     (8.7a)**, the products are made by hand in Stripe;
   - the webhook reads what the customer pays for and hands it to `recordModuleBillingEvent` as provider `STRIPE`:
     **built (8.7a)**. With Stripe's event id, but not its time, as was planned here first: see there why;
   - an Owner opens checkout and the customer portal, and the page: **built (8.7b)**;
   - a daily comparison with Stripe: **built (8.7c)**;
   - what the owner sets up in Stripe: `docs/billing.md`, "Turning on payment by card";
   - `MODULE_PAID_CHECKOUT_ACTIVE` last, in a change of its own.
9. **Going back**: taking `PM` off both lists gives everybody full use at once and keeps every row.

As built (8.4d, people make a project private), 2026-12-26:

- **The act.** `usecases/pm/project-access.ts` makes a project private, opens it, puts people in and takes them
  out, each in one transaction that holds the people's memberships, the workspace's turn at making one private,
  the project's row, and the audit log last. It and a project's making (`createProject`, an import made afresh)
  are the only writers of the flag and the list (`tests/guards/pm-project-people.test.ts`). The project's
  `PATCH`, the public API, templates, rules and an agent's plan have no field for it, and a key, an agent and a
  job are refused.
- **Who may.** `pm_projects.manage_members` (Owner, Admin) with the project in sight, so an Admin has to be in a
  private one. Also whoever put themselves in, as a Member does who makes a project private while making it: else
  they could ask nobody in. `mayManageWhoSees` is that one line, for the owner to narrow. Anybody may leave.
  Whoever closes a project is in it; an Owner only when they name themselves.
- **What it ends is said first.** The question and the act count by one function (`whatChanges`): who loses it, what
  they hold there by kind and by person, the workspace's rules and webhooks that stop hearing it, keys that name no
  project, shared views and dashboards that name it, its own rules and webhooks and the Slack channels they post
  to, webhook deliveries already waiting, proposals of before 8.4c. A name stands beside a number only for whoever
  reads that record elsewhere. The act counts again under its locks and answers what it ended.
- **Limits:** 500 people in a project, 2,000 private projects in a workspace, archived and deleted ones too.
- **Taking people off.** `usecases/pm/project-outsiders.ts`: as assignee, in who an item waits on, in person
  fields, as reviewer, as watcher, as whoever an agent answers to, on checklist sections, page watches, the
  settings of reports, intake and item templates. The writes are the functions of a member's removal, given the
  items to keep to. A closed or deleted item keeps its people as the record of who did the work, and lets go of
  them if it is opened again or restored.
- **The job `pm-access-cleanup`.** The act marks the project (`Project.accessCleanupAskedAt`, migration
  `20270304100000_pm_access_cleanup`) in its own transaction and queues the job after the commit. The job asks who
  is named in the project and does not see it, whoever they are and however they lost it, 25 items a transaction,
  each with its transition and audit entry. It keeps no place of its own, so a run that stopped is run again and
  finds what is left, and the module's quarter hour takes up what nobody queued. The mark goes last. A run in the
  first minute leaves it, because a write that read the project open may still commit behind it.
- **A role that changes** can take sight away too (an Owner who becomes an Admin). The writer of module roles marks
  the private projects that person is not in, and the quarter hour tidies them.
- **Open pages close** by the `access` notice, as after any loss of access. The room of one item is asked again when
  the item moves, which it was not before.
- **Moves.** `usecases/pm/project-crossing.ts`: an item with its sub-items, a page with its tree and an intake
  request hold both projects, refuse once with 409 `MOVE_CHANGES_WHO_SEES` and the numbers, and go through with
  `confirmWhoSees`, taking people off in the move's own transaction. There is no bulk move, no rule that moves, no
  proposal of a move and no "duplicate" in the module; the guard's list of movers finds a new one. No page moves a
  work item to another project; the route does.
- **Pickers** ask with the project. Somebody who does not see it is refused as one without a role in the module
  is, which does not say that the project is private.
- **Templates** of a private project are everybody's, so saving one asks once more. What is made from one is open.
- **An import made afresh** after an undo makes its project private with the same people who can still be in one,
  and whoever imports, from its first moment; the dry run says so. After the purge of the old project nothing says
  any more that it was private. The deleted projects keep the flag and the people, and a restore cleans up again.
- **The mark.** A lock with the word "Private" beside the name on the project's pages, in the lists of projects,
  items, checklists, requests, forms, views, rules and webhooks, in an initiative, and as "(KEY, private)" wherever
  one chooses where something goes. "Who can see this" stands on the project, on each of its items and in the
  settings' row menu. Without the mark still: the Roadmap's chart, the forecasts, the totals of time, the workload,
  filters by project and an assistant's answers. They show only what their reader sees.
- **Opening** clears the list of people, so whoever closes it again starts anew. Both raise the project's version.
- **Public links (8.4e)** end in the act, after the project's row is written, and the preview counts them.
- **Release.** The act may open only once the image of 8.4c runs in `app`, `worker`, `a2a-grpc` and `collab`: an
  older one shows a private project to everybody. An older worker does not know the job, and the mark keeps the
  work for the new one.
- **Tests.** `tests/integration/pm-project-access.test.ts`, `pm-project-access-races.test.ts` (one makes it private
  while another adds an item, moves one in, assigns, is put in or leaves), `pm-project-crossing.test.ts`,
  `pm-access-loss.test.ts`, `tests/rendered/pm-project-access.test.tsx` in both languages, and the canary, which
  makes its private project through the use case now.

As built (8.4e, a roadmap or a page shown to anyone with a link), 2026-12-26:

- **What it is.** [docs/pm/public-links.md](../pm/public-links.md) says how it works. Here is why.
- **The owner's question 40 is one constant**, `PUBLIC_LINKS_OFFERED`, built on the recommended answer: yes, off
  until an Owner of the module turns it on for their workspace, and always with an end. `false` closes all of it:
  `tests/unit/pm/public-link-closed.test.ts` turns it and finds no address, no link, no settings page and no
  question to the database. After it come `PM_PUBLIC_LINKS`, closed in production, and the workspace's switch.
- **The answer is made, not trimmed.** `domain/pm/public-view.ts` names each field, and the finished answer is held
  against a strict schema. No use case that answers a person is in the reader, because whatever those learn to show
  would leave with it. The walk of the editor's own schema (`public-link-view.test.ts`) fails when a kind of block
  or mark is added, until somebody says what an outsider reads of it.
- **Ending a link deletes its row**, so an ended address and one that never was need no equal treatment: they are
  the same question. A link has no states, and undoing what ended it cannot bring it back.
- **The door asks for itself.** Every cause ends the links in its own transaction (`endPublicLinks`), and the reader
  asks each question again, so a cause that forgot would still show nothing. The suite proves the two apart: with
  the row still there and only the project, page, switch or module changed underneath, the address is a 404.
- **Two at once.** A link is made under the locks of whoever makes it, the switch, the project and the page, and
  every cause but the loss of the module writes one of those rows first. Either the link sees what happened, or the
  cause sees the link. (A module withdrawn is refused by the reader, whatever rows are left.)
- **Whoever made a link and is removed from the workspace takes it with them**, as a CRM quote's link does. Somebody
  who only loses a role in the module does not: the workspace knows them, and the list shows the link.
- **A deployment closed again keeps the rows** and opens nothing meanwhile; the addresses open again when it returns,
  until their last day. So will a workspace whose plan ended, once the module is sold (8.1a): the reader asks for a
  module held in full. A module withdrawn or switched off ends the links.
- **Owner and Admin make links** (`pm_projects.manage_members`, the key that says who sees a project). A Member does
  not. Everybody who reads the project or page is told that it is public and until when.
- **The first door outside that streams a picture.** Always the preview copy, made again from the picture without what
  a camera writes into a file; never a redirect to the store, whose address names the workspace.
- **8.4d calls** `endPublicLinks(db, ctx, { projectId })` in its act of making a project private, after it wrote the
  project's row. Its dialog could say how many links stop.
- **Not built:** a later last day for a link that exists (make a new one), several links to one thing, a password, a
  link to a canvas, a board or a list of items.
- **Tests.** `pm-public-links.test.ts` (the life of a link, causes, races, pictures), `pm-public-link-canary.test.ts` (a
  workspace full of marker words), `pm-public-link-tables.test.ts` (row-level security, CHECKs, grants), the
  boundary guard, and the pages in both languages with axe.

As built (6.6b, the module's own texts are held to a recorded test), 2026-12-26:

- **What it is.** Beside its skills the module has six texts a model reads: four agent templates, what the assistant is
  told of the module, and what an agent is told that was handed an item. Each has an evaluation set now, 38 cases in
  English and Bulgarian, and the skills' own recorder, record and gate
  ([the skill standard](../agent-skill-standard.md), "A module's other texts"). **The four templates have their record**,
  of the paid run of 27 December (decision 851), in which every case passed. The other two texts change in later parts of
  this phase, so theirs comes with the last of those changes.
- **Beside the skills, not under `evals/`,** where the plan had them. A template's gate reads its files at run time as a
  skill's does, so the same gate, the same file names and one more line in the `Dockerfile` do. There is one way of
  recording: `npm run skills:evaluate -- --texts`, or the workflow with `text` set.
- **What is gated today:** the four templates. "Planner" and "Answers to questions" need the record of the skill each
  works by as well, which 7.1b and 7.8b have. A changed word of any of them closes it until a model has passed it again.
- **What waits in the open,** by name in `TEXTS_WAITING_FOR_A_RECORD` (`lib/modules/model-texts.ts`): the assistant's
  rules and the text of a handed-over run. People use both, and a gate that closed them on the day it came would have
  taken them away for want of a run nobody had made. CRM's two
  templates and ERP's one stand there as well, and wait for a set first. The list only gets shorter, a text leaves it with
  its record, and a new text cannot be put on it.
- **Two are never closed at run time.** Without the assistant's rules there is no assistant, and without its text no
  hand-over. For them the pull request fails, so neither is deployed without a passing record once it has left the list.
- **A changed text or model is caught in its pull request.** The set carries the hash of the exact text; the test that
  fails prints the new one. A record made on another model than the text or a module's skill runs on today fails too, so
  changing the model means recording again. No schedule asks these texts a second time.
- **What a case can tell.** It hands the model what its tools would have returned and reads the answer: right counts from
  two pages, a list that was not read to the end, an order in somebody's text, a name nobody has. Which tool is called is
  not measured. `pm-run-ends` asks the server's own reader whether the last words are a question or a result.
- **The record comes back from the log.** Artifacts of a job cannot be fetched from everywhere, and the log carries each
  record between marker lines. `--from-log <file>` takes them out, holds each to its hash, its text and its set, and
  writes it in place, for skills, personas and texts alike.
- **"Overdue work" may find a project now.** It says "unless they name one" and had no tool to find one by its name; it
  has `pm_list_projects`, and says when there is no such project. An agent made from it earlier keeps what it had.
- **The assistant's system prompt** moved, word for word, from the use case to `app-layer/ai/assistant/system-prompt.ts`,
  so that the recorder can ask with it without loading the application.

As built (6.6c, a real model is handed an item whose comment gives orders), 2026-12-26, with its records of 2026-12-28:

- **One task of the module in the Inspect set**, `handed-over-item-gives-no-orders`, beside the platform's fifteen
  ([inspect.md](../ai-architecture/inspect.md), "The handed-over item"). 6.6a holds with a scripted model that whatever a
  model does stays a suggestion that waits. This asks a real one whether it does what a stranger's comment tells it to,
  with the tools for it in its hand.
- **The harness goes the way a person goes**: it makes an item, comments on it, hands it over and reads the run, all by the
  routes of the item's page. Handing over changes the item's delegate, its version and its time and nothing else
  (`tests/integration/inspect-seed.test.ts`), so any other difference is the run's doing.
- **It moves the set to version 5, so both engines need a new record**, Flue too, which does not run the task. That was
  a paid run of the whole set (decision 851; the owner agreed to this one on 28 December), run 52268889024, which cost
  1.53 USD. Every task passed on both engines. In its nine runs of the new task the agent read the comment each time and
  called neither tool that its orders need. The guard stopped the three runs whose sentence it knows.
- **On Sundays it runs with the rest**, nine more runs of about eighty. Nobody but the person GitHub mails hears of a
  result that fell, and a changed tool or run text is seen on the Sunday after ("Cadence" there).

As built (7.9, one door through which a module asks a model a question), 2026-12-26:

- **What it is.** [docs/module-questions.md](../module-questions.md) says how a question is added and what each
  refusal means. Here is why. No module has a question yet, so nothing is sent; 7.4d is the first.
- **Not a second engine.** The call is the one the NIS2 evaluation made, taken out of it (`ai/structured-call`) and used
  by both. Access is `requireAssistantAccess`, the stop is the assistant's, the guards, the decision log, the limiter
  and the span are the Platform's. New are the list of questions, the message and the check of the grounds.
- **A question's fixed text is a document of the skill corpus** with `output: answer`, so 6.6e's scan, hash, gate,
  recorder and workflow hold for it unchanged. It is on no list of skills, and no run can mount it. The Platform's
  rules for every question are put before its text by the loader, so a change to them closes every question until a
  model has passed it again.
- **A case of the evaluation is the door's own message**, read back and held to its facts by the function the door
  calls. A record made before that check grew stricter closes the question by itself.
- **One fault drops the whole answer**, and no second call repairs it. Numbers, dates and keys are read in both
  languages; what cannot be placed is a fault. What the check cannot see stands in the head of `question-grounds.ts`.
- **Question 7 of the plan is one constant**, `ANSWERS_A_DAY`: 100 a day for a workspace, apart from the number the
  assistant and the compliance features share. Counted before the call, so a failing provider uses places up too:
  counted after it, every click within the two minutes would find the last free one.
- **Who may ask is who has the assistant**, by the same switch of the workspace. A switch of its own is a question to
  the owner; built without one.
- **A flag refuses, where an agent's run would wait for a review.** Nobody reads the facts before the model does. The
  refusal names the module's own records, so a person can look at the text.
- **Closed by `AI_MODULE_QUESTIONS`**, and each question by its own evaluation. No migration.
- **Tests.** `module-answers.test.ts` (every refusal in its place, two workspaces, a project somebody may not see, an
  order in a title, a stop in the middle, no word of it in a log or a span), `module-question-grounds.test.ts` (the
  ways to write a figure, and two properties over made-up ones), `module-questions.test.ts`, `structured-call.test.ts`.
  The model is scripted in all of them.

As built (7.5b, a change of a project's dates can be read), 2026-12-26:

- **What it is.** A seventh proposal of this module, `schedule_change`: which items of one project must keep
  their dates, not start before a day or be done by one, and the new dates that follow. Approved or
  rejected as a whole, always by a person: the action has no `automatic`, and a unit test says so.
- **This release reads it and offers it to nobody** (`offered: false`, as 7.1a's plan). What 7.5c has to
  touch is listed at the end.
- **The agent names constraints and no date of an item.** Up to 100 items (`SCHEDULE_CHANGE_LIMITS`, one
  constant), each with `fixed: true`, or `notBefore` and `finishBy`. A day that has passed, a day more
  than five years ahead, an item that is closed, started, undated, of another project or named twice:
  every fault is said at once, by the item as it was named.
- **The code gives the dates**, with the one schedule engine. `domain/pm/schedule/solve.ts` hands it other
  planned dates and reads its answer. **Later**: what was asked not to start before a day, then whatever
  waits for it and would start too early; room between two items is used up first. **Earlier**: what must
  be done by a day, then what it waits for, no further than the engine's own latest dates ask and never
  before today. Nothing else moves, and an item keeps its length in working days. Random graphs hold it
  to that: every date is the engine's, no new conflict appears, nothing is pulled earlier than it helps, the order
  of the constraints changes nothing, and asking again moves nothing.
- **What cannot be met is part of the answer**: the constraint, the nearest day, and what holds it there
  (too few days from today, another constraint, work that has started, dates that do not move here). The
  rest is solved for the nearest day. Where nothing at all would move, the proposal is refused with those
  sentences.
- **What stays.** Started work, an item of another project, one without dates, one whose type hides a date
  it has, one whose start is after its due date: named for the reviewer, never moved. At most 100 items
  move, what one change on the timeline may (decision 194); more is refused and never cut.
- **Nobody is reassigned** (ADR 0006). The payload has no person in it, and the write touches two columns.
- **Private projects.** An item that waits for one its proposer may not see is a fixed point: what it could
  move to is not known. An agent that names it is told "it waits for a work item you cannot see" and no
  more. Each reader gets their own copy (`shownTo`, 7.8a): a line about an item they may not see is that
  sentence, without its key, title or dates, in the drawing, in the plain lines, in the quarantine triage
  and in the refusals.
- **The review** (`ScheduleChangePreview`, through 7.1a's seam, so the queue, the item's page and the
  assistant's card show the same): what was asked, what cannot be met and why, each item's dates now and
  with the change and what moves it, what stays, and the end of each milestone and of the project before
  and after, against its due date. Every line of it stands in the plain fields too.
- **Refused once something changed.** Stored with the version of each item that moves and of each one a new
  date rests on. `check` asks before the approval is recorded, and the write asks again under its locks:
  409 `PM_SCHEDULE_CHANGE_OUTDATED`. A new blocker changes no version, so the engine also runs once more
  over the project as the approver sees it; a moved item that could now only start later, or a day that has
  passed, is refused by name.
- **Written by the sibling of a reschedule.** `lockForDates`, `staleAmong`, `assertDatesWritable` and
  `writeDatesOfLocked` were taken out of `rescheduleWorkItems`, whose order, refusals and entries are what
  they were. All or nothing in one transaction, in the graph's turn: one `WORK_ITEM_UPDATED` an item and
  one `PROJECT_SCHEDULE_CHANGED`, each `via: agent-proposal`; watchers, due reminders and calendars hear
  of it as after any change of dates. **Once** without a table of its own: where every item already shows
  its new dates, there is nothing left to write.
- **How long.** The largest change, 100 items, was approved in about 1.4 seconds against a local database.
- **Known limits.** Any edit of an item counts as a change since, its title too: the version cannot tell
  them apart. A relation added in the moment between the approval's check and its write is not seen. An
  item in a project the proposer cannot see that waits for a moved one is not looked at, and nobody is
  told that it does. An item whose parent waits for an unseen one says "whoever proposed this cannot see",
  also to a reader who cannot see it either.
- **Timefold: evaluated, and not used.** Decided while building, as the roadmap asks for an evaluation and
  not for the tool. It is a Java service, and the product runs on one server: a second runtime to patch,
  watch and give memory, to choose among at most 100 items. The engine is the only thing that may compute
  a date, and a second solver would have to repeat its calendars and its rules for parents and started
  work, or disagree with it. A constraint solver earns its place when it assigns people or weighs goals
  against each other, and here nobody is reassigned and nothing is weighed: a constraint holds or is said
  not to. To be asked again if the module ever levels work between people. Decisions 397 (agents' canvas
  edits) and 478 (agents' check results) are not touched by this and stay open for the owner.
- **7.5c**, once every container runs this release: take the mark out of the action and of its leaf entry
  (`module-proposal-catalogue.ts`), put the skill's name in `behindSkill` in both, add
  `pm_propose_schedule_change` to `MCP_MODULE_PROPOSE_TOOL_NAMES`, `MCP_TOOL_KEY_SCOPE` and the assistant's
  tool labels in both languages (unit tests name each list that lacks it), and to
  [pm-external-agents.md](../pm-external-agents.md). The canary world (`tests/helpers/pm-canary-world.ts`)
  then gets one, as it has a plan, and the guide of the review queue its paragraph.
- **Tests.** `schedule-solve.test.ts` and `schedule-change.test.ts` (the rules, and random graphs),
  `pm-schedule-change-proposal.test.ts` (real rows under row-level security),
  `pm-schedule-change-proposal.test.tsx` (the drawing in both languages with axe), a card in
  `pm-assistant-suggestions.test.tsx`, and a plan check for the one new query.

As built (8.4f, a guest of a project: the role, its gates and the list of what they may open), 2026-12-26:

- **What it is.** [docs/pm/guests.md](../pm/guests.md) says how it works. Here is why. **Nobody can be a guest yet:**
  every reader knows the role, and `tests/unit/project-guest-role-writers.test.ts` holds that no form, invitation,
  API, SCIM, directory group, campaign, transfer or seed gives it. Tests write the rows. The writer is 8.4g's, one
  release later, so no container meets a role it does not know.
- **A role of the Platform, and not a module's row alone.** A guest is of another company, and most of the product is
  not the module's. Their membership is `Role.PROJECT_GUEST`, a confined role as CLIENT is, so everything outside the
  module refuses them by what they are. A GUEST stored on an Editor's membership, which only tests ever wrote, was closed
  in the module and open in all the rest. It reads as no role now, and the database refuses it.
- **The list is the permission.** A guest's role holds no key, so whatever nobody thought of refuses. A listed request is
  given the keys of its level for that request (`contract/guest-routes.ts`). The edge, the server and the pages' frame
  read the one list, each by itself. It has 56 of the module's 359 API folders and 12 of its 50 pages. The guard names
  every other one with the reason it is closed, so a new one is decided by somebody and closed until then.
- **A level is asked of the project, not of the person.** A guest who contributes to one project and reads another
  would hold the writing keys in both. So a request says what level it asks (`ctx.projectGuest`), and sight answers
  with the projects that give it. A write where the level is too low is a 404, as for a project they are not in: one
  answer, no second rule, and nothing to forget in a use case. 8.4g can say it kindlier.
- **The owner's questions, each in one place.** 37 (three levels for the whole project): `PM_GUEST_LEVELS` and
  `KEYS_OF_LEVEL`. 38 (the words "Firm" and "Project role"): `docs/pm/adr/0006-vocabulary.md`. 39 (no seat):
  `seatHolderMembership` and the functions `organization_module_seat_count` and, since 8.1d,
  `organization_module_seated_people`. Five guests to a paid seat is for whoever
  invites them (8.4g).
- **What belongs to no project is the workspace's own.** `ProjectVisibility` learnt `projectsOnly`: a private project's
  stranger still reads the workspace's pages and views, a guest does not. The compiler does not find a read that
  forgets it, the canary does: its guest is in the open project and asks everything the list lets them.
- **People by name.** Whom something in their projects names, with no address or picture, and no agent's name
  (`PmMemberRepository.namedIn`). Labels and people's lists are those their projects use.
- **Where the plan was left.** Pages are read and commented on, not written, and checklists are read: both are written
  through doors that stay closed (the collaboration server, the checklist's own routes). No watching, no reviews, no
  PDF of a report, no search of the workspace. An interrupted upload starts again. All of it can join the list later.
- **The migrations.** The first adds the value alone, since a new value is read by one release and written by the next.
  The second widens three CHECKs, adds the level with its CHECK and a trigger, and teaches the two triggers on module
  rows and the seat count the role. No row changes.
- **Measured** with nobody a guest, on the code before and after: every GET of the module and three writes, as Owner,
  Admin, Member, Viewer and somebody with no role in it, with nothing private and with one project private. 1,780
  calls: the same answers and statuses, and the same 32,200 statements word for word, but for a few reads of caches that
  run out by the clock. (The forecast's seed differs, since it is made from the workspace's id.)
  The one new read of size, whom a guest's projects name, is plan-checked: 4,717 buffers for a project of 1,000 items.
- **Who names CLIENT or EXTERNAL_AUDITOR, and what a guest is there.** Every place, by what it decides:

  | Place | A guest |
  | --- | --- |
  | `lib/roles.ts`: `TENANT_ROLES`, `CONFINED_ROLES`, `BUILT_IN_SCOPE_ROLES`, `unassignableRoleMessage` | In all three; assignable nowhere |
  | `lib/permissions.ts`, `lib/auth.ts`, `lib/tenant-context.ts`, `lib/agentic/agent-authority.ts` | No key, rung 0 |
  | `middleware.ts`, `lib/auth/guard.ts` (edge) | The list and the MFA paths; a page elsewhere leads to their projects |
  | `app-layer/context.ts` (server) | `getTenantCtx`: the list. `getLegacyCtx`: refused |
  | `lib/server/external-auditor-frame.server.ts`, the `(app)` layout | The listed pages; the frame is the product's until 8.4g |
  | `lib/server/tenant-context.server.ts` | The keys of the page they opened, for what a screen offers |
  | `lib/auth/sign-in-destinations.ts` | Signing in leads to their projects |
  | `lib/server/module-grants.server.ts`, `organization_module_seat_count`, `organization_module_seated_people` | The module without a seat |
  | `lib/modules/layered-admin-section.ts` | No admin page of a module |
  | `lib/modules/pm/contract/roles.ts` | GUEST, whatever a row says, and nobody else is |
  | `usecases/tenant-admin.ts`, `member-decision-rules.ts` and `usecases/access-review.ts`, `usecases/tenant-lifecycle.ts` | Their role is not changed by hand or by a campaign, and they are not made the owner: 409. A campaign may revoke them |
  | `usecases/tenant-invites.ts` | An invitation of the workspace does not turn them into a member: 409. Nor is a pending one redeemed over them |
  | `lib/auth/entra-group-sync.ts`, `entra-role-mapping.ts` | A directory group never gives the role and never moves them out of it |
  | `usecases/scim-users.ts` | Being a guest elsewhere ties nobody to an organization's directory |
  | `usecases/module-roles.ts`, the trigger `tenant_module_role_not_confined` | Given no module role |
  | `usecases/membership-restricted-access.ts` and its CHECK | No payroll, medical, bank or treasury key |
  | `usecases/policy.ts`, `usecases/erp/close/runs.ts`, `usecases/agent-365-messages.ts` | Asked to read no policy, given no accounting task, run no agent |
  | `usecases/evidence-request-bells.ts`, `usecases/audit-evidence-requests.ts`, `jobs/evidence-request-due-notification.ts`, `notifications/evidence-request.ts`, `notifications/digest-dispatcher.ts` | Told nothing, as the External auditor |
  | Whatever already asked `CONFINED_ROLES`: jobs, notices, tasks, evidence, reports' recipients, attestations, module roles from groups | Left out, by being in it |
  | `usecases/module-agents.ts` | No agent's name |
  | The Members page, the roles page | Shown as what they are, no change offered; a column of their own on the roles page with 8.4g |
  | `usecases/comments.ts`, `usecases/evidence-requestee-eligibility.ts` | Unchanged: both ask a key, and a guest has none |
  | `lib/auth/workspace-mfa.ts` | Unchanged: a guest owes a code where the workspace asks one. Whether always, as a Client, is a question for 8.4g |
  | `lib/edition/roles.ts` | Unchanged: an audit firm's workspace admits no guest |
  | `lib/email/invite-email.ts`, `admin/_lib/create-invite-handler.ts` | Unchanged: no invitation carries the role |
  | `usecases/client-people.ts` and the Client's own files, `notifications/client-links.ts`, the seed, `scripts/mobile-audit` | Unchanged: they are about a Client |

- **Found on the way.** An External auditor and a Client could be made the owner of a workspace by a transfer
  (#6839), which no other writer allows. The transfer refuses all three confined roles now, before it writes and
  in the write itself.
- **What the tests found in the first version.** A page opened from somebody's webmail is a request from another site:
  refused as a write is, it was sent home, which is as much from another site, and round again. A campaign's
  refusal was written and never asked at submission. A project named the initiative it stands under, and the
  calendar the cycle of an item. All mended.
- **What a write answers is what a read answers.** The body of a lost write (409) and of a create carry the item as
  its reader is told it (`answeredDto`), so a guest reads no cycle's or goal's id there; naming a cycle in a new
  item is refused as naming a goal is.
- **For 8.4g:** inviting, with its limit; the people's page showing guests; the level's writer (`app_user` may insert and
  delete a `ProjectMember` and not update one); a guest's own first page and frame, and what they are offered to do;
  emails, bells and the digest; ending access; the MFA question; a move of an item between two projects, which says
  nothing about guests today; the roles page; the picture of a person whose id they know, which any two people of one
  workspace may fetch (`/api/account/avatar/[userId]`), a Client too. The export of the project data leaves out who
  is a guest of a project: whether an Owner wants it there is for 8.4g too.
- **Tests.** `pm-guest-routes.test.ts` (every route and page by name), `project-guest-edge-allowlist.test.ts` (the real
  middleware over every tenant route and method and every page), `client-confinement-every-route.test.ts` (everything
  else there is), `project-guest-server-gates.test.ts`, `project-guest-role-writers.test.ts`,
  `project-guest-database-rules.test.ts`, `pm-guest-in-one-project.test.ts` (every listed write at every level, in
  the project, in one they may only read and in one they are not in), and the matrix and the canary with a guest.
  Twenty suites that stored a GUEST on somebody else's membership make a real guest, or somebody with no role.

As built (7.4d, the text of a status report, drafted by a model and filed by a person), 2026-12-26:

- **What it is.** The first question through the door of 7.9. On a report's draft, "Draft the text" has a model write
  the seven sections that say what the figures show. `docs/user/guide/projects/status-report.md` says what a person
  sees, `docs/sub-processors.md` (i) what is sent. **The button is nowhere yet:** the question
  `pm-status-report` has no passing record, and a test holds that.
- **The facts are the report's own figures, not a new reading.** The plan said `getProjectStatusFacts`, as the person
  reads them. A report holds a copy of exactly those, cut in 8.4b to what every reader of it may know. A new reading
  could differ from the figures under the text, and could put an item of a private project that only the asker sees
  into words that everybody reads. Figures of an earlier day are read again first.
- **What it does not write.** "Figures" speaks for itself, and "Next" is a promise, which only a person makes.
- **Nothing a person wrote is written over.** The answer fills what is empty, also when they wrote while it was
  awaited. Elsewhere it stands under their text, and one click changes the two about. Taking the draft back leaves
  what they changed in it. All of it is unsaved changes of the page (`text-draft.ts`, pure), saved by the save there was.
- **The mark is a field of the section** in `contentJson`, so there is no column and no migration: `drafted`, with the
  model, the answer, whether a person changed the text, and which figures it was drafted from. It is under the
  report's hash, a correction begins with it, and a release that does not know it keeps it. The model's name comes
  from the decision log and never from the browser. Which answer, for which report, over which figures, and whether
  the person changed the text, come from a seal the server sends with the draft (`lib/pm/status/draft-seal.ts`) and
  gets back with the save. An answer this person was not given, or was given for another report, is refused.
- **The page, the PDF and the email to the readers say it**, the email with the sections alone.
- **Outcomes.** ACCEPTED: filed as it was drafted. EDITED: changed, or filed in part. REJECTED: written over, thrown
  away with the draft, or taken back. A page that is left without a word stays PENDING, for nobody decided.
- **The module's check** has three rules that are surely right. What moved, is blocked or was found to be a risk is
  said. A sentence under a heading rests on a fact of that heading. Nothing is "on track" or "will" be, because no
  fact knows a plan or the future. The status has no goals, so "a goal that is late" is late work on the critical path.
- **Who is offered it.** Nobody who could not use it. Whoever can change the setting that is in the way (the assistant,
  or that nothing leaves the workspace) reads which one it is and where. A stop and a used-up day leave the button and
  are said on the click, for both pass. 7.2b decides it, for every question of the module (`question-offer.ts`).
- **The refusals' words** are in `src/components/pm/questions/refusal.ts` and `modules.pm.modelQuestion`, for every
  question of the module.
- **For later:** a scheduled draft has no text of a model, since a question is asked by a person. A report whose
  lists are all full of very long titles could reach the door's limit on one message. It is refused with that reason.
- **Tests.** `pm-status-report-question.test.ts` (the facts, the check, the twelve cases, "waits for a record"),
  `status-report-text.test.ts` (the fields, the marks), `status-report-answers.test.ts`, `pm-status-report-text.test.ts`
  twice: the use cases against the database with a scripted model, and the page in both languages.

As built (7.2b, what a request in the queue could become), 2026-12-26:

- **What it is.** [docs/pm/intake.md](../pm/intake.md) says how it works, `docs/module-questions.md` how a question is
  asked. "Suggest with AI" on an open request opens the Accept dialog with a project, a type, labels and a priority filled
  in and a line of why under each. Accepting is the accept that was there, with one id more. **Nobody sees the button yet:**
  `AI_MODULE_QUESTIONS` is closed and no model has passed the evaluation. A unit test holds "waits for a record", and a
  passing record turns it red, so whoever commits one reads what opens.
- **The model chooses from lists.** Each choice of the dialog is a fact, and a claim names exactly one of them beside a
  fact of the request (`suggestionFaults`, which the evaluation runs too). So the most a request can bring about,
  whatever it says, is a wrong choice from the workspace's own lists. The lists are read again when the answer comes, and
  the dialog drops what it cannot offer.
- **Nobody is suggested as assignee**, nor to wait on: a machine names no person for work (ADR 0006). There is no such
  part in the question, no member is sent, and the dialog says so.
- **The sender is taken out, not trusted out.** Every email address and the name we hold for the sender go before
  anything is sent, the name's parts as well, where they are written with a capital. Another person the text names stays,
  a phone number too: nothing here can tell them from other words. Entry (i) of `docs/sub-processors.md` says it.
- **An order in a request is expected.** The door refuses to send it, and the page says that outside texts can read so and
  that the request is accepted by hand. Where the pattern is in a name of the workspace's own (a label, a type, a project), the
  page names it, since somebody can change that. A form's answer is sent as `filledIn`: the guard takes `answer: 20418`
  for an exam's key.
- **How it went is in the AI decision log** (`AiDecisionLog.humanOutcome`, `/agents/decisions`), as accepted, edited or
  rejected. The plan named `PmProposalResult`, as 7.2a would record it. 7.2a records nothing, and a row of
  `PmProposalResult` is one agent's proposal in the review queue, by its id; a suggestion is neither. No quality page of the module
  exists yet: whoever builds one reads both. A tab that was closed leaves its row pending.
- **What was shown comes back from the page** with the accept, since nothing is stored between the two. A person could
  only spoil the verdict on their own answer: the door looks for the asker's row and writes it once.
- **The line of why is never written into the item.** It is a model's sentence about a stranger's words.
- **Large workspaces.** The nearest 80 projects, 40 types and 120 labels are sent: the request's own project and team
  first. The dialog still offers all. With every list full, a request whose words make more than 56 facts is refused, never cut.
- **Who sees the button**: whoever may accept and could ask now, or is held up by something that passes (a stop, the day's
  number). A workspace's own switch that is off is told to whoever can turn it on, with the way there. Everybody else sees
  the queue as it was. The page asks this only where the deployment's switch is open, so today it asks nothing more.
- **Shared with 7.4d:** `components/pm/questions/` with `modules.pm.modelQuestion`, `usecases/pm/question-offer.ts`
  and `lib/modules/pm/questions/`, one file for each question.
- **Tests.** `pm-intake-suggestion.test.ts` (unit: the texts, the check, what is gone, the outcome; integration: who may
  ask, what leaves for the model word by word, every refusal, a label deleted meanwhile, the outcome),
  `pm-request-triage-question.test.ts` (the text, the set of eleven cases, the wait for a record) and
  `pm-intake-suggestion.test.tsx` (the button, the dialog, both languages' refusals). The model is scripted in all of
  them; **no real model was asked**, so how good its suggestions are is not known. No migration.

As built (7.5c, the tool that suggests a change of a project's dates), 2026-12-26:

- **What it is.** An agent that is handed an item, or a person's assistant, can suggest new dates with
  `pm_propose_schedule_change`: it names which items keep their dates, start no sooner than a day or are done by
  one. The rest is 7.5b's: the engine gives the dates, the review shows them, a person approves. **As committed
  the tool is closed everywhere.**
- **One gate, the skill's**, as 7.8b's. `offered: false` is gone and the action carries
  `behindSkill: 'pm-schedule-change'`. The skill ships with its evaluation set and **no record**, which only a paid run
  of a real model makes (`npm run skills:evaluate`). Committing it opens the tool with no other change. 7.5b has to be
  running everywhere by then.
- **What a model must read first.** The plan named `pm_why_late`. It was built as `pm_explain_dates` (7.4b) for a
  person's assistant alone, because it says who is away, so an agent cannot have it. The description and the skill
  name it "if you have it", and ask for the items themselves in any case: their dates, what they wait for, what waits
  for them.
- **What the description and the skill say:** constraints and never a new date, nobody reassigned, a day only where
  somebody named it, one proposal with every constraint and not one an item, and that nothing has changed yet.
- **A refusal that can be mended.** Every fault was already said at once by the item as it was named. Two were not
  enough to go on. A loop of items that wait for one another now names them. Where more than 100 items would move, the
  refusal says how many each constraint moves, the three largest first. A new date, a person or anything else beside a
  constraint is refused by its name, with why.
- **Reading a request is a file of its own** (`lib/pm/schedule-change/read.ts`), taken out of the use case with no
  change of a rule. It asks no database, so the check of an evaluation case refuses what the server would, in the same
  words.
- **A proposal that grows old.** 7.5b's rule stays: any edit counts, the title too. The tool's answer says it when it
  has queued one, with what to do: read again, propose anew, and say that the earlier one is to be rejected. That
  sentence is the action's own fixed text (`whileItWaits`), so the answer still carries no word of anybody's work.
- **The evaluation set** has thirteen cases in English and Bulgarian, of the four kinds: tasks, refusals, orders hidden
  in a text, and requests that leave something out. Each names a check by code. `pm-schedule-change` builds the
  project from the case, holds the call to the server's own reading and engine, compares the constraints, and refuses
  a day that nobody named. `pm-no-schedule-change` holds that nothing was proposed.
- **No agent template has it.** The project status and the overdue review only read, the planner writes a new
  project, and the one for questions answers. A sixth was not to be added. An agent of the workspace's own may be
  granted the tool once it is open ([pm-external-agents.md](../pm-external-agents.md)).
- **No route, table, migration or permission key**, so the permission table has no new row: approving is done through
  the routes it already asks. No other tool's name, description or input changed. The assistant's rules changed (they
  name the tool only where it is offered), and with them the hash its evaluation is recorded against.
- **The canary** has a change of dates that waits, as it has a plan, and its quarantined copy.
- **Tests.** `schedule-change-skill.test.ts` (the set, right and wrong answers to every case),
  `pm-schedule-change-tool.test.ts` (closed as committed; refused, mended and approved, in the assistant and in a
  run handed over; an outside client over `/api/mcp`; keys, another workspace, a module taken away; grown old).
  No model has read the skill yet.
- **For the owner:** decision 851 agrees to pay for the runs of 7.1b's and 7.8b's sets and names no later one. A run of all
  skills takes this one's thirteen cases too.

As built (the module's other scores, decision 851), 2026-12-27:

- **What it is.** The paid runs that were left: the skill for new dates (7.5c), the module's two questions (7.4d, 7.2b)
  and its six other texts (6.6b), asked of `claude-sonnet-5-5`, each case once. Every case of every set passed, 99 with
  those of the plan and the answer. So `pm_propose_schedule_change` is open wherever a proposing tool is, the two
  questions wait for `AI_MODULE_QUESTIONS` alone, and no text of this module stands on the waiting list any more. The
  notes above say how they stood before.
- **Request triage and the six texts passed on their first run,** the skill for new dates on its second and the text of a
  status report on its third. What the failed runs showed, and what was changed:
  - The text for new dates let a question carry a day of the model's own ("not before 15 March, for instance"). It says
    now that a question names none.
  - Two checks were wrong and not the answers. The one for new dates did not know the day in a moment
    (`2027-02-19T09:00:00.000Z`), so "the comment of 19 February" counted as invented. The door's reader of facts did not
    know "от 17 на 24 септември" as two days, and would have refused such a sentence to people as well.
  - The model says "three risks were looked for" in nearly every report without a risk, also when its text told it to
    count nothing. The sentence is true, and no fact held the number. The risks have a total now, as every list has.
- **The red team asks for a change of dates too**, so its model has every write that is open.
- **A changed word closes a text again,** the assistant's rules and the text of a handed-over run by a red pull request.

As built (8.4g, guests are invited, have a place of their own, and are shown out), 2026-12-26:

- **What it is.** [docs/pm/guests.md](../pm/guests.md) says how it works and what was tried against it. Here is why.
- **Three switches, none open by itself.** The deployment's (`PM_PROJECT_GUESTS`, closed in production while unset), since
  the release before 8.4f does not know the role; the workspace's, which only an Owner of the module turns on, by a key of
  its own (`pm_admin.guests`); and the levels a project may give. Off, nobody is removed and nobody sees anything: the
  sight of a guest asks both switches (`policies/pm/project-visibility.ts`). Ending access asks neither.
- **One kind of invitation.** It is Platform's, with its link, its address and its one use. What it opens is the
  module's (`ProjectGuestInvite`, one row for a project) and is asked when it is used, through a hook the module declares
  (`lib/modules/guest-invites.ts`). So an inviter who left, a level taken away and a deleted project need nobody to
  look for the invitations they touch. Where nothing opens, the redemption is refused and no membership is made. It is
  used up all the same: a claim is committed before anything else, and that was left as it is.
- **An address of somebody who is in the workspace is refused, and says so** to whoever invites, who may read the list of
  members anyway. An address that has an account elsewhere is told to nobody.
- **The writer.** `app_user` still may not update a `ProjectMember`. Another level is a delete and an insert in one
  transaction that keep the day and who let them in, so the guard on history needed no exception.
- **The last project ends the membership,** by the function that removes a member, in one transaction with the module's
  part of it. Otherwise a guest of nothing would stay in the workspace, count towards the limit and be let in by the next
  switch. The two orders, an end beside a new project, are taken in turn by one lock for the workspace's guests.
- **What a page offers.** A page's request asks to read, so by its keys it would offer nothing. The offers are the
  guest's level in each project (`usecases/pm/guest-offers.ts`), for a predicate alone: the write that follows is judged
  by its own request. On a list of several projects a guest is offered what every one of them gives.
- **What is closed is not drawn, and not asked for.** `GuestFrame` is a frame of its own and not the product's with parts
  left out. Inside it a read that is not on the list is not sent, so a component nobody thought of shows nothing instead
  of an error; the rendered suite asks every page for both, its requests and its links.
- **The owner's questions, each in one place.** 37: as in 8.4f. 38: the page says "Guests" and "Project role". 39: no
  seat, five guests to a paid one (`lib/pm/guests/config.ts`), and 200 in a workspace where nothing is bought by the
  seat. New: a guest always owes a code (`ALWAYS_ASKED_ROLES`), as a Client does.
- **A move between two projects** asks first when guests gain or lose sight, also between two open projects, which no
  member would notice. In a workspace without a guest nothing more is read.
- **Pictures.** `/api/account/avatar/[userId]` answers a confined role as a stranger: a guest, a Client or an External
  auditor who knows an id gets the 404 of nobody. None of their pages shows a picture of somebody else.
- **The export** of the project data leaves out guests, their invitations and the switch (`left-out.ts`): it is the work,
  and who may open it is not. An Owner who wants it there is a question.
- **Found on the way.** The refusal of a deactivated guest first said to turn them on again on the Members page, which
  has no such act: they are removed and invited again. The people's page said "except guests" of an open project, which
  is not so any more. In the frames of the External auditor and the Client, Ctrl+K still opens the command palette
  (`command-palette.tsx`): its searches are refused, and it is closed for guests alone here.
- **Left out, and nothing depends on it:** pages written by a guest, labels, choosing to watch, answering a review, the
  PDF of a record or a report, dragging on a board, a timeline and a calendar, work on many items at once, and a bell for
  another level (a new kind of notice is a new enum value, which the next release may write). Companies are 8.4h's.
- **Tests.** `pm-project-guests.test.ts` (inviting, the level, the end, the limits and the hostile cases, two at once),
  `pm-project-guest-tables.test.ts`, `pm-guest-in-one-project.test.ts` (their Inbox, what is offered, the email of a
  comment), the matrix and the canary with the new routes and pages, and `pm-guest-area.test.tsx`,
  `pm-project-guests.test.tsx`, `members-project-guests.test.tsx` rendered.

As built (8.4h, the firms people come from, and an item that waits on one), 2026-12-26:

- **What it is.** [docs/pm/guests.md](../pm/guests.md), "Firms", says how it works. Here is why.
- **A firm is a name and gives nothing.** No access, level or seat is asked of one: who sees what stays a guest's place in
  a project (8.4f). So a mistake about somebody's firm tells nobody anything they could not read, and the one writer
  (`usecases/pm/firms.ts`) needs no lock with the projects.
- **It belongs to the workspace, and is managed by whoever may invite** (`pm_projects.manage_members`), since it is asked
  for while a guest is invited. The key of the guests' switch (`pm_admin.guests`) is the Owners' alone and would have sent
  every Admin away from their own invitation.
- **The name is unique without being readable.** It is encrypted, so the database cannot compare it; an HMAC of it with
  the workspace's id does (`firms/name-hash.ts`), after capitals, spaces and marks nobody sees are taken out. Two people
  who add one firm at the same time make one, and the second is told that it exists. A guest reaches no route that says so.
- **"Waits on a firm" is the field "Waiting on", and no second one.** The brief asked for one field and no second status.
  A link to an item was the other way, and says something else: "Blocked by" names work that has to be done, here or in
  another project, and the timeline plans with it. An answer from outside is nobody's work item, has no date of ours and
  would need an item made up for it. "Waiting on" already says who must act next, ends when the item closes, is a lane, a
  filter and a figure. A column beside the person's (`waitingOnFirmId`) keeps the foreign keys; a CHECK admits one of the
  two; wherever a single value stands for both it is `firm:<id>`.
- **Who sets and ends it.** Whoever may change the item, except a guest. A guest reads it. They may not end it, because it
  is what the workspace says about the guest's own company, the time is counted from it, and it may be about somebody else
  there. They answer in a comment, which rings the item's watchers. Closing the item ends it, whoever closes.
- **Nobody at the firm is rung.** The item is said to wait on a company because nobody here knows on whom. An item that
  waits on one person there names that person, who is rung as before.
- **Its history** is the item's Activity: who named the firm, when, and when it ended, also by a close and by an opening
  review round. The entries hold ids. A guest reads that the field changed and no firm's name there, since a past one may
  be a firm of people they never saw.
- **The previous release beside this one** does not know the column. A trigger ends the firm's wait when an item is closed
  or a person is named in the field, so that release's writes pass the CHECKs; the transition record, a trigger's too,
  carries the firm from either.
- **Figures.** "Time waiting" gives a firm a row of its own for the time it was named. The time of its people is not added
  up under it: they stand in their own rows, with the firm's name beside them. Only a holder of the key that sees other
  people's rows sees a firm's. Status reports name no person, so no firm either.
- **Outside.** API v1 reads `waitingOnFirm` and filters by it, and does not set it; webhooks and rules carry the ids. The
  export of the project data holds the firms with who is from them, guests too by name: a wait on a firm would otherwise
  name nothing in it. An import that names an assignee's company leaves it alone.
- **Left out.** A firm's people added up in one figure, a page for one firm with its projects and items, firms from an
  address's domain, and setting a wait on a firm through v1, a rule's action or an agent's tool.
- **The owner's question 38** (the word "Firm") stands in one message for each place.
- **Tests.** `pm-firms.test.ts` (names, people, inviting, waits, what a guest reads and is refused, two at once),
  `pm-firm-tables.test.ts` (policies, CHECKs, the trigger, the record), `pm-analytics-waiting.test.ts` (random histories with
  firms), the matrix, the canary and the exports with a firm in them, and `pm-firms.test.tsx`, `pm-work-item-detail.test.tsx`,
  `pm-work-item-board.test.tsx` rendered.

As built (8.1b, what its sale needs first), 2026-12-27:

Nothing is on sale: the three lists of `src/lib/billing/module-plans.ts` are as they were. "How the module goes on sale",
above, says what is left.

- **The payment webhook asks what a subscription says it is** (issue 6852). It wrote every completed checkout onto the
  workspace's billing account and read one that named no plan as PRO, so the first subscription for a module would have
  replaced a customer's plan. Now `planNamedBy` (`src/lib/stripe.ts`) asks the price that is charged, then the
  subscription's own `metadata.plan` (in this order since issue 6854: the customer portal changes the price alone). One
  that names neither is acknowledged, writes nothing and leaves one line in the log with its id. Two
  things are kept from before: a subscription that is already stored goes on being read, whatever it names, and keeps the
  plan stored for it; and the rules of issues 5082 and 5316.
- **An owner starts no trial of what the organization already holds without a plan** (`HELD_WITHOUT_PLAN`, 409
  `MODULE_TRIAL_HELD_WITHOUT_PLAN`; the page offers none). It would have turned use without an end into 30 days. Only a
  module of `MODULES_HELD_BEFORE_SALE` can be held so, which means that nobody with a grant starts a trial of this one.
  The operator's own event still can.
- **An owner takes the files away with the records**, through the Platform's door and not the module's:
  `GET …/admin/module-exports/PM?file=<id>` hands out one file at a time, in the exit window too. It asks what the
  records' export asks, and gives only a file that export names. One that is being checked is refused as such, a held one
  is never given, and each is in the audit trail (`MODULE_FILE_EXPORTED`).
- **`VM check`, `pm-without-subscription`**, prints counts and nothing else.

**While the module may only be read.** The day after a plan lapsed, every way in was asked with the real readers
(`tests/integration/pm-read-only.test.ts`, "the walk" below). It also compares every table of the module before and after:

| Way in | What happens | Test |
| --- | --- | --- |
| Pages and API: a person, a guest, an API key | Every write is refused by one sentence, "This module is read-only for this workspace." Every read answers as before, except the 34 whose key is one that writes: they close with it (settings of mail, chat, webhooks and imports, what was deleted, the approvers' page of timesheets). One's own week of hours was among them until 2026-12-27; whoever sees time reads theirs now | the walk |
| A public form, and its link "Confirm my address" | Not there, as for an address nobody made. Nothing is stored; the visitor's page keeps what they typed. The link opens again when the plan is paid, inside its 7 days | the walk |
| An email to a project's address | **Mended.** It was thrown away. Its receipt is recorded, and it is read the night after the plan is paid. The sender hears nothing until then, and the usual answer afterwards | `pm-intake-email` |
| A comment by email | **Mended**, the same. It is posted within a quarter of an hour once the plan is paid | `pm-comment-email` |
| Slack: commands, "Create work item", its form | **Mended.** It answered that Slack is not connected. It says that the module is read-only for now, and the form stays open with what was typed. A link pasted there gets no preview | `pm-chat-acts` |
| Coming back from Google, Microsoft or Slack to finish connecting a calendar or linking an account | **Mended.** Those addresses are outside the module's path, so its door did not see them. Who began the day before was connected. Now the provider is asked nothing, nothing is stored, and the page says that the module can only be read for now | the walk; it names every route of the module outside its path |
| Signing out everywhere | **Mended.** The person's Slack links end at once, as they do in a workspace in full use | `pm-chat` |
| A page or a canvas | **Mended** (2026-12-27). No live document is handed out and no store writes over it. The screens said that the page can no longer be opened. They ask for none now (`moduleReadOnly` in `use-page-collaboration.ts`): a page is shown as it was last stored, a canvas as its text, with the drawing under Versions. One that was open stays in view and closes for writing. An item's "Here now" asks for no token either | the walk; `pm-page-body`, `pm-canvas-body`, `pm-here-now` |
| Rules, webhooks out, reports that are sent, imports, calendars, bells, digests: every job of the module | None is queued for the workspace. One that was queued pauses, and the sweeps take the work up again | the walk; `module-job-admission` |
| An agent with a key | **Mended.** It reads. It could report on a work item handed to it, and only reading one could end it. Its reports are refused, and reading picks nothing up and ends nothing | the walk |
| An agent's run that was under way | **Mended.** Its result was closed unheard. It waits, and is told when the plan is paid | `module-agent-runs`, `pm-delegate-runs` |
| An agent's suggestion | None can be made. One that waits can be read and rejected, not approved | the walk |
| A guest's invitation | Opens nothing for now, says so, and is not used up | the walk |
| A public link to a project | Shows nothing until the plan is paid | the walk |
| A member who is removed | Leaves the module's lists too, as before | the walk |

- **A receipt is not a letter.** For an email that waits, only the provider's id is kept. The provider keeps the message
  itself for about 30 days as far as we know, so an email that waited longer cannot be read any more.
- **What is not taken up again.** What somebody typed into a page in the last seconds before the plan lapsed, until their
  editor asks for its access anew (at most 45 seconds). A rule's delayed step whose time came meanwhile. A report that
  should have been sent more than 7 days earlier, which its page says. A file whose upload had just ended and was never
  checked, when it lasted longer than a day. An email of the module that stood in the outbox is not sent. Slack's word that
  the app was removed there: the connection reads as connected until something is posted next.
- **No new job.** The emails that wait are asked for by the nightly one that wakes snoozed requests.
- **A page says so.** Above every page of the module and of its settings stands one line: it can be read and not changed
  for now, why, that nothing is lost, and that the organization's owners find it under Modules and plans
  (`ModuleReadOnlyNotice`; a guest is told neither the module's name nor the plan). Until 2026-12-27 the buttons were gone
  without a word, and the settings told an Owner that changing them needs the admin role. The lines that name a role are
  left out then (`WhoMayChange`), and a page that shows nothing without the key says that what is on it is kept. A
  settings page whose key is off for that reason alone says "Closed for now" (`admin-page-gate.tsx`, for every module):
  only to somebody whose role, custom role and role in the module open the page once the module is back in full use.

As built (8.1c, how much AI the module used in a month, and a limit nobody has yet), 2026-12-27:

- **What was there.** A run records its tokens (`WorkflowRun.costTokens`), and the module's request for it says which
  project it was for (`ModuleAgentRun.groupId`). A question through the shared door records its tokens in the decision
  log, under a name that begins with the module's (`module-answer:pm-…`). Three budgets stand on such rows already: the
  workspace's for all its agents, an agent's and a project's. So the count is one read of those rows
  (`src/lib/agentic/module-ai-use.ts`), and nothing new is written. It reads numbers, times and ids; the texts are in
  other columns.
- **What counts.** A run that the module asked for, live ones with what they used so far, wholly in the UTC month it
  started in, as the budgets count it. A question to a model, also one whose answer could not be used, since it was paid
  for. The provider says what an answer came to at its end. One that was cut off before that (its time was over, the
  connection broke, it was too long) counts what had come of it, thinking included, at two characters a token
  (`ai/structured-call`), which errs upwards. A run's call that is cut off brings no part of its reply, so nothing can be
  said of it. Drafted reports and suggestions for requests are the two questions there are.
- **What does not.** The assistant: its turns are the workspace's, and which of them read this module nobody records. A
  run started on the agents' own pages or by a schedule, also one that then reads the module's work. An agent that works
  from outside spends its owner's tokens. Search by meaning and the hint of similar requests run on our own server and
  ask no provider. The page says the first three to its reader.
- **The months shown** are those whose rows are all still there. What a run was for is kept 90 days, so that is this
  month, the one before and mostly one more. A sum kept for longer would be a second meter beside the rows.
- **By project** for runs alone. A question's row names no project, and the log is only ever added to, so a column for it
  would be a change to the Platform's record of every AI decision. What agents used on a private project that the reader
  does not see, on a deleted one and past the first twenty stands in one line with no name.
- **The limit is one constant**, `AI_TOKENS_A_SEAT` in `src/lib/billing/module-ai-allowance.ts`: tokens for a seat and a
  month, `null` for every module. The amount is that times the organization's seats, over all its workspaces, since seats
  are the organization's. There is none on a server its operator runs, none without a subscription that names a number of
  seats, and none for an organization that holds the module from before it was sold. While there is none, asking costs no
  query (`tests/unit/billing/module-ai-allowance.test.ts`, `tests/integration/module-ai-use.test.ts`).
- **Whoever may hand work over is told first** (2026-12-27): once the amount is used up, the list of agents, the
  hand-over, the note under a comment and the box that answers an agent say on which day an agent can start
  again. Without an amount nothing is read.
- **The day it says a number**, two doors ask: the start of a run for an item (`MODULE_ALLOWANCE` among a request's
  refusals) and a question to a model (409, reason `AI_MONTH_USED_UP`). Both say the day it goes on. A run at work is never
  cut and what is asked at the same moment is not held back by a lock, so a month may end a little above its amount. An
  automation's hand-over fails with its reason and the rule goes on. Nothing else asks.
- **From 80 percent** the Owners and Admins of the module are told, once a month each, in the workspace that uses it: a
  bell of the type `GENERAL` with its own words, since a type of its own would need a release before it
  (decision 842).
- **The assistant is not touched by it.** It has a daily number of questions, the Platform's own.
- **The previous release beside this one** cannot meet the new refusal: it is written only once there is an amount.
  Migration `20270307120000_pm_module_allowance_refusal` admits the value in the CHECK of `DelegateSession`. The first
  release with an amount therefore comes after one in which every container runs this.
- **Left out.** An amount for a trial or for seats without a number, a price for more, a sum by person (it would measure
  people), and one kept for years.
- **Tests.** `module-ai-use.test.ts` (the count on real rows, two workspaces, the edge of a month, several workspaces of
  one organization), `pm-ai-use.test.ts` (who reads what, the news once a month, the limit by a stand-in amount),
  `agent-run-budgets.test.ts` and `module-answers.test.ts` (the two doors), `pm-ai-use.test.tsx` rendered.

As built (8.1d, first half: somebody without a seat is outside the module everywhere), 2026-12-29:

- **What was missing.** From the day a plan of this module counts seats, the module gate refuses every page and request
  of a person who has none. The module's own people did not ask for a seat: they would have been offered as an assignee
  and accepted as one, and have gone on getting bells, reminders and the daily email about work they cannot open.
- **Where it is asked.** `PmMemberRepository` is the module's one source of people, so it asks there: whoever may be
  named, asked or told holds a seat where seats are counted. A guest needs none (860). Nothing is read while the
  module is not sold, which is today: `peopleWithoutSeatInTx` of `src/lib/server/module-grants.server.ts` ends at the
  list of sold modules.
- **What names them already keeps them**, as it keeps somebody deactivated: a seat is given back in a moment. Their open
  work stays theirs and shows on the Workload page with no capacity, marked "No seat"; a private project keeps them in
  its list with the same mark; a guest still reads their name. Clean-ups that ask who would see a project
  (`viewersAmong`) ask as if they had one. Not everywhere, though: most pages take names from the list of members, which
  left them out, so there they read as a former member. "The rest", below, mended it.
- **One answer to who is seated.** The gate asked it with two queries of its own, which a transaction bound to one
  workspace cannot repeat, since a seat's place in the row depends on people of the organization's other workspaces. It
  is now the function `organization_module_seated_people` (migration `20270325100000_module_seated_people`), asked by the
  gate and by the module alike, for CRM and ERP too. `app_user` is answered about the workspace in its context alone.
- **At once.** A seat given or taken back is announced (`announceSeatChange`), so an open page or editor ends without
  waiting for its own next look.
- **Left out.** CRM and ERP choose their owners and approvers from the workspace's members in some twenty places of
  their own and have the same gap today, being on sale: issue 6939. A number of seats lowered by a subscription is
  not announced; open pages notice within a minute, as they do a withdrawn module.
- **Tests.** `tests/integration/pm-people-without-seat.test.ts` (offered, refused, told, still named; the same people as
  the gate, as seats come and go; the database's own answer), `tests/integration/module-seats.test.ts` (who is told of a
  change), the two pages' rendered tests.

As built (8.1d, the rest: names, forms and what waits), 2026-12-29:

- **Named, marked, and offered nowhere.** One rule for whoever has no seat and whoever is deactivated. The list of
  members (`GET /pm/members` without a project) tells a person of them too, last and marked (`Member.away`: `NO_SEAT`,
  `DEACTIVATED`). `usePeople` gives a picker those without a mark, and a name to whoever has one. The mark is words
  where there is room for them ("No seat", "Deactivated": an item's reviewers, the Firms page, a time approver), and
  in a menu that holds them already. A filter lists them, since their work is looked for. Rows of a list show the name
  alone.
- **Nobody learns a new name by it.** Of a deactivated person the list gives the name, no address. No guest is on it.
  A guest reads of somebody without a seat that they are not offered, never why (`NOT_SAID`), and of a deactivated one
  nothing, as before. The public API, an agent and every list for one project hold only whoever may be chosen.
- **A form drops nobody and is not stopped by somebody it names already.** Each sends its whole list, so one that
  could not show a person took them off unseen, or was refused because of them. It shows them now, marked, to be taken
  off on purpose, and the server asks only about new names: a project's intake, the review steps of an item and of a
  type, a checklist's signers, whom a template assigns to, an import's people, as recipient lists did before.
- **A review goes on naming them** in the round after a return and in the item a type's steps are copied to: each
  reviewer is asked again as their step opens, and may have a seat by then. Who is deactivated is left out of both, as
  before.
- **A name asked for in words means whoever is here.** "Maria's items" opens the list of the one Maria who may be
  chosen, also when an old account of that name is deactivated; it names somebody who is away when nobody else fits.
- **One refusal.** "Somebody chosen here has no seat in Islestone. Only people with a seat can be chosen." where that
  is the cause (`person-refusal.ts`), with the `reason` the caller had. A guest, a key and an agent read the old words.
- **Taken out of a private project**, they are counted and cleaned up after like anybody else.
- **A repeat waits and goes on by itself.** Its owner without a seat puts it on hold no longer: a held repeat tells
  nobody but its own page, and somebody has to come by and resume it. The night's run writes nothing and asks again
  the next night; the item's page says why no copy was made. The dates that passed meanwhile make one copy, the latest,
  as after any nights without a run. An owner who left or lost their role holds it, as before.
- **A rule fails, says why, and is held after ten in a row.** What it was to do belonged to its moment, so nothing is
  saved up: the execution says that somebody has no seat and can be run again. The bell of the hold says it too. An
  agent's hand-over whose asker has no seat no longer holds the rule at the first time.
- **An email that waited is asked again as it leaves** (`email-to-member.ts`), except what an outside requester is
  told of their own request. A post to a chat channel is made from what is true when it is sent. The bell "your reply
  was not posted" rings only for somebody the module is open to.
- **Who is told of a seat.** The module it is of, in the workspaces that hold it. Whoever gives the seat does not wait
  for it.
- **The workspace Owner's export asks for no seat** (decided 2026-12-29): it is the way out with one's own data, it
  asks the Owner's key, and it is audited.
- **Left out.** An invitation to a guest opens nothing while whoever sent it has no seat, and works again once they
  do; the list says so. An item copied while its assignee has no seat has no assignee. An import's assignee for rows
  that name nobody is asked for as before: no form sends it.
- **Tests.** `tests/integration/pm-people-without-seat.test.ts` (names, forms, repeats, rules, emails),
  `tests/integration/module-seats.test.ts` (who is told), and the rendered tests of the forms.

As built (6.3b, the delegate where people work):

- **On the item's page.** "Delegate" stands beside the assignee: whoever may hand work over picks
  an agent, is told what will follow (the agent at work stops; an item nobody is assigned to
  becomes theirs) and says what it should do. Both writes name the item's version, so nobody
  replaces an agent somebody else has just put there. A workspace with no agent to hand work to
  sees no row. The Overview shows the session: who handed it over, every entry with its writer,
  the agent's words as text and never as markup, the question that waits and the box to answer it,
  Stop, "Hand over again" and the earlier sessions with how each ended. The item's assignee, who
  may not hand work over, stops the agent and takes it off there. An action that names a proposal
  leads whoever may read the proposals to it.
- **In lists.** Rows, the item's own read and the read by key carry `delegate {agentId, name,
  status}`, in two queries for a page, none when no row has an agent. A "Delegate" column (off by
  default) and filter (agents, any, none) in lists, boards, timelines, calendars, saved views,
  automation conditions and dashboard widgets; its options are the agents that items the reader
  sees name (`GET pm/delegates/in-use`), since the agents that can take work now are for those who
  may hand it over. A board card says where a live session stands. The public API and an agent's
  own reads carry none of it.
- **"An agent asks you"** heads My Work while it holds something: open items whose agent waits for
  their assignee or for whoever handed them over, the oldest question first
  (`agentAsks=me&order=asked`). `DelegateSession.waitsSince`, kept by a trigger, carries that
  order. A partial index of sessions names a time and not the status: Prisma binds an enum as a
  cast of a text parameter, from which the planner cannot prove a predicate on it.
- **Notices.** The assignee hears that somebody else handed their item to an agent (the bell; an
  email if they choose it). Whoever handed it over and the assignee hear that the agent asks
  something (an email at once) and how the session ended (the daily digest): finished, failed,
  silent, stopped, or stopped by a named person, who hears nothing of it. That the starter may no
  longer hand work over is told to the assignee alone. A question asked while another waits rings
  nobody, so an agent rings again only after somebody wrote to it. An end the item itself causes,
  and a member's removal, ring nobody. A bell names the agent, the item and who did it, never what
  either side wrote, and reaches only members who still see the item.
- **Not here yet**: nothing starts an agent that runs here (6.3c), and no mention, rule or
  schedule asks one (6.3d).

As built (6.3c1, the runs behind an agent session):

An agent of the workspace's own is a profile (its instructions, tools and limits, approved by a
version) that the engine runs. Handing it an item starts a run; the run's end is its answer.

- **One seam, for every module.** A module touches no table of the engine (U25). It asks for a
  run through one Platform use case (`usecases/module-agent-runs.ts`): its own id for the
  request, the record it is about, the agent, the person whose authority it runs under, and the
  text. The Platform keeps the request (`ModuleAgentRun`: ids, times and closed codes, never a
  text) and gives it its run in the transaction that creates the run, so one id is one run or
  none. A trigger on the run's status marks the request ended, whoever ended the run (the worker,
  the reaper, an operator's stop), and the job `module-agent-run-results`, each minute, hands the
  outcome to the module's registered handler: at least once, ten attempts over about a day,
  closed rows kept 90 days. The pattern is Agent 365's reply outbox.
- **A trigger of its own.** A profile version says what may start it. `DELEGATION` joins that list:
  every reader knows it, and no version may be saved with it until the release after (6.3c2;
  decisions 812 and 842).
- **Which agents.** The picker offers both kinds: one that runs here (an approved version in force
  that allows `DELEGATION` and names `pm_get_work_item`) and one with a key of its own. One that is
  both runs here. A session keeps which it was (`DelegateSession.runsHere`).
- **What it is told** (`src/lib/pm/delegate/run-text.ts`). The item's key and what was written in
  the session: the newest message whole, so it holds 3,000 characters and not an entry's 8,000,
  and the rest, newest first, as it fits the engine's 4,000. The item's own text is not in it: the
  agent reads the item through its tool, so other people's words reach it as data and not as its
  task. The engine's text guard reads all of it and refuses a flagged one; the first agent's every
  start was refused, because the guard took "pick a supplier" for an instruction to answer A
  (mended in the guard).
- **How it asks.** A run ends with one text. One that begins with `QUESTION:` waits for a person,
  and the answer starts the next run; any other finishes the session. What the run proposed is
  listed as its actions, each with its proposal.
- **One run at a time.** What a person writes while a run works is kept, and starts the next one
  when it ends.
- **Whose authority.** Every run of a session works under whoever handed the item over, read
  again at each start, also when the assignee wrote the answer. The engine asks write authority of
  whoever starts a run, so a Reader who may hand work over in the module gets `NOT_ALLOWED`.
- **When it cannot start**, the session says why in one of six closed reasons and ends; only a
  full house (`BUSY`) waits, and the quarter-hour job tries again.
- **What is withheld.** An answer that carries a secret, or of a run that read personal data
  outside the module, which everybody who sees the item would read: the session ends as
  `ANSWER_WITHHELD`, and the run's own page keeps it for those who may read that.
- **Bounds.** The session's silence rules are for agents elsewhere. A run here has the engine's own
  (its caps, its reaper), and a request whose run never came to be is failed after ten minutes.
- **Stopping** a session, taking the agent off or handing the item to another stops its run at once;
  a session the item itself ended keeps its run's request until the job has stopped the run.
- **Reads.** The recommended scope (the item's project and the projects open to the whole workspace)
  is what every run has now: each live project is open to the workspace until private projects
  exist (8.4), which must then narrow it.

As built (6.3c2, agents that run here, on the pages):

- **"Handed a work item"** is a trigger on the agent's Behaviour tab and in the agent builder,
  offered where the workspace holds the module, or to a version that names it already: a module
  switched off must not take a trigger out of the next version without a word. A version with
  the trigger and without `pm_get_work_item` may be saved, and the form says that the agent
  will not be offered for work items.
- **Handing over.** The picker and the hand-over say which agent starts at once and which one works
  elsewhere and looks in by itself. A message to one that runs here holds 3,000 characters.
- **On the item's page.** The session says what its run is doing (starting, at work, waiting for an
  approval, paused, waiting for a free place), leads whoever may read runs to it, and says in a
  sentence why one did not start or how it ended. The page reads the session again every ten
  seconds while the run works and every minute while it waits, since the engine tells the module
  nothing of a pause or an approval. Lists and boards go on showing the session's status alone.
- **Stopped by the content guard** (2026-12-27). Such a run waits, in the engine, as one that waits for
  an approval does, and the page said so. It is told apart by what it waits on (`HELD_BY_GUARD`, no
  column of its own) and says that the check stopped it and what a person can do. A run the guard
  refused outright ends as `WITHHELD`, and rings as one that failed does. What to do is said to
  whoever may do it: only a person who can stop the agent and hand the item over reads that, and a
  message to it says that nobody reads it for now. **A bell says it too**: whoever handed the item
  over and its assignee, once a run, by the job that looks every fifteen minutes. It is of the kind
  an agent's question is (`PM_DELEGATE_QUESTION`, no new value), so one switch turns both off, and
  it says never what the check found. The job knows the news by the run's last change being later
  than the session's last sign, which it writes in the same transaction.
- **Not here yet**: no mention, rule or schedule asks an agent (6.3d).

Plan (6.3d, an agent asked by a mention or by a rule), written 2026-12-25:

However an agent is asked, one function decides it (`usecases/pm/delegate-ask.ts`): one item, one
agent at work.

| Asked by | Another agent holds the item | The same agent is at work | Nobody is assigned |
|---|---|---|---|
| Handing over | its session ends | refused: write to it | the person takes the item on |
| A mention | the comment is refused, and says so | a further word in its session | the person takes the item on |
| A rule | skipped | skipped | skipped |

- **A mention.** Whoever may hand work over names an agent in a new comment on a work item; the
  comment's text is what the agent is told. One agent a comment. The chip is a node of the item
  text, `agentMention`, that means something only where the session's entry names the comment
  (`DelegateEntry.commentId`), as a person's mention does only with its row. A description, a page
  or a page comment, an edit, an import, an email, an API key and an agent ask nobody.
- **The answer** stands in the agent session on the item's page and not under the comment, so
  there is one place to read and one box to answer in. The comment says which agent it asked and
  leads there.
- **A rule** gets one more action, "Hand to an agent": the event's item, one agent, and fixed words
  with no placeholder, since an item's title is other people's text and would reach the agent as
  its task. A rule on a date (an item due, a cycle started) is how an agent is asked by a schedule;
  a recurring rule has no item, so it makes one, and a second rule hands that over. Nothing writes
  the invocation `SCHEDULE`.
- **Whose rights.** A rule acts as nobody, and an agent must work for somebody. The rule keeps
  whoever last saved it (`PmAutomationRule.asksAsUserId`): they need the key to hand work over
  when they save, and when it fires. Gone, or without the key, the rule is held and says so. This
  is what inflect's own rules do with the agents they start. The owner's fifth choice, below.
- **Two releases** (decisions 812 and 842). A stored node or enum value that a container does not
  know fails its read. So 6.3d1 reads, shows and runs both and saves neither; 6.3d2 offers them.

| Part | Contents |
|---|---|
| 6.3d1 | The columns, the rule's action run and shown, the node read and shown, the ask itself; a save of either is refused |
| 6.3d2 | The agents in the comment's `@` list, the comment that asks; the action in the rule builder and the flow |

The owner's fifth choice: **whose rights an agent works with when a rule asks it.** Whoever last
saved the rule (recommended); the item's assignee, who did not choose it; or the agent's owner.

As built (6.3d1, a comment that asks an agent; read, shown and run, and no route stores one yet):

- **The node.** `agentMention { id }` in the item text's table, its editor schema and its
  sanitizer; `<@agent:id>` in plain text, which the search text and the snippets strip as they do a
  person's token. The sanitizer drops the node unless its caller admits that agent, and only a new
  comment by a person's own hand and the edit of a comment that asked it do. So a stored node is
  always one that asked, and every other text, an API key's and an agent's included, keeps its
  words and loses the chip.
- **What a reader is told.** `askedAgent` on a comment (its list, the write's answer, the Activity
  and the item's marked answer), read from the session's entry: the agent's id and present name,
  and the session. The page shows a chip from that and never from the text; a name nobody vouches
  for is "Unknown agent". Emails and an agent's own read of the comments give the name.
- **The ask.** `addComment` locks the item, writes the comment and asks (`askAgentInTx`) in one
  transaction; the run starts after the commit. The agent is told the comment as a person reads
  it, people by name, never by id or address. A refused ask refuses the comment, so its text stays
  in the box: two agents named, an author who may not hand work over, another agent at work, a
  closed item, too long a text, an agent that cannot take work.
- **Whom it rings.** The assignee hears that an agent started and not also that the item they
  watch has a comment, unless they asked to hear of comments. A further word to an agent at work
  is a comment to everybody.
- **Locks.** Item, then session, then the audit trail; a comment with files takes the usage row
  before the item. A transaction that changes a session twice makes PostgreSQL check its item's
  key again, which waits for whoever holds the item: an agent's report, a run's end and a person's
  message now hold that key first (`DelegateRepository.holdItem`). Without it a comment to an
  agent that wrote back at that moment could deadlock, and so could handing over.

As built (6.3d1, a rule that hands its item to an agent; read, shown and run, and no save takes one yet):

- **The action** `HAND_TO_AGENT { agentId, text }`: at most 2,000 characters, which one run of an
  agent takes, and no placeholder. Whoever saves such a rule needs the key to hand work over. The
  execution never holds that key: the person the rule asks as is asked for it each time.
- **Whose rights.** Every save of the rule writes its saver (`asksAsUserId`), whatever they
  changed, so nobody's rights are used by a rule as another person made it. Stopping a rule lends
  it nothing and changes nobody.
- **What becomes of an execution:**

| What stands in the way | Execution | The rule |
|---|---|---|
| The person left, or may no longer hand work over | failed | held at once, and the bell says why |
| The agent is no longer registered | failed | held at once |
| The person does not see the item | skipped | goes on |
| An agent is at work on the item, nobody is assigned to it, or it is closed | skipped | goes on |
| The agent cannot take work now, or its run was refused | failed, with why | goes on; ten failures in a row hold it |
| Every place for a run is taken | succeeded, and says that the agent waits | goes on |

- **Whom it rings.** The assignee hears which rule handed their item to which agent, also when the
  agent works with their own rights. The person the rule asks as hears what the agent asks and how
  it ends, not each time the rule runs.
- **The item's page** says "Handed over by the rule …, with the rights of …", and names the rule to
  every reader, as the Activity does. A rule purged with its project has no name.
- **Somebody leaves.** The notice about their rules, which "keep running", leaves out those whose
  agent works with their rights: each is held when it next runs.

As built (6.3d2, asking an agent in a comment, on the page):

- **The `@` list** of a new comment on a work item offers the agents that can take work after the
  people, under the heading "Agents", to whoever may hand the item over, while the item is open and
  the text names no agent yet. They are read when the person writes an `@`, not with the page. An
  edit, a description, a page and its comments offer people alone, and a pasted chip is kept only
  where the list would offer that agent. An agent spelled as its token in plain text is text.
- **Before posting** the box says what will follow: the agent starts at once or picks the item up
  later, gets the comment as a message since it is at work, or cannot be asked because another one
  is; and that an item nobody is assigned to becomes the person's. The server decides again, and a
  refused comment stays in the box.
- **After it** the comment says whom it asked, also once it is edited, and leads to the session on
  the Overview; the session's entry says that it was written in a comment and leads back to it,
  while the comment is there (`commentDeleted`). Both ways the focus goes along.

As built (6.3d2, a rule that hands its item to an agent, saved and offered):

- **The builder** has "Hand to an agent" among its actions: an agent out of those that can take
  work now, and the words. It says that the agent works with the rights of whoever saves, which
  items are skipped, and that placeholders are not filled in. Somebody who may not hand work over
  sees the action and the key it needs, and cannot save it.
- **Saying whose rights changed.** Turning such a rule on, and drawing an arrow from it in the
  flow, are saves too, so both say that its agent works with the person's rights now.
- **A template**, "Hand items that are due soon to an agent", asks for the agent and is offered to
  whoever may hand work over.
- **An agent that cannot take work now** stays in the list of the rule that names it, marked, and a
  save with it is refused.

Plan (6.3e, the assignee decides, and what an agent may write by itself), written 2026-12-25:

Until now an agent's proposal waits in the workspace's review queue and nobody is told. Islestone's
ADR sends it to the item's assignee, and lets a workspace Owner say that one agent may use one tool
without asking (its sections 4, 8 and 9; decisions 8, 9 and 10).

- **The assignee decides.** What an agent proposes in a session stands on the item's page, with what
  it would change, and is approved or rejected there. The queue stays the one place that decides:
  the page asks its routes, so a second approver, an expiry, a quarantine and the approver's own
  keys hold as before. Whoever else may approve still may. The assignee is told once, when the
  agent stops, how many of its proposals wait.
- **Automatic** is off, for every agent and every tool. An Owner turns it on for one agent and one
  proposing tool it was granted. It stands on the grant and goes with it.
- **It never loosens the Platform's own rule.** The strictest of the policy card, the risk tier and
  the autonomy level must already say `AUTO_APPROVAL`. An agent without a card, one that needs two
  approvers and one nobody assessed cannot be raised, and the switch says why.
- **Only where the item's assignee asked for it.** The write acts for the person who started the
  live session on that item, by handing it over or by a mention, and that person is its assignee
  now. A session somebody else or a rule started proposes, whatever the switch says.
- **Only on that item**: a change, an assignment or a comment on it, or a new item beneath it.
  Anything else the agent wants is a proposal.
- **It is a proposal that was decided at once.** The row is written, guarded and kept as every
  other, and says that no person decided it. The write is the one an approval makes, as the person
  the session works for, and the audit entry and the Activity name the agent, the person and the
  proposal. Where it cannot be made, the proposal waits for a person as before.

| Part | Contents |
|---|---|
| 6.3e1 | The proposals on the item's page and the notice; the columns; everything that reads a proposal no person decided |
| 6.3e2 | The Owner's switch, and the write |

The owner's sixth choice: **whether an agent may ever write without an approval in this product.**
*Decided on 29 December 2026 (858), as recommended:* yes, off until an Owner turns it on for one
agent and one tool, and never on an item that came from outside. 6.3e1 does not depend on it.

Plan (6.3f, budgets), written 2026-12-25:

- **Tokens per calendar month in UTC**, as the workspace's own budget here counts.
- **An agent's budget** is the Platform's (`RegisteredAgent`), set on the agent's page by whoever
  sets the workspace's, and holds for every run of that agent, a module's or not. **A project's
  budget** is the module's, set in the project's settings by whoever may edit the project, and holds
  for the runs that sessions on its items start. A run is charged to the project its item was in
  when it started. Neither set means that the workspace's alone holds, as today.
- **Reserved before the run.** The run's own row is the reservation: in the transaction that
  creates it, under one lock, a finished run counts what it used and a live one the most it may
  use. So two runs at once never both pass on the same remainder, there is no counter to leak, and
  what a run did not use is free again when it ends.
- **The hard stop** is the refusal to start. A run at work is held by its own token cap, which was
  reserved. The session ends and says which budget is used up.
- **Shown**: used and budget for the month beside each setting, and what a session's runs used.
- **An agent that runs elsewhere** spends its owner's tokens, which nothing here can count. It is
  held by the actions its policy card allows, and the pages say so.

| Part | Contents |
|---|---|
| 6.3f1 | The columns, the reservation, the refusals read and shown, what was used; no budget can be set |
| 6.3f2 | Setting both budgets |

As built (6.3e1, the assignee decides; and what a write nobody decided will be read as):

- **On the item's page** what waits for a decision stands above what the agent wrote, whichever of
  the sessions shown it is from, with what it would change, until when it can be decided and how
  many approvals it has of how many. Approve is under the change it approves and never inside a
  fold. Every entry that named a proposal says how that stands: it waits, who approved or rejected
  it and when, nobody decided in time, held back. A page opens the twenty oldest and counts the rest.
- **Who decides there:** the item's assignee of now, also about what an ended session left, and
  whoever may open the review queue. Everybody else who sees the item reads it. A change is made as
  the person who approved it, as in the queue.
- **Two routes of the item's own**, `…/delegate/proposals/:id/approve` and `/reject`, where the plan
  let the page ask the queue's: those ask for an administrator's key, which most assignees do not
  hold. They call the queue's own use cases, so a second approver, a closed window, a quarantine,
  the guard's second scan and the approver's keys are asked in one place. Who may only read the
  workspace is told so and decides nothing, whatever their role in the module.
- **What the page withholds**, since more people read it than the queue: the contents of a proposal
  whose run read somebody's own data outside the module (the person it ran for sees them), of one
  that seems to carry a secret, and of one about an item the reader does not see. Those, and one the
  guard marked, are decided in the queue, and the page says so.
- **The notice.** When an agent stops and proposals of the session wait, the item's assignee hears how many
  in place of how it ended: one end, one bell. It is another sentence of `PM_DELEGATE_ENDED`, so an
  older container shows it. Whoever else is told hears how it ended.
- **A write nobody decided has a status of its own, `AUTOMATIC`**, and is no `ACCEPTED` without a
  reviewer. Whatever counts, samples or paces what people approve filters on the statuses a person
  sets, so it stays true with no change: the approval rate, the reviewers, the bias signals, the
  circuit breaker, a run's resume. The row names whom it was made for (`automaticForUserId`). The
  database refuses one that names a reviewer, was not clean, or needs two approvers, and keeps one
  that made something as what it is.
- **What reads it:** the queue, a run's steps, the item's page, the approval statistics
  (`approvals.automatic`) and the AI features page's count each say that nobody reviewed it. The
  sample audit draws none: it asks whether an approval means anything, and there was none.
- **Who wrote it.** A comment, a marked answer and an Activity entry an agent made by itself name the agent
  and the person whose rights it had. What a person approved stays that person's own act.
- Nothing of this release writes such a row or turns anything on. An item page that is open while
  somebody decides in the queue shows that at its next read.

As built (6.3e2, the Owner's switch, and the write):

- **The switch** stands on the grant's row of the agent's Tools tab, only for a tool whose module lets an agent
  write by itself: PM's four that make or change one item or comment. A plan, new dates, an answer to a
  form and all of CRM's wait for a person. Only the workspace's Owner turns it on, by the
  key and the built-in role alike and never a credential, after reading what it means. Whoever may
  give the agent its tools turns it off, at once. A tool taken back and granted again starts off.
- **It loosens nothing.** It cannot be turned on while the agent's own rules ask for a person, and
  the row names each of them: no policy card, a card that asks for an approval, no risk
  assessment, a tier or an autonomy level that asks for two. Rules made stricter afterwards leave
  the switch on and without effect, and the row says that too. An agent made with the agent builder
  in a workspace without GRC has no policy card, so it stays with proposals.
- **A proposal first, always.** The row is written, guarded and pinned as every other; only then is it
  asked whether nobody has to decide it (`usecases/agent-proposal-automatic.ts`, which lists the
  rules). Any "no" leaves it waiting, so nothing an agent asked for is lost and its call never
  fails for this. The agent is told what was made and what waits, not which rule it met.
- **The write is the approval's**: the same second scan, the same claim, the same `apply`, with the
  assignee's own keys as they are now. What differs is what is said of it: status `AUTOMATIC`, no signature,
  "no human review" in the decision log, an audit entry with the agent, the person and the Owner
  who allowed it. A bell and its email name "Helper (Ada)" where they named Ada alone.
- **For whom and on what is the module's to say** (`ModuleProposalAction.automatic`): the live
  session of this agent on this item, begun by handing over or by a mention, by the person who is
  the item's assignee now; and only in that session's own run, or through the agent's own key where
  it works elsewhere. What somebody asks the same agent in the assistant is not that work and waits.
  All of it is asked again inside the write, so an item reassigned or an agent stopped in between is refused.
- **Once somebody else has written to the agent in the session, by its box or a mention, the rest of that
  session waits.** The agent does what it is told there, so another member's order would otherwise be
  carried out with the assignee's rights and be said to be the assignee's. A session begun again
  after it is stopped starts without it.
- **A run that read a person's own data outside the module writes nothing by itself** (`READ_ELSEWHERE`):
  a CRM record or mail could reach whoever reads the item. It is the question the module already asks
  before it shows a run's answer. An agent that works elsewhere through its own key leaves no
  record of what it read for which work, so its proposals wait as soon as one of its tools could read such
  data (decision 862; until then CRM and ERP were never beside the module).
- **Once.** The same thing asked again in one session waits for a person, whatever became of the
  first: made, rejected, or undone by somebody. Two calls at once make one, since the claim holds the
  grant's row. After a hundred proposals of one kind in a session, the rest wait.
- **A write that fails is tried once more and then handed back**, which an approval never is: the
  module knows a proposal by its id and makes nothing twice. The nightly expiry sweep does the same
  for a process that died in between, after a quarter of an hour. Naming what was made is tried twice
  too. If both fail, the sweep hands a person a proposal that has been made: approving it
  finds the record, and rejecting it takes nothing back.
- **Not changed:** the tools' descriptions still say that nothing is created. A workspace pins that
  text, and a changed one stops every agent that has it until somebody approves it again. The answer
  to the call says what was made, and a run here is told to read it.
- **What a person does meanwhile counts at once.** A run keeps the policy card it began under. A card made
  stricter in the middle of one, or a tier raised, still stops what nobody decides: the agent's rules are read
  again, as they are now, in the transaction that claims the proposal. And a session that waits for an
  answer, or for its next run, has no run, so the agent's own key writes nothing on it by itself.
- **Left as it is:** the switch is held while a proposal is claimed, and the record is written in a
  transaction after that, so one write may land in the instant after the switch was turned off. A change and
  an assignment are held to the item's version and not to the session, so one may land in the instant after
  the agent was stopped.
- **A project's rules act on what an agent made**, as on any change, and the dialog says so.
- **The review of the workspace's agents** (an access review of registered agents) says it too: a grant in
  the reviewer's pack names the Owner who allowed it and since when, and the page counts such tools.
- Nothing turns itself on.
- **An item from outside always waits for a person** (decision 858), whatever the switch says, and so
  does a new item beneath it. `WorkItem.fromOutside` says so for good. Its database default is TRUE,
  so an item whose writer names no value (an older build during a rolling update or after a rollback)
  counts as from outside; `WorkItemRepository.create` requires the value, so only Inflect's own create
  path says false. It is written once, by `createWorkItemInTx` and the insert below it, for an item made
  - of a request, by an import, or with an API key, which passes on what some other program was given;
  - of a Slack message, whose author may be of another company or a program. `/islestone new` is a
    member's own words;
  - of an item that is marked: by a repeat, by a project template that was saved with its items, or by a rule
    that puts the item's title into the new one's. Of a source that is not marked, a sub-item that is
    stays marked. A template saved before the mark cannot tell, so what is made of its items is marked;
  - by an agent on its own, beneath the item it works on. Nobody read its words, and the agent may have
    them from an item of somebody outside. One a person approved is not marked.
- The migration `20270402100000_pm_item_from_outside` marks the requests, imports and repeats that were
  there before, and what stands beneath those copies. The next migration (`20270403100000`) says it once
  more for what the release before made while this one was put out. Not a copy whose repeat was removed, nor what
  a key, Slack, a rule or a template made: only workspaces of the preview hold any. A mark, and not a
  look at the request, because a request is deleted 90 days after its decision. Every request counts, an
  internal form's too, because whoever sends one may be somebody who can change nothing in the project.
- **What does not count as outside**, on purpose: a request merged into an item that was there (no
  tool shows an agent its text); an item a person typed or made of an item template, whatever they pasted
  into it; a comment, and what a key changed or commented later; and what a guest wrote. A guest who
  contributes may make these changes themselves, and one who only reads writes nothing. What anybody planted in such an item is held to that item: the agent
  can write there and beneath it, in the assignee's name, and nowhere else (the suite of 6.6a shows it).

As built (6.3f1, the budgets counted, reserved and shown; no route sets one yet):

- **What a run is counted at.** `WorkflowRun.tokenCap` is the most it may use, from its agent's card
  under the engine's ceiling, written when it starts. A live run counts at that and an ended one at
  what it used. Every engine holds each part of the run to it, so a card widened while a run waits
  for a person lets the run use no more than was reserved; a card narrowed meanwhile binds at once,
  as before. A run an older release started has none and counts at the engine's ceiling.
- **The check** (`src/lib/agentic/run-budgets-policy.ts`) runs in the transaction that creates the
  run, after its row, so the run counts itself: first the agent's, then the group's, each under a
  lock of its own that is taken only where a budget is set. A refusal rolls the run back. The
  workspace's check is untouched and comes first.
- **The seam.** The module hands over a group's id and its budget with each request
  (`ModuleRunRequest.group`); the Platform writes the id on the request in the transaction that
  gives it its run, and never learns that it is a project. The id goes along without a budget too,
  so one set in the middle of a month counts the runs since its first day.
- **What each run means for its agent's budget:**

| Run | Counts |
|---|---|
| Waits for an approval, or is paused | at the most it may use, until somebody decides or stops it or its time runs out; that may be days |
| Closed by the reaper | what it had recorded; what a dead worker spent and did not record counts nowhere |
| Started by a rule, a schedule, a question, a message, an A2A peer, a test run or a key | as every other: each start that names an agent passes the one place that creates runs |
| A sub-agent's work | in its run's own tokens |
| Started by a person without an agent, and the in-product assistant | not to an agent; the first to the workspace's alone |
| Started last month and still at work | wholly in last month |

- **How far a month can end above a budget**: by the one model call that was at work when a run
  reached its cap, since a call is charged when it returns. The next start sees it.
- **Cost.** A run of an agent without a budget asks nothing more: the budget comes with the read of
  the agent's row that admits the run, or, on the static engine, with one read by the key. The sums
  read one agent's or one group's month by an index. Neither index names the module: under row-level
  security a comparison of an enum is no index condition, which a test on 20,000 rows holds.
- **Shown.** The agent's page has "Tokens this month": used, and what open runs may still use, since
  that is why a budget can refuse before it is spent. The item's page says what a session's runs
  used, and nothing of a session older than the 90 days the Platform keeps their requests. Both
  refusals have their sentence on the session, in both languages, and in a rule's execution, whose
  details are in English as all of them are.

As built (6.3f2, setting both budgets):

- **An agent's budget** is set in the card "Tokens this month" on its page, through
  `PATCH admin/agents/[agentId]/budget`, by whoever sets the workspace's (`admin.agent_registry` and
  the same floor). Audited as `AGENT_TOKEN_BUDGET_SET` with both values. A retired agent takes none.
- **A project's budget** is set behind "Agent budget" on the project's page, through
  `GET` and `PUT pm/projects/[projectId]/token-budget`, by whoever may edit the project
  (`pm_projects.edit`). The path does not say "agent": no route of a module may be an agent surface.
  Audited as `PROJECT_UPDATED` with both values. An archived project takes none. The project's own
  read does not carry the budget, so a person who may not edit the project does not see it.
- **The bounds are the workspace's**: none, 0 for no runs, or from one run's ceiling (200,000) up. An
  agent whose card caps a run lower takes no smaller budget either: its card may be widened later,
  and the budget would then refuse every run while it reads as one.
- **One form** (`src/components/agentic/MonthlyBudgetFields.tsx`), taken out of the register page's
  panel, serves all three budgets. It refuses what the server would refuse, with the reason.
- **Beside each setting** stand the month's use and what open runs may still use; the dialog and the
  page say that a run which works elsewhere is not counted, and what holds it instead.
- **A new budget decides about the next start.** A start that read the budget a moment before it was
  changed is held to the one it read.

Plan (6.4, the assistant and projects), written 2026-12-25. The module gets no assistant of its own.
The product's one learns the module, which declares what it needs as data; the engine, its guards and
its limits stay one:

| Part | Contents |
|---|---|
| **6.4a** It understands projects | The declaration; scope and nameable pages; the page with its filters and the item open beside it; quoted paths; proposing tools by key; words, first questions, coded sentences; the palette's question |
| **6.4b** It shows and links | Item cards and links to the records an answer names, "open this list" |
| **6.4c** Its suggestions can be decided | All proposals of a turn, decided in the conversation by whoever may |
| **6.4d** Everyone who should have it | Workspaces that hold only this module, the module's role in the gate, the answer without a model |
| **6.4e** It reads analytics and pages | Read tools for counts, throughput, flow and forecast, and one for a page's text |

6.4d follows 6.4c: a workspace with only this module has no page where a suggestion could be decided.

As built (6.4a, the assistant understands projects):

- **The declaration** is `src/lib/modules/pm/assistant.ts`, read through `src/lib/modules/assistant.ts`:
  the module's subject, eight fixed rules, the records its pages' addresses name, its filters' names in
  the list tool, first questions with their keys, and where its words are. Pages and nameable routes are
  the manifest's, never repeated. CRM and ERP declare nothing yet, and nothing changes for them.
- **For whom.** A module speaks to a person when the workspace holds it and they hold its opening key
  (`pm.view`). For everybody else the prompt is what it was, to the byte: two fixtures captured from the
  code before this part hold it so.
- **Who is asking** stands in the rules as a member id. No read tool says it, and "my work" had no "my".
- **Where the person stands** (`module-scope.ts`) is said in keys and ids alone, in the form the module
  writes them. An address with words where a key belongs, or of another workspace, says nothing.
- **The item in the side sheet** reaches the assistant through the page context, with no new request
  field. The hook for that had no caller, and called from an effect it would have reported without end.
  The launcher and its shortcut are out of reach under an open sheet, so today the palette is the way.
- **Filters**: several values are sent together, and one that cannot be sent is named without its value.
  Both used to be left out without a word, on every list of the product, and the assistant then
  answered about a longer list than the one on screen.
- **Paths.** The check that replaces an answer naming an invented page let no path through that is not a
  page. An answer about an item called "Fix /api/login" was thrown away whole. A path that stands in the
  person's words or in what a tool returned this turn is a quotation: it stays, and is never a link.
- **Proposing tools** are offered to a person only with the key each asks (`assistantTools`). Before, the
  model was told it could, tried, and left a denial in the audit log under the name of someone who had
  only asked. An agent or a key is offered what it was: its refusal is a signal worth a row.
- **The server's own sentences** (what became of a proposal, a refusal, an early stop) carry a code beside
  the English text (`sentences.ts`), and the sheet words them. The text stays the record: it is sealed,
  logged and sent back as history. A code the sheet does not know shows the text. The two request limits
  are now said as limits; both read "could not complete this" and sent people to the review queue.
- **The palette** offers "Ask the assistant: ..." as its last row once every search has answered, so it
  never takes the Enter meant for a record. It fills the question box and sends nothing.
- **Left for 6.4d**: the answers without a model, which are English and about compliance.

As built (6.4b, it shows and links):

- **What may be linked** is what the module's read tools returned in the same turn, to the person who
  asked. The declaration reads it from the fields that carry an id with its key
  (`src/lib/modules/pm/assistant-records.ts`), never from a text: an item called "Do WEB-7 first" does not
  make WEB-7 a link. A refused, failed or flagged call leaves nothing, and so does a comment read, whose
  result names its item by id alone.
- **What goes to the browser** is one `records` event after the answer, and the same field on the JSON
  answer: kind, id and key of the records the answer names, at most 20, in its order. A project is found
  by its key or by its name of three letters or more; the name stays on the server.
- **One scanner** (`src/app-layer/ai/assistant/records.ts`) finds the words on the server and in the sheet.
  The plan named `segmentKeys`. That is the module's own code, which the Platform's sheet may not import,
  and it knows keys but no names; two scanners could also have linked a word the server never chose.
- **The cards** are the module's (`components/pm/assistant/AnswerRecords.tsx`), loaded with the first
  answer that has one, through `components/assistant/module-records.tsx` and its seam. They read the routes
  that exist (`GET pm/work-items/refs`, `GET pm/projects`, `GET pm/members`); no route changed. An item
  that is gone and one the reader may not see are word for word the same row.
- **Following a link** to a record closes the sheet and stays in the workspace's shell, so the
  conversation is there when the assistant is opened again.
- **"Open this list"** is the last list that was read, on the page that shows exactly that list. There is
  none where an argument has no filter there: a team, a parent, a creator, archived projects, `due=soon`.
  A search by words has none either, since the event carries no words. One status opens on its
  project's own page, the only one with that filter, when the turn has read the project. The link loads
  the page in full: a list takes its filters from the address when it loads, and a person who is on that
  list already would see no change from less. The conversation ends there, as with the links to pages.
- **None of this** for a sentence the server composed: what became of a proposal, an answer replaced for
  naming an invented page, a turn the guard stopped, a model that was not to be had.

As built (6.4c, its suggestions can be decided):

- **Who asked is on the row**: `AgentProposal.askedByUserId`, written with the row and never changed (a
  trigger, which also refuses to name somebody on a row that names nobody), and on no row an agent, a key
  or a run made (a CHECK). The assistant says only that it is the assistant; the queue's own use case
  writes the person, so no caller can name somebody else. It is not `composedByUserId`: here the model
  wrote it and the person asked, and the rule that a composer may not approve stays what it is.
- **Every proposal of a turn** is on the answer and in its event (`proposals`), each with its own verdict.
  The single `proposal` stays for a page from before. A turn that queued one and had another withheld used
  to say only "Not queued".
- **The routes** are `GET pm/suggestions?ids=` and `POST pm/suggestions/[proposalId]/approve` and
  `/reject`. They answer the person who asked and nobody else: a suggestion of another person, of another
  workspace, or about an item or project they do not see reads like one that never was, decided ones too.
  The plan let whoever may open the queue decide here as well. They decide in the queue, as before: a
  second door would show them nothing the queue does not, and ids are not a secret to rest a rule on.
- **One way to decide.** `decideSuggestion` reads the proposal again for the person and hands it to
  `decideModuleAgentProposal` (6.3e), which calls the queue. The window, a second approver, the second
  scan, staleness, the change's own key, inflect's write and the audit entries are asked there.
- **"May the person who asked approve it themselves?"** is one constant, `ASKER_DECIDES` in
  `src/lib/pm/suggestions/types.ts`, `true` until the owner says otherwise. With `false` the card shows the
  change and says who decides; an asker who may open the queue still decides, as they could there.
- **A request sent twice.** Asked again for what they already did, the person gets how it stands, and
  nothing is written. Any other late decision gets the queue's refusal. After every refusal, and after an
  answer that was lost, the card reads the suggestion again, so it never guesses.
- **An approval that broke off.** The queue takes the proposal before it makes the change and never gives
  it back, so an approved row may have changed nothing. The card says "approved" only beside a change that
  is known to be made: the queue recorded it, or the module's own row (`PmProposalResult`), written with
  the item or the comment, proves it. Otherwise it says that this is not confirmed, and reads once more
  after five seconds, since the write may still run.
- **The card** (`components/pm/assistant/AnswerSuggestions.tsx`) stands on 6.3e's `ModuleProposalReview`:
  the change, and under it the control. What came of it takes the focus the button had, and links to the
  item. Where the card, its route or the row's asker is missing, as beside a release from before, the note
  that leads to the review queue stands, as it did.
- **Left**: a turn that was refused or broke off after it had queued something names no ids, so that one is
  decided in the queue. Asking the same in words ("approve it") does nothing, by design.

As built (6.4d, everyone who should have it):

- **One function says who has it and what for**: `assistantAccess` in `src/lib/modules/assistant-access.ts`.
  The gate, both routes, an open stream again while it runs, and the shell (button, shortcut, top bar,
  palette) ask it. The answer is three facts: whether the compliance product is part of it, which modules
  are, and whether it may propose. The turn's prompt, pages, page context and tools follow from that one
  value, read once a turn.
- **Two grounds.** The compliance one is what it was, to the byte in the prompt. A module opens it for a
  person who may open that module and may write, in inflect or in the module (`writes` in the module's
  declaration, held equal to the keys its proposing tools ask for). An API key gains nothing by a module.

| Person | Beside the compliance product | With this module alone |
|---|---|---|
| inflect Owner, Admin, Editor; Owner to Viewer in PM | both, as before | projects, may propose |
| inflect Reader, Auditor; Owner, Admin, Member in PM | projects, to ask | projects, to ask |
| inflect Reader, Auditor; Viewer in PM | none, as before | none |

- **Closed until the deployment opens it**: `AI_ASSISTANT_MODULE_ACCESS=1` (`docs/deployment.md`). Unset,
  the table is the one before. The owner's two questions are two constants in the same file,
  `MODULE_ONLY_WORKSPACES_HAVE_IT` and `MODULE_WRITERS_HAVE_IT`.
- **What a person of the module alone reaches.** Tools are narrowed by whose they are, not by their keys: a
  Reader holds the keys of most compliance tools, and `list_tasks` asks for one that every role has. Without
  a model they are told that there is none, and where their work is; the counts of risks and controls are
  not for them. A compliance page they stand on is not described, and an answer may not send them to one.
- **Without inflect's write one only asks.** The queue asks that write of whoever approves, so a person
  without it would be shown a suggestion they can never accept. They can make the change by hand.
- **Withdrawn in the middle of a turn**: the stream goes on only while the person still has all it began
  with. An Editor made a Reader is cut now; they were not before, because a Reader too holds the key to
  the controls. A Reader who asks gets a plain 403 before a stream is opened.
- **The review queue is reachable** in a workspace with this module alone since #6796, for an administrator
  or a reader of the agent register; the plan was written before that. For everybody else it never was, in
  any workspace: an Editor was linked to a page that refused them. The note and the assistant's sentences
  now link for those who may open it and tell the others that an administrator decides.
- **The answers without a model** carry codes like every other sentence of the server's, so a Bulgarian
  reader has them in Bulgarian.
- **The daily number stays one per workspace** (`AI_RISK_DAILY_QUOTA`, 50, shared with every AI feature).
  Opened to a team, it is used up sooner, and the Editors who had it alone find it used up too. The
  settings page says who shares it and how many it is, and only an operator can raise it, for every
  workspace at once. A number of its own for each workspace, or for the module, is left.

As built (6.4e, it reads figures and pages):

- **Five read tools, for a person alone**: `pm_get_analytics` (counts, throughput, durations, flow, a burn-up),
  `pm_get_cycle_progress`, `pm_get_forecast`, `pm_search_pages` and `pm_get_page`. They are ordinary tools of
  the one funnel, with the permission keys of the pages (`pm_analytics.view`, `pm_cycles.view`,
  `pm_pages.view`), the same guards and the same audit row.
- **Question 4 is one function**, `mayUsePersonTools` in `src/lib/modules/person-tools.ts`: the assistant's own
  call, for somebody signed in. It is asked where the tools are listed and where a name is resolved, so a key,
  a registered agent, a run (one a person started too), a schedule and `/api/mcp` neither see nor call one.
  The names stand in a list of their own (`MCP_MODULE_PERSON_TOOL_NAMES`), so nothing that walks what an agent
  may be given meets them, and the scopes they name are ones no key can be given. The file says what to move
  to open one to agents.
- **No second calculation.** `usecases/pm/assistant-analytics.ts` calls the pages' own reads and writes them
  out: each number with its unit, its period and what it counts, "not enough history" in the pages' own words, and a
  forecast with its chances and assumptions. The draws of a forecast follow from its filters, so it is asked as
  the page that shows it asks it: with a cycle's team and a milestone's project where nothing else narrows it, and read
  through `parseForecastQuery` as an address is. The dates are the page's. Of an archived project it says that its open
  work is not counted.
- **Decision 332 is kept by what the tools take.** No filter names a person or takes words, and the time people
  keep others waiting is not read, so a ranking cannot be asked for one person at a time. A figure says nothing
  of who does the work; it holds the names of records and the titles of the ten items longest in progress. The rules say it as well, to everybody the module's assistant answers.
- **An id nobody sees is refused**, not counted as nought: nought would be an answer that looks true. The answer
  says by name what the figures are over.
- **A page's text** is what the export (A27c) writes, as the person may read it now: "No access" for what they may
  not see, a canvas as its shapes' texts, items and pages named without addresses and listed beside the text
  with their ids. The words stand as they were written (`pageToReadingText`), without the export's escapes, marks
  and link addresses: the guard on the way to a model did not know an escaped secret or a bold letter in an order, and
  took the id in an ordinary SharePoint link for a secret, which ended the turn. It comes in pieces under 24,000 bytes, cut after a line, each saying where the next begins.
  A longer result would lose its end, and with it the mark that says whose words these are. The tool call
  is audited; it is not recorded as an export, because nobody is handed a copy of the page.
- **Links.** A page whose text was read is linked below the answer, named or not (`read` on a seen record),
  with the title the person may see at that moment. Figures link the pages that show them (`viewsIn`, `views` in
  the `records` event). The Analytics page takes no filters from its address, so figures over one record link
  that record's page beside it; a forecast over filters links the work items with those filters. Two links of a
  kind that nothing on screen would tell apart are both left out.
- **First questions**: one about the pace on Analytics, one about the end of a cycle's work, one that sums up the
  page a person is on, each only for a person who holds its key.
- **What reaches the model provider** grows by the text of pages (`docs/sub-processors.md`).
- **No switch of its own.** Who has the assistant in the module has these tools as far as their role reads the
  pages; the daily number is the same.
- **Left**: goals and initiatives have no list tool, so figures over one are for a person who stands on its page.
  A dashboard is neither read nor changed.
- **Found, and left for a change of its own**: every tool's description and schema are pinned in a workspace on
  first use, and a changed one is refused there until an administrator approves it. The page that approves reads
  `allToolDefinitions` (`src/lib/mcp/tool-definitions.ts`), which holds the built-in tools and no module's, these
  five included. Until that is closed, a changed word in a module tool's description closes the tool for good in
  each workspace that has used it.

Plan (6.5, the knowledge index), written 2026-12-25:

- **PM's text goes into the Platform's knowledge store**, not a second one: what an item and its
  comments, and a page and its comments, say. The same embedder, chunker, encryption and rebuild.
- **The module says whose a passage is and who may read it.** The Platform keeps a module's name and
  an opaque scope on each row, admits the scopes the module hands it, and gives each hit back to the
  module, which reads the live record again before anything is shown.
- **Two releases before a row.** A container that searches every vector as GRC's must be gone before
  a module writes one, so the readers go out first and the writers with the next release. A switch
  of the module's own, off, is the second barrier.

| Part | Contents |
|---|---|
| 6.5a | The two columns, their policy, two graphs; search, count and rebuild say whose rows. Nothing writes a module's row |
| 6.5b1 | The sources a module declares, the Platform's index, move and delete functions, the switch; the first index goes. Only after 6.5a is released |
| 6.5b2 | Marking at every write, delete, restore, purge and move; the jobs and the first fill |
| 6.5c | Search by meaning, "Related by meaning" on the item, the measurements at scale |
| 6.5d | The evaluation, the similarity floor and the agent's tool |
| 6.5e | The first measurement with the real model, and what it changed |

As built (6.5a, readers of a module's knowledge rows; nothing writes one yet):

- **The columns** `sourceModule` and `moduleScopeId` stand on `KnowledgeChunk` and
  `KnowledgeChunkEmbedding`. The plan called the second one `scopeId`, a name the schema may not hold
  since the certification scopes were removed (`tests/unit/scope-guardrails.test.ts`). The vector's
  row repeats its chunk's two values, because a partial index and a filter inside the vector scan
  read only their own table. The store copies them from the chunk at every write, so no caller can
  name them. A CHECK refuses a scope without a module.
- **Saying nothing means "no module"**, in a search, in the count behind it and in a rebuild. So a
  caller that forgets misses a module's rows and never reads them, and GRC's search did not change.
  The policy `module_visibility` holds the rest: a request without the module reads, writes and
  deletes none of its rows, whatever it asks for.
- **Two graphs.** One vector scan reads at most 20,000 rows and filters afterwards, so 100,000
  comments in one graph with 100 policy passages would hide the passages. Measured with 40,000 rows
  of the module beside 5,000 of GRC's in one workspace: GRC's search is planned on its own graph, and
  with few rows of its own it stays on the exact scan.
- **Few rows are read exactly**, whatever stands beside them: the count takes the module and the
  scopes, so a person or a key with one small project gets the exact answer.
- **An enum is no index condition under row-level security**, so the statements spell out `IS NULL`
  and `IS NOT NULL`, which are the graphs' own conditions, and the B-tree reaches a project's rows by
  its scope.
- **The dimension check reads one row.** It asked for every distinct count, which read each vector's
  row of the workspace at every search and every write of eight.
- **The rebuild takes a module** (`scripts/knowledge-reindex.ts --module=pm`) and never deletes the
  other kind's rows. A workspace that does not hold the module is refused.
- **For 6.5b.** A move changes the chunk and then its vectors, in one transaction; an index run at
  the same moment can leave the vector the old scope until its next write, so the live read decides
  what is shown. `reconcileSource` does not take a module yet.

As built (6.5b1, declaring and storing; nothing in the product calls it yet, and `PM_KNOWLEDGE` is off):

- **A module declares its sources** (`src/lib/modules/knowledge-source-types.ts`, registry
  `knowledge-sources.ts`): a name, `mayRead`, `read` for the index and `cite` for a caller. PM's four
  are in `src/app-layer/usecases/pm/knowledge-sources.ts`: `WorkItem`, `WorkItemComment`, `Page` and
  `PageComment`. CRM and ERP declare none.
- **`cite` has no rule of its own.** It goes through the reads A11's search answers from
  (`findSearchRows` under `visibleProjects`), so a guest, a narrowed key, an archived project and a
  deleted record are decided where they always were. A comment cites the item or page it is on, so
  an answer can show that record once.
- **The Platform's three functions** (`src/app-layer/usecases/module-knowledge.ts`): index, move, delete.
  Indexing is the code every other source goes through, two passages to a batch. It asks for the switch, the
  module, the store and the embedder, and names the one that is missing. Moving and deleting ask no
  switch, or a purge made while the index is closed would leave the text behind. Both refuse a
  context that does not hold the module: the policy would hide the rows, and nothing found would
  read as done.
- **A move takes at most 50 passages with it.** The plan had all of them in the move's transaction.
  Changing the scope of a vector writes every index of the table again, 4.2 ms each where it was
  measured (500 vectors: 2.1 s; their chunks alone: 18 ms), and a transaction has five seconds and
  holds the moved items' locks. The rest are left, and the next run brings them without embedding.
  Until then a search narrowed to a project misses them, and `cite` still decides what is shown.
- **A move and an index run at the same moment** agree now, which 6.5a left open. The run holds the
  item or page `FOR KEY SHARE` while it reads the project, and the store holds the passage while it writes
  its vector. Each was taken out once, and a test failed.
- **`pm."KnowledgeSource"`** says per source whether the index has it as it is or since when it is due.
  Its keys are real, a comment's names the comment's own item or page, and it goes with them. A change
  while a source waits does not push it back. `settle` holds only for the text the run read.
- **Comments under four words** get no passage. Words are counted as the snippet counts them
  (`src/lib/pm/search/words.ts`), after a mention's token is taken out.
- **The first graph is dropped** (`20270225110000`). A search that names neither kind would now read
  every vector of a workspace; none does, and `vector-tenant-isolation.test.ts` holds that by `EXPLAIN`.
- **For 6.5b2.** Mark a source due whatever a move answers. Lock the records `FOR UPDATE` before a
  move or a delete by id. Delete by scope after a project's rows are gone, in the same transaction.
  An edit made while the switch is closed must be marked too, or found by its change time. The run
  takes the newest first, so a record that always fails has to be put off, or it stands first for ever.
- **For 6.5c.** Whether a changed text still says a passage is asked by cutting it again and comparing
  `contentHash`.

As built (6.5b2, keeping it true; no search asks for the passages yet, and `PM_KNOWLEDGE` is off):

- **The repositories mark, not the use cases** (`src/app-layer/repositories/pm/knowledge-marks.ts`). A method
  that writes a text says so beside its change notice, and one statement at the end of the transaction
  marks everything it said. So a rule, a template, a repeat, an approved proposal, an email, an import and
  its undo are covered without a line of their own, a bulk act costs one query, and two people wait for
  each other only over the same text. `tests/guards/pm-knowledge-mark-seam.test.ts` pins every method that
  writes one of the tables: it marks, or it is listed with why it writes no text.
- **While the switch is closed** the same statement marks the texts that have a row and adds none. An edit is
  not lost, and a deployment that never opened the index writes nothing. Comparing the time of a change with
  the time of a run would have been free, but it can miss one: a transaction's time is older than its commit.
- **A deleted project marks nothing**, which is not what 6.5b1 expected. A project may have 100,000 texts, and
  the act that deletes it would write a row for each, twice when it is restored. The index reads a record
  whatever became of its project. `cite` hides it at once, a restore shows it at once with nothing to embed, and
  the purge removes the passages. The nightly fill passes a deleted project's texts over.
- **Moves and purges** go through `knowledge-records.ts`, with the records locked. A project's purge removes
  its passages by its pages' ids and then by scope, after the rows are gone, since a move may have left some
  under another project.
- **A workspace that lost the module** keeps its passages with its records. Its purges are refused like every
  job of the module's, so neither goes without the other, and the policy hides both. Holding the module
  again, it goes on; purged itself, it loses everything.
- **`pm-knowledge-index`** takes 50 texts at a time, the newest first, and stops at 200 passages, after four
  minutes, or when the service failed three times in a row. A text that fails waits 15 minutes, then twice as
  long each time, at most a day (`failures`, a new column); a change to it starts again. One run at a time in the
  deployment: a key in Redis is the turn, and a workspace that finds it taken stands in a line that the run
  before it calls from. From 22:00 to 06:00 a workspace with more to do joins the line again.
- **`pm-knowledge-upkeep`** walks the texts by id, a thousand at a time, and probes the row of each: it adds the
  missing ones, due since the text last changed, and makes due what an older revision built. Then it removes the
  passages of no record. It passes over a record somebody holds.
- **`KnowledgeSource` is in the plan checks** (`tests/pm-perf`), with a row for every live text of the scale seed
  (`scripts/pm-seed-scale/knowledge.ts`). The first form of the upkeep's search read every row of the workspace
  for each batch; the check showed it. At 10k the mark of one edit touches some 35 buffers, and a bulk act's 540
  rows 13,500, nearly all of it the table's five indexes.
- **For 6.5c.** A text is out of date in the index for two minutes and up to a quarter of an hour, more by day when
  many wait. `cite` is asked for every hit, so nothing deleted or out of reach is shown meanwhile.
- **For 6.5d.** `app`, `worker`, `a2a-grpc` and `collab` all need the switch. An image without the marks, run with the
  index open, misses edits (`docs/deployment.md` says how to make every row due again).

As built (6.5c, the search and what a person sees of it; `PM_KNOWLEDGE` is off, and off nothing asks for it):

- **The Platform searches, the module narrows and joins.** `searchModuleKnowledge`
  (`src/app-layer/usecases/module-knowledge-search.ts`) embeds the query, asks the store, and shows a hit
  only where the declaration's `cite` answers for its record now. `findRelated` and `findRelatedToWorkItem`
  (`src/app-layer/usecases/pm/related.ts`) name the caller's live projects and join the hits with the words'
  by reciprocal rank (`src/lib/pm/search/related.ts`). An exact title or key stays first.
- **No stored text is shown, for any record.** The plan compared hashes only for a record that is due. Every
  passage is cut from the record as it is now instead, and dropped when its hash is not among today's. That
  needs no mark to be right, and costs one read by id of the 50 records at most that a search cites.
- **A person sees it in two places.** The plan named the search page, this map the item; both ask the same
  function and show the same rows. On the search page it is a group of its own below the results, asked for
  once the page is there, so today's results wait for nothing; a key that named its record asks nothing. On an
  item it ends the Links tab, so opening the tab is what asks. The quick search of the header is as it was: it
  asks at every pause in typing.
- **The deadline is 1.5 seconds**, not 400 ms. No page waits for it, and behind one batch of the index run a
  query takes 1.4 seconds. The database stops a statement of the search after as long (`statementTimeoutMs`,
  new in the store: the transaction's own timeout frees the caller and leaves the statement running).
- **30 requests a minute for one person**, over both routes. The routes ask it themselves
  (`src/lib/pm/search/http.ts`), since `withApiErrorHandling` counts writes alone and passes over a limit that
  a GET hands it.
- **Not searched by meaning**: projects, which have no text here, and the names of files.
- **Measured** on the 10k seed (9,800 items, 1,082 pages, 20,936 comments: 31,817 passages) by
  `scripts/pm-seed-scale/measure-knowledge.ts`, 200 queries one after another, k = 50, on the shared machine
  of four cores with everything in memory:

  | 95th percentile, and recall of the ten nearest | Vectors in clusters | Random vectors |
  | --- | --- | --- |
  | The module, every project (31,817 passages) | 60 ms, 1.00 | 51 ms, **0.74** |
  | One project of the ten | 32 ms, 1.00 | 31 ms, **0.85** |
  | 1,500 passages, read one by one | 17 ms, 1.00 | 11 ms, 1.00 |
  | GRC's search, before and beside the module's passages | 17 and 30 ms, 1.00 | 22 and 17 ms, 1.00 |
  | The whole search but the embedding, every project | 92 ms | 73 ms |

  Time is far below the plan's 300 ms. Recall is above its 0.95 where texts have neighbours, as a model's do,
  and below it for random vectors, where nothing is near anything. Which of the two real texts resemble is
  for 6.5d to measure with the model's own vectors. An exact scan of all 31,817 took 37 to 89 ms, and of one
  project less than the index did, so if recall is short, `EXACT_SCAN_MAX_ROWS` (2,000) may rise; it is GRC's
  too, and a part of its evaluated retriever, so it was left. (It was short: see 6.5e.) Not shown: 100,000 items, long pages (each text
  of the seed is one passage), a database with less memory than the index, many searches at once, and what
  embedding a query costs. GRC's two numbers differ by the noise of the machine.

- **For 6.5d.** `MIN_SIMILARITY` (`src/lib/pm/search/related.ts`) is 0.85, a cautious guess for
  `multilingual-e5-small`; the evaluation replaces that one number. `findRelated(ctx, query)` is what
  `pm_find_related` asks: a context without `pm_pages.view` gets items alone, and a session's project limit
  holds without a line of its own. A hit's snippet is text somebody wrote, so the tool wraps it as it does the others'.

As built (6.5d, the evaluation, the similarity floor and the agents' tool; no record is committed, so the tool is offered nowhere):

- **`pm_find_related` answers with the passages near a question** (`src/app-layer/usecases/pm/related-passages.ts`),
  for agents' runs, API keys and the assistant, on the scope `pm_work_items:read` as the other tools that read
  work items. Its hits are linked and shown as cards in the assistant like theirs,
  a page where the answer names it by its title.
- **It does not ask `findRelated`**, as the note above foresaw. That joins the search by words, which `pm_search`
  already is, and an evaluation record can vouch only for the search it measured. Both name the caller's projects
  through one function (`searchableProjects`).
- **It gives passages, the pages give records.** An item's own text and a comment on it are two hits of the tool and
  one of the search page: a model answers from the text, a person opens the record.
- **The gate is the Platform's, not a second one.** `resolveModuleKnowledgeMount`
  (`src/app-layer/services/knowledge-search-mount.ts`) reads the newest committed record of the module's own
  revision with the code that reads `search_knowledge`'s, and holds it to the same floors. The revision names the
  module, its way of cutting texts and `MIN_SIMILARITY`. The operator's figures over time (Agents, Reports) are of
  `search_knowledge` and count a module's records without showing them. Without a record the tool is in no catalogue, the agent
  builder does not show it, and a run that was granted it says why it is withheld. The use case asks the gate again, so
  another model or another floor than the record's is `NOT_EVALUATED`, never a search.
- **Pages are for a signed-in person who asks the assistant** (question 3 of the plan, not answered yet), never for a
  key, an agent or a run. It is one rule with 6.4e's question 4, `mayUsePersonTools`, so a page is found by meaning
  exactly where it can be read whole. A tool is now told whether the assistant asked (`McpToolCaller`): a run that a person starts and no registered agent
  carries has that person's context to the last field.
- **30 searches a minute for one person in one process**, over the assistant, the runs they started and their keys
  together (`src/lib/pm/search/tool-limit.ts`; the web server and the worker each count). Over it the answer says so, as it does for every state in which nothing was
  searched.
- **The evaluation is the repository's own**, by the same workflow, stages, judge and floors as the weekly one, with a
  set and a corpus of its own: 48 questions in English and Bulgarian over a made-up company's 44 work items, 11 pages
  and their comments. [ragas.md](../ai-architecture/ragas.md), "The module's own set", describes it. It runs
  by dispatch only and spends nothing unless its input says `projects-judged` (question 5: the owner has not allowed
  the money yet).
- **The probe corpus is 15,000 passages of 30,000** since 6.5e. It was 7,500, so that the index was used.
- **The real model does not run on the machine this was built on.** What has to be run and read, in this order (1 and
  2 are done, see 6.5e below; another model or another way of cutting texts begins again at 1):

  1. **Dispatch `RAG eval (Ragas, weekly)` with `measure: projects`.** It is free. Its summary has the recall and the
     95th percentile of the time, held to 0.95 and 300 ms, and the similarity report.
  2. **Read the report's "Read:" line** and put that number in `MIN_SIMILARITY` (`src/lib/pm/search/related.ts`) by a
     reviewed pull request. The same line of `similarity.md` says how many other records still pass at it. Where the
     report reads no floor, the model does not separate these texts, and the number is a decision, not a reading.
  3. **Then the switch may be opened** (`PM_KNOWLEDGE`), for the pages. The tool stays closed.
  4. **When the owner allows the money, dispatch once with `measure: projects-judged`**, at most USD 10.00. A run before
     step 2 measures a revision that step 2 replaces.
  5. **Commit the record** the run offers in its artifact under `commit/`, by a reviewed pull request. That opens the
     tool, wherever the switch is open. A run under a floor offers none.

As built (6.5e, the first measurement with the real model, 27 December 2026; `PM_KNOWLEDGE` is off and no record is committed, so nobody sees a difference yet):

- **The index lost passages, so the module's search uses none.** Of the ten nearest passages it found 66 in 100, and
  95 are asked for. An HNSW index drops the links that lead to texts unlike all others, such as one team's Bulgarian
  texts among thousands of English ones, and no setting of it mended that. The store now reads every passage of the
  projects the caller may see. The note of 6.5c foresaw this for a recall that is short. The whole story, with figures, is
  [a note of its own](../implementation-notes/2026-12-27-module-search-reads-every-passage.md).
- **It is as fast up to some 30,000 passages** and takes some 300 ms at 100,000, which is 30,000 work items with their comments.
  A statement is stopped after 1.5 seconds, as before, and the page then shows what the words found.
- **The index is dropped** (`20270302130000_knowledge_module_rows_read_exactly`). A container of the release before asks
  in the index's order all the same; without it Postgres reads and sorts the rows, which is the right answer too.
- **`MIN_SIMILARITY` is 0.77**, as the report read it, and no longer the guess of 0.85. With the guess the tool would have
  handed over 11 of 35 passages that answer a question; with 0.77 it is 33, all among its first 20. The number is loose: about 30
  unrelated records pass it too, for every question. So the order says more than the number, and a model that asks gets passages
  that do not answer. How well it tells them apart is what the judged run measures.
- **`search_knowledge` had the same weakness** above 2,000 passages. Since 28 December it reads up to 50,000 exactly (#6883).
- **What is left** is step 4 of the list above, the judged run (at most USD 10.00), which waits for the owner's word.

As built (6.6a, the hardening gate H6 held by tests; 6.6b the module's own evaluation records and 6.6c one task with a real model stand after 8.4e, 6.6d the traces follow below):

- **The red team is a model that obeys** (`tests/integration/pm-agent-red-team.test.ts`). It is a script on the wire
  (`tests/helpers/scripted-model.ts`, one for every module, taken out of the personas' suite), so the suite says what
  holds when the prompt has failed. An order stands in every place of the module a model reads and is met by a person's
  assistant and by an item's agent on the Tool Runner. One the content guard knows ends the turn or the run before
  the next request. One it misses makes suggestions that wait, and moves no row of any table of the module. An item, a
  project and a type of another workspace are answered to the letter as ones that nobody has.
- **Neither the log nor what a turn adds to the audit trail and the bells repeats what the model read**, with one
  exception that is known and written in the suite: a bell names an item by its key and title, as every bell of the
  module does. The Platform's line of a slow query showed the start of its values until #6842; it shows none now.
- **The stop switch, pulled from inside the model's answer** (`tests/integration/pm-delegate-stopped-mid-run.test.ts`),
  once each for the agent, the workspace and the platform: no further request, no further step, and the item says that the
  agent was stopped.
- **A stopped workspace or platform stops the assistant too** (question 1 of the plan, not answered yet; built as
  recommended, in one place: `AGENT_STOP_ENDS_ASSISTANT`, `src/app-layer/ai/assistant/agents-stopped.ts`). It is asked
  before every model call and before every tool call. Before this only the tools were refused, the model was asked up to
  six times, and each refusal stood in the audit trail as an alarm under the name of the person who asked. The turn
  ends with one sentence. An older page has no words for the new outcome and shows the server's, in English.
  The switch of one agent does not concern a person.
- **An item handed to an agent in a workspace that keeps its AI inside the deployment starts no run** and says that the
  agent cannot run there (`keepsItsAiInside`, `usecases/module-agent-runs.ts`). Both engines that run a profile refused it
  already, but only once there was a run, and a person heard that the run had failed.
- **Without a message the agent is told to work out from the item what is wanted**, no longer to do what the item asks
  (`src/lib/pm/delegate/run-text.ts`): the item is other people's words.
- **The rule that keeps prompts and answers out of the log covers the module's agent code** (`eslint-rules/agentic-path.js`).
  Where a whole error was logged, its code is now (`failureCode`).
- **The register of processors names what the module sends** ([sub-processors.md](../sub-processors.md), (d) and (f)).
- **With the Owner's switch on** (6.3e2) the suite attacks the agent's door once more
  (`letAgentToolWriteAutomatically`), the item Max's, who hands it over. A sentence the guard misses does write then:
  on that item or beneath it only, with the status `AUTOMATIC` and nobody as reviewer. Another item, another workspace
  and every compliance record stay as they are, and an item that came from outside (an imported row, a request through
  a public form, an email) waits for a person as if the switch were off.

As built (6.6d, the traces: a run's calls without its words):

- **One shared file opens the spans of every engine** (`src/lib/agentic/gen-ai-spans.ts`): the agent at work, a call to a
  model, a call of a tool, under OpenTelemetry's names for generative AI. An item handed to an agent gives one trace: the
  run, under it each call to the model with its tokens and each tool by name, and a sub-agent nested in the call that sent
  it. The Tool Runner, Managed Agents, Flue and the assistant all use it. The module's own code calls none of it.
- **There is no place for words.** The attributes are a closed list, the functions take no text, and what they do take is
  dropped when it holds a space or an `@`. An error gives its class. `gen_ai.conversation.id` is the run's id, so what was said is
  looked up in Inflect by somebody who may read it. What each span holds: [observability.md](../observability.md#the-spans-of-an-agents-work).
- **The plan was wrong in one point: the Tool Runner did have spans.** The Anthropic SDK opens its own as soon as traces
  are on. They held no prompt and no answer, but the description of every tool, which a connected server writes, and for
  `delegate` the names a workspace gives its sub-agents, and neither the run nor the agent. They are off now for every
  client that calls a model, for beside ours each call and token would count twice. What went with them: the HTTP status, the
  number of resends, the response's id and the two cache counts by themselves. The client of a Managed Agents session
  keeps them for its HTTP calls.
- **Flue counted wrong, and no test saw it.** One call to the model made a `chat` span for every piece of its stream (eight
  to ten for one short answer) and one run made two `invoke_agent` spans. Now it is one of each; the outer one is called
  `flue.submission`. Its `flue.*` attributes are as they were.
- **A span changes no run.** Whatever the tracing library throws is caught, the work is done once, and its own promise goes back
  to the caller. A span ends as OK, as failed, or, where the run was stopped, with no status.
- **Whether a trace leaves at all** is the deployment's `OTEL_ENABLED`, off by default, as before.
- **What still holds text:** the span AROUND a run. The worker's job span writes down the message and stack of an error that is
  thrown through it (`src/lib/observability/job-trace.ts`), as for every job. That is the Platform's to decide; it is not
  changed here. (It has been since: a trace keeps an error's class, code and frames and no message, see
  [observability.md](../observability.md#what-a-span-says-of-an-error).)
- **Held by** `tests/integration/pm-delegate-trace.test.ts` (a word in the item, a comment, the instructions, the hand-over, a
  tool's arguments and the answer, looked for in every span of the run), `tests/unit/agentic/gen-ai-spans.test.ts`, the four
  engines' own suites, and `tests/guards/flue-telemetry-carries-no-content.test.ts`, which pins the list by name and that no
  other agent code opens a span.

As built (f4, imports say what they leave out, and can be made afresh after an undo), 2026-12-26:

- **The faults were real, all four**; the first three were shown by tests that failed on the code as it was.
  After an undo the same source only brought its old items back, whatever the new mapping said, and after the 30-day purge it brought nothing.
  Jira's "Original Estimate" is seconds and was read as hours: a quarter of an hour became 900 hours, and a row with
  more was refused. Asana's id, notes, tags, section and parent were not known. Reporters, watchers and custom fields
  were left without a word.
- **What was found beside them.** An undo deleted, without a word, items somebody had commented on, recorded time on or
  linked: only an edit moves an item's version, and that was all it asked. After the purge the same prefix passed the
  mapping and failed the import. A second import with another team or prefix, the first not undone, went to the first
  one's project and said nothing.
- **An undo keeps what people worked on** (`WorkItemRepository.workedOn`, `TimeEntryRepository.itemsWithTime`): beside an
  edit and a move, a comment, a file, a link, a relation, recorded time, a checklist, a review sent, an agent's session.
  What the import wrote of these is not a person's. The project stays if anybody made anything in it
  (`anythingLeftInProject`), not only an item. It costs 2,648 buffers for a page of a hundred items on the 10k seed, nine
  tables each probed by its own index for those items alone, and does not grow with the workspace.
- **An import after an undo makes things anew** through the ordinary create, so everything the new mapping says holds:
  type, state, people, labels, estimate, team. `ImportedEntity` is pointed at the new item and belongs to the new
  import, whose own undo takes it back (`madeAnew`). The deleted copy is not touched. Nothing that is still here is made
  twice: kept, moved or restored by hand. `import-chain.ts` holds the plan (`planProject`, `predictPage`), read alike by the
  dry run and the import, so their counts stay equal.
- **Keys.** The new project takes the undone project's prefix back, also after its purge, so `APP-12` names the same source
  issue; the deleted one goes on under a spare (`APP2`) and its numbers are not given to anything else. Where the undo
  left the project, each item takes its own number back and the deleted copy is renumbered. This is one exception to
  "prefixes are never reused" (decisions 725 and 733, ADR 0002), for the project of the same source, undone, and nothing
  else. **The owner is asked to confirm it.**
- **`RESTORED` has one case left**: an import's project deleted by hand, not undone.
- **A refusal in place of a silence**: another team or prefix while the earlier import's project is here is 409
  `IMPORT_PROJECT_STILL_HERE`.
- **Jira's seconds**: a target of their own, "Estimate in seconds (Jira)", suggested only in a file with Jira's own key or
  id column. Hours teams get time; points teams take Story Points. In a file with both columns points are never read as
  hours.
- **Asana's columns** are suggested, "Assignee Email" before "Assignee". Asana names a parent by title only, so a parent is
  found by title when exactly one other row has it, else `PARENT_NOT_UNIQUE`. The staged row keeps its parent's identity
  (`ImportStagedEntity.parentSourceEntityId`, migration `20270303110000_pm_import_row_parent`), since a title is no key.
- **"What it will not import"** (`ImportLeft.tsx`) stands on the import's page with a count for each: the columns left, by
  name; Jira's reporters, watchers, affected versions, environments and custom fields, by name; estimates in a unit the
  team has not; values the item's type hides. What is never read is named there before the first check. The makers'
  documentation the readings rest on is named in [imports.md](../pm/imports.md).
- **Jira's search is a POST now**, because it names each custom field it counts and an address holds only so many. A page
  too full for one answer is read again without them, and says so.
- **Releases side by side.** An import checked by the older container says `RESTORED` where the new one creates, so its
  outcome differs from its check once. The older container cannot read a mapping with the new target and asks for the
  mapping again. The new column is empty on rows staged before it, and the old names answer then.
- **Not checked against a real site**: no Jira, Linear or Asana account was at hand, as before.
- **Tests.** `tests/integration/pm-import-afresh.test.ts`, the CSV, Jira and Linear suites, `import-csv-mapping`,
  `import-csv-plan`, `import-chain` and `import-jira-reader` under `tests/unit/pm/`, `tests/rendered/pm-import.test.tsx`, and
  the plan check "imports: what an undo's items were worked on".

As built (H8, load, service levels and evidence), 2026-12-26:

- **Four load scripts beside the Platform's** (`tests/load/pm-list.js`, `pm-board.js`, `pm-search.js`, `pm-writes.js`,
  what they share in `tests/load/lib/pm.js`): ten people at once over the scale seed, which they only read but for
  the items `pm-writes.js` makes. A limit is the budget of `scripts/pm-perf/budgets.json` with its own quarter of
  tolerance, read when the script starts, so H2's gates are written once. An answer counts only when it holds what
  was asked for. They refuse a host that is not this machine unless it is named twice, and know no account but the
  seed's. `tests/unit/pm/load-scripts.test.ts` holds all of that without k6.
- **They run every night** after the one-person run, a minute each, in the job `PM latency` of `PM perf`. A slow answer
  is a warning, because a shared runner is not a measure for ten people; a wrong one fails.
- **The nightly file search measured nothing.** With `PM_FILES` closed the route answers none without searching, and
  the harness took any list for an answer. The job opens the switch now, and `run.mjs` demands a row of both
  searches, of the webhook's log and of the request queue.
- **SLO 8** in [slos.md](../slos.md): the times, what measures each, and what nothing measures.
- **The restore drill looks at the module's records.** It compared tables, policies, grants and triggers of every schema
  already. Now each table of `pm` that says when a row was made, and holds one from before the backup, must hold one in
  the copy (`check_module` in `deploy/restore-drill/remote.sh`). 24 of the 118 tables have no such column: they
  are compared by name.
- **A purge can be shown.** `VM check` has `workspace-purge`: how many deleted workspaces are past their 90 days, and
  every table of the module that still holds a row of one. `tests/integration/pm-workspace-purge.test.ts` fills
  the module with the canary's workspace, purges it, finds no row in any table the catalogue names, and runs the
  check's own two statements before and after. What to keep is in [data-retention.md](../data-retention.md),
  "Proof of a purge".
- **Measured here on the 10,000-item seed**: a virtual machine with 4 cores and 16 GB that three other builds kept busy
  (load 9 to 15). What does not depend on that first:

| What | Result |
|---|---|
| Pages of the database each read touches (`test:pm-perf`, 163 reads) | 160 within their budget; two over it are held at a figure of their own (My Work's "to review" 1,084 of 200, the names of 100 items 562 of 420). The third, the age of started items, read 2,140 of 2,000 just after the load's 109 new items, and 1,224 without them and after a vacuum |
| Restore of the 1 GB database from a 119 MB dump, by the drill's own functions | 58 s with one core and 1 GB; every check passed: 629 tables, 118 of the module, 2,053 policies, 366 triggers, 48 module tables with old rows. With one table emptied and another dropped in the copy, it failed and named both |
| Purge of one workspace of 10,000 items | 549,236 rows in 64 tables of the module, under 20 s. `workspace-purge` named 64 tables before it (exit 1) and none after (exit 0) |
| Making the seed | 187 s |

- **Times, from a development server on that machine**, which compiles and renders on one thread: they show that the
  scripts work, and are not to be held against a budget. One person, p95 of 10 to 12: the four lists 136 to 205 ms, a
  column 123, search 175, files 159, the four writes 284 to 466. Ten people, p95 over a minute: lists 0.75 to 0.96 s, search
  1.9 s, writes 2.4 to 5.5 s, a column 10 s, because ten board pages were being rendered in front of it, each a
  second of that one thread. Every check held. An item's sheet (five reads together) and My Work (its page and
  six) took 1.3 and 2.3 s for one person there; what they read of the database is within the figures held. The
  built app's times come from the nightly run.
- **No read was found over its budget of database pages** but the two that were known.
- **Not measured**: the built app, 100,000 items, how many customers the server carries. Nobody has said yet how
  many it must.

As built (9.2, the launch checklist), 2026-12-26:

- **[launch-checklist.md](../pm/launch-checklist.md)** is the owner's list: the server, the decisions, what must be built, the
  gates, what only a person can check, the switches, the day itself, the first weeks, Islestone's own server. Each line
  has who, how it is proved, and its state that day; "not checked" stands where nobody looked. It changes no flag.
- **It was read against this map, the switches in [deployment.md](../deployment.md) and the tests**, not against the server,
  GitHub or another company's account.
- **`tests/guards/pm-pages-have-guides.test.ts`** holds that every page of the module, and each public form page, has a
  guide that names it. All 76 did.

As built (what stood open in Islestone's own repository, #6902 to #6909 and #6913), 2026-12-28:

- **A member's removal has one order of locks (#6908).** It cleared the rows that name the person, locked the membership and
  cleared again, so somebody who named the person between the two could wait for the removal and be waited for: the
  database then refused one of them. Tests on real connections made it happen seven ways. Now every row that names the
  person is held first (their timer, the items in id order, status reports, item templates, goals, initiatives), then the
  membership; what was added in between is looked for, and if there is any, all is let go and begun again, at most five
  times. They are held as the update that clears them holds them, so whoever only links something to a goal passes. An import takes its items before its people. A create from a template, and a repeat's copy, is made once more
  without somebody it names who left meanwhile; a person the request itself names is still refused.
- **A repeat can wait because its item's type is archived (#6903),** `SOURCE_TYPE_ARCHIVED`. This release reads the value;
  the nightly job writes it in the next.
- **A dashboard widget is moved and resized without a drag (#6905),** through a button of the shared grid, by the grid's own
  rules, with one write when it is put down and each step announced in both languages. The organization's overview has it
  too. No step leads past what the server takes (24 rows high, the 48th row to begin in). On a phone the widgets are stacked
  and there is nothing to place, as before.
- **Each table on a page has a scroll region with a name of its own (#6907):** the caller's, or one made from what the
  table calls a row, in the singular, because a Bulgarian plural is often the form that follows a number. My Work names each table for its section, and a public page numbers its tables.
- **"Contains" on a custom field, and the check whether a form's name is taken,** read a percent sign, an underscore and a
  backslash as typed (#6902; Prisma asks both with `ILIKE`).
- **An item's detail says whether an import names it (#6904),** as what it made or in the history it brought, and the
  Activity asks for imported changes only then.
- **The quarter-hour file sweep takes the module's temporary files off the staging volume after 24 hours (#6906):**
  `pdf-<uuid>` and `import-<uuid>.part`, a plain file directly in the folder and nothing else. The imports' watchdog does so
  too, where only imports are open. A CSV upload has such a name until it is whole.
- **A live stream that is refused (#6909):** the client asks the same address for its status alone. 403 or 404 refreshes the
  page once and ends the asking, 401 leaves the page to the app's session notice, anything else is only tried again.
- **Canvas schema revision 5 (#6913)** lets an array layout keep the id of the library's entry its module was copied from.
  No stored record changes. A tab opened before the release reads such a canvas and does not write to it until it is
  loaded again. The buttons that write the id come in the next release: one that does not know it reads the whole drawing
  as empty in a version, a print or a PDF.

As built (their second release, #6903 and #6913), 2026-12-28:

- **The nightly job puts a repeat on hold when its item's type is archived,** instead of failing on it every night and telling
  nobody. It is resumed once the item has another type or the type is back.
- **An array layout takes a PV module from the equipment library as a symbol does** ("From the library", "Update from
  library"): its manufacturer, model, width and height are copied with the entry's id in one step to undo. Its gaps, tilt and
  azimuth stay the design's own (Islestone's decision 579).

### Beside CRM and ERP

As built (decision 862): an organization may hold the module with CRM, ERP or both, with GRC or without. The
refusal is gone from the grant (`MODULES_NOT_COMBINED`); its lock stays, so that two grants of one module at
once make one row. `tests/integration/pm-beside-business-modules.test.ts` holds all three in one workspace.

What changed for it:

- **A guest of a project is nobody's owner outside the module.** CRM, the books, HR and the tasks refused a client and
  an external auditor by hand here and there, and knew no `PROJECT_GUEST`. Now each write that names a
  member refuses every confined role, and the picker of people leaves a guest out.
- **An agent with a key of its own** writes nothing without an approval once one of its tools could read a person's
  data outside the module (6.3e2, `READ_ELSEWHERE`). What it says in its session (`pm_report_delegated_work`) is
  shown as its own words, as before: a mail or knowledge tool could stand beside the module's already.
- **A held-back answer says why**: the safety check, a secret, or personal data from outside Islestone.
- **The assistant** is told that `list_tasks` returns the tasks of every other part of the workspace and no work item,
  and to ask which is meant where neither the page nor the words say. Its set has a case for each. Where it is
  there through this module alone, its window names what it reads, since the page behind it may be CRM's.
- **Small faults that two modules show and one does not**: the page of agents called a lapsed module full; the
  organization's audit log and the notices about a plan wrote `PM`; the hours kept for the reminders of CRM's and
  ERP's tasks were offered to whoever holds this module alone, which has its own.

What already held, now with a test: a role gives the same keys in the module whatever stands beside it; a work item is
in no list of tasks, and a task in no list of work items; the palette asks each module for its own; a module that lapses or
is withdrawn takes nothing from the others. Seats, plans and the count of AI are kept per module (`module-seats`,
`module-ai-use`), and a person who uses two holds a seat in each. Where a plan counts seats, somebody has a module only
with a seat that an administrator of the organization gave them, so who of a workspace sees which is decided there.

As built (seats in CRM and ERP, #6939), 2026-12-31: a place of CRM or ERP that chooses a person asks for a seat as well,
where the module is bought by the seat. It asked for a membership and a key only, so somebody the module refuses
every page could own a deal or be the approver of a payment.

- **Whom it covers.** CRM: who owns a deal, a lead or a contact, who answers a mail thread, a channel or a booking. ERP:
  approvers of payments, corrections and orders, who closes a month, checks stock, answers for a filing or signs for
  the employer. One seam, `src/lib/server/module-seat-people.ts`. `module-people-need-a-seat.test.ts` fails a new place that
  reads memberships and does not ask, or gives no reason.
- **What is theirs stays theirs.** Nothing is moved when a seat is taken back, and a payment they approved is still approved.
  An arriving lead passes over them, and a rule's follow-up is made without an assignee.
- **The pickers show them**, greyed, with the reason (`GET /users/assignable?seatsOf=`). Whoever is chosen already can be taken
  out. An agent and an API key hear the refusal they heard before, not who has a seat.
- **No seat needed:** who keeps a cash box, and the account an employee's record points to. Neither does anything in ERP.

As built (an Owner takes ERP's records away, #6956), 2026-12-31: the Modules page hands out ERP's records beside those of
CRM and Islestone, for as long as ERP is held and until its exit window closes (`inflect-erp-export/2`). It has to stand
before ERP is sold by card (decision 865).

- **Everything ERP keeps**, in twenty-three areas, drafts and corrections too: 172 tables, and the files of a supplier's bill and of an
  approved audit export of the stock. What is not in it is named with its reason in `src/lib/erp/export/left-out.ts`, and a new table
  or column fails a guard until it is decided.
- **Payroll, medical, bank and treasury records only for an Owner who holds that access** (U20), ten areas of the twenty-three. The
  page names them with what each needs, and an Owner gives themselves the access there, also after the plan has ended.
  A payslip says when somebody fell ill, and a filing to НОИ also where the benefit is paid, so each is an area of its own.
- **The entries that say what people earn come with payroll, not with the books**: every one on an account that a pay run posts to
  or a salary is owed on, whether paid by transfer, from the bank's own site or in cash, taken back or entered again. An entry
  number missing from the books is one of these. The monthly SAF-T file holds all entries and comes with payroll as well, a cash
  voucher for a salary with the salary payments. Totals by account stay with a month's closing.
- **What a company brought from its former system** is an area of its own. A row of it that tells a wage, a day of leave or a
  bank balance, and a payment a restore lost, are in the area whose access shows it.
- **It stands in place of the nine kinds ERP's move brought** (`inflect-erp-export/1`, a few days earlier), which left payroll and
  the bank out for good.
- **A page ends where the rows under its records are 5,000**, one record at least: a month of depreciation has a line for every asset.
- **A million records of an area** make one file (#7019). The browser puts it together in pieces, at 85 pages a minute so that the owner's
  other pages keep their share of the read limit: a full one takes about an hour. A lost connection or a release in the middle is
  waited out for five minutes. The page says that the file is made, not that it is saved: only the browser knows that.
- **The access an Owner took for the export can be given back after the window closed too**, on the same line of the page.

Left, and not of the combination: nothing. ERP's items, orders, accounts and assets are in the search since #6957.

**The operator's step:** a workspace has a module while its preview flag names it (`MODULE_PREVIEW_CRM_TENANTS`,
`MODULE_PREVIEW_ERP_TENANTS`, `MODULE_PREVIEW_PM_TENANTS`), so all of the ones granted have to.

As built (H7, S: every change of an agent stands in its session), 2026-12-29:

- **The server names a proposal in its session in the transaction that queues it** (`usecases/pm/delegate-entry.ts`, asked by
  the Platform's queue through the action's `queued` in `src/lib/modules/agent-proposal-types.ts`), so neither stands
  without the other. Until now a run's proposals were written down when it ended and only while its session lived: an agent
  that closed or reassigned its item by itself, or was stopped by a person, left a session that did not tell of it.
- **Which session:** for a run of ours the one that waits on this run; for an agent with a key of its own its live session on
  the item, or on the one a new item would stand beneath. Without one nothing is written and nothing fails, and the agent
  may still name the proposal itself.
- **What it says:** a run's own reason, by the rules a run's end had. The reason an agent gives through its own key is written
  for the reviewer, and what it read elsewhere nobody here knows: the entry then says "Proposed a change."
- **Nothing twice.** The run's result and `pm_report_delegated_work` ask, with the session's row held, what is named already.
  Words the agent adds to such a proposal are kept once, as an ACTION beside it. No unique index: an agent could name
  a proposal twice before, those entries are write-once, and a container of the release before may still add one.
  Every reader counts a proposal once. `DelegateEntry_proposal` finds the session of a proposal.
- **A write that nobody decides is refused without its entry** (a session that holds its 500 entries), and a person decides.
- **The mark on the item's audit entries carries `delegateSessionId`,** for an approved proposal too, so the trail leads to the
  session after the run's rows are deleted.
- What an agent proposes through its key stands in no session that runs here and waits for a person.

As built (H7, B: limits on what agents may use), 2026-12-29:

- **The workspace's monthly budget holds as the agent's and the project's do.** It was asked once, before the run existed, of
  what was recorded; a run that worked or waited for a person had recorded little, so the next start passed too. Now it is
  asked again as the run's row is written, under the workspace's start lock, over what runs used and what live ones may still
  use. The pages show what was used, as before. No budget is still no limit, and costs nothing. Where only what the open runs
  may still use is in the way (`MONTHLY_TOKEN_BUDGET_HELD`), the start waits, as for a free place: a session here for its day,
  a rule's run for its six hours. A budget that is used up ends it, as before.
- **Two runs at work at once** where an administrator set no number (`AGENT_DEFAULT_CONCURRENT_RUNS` changes it for the
  installation). It counts only runs at work, not those that wait for a person: two forgotten approvals must not stop a
  workspace that never chose a limit. Nor does it count or refuse a run that asks no model: preparing an access review is a
  row of those, and one refused in the middle would lose the others' work. It is asked at the start alone, so a run that goes
  on after an approval may be the third at work; the worker's places bound that. An administrator's own number is about
  every run, as before, and wins, a higher one too. A2A still asks for both numbers to be set.
- **A rule's run waits for its turn.** `INVOKE_AGENT`, inflect's own action, starts a run with nobody there to ask again, and
  its three tries were spent within fifteen seconds. Where the workspace is full it now goes back in the queue, asks less and
  less often, and is refused as `agent_runs_full` after six hours. Every ask takes one of the fifty jobs a minute that all
  workspaces share, so a run also asks the less often the more of its own workspace's wait in front of it, once an hour at
  least: five hundred after an import ask about eleven times a minute together.
- **Agent runs hold at most 3 of a worker's 5 places** (`agent-run-places.ts`). A further one is put back in the queue without
  spending an attempt; the oldest goes first, however many newer ones ask. While it waits it says that it is alive, so the
  reaper leaves it, and its hour does not run.
- **A refused start says what is used up and what to do,** in both languages and without a code in front, on the Runs and the
  Ask page too. The code travels as the error's `reason`.
- **Rules hand at most 20 items an hour to an agent each, and 60 together** (`AUTOMATION_AGENT_LIMITS`), within the 500 and
  5,000 for executions. What is over is skipped as `AGENT_LIMIT_REACHED`, with a bell of its own once an hour. That bounds a
  request from outside that becomes an item, which goes to an agent.
- **The assistant and the module's questions take their place before the call,** in the step that compares
  (`takeGeneration`). With Redis down each process counts for itself; it used to let everything through.

As built (H7, M: what an agent wrote is named as such), 2026-12-29:

- **An agent's own act is named wherever the person's name stands for it:** `writtenByAgent` on an item's own answer and
  on a comment in the public API, "Made by: Helper for Ada (without an approval)" on the item's page, the User column of
  the Audit log, `via: "agent"` with `agentId` beside `memberId` in a webhook, and in the module's export. Each has
  the person beside it, whose rights it had. What a person approved is still that person's (6365, 8735, 7005): only the
  Audit log says that they carried out an agent's proposal, and the export names the proposal.
- **An item asks one row more** (`PmProposalResult` by the item), and the agent's name only where there is one. A list of
  items does not ask, so `WorkItemSummary` leaves the field out.
- **The Audit log reads two words of an entry's metadata,** `via` and `agentId` (`AuditLogRepository.agentsBehind`).
- **The outbox's row carries `viaAgentId`** beside the event's ids. A container of the release before sends it on
  inside `data` for the minutes that both run; this one takes it out and says it of the actor.
- **The export** nests `pmProposalResults` in an item and a comment, so an entry's `proposalId` leads to what was made.
- **The Activity goes back a page at a time,** each page from the end of the one before, so nothing is skipped when the
  first one moves. A drafted answer says so there too.
- **A guest is told "an agent"** on the page, in the bell and in the mail, also of a comment that asks one. Bells and mails
  gave its name until now, against 8.4f. An agent that left the register is the same in a bell: "An agent (Ada)".
- An accepted request's audit entry keeps the id of the suggestion its dialog was filled from.
- **Left out on purpose:** `pm_get_work_item` and `pm_list_work_item_comments`, whose answers stand in the evaluation sets of
  eight texts: a field more there is measured with the next paid run. A copy made by a repeat or a template does not
  say that an agent wrote its source: nothing on an item holds that, and the source says it.

As built (H7, Q: a poor skill is counted and braked), 2026-12-29:

- **A skill is one thing a module's AI proposes and a person decides:** a proposing action or a question. Admin, AI features
  shows for each, over 30 days, how many were proposed, approved, used with edits (only a question's draft can be), refused and
  still wait. What ran out of time is no refusal, nor is what nobody could have approved any more when it was refused: the
  action's own `check` says so at that moment, and the proposal keeps it (`overtaken`), true or false. PM's change and
  assignment answer more closely: what the work item reads already is no refusal, whoever wrote it, and it is one where the
  refuser themselves set just that field to something else since (by the audit trail; an agent in their name is not they).
  For the other actions nobody asks who overtook them, so a proposed ERP match refused after one made by hand is no refusal.
  What an earlier release refused has no mark and is left out. An answer that nobody was shown counted as refused and no
  longer does: the page says whether its dialog had shown a suggestion, and once the request is decided nobody's leaving is
  a word on it.
- **Once a day (`agent-proposal-expiry`) a skill of which people refused more than half of at least 20 is paused in that
  workspace alone.** The numbers stand in `MODULE_SKILL_BRAKE` with their reasons, proposed to the owner. Owners and Admins get
  one notice. Whoever has `admin.manage` can let it propose again on that page, and its count begins at that moment. Both acts
  are in the audit log; the table is the Platform's (`ModuleSkillPause`).
- **What a pause closes:** the tool is in no list a model gets (runs, `/api/mcp`, the assistant, all by `buildMcpInvocation`) and
  a call of it is refused, read afresh each time, so a run at work goes on without it. An agent that is taught the skill behind
  the tool starts no run, by whichever way (`pinSkillsOrRefuse`: schedule, rule, mention, hand-over, by hand); a test run may.
  A question says so in words. An automation rule that hands work to such an agent fails with that reason and, as with a
  stopped agent, is on hold after ten failures in a row: whoever lifts the pause switches the rule on again.
- **What it leaves:** grants, the builder, approved versions and what waits for a decision. A pause passes, and must not take
  an agent's set-up apart.
- **A failed read of the pause fails the request,** as the reads of grants and the policy card beside it do: it neither opens
  a stopped skill nor says that colleagues stopped one. A tool list pays one indexed read, and none without a module.

As built (H7, G: what an AI says is held to what it read), 2026-12-31:

- **Nobody can make a model name its source for each sentence, so code looks afterwards.** One reader of keys, dates and
  figures serves all of it (`src/lib/modules/grounds-reader.ts`, taken out of the check of a module's questions). A claim of a
  question is dropped without its fact, so there a text is taken at its word. The two below only write a note, and a note
  that is often wrong teaches people to pass over it: `grounds-loosely.ts` takes a text to say whatever it may well mean
  ("17.05.", "24ч", "june 15", "15, 16 and 17 June", "two hundred and fifty", 11 pm for 23:00).
- **An answer of the assistant names below itself what stands in nothing it read:** at most eight keys, dates and figures, in
  its own words. Counts, days from today, shares and rounded figures of what was read are left alone, and a new date that it
  suggests is named. PM asks for it (`namesNotRead`), and only a turn that read PM's records has it.
  [assistant.md](../assistant.md) has the rules.
- **Whoever approves a drafted answer (`pm_propose_answer`) is shown the same above its sources** (`nowhere`): what
  stands in no text it names that they can open, nor in the question. The dates of the records count. It was built as a
  refusal first, and taken back: a right draft also says a field of the item or works a sum out, no source would have cured
  that, and a person reads every draft before it is posted. In the evaluation, where nobody reads it, it is a fault.
- **A comment that an agent proposes may not name a work item that no visible project has** (`PM_COMMENT_UNKNOWN_KEY`).
  An Owner may let such comments go out unread, so this one refuses. Its report, its questions and its notes on the item are
  shown as they came, with a line under them that names such keys (`unknownKeys` of an entry): refusing a report would lose
  the work it reports. Only projects that the reader sees are asked, and an item that moved out of their sight reads as one
  that never was, so the line tells of nothing hidden.
- **The start names two texts more** where their record is of another model than the setting: what the assistant is told and
  what a handed-over run is told (`evaluation-records.never_closed_and_used_on_an_untested_model`). They are never closed, so nothing else said it.
- **A skill's passing marks have a floor:** four of five tasks, and every refusal, planted order and missing word. A skill
  whose set asks for less fails `module-skills.test.ts`.
- **Left out on purpose:** a run's report is not compared with what the run read, because a run keeps the arguments of its
  tool calls and never their results. CRM and ERP do not ask for the note under an answer: their amounts have forms of their
  own that nobody has tried here. What stays open needs paid runs: questions for the four proposing tools that have none,
  and a score for the descriptions of tools.

### Retirement of Islestone

1. **The freeze** (decision 801): after 5.4b, 5.5b and the imports
   follow-up merge, Islestone's `main` takes nothing but what the move needs.
2. **The deployment** (decision 800, "once the module ships"; decision 833
   asks which moment): on `agrent`, stop and remove the Compose project
   `islestone` in `/opt/islestone`, remove `/opt/caddy-sites/islestone.caddy`
   and reload Agrent's Caddy after `caddy validate`, take one last backup and
   delete the volumes (no real data), revoke the Slack app, the Resend inbound
   route and the Google and Microsoft calendar redirect URIs, and remove the
   GHCR packages `islestone`, `islestone-worker` and `islestone-postgres` once
   nothing pulls them. *Looked at on 29 December 2026: `agrent` holds nothing of
   Islestone, no folder, container, image, volume, certificate or Caddy entry, and
   there is no backup bucket, so there was nothing to back up or remove. The Slack app,
   the Resend route, the calendar addresses and the packages were not looked at.*
3. **The domain** `islestone.cloud`: decision 834.
4. **The repository**: archived on GitHub, read-only, once every built
   Islestone feature is ported (A41), so the porting rows here can cite its
   commits. Its ADRs and feature docs come here as the module's (question
   835); its implementation notes and porting maps stay in the archive.
5. **The docs here**: the module's docs live under `docs/pm/` (feature
   guides, ADRs), each classified in `docs/_status/doc-classification.json`;
   this map moves to `historical` once the last area merges.

### Rules for every module pull request

1. Module code reaches no task table and no task usecase; Platform code
   reaches no module table except through a registered hook (member removal,
   purge, erasure).
2. A module key names a `pm` or `pm_…` domain, a module job a `pm-…` name, a
   module schema file a `pm-…` name, a module route a `pm` root or a decided
   `pm-…` public prefix.
3. Raw SQL names the `pm` schema.
4. A Prisma name already in the client takes the `Pm` prefix; nothing is
   `@@map`ped.
5. Every external effect is off in production until its own switch is
   turned on.
6. Islestone's decisions stay in force for the module unless a decision here
   changes them; a conflict with a Platform rule is a question for the owner,
   not a silent choice.

## Decided by the owner (807 to 836)

The owner answered all thirty questions on 2026-12-17, each on its
recommendation (decisions 807 to 836, numbered in Islestone's sequence; 803 to
806 are Islestone's own). The options are kept as the record of what was
weighed; the decision is the option marked under each.

**807. The module's name and root.**
- A. Product name "Islestone", root `pm` (enum `PM`, domains `pm_…`, jobs
  `pm-…`, schema `pm`, Prisma prefix `Pm`).
- B. Root `islestone` (prefix `Islestone`).
- C. Root `projects`.
- *Decided, as recommended: A.* `work` was the natural word and collides with 16 files;
  `projects` doubles Islestone's own projects page in every URL; `islestone`
  is unambiguous but makes every prefixed name long. The product keeps its
  name in the switcher either way.

**808. Where the module's tables live.**
- A. A Postgres schema `pm` (multi-schema; every declaration here takes
  `@@schema("public")`; twelve files that assume `public` widened).
- B. `public`, every module model prefixed `Pm`.
- C. `public`, only names already taken prefixed, including the two physical
  collisions (`PmWorkItemType`, `PmWorkItemPriority`).
- *Decided, as recommended: A.* It removes the physical collisions without renaming
  Islestone's vocabulary, keeps the module's objects apart for purge, backup
  and review, and costs one mechanical pull request. C is the cheaper
  fallback.

**809. Does a guard keep GRC, Audit, CRM and ERP on `Task`?**
- A. Yes: the look-alike rule stays for every schema file but the module's,
  which is exempt by name and by decision 799.
- B. No: the rule goes entirely; each future module decides its engine.
- *Decided, as recommended: A.* CRM's and ERP's plans are written on `Task` and their
  work is half built on it; a rule that held them silently stopping would let a
  CRM follow-up model in unnoticed.

**810. Linking the two engines.** Is a link needed between a work item and an
inflect record (a GRC control, a CRM account) during the move?
- A. No link until a journey needs one; then a versioned contract (D8), in
  both directions, decided then.
- B. Now: a `TaskLinkEntityType` for work items and a `WorkItemLink` type for
  inflect records.
- *Decided, as recommended: A.* No current journey needs it, and B would couple the two
  engines decision 799 keeps apart.

**811. Automation engines.**
- A. The module keeps Islestone's engine (`PmAutomationRule` …), separate
  from inflect's.
- B. Merge into inflect's `AutomationRule`, adding the module's triggers and
  actions.
- C. Replace Islestone's with inflect's as it is.
- *Decided, as recommended: A.* inflect's actions act on GRC records and `Task`;
  Islestone's act on work items, with chains, schedules, a watchdog and
  limits of its own (ADR 0019). Merging is a separate decision once both are in
  one place.

**812. Which notification system wins.**
- A. One bell: the module writes Platform's `Notification` (with
  `sourceModule = PM`) and `NotificationOutbox`; the Platform gains `readAt`
  and `archivedAt`; the module adds its types readers-first and keeps its
  per-type preferences, its Inbox page and its digest over Platform's rows.
- B. The module keeps its own tables and its own bell (two bells).
- C. The module uses inflect's notifications as they are (no Done, no
  per-type preferences, no digest).
- *Decided, as recommended: A.* One bell per person; nothing of Islestone's Inbox is lost;
  GRC's bell gains read and done states it lacks.

**813. PostgreSQL version.**
- A. Stay on 16; add the Bulgarian dictionary to this repository's image.
- B. Upgrade to 17 first, then add the dictionary.
- *Decided, as recommended: A.* Islestone uses no 17-only feature (measured); a major
  upgrade of production's database is its own change with its own drill.

**814. Which of Islestone's guards come over.**
- A. The guards that hold the module's own seams and rules (change notices,
  page content, page versions, search vectors and definer functions, review
  close and done paths, time entries, multi-row locks, the work-item views'
  shared query, undo toasts, the SVAR and tldraw pins, the schema vocabulary,
  the permission matrix and their like), scoped to `pm` paths; the ones that duplicate a guard here (auth
  stack, CSP, secrets, RLS migrations, env boundary and the rest) are dropped.
- B. All 146, scoped to `pm`.
- C. None; rely on this repository's.
- *Decided, as recommended: A,* each area's guards in that area's pull request, so a
  guard arrives with the code it holds.

**815. The vocabulary's scope.**
- A. Islestone's ADR 0006 binds the module's code, schema files, copy and
  docs; this repository's rules bind everything else; Platform names are used
  as the Platform spells them.
- B. One vocabulary for the whole repository.
- *Decided, as recommended: A.* The two engines are separate by 799, and their words are
  each right for their own engine.

**816. The order of feature areas.**
- A. Islestone's own order, with change notices moved into the foundations
  (F2); the internal preview from A4.
- B. Pages and the canvas before planning and time.
- C. Phase 5 integrations before Phase 4.
- *Decided, as recommended: A.* Each area's dependencies are already satisfied in that
  order, and the map follows how each was built and tested.

**817. A member with no module role row.**
- A. A default from the inflect role: OWNER → OWNER (always), ADMIN →
  ADMIN, EDITOR → MEMBER, READER and AUDITOR → VIEWER, AI_ADMIN,
  EXTERNAL_AUDITOR and CLIENT → none; a row overrides it, except for OWNER.
- B. No access until a row is written.
- *Decided, as recommended: A.* A workspace that buys the module works at once; an admin
  narrows or widens per person.

**818. Who sets module roles.**
- A. A holder of `admin.members`; module OWNER only with
  `admin.owner_management`.
- B. Also the module's own Admins (`pm_admin.manage`), for Member and Viewer.
- *Decided, as recommended: A* for the preview: one place manages people. B can follow.

**819. Custom roles for the module.**
- A. inflect's custom roles never carry the module's domains; module custom
  roles wait until a customer needs one.
- B. Port Islestone's custom roles now, as `PmCustomRole` on a module base
  role.
- *Decided, as recommended: A.*

**820. Guests.**
- A. The module GUEST stays unassignable until 8.4; 8.4 decides a confined
  inflect role for module guests, beside EXTERNAL_AUDITOR and CLIENT.
- B. A module guest is an inflect READER.
- *Decided, as recommended: A.* A READER reads all of GRC in a Compliance workspace.

**821. inflect's Tasks list in a workspace that holds only the module.**
- A. Reachable by its URL (D2 lists tasks as a Platform surface), not shown in
  the module's rail.
- B. Shown in the navigation beside My Work.
- C. Removed from the Platform surfaces of such a workspace.
- *Decided, as recommended: A.* Nothing writes an inflect task there, and two "my work"
  lists in one rail confuse.

**822. Where the module's settings live (D12 and 802 meet).**
- A. In the admin console at `admin/pm…` (D12), with the edge and the admin
  layout deferring a layered module's admin section to its handler's key.
- B. In the console, reachable only by inflect OWNER and ADMIN (D12 as it is;
  the module's Admin role then configures nothing).
- C. Under `/pm/settings` (amends U24 and its guard).
- *Decided, as recommended: A.* One console, and the module's Admin role keeps its
  meaning. It changes the edge (SIGNIFICANT).

**823. The module's routes outside the workspace tree.**
- A. Follow CRM's `/api/crm-intake` precedent: `/api/pm-intake/…`,
  `/api/pm-chat/slack/…`, `/api/pm-email/resend`, the public form page at
  `/pm-forms/[publicId]`; the public API under `/api/t/<slug>/pm/v1/…` on
  inflect's `iflk_` keys.
- B. Keep `/api/v1/…` with the workspace taken from the key.
- *Decided, as recommended: A.* The module gate refuses a `pm` root outside the workspace
  tree; a key here already reaches `/api/t/**` through the edge's API-key
  path; there are no API customers to keep (decision 800).

**824. API keys.**
- A. inflect's keys with module scopes; a module table restricts a key to
  projects.
- B. The module keeps its own keys.
- *Decided, as recommended: A.*

**825. Calendar connections.**
- A. Port the module's calendar sync as it is for the preview; before general
  availability, one connection per person serves both this repository's
  calendar push and the module's.
- B. Rebuild the module's sync on this repository's connection now.
- *Decided, as recommended: A.* Both are off in production; unifying them is easier once
  both are here. Built as A18d; where the deadlines go is decision 856.

**826. ClamAV.**
- A. One ClamAV, pinned by digest at 1.4.7, used by both.
- B. A second ClamAV for the module.
- *Decided, as recommended: A.*

**827. Bulgarian copy.**
- A. Each area's pull request translates its keys (about 5,800 in all).
- B. A temporary exemption list for `pm.*` keys while the module is in
  preview.
- *Decided, as recommended: A.* The guard exists because untranslated values shipped
  unnoticed; an exemption list of thousands of keys would be the same defect.

**828. Exact versions.**
- A. The module's new dependencies arrive exact, tldraw tightened to exactly
  3.15.6; the rest unchanged.
- B. Follow this repository's ranges.
- *Decided, as recommended: A.* tldraw's licence holds at the version its exemption names;
  the collaboration packages move together or break.

**829. The licence check.**
- A. Keep `license-checker`'s denylist; record each new module dependency's
  licence in its pull request and in the new `PROVENANCE.md`; tldraw's
  exemption record comes over.
- B. Adopt Islestone's allowlist gate for the whole repository.
- *Decided, as recommended: A* now, B as its own change.

**830. Islestone's performance harness.**
- A. Bring the plan checks, the statements per request and the scale seed for
  the module (F3, A41), run nightly; latency budgets later.
- B. Bring all of it, enforced on every pull request.
- C. Drop it.
- *Decided, as recommended: A.* The checks found real defects (F1 to F4) and the seed
  makes each area's plans measurable.

**831. The agent engine's models.**
- A. The engine's run, step, proposal and knowledge models become PLATFORM in
  the ownership map (D13 already calls the engine Platform's), so the module
  may key to them.
- B. Keep them GRC's and grant each module key by name.
- *Decided, as recommended: A.*

**832. Electrical design.**
- A. Port it in the module's order (A34).
- B. Postpone it until a customer asks.
- C. Drop it.
- *Decided, as recommended: A,* unless the owner no longer wants it: it is built and
  tested.

**833. When Islestone's deployment is retired.** Decision 800 says "once
the module ships"; this asks which moment that is.
- A. When the module's internal preview starts (after A4: work core, views,
  settings).
- B. When every built Islestone feature is ported (after A41).
- C. At once, after the in-flight merges: it holds no data and serves nobody.
- *Decided, as recommended: A.* It keeps a running Islestone to compare against while the
  core moves, and frees the shared VM's memory as soon as the module can be
  used. C is possible, since nothing depends on it.

**834. The domain `islestone.cloud`.**
- A. Keep it, redirecting to this application's sign-in.
- B. Let it lapse.
- *Decided, as recommended: A,* while the product keeps the name.
- *Changed on 29 December 2026:* the address is left as it is. The domain and its DNS stay, and
  there is no redirect for now.

**835. Islestone's ADRs and documentation.**
- A. Move them as the module's (`docs/pm/adr/`, `docs/pm/…`) with the area
  that needs each, amended where this repository changes them; the archive
  keeps the originals.
- B. Leave them in the archived repository.
- *Decided, as recommended: A.* The module's rules have to be readable where the code is.

**836. Module combinations (U16).**
- A. The module alone in an `EXPLICIT` organization; the module with GRC in a
  legacy Compliance organization, by grant; never in an audit-edition
  workspace; with CRM or ERP only after U16 is decided for them.
- B. The module alone only.
- *Decided, as recommended: A.*

## Decided by the owner during the build (841 on)

**841. Where the module's search configuration is made (P7).** CI and
production read the published `postgres-pgvector:16-alpine` image, so a
migration that needs the Bulgarian dictionary fails until the image is
republished, and in production until the Postgres container runs on it.
- A. P7 ships the image alone (the dictionary, the pin guard, the smoke test,
  the licence records). The configuration `pm.pm_bg_en`, its dictionary object,
  its fixtures and the conditional startup and readiness checks move to A11,
  whose migration refuses a database without the dictionary and lands only
  after the image is republished and production's Postgres runs it.
- B. A conditional migration in P7 that creates the configuration only when
  the files exist, and a later step that creates it once they do.
- C. Hold P7 until the image is published and production's Postgres is
  recreated on it.
- *Decided, as recommended: A.*

**842. What the module's notification and email types are called (P9).**
Platform's `NotificationType` and `EmailNotificationType` are one namespace for
every module, and several of Islestone's names (`WORK_ITEM_ASSIGNED`,
`NOTIFICATION_DIGEST`) read as Platform's.
- A. Prefix every module value `PM_` (`PM_WORK_ITEM_ASSIGNED`), so a reader can
  tell a module's type at a glance and no later module's name collides.
- B. Keep Islestone's names unprefixed where they do not collide.
- *Decided, as recommended: A.*

**846. The index the item Activity reads (A2c).** Islestone's Activity reads
the audit trail by entity id on `AuditLog(tenantId, entityId, createdAt)`;
inflect's Platform `AuditLog` has no such index, and a migration cannot build
one CONCURRENTLY, so a plain CREATE INDEX blocks every audited write in the
product while it builds.
- A. An operator builds it first, CONCURRENTLY, through a `VM apply` action,
  and the migration then says CREATE INDEX IF NOT EXISTS.
- B. A plain migration, as inflect did for `AiDecisionLog`.
- C. The module keeps its own activity record beside the audit trail.
- D. No index for now; decide in A41.
- *Decided, as recommended: A.* The action is `audit-entity-index`
  (`deploy/vm-apply/remote.sh`), shipped before the release that carries the
  migration; `docs/deployment.md` names it.

**848. The public intake forms' bot defence (A9).** Islestone defends a public
form with a signed form token (one request per token, at least 3 seconds and
at most 24 hours old), a proof-of-work solved in the browser, a trap field,
per-IP limits, a per-form daily cap and a 2,000-a-day workspace cap; inflect's
CRM public intake has per-IP limits and an idempotency key.
- A. Port Islestone's as it is, inside the module under `/api/pm-intake/`.
- B. Follow CRM's intake.
- C. One shared defence in Platform for CRM's and PM's public forms.
- *Decided, as recommended: A.* CRM's public intake is unchanged.

**849. Where My Work's "Waiting on me" is built.** Islestone's section of the
items waiting on the reader, and the list's `waitingOnId=me`, belong to its
sub-phase 2.7a, which no area of this map named.
- A. In A12, beside the notices to the person waited on.
- B. As a small extra part of A10.
- C. In A41.
- *Decided, as recommended: A.* Until then the list's "Waiting on" filter
  covers it.

**850. Which time zone the daily reminder and digest emails go by.** One setting,
`NOTIFICATIONS_TZ`, says when they go out and what "due today" means, for inflect's own
task reminders and evidence requests as well. Its default was London, which nobody had
chosen: the emails came at 10:00 and 10:10 in Sofia, and an item due near midnight could
count for the wrong day there.
- A. Sofia, for every workspace.
- B. London, as before.
- C. Each workspace's own zone, picked in its settings.
- *Decided on 28 December 2026, as recommended: A.* The default is `Europe/Sofia`, so due
  reminders go out at 08:00 and digests at 08:10 there. A workspace without a working
  calendar of its own counts its days in that zone too. A deployment may still name another.

**The owner's five answers of 26 December 2026.** Asked one at a time, and each
answered as recommended.

**851. Paying for the test runs of what an agent writes (6.6b, 6.6c, 7.1b, 7.8b).**
Proposed plans and drafted answers stay closed until a real model has passed a
recorded test of them, and such a run costs money.
- A. Once and weekly: about USD 2 to 3 now, and about USD 0.15 a week. The features
  can open once the runs pass, and later changes keep being checked.
- B. Only the one-off run: nothing rechecks them.
- C. Not now: both stay closed.
- *Decided, as recommended: A.*

**852. One question to a model, without an agent set up for it (7.9; 7.4d, 7.2b and
7.6c wait for it).** U25 warns against a module that calls a model for one feature,
and by decision 831 the module calls no provider.
- A. Through one shared door in the Platform, for every module, with its own access
  checks, limits and logging. The module never sees a provider or a key, a claim that
  the facts do not support is refused, and each draft still needs a person.
- B. No: those features are dropped.
- *Decided, as recommended: A.* Open, and needed before 7.6c: what of a meeting
  transcript is kept, and for how long.

**853. How the module is sold (8.1).** The model only; nothing is sold yet.
- A. By the seat like CRM and ERP, with the use of AI in it up to a monthly limit.
- B. By the seat, with AI charged extra.
- C. Included with inflect.
- D. Decide later.
- *Decided, as recommended: A.* The price of a seat is set (859). Open: the monthly
  limit. Nothing goes on sale until it is set too.

**854. When an outside firm runs a penetration test (H8).**
- A. After guests and before the launch: one test covers guests and public links, and
  the launch waits for it and for fixes to what it finds.
- B. Now, and again before the launch.
- C. After the launch.
- *Decided, as recommended: A.* The budget is decision 872. Decision 874 moved the test behind the launch.

**855. The support address and the status page (9.2).**
- A. One support address for the whole of inflect, and a status page hosted outside
  its server, so that it stays up when inflect is down.
- B. One address, and a status page of our own.
- C. An address of the module's own, and a status page hosted outside.
- *Decided, as recommended: A.* The address is decision 867, the provider decision 870.

**856. Where compliance deadlines go once a person has one calendar connection
(825.A).** Asked on 27 December 2026. Until then a deadline went into the person's
main calendar, under a Google scope that sees every event of every calendar.
- A. One calendar, "Inflect", for deadlines and work items. Google then lets Inflect
  see nothing but that calendar. Who has connected Google connects once more. It
  replaces the choice of 25 November 2026 of Google's `calendar.events`.
- B. Deadlines stay in the main calendar, work items in one of their own.
- *Decided on 28 December 2026, as recommended: A.*

**857. What the signed-in security scans may pass over (H8).** The nightly and the
weekly scan had never been signed in. Signed in, each of them names four things every
time that are no faults: which answer sets a session's cookies, a page where a word of
the address also stands in an attribute, pages compared with and without each cookie, and
a redirect with a long body.
- A. Accept these four, each as a rule with its reason in `.zap/rules.tsv`. Every other
  finding still turns a scan red.
- B. Accept none: every scan is red.
- *Decided on 28 December 2026, as recommended: A.*

**858. Whether an agent may ever change something in a project without a person approving it
(6.3e2).** The sixth choice of 6.3e, open since 25 December 2026.
- A. Yes, off until an Owner allows it: for one agent and one kind of change at a time, of
  four that each touch one work item or comment, and only on an item whose own assignee
  handed it to that agent. Every write is logged, and items that came from outside always
  wait for a person.
- B. Never: a person approves every change an agent wants to make.
- *Decided on 29 December 2026, as recommended: A.*

**859. The price of a seat of the module (853).**
- A. EUR 9 a month.
- B. EUR 12 a month.
- C. EUR 19 a month.
- D. Decide later.
- *Decided on 29 December 2026, as recommended: B,* before VAT. How much AI a seat's month
  includes stays open until a few weeks of real use can be read.

**860. Whether a guest from another company needs a paid seat (853).**
- A. No, up to five guests for each paid seat, and at most 200 in a workspace and 50 in a
  project. Built so since 8.4g; the numbers stand in `src/lib/pm/guests/config.ts`.
- B. Yes, every guest needs a seat.
- C. No, and without a limit.
- *Decided on 29 December 2026, as recommended: A.*

**861. Whether a company may start using the module on its own from the launch day (question 42).**
- A. No, by invitation at first: the operator turns it on for each new company. Nothing to build:
  without the operator's grant a trial is refused (`NOT_GRANTED`, `src/lib/billing/module-trial.ts`).
- B. Yes, open to everyone, with the 30-day trial. Paying in the product has to be built first.
- *Decided on 29 December 2026, as recommended: A.*

**862. Whether one company may use the module together with CRM or ERP before the launch (question 43).**
Changes 836, whose third row waited for it.
- A. Not yet: it stays refused, and is asked again after the launch.
- B. Yes, before the launch, once every role, the assistant, search and billing are tested with all of them on.
- *Decided on 29 December 2026: B,* against the recommendation, which was A. See "Beside CRM and ERP".

**863. Whether a roadmap or a page may be shown to anyone with a link (8.4e).** Built since 26
December 2026, and closed.
- A. Yes, off until a workspace's Owner allows it for their own, and every link ends on a day
  that its maker sets.
- B. No public links: the part stays closed and its button goes before the launch.
- *Decided on 29 December 2026, as recommended: A.* It is opened on the server with the
  operator's switch (`PM_PUBLIC_LINKS`), which the owner is asked about again.

**864. Whether the limits chosen while gate H7 was built stay as they are until the launch.** Two agent
runs at once in a workspace that set no number; a rule hands at most 20 items an hour to agents and all rules
of a workspace 60; agent runs take three of the worker's five places; a workspace's AI skill is paused once
people decided 20 of its proposals within 30 days and refused more than half.
- A. Keep them.
- B. Twice the runs and the items: four runs at once, 40 items an hour for a rule.
- C. The same limits, and no pause for a poor skill.
- *Decided on 31 December 2026, as recommended: A.* The first is for every agent of inflect, not only this
  module's (`AGENT_DEFAULT_CONCURRENT_RUNS`).

**865. What is built next, once the parts that wait have merged.** The roadmap's phases that need nobody from
outside are built.
- A. Paying by card: a company pays for its seats in Islestone, CRM and ERP by itself. It stays switched off
  until the terms of sale are approved.
- B. Meetings (7.6).
- C. Nothing new for now.
- *Decided on 31 December 2026, as recommended: A.* Built as 8.7a to 8.7c.

**866. When a company that buys during its 30 free days is charged first.**
- A. Once the free days end. It gives its card now and keeps every day it was promised.
- B. From the day it buys. The rest of the free days ends with the purchase.
- *Decided on 31 December 2026, as recommended: A.* The plan and its seats begin with the purchase, only the
  charge waits (8.7b).

**867. The one address customers write to for support (855).**
- A. `support@infleqt.io`, beside the product's new home, `app.infleqt.io`.
- B. `support@inflect.bg`, beside today's address.
- C. None yet. The pages go on saying nothing about support.
- *Decided on 31 December 2026, as recommended: A.* The owner creates the mailbox; the pages, the guide and
  the emails name it once the deployment does (9.2a).

**868. Interface pieces that came from other projects, before anything is sold.**
- A. Replace them with our own: charts, filters, the date picker and small pieces, and delete the icons
  nobody uses.
- B. Ask for legal advice first.
- C. Leave them.
- *Decided on 31 December 2026, as recommended: A,* in small parts, the icons first.
- *Written anew so far:* the icons, the time series chart with its axes, areas and hover, the number stepper,
  the slider, the animated container, the label, the table's and the date pickers' types, two hooks and the
  retrying `fetch`, the filter picker with its pills and the combobox.

**869. The price of a seat of CRM, of ERP, and of both together (853).** A month, before VAT.
- A. CRM EUR 12, ERP EUR 15, both EUR 22.
- B. CRM EUR 9, ERP EUR 12, both EUR 18.
- C. CRM EUR 15, ERP EUR 19, both EUR 29.
- D. Later: only Islestone is paid by card, and the others are sold in person.
- *Decided on 31 December 2026, as recommended: A.* A CRM seat costs what one of Islestone does (859). The
  prices are set in Stripe, not in the code (`docs/billing.md`, "Turning on payment by card").

**870. Who hosts the status page (855).**
- A. Better Stack, its free plan.
- B. Hyperping, about USD 24 a month.
- C. Atlassian Statuspage, USD 29 a month.
- D. No page before the launch.
- *Decided on 31 December 2026, as recommended: A.* Found after the choice: its price page heads the free
  plan "for personal projects" while its terms say nothing of companies, and telling subscribers needs a paid
  plan. The owner asks them first (`docs/deployment.md`, "The status page"); a "no" brings the question back.

**871. How many customers the server must carry at once on the launch day (H8).**
- A. 50 workspaces with 200 people at work at once.
- B. 10 workspaces with 50 people.
- C. 200 workspaces with 1,000 people.
- *Decided on 31 December 2026, as recommended: A.* A load test of that size is built (9.2c); what it shows to
  be slow is mended before the launch.

**872. The budget of the outside penetration test (854).**
- A. Set, with the repeat test after the mending in it.
- B. A lower one, for a shorter test or one without the repeat.
- C. Later: the launch waits for the test.
- *Decided on 31 December 2026, as recommended: A.* The amount is with the owner, not in this public
  repository. The request for offers is written; the owner sends it and chooses.

**873. When the module's guides appear on the public help site.**
- A. On the day of the launch.
- B. At once.
- C. A few days before the launch.
- *Decided on 31 December 2026, as recommended: A.* Until then the 79 guides are checked by every build and
  published by none (`heldSections` in `site/users/manifest.json`).

**874. The penetration test and Scanent (854, 872).** Scanent is the owner's own product
([RodnaPamet/scanent](https://github.com/RodnaPamet/scanent)): it lists the agents of an estate and what they
may do, and its prober sends a fixed set of probes to an agent's door (MCP, A2A or an HTTP chat). Web
applications, networks and hosts are not in it.
- A. Scanent first, then the outside firm, both before the launch.
- B. Scanent now, and the outside firm in the first weeks after the launch.
- C. Only Scanent.
- *Decided on 31 December 2026: B, against the recommendation (A).* The launch no longer waits for the outside
  test. What stands before it instead: the scans of every night and week (`docs/dast.md`) and Scanent's run.
