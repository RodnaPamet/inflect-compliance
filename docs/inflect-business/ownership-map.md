# Module ownership map and legacy access baseline

Inflect is being split into four modules that a workspace can hold separately:
**GRC** (the compliance product), **Audit** (Infleqt Audit, the audit-firm
edition), **CRM** and **ERP**. **Inflect Business** is the CRM and ERP bundle.
A fifth owner, **Platform**, holds what every module uses: identity,
membership, administration, storage, notifications, jobs and the technical
audit log.

Two files record where the product stands before any CRM or ERP code exists:

| File | What it is | Held by |
|---|---|---|
| [`ownership-map.json`](ownership-map.json) | One owner for every route root, side door, tenant role, background job and Prisma model on disk | `tests/unit/module-ownership-map.test.ts` |
| [`legacy-access-baseline.tsv`](legacy-access-baseline.tsv) | What the gates admit, route by route, for an ungrouped workspace, a workspace under a Compliance organization and an audit firm's workspace | `tests/unit/legacy-edition-access-baseline.test.ts` |

The helper both tests read is `tests/helpers/module-ownership.ts`.

## How a resource is keyed

The map keys a route by its **root**: the first path segment after the
workspace or organization, and under `admin` the first two (`admin/members`).
That is the granularity at which `src/lib/edition/edition.ts` decides and at
which a module owns a register. A route of another module under a shared root
(a CRM report under `reports`) is a `routeOverrides` entry, keyed by its
template. A new root fails the map test until it has an owner.

The baseline keys a route by its **template and method**
(`api:evidence/[id] GET`): one row per page, and one per exported HTTP method
of each API route. Every new route, and every new method on an existing route,
is therefore a new row, and fails the baseline test until the file is
regenerated and the row explained, so a route under a root every legacy
workspace already reaches cannot arrive unseen.

| Surface | Population | Map key | Baseline key |
|---|---|---|---|
| `page` | every page under `src/app/t/[tenantSlug]/`, and any route handler there | `page:admin/members` | `page:admin/members` |
| `api` | every route under `src/app/api/t/[tenantSlug]/` | `api:evidence` | `api:evidence/[id] GET` |
| `flat` | every other API route outside the organization tree | `flat:integrations/calendar` | `flat:integrations/calendar/callback GET` |
| `org-page`, `org-api` | `src/app/org/[orgSlug]/**`, `src/app/api/org/[orgSlug]/**` | `org-api:tenants` | `org-api:tenants/[tenantId]/team GET` |
| `public` | every other page and route handler (`.well-known/*`) | `public:trust` | `public:trust/[slug]` |

Every page and route handler under `src/app` is in the population. Next.js
accepts four extensions for each; this repository uses `page.tsx`,
`route.ts`, `layout.tsx` and `load.ts`, and the map test refuses any other,
because the side-door table and the layout reads name only those.

Side doors are the seven names in `EDITION_SIDE_DOORS`. Roles are the values of
the Prisma `Role` enum. Jobs are the keys of `JOB_DEFAULTS`. A model takes the
owner of its schema file unless `modelOverrides` names it.

## How an owner is chosen

1. **The owner is the module that holds the resource's write authority and
   lifecycle today.** A module that only reads it, or renders it, is listed in
   `shared`.
