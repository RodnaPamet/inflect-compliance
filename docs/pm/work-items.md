# Work items

What a work item is, how it changes, and the parts around it: teams and projects, order and relations, cycles, milestones, templates, repeats, fields, questions, reviews, estimates and the calendar view. The rules are recorded in [ADR 0002](adr/0002-work-item-model.md), and for reviews in [ADR 0009](adr/0009-review-steps.md). The words are [ADR 0006](adr/0006-vocabulary.md)'s.

Files, pages, search, notifications, intake, time and the timeline have guides of their own; [README.md](README.md) lists them.

## The model

`prisma/schema/pm-work.prisma`, all in the Postgres schema `pm`, with row-level security.

- **A team** owns a workflow: its states, each in a category (Backlog, Unstarted, Started, Done, Cancelled). It keeps one default state and at least one live Done and one live Cancelled state.
- **A project** belongs to one team for life. Its key prefix (`WEB`) is never used again by another, and an old prefix keeps working after a change.
- **A work item** belongs to one project. Its key is the prefix and a number without gaps (`WEB-12`); a key left behind by a move still opens it. Its title is plain text; its description is encrypted. A sub-item is a work item with a parent, at most five levels deep.
- **Types and labels** are the workspace's; a label may be one team's.
- **Assignee** is one accountable person, never an agent. **Waiting on** names the person whose answer is needed, beside the assignee, or (8.4h) the [firm](guests.md#firms), where the next step is somebody's there and nobody here knows whose. It is one field: naming the one ends the other, and closing the item or opening a review round ends either. A firm is written `firm:<id>` wherever one value stands for both: a filter, a lane, a picker. **Watchers** hear of changes. An agent acts on an item as its delegate ([ADR 0003](adr/0003-assignee-and-delegate.md), [docs/pm-external-agents.md](../pm-external-agents.md)).
- **Relations**: blocks, relates to and duplicates. A circle of blocks is refused. A duplicate moves to its team's cancelled state.

## Who may

`pm_work_items`: `view`, `create`, `edit`, `assign`, `comment`, `delete`; `pm_projects`: `view`, `create`, `edit`, `archive`; settings `pm_admin.manage`. Owners, Admins and Members work on items, Viewers read, a Guest reads nothing. Every live project is visible to every role but the Guest, unless it is [private](#private-projects). An archived project's items can be read and not changed (409 `PROJECT_ARCHIVED`). What a page offers is asked on the server and never decided by a role in the browser.

## Private projects

A project can be private (`Project.isPrivate`, `ProjectMember`; 8.4b): then only its people and the module's Owners see it.

- **One question, asked in one place.** `src/app-layer/policies/pm/project-visibility.ts` answers what a caller sees, what a group of people see and what everybody sees; only `ProjectAccessRepository.accessOf` reads the two tables for it. An API key sees no private project unless its limit names one, within what the person behind it sees. What a role may do is a separate question, which stays the role's.
- **What everybody reads is told of no private project**: a rule or a webhook of the whole workspace does not hear it, a status report counts its items and does not name them, a link to it has no preview in Slack. An item moved out of it is told of without saying where from.
- **What names it elsewhere** says less to whoever does not see it. A saved filter reads as naming a project that is not there, and keeps the project when it is saved again (`domain/pm/unseen-projects.ts`). A time entry says when, how long and whether it is billed. The workload counts its hours as "Other projects".
- **A person who is not in it** but is assigned, asked, watching or was told before sees nothing of it, and nothing more is sent to them.
- **The Platform's own pages** ask the module which projects a reader may not see, through a declared hook (`src/lib/modules/pm/record-scopes.ts`), and never read its tables. A proposal of an agent is in the queue, in its counts and open to a decision only for whoever sees the project of its item, now: it moves when the item does. A run is shown only to whoever sees the project its item was in when the run started, whole or not at all, and whatever such a run proposed is hidden with it. They ask in one place, `src/app-layer/usecases/module-record-visibility.ts`; while nothing is private they add nothing to a query.
- **An agent's run** reads every open project, and of the private ones the one it was started about, also for an Owner. Its agent remembers nothing from a run about a private project, and none of that run's text leaves for Microsoft Agent 365.
- **A plan an agent proposes** says "A work item you cannot see, or one that is gone." for an item it relied on that its reader may not see. A drafted answer does the same.
- **The audit log** is read by people who are not in the project, exported and streamed. So a new entry about a private project, or about anything in one, names keys and ids, and `[private]` where a name would stand (`src/app-layer/usecases/pm/audit-words.ts`; `tests/guards/pm-audit-words.test.ts` finds a write that does not ask). An entry written while the project was open keeps its names: an entry is never changed.
- `tests/integration/pm-project-canary.test.ts` asks every read of the module and those pages of the Platform, as each of them, about a project whose every record says one word.

### Who sees it, and how that changes

The page `/pm/projects/<key>/people` ("Who can see this") says whether the project is open or private and lists its people. The routes' keys only let somebody ask; the use case then asks who may change it.

| Route | Key | What it does |
|---|---|---|
| `GET /pm/projects/:projectId/access` | `pm_projects.view` | Open or private, its people, the Owners beside them, and whether the reader may change it |
| `POST /pm/projects/:projectId/access/preview` | `pm_projects.view` | What a change would end, counted and changing nothing |
| `PUT /pm/projects/:projectId/access` | `pm_projects.edit` | Make it private with its first people, or open it |
| `POST /pm/projects/:projectId/people`, `DELETE /pm/projects/:projectId/people/:userId` | `pm_projects.edit`, `pm_projects.view` | Put people in; take one out, or leave |

- **Who may.** A person who holds `pm_projects.manage_members` (Owner, Admin) and sees the project, so an Admin must be in a private one. Also whoever put themselves in, as a Member does who makes a project private while making it (`mayManageWhoSees`). Anybody may leave. Never an API key, an agent or a job.
- **One way in.** `src/app-layer/usecases/pm/project-access.ts` is the only writer of the flag and the list, with a project's making (`createProject`, `isPrivate` and `userIds`) and an import made afresh. The project's `PATCH`, the public API, templates, plans of an agent and rules have no field for it.
- **What it ends is said first**, by the function the act itself calls in its transaction (`endsOf`), so the numbers of the question and of the act come from one place. Names stand beside a number only for whoever reads those records elsewhere: the names of rules need `pm_automations.view`, those of webhooks `pm_integrations.manage`.
- **Limits.** 500 people in a project and 2,000 private projects in a workspace (`src/lib/pm/projects/access.ts`), counted under a lock and refused in words.
- **What a person held is taken off them** (`project-outsiders.ts`): as assignee, in who an item waits on, in person fields, as reviewer, as watcher, as the person an agent answers to, on checklist sections that wait for them, on page watches, report and intake settings. The functions are those of a member's removal. A closed item keeps the names of who did the work. A review without its last reviewer stays open and says so. The act marks the project (`Project.accessCleanupAskedAt`) and queues `pm-access-cleanup`, which goes 25 items a transaction, keeps no place of its own and can be run again from anywhere; every quarter of an hour it takes up the projects still marked. It leaves the mark of a change younger than three minutes, longer than any transaction of the module may live, so a write that was under way is found on the next round.
- **Whoever loses it** gets the `access` notice, which closes the pages they have open (see [live updates](live-updates.md)), and their bells about it are finished.
- **A move between two projects that different people see** is refused once with 409 `MOVE_CHANGES_WHO_SEES`: who loses the record, how many gain it and what is taken off whom. Sent again with `confirmWhoSees` it goes through, and takes those people off in its own transaction. Items, pages and intake requests ask the same three functions (`project-crossing.ts`). An old key leads whoever cannot see the new place to the 404 of a key that never was.
- **A person who does not see the project** cannot be assigned, asked, made a reviewer or mentioned in it. The answer is the one for a person without a role in the module, so it does not say that the project is private. `GET /pm/members?projectId=` answers whom to offer.
- **A template of a private project** is everybody's, so saving one asks once more (`TEMPLATE_OF_PRIVATE_PROJECT`, `confirmPrivate`). A project made from a template is never private by that.
- **Audit.** `PROJECT_MADE_PRIVATE`, `PROJECT_OPENED`, `PROJECT_PEOPLE_ADDED`, `PROJECT_PERSON_TAKEN_OUT` and `WORK_ITEM_PEOPLE_TAKEN_OFF` name ids and the key, never a name.

## Changing an item

- **Versions.** A change of what an item shows raises its `version`. Changing the title or the description needs `If-Match` (428 without); a stale one is a 409 `VERSION_CONFLICT` with the item as it is now.
- **Order** is a fractional key (`src/app-layer/domain/pm/fractional-index.ts`), one order a project. A drag writes one row and no new version. `pm-work-item-sortkey-rebalance` rewrites a project whose keys grew long.
- **A move to another project** takes the live sub-items along, each with a new number and its old key kept. States are mapped by category, and the old team's labels, the milestone and the cycle of another team are taken off. A move that changes who sees the item is [asked about first](#who-sees-it-and-how-that-changes).
- **Bulk acts** take at most 100 items: state, assignee, due date and delete.
- **Closing**: an item that is Done or Cancelled waits on nobody and has no open review.

### Writes that touch several items

Every write that changes more than one work item locks all of them first, in id order, in one statement, and only then reads the rows it plans from (decision 173). The type holds it: such a repository method takes a `LockedWorkItemIds`, which only the lock methods make (`src/app-layer/repositories/pm/work-item-locks.ts`).

- **The order across kinds** is fixed: the workspace's graph lock, then the projects' number sequences, then the items by id, and last the memberships of the people the write names. A member's removal keeps to it: it holds every row that names the person, then their membership, and clears the rows only then (`member-removal-hooks.ts`).
- **The queues** (decisions 174 and 254): creates and placements in one project, and changes of parents and relations in one workspace, wait their turn in the process before they open a transaction (`write-queue.ts`, `project-sequence-queue.ts`, `work-item-graph-queue.ts`), so that waiting holds no database connection. The queue is per process; the database's own locks stay the guarantee.

## Delete, restore and the purge

A delete takes an item and its live sub-items as one group; a restore brings back exactly that group, each row in its place. Deletes in the browser go through the undo toast.

A **project** is deleted in Settings → Projects (`pm_projects.archive`), its key prefix typed. Only its own `deletedAt` is written: its items and everything else it holds are hidden by the project's, so a restore brings back all of it as it was. `GET /pm/projects/deleted` lists what the reader may restore, a private project only to those who see it. After 30 days a project is neither listed nor restored, even before the purge has come, because the purge takes a large one in several transactions.

**A team** is deleted only when no project names it, a deleted one included; the refusal (409 `TEAM_HAS_PROJECTS`) names the first three it can show, counts the rest, and counts the private ones its reader may not see. A project keeps its team for life: every item holds the team's state and cycle by composite keys, and labels, rules, views and dashboards name them by id.

### The purge

`pm-work-item-purge` runs nightly and removes for good what was deleted more than 30 days ago: items in batches of 500, then projects with everything in them. **A project in which somebody recorded time leaves a tombstone** (decisions 281 and 305): its row with its name and its key prefix, no team and no items (and, when it is private, its people), so that recorded hours keep their project and the key is not used again. So does a private project that a proposal or a run of an agent still names, because who may see those is asked of it. Nothing but the time reads names a tombstone, and it cannot be restored.

## Rich text

A description, a comment and a template's description are item text (decisions 340 and 368 to 374): paragraphs, headings 1 to 3, lists, quotes, code blocks, dividers, the marks bold, italic, strike, code and link, and mentions of people. No tables, images or embeds; those are a page's.

- **Stored twice, together, both encrypted**: the document, and its plain text, which search reads.
- **The API** takes a document or a plain string (a blank line parts paragraphs; nothing is read as Markdown) and answers the document. A document with anything the set does not know is a 400 `RICH_TEXT_INVALID` that names the place, never the text.
- **Drawn** as elements, never as HTML. A key such as `WEB-12` links when it is shown; nothing is stored for it. Mentions are in [notifications.md](notifications.md).
- `src/lib/pm/item-text.ts` is the set, `src/lib/pm/item-text-sanitize.ts` the sanitiser.

## Views

`/pm/work-items`, a project's page, a cycle's and a milestone's share one component and one query, with four layouts: **List**, **Board**, **Timeline** ([scheduling.md](scheduling.md)) and **Calendar**.

- **Filters** live in the address; a **saved view** keeps filters, order, layout, lanes and columns, personal or shared (`pm_views`).
- **The board** has a column a state (or a category, across projects) and lanes by assignee, priority, type, label, project, cycle, milestone, waiting on or a field. A card moves by pointer, by keyboard, or by "Move to".
- **What a page asks for at one moment travels in one request** (`GET /pm/together`): the seven lists of My Work, a board's columns, the parts of an open item. Each read is still answered by its own route ([rate-limiting.md](../rate-limiting.md), "Several reads in one request").
- **My Work** is the module's home: to review, assigned to me, waiting on me, created by me, watching, due soon.
- A write shows at once and is rolled back with the server's reason when it is refused.

### The calendar view

`GET /pm/work-items/calendar` answers the items due in at most 62 days (400 `CALENDAR_RANGE`) and at most 2,000 of them (422 `CALENDAR_TOO_LARGE` with the count), with the cycles, milestones and project due dates around them. What the reader may not see is named, never left out silently. Dropping an item on another day opens the timeline's "Change dates", so there is one path that changes dates (decision 241). A person's own Google or Microsoft events can stand beside them ([calendar-sync.md](calendar-sync.md)).

## Fields

- **Custom fields** are a project's: eight types, at most 50 a project; archived, never deleted (`prisma/schema/pm-fields.prisma`). They can be columns, filters, orders and lanes on that project's page.
- **Field sets** say for a type whether a field is required, optional or hidden (`src/lib/pm/work-items/field-sets.ts`, read by the server and by every form). An open item must fill what is required (400 `FIELD_SET_UNMET`); a closed one is never refused for it.
- **Estimates**, below.

### Estimates

The unit is the team's: points, hours, or none (`Team.estimateUnit`; decisions 257 to 259). `PUT /pm/work-items/:id/estimate` sets or clears it; 409 `ESTIMATES_OFF` in a team that does not estimate. An item keeps both values, and only the current unit's is shown and counted, so changing the unit back brings the old values back. A cycle's burn-up can be read in that unit; items without an estimate are counted and named.

## Cycles

A team's fixed stretch of time (`Cycle`): one after the other, never overlapping, made one at a time or by the team's schedule. An item is in at most one, its own team's.

- **The rollover** (`pm-cycle-rollover`, nightly) closes a cycle that ended before today and moves its open items to the next cycle or out of cycles, as the schedule says.
- **The burn-up** is computed from the record of changes on each read ([analytics.md](analytics.md)).

## Milestones

A project's named points with an optional due date. Progress is counted from the items on each read; "late" is a past date with open items.

## Templates and repeats

- **An item template** is a project's; it fills a new item and its sub-items. What no longer fits is left out and named.
- **A project template** is the workspace's: custom fields, milestones, item templates and starter items, saved from a project, encrypted as a whole, without people.
- **A repeat** (`WorkItemRecurrence`) copies an item with a due date by day, week, month or year. `pm-work-item-recurrence` makes the copy as the repeat's owner. When the owner may no longer do that, the repeat goes on hold and says why. It does so too when the item was deleted, its project or its type is archived, or a copy would leave a required field empty. A person puts that right and resumes it.

## Questions

A type whose field set shows the answer is question-like; "Add the Question type" makes one. A person marks one comment as the answer (`PUT /pm/work-items/:id/answer`); an open item then moves to Done. The comment is locked until the answer is cleared, and clearing reopens nothing. An agent may draft an answer for a person to take; it never marks one.

## Reviews

Named people sign off on an item in ordered steps ([ADR 0009](adr/0009-review-steps.md); `prisma/schema/pm-reviews.prisma`). A step is for all or for any of its reviewers and opens when the one before it completes; one "Return" ends the round. An assignee never reviews their own item, and only a signed-in person responds. A type may name default steps and may hold Done until the review is finished (409 `REVIEW_INCOMPLETE`). While a round is open the item waits on its reviewers. These are not the Platform's evidence, policy or access reviews.

## Settings

Teams, workflows, types, labels, projects and project templates are under `/admin/pm/`, read with `pm_admin.view` and changed with the key of each act.

The tests are the `pm-work`, `pm-review`, `pm-cycles`, `pm-milestones`, `pm-repeats`, `pm-questions`, `pm-field-sets`, `pm-custom-fields`, `pm-estimates` and `pm-calendar` files in `tests/integration/`, `tests/rendered/pm-work-items-list.test.tsx` and its neighbours, and the guards `pm-review-close-paths`, `pm-review-done-paths` and `pm-today-clock-and-queue-seams`.
