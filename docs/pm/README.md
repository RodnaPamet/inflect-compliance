# The PM module's documentation

The PM module is project management inside this product. People see it under the name **Islestone**; the code, the routes and the database say `pm`. It was a product of its own, and its documentation came here with it (owner decision 835 in the [module map](../inflect-business/islestone-module.md)).

There are three kinds of text here:

- **Guides** say how the module works today. They are checked against the code of this repository.
- **Decision records** (`adr/`) say why. They are Islestone's records with their old numbers, each with a head that says what of it holds here.
- The [module map](../inflect-business/islestone-module.md) is the record of how the module was built here, what is planned, and the owner's decisions from 798 on.

What the module took from other projects is in [PROVENANCE.md](../../PROVENANCE.md).

## Guides

| Guide | What it covers |
|---|---|
| [work-items.md](work-items.md) | Teams, projects, work items, their fields, relations, reviews, estimates, views and deletion |
| [scheduling.md](scheduling.md) | The scheduling engine, working calendars, the timeline |
| [goals.md](goals.md) | Goals, initiatives, progress, health, the Roadmap page <!-- docs-accuracy-allow: Roadmap is a page of the module --> |
| [time-tracking.md](time-tracking.md) | Time entries, timesheets, rates, totals and export |
| [workload.md](workload.md) | Capacity, time off, allocation |
| [analytics.md](analytics.md) | Measures, forecasts, dashboards |
| [intake.md](intake.md) | Requests from members, public forms and email |
| [public-links.md](public-links.md) | A project's dates and milestones, or a page, shown to anyone with a link |
| [guests.md](guests.md) | People of another company in a project: how they come in, what they may open, how it ends, and what holds it |
| [checklists.md](checklists.md) | Checklists, their records, sign-offs and PDFs |
| [pages.md](pages.md) | Pages, the editor, comments, versions |
| [canvas.md](canvas.md) | Canvases |
| [electrical.md](electrical.md) | Electrical design on a canvas |
| [collaboration.md](collaboration.md) | Several people in one page or canvas, and the server behind it |
| [live-updates.md](live-updates.md) | How open pages learn of a change |
| [files.md](files.md) | Attachments, their check, limits and removal |
| [search.md](search.md) | Search by words and by meaning |
| [notifications.md](notifications.md) | The bell, email, the digest, comments by email |
| [automation-events.md](automation-events.md) | Automation rules |
| [api.md](api.md) | The public API |
| [webhooks.md](webhooks.md) | Signed deliveries to your own address |
| [imports.md](imports.md) | CSV, Jira and Linear |
| [chat.md](chat.md) | Slack |
| [calendar-sync.md](calendar-sync.md) | Google and Outlook calendars |

What must be true before every customer may have the module, with its proof and its state, is the [launch checklist](launch-checklist.md).

An agent of your own that works on items is in [Handing work items to an agent of your own](../pm-external-agents.md). How to turn a part of the module on, and what it needs, is in [deployment.md](../deployment.md), "The Islestone module's switches" and the sections after it. Agents that run here, plans, status reports and the module's passages in the knowledge store have no guide of their own: the module map's notes "6.2" to "7.8" describe them.

### Short forms in the guides

- `GET /pm/projects` is a route under `/api/t/<slug>`; `/pm/projects` as a page is under `/t/<slug>`.
- "Settings → Webhooks" is a page of the module's own section in Admin, under `/admin/pm/`.
- Owner, Admin, Member, Viewer and Guest are roles in the module. Who holds one without being given it is decision 817: an inflect Owner is Owner, an Admin is Admin, an Editor is Member, a Reader or an Auditor is Viewer, and everybody else has none. A Guest is somebody of another company, invited to single projects ([guests.md](guests.md)).
- `409 ITEM_CHECKED_OUT` is the status of an answer and the code in it.

## Decision records