2. **Platform owns what any module needs to exist at all**: sign-in, sessions,
   membership, roles, API keys, SSO and SCIM, workspace settings, billing,
   notifications, file storage, search, calendar push, automation, the
   task engine, the technical audit log and the operator routes. Platform
   entries carry no `shared` list, because every module shares them.
   The task engine (`tasks`, flat `/api/tasks`, `tasks.prisma`, the
   `task-due-notification` job) is Platform by owner decision (2026-12-13):
   it is the layer that joins the modules, current and future. A module's
   work items are Tasks, attached to its records through `TaskLink` and the
   task usecases, never a task model of its own;
   `tests/guardrails/module-task-engine.test.ts` holds it.
   The admin console is one (U24, owner decision 2026-12-13): the console
   and its Platform settings (members, roles, sign-in, keys, security,
   notifications, integrations, billing, workspace settings, AI) are Platform,
   and a module's settings are a section at `admin/crm…` or `admin/erp…`,
   declared in its manifest; `tests/guardrails/module-admin-console.test.ts`
   holds it. The agentic engine is one too (U25): agent runs, the proposal
   queue, the AI settings, the organization's engine switches
   (`org-api:agent-switches`, `org-api:agent-turn-caps`) and the jobs that
   execute, resume, reap, expire and provision runs are Platform, and a module
   plugs its agent tools in from `src/lib/modules/<m>/agent-tools.ts`;
   `tests/guardrails/module-agent-engine.test.ts` holds it. The full agent
   register (`agents`, `admin/agents`) stays GRC: module users get the
   lightweight builder (P11), and where its routes and tables sit is P11's to
   decide. The assistant is Platform since Islestone module 6.4d: one function
   says who has it and what it is about for them, and a workspace without GRC
   gets it for a held module that declares itself to it, about that module alone. Two pages under the register's root are the engine's own,
   Platform by `routeOverrides`: the review queue (`agents/proposals`) and the
   runs (`agents/runs`), which every module's agents use.
3. **Audit owns what exists only for audit firms and their clients**: the
   Client namespace (`client`), the Client people API
   (`admin/client-people`), the `CLIENT` role, the Client's request items
   (`AuditEvidenceRequestClientItem`), and the routes under shared roots that
   `routeOverrides` names: the firm's client team
   (`org-api:tenants/[tenantId]/team`), the status-bell switch
   (`api:notifications/request-status-bells`), and, under
   `api:audits/evidence-requests/`, what an audit firm adds to a request: copy
   forward, find and replace, related requests, notes, template files, tags,
   release dates, the per-request bell, the restrictions on the client and the
   Excel export, with their tables. Each has a method refused outside the audit
   edition by its own gate or writer (the status-bell switch's GET answers
   everywhere, reporting the switch as not available).
   The map test checks both directions: every route with such a method is
   Audit's, and every Audit route has one.
   External auditors, their grants, the request reminder job and evidence
   requests themselves (the list, the request page, the form, the CSV import
   and export) run in Compliance workspaces too, so they are GRC shared with
   Audit.
4. **GRC owns everything else that exists today.** Where the audit edition
   reuses a GRC register as it is (controls, evidence, findings, risks,
   tests, audits, reports and the rest of `AUDIT_EDITION_*_ROOTS`), the entry is
   GRC with `shared: ["AUDIT"]`.
5. **CRM and ERP own only their reserved roots.** `crm` and `erp` are
   reserved for their modules: since P01 each holds the module's pages and API
   routes, behind the module gate. P03.1a gave CRM its schema file. Four
   CRM routes sit outside its root: the public intake endpoint
   (`flat:crm-intake`, P03.1b), the customer's quote document link
   (`flat:crm-quote-document`, P06.3a), the customer's booking link
   (`flat:crm-booking`, P08.3b) and the page that link opens at
   (`public:crm-booking`, P08.3d). Each is reached with no session and no
   workspace in the address. Each route's usecase asks the module gate of
   the workspace the form or the link names; the page reads only the link's
   workspace language and shows what the booking link route answers. PM has
   seven roots outside its own in the same way: a public intake form's submit
   and its requester's address confirmation (`flat:pm-intake`, Islestone module
   A9b), where the form or the emailed token names the workspace, the pages
   they are sent from (`public:pm-forms`, A9b2), and the inbound email
   provider's signed webhook (`flat:pm-email`, A9c), where the recipient's
   address names the workspace, and where Google and Microsoft return after a
   member connects their calendar (`flat:pm-calendar`, A18a), where a sealed
   cookie names the workspace and the session the member, and Slack's two
   returns of the same kind beside its signed deliveries (`flat:pm-chat`, A38b),
   where the Slack team names the workspace, and a project's dates or a page shown
   to anyone with a link, with its pictures (`public:pm-share` and `flat:pm-share`,
   8.4e), where the link's token names the workspace. No
   role or side door belongs to either module yet.

