/**
 * PM_PLAN_CHECKED_QUERIES (Islestone; module map, F3; Islestone's owner
 * decisions 168 and 830): every named query of the PM module whose plan the
 * module's perf run checks on the seeded database, and the repository methods
 * each one runs.
 *
 * A repository method under `src/app-layer/repositories/pm/` that reads one
 * of the module's guarded tables (`GUARDED_TABLES` in `./plan-capture.ts`) is
 * either named by a query here or carries a reason in `PM_PLAN_CHECK_EXEMPT`
 * (`tests/guards/pm-plan-checked-queries-coverage.test.ts`): a new list query
 * cannot avoid the check. `tests/pm-perf/plans.test.ts` holds one runner per
 * name, and fails on a name without a runner or a runner without a name.
 *
 * Each feature area adds its queries, with Islestone's budgets where it had
 * them (A2b the work items: each entry Islestone's of the same name, its
 * budgets unchanged; "detail: sub-items" is its "detail: sub-items and their
 * progress" without the progress, which lands with the counts; A5b the
 * list's sorts and field filters, Islestone's entries and budgets).
 *
 * Pure data (no imports), so the guard reads it without a database.
 *
 * `indexes`: each entry must be used by at least one of the query's
 * statements; `a|b` accepts either. `maxBuffers`: the shared buffers (hit
 * plus read) all its statements may touch on the 10k seed, so a plan that
 * uses the index but walks most of it is caught; `maxBuffers100k` the same on
 * the 100k seed, never below the 10k budget. A budget only goes down, but by
 * an owner decision. At another shape the buffers are reported, not judged.
 *
 * Copied from Islestone (`tests/perf/plan-checked-queries.ts`, its types and
 * rules), same licensor.
 */

export interface PlanCheckedQuery {
    name: string;
    /** `Class.method` of every repository method the query runs. */
    methods: readonly string[];
    indexes: readonly string[];
    maxBuffers: number;
    /** The same at 100k, judged by the nightly run, never below `maxBuffers`. */
    maxBuffers100k: number;
    /** The read locks its rows (`FOR UPDATE`), so it runs in a writable transaction. */
    locks?: true;
    /** Why no index is required, when `indexes` is empty (a reason, never "too hard"). */
    noIndexBecause?: string;
    /**
     * Tables this query may read whole at the 10k shape alone, where they are so
     * few disk pages that a sequential scan is the cheapest plan, and why. Every
     * other table, the indexes and the buffers are judged as ever.
     */
    smallAt10k?: { tables: readonly string[]; because: string };
    /** Indexes that must be searched on their searched column (`IndexCondition` in plan-capture.ts). */
    conditions?: ReadonlyArray<{ index: string; operator: string }>;
    /**
     * A finding reported and not yet fixed: the named check is held as
     * FAILING (`it.failing`), so the fix turns the run red until this marker
     * is removed and the check holds for good.
     */
    knownFinding?: { id: string; fails: 'conditions' | 'seqScans' };
}

