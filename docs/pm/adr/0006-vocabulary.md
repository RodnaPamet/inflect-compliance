# 0006 — Vocabulary

> **Status: historical record, kept as a decision record of the PM module.**
>
> - **From:** Islestone, `docs/adr/0006-vocabulary.md` at commit `6c37e76` (2026-12-18). The text below is Islestone's, unchanged but for what is marked "Left out". [How to read these records](../README.md#how-to-read-a-citation).
> - **Here:** **Binds the module** (decision 815): files under a `pm` path, the `pm-*.prisma` schema files, the module's messages and `docs/pm/`. This repository's own rules bind everything else. It is amended: see "Amended in this repository" at the end. The status line below still says Proposed; decision 815 put it in force here.
> - **No longer applies:** the rows of sign-in, organizations, API keys and the agent engine describe Islestone's own Platform. Here those things are this repository's, under its names.

Status: Proposed — awaiting owner sign-off (2026-11-18 drafted). The role names, their order, the fallback role and the public sign-up switch were decided by the owner on 2026-11-18, the sync and collaboration words ADR 0005 added on 2026-11-19, and the planning words of sub-phase 2.5 (Milestone, Cycle schedule, Burn-up, Repeat, Transition) on 2026-11-20, the intake words of sub-phase 2.6 on 2026-11-20, the work-item field words of sub-phase 2.4b (Waiting on, Field set, Answer) on 2026-11-20, the review words of sub-phase 2.8 (Review step, Round, Reviewer, Signed off, Returned) on 2026-11-20, the scheduling words of sub-phase 3.1 (Working calendar, Holiday, Critical path, Float, the earliest and latest dates, Deadline, Change dates) on 2026-11-20, and the goal and roadmap words of sub-phase 3.2 (Health, Lead, Goal status, Initiative status, Progress, Ancestry; the Goal and Roadmap rows amended) and the calendar sync words of sub-phase 3.3 (Calendar connection, Synced event, Calendar sync settings) on 2026-11-21, and the time words of sub-phase 3.4 (Estimate, Estimate unit, Time entry, Timer, Time spent, Timesheet, Submit, approve, return, Billable, Billable rate, Time tracking settings, Time totals) on 2026-11-26, and the workload words of sub-phase 3.5 (Capacity, Time off, Time off type, Workload, Allocation, Over capacity, Free, Ways to rebalance, Workload settings) on 2026-11-27, and the analytics words of sub-phase 3.6 (Analytics, Throughput, Cycle time, Lead time, Age, Cumulative flow, Time waiting, Forecast, Likelihood, Dashboard, Widget) on 2026-11-27, and the page words of sub-phase 4.1 (Page tree, Page version, Page watcher, Item mention, Comment anchor, Resolved, Reply, Slash menu, Rich text, Toggle, Callout, Table of contents; the Mention, Comment, Link and Page content rows amended) on 2026-11-27, and the canvas words of sub-phase 4.2 (Shape, Sticky, Frame, Connector, Work item shape, On canvases, Auto-layout; the Canvas, Projection, Page version and Comment rows amended) and the electrical design words of sub-phase 4.6 (the Canvas kind and the "Electrical design" table; the Module, Phase, Terminal, Component and Panel bans narrowed to their own concepts) on 2026-12-03, and its utility-scale words (Medium voltage, Transformer, Ring main unit, Switchgear, Protection relay) on 2026-12-11 (decision 590), and the live words of sub-phase 4.3 (Change-notice stream, Presence, Presence room) on 2026-12-03, and the file words of sub-phase 4.4 (File, Attachment, Upload, Preview, File check, Allow this file, File limits, Usage) on 2026-12-03, and the checklist words of sub-phase 4.5 (Checklist, Checklist section, Check, Check result, Remark, Evidence, Checklist record, Sign-off, Opened from) on 2026-12-03 (decision 466; the run's word amended to Checklist record on 2026-12-10, decision 545); the other open questions await sign-off.

## Context

Islestone will hold dozens of domain concepts. Each one will reach a Prisma model, a Postgres table, row-level-security policies, route paths, permission keys, i18n keys, UI labels, API fields and audit rows. A word chosen in the first migration is expensive to change later. A concept with two names is worse: every reader has to learn that the names are the same thing, and every search has to try both.

This ADR fixes one name per concept before the first model is written (roadmap 1.3 creates the tenancy models, roadmap 2.1 the work-item models). ADRs 0002 and 0003 use these names.

How to read this ADR: a line marked **Verified** was read in the named file on 2026-11-18. A section marked **Decided** records an owner decision of 2026-11-18 or 2026-11-19, as it states. Everything else is a recommendation, and is not made until the owner signs.

### What happened in inflect-compliance

inflect-compliance is the parent product. Its task engine shows what a two-vocabulary state costs. Read at commit `5528464fc54a8681956f3b9ce23ca9c075f0420e`.

- **Verified.** The aggregate is the model `Task` (`prisma/schema/tasks.prisma` line 5). The file's own header calls it a "Generic work-item aggregate" (line 1).
- **Verified.** Its five enums were renamed from `WorkItem*` to `Task*` on 2026-08-12. Each still carries `@@map("WorkItem*")`, so the Postgres types keep the old names (`prisma/schema/enums.prisma` lines 409–503).
- **Verified.** The rename note gives the reasons (`docs/implementation-notes/2026-08-12-task-vocabulary-and-executing-tests.md` lines 13–42):
  - `Task` won on measured use: about 1,532 occurrences against about 155 for the enums.
  - Renaming the model would have changed every Prisma accessor and the physical table name that the RLS policies name.
  - The `@@map` pin is required because Prisma emits explicit enum casts. An `ALTER TYPE … RENAME` would make still-running old containers fail with SQLSTATE 42704 during a rolling deploy.
  - A test now guards the pin: `tests/integration/task-enum-db-mapping.test.ts`.
- **Verified.** A third name survives: `src/app-layer/repositories/IssueRepository.ts` lines 1–16 re-export `IssueRepository`, `IssueLinkRepository` and others as deprecated aliases of the `Task*` classes.
- **Verified.** The UI adds a fourth word and keeps the third. `messages/en.json` line 196 maps the entity key `ISSUE` to the label "tasks", the code's own word. Line 450 labels the tasks area "Plan" in the navigation, and line 449 labels a navigation entry "Issues".
- **Verified.** Prose kept the old words after the code moved. The `TaskKeySequence` comment still names `WorkItemRepository.create` (`prisma/schema/tasks.prisma` line 103). `src/app-layer/domain/task-status.ts` line 2 is headed "Work Item Status Constants" and line 91 names `setIssueStatus`.
- **Verified.** The same drift reached the agent queue. `AgentProposal.status` is typed `SuggestionItemStatus` (`prisma/schema/agentic.prisma` line 20), an enum shared with `RiskSuggestionItem` (`prisma/schema/enums.prisma` lines 868–885). A proposal's status is named for a suggestion.
- **Verified.** inflect-compliance calls an agent execution a `WorkflowRun` (`prisma/schema/agentic.prisma` line 396). In a project-management product, "workflow" means a team's set of states. Ported as is, that word would name two concepts.

The lesson Islestone takes: the cost was not any single name. It was letting a second name live beside the first, then paying for a rename under a rolling deploy.

## Decision

### Rules

1. **One word per concept.** The table below is the list. A new concept gets a row in this ADR, by amendment, before its first model or UI label exists.
2. **The model name is the code name.** Prisma models, enums, columns, TypeScript types, repository and usecase names, internal route segments and i18n keys use the table's model name. The customer-facing contract is the exception, listed in "Where code and UI differ": a route segment a customer can see (a page URL, a public API path), a permission key and an API key scope use the UI name, because they appear in the browser, in admin screens and in API documentation.
3. **Physical names equal Prisma names.** No `@@map` or `@map` renames a model, enum or column in Islestone's own schema. The table name in the RLS policies is the model name.
4. **Code and customer-facing text use the same word**, except for the closed list in "Where code and UI differ" below. Each exception is translated in one place only. Adding an exception is an amendment to this ADR.
5. **The "words not to use" are banned** for that concept: as model, enum, column, type or function names, as i18n keys, as UI labels, and in customer-facing documentation. In those places they may appear only:
   - as user data (a workspace may name a work item type "Story" or "Task");
   - inside an integration adapter, as the external system's own term, mapped to Islestone's term at that boundary (a Jira issue, a GitHub issue, a Linear issue, an Asana task, a Trello card, an MCP task, a SCIM group);
   - in prose that quotes another product.

   **Engineering prose** (ADRs, code comments, design notes) follows the table too, with two allowances. A word the table allows in prose stays allowed: "dependency" for a blocks relation. And a qualified term may be shortened once the document has defined it, where no other concept of that word is in play: ADR 0003 writes "session" for agent session and always says "sign-in session" for the other kind. A banned word is never used for the concept itself: an assignee is not the item's "owner", whatever the sentence.
6. **"Workflow" means a team's workflow states, and nothing else.** The agent engine never uses the word. inflect-compliance's `WorkflowRun` becomes `AgentRun` when its pattern is reused.
7. **Spelling is part of the vocabulary.** The spellings in the table are the spellings. In particular the state category is `CANCELLED`, with two Ls. inflect-compliance spells its status `CANCELED` (`prisma/schema/enums.prisma` line 458); a reused pattern takes Islestone's spelling.
8. **Ports translate on the way in.** Any pattern taken from inflect-compliance takes Islestone's names in the same change (`Task` → `WorkItem`, `RegisteredAgent` → `Agent`, `AgentProposal` → `Proposal`, `WorkflowRun` → `AgentRun`). `PROVENANCE.md` records each rename.

### The vocabulary

Rows for Phase 2 concepts are fixed by this ADR once signed. Rows for later phases reserve the word; the later phase designs the model's fields but does not choose a different word.

**Tenancy and people**

| Term | Meaning | Model name | UI label | Words NOT to use |
|---|---|---|---|---|
| Organization | A customer's company account. It holds one or more workspaces and the org-level admins. | `Organization`; members `OrgMembership` | Organization | Company, Account, Enterprise |
| Workspace | The tenant: the unit of isolation, billing and membership. Every tenant table carries its id. | `Tenant`, column `tenantId` (see "Workspace naming" below) | Workspace | Tenant (in UI text), Account, Site, Space, Instance |
| User | A person's global sign-in identity, independent of any workspace. | `User` | Shown by the person's name | Account (NextAuth's `Account` is a sign-in provider link), Profile |
| Member | A user's membership in one workspace, with one role. Agents are never members. | `TenantMembership` | Member | Seat (billing only), Employee, Collaborator, Teammate |
| Role | The permission set a membership carries (roadmap 1.4). One of Owner, Admin, Member, Viewer, Guest (see "Roles" below). | enum `Role`: `OWNER`, `ADMIN`, `MEMBER`, `VIEWER`, `GUEST` | Role; Owner, Admin, Member, Viewer, Guest | Access level, Permission level |
| Team | A group of members in a workspace. A team owns a workflow, cycles and estimates (its Estimate unit, decided 2026-11-26). Microsoft Teams is a product name, shown whole; a Slack "team" is Slack's word for a Slack workspace and stays in the Slack adapter (5.4a). | `Team` | Team | Squad, Department, Group (SCIM's word; stays in the SCIM adapter) |
| Sign-in session | A person's authenticated browser session. | `UserSession` | Session | Login. Never "session" alone in code, because of agent sessions |

**Work**

| Term | Meaning | Model name | UI label | Words NOT to use |
|---|---|---|---|---|
| Project | A body of work owned by one team, with its own key prefix and custom fields, and from roadmap 3.1 an optional due date (`Project.dueDate`, UI "Due date"; decided 2026-11-20, decision 188). | `Project` | Project | Space, Board, Repository, Folder |
| Work item | The single unit of tracked work. One table holds every kind (roadmap principle 3). | `WorkItem` | Work item ("item" where the screen already names work items) | Task, Issue, Ticket, Card, Story, Epic |
| Sub-item | A work item whose parent is another work item in the same project. | `WorkItem.parentId` | Sub-item | Subtask, Child issue, Checklist item |
| Work item type | A workspace-configured kind of work item, such as Bug or Feature. | `WorkItemType` | Type | Issue type, Kind (for a work item type), Tracker, Category |
| Key | The readable identifier, such as `ISL-123`: the project's prefix and the item's number. | `Project.keyPrefix` + `WorkItem.number`; counter `ProjectKeySequence` | Key | Ticket number, Issue number, Ref |
| Priority | A fixed scale: none, urgent, high, medium, low. | enum `WorkItemPriority` | Priority | Severity (a workspace can add it as a custom field), P0–P3 |
| Workflow | A team's ordered set of workflow states. | No model: the team's `WorkflowState` rows | Workflow | Process, Pipeline, Lifecycle |
| Workflow state | One named step in a team's workflow, such as "In review". | `WorkflowState`; field `WorkItem.stateId` | Status (see below) | Status (in code), Stage, Column, Lane, Phase (for a workflow state) |
| State category | One of five fixed groups every state belongs to. | enum `WorkflowStateCategory`: `BACKLOG`, `UNSTARTED`, `STARTED`, `DONE`, `CANCELLED` | Backlog, Unstarted, Started, Done, Cancelled | Terminal (for a state category), Resolved, Closed (as category names); the spelling CANCELED |
| Open, closed | Derived, not stored. Open means backlog, unstarted or started. Closed means done or cancelled. | No model | Open, Closed | Active (reserved for agent and agent-session states), Terminal (for a state category) |
| Relation | A typed link between two work items. | `WorkItemRelation`; enum `WorkItemRelationType`: `BLOCKS`, `RELATES`, `DUPLICATES` | Blocks, Blocked by, Related to, Duplicate of | Dependency (as a model or type name; in prose it means a blocks relation), Link |
| Link | A reference from a work item to something that is not a work item: a URL, pull request, commit, page or canvas. A page is linked as type `PAGE` and shown with its current title, or "No access" (decided 2026-11-27, decision 353; roadmap 4.1c). | `WorkItemLink` | Link | Relation, Reference, Attachment (an attachment is a file) |
| Label | A workspace-defined tag, optionally limited to one team. | `Label`; join `WorkItemLabel` | Label | Tag, Component (for a label), Category |
| Custom field | A typed field a project defines. Values are stored typed, not as JSON. | `CustomField`, `CustomFieldOption`, `CustomFieldValue` | Field | Property, Attribute, Column (a column displays a field in the list layout) |
| Comment | A person's message on a work item, or on a page from roadmap 4.1: exactly one parent, a page comment optionally anchored to a text range, with one level of replies and a resolved state; its body rich text (decided 2026-11-27, decisions 340, 355 and 356). | `Comment` (`workItemId` or `pageId`) | Comment | Note, Message, Reply (as a model) |
| Watcher | A member who is notified about an item's changes. | `WorkItemWatcher` | Watching, Watchers | Subscriber, Follower |
| Activity | The timeline on an item: comments, changes read from the audit trail, and agent activity, merged for display. | No model: a read model | Activity | History, Feed, Log, Event |
| Audit entry | One row of the hash-chained audit log. | `AuditLog` | Audit log | Activity, Event, History |
| Template | A reusable starting point for a project or a work item (roadmap 2.5). | `ProjectTemplate`, `WorkItemTemplate` | Template | Blueprint, Preset |
| Repeat | The rule on a work item that makes a new copy of it on a schedule (decided 2026-11-20). | `WorkItemRecurrence`; enum `RecurrenceFrequency` | Repeat; "Repeats weekly" | Recurring task, Recurring issue, Routine |
| Transition | One recorded change to a work item's state, cycle, milestone, project or deletion, and from roadmap 3.4 its estimate (decision 259), written by the database; read by the burn-up and by analytics (decided 2026-11-20). | `WorkItemTransition` | Not shown | History, Log, Event (each reserved: Activity, the audit log, automation), Snapshot |
| Estimate | How much work an item is, in its team's unit: whole points or a duration stored as minutes; only the team's current unit is shown, written and counted, and the other is kept (ADR 0012; decided 2026-11-26, decisions 255 and 257). | `WorkItem.estimatePoints`, `WorkItem.estimateMinutes` | Estimate; "5 points", "2h 30m" | Story points, Size, Effort, Weight, Complexity, T-shirt |
| Estimate unit | Whether a team estimates in points, in hours or not at all (ADR 0012; decided 2026-11-26, decision 257). | `Team.estimateUnit`; enum `EstimateUnit`: `POINTS`, `HOURS` (NULL: the team does not estimate) | "Estimates in": Points, Hours, Off | Estimate mode, Scale (alone) |
| Waiting on | Who must act next on a work item, apart from its assignee: an active member, and from roadmap 6.3 possibly the delegate's agent session. It never makes anyone or anything accountable (ADR 0003 §1 is unchanged: the assignee stays the one accountable person). Cleared when the item closes (decided 2026-11-20). | `WorkItem.waitingOnUserId`; since 8.4h a firm may be named in its place (`waitingOnFirmId`), at most one of the two | Waiting on; "Waiting on me" | Owner, Responsible, Assignee (for this field), Next owner, Blocked by (a relation's label), Awaiting (as this field's name: `AWAITING_INPUT` is an agent session state) |
| Field set | For one work item type, which fields are required, optional or hidden; enforced by the usecases and read by every form (decided 2026-11-20). | No model: the type's `WorkItemTypeField` rows; enum `FieldRequirement`: `REQUIRED`, `OPTIONAL`, `HIDDEN` | Fields; Required, Optional, Hidden | Field layout, Layout (a view's list, board, timeline or calendar), Form (an intake form), Property, Attribute |
| Answer | The one comment a person marks as a work item's answer; marking it moves an open item to a Done state (decided 2026-11-20). | `WorkItem.answerCommentId` | Answer; "Mark as answer" | Accepted answer (Accept is intake's verb), Solution, Resolution, Reply (as a model) |
| Review step | One ordered step of a work item's review: its reviewers (members, or recipient lists resolved when it opens), whether all or any one of them must sign off, and a due date in working days (ADR 0009; decided 2026-11-20). | `WorkItemReviewStep`; enums `ReviewStepMode` (`ALL`, `ANY`), `ReviewStepStatus`; the lists it names `WorkItemReviewStepList`; a type's defaults `WorkItemTypeReviewStep` and whom each names `WorkItemTypeReviewStepReviewer` (2.8c) | Review step; Review steps; "All must sign off", "Any one signs off" | Approval step, Approval workflow, Stage (for a review step), Gate (as this model), Review (alone: the proposal review page), Workflow (for a review step) |
| Round | One pass through an item's review steps. A Return ends it and a new round with the same steps follows; the ended round stays read-only, never rewritten (ADR 0009; decided 2026-11-20). | `WorkItemReviewRound`; enum `ReviewRoundStatus` | Round; "Round 2" | Revision (for a round), Iteration, Cycle (taken), Pass (for a round) |
| Reviewer | A person asked to respond to a review step: an active member who sees the project, never the item's assignee and never an agent (ADR 0009; decided 2026-11-20). | `WorkItemReviewer` (one row per person per step) | Reviewer; "To review" (My Work) | Approver, Signatory, Assignee (for this role) |
| Review outcome | A reviewer's response: Signed off or Returned, changeable until the step completes, then frozen (ADR 0009; decided 2026-11-20). | enum `ReviewOutcome`: `SIGNED_OFF`, `RETURNED`; the text `WorkItemReviewer.responseText` | Sign off, Return; Signed off, Returned | Approve (for a review outcome), Reject (for a review outcome), Accept (for a review outcome), Decline (for a review outcome), Pass (for a review outcome), Fail (for a review outcome) |