The test enforces rules 3 to 5 against the code. A root the audit edition
admits must be owned by Audit or Platform, or shared with Audit; a root owned
by or shared with Audit must be admitted by the audit edition (or not gated by
it); every route behind an audit-edition-only builder is Audit's. CRM and ERP
own nothing but the routes under their reserved roots; every route under a
reserved root is its module's, no legacy profile reaches any method of one,
and nothing in the organization console sits under one.

## Dual-use surfaces

These are shared by design, so the module that owns the surface is not the
module that owns every row behind it. Each one is where a CRM or ERP record
could leak to a GRC-only caller, or the reverse. The map's `note` field marks
the ones with a route root.

| Surface | Owner today | Why it is dual-use |
|---|---|---|
| Tasks (`tasks`, flat `/api/tasks`, MCP `list_tasks`) | Platform | Every module's work is a Task: links point at controls, risks and audits today, and at CRM and ERP records once those modules exist, so a task list applies the read rule of each record a task links |
| Files (`files`, `admin/files`) | Platform | Storage is shared; each module owns the record pointing at the file |
| Evidence | GRC, shared with Audit | An Audit evidence request and a GRC control both attach evidence |
| Comments | GRC, shared with Audit | Threads on controls, evidence, findings and audit checklist items |
| Notifications and the bell | Platform | Every module notifies; a preview can disclose a record's title |
| Search | Platform | Returns rows from every register the caller can read |
| Reports and exports | GRC, shared with Audit | An export is a copy that leaves every later permission check |
| Calendar | Platform | Aggregates deadlines from every module that publishes them |
| Audit log and the SIEM audit stream | Platform | Every module's events go to one hash-chained trail |
| Automation rules and webhooks | Platform | Every module emits events onto one backbone |
| Agent runs, proposals and the AI settings (`agent-runs`, `agent-proposals`, `admin/ai-features` and the engine settings) | Platform | One engine for every module (U25): a run's steps and a proposal's payload can name records of any module whose tools the agent was offered |
| The lightweight agent builder (`admin/agent-builder`, its page and API) | Platform | One builder for every module (U25, P11.3c): it registers agents whose whole authority is the held modules' agent tools, through the register's own usecases; its page sits in the admin console's AI section, linked from AI features; the full register (`admin/agents`) stays GRC |
| Assistant, MCP and A2A | GRC | Agents read through the tool registry, which spans registers; module tools join it from each module's `agent-tools.ts`, offered only while the module's grant holds |
| Audits | GRC, shared with Audit | A Compliance workspace runs audits on itself, an audit firm on its clients |
| `Employee` | GRC | Its status has one write seam (HRIS sync) and drives the JML leaver pass |
| `Vendor` | GRC | The plan maps ERP suppliers onto it (P15 bills); its GRC fields (risk, assessments) must stay GRC's |
| Financial year end (`admin/financial-year-end`) | GRC, shared with Audit | ERP's close and annual statements (P18) take the calendar year as the accounting year and do not read this setting; an accountant has to confirm that, and a book with another year end would need one definition for both |

### Outside the map

The map covers routes, side doors, roles, jobs and models. Four populations
are outside it: permission keys (`PermissionSet`), MCP and assistant tools,
API-key scopes, and search providers. No CRM or ERP caller exists today, so
nothing reads them as one. P02 has to map them before any CRM or ERP route
reads them, and the rule it has to implement is deny by default: no
permission key, tool, scope or search provider reaches a CRM or ERP caller
unless it is granted by name.

## Legacy access baseline

The baseline is the regression test for "legacy access expands silently". Each
row is one page, one method of one API route (by template), one side door or
one tenant role, with the gates' decision for the three legacy profiles. Pages
and routes are read with every file extension Next.js accepts:

| Profile | What it is | Edition read |
|---|---|---|
| `ungrouped` | A workspace with no organization | Compliance (absent edition) |
| `compliance` | A workspace under an organization whose edition is Compliance | Compliance |
| `audit-firm` | A workspace under an organization whose edition is Audit | Audit |

