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
 * The list is empty until the module's first repositories (A1, A2); each
 * feature area adds its queries, with Islestone's budgets where it had them.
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
}

export const PM_PLAN_CHECKED_QUERIES: readonly PlanCheckedQuery[] = [];

/** A repository method that reads a guarded table and is not a list query, with why. */
export const PM_PLAN_CHECK_EXEMPT: Readonly<Record<string, string>> = {
    'TeamRepository.countItemsInState':
        "Not a list read: a workflow state's delete counts the items in one state (live and deleted) before it moves them, on `WorkItem_tenantId_stateId_idx` (A2a).",
    'WorkItemRepository.lockInState':
        "Not a list read: a workflow state's delete locks the items in one state in id order, on `WorkItem_tenantId_stateId_idx` (A2a).",
    'WorkItemRepository.lockForWrite':
        'Not a list read: locks named items by primary key, in id order, before a write that touches several (A2a).',
    'WorkItemMemberRepository.lockItemsAssignedTo':
        "Not a list read: it runs only inside a member's removal, twice, and locks the items assigned to one person on `WorkItem_tenantId_assigneeId_stateCategory_dueDate_idx` (A1).",
};

/** The buffer budget a query is judged by at `shape`, or `null` where buffers are only reported. */
export function bufferBudgetAt(q: PlanCheckedQuery, shape: string): number | null {
    if (shape === '10k') return q.maxBuffers;
    if (shape === '100k') return q.maxBuffers100k;
    return null;
}
