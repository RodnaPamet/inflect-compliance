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
    /** The same at 100k, judged when the checks are run at that shape (the nightly run is at 10k), never below `maxBuffers`. */
    maxBuffers100k: number;
    /** The read locks its rows (`FOR UPDATE`), so it runs in a writable transaction. */
    locks?: true;
    /** The query deletes or changes what it finds, so it runs in a writable transaction that is rolled back: the next run reads the same rows (A41a). */
    deletes?: true;
    /** Why no index is required, when `indexes` is empty (a reason, never "too hard"). */
    noIndexBecause?: string;
    /** Indexes that must be searched on their searched column (`IndexCondition` in plan-capture.ts). */
    conditions?: ReadonlyArray<{ index: string; operator: string }>;
    /**
     * A finding reported and not yet fixed: the named check is held as
     * FAILING (`it.failing`), so the fix turns the run red until this marker
     * is removed and the check holds for good.
     */
    knownFinding?: { id: string; fails: 'conditions' | 'seqScans' };
    /**
     * Over its budget since the seed gained rows the budget was measured
     * without, and reported (A41a; three of its five came back within theirs
     * in A41d). A budget goes up by an owner decision alone, so the budget
     * stays as it is, the report shows it exceeded, and the check holds the
     * query to `upTo` until the owner decides.
     */
    overBudget?: { upTo: number; because: string };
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
    { name: 'list: project, sorted by a custom field', methods: ['WorkItemRepository.listByCustomField', 'WorkItemRepository._rowsInOrder'], indexes: ['CustomFieldValue_tenantId_fieldId_optionId_idx'], maxBuffers: 5500, maxBuffers100k: 25000 },
    { name: 'list: project, second page (keyset)', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_projectId_sortKey_id_idx'], maxBuffers: 1500, maxBuffers100k: 1500 },
    { name: 'list: workspace, manual order', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_sortKey_id_idx'], maxBuffers: 850, maxBuffers100k: 950 },
    { name: 'list: project, label filter', methods: ['WorkItemRepository.list'], indexes: ['WorkItemLabel_tenantId_labelId_workItemId_idx'], maxBuffers: 1100, maxBuffers100k: 2800 },
    { name: 'list: the Deleted view', methods: ['WorkItemRepository.listDeleted'], indexes: ['WorkItem_tenantId_deletionId_idx|WorkItem_deletedAt_idx'], maxBuffers: 1800, maxBuffers100k: 4100 },
    { name: 'board: one column (by state)', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_projectId_stateId_sortKey_idx'], maxBuffers: 800, maxBuffers100k: 850 },
    // A13d, Islestone's entry and budgets.
    {
        name: 'my work: to review',
        methods: ['WorkItemRepository.list'],
        indexes: ['WorkItemReviewer_asked_idx', 'WorkItemReviewStep_open'],
        maxBuffers: 200, maxBuffers100k: 16000,
        overBudget: { upTo: 1200, because: 'the budget was measured on empty review tables; the 79 items waiting on the person cost 317 to read, a page of 51 their labels 125, and each has an open round whose step and reviewers are shown, 408 (A41d)' },
    },
    { name: 'my work: assigned', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_assigneeId_sortKey_id_idx'], maxBuffers: 1000, maxBuffers100k: 1200 },
    { name: 'my work: created', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_createdByUserId_createdAt_idx'], maxBuffers: 1400, maxBuffers100k: 2000 },
    { name: 'my work: due soon', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_assigneeId_stateCategory_dueDate_idx|WorkItem_tenantId_assigneeId_sortKey_id_idx'], maxBuffers: 1600, maxBuffers100k: 1800 },
    { name: 'detail: the item', methods: ['WorkItemRepository.getById', 'WorkItemBesideRepository.detailsOf'], indexes: ['WorkItem_pkey|WorkItem_id_tenantId_key|WorkItem_id_projectId_tenantId_key'], maxBuffers: 100, maxBuffers100k: 100 },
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
    // A36a: a workspace's and a project's rule on a due date.
    { name: 'job: automation rules on a due date', methods: ['WorkItemRepository.dueForAutomation'], indexes: ['WorkItem_tenantId_dueDate_id_idx|WorkItem_tenantId_projectId_dueDate_id_idx'], maxBuffers: 150, maxBuffers100k: 1300 },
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
    // 8.4h: the same filter naming a firm, held to the person's budgets.
    { name: 'list: workspace, waiting on a firm', methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_waitingOnFirmId_stateCategory_dueDate_idx'], maxBuffers: 200, maxBuffers100k: 550 },
    // 6.3b: the "Delegate" filter naming an agent, and its options, which read an entry for each item handed over.
    // Measured at 10k: 216, 94 and, below, 341. The 100k budgets are estimates.
    { name: "list: workspace, an agent's items", methods: ['WorkItemRepository.list'], indexes: ['WorkItem_delegated', 'DelegateSession_live_item'], maxBuffers: 450, maxBuffers100k: 550 },
    { name: 'list: the agents in use', methods: ['WorkItemRepository.delegateIdsInUse'], indexes: ['WorkItem_delegated'], maxBuffers: 200, maxBuffers100k: 2000 },
    // 6.3b: the waiting sessions, the oldest question first, then their items' rows by id.
    { name: 'my work: an agent asks you', methods: ['WorkItemRepository.listByQuestion', 'WorkItemRepository._rowsInOrder'], indexes: ['DelegateSession_awaiting', 'WorkItem_pkey|WorkItem_id_tenantId_key|WorkItem_id_projectId_tenantId_key|WorkItem_tenantId_id_covering|WorkItem_search_live_ids'], maxBuffers: 700, maxBuffers100k: 4500 },
    // 6.3a: what an agent's tool lists and what the job walks, both by the partial index of the live sessions.
    { name: 'agent: the sessions it holds', methods: ['DelegateRepository.liveOfAgent'], indexes: ['DelegateSession_live_agent'], maxBuffers: 100, maxBuffers100k: 700 },
    { name: 'job: the live agent sessions', methods: ['DelegateRepository.livePage'], indexes: ['DelegateSession_live_agent'], maxBuffers: 100, maxBuffers100k: 700 },
    // 6.3c: what the job stops each quarter of an hour. The seed has none, as nearly every workspace at nearly every moment: the index is empty then, and the read costs a page.
    { name: 'job: the runs to stop', methods: ['DelegateRepository.runsToStop'], indexes: ['DelegateSession_run_to_stop'], maxBuffers: 20, maxBuffers100k: 20 },
    // A7c2: "Save as template" reads a project's open top-level items (Islestone's budgets).
    { name: 'templates: open items of a project', methods: ['WorkItemRepository.openItemsForTemplate'], indexes: ['WorkItem_tenantId_parentId_sortKey_idx|WorkItem_tenantId_projectId_sortKey_id_idx'], maxBuffers: 1700, maxBuffers100k: 3400 },
    // ── The timeline (A15): Islestone's entry of its 3.1b and its budgets; its relation reads and the walk of
    // what an item pushes are named here too, where Islestone exempts the walk. A whole project is read, so any
    // index that leads with the project serves it, as for a purged one, and the context rows are probed by their ids on
    // a key or, at 100k, on the covering index, the same probe ──
    { name: 'timeline: scope, count and context', methods: ['WorkItemRepository.listForTimeline', 'WorkItemRepository.countForTimeline', 'WorkItemRepository.timelineContextRows'], indexes: ['WorkItem_tenantId_projectId_sortKey_id_idx|WorkItem_tenantId_projectId_number_key|WorkItem_tenantId_projectId_stateId_sortKey_idx|WorkItem_tenantId_projectId_updatedAt_id_idx', 'WorkItem_pkey|WorkItem_id_tenantId_key|WorkItem_id_projectId_tenantId_key|WorkItem_tenantId_id_covering|WorkItem_search_live_ids'], maxBuffers: 2000, maxBuffers100k: 6300 },
    // The item's probe by id may take `WorkItem_search_live_ids` (A11a), the partial index of live items: the same probe
    // by key on a smaller index (Islestone's owner decision 548). Measured at 10k: 16 buffers.
    { name: 'timeline: what an item pushes', methods: ['WorkItemRelationRepository.liveBlocksReach'], indexes: ['WorkItemRelation_tenantId_fromId_type_toId_key', 'WorkItem_pkey|WorkItem_id_tenantId_key|WorkItem_id_projectId_tenantId_key|WorkItem_search_live_ids'], maxBuffers: 1000, maxBuffers100k: 1000 },
    // 7.5b: whether the items a proposed schedule change rests on still have the versions they had, probed by id on a key or on
    // the partial index of live items. Measured at 10k (2026-12-26): 284 buffers. By key it costs the same at 100k, not measured.
    { name: 'schedule change: the versions it rests on (100 ids)', methods: ['WorkItemRepository.versionsOf'], indexes: ['WorkItem_pkey|WorkItem_id_tenantId_key|WorkItem_id_projectId_tenantId_key|WorkItem_tenantId_id_covering|WorkItem_search_live_ids'], maxBuffers: 450, maxBuffers100k: 450 },
    // ── The calendar (A17): a month grid's 42 days, its count and the undated items; Islestone's entries of its
    // 3.3a and their budgets ──
    { name: 'calendar: workspace, a month grid', methods: ['WorkItemRepository.listForCalendar', 'WorkItemRepository.countForCalendar', 'WorkItemRepository.countWithoutDueDate'], indexes: ['WorkItem_tenantId_dueDate_id_idx|WorkItem_tenantId_projectId_dueDate_id_idx'], maxBuffers: 5200, maxBuffers100k: 40000 },
    { name: 'calendar: project, a month grid', methods: ['WorkItemRepository.listForCalendar', 'WorkItemRepository.countWithoutDueDate'], indexes: ['WorkItem_tenantId_projectId_dueDate_id_idx'], maxBuffers: 1000, maxBuffers100k: 10000 },
    // ── Calendar sync (A18a): a member's open assigned items in the push window, their count and their projects;
    // Islestone's entry of its 3.3b and its budgets ──
    { name: "calendar sync: a member's items and projects", methods: ['WorkItemRepository.listAssignedForCalendarSync', 'WorkItemRepository.countAssignedForCalendarSync', 'WorkItemRepository.projectsWithOpenAssigned'], indexes: ['WorkItem_tenantId_assigneeId_stateCategory_dueDate_idx'], maxBuffers: 7500, maxBuffers100k: 75000 },
    // ── Analytics (A22a): twelve weeks of the workspace's and a project's record; Islestone's entries of its 3.6a and
    // their budgets ──
    { name: 'analytics: completions in a window, workspace', methods: ['WorkItemTransitionRepository.completionsPerDay', 'WorkItemTransitionRepository.windowCounts'], indexes: ['WorkItemTransition_completions', 'WorkItemTransition_creations', 'WorkItemTransition_tenantId_workItemId_at_idx'], maxBuffers: 100000, maxBuffers100k: 1000000 },
    { name: 'analytics: completions in a window, one project', methods: ['WorkItemTransitionRepository.completionsPerDay'], indexes: ['WorkItemTransition_completions'], maxBuffers: 3000, maxBuffers100k: 60000 },
    { name: 'analytics: the first start of completed items', methods: ['WorkItemTransitionRepository.completionDurations'], indexes: ['WorkItemTransition_completions', 'WorkItemTransition_tenantId_workItemId_at_idx'], maxBuffers: 5500, maxBuffers100k: 110000 },
    { name: 'analytics: flow over a project', methods: ['WorkItemTransitionRepository.flowItemIds', 'WorkItemTransitionRepository.flowDeltas'], indexes: ['WorkItemTransition_tenantId_projectId_at_idx', 'WorkItemTransition_tenantId_workItemId_at_idx'], maxBuffers: 10500, maxBuffers100k: 210000 },
    { name: 'analytics: the age of started items', methods: ['WorkItemTransitionRepository.startedItemsByFirstStart'], indexes: ['WorkItemTransition_tenantId_workItemId_at_idx'], maxBuffers: 2000, maxBuffers100k: 40000 },
    // Islestone's covering index (its decision 499), added with migration 20270111100000 once this seed wrote items as wide
    // as Islestone's: 3,261 buffers at 10k without it, 411 with it (2026-12-22).
    { name: 'analytics: counts now and a filter on current values', methods: ['WorkItemRepository.countsByCategory', 'WorkItemRepository.idsMatchingCurrentValues'], indexes: ['WorkItemLabel_tenantId_labelId_workItemId_idx', 'WorkItem_tenantId_id_covering'], maxBuffers: 950, maxBuffers100k: 62000 },
    // A22b, Islestone's entry and budgets: time waiting over a project's twelve weeks.
    { name: 'analytics: waits over a project', methods: ['WorkItemTransitionRepository.waitSpans'], indexes: ['WorkItemTransition_tenantId_projectId_at_idx', 'WorkItemTransition_tenantId_workItemId_at_idx'], maxBuffers: 27000, maxBuffers100k: 540000 },
    // 7.4a: a project's status over twelve weeks: what came in and left, the due dates that moved and since when they are
    // recorded, and the blocked items with their blockers. Measured at 10k (2026-12-25): 8,806, 871 and 2,810 buffers.
    // The moved due dates read 871 or 3,005 by the plan Postgres happened to pick until they had an index of their own
    // (f6, 2026-12-26): 892 with it at 10k; at 100k, on a seed of the items and their record alone, 5,806 (14,590 without).
    { name: "status: a project's items in and out", methods: ['WorkItemTransitionRepository.projectPlaceChanges'], indexes: ['WorkItemTransition_tenantId_projectId_at_idx', 'WorkItemTransition_tenantId_workItemId_at_idx'], maxBuffers: 16000, maxBuffers100k: 320000 },
    { name: "status: a project's moved due dates", methods: ['WorkItemTransitionRepository.dueDateMoves', 'WorkItemTransitionRepository.dueDatesRecorded'], indexes: ['WorkItemTransition_due_date_moves', 'WorkItemTransition_tenantId_projectId_at_idx'], maxBuffers: 1800, maxBuffers100k: 12000 },
    { name: "status: a project's blocked items", methods: ['WorkItemRelationRepository.blockedItems', 'WorkItemRelationRepository.openBlockersOf'], indexes: ['WorkItemRelation_tenantId_toId_type_idx'], maxBuffers: 5600, maxBuffers100k: 112000 },
    // A23a, Islestone's three entries and budgets: the first recorded row a project of the workspace, the open items of
    // the largest project (its decision 557's probe) and that project's completions over 64 weeks (52 and the window).
    { name: "forecast: the history's first recorded row, the workspace", methods: ['WorkItemTransitionRepository.firstRecordedAt'], indexes: ['WorkItemTransition_tenantId_projectId_at_idx'], maxBuffers: 100, maxBuffers100k: 1000 },
    { name: 'forecast: the open items per project', methods: ['WorkItemRepository.openCountsByProject'], indexes: ['WorkItem_progress_project_path'], maxBuffers: 350, maxBuffers100k: 7000 },
    { name: "forecast: the record's completions of a project", methods: ['WorkItemTransitionRepository.completionSpanRows'], indexes: ['WorkItemTransition_completions', 'WorkItemTransition_tenantId_workItemId_at_idx'], maxBuffers: 5000, maxBuffers100k: 100000 },
    // A23b, Islestone's entry and budgets. `DashboardRepository.list` reads no guarded table, so the coverage guard asks
    // for no method here; its runner calls it.
    {
        name: "dashboards: a person's list",
        methods: [],
        indexes: [],
        noIndexBecause: "a workspace's dashboards are a few pages (at most 50 a person; the seed writes none): a sequential scan is the cheapest plan, and the budget holds it small",
        maxBuffers: 50,
        maxBuffers100k: 50,
    },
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
    // ── Pages and the tree (A24), Islestone's entries of its 4.1a and their budgets ──
    // Either index for a project tree's children, as Islestone found: the partial one and the plain one (with
    // `deletedAt IS NULL` as a filter) cost the same for one parent's range, so the planner keeps either.
    { name: "pages: a tree's top level (a project)", methods: ['PageRepository.children', 'PageRepository.childCounts'], indexes: ['Page_live_project_tree|Page_tenantId_projectId_parentId_sortKey_idx'], maxBuffers: 30, maxBuffers100k: 290 },
    { name: "pages: a page's subpages", methods: ['PageRepository.children', 'PageRepository.childCounts'], indexes: ['Page_live_project_tree|Page_tenantId_projectId_parentId_sortKey_idx'], maxBuffers: 40, maxBuffers100k: 120 },
    { name: "pages: the workspace's tree, top level", methods: ['PageRepository.children', 'PageRepository.childCounts'], indexes: ['Page_live_workspace_tree'], maxBuffers: 35, maxBuffers100k: 105 },
    { name: 'pages: the breadcrumb (one statement)', methods: ['PageRepository.chainUp'], indexes: ['Page_pkey|Page_id_tenantId_key|Page_id_projectId_tenantId_key'], maxBuffers: 30, maxBuffers100k: 30 },
    { name: 'pages: a subtree (delete, move)', methods: ['PageRepository.subtree'], indexes: ['Page_tenantId_parentId_idx'], maxBuffers: 100, maxBuffers100k: 1000 },
    { name: "pages: a tree's Deleted list", methods: ['PageRepository.listDeletedRoots'], indexes: ['Page_tenantId_projectId_parentId_sortKey_idx'], maxBuffers: 50, maxBuffers100k: 500 },
    // A26a: what pages name (`scripts/pm-seed-scale/references.ts`), Islestone's entries and budgets (its issue #137).
    {
        name: 'pages: "Mentioned in pages" (the most named item)',
        methods: ['PageItemMentionRepository.pagesNaming'],
        indexes: ['PageItemMention_tenantId_workItemId_idx'],
        maxBuffers: 350,
        maxBuffers100k: 2000,
    },
    // A26b, Islestone's entry and budgets: the busy page's comments at the panel's bound (`scripts/pm-seed-scale/page-comments.ts`).
    { name: "pages: a page's comments", methods: ['PageCommentRepository.listForPage'], indexes: ['PmComment_tenantId_pageId_createdAt_idx'], maxBuffers: 400, maxBuffers100k: 450 },
    // Islestone's budgets are 300 and 290, on Postgres 17, which reads the ids of one array in one walk of the index. Postgres 16
    // walks it from the root for every id: three index pages and the item's own, 402 measured at 10k and 404 at 100k (2026-12-22).
    // The budget was 330 while the seed held 11,000 items and the index was two levels deep; `WorkItem_pkey` alone still is at
    // 10k, 300 buffers, but the planner prefers an index that holds the workspace too, and at 100k it is three levels deep as
    // well. Any of the three is the same probe by key (Islestone's decision 548 accepts its own such index).
    // Or `WorkItem_search_live_ids` (A11a), as above; measured at 10k on it: 402 buffers, inside the same budget.
    { name: 'refs: work items (100 ids)', methods: ['WorkItemRepository.refsByIds'], indexes: ['WorkItem_pkey|WorkItem_id_tenantId_key|WorkItem_tenantId_id_covering|WorkItem_search_live_ids'], maxBuffers: 420, maxBuffers100k: 450, overBudget: { upTo: 600, because: "the items alone are 400 of the 420, or of the 450 at 100k: 100 probes by key, three index pages and the item's own; their review marks cost a page an item and what the open ones show, 160 (A41d)" } },
    // A28a: the live views' rows read, the same probe by key, with each row's labels, review and values. Islestone's budgets are
    // 1,700 and 1,900. At 100k that holds (1,198 measured, 2026-12-22: 100 probes of `CustomFieldValue_tenantId_workItemId_idx`
    // for the values). At 10k the values' whole table is 1,469 pages, and the planner reads all of it rather than probe it 100
    // times: 2,152 to 2,233 measured on this seed, about 1,550 of them that one read. The budget is that and a tenth, and
    // 100k's is the same, since a larger shape's is never the smaller; a read of the whole table there is ten times over it.
    // Or `WorkItem_search_live_ids` (A11a), as above: the same probe by id, 2,153 and 2,234 measured at 10k on it.
    { name: 'live: the rows read (100 ids)', methods: ['WorkItemRepository.rowsByIds'], indexes: ['WorkItem_pkey|WorkItem_id_tenantId_key|WorkItem_tenantId_id_covering|WorkItem_search_live_ids'], maxBuffers: 2450, maxBuffers100k: 2450 },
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
    // through the same read), the first two with its budgets unchanged (measured: 3,444 and 4,027 at 10k, 24,178 and 25,800
    // at 100k).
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
    // 3.5 buffers an item with its entries): 11,495 measured at 10k for 2,729 counted items and 58,302 at 100k for 13,424
    // (2026-12-22), about half as much again allowed at most.
    { name: 'workload: the time on the counted items', methods: ['TimeEntryRepository.totalsForItems'], indexes: ['TimeEntry_tenantId_workItemId_workDate_idx'], maxBuffers: 15_000, maxBuffers100k: 88_000 },
    // `TimeOff` is not a guarded table, so the check names no method; its runner is the one statement capacity is read
    // from. Islestone's index and budgets (measured: 36 at 10k, 156 at 100k).
    { name: 'workload: capacity and time-off dates in a window', methods: [], indexes: ['TimeOff_tenantId_userId_day_key'], maxBuffers: 100, maxBuffers100k: 500 },
    { name: "time: a page of weeks' sums", methods: ['TimeEntryRepository.sumsForWeeks'], indexes: ['TimeEntry_tenantId_userId_workDate_idx'], maxBuffers: 6_000, maxBuffers100k: 9_000 },
    // ── Search (A11): Islestone's entries of the same names, its budgets unchanged. Each function's own statement is judged
    // too: under row-level security it could not search these indexes at all (its decision 245). ──
    {
        name: 'search: titles (trigram and full text)',
        methods: ['WorkItemRepository.searchTitleIds'],
        indexes: ['WorkItem_search_title_fts', 'WorkItem_search_title_trgm'],
        maxBuffers: 1800,
        maxBuffers100k: 14_000,
        conditions: [
            { index: 'WorkItem_search_title_trgm', operator: '~~*' },
            { index: 'WorkItem_search_title_fts', operator: '@@' },
        ],
    },
    {
        name: 'search: contents and snippets',
        methods: ['SearchVectorRepository.matchItems', 'WorkItemRepository.findSearchRows', 'WorkItemRepository.searchSnippetSources'],
        indexes: ['SearchVector_search_lexemes', 'SearchVector_search_recent', 'WorkItem_search_live_ids', 'PmComment_search_live_ids'],
        maxBuffers: 5000,
        maxBuffers100k: 73_000,
        conditions: [{ index: 'SearchVector_search_lexemes', operator: '@@' }],
    },
    {
        name: 'list: q (titles, stemmed titles, contents)',
        methods: ['WorkItemRepository.titleFullTextIds', 'SearchVectorRepository.matchItems', 'WorkItemRepository.titleSubstringIds', 'WorkItemRepository.list'],
        indexes: ['WorkItem_search_title_fts', 'WorkItem_search_title_trgm', 'SearchVector_search_lexemes', 'SearchVector_search_recent'],
        maxBuffers: 7000,
        maxBuffers100k: 86_000,
        conditions: [
            { index: 'WorkItem_search_title_fts', operator: '@@' },
            { index: 'SearchVector_search_lexemes', operator: '@@' },
            { index: 'WorkItem_search_title_trgm', operator: '~~*' },
        ],
    },
    {
        name: 'job: the search-index rebuild',
        methods: ['SearchVectorRepository.staleDescriptionPage', 'SearchVectorRepository.staleCommentPage'],
        indexes: ['SearchVector_one_per_description', 'SearchVector_one_per_comment', 'PmComment_search_live_ids'],
        maxBuffers: 10_000,
        maxBuffers100k: 10_000,
    },
    // ── Page search (A11d): titles, bodies and comments, and the rebuild's walk of them; Islestone's entries of its 4.1a
    // and 4.1f and their budgets. A body's probe may take either `(tenantId, pageId)` index: one probe of the page's own
    // key ──
    {
        name: 'pages: titles (trigram and full text)',
        methods: ['PageRepository.searchTitleIds', 'PageRepository.findSearchRows'],
        indexes: ['Page_search_title_fts', 'Page_search_title_trgm'],
        maxBuffers: 300,
        maxBuffers100k: 2000,
        conditions: [
            { index: 'Page_search_title_trgm', operator: '~~*' },
            { index: 'Page_search_title_fts', operator: '@@' },
        ],
    },
    {
        name: 'search: page contents and snippets',
        methods: ['PageSearchVectorRepository.matchPages', 'PageRepository.findSearchRows', 'PageCommentRepository.searchSnippetBodies'],
        indexes: ['PageSearchVector_search_lexemes', 'PageSearchVector_search_recent', 'Page_search_live_ids'],
        maxBuffers: 1200,
        maxBuffers100k: 12_000,
        conditions: [{ index: 'PageSearchVector_search_lexemes', operator: '@@' }],
    },
    // Attached files' names (A32g): Islestone's three entries and budgets; 1,487, 706 and 3,103 measured at 10k (2026-12-22).
    {
        name: 'search: attachment names',
        methods: ['AttachmentSearchVectorRepository.matchItems', 'WorkItemRepository.findSearchRows'],
        indexes: ['AttachmentSearchVector_search_lexemes', 'WorkItem_search_live_ids'],
        maxBuffers: 3700,
        maxBuffers100k: 37_000,
        conditions: [{ index: 'AttachmentSearchVector_search_lexemes', operator: '@@' }],
    },
    {
        name: 'search: page attachment names',
        methods: ['AttachmentSearchVectorRepository.matchPages', 'PageRepository.findSearchRows'],
        indexes: ['AttachmentSearchVector_search_lexemes'],
        maxBuffers: 2600,
        maxBuffers100k: 26_000,
        conditions: [{ index: 'AttachmentSearchVector_search_lexemes', operator: '@@' }],
    },
    {
        name: "job: the search-index rebuild's attachment names",
        methods: ['AttachmentSearchVectorRepository.stalePage', 'AttachmentSearchVectorRepository.names'],
        indexes: ['Attachment_tenantId_id_idx', 'AttachmentSearchVector_attachmentId_tenantId_key|AttachmentSearchVector_tenantId_revision_idx'],
        maxBuffers: 3300,
        maxBuffers100k: 6000,
    },
    {
        name: "job: the search-index rebuild's pages",
        methods: ['PageSearchVectorRepository.staleBodies', 'PageSearchVectorRepository.staleCommentPage'],
        indexes: [
            'PageContent_tenantId_pageId_idx',
            'PageSearchVector_one_per_body|PageSearchVector_tenantId_pageId_idx',
            'PmComment_page_search_live_ids',
            'PageSearchVector_one_per_comment|PageSearchVector_tenantId_commentId_idx',
        ],
        maxBuffers: 6000,
        maxBuffers100k: 6000,
    },
    // ── Files (A31b): Islestone's entries of the same names (4.4a, 4.4b), its budgets unchanged ──
    {
        // The list's paperclip (its owner decision 517): the first page of a project's list with the count of its items' own
        // live files, item by item on the item's attachment index; never a `_count` in the list's own read. It comes in the
        // one statement that brings what stands beside a page's rows (load, H8): labels, values, repeat, review, the agent's
        // live session. The other lists are measured with files closed, as they were when the count was a read of its own.
        // The repeat has its index too (`WorkItemRecurrence_sourceWorkItemId_tenantId_key`), but the seed holds no repeats.
        name: "list: the page's paperclip counts",
        methods: ['WorkItemBesideRepository.of'],
        indexes: [
            'Attachment_tenantId_workItemId_createdAt_idx',
            'WorkItemLabel_tenantId_workItemId_idx|WorkItemLabel_pkey',
            'CustomFieldValue_tenantId_workItemId_idx',
            'WorkItemReviewRound_workItemId_idx',
        ],
        maxBuffers: 600,
        maxBuffers100k: 900,
    },
    {
        // A Jira import again (A39d): what each item an earlier import wrote holds already, a hundred items a read.
        name: "imports: the files a page of items holds",
        methods: ['FileRepository.countOwnOfItems'],
        indexes: ['Attachment_tenantId_workItemId_createdAt_idx'],
        maxBuffers: 600,
        maxBuffers100k: 900,
    },
    {
        name: "attachments: an item's and its comments'",
        methods: ['FileRepository.listItemAttachments', 'FileRepository.listCommentAttachments'],
        indexes: ['Attachment_tenantId_workItemId_createdAt_idx', 'Attachment_tenantId_commentId_idx|Attachment_tenantId_workItemId_createdAt_idx'],
        maxBuffers: 100,
        maxBuffers100k: 100,
    },
    {
        name: "attachments: a page's and its comments'",
        methods: ['FileRepository.listPageAttachments'],
        indexes: ['Attachment_tenantId_pageId_createdAt_idx', 'Attachment_tenantId_commentId_idx|Attachment_tenantId_pageId_createdAt_idx'],
        maxBuffers: 200,
        maxBuffers100k: 500,
    },
    {
        // The nightly purge (A31a): one page of the held files nobody allowed in time (A32b), one of attachments removed
        // before the window, then one of stored files no attachment names, found on the indexes alone before a row is read
        // (its owner decision 550).
        name: 'job: the attachment purge',
        methods: ['FileRepository.lockHeldFilesBefore', 'FileRepository.purgeRemovedAttachments', 'FileRepository.lockUnattachedFiles'],
        indexes: [
            'StoredFile_held_idx',
            'Attachment_tenantId_deletedAt_idx',
            'Attachment_tenantId_storedFileId_idx',
            'StoredFile_id_tenantId_key',
        ],
        maxBuffers: 500,
        maxBuffers100k: 5000,
        locks: true,
    },
    // ── The checklist records (A33b): Islestone's entries of the same names (its owner decision 528), its 10k budgets
    // unchanged. The records list reads `ChecklistRecord`, which is not guarded (a workspace holds hundreds), then its
    // counts. A record's read has its evidence with it (A32d). A record's own rows do not grow with the workspace, so the 100k budgets stay near the 10k
    // ones. The list measured 843 at 100k (2026-12-23), over its 700, and is reported (A41e).
    {
        name: 'checklist records: the list and its counts',
        methods: ['ChecklistRecordRepository.countsFor'],
        indexes: ['CheckResult_tenantId_recordId_idx|CheckResult_recordId_checkId_key'],
        maxBuffers: 550,
        maxBuffers100k: 700,
    },
    // Islestone's budgets were 700 and 1,000, on Postgres 17, which reads the ids of one array in one walk of the index.
    // Postgres 16 walks `Attachment_tenantId_checkResultId_idx` from the root for each of the 300 results: two pages each,
    // so 730 measured at 10k (2026-12-22), and 778 at 100k (2026-12-23, A41e).
    {
        name: 'checklist record: its results and evidence (300 checks)',
        methods: ['ChecklistRecordRepository.results', 'ChecklistRecordRepository.evidenceOf', 'FileRepository.listCheckResultAttachments'],
        indexes: ['CheckResult_tenantId_recordId_idx|CheckResult_recordId_checkId_key', 'Attachment_tenantId_checkResultId_idx'],
        maxBuffers: 850,
        maxBuffers100k: 1170,
    },
    {
        name: 'checklist records: against an item, and "Opened from"',
        methods: ['ChecklistRecordRepository.resultsNamingItem'],
        indexes: ['CheckResult_tenantId_workItemId_idx'],
        maxBuffers: 40,
        maxBuffers100k: 60,
    },
    // The filed PDF (A32f). Its evidence: Islestone's entry, whose condition holds that the attachments are probed by
    // result (its issue #219), never walked for the workspace; its 10k budget of 200 is Postgres 17's (above), and 671 is
    // measured here (2026-12-22). The sweep's read is the port's own, over the job's window of 25 hours: 5
    // measured at 10k.
    {
        name: 'checklist record PDF: its evidence files (300 checks)',
        methods: ['ChecklistRecordRepository.evidenceFilesOf'],
        indexes: ['CheckResult_tenantId_recordId_idx|CheckResult_recordId_checkId_key', 'Attachment_tenantId_checkResultId_idx'],
        conditions: [{ index: 'Attachment_tenantId_checkResultId_idx', operator: '"checkResultId" = ' }],
        maxBuffers: 800,
        maxBuffers100k: 1500,
    },
    {
        name: 'checklist record PDFs: those to file, or to draw once more',
        methods: ['ChecklistRecordRepository.pdfsDue'],
        indexes: ['ChecklistRecord_tenantId_status_completedAt_idx', 'Attachment_generated_pdfs|Attachment_one_live_generated_per_record|Attachment_tenantId_checklistRecordId_idx'],
        maxBuffers: 40,
        maxBuffers100k: 60,
    },
    // Asked of every completed record of the shape, where a run asks of the last eight days': a hundred, at about five pages
    // each, 486 measured at 10k (2026-12-23). The shape's audit trail is small and the planner reads it by action; on one of
    // 400,000 entries it asks by record, four pages more for each (tried by hand). The 100k figure is an estimate: the page
    // of a hundred ends the walk there too, over indexes one level deeper.
    {
        name: 'checklist records: the completed ones nobody was told of',
        methods: ['ChecklistRecordRepository.sendsDue'],
        indexes: ['ChecklistRecord_tenantId_status_completedAt_idx', 'AuditLog_tenantId_entityId_createdAt_idx|AuditLog_tenantId_action_idx'],
        maxBuffers: 600,
        maxBuffers100k: 900,
    },
    // ── Imports (A39a): Islestone's entries of its 5.5a and their budgets. The import's own tables are not guarded, so
    // only the undo's walk names a method; each runner reads what its name says ──
    // The chunk's records: Islestone's budgets are 160 and 200, on Postgres 17, which reads the ids of one array in one walk
    // of the index (78 there). Postgres 16 walks it from the root for every id: three index pages and the record's own, 326
    // measured at 10k (2026-12-22), and 321 at 100k (2026-12-23, A41e): the index is still three levels deep at that size.
    {
        name: "imports: a chunk's records by source id",
        methods: [],
        indexes: ['ImportedEntity_tenantId_sourceWorkspaceId_sourceEntityId_idx'],
        conditions: [{ index: 'ImportedEntity_tenantId_sourceWorkspaceId_sourceEntityId_idx', operator: '"sourceEntityId"' }],
        maxBuffers: 360,
        maxBuffers100k: 450,
    },
    { name: 'imports: the staged walk', methods: [], indexes: ['ImportStagedEntity_tenantId_workImportId_ordinal_key'], maxBuffers: 440, maxBuffers100k: 440 },
    {
        name: "imports: the palette's lookup by a source key",
        methods: [],
        indexes: ['ImportedEntity_tenantId_sourceKey_idx'],
        conditions: [{ index: 'ImportedEntity_tenantId_sourceKey_idx', operator: '"sourceKey"' }],
        maxBuffers: 20,
        maxBuffers100k: 20,
    },
    {
        name: "imports: the undo's walk",
        methods: ['WorkItemRepository.importStates', 'WorkItemRepository.liveChildrenOf'],
        indexes: ['ImportedEntity_tenantId_firstImportId_id_idx', 'WorkItem_pkey|WorkItem_id_tenantId_key|WorkItem_tenantId_id_covering', 'WorkItem_tenantId_parentId_sortKey_idx'],
        conditions: [{ index: 'ImportedEntity_tenantId_firstImportId_id_idx', operator: '"firstImportId"' }],
        maxBuffers: 870,
        maxBuffers100k: 900,
    },
    {
        // What people did with a page of a hundred items without changing them (f4): nine tables, each probed by its own index
        // for these items alone, and each comment and file for the import's record of it. 2,648 measured at 10k (2026-12-26).
        name: "imports: what an undo's items were worked on",
        methods: ['WorkItemRepository.workedOn', 'TimeEntryRepository.itemsWithTime'],
        indexes: [
            'PmComment_tenantId_workItemId_createdAt_idx',
            'Attachment_tenantId_workItemId_createdAt_idx',
            'WorkItemRelation_tenantId_fromId_type_toId_key',
            'WorkItemRelation_tenantId_toId_type_idx',
            'TimeEntry_tenantId_workItemId_workDate_idx',
            'ImportedEntity_tenantId_recordId_idx',
        ],
        conditions: [
            { index: 'PmComment_tenantId_workItemId_createdAt_idx', operator: '"workItemId"' },
            { index: 'Attachment_tenantId_workItemId_createdAt_idx', operator: '"workItemId"' },
            { index: 'ImportedEntity_tenantId_recordId_idx', operator: '"recordId"' },
        ],
        maxBuffers: 3_000,
        maxBuffers100k: 4_500,
    },
    {
        // An item's activity (A39d): the first page of what its source recorded, and what the item came from.
        name: "imports: an item's imported changes",
        methods: [],
        indexes: ['ImportedChange_tenantId_workItemId_occurredAt_id_idx', 'ImportedEntity_tenantId_recordId_idx'],
        conditions: [
            { index: 'ImportedChange_tenantId_workItemId_occurredAt_id_idx', operator: '"workItemId"' },
            { index: 'ImportedEntity_tenantId_recordId_idx', operator: '"recordId"' },
        ],
        maxBuffers: 25,
        maxBuffers100k: 25,
    },
    {
        // Every open item's detail asks it (#6904), so of an item no import names: both halves are probed, and find nothing.
        // Six pages measured by hand on 200,000 records and 300,000 changes (2026-12-28).
        name: 'imports: whether one names an item',
        methods: [],
        indexes: ['ImportedEntity_tenantId_recordId_idx', 'ImportedChange_tenantId_workItemId_occurredAt_id_idx'],
        conditions: [
            { index: 'ImportedEntity_tenantId_recordId_idx', operator: '"recordId"' },
            { index: 'ImportedChange_tenantId_workItemId_occurredAt_id_idx', operator: '"workItemId"' },
        ],
        maxBuffers: 15,
        maxBuffers100k: 15,
    },
    // ── Comment by email (A38a): Islestone's entries of its 5.4d. The addresses' table is not guarded, so its two reads
    // name no method; the webhook's address read is one probe of the global unique, before any workspace is known ──
    { name: 'email comments: an address by token hash', methods: [], indexes: ['EmailCommentAddress_tokenHash_key'], maxBuffers: 15, maxBuffers100k: 20 },
    {
        name: "email comments: the throttles' counts",
        methods: ['CommentEmailRepository.countInboundSince'],
        indexes: ['InboundCommentEmail_tenantId_addressId_receivedAt_idx', 'InboundCommentEmail_tenantId_receivedAt_idx'],
        maxBuffers: 20,
        maxBuffers100k: 100,
    },
    { name: 'email comments: due and stale replies', methods: ['CommentEmailRepository.stalePending'], indexes: ['InboundCommentEmail_pending'], maxBuffers: 400, maxBuffers100k: 500 },
    { name: 'email comments: the purge page', methods: ['CommentEmailRepository.purgeableInboundPage'], indexes: ['InboundCommentEmail_tenantId_receivedAt_idx'], maxBuffers: 2100, maxBuffers100k: 2500 },
    { name: 'email comments: expired addresses', methods: [], indexes: ['EmailCommentAddress_tenantId_expiresAt_idx'], maxBuffers: 2100, maxBuffers100k: 2500 },
    // ── What grows by use (A41a): the rows of `scripts/pm-seed-scale/{reviews,goals,automations,intake,records}.ts`. The entries
    // Islestone has (watching, a state's items, a member's items, its three on rules and executions) keep its budgets. The others
    // were measured, at 10k and at 100k, about one and a half times what the read touched and never less than at 10k (A41e). A
    // 100k figure estimated before that run stays where the rule would give more: the goals' own items (138 measured, over
    // its 120, and reported), the weeks and the figures of 90 days ──
    { name: 'my work: watching', methods: ['WorkItemRepository.list'], indexes: ['WorkItemWatcher_tenantId_userId_idx'], maxBuffers: 1600, maxBuffers100k: 3500 },
    { name: 'job: review reminders', methods: [], indexes: ['WorkItemReviewer_tenantId_workItemId_idx|WorkItemReviewer_asked_idx|WorkItemReviewStep_roundId_position_key'], maxBuffers: 13000, maxBuffers100k: 26000 },
    { name: 'counts: items in a state', methods: ['TeamRepository.countItemsInState', 'ReviewRepository.itemsInStateRequiringReview', 'WorkItemRepository.lockInState'], indexes: ['WorkItem_tenantId_stateId_idx'], maxBuffers: 6500, maxBuffers100k: 21000, locks: true },
    {
        name: "removal: a member's items",
        methods: ['WorkItemMemberRepository.lockItemsNamingMember'],
        indexes: [
            'WorkItem_tenantId_assigneeId_stateCategory_dueDate_idx|WorkItem_tenantId_assigneeId_sortKey_id_idx',
            'WorkItem_tenantId_waitingOnUserId_stateCategory_dueDate_idx',
            'CustomFieldValue_tenantId_userId_idx|CustomFieldValue_tenantId_fieldId_userId_idx',
        ],
        maxBuffers: 7500, maxBuffers100k: 88000,
        locks: true,
    },
    { name: "counts: a goal's own items", methods: ['WorkItemRepository.countsByGoals'], indexes: ['WorkItem_tenantId_goalId_stateCategory_idx'], maxBuffers: 20, maxBuffers100k: 120 },
    { name: "roadmap: the aggregate over the workspace's goals", methods: ['WorkItemRepository.roadmapAggregate'], indexes: ['WorkItem_progress_project_path', 'WorkItem_tenantId_goalId_stateCategory_idx'], maxBuffers: 3000, maxBuffers100k: 29000 },
    { name: "list: a goal's items (its project's or their own)", methods: ['WorkItemRepository.list'], indexes: ['WorkItem_tenantId_sortKey_id_idx|WorkItem_tenantId_projectId_sortKey_id_idx'], maxBuffers: 1700, maxBuffers100k: 1700 },
    { name: "automations: the dispatcher's rules for an event", methods: [], indexes: ['PmAutomationRule_tenantId_triggerEvent_status_idx'], maxBuffers: 30, maxBuffers100k: 30 },
    { name: 'automations: the execution log, newest first', methods: ['AutomationExecutionRepository.page'], indexes: ['PmAutomationExecution_tenantId_createdAt_idx'], maxBuffers: 110, maxBuffers100k: 110 },
    { name: 'automations: the execution log, by a status', methods: ['AutomationExecutionRepository.page', 'AutomationExecutionRepository.pageIds'], indexes: ['PmAutomationExecution_not_succeeded'], maxBuffers: 450, maxBuffers100k: 750 },
    { name: "automations: a rule's executions", methods: ['AutomationExecutionRepository.page'], indexes: ['PmAutomationExecution_tenantId_ruleId_createdAt_idx'], maxBuffers: 85, maxBuffers100k: 85 },
    { name: 'automations: the figures of 90 days', methods: ['AutomationExecutionRepository.measuredSince'], indexes: ['PmAutomationExecution_tenantId_createdAt_idx'], maxBuffers: 420, maxBuffers100k: 420 },
    { name: 'automations: the watchdog and the waiting events', methods: ['AutomationExecutionRepository.runningSince', 'AutomationExecutionRepository.pendingSince'], indexes: ['PmAutomationExecution_running', 'PmAutomationExecution_pending'], maxBuffers: 60, maxBuffers100k: 60 },
    { name: 'automations: the purge page', methods: ['AutomationExecutionRepository.purgePage'], indexes: ['PmAutomationExecution_tenantId_createdAt_idx'], maxBuffers: 3200, maxBuffers100k: 3200, deletes: true },
    { name: "webhooks: a webhook's log, all and failed", methods: ['WebhookRepository.listPage'], indexes: ['WebhookDelivery_tenantId_webhookId_createdAt_id_idx'], maxBuffers: 1300, maxBuffers100k: 1400 },
    { name: "webhooks: a week's failed ones, to send again", methods: ['WebhookRepository.failedInWindow'], indexes: ['WebhookDelivery_tenantId_webhookId_createdAt_id_idx'], maxBuffers: 320, maxBuffers100k: 1000 },
    { name: 'webhooks: the sweep, and how many are being sent', methods: ['WebhookRepository.dueBefore', 'WebhookRepository.lapsedSending', 'WebhookRepository.countSending'], indexes: ['WebhookDelivery_due', 'WebhookDelivery_sending'], maxBuffers: 20, maxBuffers100k: 20 },
    { name: 'webhooks: the purge page', methods: ['WebhookRepository.purgePage'], indexes: ['WebhookDelivery_tenantId_createdAt_idx'], maxBuffers: 8000, maxBuffers100k: 8000, deletes: true },
    { name: "intake: a project's queue and the counts", methods: [], indexes: ['IntakeRequest_tenantId_projectId_status_createdAt_idx', 'IntakeRequest_waiting'], maxBuffers: 80, maxBuffers100k: 360 },
    // 7.2a: the open requests one is compared with (the status is an enum, which row-level security keeps from being searched:
    // the workspace's requests are read by whichever index leads with it), and the work items found for its words.
    {
        name: 'intake: what is like a request',
        methods: ['WorkItemRepository.titleFullTextIds', 'SearchVectorRepository.matchItems', 'WorkItemRepository.findSearchRows', 'WorkItemRepository.searchSnippetSources'],
        indexes: ['IntakeRequest_tenantId_status_createdAt_idx|IntakeRequest_tenantId_sourceDedupeHash_key', 'WorkItem_search_title_fts', 'SearchVector_search_lexemes'],
        // At 100k the sum of the two searches' own budgets, not measured there.
        maxBuffers: 7_000,
        maxBuffers100k: 90_000,
        conditions: [
            { index: 'WorkItem_search_title_fts', operator: '@@' },
            { index: 'SearchVector_search_lexemes', operator: '@@' },
        ],
    },
    { name: 'intake: the snoozed to wake', methods: [], indexes: ['IntakeRequest_tenantId_status_snoozedUntil_idx'], maxBuffers: 10, maxBuffers100k: 12 },
    { name: 'intake: the purge page', methods: [], indexes: ['IntakeRequest_tenantId_status_decidedAt_idx|IntakeRequest_tenantId_sourceDedupeHash_key'], maxBuffers: 300, maxBuffers100k: 2500, deletes: true },
    { name: 'weeks: to approve, and those decided', methods: [], indexes: ['Timesheet_tenantId_status_weekStart_idx'], maxBuffers: 120, maxBuffers100k: 300 },
    { name: "pages: a page's versions", methods: ['PageVersionRepository.list'], indexes: ['PageVersion_tenantId_pageId_number_key'], maxBuffers: 30, maxBuffers100k: 30 },
    { name: 'job: the page versions to thin', methods: ['PageVersionRepository.compactionCandidates'], indexes: ['PageVersion_tenantId_pageId_number_key'], maxBuffers: 1300, maxBuffers100k: 1300 },
    { name: 'inbox: a page, and the unread count', methods: ['PmInboxRepository.page', 'PmInboxRepository.unreadKeys'], indexes: ['Notification_tenantId_userId_archivedAt_idx|Notification_tenantId_userId_idx'], maxBuffers: 1900, maxBuffers100k: 8400 },
    // 8.4b: a page of what fifty people keep, as `finishBellsOfProject` reads it, and the projects of the hundred items a
    // page of bells, a week of time or a report names, probed by key. Measured at 10k (2026-12-26): 1,460 and two times 301.
    // The 100k figure is worked out as the Inbox's grows, not measured.
    {
        name: 'private projects: the bells of whoever lost one, and what they name',
        methods: ['PmInboxRepository.keptBellsOf', 'PmInboxRepository.projectsOfSubjects', 'WorkItemRepository.projectIdsOf'],
        indexes: ['Notification_tenantId_userId_archivedAt_idx|Notification_tenantId_userId_idx|Notification_pkey', 'WorkItem_pkey|WorkItem_id_tenantId_key|WorkItem_tenantId_id_covering'],
        maxBuffers: 3000,
        maxBuffers100k: 13000,
    },
    // What the dialog of a project says it ends (8.4d): everybody its items name, in the largest project, and the workspace's
    // numbers beside it. It goes through the project's items once. Measured at 10k (2026-12-26): 6,764 for a project of 1,000
    // items, and 6 for the workspace. The 100k figure is worked out for that seed's project of 20,000, not measured.
    {
        name: 'private projects: what a change of who sees one ends',
        methods: ['ProjectHoldingsRepository.heldIn', 'ProjectHoldingsRepository.around'],
        indexes: ['WorkItem_progress_project_path|WorkItem_tenantId_projectId_sortKey_id_idx|WorkItem_tenantId_projectId_number_key', 'WebhookDelivery_due', 'WebhookDelivery_sending'],
        maxBuffers: 9000,
        maxBuffers100k: 170_000,
    },
    // The clean-up, for everybody of the workspace: two reads go through the project's items (who is named, and the first
    // 1,000 items that name them), the rest keep to one page of 25. Measured at 10k (2026-12-26): 6,751 and 11,945, then 820
    // and 780 a page. The 100k figure is worked out as above, not measured.
    {
        name: 'job: the clean-up of a project people lost',
        methods: ['ProjectHoldingsRepository.namedOnItemsOf', 'ProjectHoldingsRepository.itemsHeldBy', 'ProjectHoldingsRepository.heldOn', 'ProjectHoldingsRepository.heldBesideItems'],
        indexes: ['WorkItem_progress_project_path|WorkItem_tenantId_projectId_sortKey_id_idx|WorkItem_tenantId_projectId_number_key', 'WorkItem_pkey|WorkItem_id_projectId_tenantId_key'],
        maxBuffers: 26_000,
        maxBuffers100k: 470_000,
    },
    // The people's list of a guest (8.4f): whom anything of the largest project names. It goes through the project's items
    // and their comments once. Measured at 10k (2026-12-26): 4,717 for a project of 1,000 items. The 100k figure is worked
    // out for that seed's project of 20,000, not measured.
    {
        name: 'a guest: whom their project names',
        methods: ['PmMemberRepository.namedIn'],
        indexes: ['WorkItem_progress_project_path|WorkItem_tenantId_projectId_sortKey_id_idx|WorkItem_tenantId_projectId_number_key'],
        maxBuffers: 6000,
        maxBuffers100k: 120_000,
    },
    { name: "job: the digest's unread notices", methods: ['PmInboxRepository.unreadSince'], indexes: ['Notification_tenantId_userId_archivedAt_idx|Notification_tenantId_userId_idx'], maxBuffers: 1400, maxBuffers100k: 6000 },
    { name: 'job: the notice purge page', methods: ['PmInboxRepository.purgeExpired'], indexes: ['Notification_tenantId_userId_archivedAt_idx|Notification_tenantId_userId_idx|Notification_pkey'], maxBuffers: 9600, maxBuffers100k: 10000, deletes: true },
    // ── What the knowledge index has (6.5b2) ─────────────────────────────
    // The 100k figures are worked out from the 10k run (a level deeper for each probe, a project's pages ten times as many), not measured.
    { name: 'knowledge: the mark of one edit', methods: [], indexes: ['KnowledgeSource_tenantId_workItemId_pageId_commentId_key'], maxBuffers: 150, maxBuffers100k: 200, deletes: true },
    // Some 540 rows, each in the table's five indexes again: the cost is the rows', not the search's (600 of it).
    { name: 'knowledge: the marks of a bulk act', methods: [], indexes: ['KnowledgeSource_tenantId_workItemId_pageId_commentId_key', 'KnowledgeSource_tenantId_pageId_idx'], maxBuffers: 16_000, maxBuffers100k: 20_000, deletes: true },
    {
        name: "knowledge: what a move or a purge of a hundred records names, and a project's pages",
        methods: ['KnowledgeSourceRepository.knownOn', 'KnowledgeSourceRepository.knownOnPagesOf'],
        indexes: ['KnowledgeSource_tenantId_workItemId_pageId_commentId_key', 'KnowledgeSource_tenantId_pageId_idx'],
        maxBuffers: 4_000,
        maxBuffers100k: 20_000,
    },
    { name: "job: the knowledge index's next texts", methods: ['KnowledgeSourceRepository.listDue'], indexes: ['KnowledgeSource_tenantId_dueAt_idx'], maxBuffers: 120, maxBuffers100k: 150 },
    // Four pages of a thousand texts, and four probes of the row of each (`behind` says why never a join).
    {
        name: "job: the knowledge upkeep's walk, a page of each kind",
        methods: ['KnowledgeSourceRepository.behind', 'KnowledgeSourceRepository.known'],
        indexes: [
            'WorkItem_search_live_ids',
            'Page_search_live_ids',
            'PmComment_search_live_ids',
            'PmComment_page_search_live_ids',
            'KnowledgeSource_tenantId_workItemId_pageId_commentId_key',
            'KnowledgeSource_tenantId_pageId_idx|KnowledgeSource_tenantId_workItemId_pageId_commentId_key',
            'KnowledgeSource_tenantId_commentId_idx',
        ],
        maxBuffers: 18_000,
        maxBuffers100k: 24_000,
    },
    // The walk again, and the rows it adds and makes due.
    { name: "job: the knowledge upkeep's rows for what it found", methods: [], indexes: ['WorkItem_search_live_ids', 'KnowledgeSource_pkey'], maxBuffers: 21_000, maxBuffers100k: 28_000, deletes: true },
    // ── The workspace's export (8.3a) ─────────────────────────────────────
    // Six kinds, each walked by its key, with the project, item or page a row hangs from; 14,500 at 10k, 5,200 of it the
    // files'. The 100k figure is worked out from it (a level deeper for each probe), not measured.
    {
        name: 'job: the export, two pages of each large kind',
        methods: ['TimeEntryRepository.exportRows', 'PageVersionRepository.exportIds', 'PageVersionRepository.storedBytes', 'PageVersionRepository.exportRows'],
        indexes: ['WorkItem_search_live_ids', 'WorkItemTransition_pkey', 'PmComment_search_live_ids', 'PageVersion_pkey', 'TimeEntry_pkey', 'Attachment_tenantId_id_idx'],
        maxBuffers: 17_000,
        maxBuffers100k: 24_000,
    },
    // ── My Work's first steps (8.2) ───────────────────────────────────────
    // One statement of existence questions; whether there is a work item is the one that reads a large table.
    {
        name: 'my work: which first steps are done',
        methods: ['FirstStepsRepository.standing'],
        indexes: ['WorkItem_search_live_ids'],
        maxBuffers: 40,
        maxBuffers100k: 40,
    },
];

/** A repository method that reads a guarded table and is not a list query, with why. */
export const PM_PLAN_CHECK_EXEMPT: Readonly<Record<string, string>> = {
    'WorkItemMemberRepository.unassignAll':
        "Not a list read: a removal's write, answering the ids it changed. It finds them by the column \"removal: a member's items\" finds them by just before, under that query's plan check.",
    'WorkItemMemberRepository.clearWaitingOnAll': 'Not a list read: as `unassignAll`, for the items that wait on the person.',
    'WorkItemMemberRepository.itemsNamingMember': "Not a list read: the ids `lockItemsNamingMember` (checked above) finds, by the same statement and without its lock, once more in a member's removal (#6908).",
    'WorkItemMemberRepository.clearPersonValues': 'Not a list read: as `unassignAll`, for the items with a person value naming them.',
    'AutomationExecutionRepository.insertOnce': "Not a list read: the execution just claimed, by the unique (tenantId, idempotencyKey) (A35b).",
    'AutomationExecutionRepository.ranKeys': "Not a list read: which of one event's rules have run, by the unique (tenantId, idempotencyKey) (A35b).",
    'AutomationExecutionRepository.getById': 'Not a list read: one execution by primary key, before it runs or goes on (A35b).',
    'AutomationExecutionRepository.logged': 'Not a list read: one execution by primary key, as people read it (A35d).',
    'AutomationExecutionRepository.ranUnderRoot': "Not a list read: an existence probe, one row, within one cascade on `PmAutomationExecution_tenantId_rootExecutionId_ruleId_entityId_idx` (A35b).",
    'WebhookRepository.sourceForSendAgain': 'Not a list read: the deliveries one act sends again, by primary key (A37b).',
    'WebhookRepository.countTestsSince': "Not a list read: one webhook's tests of the last hour, on `WebhookDelivery_tenantId_webhookId_createdAt_id_idx` (A37b).",
    'WebhookRepository.getForSend': 'Not a list read: one delivery by primary key, before it is sent (A37a).',
    'WebhookRepository.getDetail': 'Not a list read: one delivery by primary key, with its at most eight attempts (A37b).',
    'PageVersionRepository.newest': "Not a list read: one page's newest version, one row, on `PageVersion_tenantId_pageId_number_key` (A28).",
    'PageVersionRepository.exists': 'Not a list read: one version by primary key (A28).',
    'PageVersionRepository.get': 'Not a list read: one version by primary key (A28).',
    'PageVersionRepository.getForRestore': 'Not a list read: one version by primary key, before a restore (A28).',
    'PageVersionRepository.automaticOf': "Not a list read: one page's automatic versions, ids and dates alone, on `PageVersion_tenantId_pageId_number_key` (the nightly thinning, A28).",
    'CommentEmailRepository.findInbound': "Not a list read: one received reply by its unique svix-id or email id (the webhook's repeat check, A38a).",
    'CommentEmailRepository.getInbound': 'Not a list read: one received reply by primary key (the fetch job, A38a).',
    'CommentEmailRepository.processedByDedupeHash': "Not a list read: one received reply by the unique (tenantId, sourceDedupeHash), so one message makes one comment (A38a).",
    'WorkItemRepository.countOfThoseSeen': "Not a list read: how many of the items one drawing's PDF names are in a project the reader sees, by primary key (A34j).",
    'WorkItemRepository.anythingLeftInProject':
        "Not a list read: one row, whether the project an import made still holds anything once its undo has deleted the import's (A39a, f4).",
    'PageContentRepository.canvasKindOf': "Not a list read: one page by primary key, for its canvas's kind (A34d).",
    'PageSearchVectorRepository.commentTexts': 'Not a list read: one rebuild page of page comment ids (at most 500) by primary key (A11d).',
    'SearchVectorRepository.descriptionTexts': 'Not a list read: one rebuild page of ids (at most 500) by primary key (A11a).',
    'SearchVectorRepository.commentTexts': 'Not a list read: one rebuild page of ids (at most 500) by primary key (A11a).',
    'KnowledgeTextRepository.workItems': 'Not a list read: the items an index run names, by primary key (6.5b1).',
    'KnowledgeTextRepository.pages': 'Not a list read: the pages an index run names, by primary key (6.5b1).',
    'KnowledgeTextRepository.itemComments': 'Not a list read: the comments an index run names, by primary key, each with its item (6.5b1).',
    'KnowledgeTextRepository.pageComments': 'Not a list read: the comments an index run names, by primary key, each with its page (6.5b1).',
    'KnowledgeTextRepository.daysOf': 'Not a list read: the dates of the records a drafted answer names, by primary key (H7).',
    'KnowledgeTextRepository.commentRecords': 'Not a list read: which record each named comment is on, by primary key (6.5b1).',
    'CalendarSyncRepository.connectedOfAssignees':
        "Not a list read: the items one change named, by primary key (at most 500), joined to their assignees' calendar connections (A18a).",
    'FileRepository.attachment': 'Not a list read: one attachment by primary key (a read, a download or a removal re-reads it, A31b).',
    'FileRepository.exportedFile': "Not a list read: one attachment by primary key, with what it hangs on (the owner's export hands one file out, 8.1b).",
    'FileRepository.lockAttachment': 'Not a list read: one attachment by primary key, locked FOR UPDATE (a removal, A31b).',
    'ChecklistRecordRepository.recordOfResult': "Not a list read: one check result's record by primary key (an evidence file's read and its re-check, A32d).",
    'ChecklistRecordRepository.recordAndProjectOfResult': "Not a list read: one check result's record by primary key, with its project (the bell about its evidence file, 8.4a).",
    'ChecklistRecordRepository.liveResultOf': "Not a list read: one check's result on one record, on CheckResult_recordId_checkId_key (A32d).",
    'ChecklistRecordRepository.evidenceTarget': "Not a list read: one check result by primary key, joined to its record, check, section and project by theirs, its record's sign-offs on their own index (whether its evidence may change, A32d).",
    'FileRepository.liveRecordPdf': "Not a list read: the one live PDF of a checklist record, on Attachment_tenantId_checklistRecordId_idx (A33e).",
    'FileRepository.listRecordPdfs': "Not a list read: one checklist record's PDFs, at most two, on Attachment_tenantId_checklistRecordId_idx (A32f).",
    'FileRepository.placeOfFile': "Not a list read: one stored file's first live attachment on Attachment_tenantId_storedFileId_idx, else its upload (a held file's bell, A31b).",
    'FileRepository.attachmentsOfFile': "Not a list read: one stored file's attachments on Attachment_tenantId_storedFileId_idx, at most FILE_SWEEP_PAGE (a check's outcome, A31a).",
    'FileRepository.embeddedIdsOfPage': "Not a list read: one page's embedded images, ids alone, at most EMBEDDED_PER_PAGE, on Attachment_tenantId_pageId_createdAt_idx (a page's or canvas's store, A32h).",
    'FileRepository.packFilesOfPage': "Not a list read: one canvas's listed files, at most ATTACHMENTS_PER_PARENT, on Attachment_tenantId_pageId_createdAt_idx, as listPageAttachments' (an electrical design's documentation pack, A34h).",
    'FileRepository.underlayFilesOfPage': "Not a list read: the embedded images one drawing names, by primary key, at most EMBEDDED_PER_PAGE (an electrical design's documentation pack, A34h).",
    'FileRepository.pagePdf': "Not a list read: one canvas's live documentation pack PDF, at most one, on Attachment_one_live_generated_per_page (A34j).",
    'FileRepository.countOwn': "Not a list read: one item's or page's live attachments on Attachment_tenantId_workItemId_createdAt_idx or Attachment_tenantId_pageId_createdAt_idx and its uploads on their way, counted when an upload starts (A31a).",
    'DelegateRepository.holdItem': "Not a list read: one session's item by primary key, held before the session changes twice in one transaction (6.3d).",
    'DelegateRepository.liveOfItem': "Not a list read: one item's live session, at most one, on `DelegateSession_tenantId_workItemId_createdAt_idx` (6.3a).",
    'DelegateRepository.itemsStartedBy': "Not a list read: the items of one person's live agent sessions, at most 2,000, once in their removal, from the workspace's part of the partial index `DelegateSession_live_agent` (#6908).",
    'DelegateRepository.listOfItem': "One item's agent sessions, newest first, at most DELEGATE_LIMITS.sessionsShown, in the order of `DelegateSession_tenantId_workItemId_createdAt_idx` (6.3a).",
    'DelegateRepository.ofAgent': 'Not a list read: one session by primary key (6.3a).',
    'DelegateRepository.byId': 'Not a list read: one session by primary key, the one a rule began (6.3d).',
    'DelegateRepository.liveStatusOfItems': "Not a list read: the live sessions of one list page's items that name an agent, by item on `DelegateSession_tenantId_workItemId_createdAt_idx` (6.3b).",
    'DelegateRepository.entriesOf': "Not a list read: the last entries of at most DELEGATE_LIMITS.sessionsShown sessions, each a range of the unique (tenantId, sessionId, seq) (6.3a).",
    'DelegateRepository.askedInComments': "Not a list read: the agent asked by each comment of one page, at most one entry a comment, on the partial unique `DelegateEntry_comment_once`, with its session by primary key (6.3d).",
    'DelegateRepository.proposalsNamed': "Not a list read: the proposals named by the entries of at most DELEGATE_LIMITS.sessionsShown sessions, each a range of the unique (tenantId, sessionId, seq), at most DELEGATE_LIMITS.proposalsShown (6.3e).",
    'DelegateRepository.namedIn': "Not a list read: which of one run's proposals one session names, a range of the unique (tenantId, sessionId, seq), at most DELEGATE_LIMITS.entries (H7).",
    'DelegateRepository.actionSaying': "Not a list read: the last actions of one session, at most DELEGATE_LIMITS.entriesShown, a range of the unique (tenantId, sessionId, seq) (H7).",
    'DelegateRepository.sessionNaming': "Not a list read: the first entry that names one proposal, on the partial index `DelegateEntry_proposal` (H7).",
    'DelegateRepository.writtenForRun': "Not a list read: the last entries of one session, at most DELEGATE_LIMITS.entriesShown, and its newest message, each a range of the unique (tenantId, sessionId, seq) (6.3c).",
    'DelegateRepository.personWroteSince': "Not a list read: one session's entries past the last one its run was given, on the unique (tenantId, sessionId, seq) (6.3c).",
    'DelegateRepository.othersWrote': "Not a list read: the first message of one session that is not its starter's, on the unique (tenantId, sessionId, seq) (6.3e2).",
    'FileRepository.deleteAttachmentsOfFiles': "Not a list read: a page of removed stored files' attachments on Attachment_tenantId_storedFileId_idx, returning their items and pages for the change notices (A31a, A32a).",
    'FileRepository.deleteUnattachedFiles': "Not a list read: a purge or sweep page's stored files by primary key, each probed on Attachment_tenantId_storedFileId_idx (A31a).",
    'AutomationEventRepository.insertHeard':
        "Not a list read: one insert at the end of a transaction, of what it said happened, kept where a rule of the workspace listens "
        + '(`PmAutomationRule_tenantId_triggerEvent_status_idx`) or one of its at most 25 webhooks (`Webhook_tenantId_deletedAt_status_idx`, A37d), each named item read by primary key for its version (A35a).',
    'WorkItemRepository.automationSnapshot':
        "Not a list read: the one item an automation rule's action writes to, by primary key, with its state and project (A35b).",
    'WebhookRepository.itemNamesIncludingDeleted': 'Not a list read: the one item an event names, by primary key, once an event (A37c).',
    'FileRepository.parentIsLive':
        "Not a list read: the one item or page an upload names, and its comment, by primary key, before the file is attached (A31a).",
    'WorkItemRepository.keysOf':
        "Not a list read: the keys of at most two items by primary key, an intake request's accepted item and merge target (A8).",
    'WorkItemRepository.keyTitlesByIds':
        "Not a list read: the time export's items (at most 50,000) by primary key, the ids a sub-select's array so that each is probed by its key; the export's own check reads the entries (A20d).",
    'WorkItemRepository.recurrenceSource':
        "Not a list read: a repeat's source item, one row by primary key, as the nightly job finds it (A7d).",
    'WorkItemRepository.outsideAmong': 'Not a list read: the work items about to be copied that came from outside, by primary key (6.3e2).',
    'WorkItemRepository.occurrenceExists':
        "Not a list read: one rule's item for one date, on the partial unique `WorkItem_recurrence_occurrence_key` (A7d).",
    'WorkItemRepository.lockPurgeBatch':
        'Not a list read: a purge batch (at most 500 ids) and the rows naming one of them as a parent, by primary key and `WorkItem_tenantId_parentId_sortKey_idx`, locked (A2d).',
    'WorkItemRepository.lockForWrite':
        'Not a list read: locks named items by primary key, in id order, before a write that touches several (A2a).',
    'WorkItemRepository.findVisible': 'Not a list read: one item by primary key (the write gate) (A2b).',
    'WorkItemRepository.findVisibleByIds': "Not a list read: the items a person's week of time names, by primary key (at most the week's 1,000 entries) (A19c).",
    'TimeEntryRepository.get': 'Not a list read: one time entry by primary key, before a change or a delete (A19c).',
    'TimeEntryRepository.anyInProject': "Not a list read: an existence probe, one row, on `TimeEntry_tenantId_projectId_workDate_idx` (the purge's choice of a tombstone, A20f).",
    'WorkItemRepository.findDeletedForRestore': 'Not a list read: one item by primary key, before a restore (A2b).',
    'WorkItemRepository.findByNumber': 'Not a list read: one item by the unique (tenantId, projectId, number), a key lookup (A2b).',
    'WorkItemRepository.numbersHeld':
        'Not a list read: whether the few keys a text names exist, by the unique (tenantId, projectId, number) of items and of their former keys (H7).',
    'WorkItemRepository.lockForKeyShare': 'Not a list read: rows by primary key, read FOR KEY SHARE before something is written under them (A2b): one, or at most those an import chunk of 100 rows names.',
    'WorkItemRepository.projectIdHeld': 'Not a list read: one row by primary key, read FOR SHARE while a proposal about it is written (8.4c).',
    'WorkItemRepository.sortKeysOf': 'Not a list read: the given ids by primary key, at most the ids a placement names (A2b).',
    'WorkItemRepository.deletedOutside': "Not a list read: the given ids by primary key, a restore's check of its group's parents (A2b).",
    'CommentRepository.get': "Not a list read: one comment by primary key, scoped to its item, before an edit or a delete (A2c).",
    'CommentRepository.liveIds': "Not a list read: the comments one item's agent sessions name, by primary key, at most as many as the entries shown (6.3d).",
    'CommentRepository.getWithBody': "Not a list read: one comment by primary key, scoped to its item: the marked answer pinned on the detail (A10c).",
    'WorkItemRepository.listByIds': 'Not a list read: the rows of at most 100 ids the caller locked, by primary key (a move, a bulk act) (A2b).',
    'WorkItemRepository.listForFanOut': "Not a list read: the items one write touched (at most a bulk act's 100), by primary key, for the bells written after it (A12b).",
    'WorkItemRepository.projectsOfLiveItems': "Not a list read: the items a page of bells names, by primary key, for the daily digest's check of what each person may still see (A12e).",
    'WorkItemRelationRepository.visibleIds': "Not a list read: which of at most 200 relation ends the reader may see, by primary key (A2b).",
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
};

/** The buffer budget a query is judged by at `shape`, or `null` where buffers are only reported. */
export function bufferBudgetAt(q: PlanCheckedQuery, shape: string): number | null {
    if (shape === '10k') return q.maxBuffers;
    if (shape === '100k') return q.maxBuffers100k;
    return null;
}
