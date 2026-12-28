# Guests of a project

A guest is a person of another company who is in one or more projects and in nothing else of the workspace (part 8.4f). **Nobody can be one yet.** Every reader knows the role, and nothing gives it: inviting a guest, their own first page, their emails and the end of their access are 8.4g. Until then only a test writes the rows.

## The model

- **The membership** is `Role.PROJECT_GUEST`, a confined role of the Platform, like the External auditor and the Client. It holds no permission key, no custom role, no restricted access and no seat, and no act moves it into another role. Whoever becomes a member has their guest's membership removed first and is then invited.
- **In the module** they are `GUEST`, always and alone: a stored `GUEST` on anybody else's membership reads as no role, and the database refuses both.
- **In a project** they are a `ProjectMember` with a `guestLevel`. A member of the workspace has none, and a guest always has one; a trigger holds both. A guest is in a project whether it is private or open, and opening or closing the project to the workspace says nothing about them.

| Level | What it adds |
|---|---|
| `READ` | The project, its items, pages, checklist records and filed status reports |
| `COMMENT` | Comments on items and pages |
| `CONTRIBUTE` | Making and changing items, assigning them, links, relations, files |

A level is for the whole project (the owner's question 37). `PM_GUEST_LEVELS` and `KEYS_OF_LEVEL` in the file below are the one place that says so.

## What a guest may open

**A list, and everything else refuses:** `src/lib/modules/pm/contract/guest-routes.ts`. Each entry names a route and method, or a page, and the level it asks. Three gates read it, each by itself:

1. the edge (`checkProjectGuestAccess` in `src/lib/auth/guard.ts`): 403 `project_guest_scope`, or the guest's projects for a page;
2. the server (`getTenantCtx`): 403 `PROJECT_GUEST_SCOPE`. A listed request gets the keys of its level for that request, and `ctx.projectGuest` says which level it asks. `getLegacyCtx` refuses a guest always;
3. the frame of the pages (`appFrameRefusalHome`).

**The level is asked of the project.** A request sees only the projects where the guest has at least the level it asks (`policies/pm/project-visibility.ts`). So an edit in a project they may only read answers 404, as for a project they are not in, whatever they may do in another. A context that no listed request made (a job, an agent's run, an API key) sees no project of theirs.

## To add a route

A new route or page is closed to guests by itself. `tests/guards/pm-guest-routes.test.ts` fails until it is named: on the list with its level, or among what stays closed, with the reason. Before opening one, read what it answers as somebody of another company would.

## What a guest is told

- **People by name.** Those whom something in their projects names, and never an address or a picture. Whoever gave no name has none.
- **What is outside their projects** as a number, without a name: a blocker, a parent, a linked item. A status report leaves out the names of other projects.
- **Nothing of the workspace's own**, which belongs to no project: its pages, saved views, checklists and labels that their projects do not use.
- **No agent's name.** That an agent wrote a comment is said.
- **Live notices** of their projects alone, and of the kinds they may read.

They get nothing of workload, analytics, goals, cycles, the time of others, automations, webhooks, agents, the assistant, settings, exports or the search of the workspace.

## What holds it

| What | Test |
|---|---|
| Every route and page is open or closed by name | `tests/guards/pm-guest-routes.test.ts` |
| Everything outside the list refuses, over every route and page there is | `tests/unit/project-guest-edge-allowlist.test.ts`, `tests/unit/client-confinement-every-route.test.ts`, `tests/unit/project-guest-server-gates.test.ts` |
| Nothing gives the role | `tests/unit/project-guest-role-writers.test.ts` |
| Each write asks its project's level | `tests/integration/pm-guest-in-one-project.test.ts` |
| Every route against every role | `tests/integration/pm-permission-matrix.test.ts` |
| A guest of one project learns nothing of another | `tests/integration/pm-project-canary.test.ts` |
| What the database refuses | `tests/integration/project-guest-database-rules.test.ts` |
