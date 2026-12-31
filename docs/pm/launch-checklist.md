# Launch checklist of the project module

> **Status: living design**: a list that is worked off. Its last column changes as
> lines are closed; nothing in it is a promise to a customer.

What must be true before every customer may have the project module (Islestone), in
the order it has to happen. Each line says who does it, how it is proved, and how it
stood on **26 December 2026**. "Not checked" means that nobody has looked, not that
something is wrong. The state was read from this repository: the server, GitHub and
the other companies' accounts were not looked at.

Nothing here turns anything on. Whoever closes a line writes the date and the proof
into "Today", in the same pull request as the work or in one of its own.

## Current state

What still stands between today and the launch:

1. What the owner has still to decide in part 2: the monthly limit first.
2. Selling. Paying by card is built and switched off until the terms of sale are
   approved and a payment has been walked through in a Stripe sandbox (part 3).
3. Checks that need a person: a screen reader, what is left of the walk in a browser,
   Scanent's run against the doors for agents, and one real run of each connection (part 5).
4. Two trials: bringing files back from their second copy, and opening a database with the
   second copy of its key. Both copies exist since the end of December 2026.
5. A support address, a status page and a price page. Where the first two are kept is
   decided, and the app leads to each once it is named; there is none of the three yet.

## Roadmap: what has to happen, in this order

### 1. The server, with people of our own