export const PM_PLAN_CHECKED_QUERIES: readonly PlanCheckedQuery[] = [
    // ── The work items (A2b) ──
    { name: 'list: project, manual order', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_projectId_sortKey_id_idx'], maxBuffers: 700, maxBuffers100k: 800 },
    { name: 'list: project, by updated', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_projectId_updatedAt_id_idx'], maxBuffers: 500, maxBuffers100k: 500 },
    // ── The list sorts and field filters (A5b): Islestone's entries of the same names, its budgets unchanged ──
    { name: 'list: project, by created', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_projectId_createdAt_id_idx'], maxBuffers: 500, maxBuffers100k: 500 },
    { name: 'list: project, by due date', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_projectId_dueDate_id_idx'], maxBuffers: 850, maxBuffers100k: 950 },
    { name: 'list: project, by priority', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_projectId_priorityRank_id_idx'], maxBuffers: 750, maxBuffers100k: 900 },
    { name: 'list: project, by key', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_projectId_number_key'], maxBuffers: 1000, maxBuffers100k: 2100 },
    { name: 'list: workspace, two filters, by due date', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_dueDate_id_idx'], maxBuffers: 2600, maxBuffers100k: 2600 },
    { name: 'list: project, custom-field filter', methods: ['WorkItemRepository.list'], indexes: ['CustomFieldValue_tenantId_fieldId_optionId_idx'], maxBuffers: 2100, maxBuffers100k: 7400 },
    { name: 'list: project, sorted by a custom field', methods: ['WorkItemRepository.listByCustomField'], indexes: ['CustomFieldValue_tenantId_fieldId_optionId_idx'], maxBuffers: 5500, maxBuffers100k: 25000 },
    { name: 'list: project, second page (keyset)', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_projectId_sortKey_id_idx'], maxBuffers: 1500, maxBuffers100k: 1500 },
    { name: 'list: workspace, manual order', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_sortKey_id_idx'], maxBuffers: 850, maxBuffers100k: 950 },
    { name: 'list: project, label filter', methods: ['WorkItemRepository.list'], indexes: ['WorkItemLabel_tenantId_labelId_workItemId_idx'], maxBuffers: 1100, maxBuffers100k: 2800 },
    { name: 'list: the Deleted view', methods: ['WorkItemRepository.listDeleted'], indexes: ['WorkItem_tenantId_deletionId_idx|WorkItem_deletedAt_idx'], maxBuffers: 1800, maxBuffers100k: 4100 },
    { name: 'board: one column (by state)', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_projectId_stateId_sortKey_idx'], maxBuffers: 800, maxBuffers100k: 850 },
    // A13d, Islestone's entry and budgets.
    {
        name: 'my work: to review',
        methods: ['WorkItemRepository.list'],
        indexes: [],
        noIndexBecause: 'the seed holds no review rounds, so the planner rightly reads the reviewer tables whole; an index is named once the seed gains reviews at volume',
        maxBuffers: 200, maxBuffers100k: 16000,
    },
    { name: 'my work: assigned', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_assigneeId_sortKey_id_idx'], maxBuffers: 1000, maxBuffers100k: 1200 },
    { name: 'my work: created', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_createdByUserId_createdAt_idx'], maxBuffers: 1400, maxBuffers100k: 2000 },
    { name: 'my work: due soon', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_assigneeId_stateCategory_dueDate_idx|WorkItem_tenantId_assigneeId_sortKey_id_idx'], maxBuffers: 1600, maxBuffers100k: 1800 },
    { name: 'detail: the item', methods: ['WorkItemRepository.getById'], indexes: ['WorkItem_pkey|WorkItem_id_tenantId_key|WorkItem_id_projectId_tenantId_key'], maxBuffers: 100, maxBuffers100k: 100 },
    { name: 'detail: comments', methods: ['CommentRepository.list'], indexes: ['PmComment_tenantId_workItemId_createdAt_idx'], maxBuffers: 100, maxBuffers100k: 100 },
    { name: 'detail: sub-items', methods: ['WorkItemRepository.listSubItems'], indexes: ['WorkItem_tenantId_parentId_sortKey_idx'], maxBuffers: 100, maxBuffers100k: 100 },
    { name: 'detail: the subtree and ancestors', methods: ['WorkItemRepository.liveSubtree', 'WorkItemRepository.subtreeHeight', 'WorkItemRepository.ancestors'], indexes: ['WorkItem_tenantId_parentId_sortKey_idx'], maxBuffers: 150, maxBuffers100k: 150 },
    { name: 'placement: sort keys around a position', methods: ['WorkItemRepository.lastSortKey', 'WorkItemRepository.nextSortKeyAfter', 'WorkItemRepository.prevSortKeyBefore', 'WorkItemRepository.liveSortKeysAmong'], indexes: ['WorkItem_tenantId_projectId_sortKey_id_idx'], maxBuffers: 100, maxBuffers100k: 100 },
    // ── Jobs: the purge and the rebalance (A2d), Islestone's budgets ─────
    { name: 'job: the purge sweep', methods: ['WorkItemRepository.purgeableIds'], indexes: ['WorkItem_deletedAt_idx'], maxBuffers: 150, maxBuffers100k: 1500 },
    // Any `(tenantId, projectId, …)` index serves it, and they cost the same: Islestone's list of them, whole.
    { name: 'job: a purged project', methods: ['WorkItemRepository.projectItemIds'], indexes: ['WorkItem_tenantId_projectId_sortKey_id_idx|WorkItem_tenantId_projectId_number_key|WorkItem_tenantId_projectId_createdAt_id_idx|WorkItem_tenantId_projectId_updatedAt_id_idx|WorkItem_tenantId_projectId_dueDate_id_idx|WorkItem_tenantId_projectId_priorityRank_id_idx|WorkItem_tenantId_projectId_stateId_sortKey_idx'], maxBuffers: 400, maxBuffers100k: 1600 },
    { name: 'job: the sort-key rebalance', methods: ['WorkItemRepository.projectsNeedingRebalance', 'WorkItemRepository.orderedPageIncludingDeleted'], indexes: ['WorkItem_tenantId_projectId_sortKey_id_idx|WorkItem_tenantId_projectId_stateId_sortKey_idx', 'WorkItem_tenantId_projectId_sortKey_id_idx'], maxBuffers: 500, maxBuffers100k: 3100 },
    // A12c, Islestone's entry and budgets (its first index was its own `(tenantId, stateCategory, dueDate)`, which no later read here needs).
    { name: 'job: due reminders', methods: ['WorkItemRepository.dueCandidates'], indexes: ['WorkItem_tenantId_dueDate_id_idx|WorkItem_tenantId_projectId_dueDate_id_idx'], maxBuffers: 150, maxBuffers100k: 1300 },
    // A12e, Islestone's entry and budgets.
    { name: 'job: the daily digest', methods: ['WorkItemRepository.digestDueItems'], indexes: ['WorkItem_tenantId_assigneeId_stateCategory_dueDate_idx|WorkItem_tenantId_dueDate_id_idx'], maxBuffers: 1100, maxBuffers100k: 5400 },
    { name: 'deletion: a deletion group', methods: ['WorkItemRepository.idsOfDeletion'], indexes: ['WorkItem_tenantId_deletionId_idx'], maxBuffers: 100, maxBuffers100k: 100 },
    // A6a, Islestone's budgets ("counts: cycles"; its cycle and milestone deletes' entry, cut to the cycle's).
    { name: 'counts: cycles', methods: ['WorkItemRepository.countsByCycle', 'WorkItemRepository.cycleIdsInUse'], indexes: ['WorkItem_tenantId_cycleId_stateCategory_idx'], maxBuffers: 1100, maxBuffers100k: 1800 },
    // A6b, Islestone's budgets: the rollover's page reads beside the delete's
    // (its "cycle and milestone deletes: their items"), and the burn-up's two reads.
    { name: "cycles: the burn-up's items and rows", methods: ['WorkItemTransitionRepository.itemIdsEverInCycle', 'WorkItemTransitionRepository.transitionsOf'], indexes: ['WorkItemTransition_tenantId_cycleId_workItemId_idx', 'WorkItemTransition_tenantId_workItemId_at_idx|WorkItemTransition_tenantId_cycleId_workItemId_idx'], maxBuffers: 4500, maxBuffers100k: 45000 },
    { name: 'cycle delete: its items', methods: ['WorkItemRepository.idsInCycleIncludingDeleted', 'WorkItemRepository.rolloverCandidates'], indexes: ['WorkItem_tenantId_cycleId_stateCategory_idx'], maxBuffers: 2400, maxBuffers100k: 4400 },
    // A7a, Islestone's budgets ("counts: milestones"; the milestone half of its
    // "cycle and milestone deletes: their items").
    { name: 'counts: milestones', methods: ['WorkItemRepository.countsByMilestone'], indexes: ['WorkItem_tenantId_milestoneId_stateCategory_idx'], maxBuffers: 250, maxBuffers100k: 950 },
    { name: 'milestone delete: its items', methods: ['WorkItemRepository.idsInMilestoneIncludingDeleted'], indexes: ['WorkItem_tenantId_milestoneId_stateCategory_idx'], maxBuffers: 2400, maxBuffers100k: 4400 },
    // A16a, Islestone's budgets: the goal purge's unlinked items and progress over its two paths. The seed holds
    // no goals, as Islestone's does not, so the goal paths name one no item names.
    { name: "job: the goal purge's unlinked items", methods: ['WorkItemRepository.lockItemsNamingGoals'], locks: true, indexes: ['WorkItem_tenantId_goalId_stateCategory_idx'], maxBuffers: 10, maxBuffers100k: 50 },
    { name: 'counts: progress, the project path', methods: ['WorkItemRepository.countsByProjects'], indexes: ['WorkItem_progress_project_path'], maxBuffers: 10, maxBuffers100k: 100 },
    { name: 'counts: progress, the direct goal path', methods: ['WorkItemRepository.countsByGoals'], indexes: ['WorkItem_tenantId_goalId_stateCategory_idx'], maxBuffers: 10, maxBuffers100k: 50 },
    // A16e, Islestone's budget: the roadmap's one aggregate over every project, for every bar and count.
    { name: 'roadmap: the aggregate (every project, both paths)', methods: ['WorkItemRepository.roadmapAggregate'], indexes: ['WorkItem_progress_project_path', 'WorkItem_tenantId_goalId_stateCategory_idx'], maxBuffers: 2000, maxBuffers100k: 20000 },
    // A16b, Islestone's budgets: the goal and initiative filters as the usecase resolves them, and the ancestry.
    { name: 'list: goal filter (project path or own goal)', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_sortKey_id_idx|WorkItem_tenantId_projectId_sortKey_id_idx'], maxBuffers: 1700, maxBuffers100k: 3000 },
    { name: 'list: initiative filter', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_projectId_sortKey_id_idx|WorkItem_tenantId_sortKey_id_idx'], maxBuffers: 700, maxBuffers100k: 750 },
    { name: 'detail: the ancestry (one statement)', methods: ['WorkItemRepository.ancestry'], indexes: ['WorkItem_pkey|WorkItem_id_tenantId_key|WorkItem_id_projectId_tenantId_key'], maxBuffers: 50, maxBuffers100k: 50 },
    // A10a: the "Waiting on" filter naming a person, Islestone's budgets for the same read
    // (its "my work: waiting on me", whose `me` section arrives with its area).
    { name: 'list: workspace, waiting on a person', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_waitingOnUserId_stateCategory_dueDate_idx'], maxBuffers: 200, maxBuffers100k: 550 },
    // A7c2: "Save as template" reads a project's open top-level items (Islestone's budgets).
    { name: 'templates: open items of a project', methods: ['WorkItemRepository.openItemsForTemplate'], indexes: ['WorkItem_tenantId_parentId_sortKey_idx|WorkItem_tenantId_projectId_sortKey_id_idx'], maxBuffers: 1700, maxBuffers100k: 3400 },
    // ── The timeline (A15): Islestone's entry of its 3.1b and its budgets; its relation reads and the walk of
    // what an item pushes are named here too, where Islestone exempts the walk. A whole project is read, so any
    // index that leads with the project serves it, as for a purged one ──
    { name: 'timeline: scope, count and context', methods: ['WorkItemRepository.listForTimeline', 'WorkItemRepository.countForTimeline', 'WorkItemRepository.timelineContextRows'], indexes: ['WorkItem_tenantId_projectId_sortKey_id_idx|WorkItem_tenantId_projectId_number_key|WorkItem_tenantId_projectId_stateId_sortKey_idx|WorkItem_tenantId_projectId_updatedAt_id_idx', 'WorkItem_pkey|WorkItem_id_tenantId_key|WorkItem_id_projectId_tenantId_key'], maxBuffers: 2000, maxBuffers100k: 6300 },
    { name: 'timeline: what an item pushes', methods: ['WorkItemRelationRepository.liveBlocksReach'], indexes: ['WorkItemRelation_tenantId_fromId_type_toId_key', 'WorkItem_pkey|WorkItem_id_tenantId_key|WorkItem_id_projectId_tenantId_key'], maxBuffers: 1000, maxBuffers100k: 1000 },
    // ── The calendar (A17): a month grid's 42 days, its count and the undated items; Islestone's entries of its
    // 3.3a and their budgets ──
    { name: 'calendar: workspace, a month grid', methods: ['WorkItemRepository.listForCalendar', 'WorkItemRepository.countForCalendar', 'WorkItemRepository.countWithoutDueDate'], indexes: ['WorkItem_tenantId_dueDate_id_idx|WorkItem_tenantId_projectId_dueDate_id_idx'], maxBuffers: 5200, maxBuffers100k: 40000 },
    { name: 'calendar: project, a month grid', methods: ['WorkItemRepository.listForCalendar', 'WorkItemRepository.countWithoutDueDate'], indexes: ['WorkItem_tenantId_projectId_dueDate_id_idx'], maxBuffers: 1000, maxBuffers100k: 10000 },
    // ── Analytics (A22a): twelve weeks of the workspace's and a project's record; Islestone's entries of its 3.6a and
    // their budgets. Its "one project" held an eighth of its seed's items, so an eighth is asked for here too. Its
    // filter entry also names an index that covers a work item's id, which this schema does not have ──
    { name: 'analytics: completions in a window, workspace', methods: ['WorkItemTransitionRepository.completionsPerDay', 'WorkItemTransitionRepository.windowCounts'], indexes: ['WorkItemTransition_completions', 'WorkItemTransition_creations', 'WorkItemTransition_tenantId_workItemId_at_idx'], maxBuffers: 100000, maxBuffers100k: 1000000 },
    { name: 'analytics: completions in a window, one project', methods: ['WorkItemTransitionRepository.completionsPerDay'], indexes: ['WorkItemTransition_completions'], maxBuffers: 3000, maxBuffers100k: 60000 },
    { name: 'analytics: the first start of completed items', methods: ['WorkItemTransitionRepository.completionDurations'], indexes: ['WorkItemTransition_completions', 'WorkItemTransition_tenantId_workItemId_at_idx'], maxBuffers: 5500, maxBuffers100k: 110000 },
    { name: 'analytics: flow over a project', methods: ['WorkItemTransitionRepository.flowItemIds', 'WorkItemTransitionRepository.flowDeltas'], indexes: ['WorkItemTransition_tenantId_projectId_at_idx', 'WorkItemTransition_tenantId_workItemId_at_idx'], maxBuffers: 10500, maxBuffers100k: 210000 },
    { name: 'analytics: the age of started items', methods: ['WorkItemTransitionRepository.startedItemsByFirstStart'], indexes: ['WorkItemTransition_tenantId_workItemId_at_idx'], maxBuffers: 2000, maxBuffers100k: 40000 },
    // Islestone's check filters by a label alone and asks for its covering index (`WorkItem_tenantId_id_covering`, its
    // decision 499, made for rows its item text doubled). This seed writes narrow rows and gives one workspace ten
    // elevenths of a 510-page table, so for a label on every twelfth item the planner reads the table (529 buffers)
    // with that index or without it (both measured, 2026-12-22): the index was not added. The check asks the label
    // with an assignee, which must come from an index; the label alone is written down in the module map (A22a).
    { name: 'analytics: counts now and a filter on current values', methods: ['WorkItemRepository.countsByCategory', 'WorkItemRepository.idsMatchingCurrentValues'], indexes: ['WorkItemLabel_tenantId_labelId_workItemId_idx'], maxBuffers: 950, maxBuffers100k: 62000 },
    // A22b, Islestone's entry and budgets: time waiting over a project's twelve weeks.
    { name: 'analytics: waits over a project', methods: ['WorkItemTransitionRepository.waitSpans'], indexes: ['WorkItemTransition_tenantId_projectId_at_idx', 'WorkItemTransition_tenantId_workItemId_at_idx'], maxBuffers: 27000, maxBuffers100k: 540000 },
    // A14: the calendars the timeline reads, one team's and every team's (Islestone's entry and budget).
    {
        name: 'timeline: working calendars',
        methods: [],
        indexes: [],
        noIndexBecause:
            'a workspace holds one calendar per team and its holidays (at most 500 each): a sequential scan of a few pages is the cheapest plan at every workspace size; the budget holds it small',
        maxBuffers: 100,
        maxBuffers100k: 100,
    },
    // ── Pages and the tree (A24), Islestone's entries of its 4.1a and their budgets, but for the subtree's ──
    // Either index for a project tree's children, as Islestone found: the partial one and the plain one (with
    // `deletedAt IS NULL` as a filter) cost the same for one parent's range, so the planner keeps either.
    { name: "pages: a tree's top level (a project)", methods: ['PageRepository.children', 'PageRepository.childCounts'], indexes: ['Page_live_project_tree|Page_tenantId_projectId_parentId_sortKey_idx'], maxBuffers: 30, maxBuffers100k: 290 },
    { name: "pages: a page's subpages", methods: ['PageRepository.children', 'PageRepository.childCounts'], indexes: ['Page_live_project_tree|Page_tenantId_projectId_parentId_sortKey_idx'], maxBuffers: 40, maxBuffers100k: 120 },
    { name: "pages: the workspace's tree, top level", methods: ['PageRepository.children', 'PageRepository.childCounts'], indexes: ['Page_live_workspace_tree'], maxBuffers: 35, maxBuffers100k: 105 },
    { name: 'pages: the breadcrumb (one statement)', methods: ['PageRepository.chainUp'], indexes: ['Page_pkey|Page_id_tenantId_key|Page_id_projectId_tenantId_key'], maxBuffers: 30, maxBuffers100k: 30 },
    // Islestone's budget is 100, twice the 49 buffers its seed's draw measured. Here the seed's deepest page is under a
    // top-level page of 49 pages, and the walk is one index range and one heap page a page: 139 for the walk, 148 with
    // the breadcrumb that finds its top (10k, 2026-12-22). The budget is twice that, by the same rule; the plan is the same.
    { name: 'pages: a subtree (delete, move)', methods: ['PageRepository.subtree'], indexes: ['Page_tenantId_parentId_idx'], maxBuffers: 300, maxBuffers100k: 1000 },
    { name: "pages: a tree's Deleted list", methods: ['PageRepository.listDeletedRoots'], indexes: ['Page_tenantId_projectId_parentId_sortKey_idx'], maxBuffers: 50, maxBuffers100k: 500 },
    // A26a: what pages name (`scripts/pm-seed-scale/references.ts`), Islestone's entries and budgets (its issue #137).
    {
        name: 'pages: "Mentioned in pages" (the most named item)',
        methods: ['PageItemMentionRepository.pagesNaming'],
        indexes: ['PageItemMention_tenantId_workItemId_idx'],
        // 45 buffers at 10k, 2026-12-22: the item's 34 rows by the index, then the pages hashed.
        smallAt10k: { tables: ['Page'], because: "every page of the 10k workspaces is 31 disk pages, fewer than the item's 34 pages cost by their key" },
        maxBuffers: 350,
        maxBuffers100k: 2000,
    },
    // A26b, Islestone's entry and budgets: the busy page's comments at the panel's bound (`scripts/pm-seed-scale/page-comments.ts`).
    { name: "pages: a page's comments", methods: ['PageCommentRepository.listForPage'], indexes: ['PmComment_tenantId_pageId_createdAt_idx'], maxBuffers: 400, maxBuffers100k: 450 },
    // Measured at 10k: 315, of which 297 are the items (each id probed by its key: two index pages and the item's own page) and the rest
    // the caller's projects and what is read with an item. The 100k budget is an estimate: a key one level deeper, a page more for each id.
    { name: 'refs: work items (100 ids)', methods: ['WorkItemRepository.refsByIds'], indexes: ['WorkItem_pkey|WorkItem_id_tenantId_key'], maxBuffers: 330, maxBuffers100k: 450 },
    // A19c and A19d: time, Islestone's entries and budgets.
    { name: "time: a person's week", methods: ['TimeEntryRepository.listForPerson'], indexes: ['TimeEntry_tenantId_userId_workDate_idx'], maxBuffers: 300, maxBuffers100k: 900 },
    {
        name: "time: a day's total and the running timer",
        methods: ['TimeEntryRepository.dayTotal', 'TimeEntryRepository.running'],
        // A20b: or the totals' index, which holds every column a day's sum reads.
        indexes: ['TimeEntry_tenantId_userId_workDate_idx|TimeEntry_window_totals_idx', 'TimeEntry_one_timer_per_person|TimeEntry_tenantId_userId_workDate_idx'],
        maxBuffers: 50,
        maxBuffers100k: 150,
    },
    { name: "time: an item's total and first page", methods: ['TimeEntryRepository.itemTotals', 'TimeEntryRepository.itemPage'], indexes: ['TimeEntry_tenantId_workItemId_workDate_idx'], maxBuffers: 50, maxBuffers100k: 100 },
    // A20a: a week's sums (a submit, a decision, the status line) and a page of the weeks to approve, Islestone's budgets.
    { name: "time: a week's sums", methods: ['TimeEntryRepository.weekSums'], indexes: ['TimeEntry_tenantId_userId_workDate_idx|TimeEntry_window_totals_idx'], maxBuffers: 250, maxBuffers100k: 750 },
    // A20b: Time totals over a quarter, by person and by project, and the count a refusal names, each from the
    // totals' index alone; the lines a rates holder's amounts are priced from read the table for the frozen rates.
    {
        name: 'time: totals of a quarter by person and by project',
        methods: ['TimeEntryRepository.totals', 'TimeEntryRepository.countTotalsGroups'],
        indexes: ['TimeEntry_window_totals_idx'],
        maxBuffers: 1_700,
        maxBuffers100k: 16_000,
    },
    {
        name: "time: a quarter's priced lines",
        methods: ['TimeEntryRepository.amountLines'],
        indexes: ['TimeEntry_tenantId_projectId_workDate_idx|TimeEntry_tenantId_userId_workDate_idx|TimeEntry_tenantId_workItemId_workDate_idx|TimeEntry_window_totals_idx'],
        maxBuffers: 1_250,
        maxBuffers100k: 12_500,
    },
    // A20d: the export's entries and the people of a week's reminder, Islestone's entries and budgets.
    {
        name: "time: a month's export",
        methods: ['TimeEntryRepository.forExport'],
        indexes: ['TimeEntry_tenantId_projectId_workDate_idx|TimeEntry_tenantId_userId_workDate_idx|TimeEntry_tenantId_workItemId_workDate_idx|TimeEntry_window_totals_idx'],
        maxBuffers: 1_250,
        maxBuffers100k: 12_500,
    },
    { name: 'time: who the Monday reminder asks', methods: ['TimeEntryRepository.whoRecordedIn'], indexes: ['TimeEntry_tenantId_userId_workDate_idx|TimeEntry_window_totals_idx'], maxBuffers: 350, maxBuffers100k: 3_500 },
    // A21b: workload, Islestone's entries (an over-capacity cell's ways to rebalance read every member's counted work
    // through the same read), the first two with its budgets unchanged (measured at 10k: 1,063 and 2,891).
    {
        name: 'workload: open assigned items of every member over 12 weeks',
        methods: ['WorkItemRepository.listForWorkload', 'WorkItemRepository.workloadUnplacedCounts'],
        indexes: ['WorkItem_tenantId_projectId_number_key|WorkItem_tenantId_teamId_stateCategory_sortKey_idx|WorkItem_tenantId_assigneeId_stateCategory_dueDate_idx'],
        maxBuffers: 4_200,
        maxBuffers100k: 42_000,
    },
    {
        name: 'workload: one person, two weeks',
        methods: ['WorkItemRepository.listForWorkload', 'WorkItemRepository.workloadUnplacedCounts'],
        indexes: ['WorkItem_tenantId_assigneeId_stateCategory_dueDate_idx'],
        maxBuffers: 7_600,
        maxBuffers100k: 54_000,
    },
    // Islestone's budgets are 5,100 and 51,000. Postgres 16 descends the index once for every id of the array (about
    // 3.7 buffers an item with its entries): 9,887 measured at 10k for 2,693 counted items, about half as much again
    // allowed. 100k NOT MEASURED: about 17,000 counted items there, 63,000 at the same rate, about twice that allowed.
    { name: 'workload: the time on the counted items', methods: ['TimeEntryRepository.totalsForItems'], indexes: ['TimeEntry_tenantId_workItemId_workDate_idx'], maxBuffers: 15_000, maxBuffers100k: 126_000 },
    // `TimeOff` is not a guarded table, so the check names no method; its runner is the one statement capacity is read
    // from. Islestone's budgets unchanged (measured at 10k: 32).
    {
        name: 'workload: capacity and time-off dates in a window',
        methods: [],
        indexes: [],
        noIndexBecause: "the seed's 700 dates of time off fill 22 pages, which the planner rightly reads whole; `TimeOff_tenantId_userId_day_key` serves the read once the table is larger, and its budget bounds the read until then",
        maxBuffers: 100,
        maxBuffers100k: 500,
    },
    { name: "time: a page of weeks' sums", methods: ['TimeEntryRepository.sumsForWeeks'], indexes: ['TimeEntry_tenantId_userId_workDate_idx'], maxBuffers: 6_000, maxBuffers100k: 9_000 },
];

/** A repository method that reads a guarded table and is not a list query, with why. */
export const PM_PLAN_CHECK_EXEMPT: Readonly<Record<string, string>> = {
    'WorkItemRepository.keysOf':
        "Not a list read: the keys of at most two items by primary key, an intake request's accepted item and merge target (A8).",
    'WorkItemRepository.keyTitlesByIds':
        "Not a list read: the time export's items (at most 50,000) by primary key, the ids a sub-select's array so that each is probed by its key; the export's own check reads the entries (A20d).",
    'WorkItemRepository.recurrenceSource':
        "Not a list read: a repeat's source item, one row by primary key, as the nightly job finds it (A7d).",
    'WorkItemRepository.occurrenceExists':
        "Not a list read: one rule's item for one date, on the partial unique `WorkItem_recurrence_occurrence_key` (A7d).",
    'TeamRepository.countItemsInState':
        "Not a list read: a workflow state's delete counts the items in one state (live and deleted) before it moves them, on `WorkItem_tenantId_stateId_idx` (A2a).",
    'WorkItemRepository.lockPurgeBatch':
        'Not a list read: a purge batch (at most 500 ids) and the rows naming one of them as a parent, by primary key and `WorkItem_tenantId_parentId_sortKey_idx`, locked (A2d).',
    'ReviewRepository.itemsInStateRequiringReview':
        "Not a list read: it runs only inside a state's delete that moves its items into a Done state, and reads the ones whose type requires review on `WorkItem_tenantId_stateId_idx` (A13b).",
    'WorkItemRepository.lockInState':
        "Not a list read: a workflow state's delete locks the items in one state in id order, on `WorkItem_tenantId_stateId_idx` (A2a).",
    'WorkItemRepository.lockForWrite':
        'Not a list read: locks named items by primary key, in id order, before a write that touches several (A2a).',
    'WorkItemRepository.findVisible': 'Not a list read: one item by primary key (the write gate) (A2b).',
    'WorkItemRepository.findVisibleByIds': "Not a list read: the items a person's week of time names, by primary key (at most the week's 1,000 entries) (A19c).",
    'TimeEntryRepository.get': 'Not a list read: one time entry by primary key, before a change or a delete (A19c).',
    'TimeEntryRepository.anyInProject': "Not a list read: an existence probe, one row, on `TimeEntry_tenantId_projectId_workDate_idx` (the purge's choice of a tombstone, A20f).",
    'WorkItemRepository.findDeletedForRestore': 'Not a list read: one item by primary key, before a restore (A2b).',
    'WorkItemRepository.findByNumber': 'Not a list read: one item by the unique (tenantId, projectId, number), a key lookup (A2b).',
    'WorkItemRepository.lockParentForKeyShare': 'Not a list read: one row by primary key, read FOR KEY SHARE before a create under it (A2b).',
    'WorkItemRepository.sortKeysOf': 'Not a list read: the given ids by primary key, at most the ids a placement names (A2b).',
    'WorkItemRepository.deletedOutside': "Not a list read: the given ids by primary key, a restore's check of its group's parents (A2b).",
    'CommentRepository.get': "Not a list read: one comment by primary key, scoped to its item, before an edit or a delete (A2c).",
    'CommentRepository.getWithBody': "Not a list read: one comment by primary key, scoped to its item: the marked answer pinned on the detail (A10c).",
    'WorkItemRepository.listByIds': 'Not a list read: the rows of at most 100 ids the caller locked, by primary key (a move, a bulk act) (A2b).',
    'WorkItemRepository.listForFanOut': "Not a list read: the items one write touched (at most a bulk act's 100), by primary key, for the bells written after it (A12b).",
    'WorkItemRepository.projectsOfLiveItems': "Not a list read: the items a page of bells names, by primary key, for the daily digest's check of what each person may still see (A12e).",
    'WorkItemRelationRepository.visibleIds': "Not a list read: which of at most 200 relation ends the reader may see, by primary key (A2b).",
    'WorkItemMemberRepository.lockItemsNamingMember':
        "Not a list read: it runs only inside a member's removal, twice, and locks the items assigned to one person on `WorkItem_tenantId_assigneeId_stateCategory_dueDate_idx`, those that wait on them on `WorkItem_tenantId_waitingOnUserId_stateCategory_dueDate_idx` and those a person value names on `CustomFieldValue_tenantId_userId_idx` (A1, A5a, A10a).",
    'PageRepository.getAny': 'Not a list read: one page by primary key, the gate of every page read and write (A24).',
    'PageRepository.lockForWrite': 'Not a list read: the given pages by primary key, locked in id order (A24).',
    'PageRepository.recordProjectScopeNotices': "Not a list read: the ids of one project's live pages on `Page_live_project_tree`, at most 2,000, when the project is archived, deleted or restored, for its change notices (A25).",
    'PageCommentRepository.get': 'one comment by primary key, narrowed to its page (a write reads the row it changed, A26b)',
    'PageCommentRepository.lock': 'one comment by primary key, narrowed to its page, locked FOR UPDATE (a reply locks its root; an edit, a delete or a resolution the comment, A26b)',
    'PageCommentRepository.liveReplyIds': "one root's live replies on PmComment_tenantId_parentCommentId_idx, at most PAGE_COMMENT_REPLIES_MAX (A26b)",
    'PageRepository.refsByIds': "Not a list read: the titles of the page ids a chips' batch, an item's links or a page of bells names (at most 100), by primary key; at 10k the planner reads the 31 disk pages of `Page` instead, which is cheaper (A26a).",
    'PageRepository.siblingKeys': 'Not a list read: at most two named siblings by primary key, a placement (A24).',
    'PageRepository.neighbourKey': "Not a list read: one row, the nearest live sibling key of one parent, on `Page_live_project_tree` or `Page_live_workspace_tree` (A24).",
    'PageRepository.keyTaken': "Not a list read: an existence probe, one row, among one parent's live children: a restore's placement (A24).",
    'PageRepository.ofDeletion': 'Not a list read: one delete group on `Page_tenantId_deletionId_idx`, a restore, at most PAGE_SUBTREE_CAP (A24).',
    'PageRepository.purgeableGroups': "Not a list read: the nightly purge's deleted pages of one workspace past the window, grouped by delete group, at most ten groups (A24).",
    'PageRepository.idsOfGroups': "Not a list read: the nightly purge's named delete groups on `Page_tenantId_deletionId_idx` (A24).",
    'PageRepository.siblingGroupsNeedingRebalance': "Not a list read: the nightly rebalance's probe for a key past 64 characters in one workspace's pages (no index serves length()), at most 500 groups (A24).",
    'PageRepository.siblingsInOrder': "Not a list read: the nightly rebalance's one sibling group in order, deleted rows included, on `Page_tenantId_projectId_parentId_sortKey_idx` (A24).",
    'PageRepository.searchTitles':
        "The move dialog's parent search: a plain title match over one workspace's live pages, at most 50, until the module's search (A11, A27) brings Islestone's `search_page_titles` and its trigram and full-text indexes, whose plan check joins with them (A24).",
};

/** The buffer budget a query is judged by at `shape`, or `null` where buffers are only reported. */
export function bufferBudgetAt(q: PlanCheckedQuery, shape: string): number | null {
    if (shape === '10k') return q.maxBuffers;
    if (shape === '100k') return q.maxBuffers100k;
    return null;
}
