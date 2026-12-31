# Guests of a project

A guest is a person of another company who is in one or more projects and in nothing else of the workspace. They are invited to a project by its Owner or Admin, have a place of their own, and are shown out on the same page (parts 8.4f and 8.4g).

**Three switches, each off until somebody opens it:** the deployment's `PM_PROJECT_GUESTS` (unset is closed in production), the workspace's own, which only an Owner of the module turns on, and the invitation itself. While either of the first two is off, nobody is invited, no invitation opens anything, and a guest who is there sees no project. Ending access needs no switch.

## The model

- **The membership** is `Role.PROJECT_GUEST`, a confined role of the Platform, like the External auditor and the Client. It holds no permission key, no custom role, no restricted access and no seat, and no act moves it into another role. Whoever becomes a member has their guest's membership removed first and is then invited.
- **In the module** they are `GUEST`, always and alone: a stored `GUEST` on anybody else's membership reads as no role, and the database refuses both.
- **In a project** they are a `ProjectMember` with a `guestLevel`. A member of the workspace has none, and a guest always has one; a trigger holds both. A guest is in a project whether it is private or open, and opening or closing the project to the workspace says nothing about them.
- **An invitation that waits** is Platform's `TenantInvite`, with one `ProjectGuestInvite` for each project it opens.
- **The workspace's choice** is `TenantGuestSettings`: the switch, and the levels a project may give.

| Level | What it adds |
|---|---|
| `READ` | The project, its items, pages, checklist records and filed status reports |
| `COMMENT` | Comments on items and pages |
| `CONTRIBUTE` | Making and changing items, assigning them, links, relations, files |

