# Live updates

How a change one person makes reaches the other people's open pages: content-free change notices, the stream that carries them, and the views that read again. The rules are owner decisions 421 to 442, 482, 487, 497 and 498, recorded in [ADR 0005](adr/0005-data-sync-strategy.md) §3 to §5. Presence ("Here now") does not travel here: it is in [collaboration.md](collaboration.md).

The words are [ADR 0006](adr/0006-vocabulary.md)'s: a **change notice** and the **change-notice stream**. "Live updates" is prose and copy ("Updates paused"), never a status value.

## Change notices

A notice names what changed and nothing else (decision 428): a kind, ids, an operation, a version, never a title, a name, a body or a value. The one schema is `src/lib/pm/live/notice-schema.ts`, strict, at most 512 characters a notice:

| Kind | Who records it |
|---|---|
| `access` | the Platform's access changes: a role, a module role, a deactivation, a removal, a revoked session, a changed password |
| `workItem`, `workItemOrder`, `workItemPart` | every write that changes what an item shows; its order; one of its sections (comments, activity, watchers, links, relations, labels, review, fields, sub-items) |
| `resync` | more than 50 item notices for one project in one transaction, or a workspace over its rate |
| `project`, `cycle`, `milestone`, `savedView` | their writes; a project's view carries its project, which the hub reads and takes out |
| `page`, `pageTree` | a page deleted, moved, or whose tree's access changed; its comments or files changed; a tree changed. A project's page carries its project, as a view does |
| `notification` | a bell for one person |
| `checklist`, `checklistRecord` | a checklist saved or archived; a record, its results, evidence, sign-offs or PDF |
| `automationRule` | a rule made, changed, held, turned on or off, or archived |

## Recording and publishing (decision 427)

- **One collector a transaction.** The module's transaction wrappers (`runInPmContext` in `src/lib/pm/db-context.ts`) open one; writers call `recordNotice`. A read's wrapper refuses a notice.
- **After the commit** the collector (`src/lib/pm/live/collector.ts`) coalesces what it holds, applies the workspace's rate (100 a second, bursts of 300; the excess becomes one `resync` a project) and publishes through the one function that may, `publishChangeNotices`, on the workspace's Redis channel `pm:notices:<tenantId>`. A rolled-back transaction publishes nothing.
- **Jobs publish too**, through the same wrappers.
- **A failure never fails the write.** A notice is a hint: a lost one is caught by the next read.

`tests/guards/pm-change-notice-seams.test.ts` holds that a write of a noticed table records its notice.

## The stream (decisions 424, 425, 437 and 439)

`GET /pm/change-notices` (Server-Sent Events) is the caller's own stream: `pm.view`, a signed-in person (an API key or an agent is a 403 `NOT_A_PERSON`) and a sign-in session (`src/app-layer/usecases/pm/change-notice-stream.ts`).

- **One Redis subscriber a process** (`src/app-layer/usecases/pm/change-notice-hub.ts`). Each notice is written only to the streams it may reach (`src/lib/pm/live/notice-filter.ts`): the module key of its kind, the project's visibility, and a person's own `access` and bell notices.
- **Access.** An `access` notice ends its person's streams, and the client asks again. Every minute the streamed people of each workspace are resolved again; a person who is gone, or whose keys or role changed, has their stream ended.
- **Renewal.** A stream lives 15 minutes and is renewed, so a revoked session is refused at the reconnect.
- **Caps** (`src/lib/pm/live/open-notice-streams.ts`): 10 a person in a workspace, 500 a workspace, 2,000 a process; past one the answer is 429 `STREAM_CAP`.
- **Shutdown** ends every stream, and the clients reconnect.

The metric is `pm.live.notices`, by kind and outcome, with no workspace or person in it.

## The client (decisions 425, 431 and 432)

- **One stream a tab** (`LiveUpdatesProvider`, `src/components/pm/live/live-updates.tsx`), opened by the module's layout, so no other product's page opens one. It closes after the tab has been hidden for five minutes and opens again when the tab is shown. `tests/guards/pm-change-notice-client-seam.test.ts` keeps `EventSource` to it.
- **Catching up.** After a gap the module's reads are made again, spread over three seconds. The planned 15-minute renewal is not a gap. A change of the person's own access refreshes the page as well.
- **Refused.** The notice that a person's access changed can be lost with the connection. So when the browser gives up on a stream that was open once, the client asks the same address for the status alone. A 403 or 404 refreshes the page once and ends the asking. A 401 ends it too, and the app's own notice offers the sign-in, so nothing being typed is lost. Any other answer, or none (a 429, a restart, a lost network), is only retried.
- **"Updates paused"** shows after 30 seconds without the stream.

A notice is never data: what changed is read again under the reader's own key and visibility.

## The rows read (decision 430)

`GET /pm/work-items/rows?ids=` (`pm_work_items.view`, at most 100 ids) answers the list's own rows, each `access: 'read'` or `'none'`, alike for a missing, a deleted and an invisible item. The list's `ids` parameter asks a list which of a batch it holds; it is not a filter of a saved view.

## The live views (decisions 429 to 431)

| View | Does |
|---|---|
| The work-item lists, the board, the timeline, the calendar | places the one changed row where it belongs; a list that cannot tell (free text, watching, the current cycle) asks its own route for those ids alone |
| An open item | reads itself and the section that changed |
| The Deleted lists, cycles, milestones, saved views, the page tree, a page's breadcrumb, comments, files and item chips | read again |
| Checklists and their records | read again; the editor of a checklist does not, because its save names the version it started from |
| The bell and the Inbox | read again |
| The view configuration (projects, cycles, milestones) | refreshed, once a second at most |

**Not live**: workload, analytics, time, goals and the Roadmap page, settings, and a page's versions. <!-- docs-accuracy-allow: Roadmap is a page of the module --> A cycle's and a milestone's counts follow their own notices, not each item's (decision 497). They read again on focus.

**Nothing typed is lost.** A title or a description being edited keeps its text and the version it began from, so saving over somebody else's change is refused with a conflict, never silent. A notice for an item this tab is writing waits for that write.

The placing code is `src/components/pm/work-items/data/live-work-items.ts` and `live-place.ts`; `tests/unit/pm/live/live-place.test.ts` holds that what is placed equals what a new read would show.