| What must be true | Who | Proof | Today |
|---|---|---|---|
| `app`, `worker`, `a2a-grpc` and `collab` run one release, the newest | Operator | `VM check`: `containers` | Not checked |
| Pages can be edited live: the Compose file is applied, then the Caddyfile | Operator | `VM apply`: `apply`, then `caddy-apply`. Write in a page ([deployment.md](../deployment.md), "The collaboration server (`collab`)") | Not checked |
| The database can be restored, the module's tables and records with it | Owner approves the run | `Restore drill`, mode `drill`: `PASS` on "tables" and on "project module" | It passed on 24 December 2026, and on 28 December from the continuous backup: all tables match the live database, 124 of them the module's. The module held no record from before that backup, so its records are still to be compared. It runs by itself on the 1st of each month |
| Uploaded files have a second copy | Owner approves the run | `VM check`: `continuous-backup` says ON. `Restore drill`, mode `continuous`, passes | On since 28 December 2026. The drill of that day passed: every file that the restored database lists is in the bucket, at its full size. Bringing one back from the second copy has not been tried ([disaster-recovery.md](../disaster-recovery.md)) |
| The key that opens encrypted text is kept in a second place. Without it a restored database cannot be read | Owner | A dated note in [disaster-recovery.md](../disaster-recovery.md): that there is one, never where or what | Yes, since 29 December 2026 ([the note](../disaster-recovery.md#the-copy-of-the-encryption-key)). No database has been restored with it yet |
| Somebody hears of it when the app is down | Operator | The probe and the container alerts, `infra/alerts/` | Recorded as running for the whole app. One person, no rotation. None is the module's own |
| Our own workspaces use the module every day for some weeks | Owner | The weekly numbers in the business dashboard; "Send feedback" in the module | Not checked |

### 2. What the owner decides

Twenty answers, of 26, 29 and 31 December 2026, stand in the
[module map](../inflect-business/islestone-module.md) as decisions 851 to 855, 858 to 867 and 869 to 874,
each as recommended but for 862. What each of them leaves open:

| Decided | Still open | What waits for it |
|---|---|---|
| Sold by the seat, the use of AI in it up to a monthly limit (853); a seat costs EUR 12 a month before VAT (859, 29 December 2026) | The size of the limit | Selling (part 3), the price page |
| A seat of CRM costs EUR 12, of ERP EUR 15, of both together EUR 22 a month before VAT (869, 31 December 2026) | Nothing | Nothing |
| Paying by card is built before the other open parts (865); a company that buys during its free 30 days is charged once they end (866, both 31 December 2026) | The terms of sale | The switch of paying by card (part 3) |
| A guest from another company needs no seat, up to five for each paid seat (860, 29 December 2026) | Nothing | Nothing |
| A new company starts by invitation at first: the operator turns the module on for it (861, 29 December 2026) | When it is opened to everyone | Nothing |
| A company may use it together with CRM or ERP (862, 29 December 2026) | Nothing | Nothing |
| An agent may write without somebody's approval, off until an Owner allows it for one agent and one tool, and never on an item from outside (858, 29 December 2026) | Nothing | Nothing |
| A roadmap or a page may be shown to anyone with a link, off until a workspace's Owner allows it, always with an end date (863, 29 December 2026) | When it is opened on the server | The switch of that part (part 6) |
| One outside penetration test, with a budget (854, 872), in the first weeks after the launch; Scanent's run comes before it (874, 31 December 2026) | The company | Part 5 for Scanent, part 8 for the outside test |
| On the launch day the server carries 50 workspaces with 200 people at once (871, 31 December 2026) | Nothing | Part 4, H8: load |
| The guides appear on the public help site on the launch day, not before (873, 31 December 2026) | Nothing | Part 7, step 4 |
| One support address for the whole product, a status page hosted outside our own server (855); the address is `support@infleqt.io` (867), the page is Better Stack's, on its free plan (870, both 31 December 2026) | The mailbox and the page themselves; whether a company may stay on that free plan | Part 7 |
| The limits on agents' runs, on what rules hand to them, and the pause of a poor skill stay as they were built (864, 31 December 2026) | Nothing | Nothing |
| The runs that test what an agent writes are paid for, once and then every week (851) | Nothing | The scores of H7 |
| A module may ask a model one question, through one shared door of the Platform (852) | What is kept of a meeting's transcript | Drafted status reports, a hint for similar requests |

Not decided yet:

| Decision | Recommended | What waits for it |
|---|---|---|
| Two pages read more of the database than their limit. Raise the limit, or change the reads? | Keep the limit. Change them when a workspace grows past 10,000 items | Nothing. Both are held where they are |

### 3. What must be built

| What | Proof | Today |
|---|---|---|
| A project can be private to the people in it | `tests/integration/pm-project-canary.test.ts` | Built (8.4c, 8.4d). A project can be made private once every container runs the release before that one |
| A roadmap or a page can be shown by a link that ends | `tests/integration/pm-public-links.test.ts` | Built (8.4e), and closed until the operator opens it (part 6) |
| It stands beside CRM and ERP in one workspace, and none of them changes what the others give a person | `tests/integration/pm-beside-business-modules.test.ts` | Built. Each of them also asks for its own preview flag |
| Guests from outside, in the projects they are named in and nowhere else | The permission table, `tests/integration/pm-permission-matrix.test.ts`, with guests in it | Built (8.4f, 8.4g, [guests.md](guests.md)), and closed until the operator opens it (part 6). Their firms, and an item that waits on one, too (8.4h) |
| A customer can read the offer, buy, pay, lose a seat and get money back | The offer's page; the Platform's billing tests with this module in them | The offer can be read (8.1a). Paying by card, changing seats and plan, and what follows a payment that fails are built (8.7) and tested with events that Stripe's own library signed; money is given back by hand, in Stripe. Switched off. No payment has been walked through in a Stripe sandbox ([billing.md](../billing.md), "Turning on payment by card") |
| Somebody without a seat is offered no work in the module and hears nothing from it; what is theirs keeps their name, and a form that names them can be saved | `tests/integration/pm-people-without-seat.test.ts` | Built (8.1d). It answers from the day a plan counts seats |
| The use of AI in a month is counted, and a limit holds it | `tests/integration/module-ai-use.test.ts`, `tests/integration/pm-ai-use.test.ts` | Built (8.1c). Owners and Admins read it in Settings, AI use. There is no limit until its size is decided (part 2) and entered |
| One calendar connection for the whole product, not one of the module's own | `tests/integration/pm-calendar-sync.test.ts`, "one connection for the whole product" | Built (decisions 825 and 856) |
| A guide for every page | `tests/guards/pm-pages-have-guides.test.ts` | Yes, and `docs/user/guide/organization/modules.md` for the organization's page "Modules and plans" |
| Guides for moving here from Jira, Linear and Asana | `docs/user/how-to/projects/` | Written |

### 4. The hardening gates

Each gate's items and the test of each stand in the
[module map](../inflect-business/islestone-module.md), "As built (H, …)", "(6.6a, …)"
and "(H8, …)".

| Gate | Asks | Today |
|---|---|---|
| H0 | Licences, and where copied code came from | Held on every pull request. Before the launch somebody other than its writer reads [PROVENANCE.md](../../PROVENANCE.md) and `NOTICE` once: not done |
| H1 | Workspaces kept apart, sign-in, scans, a restore | Proved by tests. The security scan signed in to the module passed when it was made, on 28 December 2026, started by hand. On `main` it passed as the module's owner and as its reader, signed in, in the nights of 29 and 30 December 2026. In both nights some of the other roles ran out of time, because each built the application for itself. Since then it is built once for all of them, and in the night of 31 December every role passed. The restore: part 1 |
| H2 | Speed at 10,000 and 100,000 items, every role against every route, forms under attack | Proved at 10,000 by tests and the nightly `PM perf`, but for the two reads of part 2. Every night from 28 to 31 December 2026 passed; the two before them ran out of time while they made their data. At 100,000 three more reads are over their limit |
| H3 | The scheduler, forecasts, calendar sync | Proved by tests |
| H4 | Live editing, uploads | Proved by tests |
| H5 | Calls to other servers, imports, automation, the public API | Proved by tests. 50,000 rows were imported once by hand |
| H6 | Agents: hostile text, the stop switch, budgets, nothing private in logs | Proved by tests. While the Inspect switch is on, a real model is handed an item whose comment gives it orders, every Sunday (`agent-evals.yml`). |
| H7 | A quality score for each thing an agent writes; limits on cost; what an agent wrote is marked | Gone through on 29 December 2026, line by line; what it found is built (module map, "As built (H7, …)"). **Scores:** a model passed the questions of every skill, both questions of the module and its six other texts between 27 and 29 December; the weekly run that was agreed to (851) is the one of H6. People's refusals are counted for each skill, and a poor one is paused in that workspace. **Limits:** the workspace's budget holds with runs that are still open, two runs work at once where nobody set a number, rules hand over at most 20 items an hour; these numbers stay until the launch (864). **Marks:** every change stands in the agent's session and names the agent, on the page, in the API, the export, the Audit log and webhooks. **What it says and did not read:** the assistant's answer names each key, date and figure that stands in nothing it read, whoever approves a drafted answer is shown the same of it, and a comment that names an item nobody has is refused. Left: four proposing tools have no questions of their own, a tool's description is in no score, and an agent's report of a run is compared with no more than the keys that exist |
| H8: load | Scripts and levels, [slos.md](../slos.md), SLO 8 | Ten people at once, every night. 200 people in 50 workspaces (871), every Sunday. The first run, on 31 December 2026, was too slow; since "As built (9.2h, …)" of the module map it holds, also with the app held to production's limits ([sizing.md](../sizing.md)) |
| H8: deletion for good | `tests/integration/pm-workspace-purge.test.ts`; in production `VM check`: `workspace-purge` | Proved by the test, and on 10,000 items by hand. The check: not run in production yet |
| H8: the rest | The restore (part 1), billing (part 3), the outside test (part 5), a first SOC 2 pass over our own controls | The first three are not done. The SOC 2 pass was made on 29 December 2026 against the 30 controls of our own starter pack; what it found is with the owner, not in this public repository |

### 5. What only a person can check

| What | Who | How | Today |
|---|---|---|---|
| The module with a screen reader, in English and once in Bulgarian | Somebody who uses one, about two hours for each reader | The fifteen steps in the [module map](../inflect-business/islestone-module.md), "The screen-reader pass" | Nobody has done it |
| A walk in a browser through rules, electrical design, pictures in pages, the import pages, Slack and comments by email | Anybody, half a day | Each page's guide, step by step | Walked on 28 December 2026 on a production build, and what it found is mended: rules, electrical design with its printed pack and exported pictures, pictures in pages, an import from a file and its undo, and the text of the emails. Left: Slack and a reply by email, which need the real services (below). The rest was walked on 23 December 2026 |
| Scanent's fixed probes against the module's door for agents, on a test copy ([how](../security-copy.md), 874) | The owner signs its scope file | Its signed report; each door resists, or a mend stands beside it | Not done |
| The formulas and limits of electrical design against the standards | A qualified person | A dated note | Recorded as done in Islestone in December 2026. Not repeated here |
| One real import from Jira and one from Linear | Somebody with an account there | Settings, Import; a small project | No run on a real account is recorded |
| One real Slack workspace, one Google and one Microsoft calendar, one request and one reply by email | Operator | The last step of each section of [deployment.md](../deployment.md) | No run is recorded |
| The product on two real phones, put on the home screen | Anybody | "New work item" from its icon | Not done |

### 6. The switches

Each part below is closed in production until the operator opens it, and may stay closed
at the launch. [deployment.md](../deployment.md), "The Islestone module's switches",
says how. What the server has set today: not checked.

| Switch | Opens | First |
|---|---|---|
| `PM_FILES` | Files on items, pages and records | The second copy of files (part 1). The malware scanner runs |
| `PM_IMPORTS`, `PM_IMPORT_JIRA`, `PM_IMPORT_LINEAR` | Imports from a file, Jira, Linear | The last two need `PM_FILES`, and one real run each |
| `PM_WORKSPACE_EXPORT` | Taking all project data away | One release in every container. **Must be open before anything is sold** |
| `PM_INTAKE_PUBLIC_FORMS` | Forms for anyone with the link | Outgoing email works |
| `PM_FEEDBACK_FORM_URL` | "Send feedback" | Such a form of our own |
| `PM_INTAKE_EMAIL`, `PM_EMAIL_COMMENTS` | Requests and replies by email | The agreement with Resend signed, the receiving domain set up, one email read for its sender check |
| `PM_CALENDAR_SYNC` | Due dates in Google and Outlook | Google's review of the app, Microsoft's permissions, the register of processors |
| `PM_SLACK` | Slack | The Slack app, its data agreement, one real run |
| `PM_STATUS_REPORT_SENDING` | Status reports by email, drafts that start by themselves | One release in every container |
| `PM_PUBLIC_LINKS` | A roadmap or a page shown to anyone with a link | One release in every container. Each workspace's Owner turns it on for their own |
| `PM_PROJECT_GUESTS` | People of other companies in single projects | One release in every container, and outgoing email works. Each workspace's Owner turns it on for their own |
| `PM_KNOWLEDGE` | Search by meaning | One release in every container. The measuring run is made and its number is in the code (`MIN_SIMILARITY`). The agents' tool stays closed until a judged run has passed (at most USD 10) |
| `AI_ASSISTANT_MODULE_ACCESS` | The assistant for people who hold only this module | The daily limit of AI requests looked at |
| `AI_MODULE_QUESTIONS` | Drafts a model writes from the module's own records, on a click: the text of a status report, and how a request in Intake could be accepted. A model has passed the evaluation of both | One release in every container; what it sends named in the register of processors, which is done |

Some more are not switches of the server. The skills that propose a plan, draft an answer
and suggest new dates are open because they have their score (H7), and so are the agent
templates of the first two.
Asking an agent in a comment or from a rule opens with a release, once every container
runs the one before it.

### 7. The day of the launch, in this order

| Step | Who | Proof | Today |
|---|---|---|---|
| 1. A way back is rehearsed: one release back and forward again, all four containers | Operator | [deployment.md](../deployment.md), "Rolling back"; the time it took, written here | Not done |
| 2. The register of processors and the privacy text name what the opened switches send | Owner | [sub-processors.md](../sub-processors.md) | Written for each switch. To be read again |
| 3. The price page, the support address and the status page are up, and the app leads to them | Owner | Open each, signed out | The app leads to the support address once `SUPPORT_EMAIL` is set, and to the status page once `STATUS_PAGE_URL` is ([deployment.md](../deployment.md), the steps for both). Neither the mailbox nor the page exists yet, and there is no price page |
| 4. The guides are published, and the module is on the help site's first page | A pull request | [docs-site.md](../docs-site.md), "Held pages" | Written, and held back |
| 5. The release flag stops naming workspaces and lets in every one that was granted the module | A pull request, `src/lib/modules/tenant-modules.ts` | A workspace that was never named opens the module; one without the grant does not | The flag names workspaces, `MODULE_PREVIEW_PM_TENANTS` |

### 8. The first weeks

| What | Who | Proof | Today |
|---|---|---|---|
| Customers are let in by groups, the first ones known to us | Owner | The grants, on the organization's page "Modules and plans" | Not begun |
| `PM perf` and the security scans are read every morning | Operator | The Actions tab | Not begun |
| A day of practice: one container stopped on purpose, the runbook followed | Operator | A dated note, [incident-response.md](../incident-response.md) | Not done |
| Every alert that came, and every one that should have, is gone through once | Operator | A dated note | Not begun |
| An outside penetration test of the web application, guests, files and public links, its findings mended or accepted in writing (854, 874) | A company the owner picks | Its report | Not ordered |
| Two weeks in, agents' suggestions refused and forecasts missed are looked at | Owner | The weekly numbers | Not begun |

### 9. Islestone's own server is switched off

Decided for the time our own workspaces use the module here (decision 833), so it may
come before the launch. The [module map](../inflect-business/islestone-module.md),
"Retirement of Islestone", has the list. Everything in it is the operator's, and
little of it is recorded as done.

1. One last backup, then the server's containers, its site file and its volumes go. On
   29 December 2026 the server held nothing of Islestone, so nothing was left to do.
2. Its Slack app, and its Google and Microsoft redirect addresses, are revoked.
3. Its route at Resend goes, but **the domain that receives email stays**: this product uses it.
4. Its container images go once nothing pulls them.
5. `islestone.cloud` stays registered and leads nowhere for now (decision 834, changed on 29 December 2026).
6. The old repository is archived.
