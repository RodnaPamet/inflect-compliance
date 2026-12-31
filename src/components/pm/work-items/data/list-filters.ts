/**
 * The PM work-item list's filters as the views hold them, the query string
 * they become (`GET /pm/work-items`, `WorkItemQuerySchema`), and the
 * optimistic placement rule: whether a row a mutation just changed still
 * belongs in a loaded list (Islestone module A3; Islestone's `list-filters.ts`,
 * same licensor, cut to A2's filters).
 *
 * The server owns filtering: a list is always what the API answered for its
 * query. `rowBelongs` only decides where an optimistic row goes until the
 * server's answer replaces it, and answers `unknown` for the facets it cannot
 * decide on the client (free text, due windows, watching, reviewers, an agent's question), in which case the
 * row keeps its place and the next revalidation settles it.
 */
import { waitingOnKeyOf } from '@/lib/pm/firms/firm';
import type { WorkItemRow } from '@/lib/pm/work-items/types';

/** Comma-separated values, as the filter system and the API both spell them. */
export interface WorkItemListFilters {
    projectId?: string;
    teamId?: string;
    stateId?: string;
    stateCategory?: string;
    typeId?: string;
    priority?: string;
    labelId?: string;
    assigneeId?: string;
    createdById?: string;
    /** Cycle ids, `none`, or `current` (A6c; the server resolves `current`). */
    cycleId?: string;
    /** Milestone ids and `none` (A7b). */
    milestoneId?: string;
    /** Goal ids (A16c): the server resolves each goal's subtree, through projects and items' own goals. */
    goalId?: string;
    /** Initiative ids (A16c): the server resolves their projects. */
    initiativeId?: string;
    /** Whom an item waits on: member ids, `firm:<id>` (8.4h), `none` (nobody) (A10a) and `me` (the caller, A12a). */
    waitingOnId?: string;
    /** Member ids and `me` (A13d): items whose open review step still asks them. Reviewers are not on the row, so the client never decides it. */
    reviewerId?: string;
    /** Agent ids, `any` (some agent) and `none` (no agent) (6.3b). */
    delegate?: string;
    /** `me` only (6.3b): items whose agent waits for the caller's answer. Who asks whom is not on the row, so the client never decides it. */
    agentAsks?: 'me';
    /** `me` only: the server reads the caller from the request context. */
    watching?: 'me';
    parentId?: string;
    due?: string;
    q?: string;
    /** A named sort (`LIST_SORTS`) or `cf:<fieldId>` (A5b); with `agentAsks`, `asked` (6.3b). */
    order?: string;
    dir?: 'asc' | 'desc';
    /** Custom-field conditions (A5c): field id → `<op>[:<operand>]`, sent as `cf.<id>`. */
    customFields?: Record<string, string>;
}

export const LIST_FILTER_KEYS = [
    'projectId',
    'teamId',
    'stateId',
    'stateCategory',
    'typeId',
    'priority',
    'labelId',
    'assigneeId',
    'createdById',
    'cycleId',
    'milestoneId',
    'goalId',
    'initiativeId',
    'waitingOnId',
    'reviewerId',
    'delegate',
    'agentAsks',
    'watching',
    'parentId',
    'due',
    'q',
    'order',
    'dir',
] as const satisfies ReadonlyArray<keyof WorkItemListFilters>;