**Planning**

| Term | Meaning | Model name | UI label | Words NOT to use |
|---|---|---|---|---|
| Cycle | A time-boxed period of one team that scopes work items. | `Cycle` | Cycle | Sprint, Iteration, Timebox |
| Cycle schedule | A team's rule for making cycles: their length, the first start date, how many upcoming cycles to keep and where unfinished items go when one ends (decided 2026-11-20). | `CycleSchedule` | Cycle schedule | Sprint plan, Sprint calendar |
| Burn-up | A cycle's chart of its scope and its completed items, day by day, read from transitions (decided 2026-11-20). | No model: a read model | Burn-up | Burndown, Velocity chart |
| Milestone | A named group of work items in one project with a due date (`Milestone.dueDate`, UI "Due date": "Target" is banned for goals; decided 2026-11-20). | `Milestone` | Milestone | Module (for a milestone), Release, Version, Phase (for a milestone), Epic |
| Goal | An outcome the workspace wants, with a due date and a health set by a person (amended 2026-11-21, decision 224; roadmap 3.2). Goals nest at most three levels; an initiative serves one, and a work item may also name one directly (decision 211). | `Goal` | Goal | Objective, OKR, Key result, Target |
| Initiative | A set of projects that together serve a goal. | `Initiative` | Initiative | Program, Portfolio, Theme, Epic |
| Roadmap | The timeline page over projects and initiatives, and the sidebar section that holds the Goals, Initiatives and Roadmap pages (amended 2026-11-21, decision 222; roadmap 3.2). | No model: a page | Roadmap | Portfolio, Plan |
| Health | A person's judgement of how a goal or an initiative is going; never derived, and independent of its status (decided 2026-11-21, decisions 205 and 214; roadmap 3.2). | enum `Health`: `ON_TRACK`, `AT_RISK`, `OFF_TRACK`, `COMPLETED`; `Goal.health`, `Initiative.health` (none: not set) | Health; On track, At risk, Off track, Completed; "No health set" | Status (the lifecycle's word), RAG, Red, Amber, Green, Traffic light, Confidence |
| Lead | The one member a goal or an initiative answers to, Viewers included; never accountable for a work item (ADR 0003 §1 unchanged; decided 2026-11-21, decision 209). | `Goal.leadUserId`, `Initiative.leadUserId` | Lead | Owner (banned for an accountable person), Responsible (banned for an accountable person), Sponsor, Champion, Driver |
| Goal status | A goal's lifecycle (decided 2026-11-21, decision 208). | enum `GoalStatus`: `PLANNED`, `STARTED`, `COMPLETED`, `CANCELLED` | Planned, Started, Completed, Cancelled | Active (reserved for agent and agent-session states), Achieved, Missed, Done (a state category's word) |
| Initiative status | An initiative's lifecycle, with the goal's values (decided 2026-11-21, decision 208). | enum `InitiativeStatus`: `PLANNED`, `STARTED`, `COMPLETED`, `CANCELLED` | Planned, Started, Completed, Cancelled | Active (reserved for agent and agent-session states), Live (as a status), Running (as a status), Done (a state category's word) |
| Progress | How much of a milestone's, an initiative's or a goal's work is done, derived from its items on every read, never stored (decided 2026-11-21, decision 212). | No model: `{ scope, done, started }` | Progress; "12 of 40 done"; "No items" | Completion (as a model), Burn-down, Velocity, Score |
| Ancestry | A work item's chain of parents, project, initiative and goals, and its direct goal's chain, read in one query (decided 2026-11-21, decisions 211 and 220). | No model: the read model `WorkItemAncestry` | Shown as a breadcrumb ("Goal › Initiative › Project › …"; "Also serves: …") | Lineage, Hierarchy (as a model), Path (alone), Tree (as a model) |
| Working calendar | The working weekdays, holidays and time zone the schedule and review steps count working days on: one per workspace, and optionally one per team that replaces it for the team's items (ADR 0010; decided 2026-11-20, roadmap 3.1). | `WorkingCalendar` | Working calendar | Calendar (alone: the `CALENDAR` layout and 3.3's sync), Schedule (a cycle schedule's word), Work week, Business calendar |
| Holiday | A date a working calendar does not count as a working day, entered by hand (ADR 0010; decided 2026-11-20). | `WorkingCalendarHoliday` | Holiday | Time off (a person's: its own row, sub-phase 3.5), Leave, Day off, Exception (for a holiday) |
| Critical path | The open and started items with the least float in a timeline's scope, and the blocks relations between them that leave no gap; computed on every read, never stored (ADR 0010; decided 2026-11-20). | No model: a read model | Critical path; "Critical" | Longest path (in UI text) |
| Float | How many working days an item can slip without moving the finish or missing a deadline; negative when late (ADR 0010; decided 2026-11-20). | No model: `totalFloat`, `freeFloat` in the schedule's result | Float; "3 days of float"; "Late by 2 days" when negative | Slack (5.4's chat product), Buffer, Margin |
| Earliest and latest dates | The earliest and latest days an item can start and finish given its dependencies, today and its deadlines; computed, never stored (ADR 0010; decided 2026-11-20). | No model: `earliestStart`, `earliestFinish`, `latestStart`, `latestFinish` in the schedule's result | Earliest start, Earliest finish, Latest start, Latest finish | Early start, Early finish, Late start, Late finish |
| Deadline | A date an item must finish by for the schedule: its milestone's due date and its project's due date (ADR 0010; decided 2026-11-20, decision 188). | No model: read from `Milestone.dueDate` and `Project.dueDate` | Due date (the field); "Misses its milestone's due date", "Misses the project's due date" | Target date, End date (for a project's due date) |
| Change dates | The confirmation a timeline drag or a schedule-table edit opens before a person's own date change is sent, with "Also move the N items it pushes later" (ADR 0010; decided 2026-11-20, decisions 194 and 201). | No model: a dialog; the pushed items' change `POST /work-items/bulk/dates` | Change dates; "Also move the N items it pushes later" | Proposal (agents' word), Suggestion, Plan change |

**Time** (roadmap 3.4; ADR 0012; decided 2026-11-26, decisions 255 and 256)

| Term | Meaning | Model name | UI label | Words NOT to use |
|---|---|---|---|---|
| Time entry | A person's own statement of minutes spent on one work item on one date, billable or not, recorded by hand or with the timer; never written by an agent, an API key or a job. | `TimeEntry`; enum `TimeEntrySource`: `MANUAL`, `TIMER` | Time entry; "Add time" | Worklog, Time log, Timecard, Punch |
| Timer | A person's one time entry still being timed, kept on the server; it counts at most 12 hours. | No model: the person's `TimeEntry` whose `minutes` is NULL | "Start timer", "Stop timer", "Timer on" | Stopwatch, Running (as a status) |
| Time spent | The sum of a work item's or a person's time entries. | No model | Time spent | Logged time, Actuals, Burned |
| Timesheet | One person's Monday-to-Sunday week of time entries, submitted for approval when the workspace requires it; no row means not submitted. | `Timesheet`; enum `TimesheetStatus`: `SUBMITTED`, `APPROVED`, `RETURNED`, `WITHDRAWN` | Timesheet; My time (the person's week); Submitted, Approved, Returned | Timecard, Time report, Draft (a proposal's word) |
| Submit, approve, return | The acts on a timesheet: the person submits or takes back their week; a holder of `time.approve` other than that person approves it, returns it with an explanation or reopens an approved one. | No model: the timesheet's status and `decidedByUserId`, `returnExplanation` | Submit, Take back, Approve, Return, Reopen | Sign off (a review's), Send for approval, Accept, Decline |
| Billable | Whether a time entry's minutes carry an amount; a project's default for its new entries. | `TimeEntry.billable`, `Project.timeBillableByDefault` | Billable, Non-billable | Chargeable, Invoiceable |
| Billable rate | An hourly amount in the workspace's currency at the workspace, project or member level, from an effective date; the project's, else the member's, else the workspace's applies. | `BillableRate`; enum `BillableRateLevel`: `WORKSPACE`, `PROJECT`, `MEMBER` | Rate; "Hourly rate"; "No rate" | Price, Fee, Tariff, Cost rate (a cost is another number), Billing rate |
| Time tracking settings | A workspace's approval switch, who is notified of submitted weeks, and its currency. | `TenantTimeSettings` | Settings → Time tracking | Billing settings (roadmap 8.1's) |
| Time totals | The page and read that sum time entries by project, person, item or week, with the export. | No model: a page | Time totals | Timesheet report, Analytics (roadmap 3.6's) |

**Workload** (roadmap 3.5; ADR 0013; decided 2026-11-27, decisions 282, 283, 286, 287 and 303)

| Term | Meaning | Model name | UI label | Words NOT to use |
|---|---|---|---|---|
| Capacity | The hours a member can work in a week: the workspace's default, or their own from a Monday, shared over the working weekdays of their working calendar. | `MemberCapacity`; `TenantWorkloadSettings.defaultWeeklyMinutes` | Capacity; "40h a week" | Availability (a booking word), Bandwidth, FTE, Allowance (an agent budget's ban), Quota, Utilisation (as a model) |
| Time off | One person's hours off, or the whole day off, on one date; it lowers their capacity and shapes no schedule. | `TimeOff` (one row per person and date) | Time off; "Add time off" | Leave, Day off, Absence, PTO, Out of office, Holiday (a calendar's day for everyone) |
| Time off type | Why a date is time off, seen only by the person and holders of `workload.manage`; stored encrypted, because Sick is health data (decision 287). | `TimeOff.type`, an encrypted code: `VACATION`, `SICK`, `OTHER` (never a Postgres enum; decision 303) | Type; Vacation, Sick, Other | Reason, Leave type, Absence reason, Illness (for Sick), Holiday (for Vacation: a calendar's day for everyone) |
| Workload | The page of people by weeks: each person's allocation against their capacity. | No model: a page and its read | Workload | Resource view, Resource planning, Load (alone), Heat map, Utilisation report (Report is banned) |
| Allocation | The hours of a person's counted work placed in a week, computed on every read. | No model | Allocated; "34h allocated" | Booked, Demand, Scheduled hours (Schedule is taken), Planned hours (as a noun) |
| Over capacity | A week whose allocation exceeds its capacity; reported, never enforced. | No model | Over capacity; "Over by 6h" | Overbooked, Overloaded, Overallocated (in UI), Overtime (a pay word) |
| Free | Capacity less allocation, when positive. | No model | "14h free" | Slack (5.4's), Spare, Buffer, Margin |
| Ways to rebalance | Options computed in code for an over-capacity week, each opening an existing confirmation; never a proposal. | No model | "Ways to rebalance"; "Assign to Ana", "Move dates" | Suggestion (a proposal's ban), Proposal (agents'), Recommendation, Auto-level, Levelling (roadmap 7.5's automatic kind) |
| Workload settings | A workspace's default weekly capacity. | `TenantWorkloadSettings` | Settings → Workload | Resource settings, Capacity planning settings |

**Analytics** (roadmap 3.6; ADR 0014; decided 2026-11-27, decision 309)

| Term | Meaning | Model name | UI label | Words NOT to use |
|---|---|---|---|---|
| Analytics | The area of measures computed from the transition record, and its forecasts. | No model: the area and its reads | Analytics (the sidebar entry) | Insights, Reports (View's ban), Stats, Metrics (as the area's name) |
| Throughput | How many items were completed per day or week. | No model | Throughput; "12 done a week" | Velocity (Burn-up's and Progress's ban), Output, Productivity |
| Cycle time | An item's elapsed working time from its first start to its completion; always written whole, never "Cycle" alone. | No model | Cycle time | Duration (alone), Resolution time, Turnaround, Time to resolve |
| Lead time | An item's elapsed working time from its creation to its completion; always written whole, never "Lead" alone. | No model | Lead time | Lead (alone: a goal's or initiative's person), Time to market, Age (an open item's) |
| Age | An open, started item's elapsed working time since it first started. | No model | Age; "Started 6 days ago" | Staleness, WIP age (in UI), Idle time |
| Cumulative flow | The items in scope per state category (or one team's workflow states) at the end of each day. | No model | Cumulative flow | CFD (in UI), Stage chart (Stage is banned), Pipeline (banned) |
| Time waiting | Elapsed working time an item named a person or a firm in Waiting on, or a reviewer had not responded to an open step. A firm's time is that of the items that named the firm itself, never of those that named one of its people. | No model | Time waiting; "Waited on Ana 3.5 days" | Idle time, Blocked time (Blocked is a relation's label), Wait (as a model), Response time |
| Forecast | The distribution of completion dates for a scope's open items, computed by code from its history's throughput and never stored. | No model: the result of `forecastCompletion` | Forecast; "85% likely by 17 Mar" | Prediction, Projection (a stored derivative's word), Estimate (an item's size), ETA, Target date (Goal's ban) |
| Likelihood | The share of a forecast's trials finished by a date: the 50, 85 and 95 percent dates, and the chance by a due date. | `p50`, `p85`, `p95` in the result | "50% likely", "85% likely", "95% likely"; "62% chance by its due date" | Confidence (Health's ban), Certainty, Probability band |
| Dashboard | A page of widgets, personal or shared. | `Dashboard`; enum `DashboardVisibility`: `PERSONAL`, `SHARED` | Dashboard | Home (My Work's), Board (a layout), Report (View's ban), Portal |
| Widget | One chart or figure on a dashboard, with its scope. | `DashboardWidget`; enum `DashboardWidgetType` | Widget; "Add widget" | Card (a work item's ban), Tile, Gadget, Panel (for a widget) |

**Views, intake and inbox**

| Term | Meaning | Model name | UI label | Words NOT to use |
|---|---|---|---|---|
| Layout | How rows render: list, board, timeline or calendar. | enum `ViewLayout` | List, Board, Timeline, Calendar | Kanban, Gantt (the timeline layout's chart), Mode |
| View | A saved scope, filters, grouping, sorting, layout and visible columns. Personal or shared. | `SavedView` | View | Filter (a filter is one part of a view), Perspective, Report |
| Calendar connection | One member's link from one workspace to their own Google or Microsoft calendar, made through the sign-in apps outside the sign-in flow (ADR 0011; decided 2026-11-21, decisions 236 and 243; roadmap 3.3). | `CalendarConnection`; enums `CalendarProvider`, `CalendarConnectionState` | "Connect Google Calendar", "Connect Outlook Calendar"; Calendar sync (the settings section) | Integration (5.x's connections), Account (a sign-in provider link), Subscription (as a model), Calendar (alone: the `CALENDAR` layout's word) |
| Synced event | Islestone's record of one event it created in a member's Islestone calendar, for one work item or one milestone (ADR 0011; decided 2026-11-21, decisions 227 and 243). | `CalendarSyncedEvent`; enums `CalendarSyncedEventKind`, `CalendarSyncedEventState` | Not shown as a noun ("Shown in your calendar") | Event (alone: reserved for automation), Copy, Mirror, Mapping (in UI) |
| Calendar sync settings | A workspace's switch for calendar sync and its Microsoft directory's admin consent (ADR 0011; decided 2026-11-21, decisions 234, 237 and 243). | `TenantCalendarSettings` | Settings → Calendar sync; "Allow members to sync their calendars"; "Authorise Microsoft 365" | Integration settings, Consent (alone, as a model) |
| Intake | The stage before the backlog. Requests from forms, email and integrations wait there for triage. | No model: a stage | Intake | Inbox (reserved for notifications), Triage (as a noun for the stage; "triage" is the verb), Queue |
| Intake request | One entry in intake. A person accepts it (it becomes a work item), declines it, merges it into a duplicate or snoozes it. | `IntakeRequest` | Request | Ticket, Issue, Submission, Suggestion |
| Intake form | A form that creates intake requests in one project: for signed-in people, or, from roadmap 2.6b, anyone with its link (decided 2026-11-20). | `IntakeForm`; enum `IntakeFormAccess` | Form | Survey, Questionnaire, Submission form |
| Form field | One input of an intake form; it may fill one of the project's custom fields when the request is accepted (decided 2026-11-20). | No model: an entry in `IntakeForm.definitionJson` | Form field | Question (2.4b's work item type), Field (alone: a custom field's label), Property, Attribute |
| Requester | The person an intake request came from, a member or not (decided 2026-11-20). | `IntakeRequest.requesterUserId` (later `requesterName`, `requesterEmail`) | Requester; "From" | Reporter, Submitter, Customer |
| Intake channel | How a request arrived: an internal form, a public form or email (decided 2026-11-20). | enum `IntakeChannel`: `INTERNAL_FORM`, `PUBLIC_FORM`, `EMAIL` | Form, Public form, Email | Origin (as a model or enum) |
| Decline reason | Why a person declined a request: not planned, out of scope, spam or other (decided 2026-11-20). | enum `IntakeDeclineReason` | Reason | Rejection reason, Close reason |
| Notify list | The members a project's new intake requests notify (decided 2026-11-20). | `IntakeNotifyMember` | Notify list | Watchers (an item's watchers), Subscribers, Triagers |
| Intake email address | A project's address for requests by email, a random token at the intake domain (decided 2026-11-20; roadmap 2.6c). | `ProjectIntake.emailToken` | Intake email address | Inbox address |
| Follow-up | A later email from the requester on a pending request (decided 2026-11-20; roadmap 2.6c). | `IntakeFollowUp` | Follow-up | Reply (as a model), Message |
| Blocked sender | An email address, kept only as its lookup hash, whose requests a workspace or project drops (decided 2026-11-20; roadmap 2.6b and 2.6c). | `IntakeBlockedSender` | Blocked senders | Blacklist, Banned sender |
| Comment by email | A comment a member posts by replying to an email about a work item: their own address, a verified sender, only while they may still comment (decided 2026-12-17, decisions 714 to 717; roadmap 5.4d). The address it is sent to is the member's comment address for the item. | `EmailCommentAddress`, `InboundCommentEmail`; enum `InboundCommentEmailStatus` | "Reply to this email to comment"; "Comments on items you watch" (the preference) | Reply (as a model: the Comment row's ban), Message, Thread |
| Notification | A record that something needs a member's attention. | `Notification` | Shown in the Inbox | Alert, Message |
| Inbox | A member's list of notifications. A notification the member has finished with is marked **Done** (`Notification.archivedAt`), shown under the Inbox's Done tab (decided 2026-11-20; roadmap 2.7c). | No model: a view over `Notification`; `Notification.archivedAt` | Inbox; Done, "Mark as done" | Intake, Feed, Dismiss, Clear (as an Inbox action) |
| Notification preference | A member's choice, per notification type, of in-app on or off and email off, immediate or daily; the workspace's mute is the ceiling (decided 2026-11-20; roadmap 2.7c). | `NotificationPreference`; enum `EmailDelivery`: `OFF`, `IMMEDIATE`, `DAILY` | Notification preferences | Subscription (as a model), Setting (alone: `TenantNotificationSettings` is the workspace's), Alert rule |
| Digest | One email gathering a member's notifications and due items since the last one (decided 2026-11-20; roadmap 2.7c). | No model; `EmailNotificationType.NOTIFICATION_DIGEST` | Daily digest | Summary (as a model), Report (a view word), Newsletter |
| Mention | A person named in a comment, description or page with `@`; recorded per source and person, and the only thing that renders as a chip or notifies (decided 2026-11-20; roadmap 2.7d). Since decision 340 (2026-11-27; roadmap 4.1g) a mention node in rich text, no longer a `<@userId>` token; in a page a `Mention` row has a page parent (decision 354). | `Mention` | Mention; "Mentioned you" | Tag (a label's word), Ping, Callout (a block, 4.1) |
| Recipient list | A named set of members, in a workspace or one project, that a person adds to an item's watchers in one step and that later features name as recipients; each member's preferences and project visibility are re-checked at send time (decided 2026-11-20; roadmap 2.7e, the roadmap's "distribution group"). | `RecipientList`; members `RecipientListMember` | Recipient list | Group (SCIM's word), Team (taken), List (alone: a layout), Notify list (intake's), Distribution group, Audience (as a model), Mailing list |
| Search vector | The stored full-text search vector of one work item's description or one comment: its stemmed words in plain text, by ADR 0008 (decided 2026-11-20; roadmap 2.7f). | `SearchVector` (`lexemes`) | Not shown | Search document (Document is a page's word), Search token (no tokens are stored: ADR 0008 D1), Index (alone, as a model) |
| My Work | A member's page of items assigned, created, watched and due soon. | No model | My Work | Home, Dashboard (3.6's: a page of analytics widgets) |

**Documents and canvas**

| Term | Meaning | Model name | UI label | Words NOT to use |
|---|---|---|---|---|
| Page | A rich-text document in a project or workspace tree. | `Page` | Page | Doc, Document, Wiki, Note, Article |
| Canvas | A page whose body is a freeform drawing surface whose shapes can link to work items (decided 2026-12-03, decisions 375 and 376; roadmap 4.2): a page kind, not a table of its own; the reserved `Canvas`, `CanvasNode`, `CanvasEdge` and `CanvasSnapshot` models are never built. | `Page.kind`, enum `PageKind`: `TEXT`, `CANVAS`; its body `PageContent` | Canvas; "New canvas" | Whiteboard (for a canvas as such: since decision 401 it names the generic canvas kind), Board, Process map, Diagram |
| Shape | One drawn thing on a canvas (decided 2026-12-03, decision 375). | Records in the canvas state; tldraw's `shape` inside the adapter | Shape | Node (as a UI word), Element, Object |
| Sticky | A coloured square of short text on a canvas (decided 2026-12-03, decision 375). | Shape kind `STICKY` (tldraw's `note` inside the adapter) | Sticky | Note, Post-it (a trademark), Card (a work item's ban) |
| Frame | A titled area of a canvas that holds shapes (decided 2026-12-03, decision 375). | Shape kind `FRAME` | Frame | Group (SCIM's word), Container, Section (a list's), Lane (a board's) |
| Connector | A line or arrow from one shape to another, attached at both ends; drawing only, never a relation by itself (decided 2026-12-03, decisions 375 and 394). | Shape kind `CONNECTOR` (tldraw's `arrow` inside the adapter) | Connector | Flow (Cumulative flow's; Workflow is team states), Edge (as a UI word), Relation (a work item's), Link (a reference), Dependency (a BLOCKS relation's) |
| Work item shape | A work item shown on a canvas by its id alone (decided 2026-12-03, decisions 375 and 392). | Shape kind `WORK_ITEM` (prop `workItemId`) | The item's key and title; "Add work item"; "Create work items" | Card (a work item's ban), Ticket, Task |
| On canvases | The canvases that show a work item, read from the item-mention projection (decided 2026-12-03, decisions 375 and 392). | No model: `PageItemMention` | "Mentioned in pages and canvases" on the item | Backlink (as a model), Reference (the Link row's ban) |
| Auto-layout | Rearranging the selected shapes and connectors by their connections (decided 2026-12-03, decisions 375 and 381). | No model | "Tidy up" (left to right, top to bottom) | Layout (alone: a list's layout toggle), Arrange (as a noun) |
| Page content | A page's stored collaborative state (ADR 0005, section 6.4). The source of truth for the page body. | `PageContent` (confirmed by decision 338, 2026-11-27) | Not shown as a noun | Document state, Body (as a model), Blob |
| Projection | Data derived from collaborative content on store: plain text, the content JSON, mentioned items (ADR 0005, sections 6.4 and 6.5; sanitised HTML is rendered at use, never stored, decision 345). Read-only to everything but the collaboration server. | Columns or tables named for what they hold, such as `PageContent.plainText` | Not shown | Cache, Copy, Snapshot (a version), Index (except a search index) |
| Page tree | The pages of one project, or of the workspace, nested under parents and ordered by hand (decided 2026-11-27, decisions 338 and 341; roadmap 4.1a). | No model: `Page.parentId`, `Page.projectId`, `Page.sortKey` | Pages; "Workspace pages" | Folder, Space, Wiki, Hierarchy (as a model), Outline (as a model) |
| Page version | A stored copy of a page's content at a moment, automatic or saved with a name, viewable, comparable and restorable (decided 2026-11-27, decisions 338 and 348; roadmap 4.1e). | `PageVersion`; enum `PageVersionOrigin`: `AUTOMATIC`, `SAVED`, `BEFORE_RESTORE` | Versions; "Save version"; "Restore this version"; "Compare" | History (Activity's and the audit log's), Revision (a round's), Snapshot (a version, a canvas's included), Backup (as a model: MFA backup codes keep the word), Checkpoint, Draft (a proposal's) |
| Page watcher | A member notified of comments and mentions on a page (decided 2026-11-27, decisions 338 and 364). | `PageWatcher` | Watching | Subscriber, Follower |
| Item mention | A work item named in a page by its id: an inline chip or a block embed; recorded per page for "Mentioned in pages" on the item (decided 2026-11-27, decisions 338 and 353). | `PageItemMention` (the projection); content nodes `workItemMention`, `workItemEmbed` | The chip; "Embed work item"; "Mentioned in pages" | Reference (the Link row's ban), Backlink (as a model), Transclusion |
| Comment anchor | The text range a page comment is on, as two Yjs relative positions (decided 2026-11-27, decisions 338 and 355). | `Comment.anchorFrom`, `Comment.anchorTo` | "Comment on selection" | Annotation, Highlight (as a model), Note |
| Resolved | A page comment's conversation marked finished; it can be reopened (decided 2026-11-27, decisions 338 and 355). | `Comment.resolvedAt`, `Comment.resolvedByUserId` | Resolve; Resolved; Reopen | Close (a work item's word), Done (the Inbox's), Archive |
| Reply | A comment answering a page comment, one level only (decided 2026-11-27, decisions 338 and 355). | `Comment.parentCommentId` | Reply | Thread, Discussion, Response (a review step's word) |
| Slash menu | The `/` menu of blocks and actions inside the editor (decided 2026-11-27, decision 338). | No model | "Insert"; typed as `/` | Command palette (the shell's), Quick actions |
| Rich text | The stored form of a work item's description and of a comment: a document of the editor's item-text nodes, as ProseMirror JSON, with a plain-text projection beside it (decided 2026-11-27, decision 340; roadmap 4.1g). | Columns `WorkItem.descriptionJson`, `Comment.bodyJson`, `WorkItemTemplate.descriptionJson`; projections `WorkItem.description`, `Comment.body`, `WorkItemTemplate.description` | Not shown as a noun; the editor's toolbar | Markdown (an export format, never stored), HTML (rendered, never stored), Document (a page's ban), Body (as a model), Formatted text |
| Toggle | A page block whose content folds under a summary line (decided 2026-11-27, decision 351). | Content nodes `details`, `detailsSummary`, `detailsContent` (Tiptap's names, inside the adapter) | Toggle; "Insert toggle" | Accordion (the shared UI's component), Collapsible, Spoiler, Expand |
| Callout | A highlighted page block with a tone: information, success, warning or danger (decided 2026-11-27, decision 351). | Content node `callout`, attribute `tone` | Callout | Banner, Alert, Notice (as a block), Admonition |
| Table of contents | A page block listing the page's headings, computed when shown and never stored as text (decided 2026-11-27, decision 351). | Content node `tableOfContents` | Table of contents | Outline (as a model), Index (as a model), Summary (as a model) |

**Files** (decided 2026-12-03, decision 448; roadmap 4.4; ADR 0017)

| Term | Meaning | Model name | UI label | Words NOT to use |
|---|---|---|---|---|
| File | The bytes a person uploaded and their record: name, detected type, byte count, hash and check (decided 2026-12-03, decision 448). | `StoredFile` | File | Blob, Evidence (4.5's) |
| Attachment | A file placed on a work item, a comment, a page or an intake request; listed under it, or embedded in a page or canvas (decided 2026-12-03, decisions 448 and 457). | `Attachment` | Attachment; "Attach files" | Reference |
| Upload | Sending a file, and an upload in flight with its reserved bytes (decided 2026-12-03, decision 448). | `FileUpload` | Upload; "Uploading…" | Reservation (in UI text) |
| Preview | An image or a PDF shown in the product; a thumbnail is its small image (decided 2026-12-03, decisions 458 to 461). | No model: `StoredFile.thumbnailKey`, `previewKey` | Preview | Render (in UI text) |
| File check | The malware check of a file's bytes: Checking, Available, Quarantined, Could not be checked (decided 2026-12-03, decisions 448, 450 and 463). | Enum `FileCheck` (`PENDING`, `CLEAN`, `QUARANTINED`, `UNCHECKED`), `StoredFile.checkedAt` | "Checking for malware…", Available, Quarantined, Could not be checked | Verdict, Infected (in UI text), Skipped (for a file the scanner could not read) |
| Allow this file | An Owner lifting a quarantine or a "could not be checked" hold, with a reason (decided 2026-12-03, decisions 462 and 463). | `StoredFile.allowedAt`, `allowedByUserId`, `allowReason` | "Allow this file" | Release (a milestone's), Whitelist |
| File limits | A workspace's per-file and total ceilings, at or below the deployment's (decided 2026-12-03, decision 453). | `TenantFileSettings` | Settings → Files, "File limits" | Quota, Storage plan |
| Usage | The bytes a workspace stores (decided 2026-12-03, decision 453). | `TenantFileUsage.byteCount` | "Storage used" | Quota |

**Checklists** (roadmap 4.5; ADR 0018; decided 2026-12-03, decision 466; the run's word amended 2026-12-10, decision 545)

| Term | Meaning | Model name | UI label | Words NOT to use |
|---|---|---|---|---|
| Checklist | A definition: ordered sections of ordered checks, of the workspace or one project, saved in versions that never change (decided 2026-12-03, decision 466). | `Checklist`; its versions `ChecklistVersion` | Checklist; "New checklist" | Template (2.5's), Inspection, Checklist template, Form (intake's) |
| Checklist section | An ordered group of checks in a checklist version, which may need a sign-off; it keeps its key from version to version (decided 2026-12-03, decision 466). | `ChecklistSection` | Section | Phase, Stage, Group (SCIM's), Part |
| Check | One thing to verify in a checklist: a title, optional guidance, and whether it needs evidence, allows Not applicable, or needs a work item on Fail; it keeps its key from version to version (decided 2026-12-03, decision 466). Not 4.4's "File check", the malware check. | `ChecklistCheck` | Check | Checklist item (a sub-item's ban), Line, Item, Question (2.4b's), Checkpoint |
| Check result | The result recorded for one check in one checklist record: Pass, Fail or Not applicable (decided 2026-12-03, decision 466). | `CheckResult`; enum `CheckResultValue`: `PASSED`, `FAILED`, `NOT_APPLICABLE` | Pass, Fail, Not applicable | Verdict, Score, Outcome (a review's), Answer (2.4b's) |
| Remark | Optional text on a check result or a cancelled checklist record, and from 4.6b on an equipment library entry: plain text, encrypted, never searched (decided 2026-12-03, decision 466; the entry's by decision 567, 2026-12-11). | `CheckResult.remark`, `ChecklistRecord.cancelReason`, `ElectricalEquipment.remark` | Remark | Note (Comment's and Page's ban), Comment (a comment is on an item or a page), Message |
| Evidence | Files attached to a check result, 4.4 attachments whose parent is the check result; a check may require it (decided 2026-12-03, decision 466). | `Attachment` (`checkResultId`); `ChecklistCheck.evidenceRequired` | Evidence; "Add evidence", "Evidence required" | Proof, Photo (alone: evidence may be any file) |
| Checklist record | One run of a checklist version against a project, or one work item in it: its results and sign-offs, and once completed a read-only record with its PDF; a Started one may be moved to a newer version of its checklist by a person (decisions 466 and 468, 2026-12-03; the word by decision 545, 2026-12-10, which amends decision 466's). Shown as "Record" only where the checklist is already named: the Checklists page's Records tab, a table's Record column. | `ChecklistRecord`; enum `ChecklistRecordStatus`: `STARTED`, `COMPLETED`, `CANCELLED` | Checklist record; Record; Started, Completed, Cancelled; "Start a checklist record"; "Move to version N" | Walkthrough, Checklist run, Run (an agent run's), Execution (automation's), Inspection, Report (a view's ban), Submission, Tour |
| Sign-off | A named person's act that closes a section of a checklist record so the sections after it open; not a review step (decisions 466 and 470, 2026-12-03). | `ChecklistSection.signOffRequired`; `ChecklistSignOff` | Sign-off; "Sign off section 2"; "Waiting for sign-off by …" | Approval (proposals' and timesheets'), Signature, Hold point, Attestation, Approver, Signatory |
| Opened from | The work item a failed check opened or named, as the item shows it (decided 2026-12-03, decision 466). | `CheckResult.workItemId` | "Opened from checklist record …" | Origin (as a model), Link (a link is from an item to something else) |

**Sync and collaboration** (ADR 0005). **Decided. Owner decision, 2026-11-19** (ADR 0005, open question 11); the owner chose "Accept all". It confirms these three rows and the "Page content" and "Projection" rows above. `PageContent` stays a working model name. The Change-notice stream, Presence and Presence room rows were added by owner decision 421, 2026-12-03 ("Live words of sub-phase 4.3" below).

| Term | Meaning | Model name | UI label | Words NOT to use |
|---|---|---|---|---|
| Change notice | A content-free message that a record changed: kind, id and version, never field values (ADR 0005, section 4). | TypeScript type `ChangeNotice`; no table | Not shown | Event (reserved for automation), Notification (reserved for the Inbox), Message |
| Collaboration server | The separate Node process that holds live pages and canvases (ADR 0005, section 6.1). | No model | Not shown | Realtime server, Socket server, Sync engine (a sync engine is ADR 0005's deferred option) |
| Collaboration token | The signed, short-lived credential the app mints for one connection to one document (ADR 0005, section 6.2). | No table; a signed value | Not shown | Ticket (banned for work items and intake requests, and refused as an identifier by the recommended ESLint rule), Session, Pass |
| Change-notice stream | One tab's open Server-Sent Events connection to its workspace's change notices, filtered by the server for the person (decided 2026-12-03, decision 421; ADR 0005, section 4; roadmap 4.3). | No table; type `ChangeNoticeStream`; route `/change-notices` | Not shown | Feed (Activity's ban), Socket, Channel (the Redis channel's word), Subscription (billing's word) |
| Presence | Who has an item, a page or a canvas open now, and whether they are viewing, editing the description or writing a comment; held in memory, never stored, audited or exported (decided 2026-12-03, decisions 421 and 433 to 436; ADR 0005, section 5). | No model; `presence` in identifiers | Here now (a row of avatars; on hover "Viewing", "Editing the description" or "Writing a comment") | Viewers (a role's holders), Online, Active (reserved for agent and agent-session states), Live (as a status), Watching (a watcher's word), Visitors |
| Presence room | An item's content-free document on the collaboration server, carrying presence only, never loaded or stored (decided 2026-12-03, decisions 421 and 434; ADR 0005, section 5, R1). | No table; document name `<tenantId>/item/<itemId>` | Not shown | Channel (the Redis channel's word), Session (the sign-in session's and the agent session's word) |

**Agents and automation**

| Term | Meaning | Model name | UI label | Words NOT to use |
|---|---|---|---|---|
| Agent | A non-human actor that can be delegated work. It has one accountable human owner. It is not a user and not a member. | `Agent` | Agent | Bot, AI, Assistant, Copilot, App user |
| Agent owner | The one member accountable for an agent. | `Agent.ownerUserId` | Agent owner | Owner (unqualified: OWNER is a role), Creator, Maintainer |
| Assignee | The one person accountable for a work item. | `WorkItem.assigneeId` | Assignee | Owner, Responsible, Assigned agent |
| Delegate | The at most one agent doing the work on an item for its assignee. | `WorkItem.delegateAgentId` | Delegate | Assignee (for an agent), Co-assignee, Helper, Worker |
| Agent session | One engagement of one agent, usually on one work item, from invocation to an end state. | `AgentSession` | Agent session | Session (unqualified), Conversation, Thread, Job, Run |
| Agent activity | One append-only entry in an agent session: prompt, thought, action, elicitation, response or error. | `AgentActivity` | Shown in the item's Activity, marked as the agent's | Comment, Event, Message, Log line |
| Checkout | An agent's exclusive hold on a work item while its session is live. | No model: the live `AgentSession` row | "Checked out by" the agent | Lock, Claim, Reservation |
| Agent run | One bounded execution of Islestone's agent engine: its model calls and tool calls. External agents have sessions but no runs. | `AgentRun`; steps `AgentRunStep` | Run | Workflow run, Job, Task, Execution (reserved for automation) |
| Proposal | A change an agent or the assistant asks a person to approve. Approval runs the real usecase as that person. | `Proposal` | Proposal | Suggestion, Draft, Change request, Pending change |
| Approve, edit, reject | The decisions a person makes on a proposal. | enum `ProposalStatus` (designed in ADR 0003) | Approve, Edit and approve, Reject | Accept, Commit, Apply, Decline |
| Assistant | The in-product chat surface. It answers as the signed-in person and turns suggestions into proposals. It is not an agent. | No model of its own | Assistant | Agent, Copilot, Chatbot, AI |
| Skill | A versioned package of instructions an agent mounts, gated by an evaluation record. | `Skill`, `SkillVersion` | Skill | Prompt, Playbook, Recipe, Plugin, Template |
| Policy card | The versioned limits an agent runs under: tools, data scope, autonomy, action counts, approval rung. | `AgentPolicyCard`, `AgentPolicyCardVersion` | Policy card | Guardrails, Rules, Permissions |
| Budget | A spending limit with a hard stop, per agent or per project, per month. | `AgentBudget` | Budget | Quota, Credit, Allowance |
| Cap | A limit inside one run: steps, tool calls, proposals, tokens, wall clock. | Engine constants, narrowed by the policy card | Limit | Budget (a budget spans runs) |
| Kill switch | A stop that refuses every further model and tool call, for one agent, one workspace or the platform. | `AgentKillSwitch`, `PlatformAgentKillSwitch` | Kill switch | Pause, Disable, Suspend (SUSPENDED is an agent status) |
| Automation rule | One trigger, its conditions and one action, run when an automation event occurs (decision 612). | `AutomationRule`; runs `AutomationExecution` | Rule; the area is "Automations" | Workflow, Recipe, Zap, Bot, Flow |
| Rule status | Whether a rule runs: Draft (saved, never run), On, Off or Archived; a rule On may be On hold, set by the engine (decisions 615 and 623). | enum `AutomationRuleStatus`: `DRAFT`, `ENABLED`, `DISABLED`, `ARCHIVED`; `AutomationRule.heldAt`, enum `AutomationRuleHold` | Draft, On, Off, Archived; On hold | Paused, Active (an agent's), Enabled (in UI text) |
| Trigger | The automation event a rule waits for, with a filter over the event's own fields. | `AutomationRule.triggerEvent`, `triggerFilterJson` | Trigger | Hook, Listener, Watch (a watcher's) |
| Condition | A test of the work item's current fields, in the list's filter grammar, that must hold for the action to run (decision 619). | `AutomationRule.conditionJson` | Conditions | Guard, Criteria (as a model) |
| Action | The one change a rule makes: Notify, Create work item, Set field, Assign, Add comment (5.1a); Call webhook and Add review step (5.1d). | enum `AutomationActionType`; `AutomationRule.actionConfigJson` | Action | Step (a review step's), Effect, Operation |
| Next rule, Otherwise rule | The rule run after this one succeeds, or after its conditions fail (decision 612). | `AutomationRule.nextRuleId`, `elseRuleId` | Next rule; Otherwise rule | Chain, Sub-flow, Branch |
| Execution | One attempt of one rule for one event, kept 90 days (decision 628); its status Pending, Running, Succeeded, Failed, Skipped, Cancelled or Timed out, with a failure code. | `AutomationExecution`; enum `AutomationExecutionStatus` | Execution; the Execution log | Run (an agent run's), Job (the queue's), History (Activity's) |
| Runs as | What an execution acts as: always "Automation", the workspace's system user with its action's keys alone (decision 617). | `actorType` `AUTOMATION`; `RequestContext.automation` | Runs as Automation; "Automation: <rule name>" in the Activity | Bot user, Service account, Impersonate |
| Timeout | How long an execution may run before the watchdog marks it Timed out. | `AutomationRule.timeoutMinutes` | Timeout | SLA, Deadline (a milestone's) |
| Execution limit | The executions a workspace and a rule may start in an hour; past one, Skipped "Limit reached" (decision 622). | `TenantAutomationSettings`, `TenantAutomationUsage` | Execution limit; "Limit reached" | Budget (an agent's), Quota, Throttle (intake's) |
| Flow view | The Rules tab's second view, drawing each rule as a card and its Next and Otherwise rules as arrows (decisions 612 and 670); a way of showing rules, never a name for a rule. | No model; `AutomationFlowBuilder` | "Flow" (the List / Flow toggle); "Rules as a flow" | A flow (for a rule), Canvas (a page's), Diagram |
| API key | A secret a program calls the public API with, acting for the member who made it, narrowed by its scopes and projects (decisions 645 to 649). | `TenantApiKey`, `TenantApiKeyProject`; enum `ApiKeyRevokedReason`: `BY_PERSON`, `BY_ADMIN`, `MEMBER_REMOVED`, `REPLACED` | API key; "No expiry" | Token (for an API key), PAT, Personal access token, Access key, Secret key (for an API key) |
| Scope | One of the closed list of what an API key may do, each mapped to fixed permission keys, written in the UI word in code too (`workspace:read`, decision 647). | `TenantApiKey.scopes`; `API_KEY_SCOPES` | Scope | Permission (for a scope), Grant (for a scope), Right |
| Replace key | A new secret for an API key with the same name, scopes and projects, the old one working 24 hours more (decision 649). | `TenantApiKey.replacesKeyId`; revoked reason `REPLACED` | "Replace key" | Rotate (for a key), Roll (for a key), Regenerate, Refresh (for a key) |
| Webhook | A URL the workspace sends a signed `POST` to when one of its chosen events happens; the workspace's or one project's, made by a holder of `integrations.manage` (decision 653; 5.2c). | `Webhook`; enum `WebhookStatus`: `ENABLED`, `DISABLED` (UI On, Off) | Webhook; On, Off | Hook, Subscription (as a model), Endpoint (for a webhook), Callback (for a webhook), Listener (for a webhook) |
| Delivery | One event's send to one webhook, with its attempts; Waiting, Sending, Delivered, Failed, Cancelled (`SUCCEEDED` in code) (decision 656; 5.2c). | `WebhookDelivery`, `WebhookDeliveryAttempt`; enums `WebhookDeliveryStatus`, `WebhookDeliveryCause`, `WebhookDeliveryFailure` | Delivery; Attempt | Message (for a delivery), Ping, Retry (for an attempt), Notification (for a delivery) |
| Delivery log | A webhook's deliveries and their attempts of the last 30 days, the response never kept (decision 657; 5.2c). | `WebhookDelivery` read per webhook; job `webhook-delivery-purge` | "Delivery log" | Event log (for a delivery log), Webhook history, Audit (for a delivery log) |
| Send again | A new delivery of a delivery's stored body with the same `webhook-id`, signed now; one at a time or every failed one in a window (decision 658; 5.2c). | cause `SENT_AGAIN`; `WebhookDelivery.sentAgainFromId`, `sentAgainByUserId` | "Send again", "Send again every failed delivery…" | Replay, Resend, Retry (for a person's act), Redeliver |
| Signing secret | The `whsec_` secret a webhook's deliveries are signed with, shown once (decision 655; 5.2c). | `Webhook.signingSecretEncrypted` | "Signing secret" | Token (for a signing secret), Key (for a signing secret), Password (for a signing secret) |
| Chat connection | One workspace's link to one Slack workspace, made by an Owner or Admin (decisions 701 and 703; 5.4a). | `ChatConnection`; enums `ChatProvider` (`SLACK`), `ChatConnectionState` (`CONNECTED`, `REMOVED_AT_PROVIDER`, `DISCONNECTING`), `ChatConnectionStopReason` | "Connect Slack", "Disconnect"; Settings → Chat | Integration (as a model), Installation (Slack's word, inside the adapter), Bot, App user, Subscription |
| Linked chat account | A member's own Slack user, linked by the member signing in with Slack; every act from Slack runs as that member (decisions 704 and 705; 5.4a). | `ChatIdentity` | "Your Slack account", "Your chat accounts"; "Link", "Unlink" | Bot user, Alias (for a linked chat account), Impersonation, Account (for a linked chat account: NextAuth's `Account` is a sign-in provider link) |
| Item preview | The card Slack shows for a link to a work item, built for the poster (decisions 708 and 709; 5.4a). | No model | "Show item previews" | Unfurl (Slack's word, inside the adapter), Embed (a page's item embed), Preview (alone: a file's) |
| Chat channel | A Slack channel a manager added so automation rules' Notify can post to it; a rule's message there is a post (decisions 710 to 712; 5.4b). | `ChatChannel`; enums `ChatChannelStatus` (`ENABLED`, `REMOVED`), `ChatChannelRemovalReason` | Channel; "Chat channels" in Settings → Chat; `/islestone channel add`, "Remove" | Feed (Activity's), Room, Conversation (Slack's word, inside the adapter), Webhook (5.2's) |
| Replace secret | A new signing secret, the old one signing beside it for 24 hours (decision 655; 5.2c). | `Webhook.previousSigningSecretEncrypted`, `previousSigningSecretEndsAt` | "Replace secret" | Rotate (for a secret), Roll (for a secret), Regenerate |
| On hold | A webhook whose events are not queued until a person turns it on again: repeated failures, a refused URL or an archived project (decision 656; 5.2c). | `Webhook.heldAt`, `holdReason`; enum `WebhookHold`: `REPEATED_FAILURES`, `PROJECT_ARCHIVED`, `URL_REFUSED` | "On hold" | Paused (for a webhook), Suspended (for a webhook), Blocked (for a webhook) |
| Automation event | A typed event the automation bus delivers to rules. | Event contract types, no table | Not shown as a noun | Activity, Audit entry |
| Job | One unit of background work on the queue. | BullMQ job; no Islestone model | Not shown | Task, Worker (the worker is the process) |

**Electrical design** (decided 2026-12-03, decisions 401 and 405; roadmap 4.6, `docs/porting/maps/4.6.md`). Written before 4.6a writes a model; 4.6a to 4.6h design the fields, never a different word (4.6h added Line style, Polarity and Neutral; see below).

| Term | Meaning | Model name | UI label | Words NOT to use |
|---|---|---|---|---|
| Canvas kind | Whether a canvas is a whiteboard (the generic shapes) or an electrical design (the electrical symbols with text, frames and work item shapes), chosen when the canvas is made and never changed (decision 401). | Designed by 4.6a, write-once like `Page.kind` | Whiteboard; Electrical design; "New canvas" | Mode (a layout's ban), Template (alone: a template is 2.5c's), Type (a work item's) |
| Electrical design setting | The workspace setting that offers the Electrical design kind and its tools; the shapes are registered everywhere whatever it says (decision 411). | Designed by 4.6a | "Electrical design" in Settings | Solar mode, Plugin, Add-on |
| Electrical symbol | One drawn piece of equipment on an electrical design canvas, with typed properties and terminals (decisions 402 and 403). | Shape `islestone-electrical`, prop `symbol` | Symbol; shown by its designation | Element, Part (as a model), Icon (as a model) |
| PV module | One photovoltaic module, drawn as part of a string, never one symbol per module on a single-line diagram. | A symbol's `symbol` value; an equipment library kind | PV module | Solar panel (in UI text), Module (alone, in UI text) |
| String | PV modules in series, the unit of the string table. | Symbol `pv-string` | String; its designation (`S1.2`) | Chain, Series (as a noun) |
| Array | Strings in parallel on one input or combiner. | Symbol `pv-array` | Array | Field (a custom field's), Bank |
| Inverter | The device that turns the array's DC into AC, with its MPPT inputs. | Symbol `inverter`; prop `mpptInputs` | Inverter; MPPT input | Converter (alone), Charger (alone) |
| Optimiser | Module-level power electronics on one module or a pair. | Symbol `optimiser` | Optimiser | MLPE (in UI text), Maximiser |
| Battery | Stored energy coupled on the DC or the AC side. | Symbol `battery` | Battery | Storage (alone: 4.4's file storage), Accumulator |
| Combiner box | The enclosure joining strings in parallel, with its fuses, isolator and surge protection. | Symbol `combiner-box` | Combiner box | Hub, Splitter |
| Distribution board | The board feeding and protecting circuits, with its ways. | Symbol `distribution-board` | Distribution board | Panelboard (US usage), Fuse box, Board (alone: a layout) |
| Protective device | A fuse, circuit breaker, residual current device, surge protective device or isolator. | Symbols `fuse`, `breaker`, `rcd`, `spd`, `isolator` | Fuse; Breaker; RCD; SPD; Isolator | Protection (alone), Switch (alone) |
| Grid connection point | Where the installation meets the distribution network. | Symbol `grid-connection` | Grid connection point | Mains, Utility (as the network's name) |
| Medium voltage | AC above 1 kV and at most 52 kV: the side of a utility-scale plant between its transformers and the network (decisions 400 and 582). | Terminal and conductor system `MV`; palette group `mediumVoltage` (4.6f); unit `kV` | Medium voltage; MV | High voltage (for medium voltage), HV (for medium voltage), Middle voltage |
| Transformer | The MV transformer between a plant's LV side and the MV network, with its rated power, windings, vector group and impedance (4.6f). | Symbol `mv-transformer`; props `ratedPowerKva`, `lvWindingVoltageV`, `mvWindingVoltageKv`, `vectorGroup`, `impedancePct` | MV transformer | Trafo, Step-up (as a noun), Substation (for a transformer alone) |
| Ring main unit | Compact MV switchgear on a ring: its ring switches and its transformer feeders on one busbar (4.6f). | Symbol `ring-main-unit`; props `ringSwitches`, `transformerFeeders` | Ring main unit | RMU (in UI text), Ring unit, Kiosk |
| Switchgear | MV switchgear: incoming and outgoing feeders on one busbar, and the MV circuit breaker that switches one (4.6f). | Symbols `mv-switchgear`, `mv-circuit-breaker` | MV switchgear; MV circuit breaker | Cubicle, Switchboard (an LV board's word) |
| Protection relay | The device that measures through a current transformer and trips a breaker; its functions recorded as text, never its settings (decisions 400 and 585). | Symbol `protection-relay`; prop `protectionFunctions` | Protection relay | Protective relay (in UI text), IED (in UI text), Protection settings (never recorded) |
| Meter | An energy meter, one-way or bidirectional. | Symbol `meter` | Meter | Counter, Gauge (an observability word) |
| Conductor | A cable or busbar between two terminals, drawn as one line on a single-line diagram (decision 404). | Shape `islestone-conductor`; binding `islestone-terminal` | Conductor; Cable | Connector (a canvas line's word), Wire (alone), Edge (as a UI word), Link (a reference) |
| Terminal | A named connection point on a symbol, to which a conductor end binds. | The spec table's `terminals`; binding prop `terminalId` | Terminal | Port, Pin, Socket, Anchor (tldraw's word for an arrow's end) |
| Phase | One AC line conductor: L1, L2 or L3 of a three-phase system (decision 405), or L of a single-phase one (4.6h). | A multi-line drawing's terminal: id suffix `.l`, `.l1`, `.l2`, `.l3`, and the spec's terminal field `phase` (4.6h: a conductor's phase is its ends', never a prop of its own) | Phase; L, L1, L2, L3 | Leg, Line (alone) |
| Line style | Whether an electrical design is drawn single-line (one line a circuit) or multi-line (each pole or phase and the neutral a terminal and a conductor of its own), the drawing's own, changed only while it holds no conductor (decision 404; 4.6h). | Document record `meta.lineStyle` (`singleLine`, `multiLine`; absent single-line) | Line style; Single-line; Multi-line | Three-line, Wiring diagram, Mode (for a line style) |
| Polarity | A DC terminal's pole on a multi-line drawing, + or − (decision 404; 4.6h). | A terminal's id suffix `.plus`, `.minus`; the spec's terminal field `polarity` | +; − | Pole (alone), Positive (in UI text), Negative (in UI text) |
| Neutral | An AC circuit's N conductor, a terminal of its own on a multi-line drawing (4.6h). | A terminal's id suffix `.n`; the spec's terminal field `neutral` | N; Neutral | Zero (for a neutral), Return (for a neutral) |
| Designation | A symbol's reference designation in IEC 81346's form (decision 403). | Prop `designation` | Designation | Label (a work item's word), Tag (a label's ban), Name (alone, for a designation) |
| Electrical check | One arithmetic check over the values on a drawing, informational only (decisions 406 and 407). | No model: pure functions in `src/lib/electrical/checks/` | Within limits; Warning; Not checked | Pass (a review outcome's ban), Fail (for a check), Verified (for a check), Compliant, Certified, Approved (for a check) |
| String table | One row per string with its electrical values, computed from the drawing. | No model | String table | String schedule (Schedule is the timeline's), Stringing plan |
| Bill of materials | Counts of equipment and lengths of conductor, computed from the drawing. | No model | Bill of materials | BOM (in UI text), Parts list, Quote |
| Equipment library | A workspace's equipment datasheet values, copied onto a symbol when picked (decision 413). | `ElectricalEquipment` (4.6b) | Equipment library; "Update from library" | Catalogue (alone), Inventory, Product database |
| Array layout | A grid of modules on a plan with a scale (decision 414). | Shape `islestone-array-layout` (4.6e); props `rows`, `columns`, `strings`, `cells`; the scale `meta.scale.unitsPerMetre` | Array layout | Layout (alone: a list's), Floor plan |
| Underlay | A roof or site photo or plan placed under an array layout, with its scale set from one measured line (decision 414). | No model: an `image` shape on an electrical design canvas, locked at the back (4.6e); the tool `islestone-measure` | Underlay; "Set scale" | Background (alone), Backdrop |
| Title block | The project, site, designer, revision and date block that exports carry (decision 408). | Designed by 4.6d | Title block | Stamp, Header (alone) |
| Documentation pack | The IEC 62446-1 hand-over set assembled from a design (decision 408). | Designed by 4.6g | Documentation pack | Report (a view's ban), Dossier |

**Imports** (decided 2026-12-17, decision 741; roadmap 5.5, `docs/porting/maps/5.5.md`; ADR 0021). An importer reads a source's things in its adapter and writes work items; the source's words ("Issue", "Sprint", "Epic", "Story points", "Changelog"; Linear's "Cycle", "Project", "Team") stay inside the adapter (rule 5), and the mapping screen shows "Jira issue → Work item" once.

| Term | Meaning | Model name | UI label | Words NOT to use |
|---|---|---|---|---|
| Import | One import of one source's chosen scope into the workspace: its mapping, its dry run, and the writing of it. | `WorkImport`; enum `WorkImportStatus`: `MAPPING`, `CHECKING`, `CHECKED`, `IMPORTING`, `STOPPED`, `FAILED`, `COMPLETED`, `UNDOING`, `UNDONE`, `CANCELLED` | Import; "CSV import"; Settings → Import | Run (an agent run's), Job (the queue's), Execution (automation's), Migration (the database's), Sync (calendar sync's), Batch |
| Import source | A connected Jira Cloud site or Linear workspace, with its credential (5.5b, 5.5c). | `ImportSource`; enum `ImportSourceKind`: `JIRA`, `LINEAR`, `CSV` | "Connected sources" | Integration (as a model), Connection (calendar's and chat's), Account (sign-in's), Site, Instance |
| Dry run | Reading the whole scope and counting what the import would create, update and leave, writing nothing of the workspace. | `WorkImport.dryRunCountsJson`; status `CHECKING`, `CHECKED` | "Check the file"; "What the import will do" | Report (a view's ban), Preview (a file's), Simulation, Plan (the roadmap's), Test run |
| Staged copy | The source's data as the dry run read it, encrypted, from which the import writes. | `ImportStagedEntity` | Not shown as a noun | Snapshot (a canvas version's), Cache, Backup (for a staged copy), Mirror |
| Imported entity | Islestone's record of one source thing it wrote and what it became: the idempotency key of every re-run. | `ImportedEntity`; enum `ImportEntityKind` | "From Jira: ABC-12" | Mapping (a field mapping's), Link (an item link's), Alias (a key alias's), Origin (as a model) |
| Mapping | The person's choices: which column, status, type, field and person becomes which of Islestone's. | `WorkImport.mappingEncrypted`; `ImportPersonMatch`, enum `ImportPersonMatchBasis`: `EMAIL`, `CHOSEN`, `NOBODY` | Mapping; "Suggested by address", "Nobody" | Translation |
| Imported change | One change the source recorded on an item before it was imported, kept as data. | `ImportedChange` | "In Jira: Ana changed Status from To Do to In Progress" in the Activity | History (Activity's and the audit log's), Transition (the record's), Changelog (Jira's word, inside the adapter) |
| Undo import | Removing what an import created while nobody has changed it. | `WorkImport.undoneAt`; status `UNDOING`, `UNDONE` | "Undo import" | Rollback, Revert |
| Arrival | An imported item's insert row in the transition record: neither a creation nor a completion (decision 730). | `WorkItemTransition.importId` | Not shown as a noun | Creation (for an arrival), Completion (for an arrival) |

### Where code and UI differ

This list is closed. Each translation has one named home:

- labels: the UI catalogue;
- API field names, webhook payloads and audit exports: the public API serializer, which those two outputs share;
- public route segments, permission keys and API key scopes: there is nothing to translate, because they are written in the UI word where they are declared (the route directories under `src/app/`, the permission set of roadmap 1.4, the scope list of roadmap 5.2). Internal code that names the same concept still uses the model name.

| Code name | UI and public-contract name | Why they differ |
|---|---|---|
| `Tenant`, `tenantId` | Workspace | See "Workspace naming". Recommended option W1. |
| `TenantMembership` | Member | Follows from W1. |
| `WorkflowState`, `stateId` | Status | Users of comparable tools know the field as "Status". In code, `status` stays reserved for fixed enums (agent, agent session, proposal), so a configurable state never collides with them. Alternative: label it "State" and drop this exception. |
| `SavedView` | View | `View` alone is too generic for a model name in a codebase that also has React views. |
| `presence` (no model) | Here now | "Presence" names the concept in code and engineering prose; the UI says what the row of avatars shows. Owner decision 421, 2026-12-03. |

### Workspace naming — needs an owner decision

The roadmap already writes `tenantId` and "`Tenant` (a workspace)" (section 4 preamble; roadmap 1.3). Three options:

- **W1. `Tenant` in code and the database; "Workspace" in everything a customer reads.** Recommended.
  - Matches the roadmap's preamble and 1.3 as written.
  - "Tenant" is the precise word for the security boundary. RLS policies, `runInTenantContext`, `getTenantCtx` and the two-tenant tests in H1 are all about isolation.
  - ADR 0001 D1 allows copying inflect-compliance code, so ported code keeps its identifiers in the most security-sensitive layer. A missed rename inside RLS code is the worst place for a mistake.
  - Cost: two words for one concept. This ADR contains it by listing the exception and translating it in one place. The customer-facing contract (UI text, help docs, public API paths and fields, permission keys, API key scopes, webhook payloads, audit exports) says `workspace`; "Where code and UI differ" names where each part is written. A guard refuses `workspaceId` as an identifier outside the public API serializer and the public route segments, and refuses "tenant" in UI catalogue values, permission keys and scopes.
- **W2. `Workspace` everywhere**, column `workspaceId`, RLS setting named for the workspace.
  - One word, no exception.
  - Nothing is ported yet, so the rename costs little today.
  - Cost: the roadmap's preamble and 1.3 must be amended. Every pattern read from inflect-compliance is renamed on the way in, including RLS code.
- **W3. `Tenant` everywhere, including the UI.** Not recommended. "Tenant" is infrastructure jargon to the people using the product.

Decide before roadmap 1.3 writes the first migration. The column name is the expensive thing to change later, as the inflect-compliance history shows.

Owner sign-off: ____  Date: ____

### Roles — decided

**Decided. Owner decisions, 2026-11-18.**

- **The standard everyday role is called Member** (enum value `MEMBER`, UI label "Member"). The owner chose "Member". This is drafted option M2 (keep `MEMBER`); the draft had recommended M1 (rename it `EDITOR`). Options M1 and M3 were not chosen.
- **The roles are Owner, Admin, Member, Viewer and Guest** (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`, `GUEST`).
- **They rank Owner > Admin > Member > Viewer > Guest, by breadth of access.** The owner chose "Owner>Admin>Member>Viewer>Guest". This is the order the 1.4 porting map recommends for declaring the `Role` enum (`docs/porting/maps/1.4.md`, "Enums"), so code that looks for the most senior member never lands on a guest.
- **A user whose role cannot be resolved falls back to Viewer, never Guest.**
- **Until roadmap 8.4 a Guest holds no permission key** (since 8.4f: outside a listed request, [guests.md](../guests.md)) (owner decision 204, 2026-11-21, recorded here because this section defines the roles): it reads and writes nothing of the workspace, and keeps only what is its own (its notifications and notification preferences, its MFA, its sessions). 8.4 opens what its project grants need.

Because "member" is also the concept "anyone with a membership", text about permissions says either "the Member role" or "any member", never "members" alone where the two readings differ.

### Public sign-up behind a switch — decided

**Decided. Owner decision, 2026-11-18; the owner chose "Behind a switch".** Public self-sign-up at `/api/auth/register` sits behind a switch. It is off by default in production and on in development, and an operator opens it without a code change. This is not a vocabulary rule. It is recorded here because the owner decided it together with the role questions, before ADR 0004 (authentication path) was decided. Roadmap 1.4 builds it when it ports the register route.

### Notification column names — decided

**Decided. Owner decision, 2026-11-19 (relayed to the porting session by its coordinator).** Two column names sub-phase 1.6 brought, where inflect-compliance's names break the rules above:

| Term | Meaning | Model name | UI label | Words NOT to use |
|---|---|---|---|---|
| Notification body | A notification's text, shown under its title in the Inbox. | `Notification.body`; the bus event's `body` | Not shown as a noun | Message (banned in identifiers; inflect-compliance's `message`) |
| BCC mailbox | A workspace's copy-to address: every email the workspace sends is also sent, blind, to it. | `TenantNotificationSettings.bccMailbox` | BCC mailbox | Compliance mailbox (inflect-compliance's `complianceMailbox`), Archive address |

### Planning words of sub-phase 2.5 — decided

**Decided. Owner decision, 2026-11-20 (relayed to the porting session by its coordinator; `docs/porting/maps/2.5.md`, open questions 1 and 13).** The roadmap's "`Module` or milestone" is a **Milestone**, one model per project, as the table already said. The table gains four rows: Cycle schedule, Burn-up, Repeat and Transition. A milestone's date is `dueDate`, shown as "Due date", because "Target" is banned for goals and the schema guard refuses it everywhere.

### Intake words of sub-phase 2.6 — decided

**Decided. Owner decision, 2026-11-20 (relayed to the porting session by its coordinator; `docs/porting/maps/2.6.md`, open questions 7 and 10; `docs/HANDOFF.md` decisions 91 and 94).** The triage page and its sidebar entry are called **Intake**, one entry is a **Request**, and "triage" stays a verb; the notification list of roadmap 2.7 stays **Inbox**. The "Views, intake and inbox" table gains the rows Intake form, Form field, Requester, Intake channel, Decline reason, Notify list, Intake email address, Follow-up and Blocked sender. "Accept" and "Decline" are intake's verbs: the Proposal row bans them as synonyms of Approve and Reject for proposals only. A request's states are the enum `IntakeRequestStatus` (`PENDING`, `SNOOZED`, `ACCEPTED`, `DECLINED`, `MERGED`), shown as New, Snoozed, Accepted, Declined and Merged. A form field is not called "Question", because roadmap 2.4b plans a Question work item type.

### Work-item field words of sub-phase 2.4b — decided

**Decided. Owner decisions 100 to 102, 2026-11-20 (relayed to the porting session by its coordinator; `docs/porting/maps/2.4b.md`, open questions 1 to 3; `docs/HANDOFF.md`).** The Work table gains the rows Waiting on, Field set and Answer. "Awaiting" stays the agent session's word (`AWAITING_INPUT`), and "Accept" stays intake's. By decision 106, waiting on may name the delegate's agent session from roadmap 6.3, through a second column beside `waitingOnUserId`; that never makes the session, or its agent, accountable. "Question" is a work item type a workspace makes (user data, like Feature), offered as a Settings preset and not seeded (decision 116).

### Search, inbox and mention words of sub-phase 2.7 — decided

**Decided. Owner decision 143, 2026-11-20 (relayed to the porting session by its coordinator; `docs/porting/maps/2.7.md`, open questions 11, 15 and 20; `docs/HANDOFF.md` decisions 134, 138 and 143).** The "Views, intake and inbox" table gains the rows Notification preference, Digest, Mention, Recipient list and Search vector, and the Inbox row gains **Done** as its archive verb (`Notification.archivedAt`), not Dismiss or Clear. The roadmap's "distribution group" is a **Recipient list** (decision 138). The map's drafted "Search token" row was written for keyed word tokens; ADR 0008 chose a plaintext full-text index instead (decision 124), so the row is **Search vector** (`SearchVector`), and "search token" names nothing. "Document" stays a page's banned word, which is why the table is not `SearchDocument`. ADR 0003 is not amended: a recipient list only notifies and never assigns, and a mention never delegates (6.3's agent mention is its own amendment).

### Review words of sub-phase 2.8 — decided

**Decided. Owner decisions 148 and 164, 2026-11-20 (relayed to the porting session by its coordinator; `docs/porting/maps/2.8.md`, open questions 1 and 17; `docs/HANDOFF.md`; ADR 0009).** The Work table gains the rows Review step, Round, Reviewer and Review outcome; the outcomes are **Signed off** and **Returned** (verbs Sign off, Return), and My Work's section is **To review**. "Review" alone stays the proposal review page's word (roadmap 6.2): the item's area is "Review steps" and a reviewer's list is "To review", never "Reviews". Approve, Edit and approve and Reject stay the proposal's verbs, Accept and Decline intake's; Pass and Fail are left to 4.5's checks. "Round" is not "Revision" (an item's content will have versions in 4.1), "Iteration" or "Cycle" (taken). The response text is never `note` or `message`.

### Scheduling words of sub-phase 3.1 — decided

**Decided. Owner decisions 188, 194 and 201, 2026-11-20 (relayed to the porting session by its coordinator; `docs/porting/maps/3.1.md`, open questions 7, 13 and 20; `docs/HANDOFF.md`; ADR 0010).** The Planning table gains the rows Working calendar, Holiday, Critical path, Float, Earliest and latest dates, Deadline and Change dates, and the Project row names the project's due date (decision 188). "Calendar" alone stays the `CALENDAR` layout's and roadmap 3.3's word, so the model is `WorkingCalendar`; "Schedule" stays a cycle schedule's word and is not banned unqualified (`CycleSchedule` exists). "Slack" is roadmap 5.4's chat product, never float; "Gantt" stays inside the timeline library's import; "Proposal" stays agents' (ADR 0003), so the timeline's confirmation is "Change dates", also when it moves the items a change pushes later (decision 194); "Time off" is roadmap 3.5's, a person's, never a holiday. A project's due date is "Due date", as a milestone's, because "Target" is banned for goals.

### Goal and roadmap words of sub-phase 3.2 — decided

**Decided. Owner decisions 205, 208, 209, 212, 220, 221, 222 and 224, 2026-11-21 (relayed to the porting session by its coordinator; `docs/porting/maps/3.2.md`, open questions 1, 4, 5, 8, 15, 16, 17 and 19; `docs/HANDOFF.md`).** The Planning table gains the rows Health, Lead, Goal status, Initiative status, Progress and Ancestry; the Goal row says "with a due date" instead of "with a target", because "Target" is banned schema-wide; the Roadmap row also names the sidebar section. The roadmap prompt's "portfolio page per initiative" is **the initiative's page** (decision 221): "Portfolio" stays banned for both Initiative and Roadmap, and no label carries it. "Lead" is the person a goal answers to, because Owner and Responsible are banned for an accountable person; "Active" stays reserved for agents, so neither lifecycle uses it.

Two words are now used twice, and are recorded here rather than changed. **"Completed"** is a health value (decision 205, the owner's choice over the recommendation) and a status value (decision 208); no earlier row reserved it, so it clashes with no reserved word, and within 3.2 the field's name always goes with the value ("Health: Completed", "Status: Completed") and neither field sets the other. **"Roadmap"** names the timeline page and, by decision 222 ("One roadmap entry, three pages - goals, initiatives, roadmap"), the sidebar section that holds it with the Goals and Initiatives pages; no other row bans or reserves it, and the page's heading and the section's tabs tell the two apart. Neither is a clash with a word this ADR already reserved.

### Calendar sync words of sub-phase 3.3 — decided

**Decided. Owner decision 243, 2026-11-21 (relayed to the porting session by its coordinator; `docs/porting/maps/3.3.md`, open question 19; `docs/HANDOFF.md`; ADR 0011).** The "Views, intake and inbox" table gains the rows Calendar connection, Synced event and Calendar sync settings, with the settings section "Calendar sync". "Calendar" alone stays the `CALENDAR` layout's word (the Working calendar row), so every sync model qualifies it. A remote entry is the provider's "event" inside the adapter only; Islestone's record of it is a **Synced event**, because "Event" alone is reserved for automation and "Copy" is banned. A stored Graph subscription, if webhooks are ever added, is a "watch", because "Subscription" is banned as a model.

### Time words of sub-phase 3.4 — decided

**Decided. Owner decisions 255 and 256, 2026-11-26 (relayed to the porting session by its coordinator; `docs/porting/maps/3.4.md`, open questions 1 and 2; `docs/HANDOFF.md`; ADR 0012).** The Work table gains the rows Estimate and Estimate unit and the Transition row names the estimate; a new Time table holds Time entry, Timer, Time spent, Timesheet, the acts on a timesheet, Billable, Billable rate, Time tracking settings and Time totals; the Team row names its estimate unit. The words avoid every existing ban: "Log" is the Activity's and the transition's, so time is "added" and "spent", never "logged" (roadmap 7.4's "time logged" reads "time recorded"); "Lock" and "Claim" are the checkout's, so a submitted week's entries are **frozen**; "Mode" is the layout's, so a team has an **estimate unit**; "Draft" is the proposal's, so an unsent week has no status at all; "Report" is the view's, so the sums page is **Time totals**; "Story" is banned for work items, so the unit is **Points**; "Note" and "Message" are banned, so an entry's text is its `description` and a return's its `returnExplanation`; "Budget" is an agent's spending limit and "Billing" roadmap 8.1's subscription, so rates are **billable rates**; "Running" is banned as an initiative's status, so a timer is "on".

One word is now used twice, and is recorded here rather than changed. **"Approve"** names a person's decision on a proposal ("Approve, edit, reject", ADR 0003) and, by decision 256, a holder of `time.approve` deciding a timesheet; their objects tell them apart ("Approve proposal", "Approve timesheet"), and no identifier says "approver" (the person is `decidedByUserId`; the settings say "who approves"), because "Approver" stays banned for review steps. Reviews keep "Sign off".

### Workload words of sub-phase 3.5 — decided

**Decided. Owner decisions 282, 283, 286, 287 and 303, 2026-11-27 (relayed to the porting session by its coordinator; `docs/porting/maps/3.5.md`, open questions 1, 2, 5 and 6; `docs/HANDOFF.md`; ADR 0013).** A new Workload table holds Capacity, Time off, Time off type, Workload, Allocation, Over capacity, Free, Ways to rebalance and Workload settings, and the Holiday row's "Time off" points to its own row. The words avoid every existing ban: "Suggestion" is the proposal's, the change-dates confirmation's and the intake request's, so the roadmap's "read-only suggestions" are **Ways to rebalance**; "Leave" and "Day off" are the holiday's, so a person's is **Time off** and its field a **type**, never a "leave type"; "Kind" is the work item type's, so the column is `type`; "Allowance" and "Quota" are an agent budget's, "Slack", "Buffer" and "Margin" the float's and the chat product's, so capacity left is **Free**; "Schedule" is the cycle schedule's and "Plan" the roadmap's, so placed hours are **Allocated**; "Report" is the view's, so the page is **Workload**.

**"Holiday" keeps one meaning** (decision 303, 2026-11-27): a working calendar's day off for everyone (the Holiday row, ADR 0010). Decision 287 had named time off's types Holiday, Sick and Other, which used "Holiday" twice; decision 303 renamed the first **Vacation** (code `VACATION`), so the Time off type row bans "Holiday" for it. "Vacation" is banned by no row and names nothing else in the table; "Sick" and "Other" collide with nothing. The codes live inside an encrypted column, not in an identifier.

### Analytics words of sub-phase 3.6 — decided

**Decided. Owner decision 309, 2026-11-27 (relayed to the porting session by its coordinator; `docs/porting/maps/3.6.md`, open question 1; `docs/HANDOFF.md`; ADR 0014).** A new Analytics table holds Analytics, Throughput, Cycle time, Lead time, Age, Cumulative flow, Time waiting, Forecast, Likelihood, Dashboard and Widget. The words avoid every existing ban: "Velocity" and "Burn-down" are the burn-up's and progress's, so completions per period are **Throughput** and 3.6 adds no burn-down; "Confidence" is the health's, so a forecast's dates are **likely** ("85% likely by 17 Mar", `p50`, `p85`, `p95`), never a confidence level or interval; "Report" is the view's, "Card" the work item's and "Snapshot", "Summary (as a model)", "Cache" and "Projection" are taken, so a page of charts is a **Dashboard** of **Widgets** (the mirrored component's word) and nothing computed is a stored snapshot; "Run" is an agent run's, so a forecast is computed, its simulated outcomes trials in code and never shown as a noun; "Estimate" is an item's size and "Target" the goal's ban, so there is no "estimated completion" or "target date"; "Stage", "Column", "Lane" and "Pipeline" are the workflow state's, so cumulative flow's bands are the state categories or a team's states by name.

**"Dashboard" is now a concept.** My Work's row banned it unqualified, which the schema guard enforced in every identifier; decision 309 gives it its own row and qualifies My Work's ban ("Dashboard (3.6's: a page of analytics widgets)"): My Work is still never called a dashboard. **"Cycle time" and "Lead time" are always written whole**: "Cycle" alone is a team's time box and "Lead" alone a goal's or initiative's person; neither phrase is shortened in the UI.

### Page words of sub-phase 4.1 — decided

**Decided. Owner decisions 338, 340 and 351, 2026-11-27 (relayed to the porting session by its coordinator; `docs/porting/maps/4.1.md`, open questions 1, 3 and 14; `docs/HANDOFF.md`; ADR 0015).** The "Documents and canvas" table gains Page tree, Page version, Page watcher, Item mention, Comment anchor, Resolved, Reply and Slash menu (decision 338), Rich text (decision 340), and Toggle, Callout and Table of contents (decision 351); the Mention, Comment, Link and Page content rows are amended, and `PageContent` is confirmed. The words avoid every existing ban: the sub-phase is "Documents" in the roadmap only, and a page is never a Doc, Document, Wiki, Note or Article; "Space" is the workspace's ban, so the workspace's tree is **Workspace pages**; "History" is Activity's and the audit log's, "Revision" a round's, "Snapshot" a canvas version's and "Draft" a proposal's, so a stored copy of a page is a **Page version**; "Thread" is an agent session's ban, so a comment's answer is a **Reply**, one level deep; "Close" is a work item's word and "Done" the Inbox's, so a finished comment conversation is **Resolved**; "Reference" is the Link row's ban, so a work item named in a page is an **Item mention**; "Command palette" is the shell's, so the editor's `/` menu is the **Slash menu**, labelled "Insert". The read tools are `list_pages` and `get_page`.

**"Callout" now names a block.** The Mention row banned "Callout" for a mention; decision 351 makes it a page block's word, so that ban is qualified ("Callout (a block, 4.1)"): a mention is still never called a callout. **"Rich text" names a stored form, not a model**: descriptions and comments keep their columns as plain-text projections, and the documents are columns named for what they hold (`descriptionJson`, `bodyJson`), as the Projection row asks. Hocuspocus's "document" and "provider", Tiptap's node names (`details`, `mention`) and Yjs's "snapshot" stay inside their adapters (rule 5); Islestone's own nodes are named in its words (`personMention`, `workItemMention`, `workItemEmbed`, `pageLink`, `callout`, `tableOfContents`).

### Canvas words of sub-phase 4.2 — decided

**Decided. Owner decisions 375, 376 and 381, 2026-12-03 (relayed to the porting session by its coordinator; `docs/porting/maps/4.2.md`, open questions 1, 2 and 7; `docs/HANDOFF.md`; ADR 0016).** The "Documents and canvas" table gains Shape, Sticky, Frame, Connector, Work item shape, On canvases and Auto-layout; the Canvas row is amended (a canvas is a page kind, `Page.kind` with enum `PageKind`, and its reserved children `CanvasNode`, `CanvasEdge` and `CanvasSnapshot` are never built), and the Projection, Page version and Comment rows lose the canvas words they carried ("a canvas version", "a canvas shape"). The words avoid every existing ban: the roadmap's "notes, groups and flows" are **Sticky**, **Frame** and **Connector**, because Note is banned outright for a page, Group is SCIM's and banned for Team and Recipient list, and Flow sits beside Workflow and Cumulative flow; "Card", "Ticket" and "Task" are a work item's bans, so an item on a canvas is a **Work item shape**; "Layout" alone is a list's, so rearranging is **Auto-layout**, labelled "Tidy up". tldraw's own API words (`shape`, `binding`, `note`, `geo`, `arrow`, `frame`, `TLRecord`) stay inside the canvas adapter and the binding (rule 5).

**"Kind" now names a page's kind.** The Work item type row banned "Kind" unqualified, which the schema guard enforced in every identifier; decision 376 names the column `Page.kind` and its enum `PageKind`, so that ban is qualified ("Kind (for a work item type)"): a work item type is still never called a kind. **"Whiteboard" names the generic canvas kind** (decision 401, below): the Canvas row's ban is qualified, so a canvas as such is never called a whiteboard, while "New canvas" offers Whiteboard or Electrical design.

### Electrical design — decided

**Decided. Owner decisions 401 and 405, 2026-12-03 (relayed to the porting session by its coordinator; `docs/porting/maps/4.6.md`, open questions E3 and E7; `docs/HANDOFF.md`; ADR 0016 §10).** Written now, before 4.6a writes a model, so the words bind from the first migration. A new "Electrical design" table holds the canvas kind, the electrical design setting and the industry's words: Electrical symbol, PV module, String, Array, Inverter, Optimiser, Battery, Combiner box, Distribution board, Protective device, Grid connection point, Meter, Conductor, Terminal, Phase, Designation, Electrical check, String table, Bill of materials, Equipment library, Array layout, Underlay, Title block and Documentation pack.

**Five schema-wide bans are narrowed to their own concepts** (decision 405). Module, Phase, Terminal, Component and Panel were banned unqualified for another concept and named none, so the schema guard refused them in every identifier and an electrical model could not say `phase` or `terminalId`. Each ban now names the concept it protects: Module "(for a milestone)", Phase "(for a workflow state)" and "(for a milestone)", Terminal "(for a state category)" in both rows, Component "(for a label)", Panel "(for a widget)". The protected concepts keep their words: a milestone is never a module or a phase, a state category never terminal, a label never a component, a widget never a panel. The other words avoid existing bans: "Connector" is a canvas line's, so a cable is a **Conductor**; "Label" is a work item's and "Tag" a label's ban, so the text on a symbol is its **Designation** (IEC 81346's word); "Schedule" is the timeline's, so the industry's string schedule is the **String table**; "Pass", "Fail", "Verified", "Compliant", "Certified" and "Approved" would claim what an arithmetic check cannot know, so results read **Within limits**, **Warning** and **Not checked** (decision 407); "Board" alone is a layout's, so the board is always a **Distribution board**. "Check" alone is left to 4.5's checklists; an electrical one is always an **Electrical check**.

**The utility-scale words of 4.6f** (decided 2026-12-11, owner decision 590; `docs/porting/maps/4.6.md`, "Rules no decision names (4.6f, as built)", rule 14). Five rows join the table: **Medium voltage** (MV, the plant's side between its transformers and the network, above 1 kV and at most 52 kV by decision 582), **Transformer**, **Ring main unit**, **Switchgear** and **Protection relay**, each in the industry's word as the 4.6 map's component table writes it. Their bans keep to words no identifier or copy already uses: "Trafo", "Kiosk", "Cubicle", "Ring unit" and "Middle voltage" are schema-wide; "High voltage" and "HV" are banned for medium voltage only, "RMU", "IED" and "Protective relay" in UI text, "Switchboard" as an LV board's word, "Substation" for a transformer alone and "Step-up" as a noun. "Relay" alone, "Primary" alone and "Breaker" alone were not banned: the first is the SMTP relay's word in the mail configuration, the second a button variant's, and the third the LV circuit breaker's symbol.

**The multi-line words of 4.6h** (as built; an owner question in `docs/porting/maps/4.6.md`, "Rules no decision names (4.6h, as built)", rule 15, not yet decided). Three rows join the table, **Line style**, **Polarity** and **Neutral**, and the **Phase** row is widened to a single-phase circuit's L and to what 4.6h built: a multi-line drawing's terminal carries its phase in its id and the spec's `phase` field, and a conductor's phase is its ends'. "Line style" is the map's own header for decision 404's question. The UI calls a multi-line drawing's pole or phase terminal a terminal ("Terminal dc −"); the code's word for it, a core, is never shown, since a cable's cores are its `cores` count. The new bans keep to words no identifier or copy already uses: "Three-line" and "Wiring diagram" are schema-wide; "Mode", "Pole", "Positive", "Negative", "Zero" and "Return" are banned for these concepts only.

### Live words of sub-phase 4.3 — decided

**Decided. Owner decision 421, 2026-12-03 (relayed to the porting session by its coordinator; `docs/porting/maps/4.3.md`, open question 1; `docs/HANDOFF.md`; ADR 0005 §4 and §5, amended by decision 422).** The "Sync and collaboration" table gains Change-notice stream, Presence and Presence room. The words avoid every existing ban: "Event", "Notification" and "Message" stay banned for a change notice, and "Feed" is Activity's ban, so one tab's connection to its notices is a **Change-notice stream** (`ChangeNoticeStream`, route `/change-notices`), never shown in the UI; "Channel" is the Redis channel's word and "Subscription" billing's. "Viewer" is a role and "Viewers" its holders, "Active" is reserved for agent and agent-session states, "Live" is banned as a status and "Watching" is a watcher's, so the people who have an item, a page or a canvas open are its **Presence** in code and **Here now** in the UI, each named on hover with "Viewing", "Editing the description" or "Writing a comment"; "Online" and "Visitors" are banned for it too, since presence tracks no status across the product. "Session" is the sign-in's and the agent's, so an item's content-free document on the collaboration server is a **Presence room**. "Live updates" stays a description in prose and copy ("Updates paused"), never a status value. Presence differs between code and UI, so it joins "Where code and UI differ". Hocuspocus's "awareness", "provider" and "document" stay inside their adapter (rule 5).

### File words of sub-phase 4.4 — decided

**Decided. Owner decision 448, 2026-12-03 (relayed to the porting session by its coordinator; `docs/porting/maps/4.4.md`, open question 1; `docs/HANDOFF.md`; ADR 0017).** A new Files table holds File, Attachment, Upload, Preview, File check, Allow this file, File limits and Usage. The words avoid every existing ban the schema guard enforces strictly:
- "Size" is an estimate's ban, so a file's length is a **byte count** (`byteCount`).
- "Plan" is the roadmap's ban, and there are no plans until 8.1, so a workspace's ceilings are **File limits**.
- "Release" is a milestone's ban, so lifting a hold is **"Allow this file"**.
- "Archive" is banned, so an archive file is called a ZIP or a compressed file in copy and never `archive` in an identifier.
- "Document" and "Doc" stay a page's bans, and "Evidence" is kept for 4.5's checklist evidence.
- "Asset" stays tldraw's word inside the canvas adapter (rule 5), and "Object" and "Bucket" stay inside the storage providers.

**"Attachment" is now a concept.** The Link row says "Attachment (an attachment is a file)", which keeps a link from being called an attachment; decision 448 gives the file its own row, and the Link row is unchanged.

**"Checking" is the shown word for `PENDING`**, so "Pending" is never shown for a file.

### Checklist words of sub-phase 4.5 — decided

**Decided. Owner decisions 466 (2026-12-03) and 545 (2026-12-10), both relayed to the porting session by its coordinator (`docs/porting/maps/4.5.md`, open question 1; `docs/HANDOFF.md`; ADR 0018). The run of a checklist is a **Checklist record**.** Decision 466 first chose option B, a single word, over the recommended A; decision 545 amended that word to A before any of it shipped, and the word decision 466 chose is now banned in the Checklist record row, beside Tour, Run and the rest: it is also the usual word for a product tour of an interface. The "Checklists" table gains Checklist, Checklist section, Check, Check result, Remark, Evidence, Checklist record, Sign-off and Opened from. The model is `ChecklistRecord` and its status enum `ChecklistRecordStatus`; the shown word is "Checklist record", shortened to "Record" only where the checklist is already named (the Checklists page's Records tab, a table's Record column). "Record" alone names nothing in code. The words avoid every strict ban: a check's note is a **Remark** ("Note" is Comment's and Page's ban, and the review step's response text and intake already say "Remark"), and the result values are `PASSED`, `FAILED` and `NOT_APPLICABLE` ("Pass" is the collaboration token's ban).

**"Pass" is now named.** The Check result row's UI label shows Pass, Fail and Not applicable, and the schema guard counts every word of a row's UI label as a named concept, so "Pass" moves from the strict list to the context-dependent one: the collaboration token's ban on it ("Pass") is held by review from now on, and `PASSED` is the one identifier spelling. **"Sign off" is used twice**, as "Approve" is: a reviewer signs off a review step (Review outcome) and a named member signs off a checklist section; the object always says which ("Sign off this review step", "Sign off section 2"), and a timesheet is still never signed off. **"Check" alone is a checklist's**: 4.4's malware check is always "File check" (its row on the 4.4 branch).

### Automation words of sub-phase 5.1 — decided

**Decided. Owner decision 615, 2026-12-11 (relayed to the porting session by its coordinator; `docs/porting/maps/5.1.md`, open question 4).** The Agents table's Automation rule row is amended to one trigger and one action (decision 612), and it gains the rows Rule status, Trigger, Condition, Action, Next rule and Otherwise rule, Execution, Runs as, Timeout and Execution limit. The words avoid every existing ban: "Chain" is banned in identifiers, so a rule's following rules are a **Next rule** and an **Otherwise rule** and the cascade is `rootExecutionId` and `depth`; "Run" is an agent run's, so one attempt is an **Execution**; "SLA" stays banned, so the watchdog's limit is a **Timeout**; "Budget" is an agent's spending limit and "Quota" a capacity ban, so the hourly bounds are **Execution limits**; "Pause" and "Disable" are the kill switch's bans, so a rule is **On** or **Off**, and the engine's stop is **On hold**. "Draft" stays a proposal's ban for agents and timesheets; a rule saved and never turned on is the rule status **Draft**, as the 5.1 map's model names it (`AutomationRuleStatus.DRAFT`, UI "Draft"). Two words the map spelled were changed in 5.1a because this table bans them schema-wide (`docs/porting/maps/5.1.md`, "Rules no decision names (5.1a, as built)"): the departed creator's bell is `AUTOMATION_AUTHOR_LEFT` ("Creator" is the Agent owner row's ban), and the hold for something the rule names that is gone is `SETTING_GONE` ("Target" is the Goal row's ban).

### API words of sub-phase 5.2 — decided

**Decided. Owner decision 652, 2026-12-12 (relayed; `docs/porting/maps/5.2.md`, question B12).** The words are API key, Scope and "Replace key" (5.2a), and Webhook, Delivery, Delivery log, "Send again", Signing secret and "Replace secret" (5.2c, whose rows joined this table with it, with "On hold"); never Token, PAT, Rotate, Hook, Subscription, Endpoint, Replay, Resend or Retry for these. Two code names follow: a key's ending by "Replace key" is the revoked reason `REPLACED` and its link is `replacesKeyId` (never "rolled"), and the scopes are written in the UI word where they are declared (`API_KEY_SCOPES`), as "Where code and UI differ" says. "Token" stays the word for what it already names (a form token, a collaboration token, a download token, a sign-in provider's token): the ban is for an API key only.

### Comment by email words of sub-phase 5.4 — decided

**Decided. Owner decision 717, 2026-12-17 (relayed; `docs/porting/maps/5.4.md`, question C20).** The words of 5.4 are Chat connection, Linked chat account, Chat channel, Item preview and Comment by email. Sub-phase 5.4d adds the Comment by email row to the "Views, intake and inbox" table; sub-phase 5.4a adds the Chat connection, Linked chat account and Item preview rows beside the webhook rows and the Team row's qualification. The Chat channel row joined with 5.4b, which built `ChatChannel`. "Reply" stays banned as a model name, and "Message" and "Thread" in identifiers: a reply by email is an `InboundCommentEmail`, the address an `EmailCommentAddress`.

### Import words of sub-phase 5.5 — decided

**Decided. Owner decision 741, 2026-12-17 (relayed; `docs/porting/maps/5.5.md`, question D23; ADR 0021).** The words are Import, Import source, Dry run, Staged copy, Imported entity, Mapping, Imported change, Undo import and "Import again", and the analytics' Arrival (decision 730); never Run, Job, Migration, Sync, Batch, Report, Preview, Snapshot, Rollback or Revert for these. "Run" stays an agent run's, so the page says "Import again", never "Re-run". The sources' own words stay inside their adapters (rule 5): no identifier says Issue, Sprint, Epic, Object, Site, Instance or Origin. The dry run's button is "Check the file" in 5.5a, whose one source is a file.

### How Islestone avoids inflect-compliance's two-vocabulary state

1. **Names are fixed before the first migration.** This ADR is signed before roadmap 1.3 and 2.1 write models.
2. **No aliases.** No `@@map` renames, no re-exported second names (the `IssueRepository = TaskRepository` shape), no second enum family for the same values.
3. **Ports translate in the same change** (rule 8).
4. **Prose follows code.** A rename changes comments, docs and the i18n catalogue in the same change. The `WorkItemRepository` comment that outlived its file is the example to avoid.
5. **If a rename is ever needed after data exists,** it is a planned two-deploy change. A temporary physical pin such as inflect-compliance's `@@map` is allowed only with an end date recorded in this ADR. Removing the pin is part of the same plan. The inflect-compliance lesson is real: under a rolling deploy, the pin is what keeps old containers working. What Islestone avoids is a pin, and the second name it keeps alive, with no end.

### Recommended enforcement

These checks are recommendations. Roadmap 1.1 or 2.1 adds them with the first model.

- A schema test over `prisma/schema/`: no model, enum, field or enum value uses a banned word for its concept, and no `@@map` or `@map` exists without an entry in this ADR.
- An ESLint rule over exported identifiers in `src/`: it refuses `Task`, `Issue`, `Ticket`, `Sprint` and the other names banned outright as type, class or function names. Integration adapters (`src/lib/integrations/<provider>/`), the MCP protocol layer and the SCIM layer are outside its scope, because there the external term is the correct one.
- A catalogue test over `messages/en.json`: no value uses a banned UI word, with the same adapter carve-out for `integrations.<provider>.*` keys.
- Each check is proved by a planted violation in its own test.

### Open questions for the owner

1. Workspace naming: W1, W2 or W3.
2. **Decided, 2026-11-18:** the `MEMBER` role keeps its name (M2). See "Roles".
3. "Status" or "State" as the UI label for a workflow state.
4. UI copy spelling: British or American English? The roadmap mixes both ("authorise", "Organization"). Identifiers follow this table either way.
5. The roadmap uses "workflows" for agent engine definitions (roadmap 2.1, 6.1). This ADR reserves "workflow" for team states. Recommendation: roadmap 6.1 names the engine's definitions when it starts; "Agent profile" is the candidate, after inflect-compliance's `AgentProfile` model (`prisma/schema/agentic.prisma` line 3469). It must not be "workflow" or "task".
6. Seeded default work item types for a new workspace. Recommendation: Feature, Bug, Chore. Avoid seeding types named Task, Issue or Ticket, so new users do not meet a banned word on day one. Question is not seeded; Settings offers it as a preset (roadmap 2.4b, owner decision 116, 2026-11-20).

## Consequences

- Every later ADR, prompt and pull request uses these words. ADR 0002 (work-item model) and ADR 0003 (assignee and delegate) are written in them.
- Roadmap prompts that use other words are read through this table. Examples: 2.5 "`Module` or milestone" is a Milestone; 2.6 "triage inbox" is Intake; 4.2 "whiteboards" are Canvases (since decision 401 a Whiteboard is the generic canvas kind) and its "notes, groups and flows" are Stickies, Frames and Connectors; 6.1 "workflows" are not workflows in this vocabulary (see the open questions).
- Under W1, the codebase holds two words for the workspace, at a declared boundary, with a guard. Under W2, the roadmap's preamble needs an amendment.
- The Member role shares its word with the concept of a member. Permission text and help text must always say "the Member role" or "any member".
- Roadmap 1.3 declares `Role` in the decided order, and 1.4 writes the permission set for the five roles. The 1.4 porting map's "MEMBER (or EDITOR)" alternatives resolve to `MEMBER`.
- Integration adapters must map external terms at their boundary. An importer from Jira (roadmap 5.5) reads "issues" and writes work items; nothing past the adapter says "issue".
- Users of other tools will meet different words: Linear's "issue", Jira's "sprint", Plane's "module". Onboarding and import screens (roadmap 5.5, 8.2) should show the mapping once.
- The words reserved for later phases constrain those phases' prompts. A later phase that needs a different word amends this ADR first.

## What would change this decision

- The owner chooses W2, or another option above that is still open. The table changes in the same amendment.
- User research shows that customers do not understand a chosen word. Before launch, a word can change at the cost of one migration. After launch it costs a planned two-deploy change.
- An external standard Islestone must follow (an MCP extension, an import format) fixes a different word for a concept. The adapter rule (rule 5) is the default answer; a change to the core word would be a deliberate choice.
- A concept splits in two. For example, if customers need different manual orders per view, "order" may need its own term.

## References

- Roadmap (`docs/ROADMAP.md`):
  - 2.2, idea 1 (agents are delegates, not assignees) and idea 4 (intake);
  - 3, principles 1 to 3;
  - 4 (global preamble: `tenantId`, `RequestContext`);
  - 1.3 (`Organization`, `Tenant`, `TenantMembership`, `OrgMembership`);
  - 1.4 (roles OWNER, ADMIN, MEMBER, GUEST, VIEWER);
  - 1.7 (sidebar: My Work, Inbox, Views);
  - 2.1, 2.4, 2.5, 2.6, 2.7;
  - 4.1, 4.2;
  - 6.1, 6.2, 6.3, 6.4.
- Islestone ADRs: `docs/adr/0001-code-provenance-and-licences.md` (D1 and the copy rule), `docs/adr/0002-work-item-model.md`, `docs/adr/0003-assignee-and-delegate.md`, `docs/adr/0004-authentication-path.md`.
- Islestone porting map: `docs/porting/maps/1.4.md` (role values, "Enums", and the owner decisions it asked for).
- inflect-compliance, read-only, at commit `5528464fc54a8681956f3b9ce23ca9c075f0420e`:
  - `prisma/schema/tasks.prisma` (lines 1, 5, 100–114);
  - `prisma/schema/enums.prisma` (lines 409–503, 458, 868–885);
  - `prisma/schema/agentic.prisma` (lines 20, 396, 3469);
  - `src/app-layer/domain/task-status.ts` (lines 2, 91);
  - `src/app-layer/repositories/IssueRepository.ts` (lines 1–16);
  - `messages/en.json` (lines 196, 449, 450);
  - `docs/implementation-notes/2026-08-12-task-vocabulary-and-executing-tests.md`;
  - `tests/integration/task-enum-db-mapping.test.ts`, `tests/unit/task-repository-seam.test.ts` (existence checked).
- Pattern reuse from inflect-compliance in this ADR: the lesson of the `@@map` pin and its rename note. Pattern only, no code copied.

## Amended in this repository

Added when the record moved here (owner decisions 807, 815, 817 to 820, 824, 835 and 842). Everything above is Islestone's text; this section wins where the two differ.

### Rules

- **Scope.** This vocabulary binds the module: files under a `pm` path, the `pm-*.prisma` schema files, the module's messages and `docs/pm/`. This repository's rules bind everything else. The two are opposite in places on purpose: this product's engine for compliance work has `Task`, never `WorkItem`, and the module has `WorkItem`, never `Task`.
- **Rule 3 holds.** No model, enum or column of the module is renamed with `@@map` or `@map`.
- **Rule 8** (ports translate on the way in) applies to a Platform pattern written again inside the module. It does not rename the Platform.
- **Rule 9, new.** Where module code calls the Platform, a Platform name is used as the Platform spells it: `Notification.message`, `RegisteredAgent`, `AgentProposal`, `WorkflowRun`. "Workflow" (rule 6) keeps its one meaning in the module's own names.
- **A name the client already has takes the prefix `Pm`** (the module map, rules for every module pull request). The table below lists them.

### Names that changed on the way in

| Above | Here | Why |
|---|---|---|
| `Comment` | `PmComment` | The Platform has a `Comment` |
| `InitiativeStatus` | `PmInitiativeStatus` | The same name exists |
| `AutomationRule`, `AutomationExecution` and their enums | `PmAutomationRule`, `PmAutomationExecution`, `PmAutomationRuleStatus`, `PmAutomationExecutionStatus`, `PmAutomationActionType` | The Platform has an automation engine of its own (decision 811) |
| `NotificationPreference` | `PmNotificationPreference` | The bell is the Platform's, which has `UserNotificationPreference`; the choices by type are the module's (decision 812) |
| `StorageProvider` | `FileStore` | The store is the Platform's; the enum says which one holds a file |
| Notification and email types, such as `WORK_ITEM_ASSIGNED` | `PM_WORK_ITEM_ASSIGNED` and so on | One list for every module (decision 842) |
| Permission domains, such as `work_items` and `pages` | `pm_work_items`, `pm_pages` and so on | A module key names its module |
| `TenantApiKey`, `TenantApiKeyProject` | The Platform's API key, with the module's `ApiKeyProjectLimit` | Decision 824 |
| `Agent`, `Proposal`, `AgentRun` | The Platform's `RegisteredAgent`, `AgentProposal`, `WorkflowRun` | The agent engine is the Platform's (decision 831) |
| `AgentSession`, `AgentActivity` | `DelegateSession`, `DelegateEntry` | A module's model may not be named as the agent engine's |

The Postgres schema is `pm` (decision 808), and so is the root of the module's pages and routes. The product's name is Islestone wherever a person reads it (decision 807).

### Words added since

A new concept of the module gets a row here before its first model or label.

| Term | Meaning | Model name | Shown as |
|---|---|---|---|
| Agent session | One engagement of one agent on one work item. | `DelegateSession`, `DelegateSessionStatus`, `DelegateInvocation` | Agent session |
| Entry | One thing written in an agent session, by the agent or the person who answers it. Written once. | `DelegateEntry`, `DelegateEntryKind` | Not shown as a noun |
| Agent budget | The most tokens a project's agent runs may use in a calendar month. | `Project.agentMonthlyTokenBudget` | Agent budget |
| Project status | What happened in a project in a period and what puts it at risk, worked out by code and not stored. | No model: a page | Status |
| Private project | A project that only its people and the module's Owners see. | `Project.isPrivate` | Private |
| Public link | An address that shows a project's roadmap, or one page, to anyone who has it, until a day somebody chose. | `PublicLink`, `TenantPublicLinkSettings` | Public link |
| Project member | A person who is in a project. It decides who sees the project while it is private, never what they may do there. | `ProjectMember` | People |
| Status report | A report on one period of a project: a draft until it is filed, then never changed. | `StatusReportDefinition`, `StatusReport`, `StatusReportSend`, `StatusReportFrequency` | Status reports |
| Plan | The milestones, work items and links an agent proposes for one project, approved as a whole. | A proposal of the Platform's; what it made: `PmPlanResult`, `PmPlanResultRecord` | Plan |
| Schedule change | New dates for the work items of one project, computed from what an agent says must hold, approved as a whole. | A proposal of the Platform's; no model | Schedule change |
| Proposal's result | What approving an agent's proposal made in the module. | `PmProposalResult` | Not shown as a noun |
| Knowledge source | One text of the module that search by meaning may find. | `KnowledgeSource` | Not shown as a noun |
| Automation event | An event kept until the rules that listen to it have run. | `AutomationEvent` | Not shown as a noun |
| First steps | What a new workspace usually needs first, on My Work: a project, a work item, people, an import, a view. Each is done when the thing exists. | The end of them for one person: `FirstStepsEnd` | First steps |
| Sample project | A small project that shows how work is kept here, made when somebody asks for it and deleted like any other. | `Project.isSample` | Sample project |
| Guest | A person of another company who is in one or more projects and in nothing else of the workspace. The module role above has meant this since 8.4f. | `Role.PROJECT_GUEST`, the module's `GUEST`; a `ProjectMember` with a level; `ProjectGuestInvite` while their invitation waits; `TenantGuestSettings` | Guest |
| Project role | What a guest may do in one project: read, comment or contribute, each with all of the one before it. The owner's question 38. | `ProjectMember.guestLevel` | Project role; "Can read", "Can comment", "Can contribute" |
| Firm | A company whose people work with a workspace: a guest's own, or the one a member is there for. It belongs to the workspace, not to a project, and is retired, never deleted. The word people read is the owner's question 38 and stands in one message for each place. | `Firm`; `FirmMember` (one row per person: one firm at most); `ProjectGuestInvite.firmId` while their invitation waits | Firm; "Ana · Acme" beside a name | Company (Organization's ban), Client, Customer, Supplier, Vendor (the compliance product's), Partner, Contractor |
| Waiting on a firm | The "Waiting on" field naming a firm and not one of its people, for an item whose next step is somebody's there, whoever it is. The field names one of the two, never both, and ends when the item closes. Not a status and not a relation: the item's own state stays what it is. | `WorkItem.waitingOnFirmId`; `WorkItemTransition.waitingOnFirmId` | Waiting on; "Waiting on Acme" | Blocked by (a relation's label), External, On hold, Pending |