| Value | Meaning |
|---|---|
| `ADMIT`, `REFUSE` | The answer of the route's side door, or of the edition rule and the gates stricter than it |
| `UNGATED` | No edition gate decides: the route authenticates by its own credential or session, or names no workspace (sign-in, health, SCIM, the operator routes, public pages) |
| `N/A` | An organization route, for a workspace that has no organization |

A decision reads four layers, in order: the route's side door (the table in
`tests/helpers/edition-side-doors.ts`, which `edition-route-walk.test.ts`
proves complete); the edition rule, read from the same functions the edge, the
API context builders and the `(app)` layout call, which the same walk proves
they apply; the gates that refuse every workspace outside the audit edition
(`AUDIT_EDITION_ONLY_GATES`: the Client's context, the Client people usecase,
the firm's client team and request fields, what an audit firm adds to evidence
requests (listed under Audit above) and the status-bell switch, each for the
routes or methods that reach it, the status-bell switch for its PUT; My Day's
gate reaches no route, because the request list page asks for it itself); and
whether any gate decides at all.

Every file under `src/` outside the edition module that reads the edition is
classified in `EDITION_READERS` (a gate, a role rule, a side door, the
edition rule applied or carried, a refusal that narrows only the audit
edition, or wording and behaviour that decide no access). The map test holds
that list equal to the files on disk, so nothing can start deciding by the
edition without someone deciding whether it moves a row. Search, the
notification list, the sidebars and the command palette are in it as RULE:
each drops a link the edition rule refuses.