| Record | Here |
|---|---|
| [0001 Code provenance and licences](adr/0001-code-provenance-and-licences.md) | Its third decision holds: tldraw 3.15.6, watermark visible |
| [0002 Work item model](adr/0002-work-item-model.md) | Holds |
| [0003 Assignee and delegate](adr/0003-assignee-and-delegate.md) | Its rules hold, on this product's agents |
| [0004 Authentication path](adr/0004-authentication-path.md) | Replaced by this product's sign-in |
| [0005 Data sync strategy](adr/0005-data-sync-strategy.md) | Holds |
| [0006 Vocabulary](adr/0006-vocabulary.md) | Binds the module; amended at its end |
| [0007 Third-party licence exceptions](adr/0007-third-party-licence-exceptions.md) | Changed by decision 829; the facts hold |
| [0008 Search over encrypted fields](adr/0008-search-over-encrypted-fields.md) | Holds, on this product's database image |
| [0009 Review steps](adr/0009-review-steps.md) | Holds |
| [0010 Scheduling and working calendars](adr/0010-scheduling-and-working-calendars.md) | Holds |
| [0011 External calendar sync](adr/0011-external-calendar-sync.md) | Holds; the connection is the Platform's (decisions 825 and 856) |
| [0012 Time tracking](adr/0012-time-tracking.md) | Holds |
| [0013 Workload and capacity](adr/0013-workload-and-capacity.md) | Holds |
| [0014 Analytics and forecasting](adr/0014-analytics-and-forecasting.md) | Holds |
| [0015 Documents and collaboration](adr/0015-documents-and-collaboration.md) | Holds |
| [0016 Canvas](adr/0016-canvas.md) | Holds, but for the block on tldraw's request |
| [0017 Files and attachments](adr/0017-files-and-attachments.md) | Changed by decision 826: one store, one scanner |
| [0018 Checklists](adr/0018-checklists.md) | Holds |
| [0019 Automation rules](adr/0019-automation-rules.md) | Holds; decision 811 |
| [0020 Public API and keys](adr/0020-public-api-and-keys.md) | Changed by decisions 823 and 824 |
| [0021 Importers](adr/0021-importers.md) | Holds |
| [0022 Chat and email](adr/0022-chat-and-email.md) | Holds |

A record's text is history and is not edited, apart from what its head says was left out. A decision that changes one goes into the module map with a number of its own, and the record's head names it. The vocabulary is the exception: a new word of the module gets its row in [0006](adr/0006-vocabulary.md), "Words added since", before its first model or label.

## How to read a citation

Many comments in the module's code, and the records themselves, cite Islestone's documents by the names they had there. They were not rewritten. This is where each one leads:

| In a comment or a record | Read |
|---|---|
| "ADR 0009", in a file under a `pm` path, a `pm-*.prisma` file or `docs/pm/` | `docs/pm/adr/0009-….md` |
| "ADR 0003" or "ADR 0004" anywhere else | [docs/adr/](../adr/): this product has records with the same numbers |
| "Islestone's docs/electrical.md", or docs/ and a name in the table of guides | the guide of that name here |
| "Islestone's" and a name in "What stayed behind" | the document beside it there |
| docs/porting/…, docs/research/…, docs/HANDOFF.md, docs/ROADMAP.md | Islestone's archive <!-- docs-accuracy-allow: names a document of Islestone's --> |
| "owner decision 612", a number below 798 | Islestone's own decisions. The record named beside it says what it decided. |
| "decision 798" and above | the [module map](../inflect-business/islestone-module.md) |
| "sub-phase 4.1b", "roadmap 5.2", "H4" | a step of Islestone's plan. It says when a thing was built, no more. <!-- docs-accuracy-allow: names a step of Islestone's plan --> |
| "A24", "P7", "F3", "6.3a", "8.6a" | a part of the module map |
| "inflect", "the parent", "inflect-compliance" | this repository |
| a path such as `src/lib/chat/…` | the same file with `pm` in its path: `src/lib/pm/chat/…` |

A commit named in a record is one of the repository it speaks of; Islestone's are in its archive.

## What stayed behind

Islestone was a whole product, so some of its documents described a platform that this one already has. They did not move:

| Islestone's document | Read instead |
|---|---|
| `deployment.md` | [docs/deployment.md](../deployment.md) |
| `encryption.md` | [docs/epic-b-encryption.md](../epic-b-encryption.md) |
| `rls-tenant-isolation.md` | [docs/rls-tenant-isolation.md](../rls-tenant-isolation.md) |
| `security-perimeter.md` | [docs/epic-c-security.md](../epic-c-security.md) |
| `rate-limiting.md` | [docs/rate-limiting.md](../rate-limiting.md) |
| `audit-trail.md` | [docs/immutable-audit-trail.md](../immutable-audit-trail.md) |
| `database-routing.md` | [docs/database-routing.md](../database-routing.md) |
| `observability.md` | [docs/observability.md](../observability.md) |
| `pagination.md` | [docs/pagination.md](../pagination.md) |
| `sub-processors.md` | [docs/sub-processors.md](../sub-processors.md) |
| `change-management-policy.md` | [docs/change-management-policy.md](../change-management-policy.md) |
| `app-shell.md` | [docs/design-system.md](../design-system.md); the module's pages stand in this product's shell |
| `accessibility.md` | [docs/frontend-assurance-model.md](../frontend-assurance-model.md) and [docs/mobile-audit.md](../mobile-audit.md) |
| `jobs.md` | The module's jobs are listed in `src/lib/modules/pm/manifest.ts` and run on this product's queue; each guide names its own |
| `performance.md` | The module map's notes F3 and A41, on the plan checks (`tests/pm-perf/`) and the nightly latency run with its budgets (`scripts/pm-perf/`) |

Islestone's working log, its plan, its porting maps, its implementation notes and its research notes stay in its archive. They describe how that product was built, by whom and on what machines, and nothing here depends on them.