/** Drop empty values, so `{ q: '' }` and `{}` are one cache key. */
export function normaliseFilters(filters: WorkItemListFilters): WorkItemListFilters {
    const out: WorkItemListFilters = {};
    for (const key of LIST_FILTER_KEYS) {
        const value = filters[key];
        if (typeof value === 'string' && value.trim() !== '') (out as Record<string, string>)[key] = value.trim();
    }
    const cf = Object.entries(filters.customFields ?? {}).filter(([, v]) => typeof v === 'string' && v !== '');
    if (cf.length) out.customFields = Object.fromEntries(cf.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    return out;
}

/** The query string, keys in a fixed order so equal filters are equal keys. */
export function listQueryString(filters: WorkItemListFilters, extra: Record<string, string | undefined> = {}): string {
    const params = new URLSearchParams();
    const f = normaliseFilters(filters);
    for (const key of LIST_FILTER_KEYS) {
        const value = f[key];
        if (value) params.set(key, value);
    }
    for (const [fieldId, value] of Object.entries(f.customFields ?? {})) params.set(`cf.${fieldId}`, value);
    for (const [key, value] of Object.entries(extra)) if (value) params.set(key, value);
    return params.toString();
}

function inList(raw: string | undefined, value: string | null): boolean | undefined {
    if (!raw) return undefined;
    const values = raw.split(',').filter(Boolean);
    if (value === null) return values.includes('none');
    return values.includes(value);
}

/** The `delegate` filter against a row; undecided for a row that came without its agent (a refused write's). */
function delegateMatches(raw: string | undefined, delegate: WorkItemRow['delegate']): boolean | undefined {
    if (!raw || delegate === undefined) return undefined;
    const values = raw.split(',').filter(Boolean);
    return delegate === null ? values.includes('none') : values.includes('any') || values.includes(delegate.agentId);
}

/** Does the list name the caller as the person items wait on (`waitingOnId=me`, A12a)? */
export function waitsOnMe(filters: WorkItemListFilters): boolean {
    return !!filters.waitingOnId?.split(',').some((v) => v.trim() === 'me');
}

/** Does the list filter by reviewers (A13d)? A review write reads those lists again. */
export function filtersByReviewer(filters: WorkItemListFilters): boolean {
    return !!filters.reviewerId?.trim();
}

/** Does `row` belong in a list loaded with `filters`? `unknown` when a facet the client cannot evaluate is set. */
export function rowBelongs(filters: WorkItemListFilters, row: WorkItemRow): 'yes' | 'no' | 'unknown' {
    const f = normaliseFilters(filters);
    const checks: Array<boolean | undefined> = [
        inList(f.projectId, row.projectId),
        inList(f.teamId, row.teamId),
        inList(f.stateId, row.stateId),
        inList(f.stateCategory, row.stateCategory),
        inList(f.typeId, row.typeId),
        inList(f.priority, row.priority),
        inList(f.assigneeId, row.assigneeId),
        inList(f.createdById, row.createdByUserId),
        inList(f.parentId, row.parentId),
        // `current` names cycles only the server resolves: undecided here.
        f.cycleId && !f.cycleId.split(',').includes('current') ? inList(f.cycleId, row.cycleId ?? null) : undefined,
        inList(f.milestoneId, row.milestoneId ?? null),
        f.waitingOnId && !waitsOnMe(f) ? inList(f.waitingOnId, waitingOnKeyOf(row)) : undefined,
        delegateMatches(f.delegate, row.delegate),
        f.labelId ? f.labelId.split(',').some((id) => row.labelIds.includes(id)) : undefined,
    ];
    if (checks.some((c) => c === false)) return 'no';
    // The watcher set is not on the row: a watch or unwatch revalidates the lists.
    // `waitingOnId=me` names the caller only the server knows: a waiting-on write revalidates those lists.
    // `reviewerId` reads reviewer rows the row does not carry: a review write revalidates those lists.
    // `agentAsks` reads the item's session and who started it (6.3b): the list route answers it.
    // A field condition is the server's to decide (A5c).
    // `goalId` and `initiativeId` resolve through the goal tree and projects only the server reads (A16c).
    if (f.q || f.due || f.watching || f.reviewerId || f.agentAsks || f.goalId || f.initiativeId || waitsOnMe(f) || f.customFields || f.cycleId?.split(',').includes('current')) return 'unknown';
    return f.delegate && row.delegate === undefined ? 'unknown' : 'yes';
}

/** Byte-wise key order (`COLLATE "C"`): never `localeCompare`. */
export function compareSortKeys(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

/** Whether the client can place a row in a list of `order`: the manual order, and recently changed first (A5b). */
export function clientOrdered(order: string | undefined, dir?: 'asc' | 'desc'): boolean {
    return !order || order === 'manual' || (order === 'updated' && dir !== 'asc');
}

/** Where a row sits in a list of the given order (only the orders `clientOrdered` admits; 0 for any other). */
export function compareRows(order: string | undefined, a: WorkItemRow, b: WorkItemRow, dir?: 'asc' | 'desc'): number {
    if (!clientOrdered(order, dir)) return 0;
    if (order === 'updated') return a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : compareSortKeys(b.id, a.id);
    return compareSortKeys(a.sortKey, b.sortKey) || compareSortKeys(a.id, b.id);
}