A level is for the whole project (the owner's question 37). `PM_GUEST_LEVELS` and `KEYS_OF_LEVEL` in the file below are the one place that says so.

## Inviting

On the project's page about its people (`/pm/projects/<key>/people`). The rules are in `src/app-layer/usecases/pm/project-guests.ts`, and who may in `src/app-layer/policies/pm/guests.ts`.

- **Who.** An Owner or Admin of the module who sees the project, signed in as a person. Never an API key, an agent or a job. A Member who may add colleagues to a private project lets nobody in from outside.
- **One invitation for an address.** It is Platform's: bound to the address, used once, good for seven days, counted in the shared budget of invitations an hour. A second project for the same address joins the one that waits, under a new link.
- **Somebody who is a guest already** gets the project at once, and an email that says so. **Somebody of the workspace** is refused: they are added to the project's people instead. A guest who was deactivated has to be removed on the Members page first: a project does not undo what an administrator of the workspace did.
- **How many.** 50 in a project and 200 in a workspace, waiting invitations among them; where the module is bought by the seat, five for each paid seat of the organization (decision 860). `src/lib/pm/guests/config.ts` holds the numbers.
- **Their files** take at most a tenth of the workspace's file space each (`GUEST_FILE_SHARE`, there too), or one guest could fill it for everybody (413 `GUEST_FILE_LIMIT_REACHED`). It is asked as an upload starts, under the counter's lock, and of a guest alone. What they removed counts until its purge, as it does for the workspace.
- **What it opens is asked when it is used**, not when it was sent (`guest-invitation.ts`): the project is there, the level is still given, and whoever offered it could offer it now. An Admin who left takes the invitations they sent with them. Where nothing opens, nobody becomes a member.
- **The email** names who invites, the project, the workspace and the level, and nothing of the project itself. When none could be sent, the link is shown to the inviter once.

An audit firm's workspace admits no guest.

## Another level, and the end

Both are on the same page. A new level counts from the guest's next request, and they get an email about it.

**Ending says first what it ends:** what they are assigned, watch, review and are waited on for. The project is closed to them in the act; the job of `project-outsiders.ts` then takes them off what they hold, and runs once more after three minutes for a write that was under way (below). Run while guests are turned off, it takes every guest of that project off, since none of them sees it then. **With their last project they leave the workspace**, in the same transaction and by the function that removes a member. Removing them on the Members page is that function, and ends every project. A deactivated guest keeps their places on the list and sees nothing, and comes back only by being removed and invited again. An access review that revokes a guest deactivates them, and none may give them another role.

**A write that was under way as access ended is kept.** A request reads what its person sees once, in the transaction that writes, and nothing makes it wait for the end, nor the end for it: that would be one more lock on every write of everybody, on the project's row they all share. So an item, a comment or an upload's last byte that was sent a moment before the end may be committed a moment after it, and the audit log, whose entry is each transaction's last act, then tells it after the end. It is what the person could have done a second earlier: the row's own time is before the end, what they sent is read by the project's people and no longer by them, the job takes their name off as above, and their next request finds no project. Nothing that would let anybody in goes this way: whoever puts somebody in a project, invites a guest, makes a public link or moves something holds the project's row and is asked again. `tests/integration/pm-guest-writes-under-way.test.ts` holds the first half of this, `pm-project-access-races.test.ts` and `pm-public-links.test.ts` the second.

`app_user` may insert and delete a `ProjectMember` and never update one, so another level is a row in place of a row, with the day they came kept. Every act is one entry of the audit log with ids and no address.

## Their own place

After signing in they land on their projects, in `GuestFrame` (`src/components/guest/`): the workspace's name, their projects, their work items, their Inbox, the language, their account. No product menu, no search of the workspace, no assistant.

- **A page offers what the level gives in its project.** A page's own request only reads, so its offers are asked of the guest's level (`guest-offers.ts`), by project: on a list of several, what each of them gives, and on an item, what its own project gives.
- **What is closed is not drawn.** Components ask `useIsGuest()`. Behind it stands `onlyListedReads`: in their frame a read that is not on the list below is not sent.
- **They always owe a code**, as a Client does: `ALWAYS_ASKED_ROLES` in `src/lib/auth/workspace-mfa.ts` is the one place that says so.
- **Notices:** an item assigned to them, one that waits for them, a mention, a due date and what they watch, in the Inbox and by email, with their own choices about each. No daily digest, no answer by email, and nobody's address in a text. A notice about a project they are no longer in is not shown.
- **Once their access has ended**, an old link leads to `/no-tenant`, which says so and whom to ask.

## Firms

A firm (8.4h) is one name a workspace keeps for a company its people come from, used by all its projects: `Firm`, and `FirmMember` for who is from which. A guest or a member is from one or from none. `src/app-layer/usecases/pm/firms.ts` is the one writer, the page is `/admin/pm/firms`.

- **Who.** Whoever may invite a guest manages firms: `pm_projects.manage_members`, signed in as a person. The settings page is read with `pm_admin.view`, and names a guest only to somebody who sees a project they are in.
- **The name is a customer's text**, encrypted under the workspace's key. `nameHash` holds what may not be there twice, compared without capitals, spaces and marks that nobody sees. An audit entry says the firm's id.
- **It gives nothing.** No access, level or seat is asked of a firm. A guest's firm is said on their invitation or later.
- **Retired, never deleted**, so that an item's history can name it. A retired one is offered nowhere new.
- **Shown** beside a name among a project's people, on the Members page and in the pickers of people. A guest reads the firm of those they see and never the list, whose routes are closed to them.

**An item waits on a firm** in its one field "Waiting on", in a person's place: `WorkItem.waitingOnFirmId` beside `waitingOnUserId`, of which the database admits one. The rules stand in [work-items.md](work-items.md). A guest reads it on the items they see and neither sets nor ends it (`FIRM_WAIT_GUEST`): it is what the workspace says about their own company, and its figures count the time.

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
- **Nothing of the workspace's own**, which belongs to no project: its pages, saved views, checklists and labels that their projects do not use. Another team's status, label or cycle, named by its id, is answered as an id that nobody has; whoever is of the workspace reads every team's and is told whose it is.
- **No agent's name.** That an agent wrote a comment, made an item or was asked something is said, as "an agent", on the page, in the bell and in the mail.
- **Live notices** of their projects alone, and of the kinds they may read.

They get nothing of workload, analytics, goals, cycles, the time of others, automations, webhooks, agents, the assistant, settings, exports or the search of the workspace.

## What holds it

| What | Test |
|---|---|
| Every route and page is open or closed by name | `tests/guards/pm-guest-routes.test.ts` |
| Everything outside the list refuses, over every route and page there is | `tests/unit/project-guest-edge-allowlist.test.ts`, `tests/unit/client-confinement-every-route.test.ts`, `tests/unit/project-guest-server-gates.test.ts` |
| The one writer of the role and of a level | `tests/unit/project-guest-role-writers.test.ts` |
| Inviting, the level, the end, the limits and the hostile cases below | `tests/integration/pm-project-guests.test.ts` |
| Each write asks its project's level | `tests/integration/pm-guest-in-one-project.test.ts` |
| Every route against every role | `tests/integration/pm-permission-matrix.test.ts` |
| A guest of one project learns nothing of another | `tests/integration/pm-project-canary.test.ts` |
| Firms, and a wait on one | `tests/integration/pm-firms.test.ts`, `tests/integration/pm-firm-tables.test.ts` |
| What the database refuses | `tests/integration/project-guest-database-rules.test.ts`, `tests/integration/pm-project-guest-tables.test.ts` |
| Every page they have asks only for what is on the list, and leads nowhere else | `tests/rendered/pm-guest-area.test.tsx` |

## What was tried against it

| What somebody tries | What happens |
|---|---|
| An invitation is forwarded, and somebody signs in with another address | They are refused, the invitation is used up, and whoever invited is asked for a new one |
| One address is invited twice at once, at two levels | One after the other: one invitation waits, with the later level and link |
| Two are invited to the last free place | One of them is refused |
| A level is lowered while a write is on its way | That write finishes as if it had come a moment before. The next is refused |
| The project becomes private | Nothing changes for its guests |
| It is archived | They read it, and nobody new is invited |
| It is deleted | They see it no more. A restored one is theirs again. Once it is deleted for good their place goes with it, and a guest it leaves with no project stays a member who sees nothing: the Members page shows "0 projects", and somebody removes them there |
| A guest of two workspaces | Each has its own membership, levels and end |
| A link from an email, after the access ended | The page that says it has ended |
| The inviter loses their role, their seat or their sight of the project before the invitation is used | It opens nothing of theirs, and the list says so beside it. With the seat back it opens the project again, while the invitation lasts |
| The first sign-in is with Google, Microsoft or a password | The address has to be the invited one, whichever way it was proved |
| An item moves to another project | Whoever moves it is told first how many guests gain it and lose it |

## Not built

Writing pages, labels, choosing to watch an item and answering a review are for members. A guest downloads no PDF of a record or a report and drags nothing on a board, a timeline or a calendar. There is no bell for another level, only the email. A firm has no level, no invitation of its own and no figures that add its people up: it is a name (8.4h).