For each gate the map test holds the comparison and the throw it guards,
together, inside the function that makes the refusal, and holds every entry
point of the usecase to call that function. What a gate does at run time is
held by its usecase's suite: `client-server-gates.test.ts` for the Client's
context, `client-invite.test.ts` for the Client people writers,
`firm-client-team.test.ts`, `client-request-colleagues.test.ts` (the
status-bell switch), and, for evidence requests,
`evidence-request-copy-forward.test.ts`,
`evidence-request-find-replace.test.ts`, `evidence-request-relations.test.ts`
and `evidence-requests-in-compliance.test.ts` (everything else an audit firm
adds, each refused in an ungrouped workspace and in a Compliance
organization's).

Two things are deliberately not in a row. What each role reaches inside an
admitted route is held by the role suites (`client-edge-allowlist`,
`external-auditor-edge-allowlist`, `ai-admin-edge-allowlist`,
`api-permission-coverage`). The per-workspace switches (the process canvas
module, the agent profile and Tool Runner switches, Managed Agents) narrow
access inside an edition and never widen it. A row is therefore an upper bound
on what a legacy profile reaches, which is the direction this test guards.

The test also states four facts about today's profiles: an ungrouped
workspace and a Compliance one reach the same routes (true by construction,
since an absent edition reads as Compliance; it is there to catch the day
that changes); an audit firm reaches nothing a Compliance workspace does not,
except what only the audit edition has (the Client namespace, the Client
people API, the client team, copying requests forward, the status-bell
switch and the `CLIENT` role); nobody but an audit firm reaches the Client
namespace; and an audit firm admits only the OWNER, ADMIN, AUDITOR,
EXTERNAL_AUDITOR and CLIENT roles.

A row compares routes, not content. A CRM record sent through a route that
already exists (a report export, search, `/api/tasks`) changes no row; those
surfaces are the cross-surface cases in [acceptance-cases.md](acceptance-cases.md).

### The reserved-root rows

The archive carries four rows per reserved root (`page:crm`,
`page:crm/[probe]`, `api:crm/[probe]` by GET and by POST, and the same for
`erp`), computed from probe URLs. P00 archived them as `ADMIT ADMIT REFUSE`,
because the Compliance edition admits every tenant path. P01.1's module gate
is asked first and no legacy profile holds a grant, so all eight now read
`REFUSE REFUSE REFUSE`. No other row moved.

P01.3 put real routes under both roots. The root page rows (`page:crm`,
`page:erp`) are now the real pages' rows, a probe is computed only for a
template no route holds, and the six new rows (`page:crm/accounts`,
`page:erp/accounting`, `api:crm/access`, `api:crm/accounts`, `api:erp/access`,
`api:erp/accounting`) read `REFUSE REFUSE REFUSE`. The two `erp/accounting`
rows left the archive when that sample page and its API were removed. The
baseline test holds the invariant for every module phase after it: every row
under a reserved root, real or probe, refuses every legacy profile.

P03.1b added the one CRM route outside a reserved root, the public intake
endpoint (`flat:crm-intake/[publicId]`, GET and POST). A flat route builds no
tenant context, so the helper would read it as ungated; instead it reads the
route's usecase, which asks the module gate of the form's workspace before
anything else (`moduleSelfGateOf` in `tests/helpers/module-ownership.ts`), so
both rows read `REFUSE REFUSE REFUSE` and the explicit profile is admitted
only where it holds CRM.
P06.3a added the second, the customer's quote document link
(`flat:crm-quote-document/[token]`, GET), read the same way: its usecase asks
the module gate of the link's workspace first. P08.3b added the third, the
customer's booking link (`flat:crm-booking/[token]`, GET and POST), read the
same way. Islestone module A9b added PM's two, the public intake form's submit
(`flat:pm-intake/forms/[publicId]`, POST) and the address confirmation
(`flat:pm-intake/confirm`, POST), read the same way: their usecase asks the
module gate of the form's or the token's workspace. A9b2 added the two pages,
the form's (`public:pm-forms/[publicId]`) and the confirmation's
(`public:pm-forms/confirm/[token]`): both ask that usecase before they offer
anything, and read `REFUSE`. A9c added the inbound email
webhook (`flat:pm-email/resend`, POST): its usecase asks the module gate of the
recipient address's workspace, and what it refuses is stored nowhere, though
the provider is answered the same 200. A18a added the calendar connection's
return (`flat:pm-calendar/callback`, GET): a signed-in route whose usecase asks
the module gate of the workspace the sealed state names. A38b added Slack's:
two returns of the same kind (`flat:pm-chat/slack/callback` and
`…/identity-callback`, GET), and its signed deliveries (`…/events`, POST), whose
usecase asks the module gate of the workspace that connected the Slack team,
and which are answered the same 200 whatever they name. A38c added what a person
does in Slack (`…/interactions`, `…/commands` and `…/options`, POST), signed the
same way, whose usecase then acts as the member who linked that Slack user.

### Changing a row

A change that adds or moves a row fails the test with a diff (`+
api:reports/crm-pipeline GET ADMIT,ADMIT,ADMIT`, `~ api:vendors GET
ADMIT,ADMIT,REFUSE -> ADMIT,ADMIT,ADMIT`). If the change is intended, regenerate the file and
explain each new or moved row in the pull request:

```bash
UPDATE_LEGACY_ACCESS_BASELINE=1 npx jest tests/unit/legacy-edition-access-baseline.test.ts
```

The variable is ignored when `CI` is set, so CI can never rewrite the archive.

### What the first computation found

The first computation recorded the audit firm's Client API (`api:client`) and
the Members page's Client people API (`api:admin/client-people`) as refused.
Both exist only in the audit edition, so the routes were reachable nowhere: the
Client's request list, uploads and comments, and the firm's Client people
section, answered 403 `not_in_edition`. The edition allowlist was fixed in
its own pull request, and the cross-check in the ownership test now fails on
that shape.

### The explicit-grant profile

A fourth profile, a workspace under an organization in explicit module mode
(P02.1b), reaches the Platform routes and the modules it holds, and no GRC or
Audit route; revoking its last grant leaves it explicit, never a legacy
profile. The baseline test decides it route by route and method by method
over every route on disk, from this map (overrides first), for no module,
CRM only, ERP only and the Business bundle. One carved-out Audit route under
a Platform root (`notifications/request-status-bells`, GET) is admitted by the
policy and answers "not available" by its own code outside the audit edition;
the test pins that exemption exactly. The side doors, the organization
console and surfaces 5 to 9 are P02.2's.
