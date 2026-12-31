/**
 * The PM module's work items (Islestone module A2; Islestone's
 * `WorkItemRepository.ts`, same licensor, at its 2.2 shape: cycles,
 * milestones, waiting on, custom fields, goals, estimates, answers, reviews,
 * search and the workload reads arrive with their areas; the timeline's came
 * with A15, the calendar's with A17).
 *
 * Every read and write carries `tenantId`, `deletedAt` and the caller's
 * project visibility EXPLICITLY in its own `where`: no soft-delete extension
 * rewrites these reads. The version check is the `WHERE` of one `updateMany`,
 * never a read then an update. Every write that changes more than one item
 * takes a `LockedWorkItemIds`, which only the lock methods here mint, in id
 * order (Islestone's decision 173).
 */
import { Prisma, type WorkflowStateCategory, type WorkItemPriority } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import { onceInRead } from '@/lib/db/shared-read';
import { customFieldValueSelect, ITEM_VALUES_TAKE } from './CustomFieldRepository';
import { recordNotice } from '@/lib/pm/live/collector';
import {
    buildKeysetWhere,
    buildSortWhere,
    keysetOrderBy,
    sortOrderBy,
    sortValuesOf,
    type CursorPayload,
    type KeysetOrder,
    type SortColumn,
    type SortCursor,
    type SortSpec,
} from '@/lib/pm/pagination';
import { firmOfKey } from '@/lib/pm/firms/firm';
import { containsPattern, escapeLike } from '@/lib/db/like-text';
import { SEARCH_ROW_CAP, prefixPattern } from '@/lib/pm/search/query';
import { CUSTOM_FIELD_TYPE_SPECS, type CustomFieldType } from '@/lib/pm/work-items/custom-fields';
import { DEFAULT_SORT_DIRECTION, type ListSort, type SortDirection } from '@/lib/pm/work-items/list-sorts';
import { WORK_ITEM_IDS_FILTER_MAX } from '@/lib/pm/work-items/rows';
import type { CustomFieldCondition } from '@/app-layer/domain/pm/custom-field';
import { badRequest } from '@/lib/errors/types';
import type { RequestContext } from '@/app-layer/types';
import { parseEnumListFilter, parseIdListFilter } from '@/app-layer/domain/pm/list-filter';
import { DUE_FILTERS, DUE_SOON_DAYS, type DueFilter } from '@/app-layer/domain/pm/work-item-due';
import { OPEN_CATEGORY_FILTER, WORKFLOW_STATE_CATEGORIES } from '@/app-layer/domain/pm/workflow-state';
import { JOB_PROJECT_VISIBILITY_WHERE, projectVisibilityArgs, projectVisibilityWhere, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { itemTexts, markKnowledge } from './knowledge-marks';
import { ReviewRepository, type ReviewGlanceRound } from './ReviewRepository';
import { SEARCH_MATCH_CAP } from './SearchVectorRepository';
import { isLocked, mintLockedWorkItemIds, type LockedWorkItemIds } from './work-item-locks';
import { itemNotices, itemPartNotices, movedNotices } from './work-item-notices';
import { ITEM_LABELS_TAKE, WorkItemBesideRepository, type Beside } from './WorkItemBesideRepository';

const PRIORITIES: readonly WorkItemPriority[] = ['NONE', 'URGENT', 'HIGH', 'MEDIUM', 'LOW'];

/** Nested reads on the detail view are bounded; `_count` gives the totals. */
export const DETAIL_RELATION_TAKE = 50;

/** The Deleted view's cap (one past it marks truncation). */
export const WORK_ITEM_DELETED_LIST_CAP = 200;

export interface WorkItemFilters {
    projectId?: string;
    teamId?: string;
    typeId?: string;
    stateId?: string;
    /** Comma-joinable categories. */
    stateCategory?: string;
    /** Comma-joinable priorities. */
    priority?: string;
    labelId?: string;
    /** An item id, or `none` for top-level items only. */
    parentId?: string;
    /** A member's user id, or `none` for unassigned. */
    assigneeId?: string;
    /** Cycle ids and `none` (no cycle), comma-joined (A6c); the usecase resolves `current` first. */
    cycleId?: string;
    /** Milestone ids and `none` (no milestone), comma-joined (A7a). */
    milestoneId?: string;
    /**
     * Goal ids, comma-joined (A16b). Never read here: the list usecase
     * resolves it (`resolveListFiltersInTx`) into `goalScope`, and a where
     * built with it unresolved is refused.
     */
    goalId?: string;
    /** Initiative ids, comma-joined (A16b); resolved into `initiativeProjectIds` by the usecase, like `goalId`. */
    initiativeId?: string;
    /**
     * INTERNAL, never from a request: the `goalId` filter resolved (Islestone's
     * decisions 211 and 220). An item matches when its project is under one of
     * the goals' live initiatives (`projectIds`) or it names one of the goals'
     * live subtree directly (`goalIds`).
     */
    goalScope?: { projectIds: readonly string[]; goalIds: readonly string[] };
    /** INTERNAL, never from a request: the `initiativeId` filter resolved to the initiatives' projects. */
    initiativeProjectIds?: readonly string[];
    /** Whom the item waits on, comma-joined (A10a): user ids, `firm:<id>` (8.4h), `none` (nobody) and `me` (the caller, A12a). */
    waitingOnId?: string;
    /** User ids and `me` (the caller), comma-joined (A13d): items whose open review step still asks them. */
    reviewerId?: string;
    /**
     * `reviewerId` resolved to its items by `resolveListFiltersInTx` when at
     * most `REVIEW_FILTER_ITEMS_MAX` match (A41d). Asked inside the list, the
     * reviewers were joined to every live project before an item was read.
     */
    reviewItemIds?: readonly string[];
    /** Agent ids, `any` (some agent) and `none` (no agent), comma-joined (6.3b). */
    delegate?: string;
    /** `me`: items whose agent waits for an answer from the CALLER, their assignee or whoever handed them over (6.3b). */
    agentAsks?: 'me';
    /** The creator's user id (comma-joinable). */
    createdById?: string;
    /** `me`: the items the CALLER watches, read from the request context. */
    watching?: 'me';
    /** `overdue`, `next7d` or `soon`; open items only. */
    due?: DueFilter;
    /** Title text; an exact key hit is passed as `keyHit`. */
    q?: string;
    /**
     * INTERNAL, never from a request: the items whose title (stemmed),
     * description or a live comment matches `q` in full text (A11a;
     * `titleFullTextIds`, `SearchVectorRepository.matchItems`), set by
     * `resolveListFiltersInTx`. Widens the `q` match; ignored without `q`.
     */
    fullTextMatchIds?: readonly string[];
    /**
     * INTERNAL, never from a request: the live, visible items whose title
     * holds `q` (`titleSubstringIds`; Islestone's decision 245), set by
     * `resolveListFiltersInTx` when fewer than the cap matched. When set, `q`
     * matches these ids instead of `title ILIKE '%q%'`, which row-level
     * security keeps from using the trigram index; when not set (a broad `q`,
     * or a read that also holds archived or deleted items, which the search
     * functions never return), the filter keeps the `ILIKE` itself.
     */
    titleSubstringMatchIds?: readonly string[];
    /** Item ids (comma-joined, at most 100): which of these the list holds. */
    ids?: string;
    /** Include archived projects' items (default: excluded). */
    includeArchived?: boolean;
    /**
     * Custom-field conditions, each already parsed against its field by the
     * usecase (`resolveListCustomFields`, A5b); never the request's raw text.
     */
    customFields?: ReadonlyArray<{ field: { id: string; type: CustomFieldType }; condition: CustomFieldCondition }>;
}

/**
 * The filters `openCountsByProject`'s per-project probe applies itself
 * (Islestone's decision 557): the project filters on `Project`, the rest on the
 * item's own columns, each with `_buildWhere`'s meaning. `goalId` and
 * `initiativeId` are read only in their resolved forms (`goalScope`,
 * `initiativeProjectIds`), as `_buildWhere` reads them; `includeArchived` is
 * overridden (a forecast leaves archived projects out). Any other filter with
 * a value keeps the grouped read.
 */
export const OPEN_COUNT_PROBE_FILTERS: ReadonlySet<keyof WorkItemFilters> = new Set<keyof WorkItemFilters>([
    'projectId',
    'teamId',
    'typeId',
    'priority',
    'parentId',
    'assigneeId',
    'createdById',
    'waitingOnId',
    'cycleId',
    'milestoneId',
    'goalId',
    'goalScope',
    'initiativeId',
    'initiativeProjectIds',
    'includeArchived',
    'customFields',
]);

/** A comma-joined id list's members as `parseIdListFilter` reads them, or null for no filter. */
function idListOf(raw: string | undefined): string[] | null {
    const parsed = parseIdListFilter(raw);
    if (parsed === undefined) return null;
    return typeof parsed === 'string' ? [parsed] : parsed.in;
}

/** The members of a comma-joined filter, each once; `me` is whoever asks (My Work's "Waiting on me", A12a), as `watching=me` is. */
const membersOf = (raw: string, me?: string): string[] => [
    ...new Set(
        raw
            .split(',')
            .map((m) => m.trim())
            .filter(Boolean)
            .map((m) => (me !== undefined && m === 'me' ? me : m)),
    ),
];

/** What the filter "Waiting on" asks for: items that wait on nobody, on one of these people, or (8.4h) on one of these firms. */
function waitingOnAsked(raw: string, me: string): { none: boolean; users: string[]; firms: string[] } {
    const members = membersOf(raw, me);
    const firms = members.flatMap((m) => firmOfKey(m) ?? []);
    return { none: members.includes('none'), users: members.filter((m) => m !== 'none' && firmOfKey(m) === null), firms };
}

/** A nullable column's ids-or-`none` filter (`cycleId`, `milestoneId`), as `_buildWhere` builds it. */
function idsOrNoneSql(column: Prisma.Sql, raw: string): Prisma.Sql {
    const members = membersOf(raw);
    const ids = members.filter((m) => m !== 'none');
    const none = members.length !== ids.length;
    if (none && ids.length > 0) return Prisma.sql` AND (${column} IS NULL OR ${column} = ANY(${ids}::text[]))`;
    if (none) return Prisma.sql` AND ${column} IS NULL`;
    return Prisma.sql` AND ${column} = ANY(${ids}::text[])`;
}

/** An id list or `none` alone (`parentId`, `assigneeId`), as `_buildWhere` reads them. */
function idsOrNullSql(column: Prisma.Sql, raw: string): Prisma.Sql {
    if (raw === 'none') return Prisma.sql` AND ${column} IS NULL`;
    const ids = idListOf(raw);
    return ids ? Prisma.sql` AND ${column} = ANY(${ids}::text[])` : Prisma.empty;
}

/**
 * The probe's two fragments (`items` on `WorkItem w`, `projects` on `Project
 * p`) for filters it applies, or null when a filter needs the list's own
 * `where` (`WorkItemRepository.openCountsByProject`).
 */
function openCountProbe(ctx: RequestContext, filters: WorkItemFilters): { items: Prisma.Sql; projects: Prisma.Sql } | null {
    for (const [key, value] of Object.entries(filters) as Array<[keyof WorkItemFilters, unknown]>) {
        if (value !== undefined && !OPEN_COUNT_PROBE_FILTERS.has(key)) return null;
    }
    if ((filters.customFields ?? []).length > 0) return null;
    // Unresolved, `_buildWhere` refuses them: the grouped read throws its own error.
    if ((filters.goalId && !filters.goalScope) || (filters.initiativeId && !filters.initiativeProjectIds)) return null;
    const items: Prisma.Sql[] = [];
    const projects: Prisma.Sql[] = [];
    const projectIds = idListOf(filters.projectId);
    if (projectIds) projects.push(Prisma.sql` AND p."id" = ANY(${projectIds}::text[])`);
    // An item's team is its project's, by the composite key.
    const teamIds = idListOf(filters.teamId);
    if (teamIds) projects.push(Prisma.sql` AND p."teamId" = ANY(${teamIds}::text[])`);
    if (filters.initiativeProjectIds) projects.push(Prisma.sql` AND p."id" = ANY(${[...filters.initiativeProjectIds]}::text[])`);
    const typeIds = idListOf(filters.typeId);
    if (typeIds) items.push(Prisma.sql` AND w."typeId" = ANY(${typeIds}::text[])`);
    const priority = parseEnumListFilter<WorkItemPriority>(filters.priority, PRIORITIES, 'priority');
    if (priority) items.push(Prisma.sql` AND w."priority"::text = ANY(${typeof priority === 'string' ? [priority] : priority.in}::text[])`);
    if (filters.parentId) items.push(idsOrNullSql(Prisma.sql`w."parentId"`, filters.parentId));
    if (filters.assigneeId) items.push(idsOrNullSql(Prisma.sql`w."assigneeId"`, filters.assigneeId));
    const creators = idListOf(filters.createdById);
    if (creators) items.push(Prisma.sql` AND w."createdByUserId" = ANY(${creators}::text[])`);
    if (filters.waitingOnId !== undefined) {
        const { none, users, firms } = waitingOnAsked(filters.waitingOnId, ctx.userId);
        const any = [
            ...(none ? [Prisma.sql`(w."waitingOnUserId" IS NULL AND w."waitingOnFirmId" IS NULL)`] : []),
            ...(users.length > 0 || (!none && firms.length === 0) ? [Prisma.sql`w."waitingOnUserId" = ANY(${users}::text[])`] : []),
            ...(firms.length > 0 ? [Prisma.sql`w."waitingOnFirmId" = ANY(${firms}::text[])`] : []),
        ];
        items.push(Prisma.sql` AND (${Prisma.join(any, ' OR ')})`);
    }
    if (filters.cycleId !== undefined) items.push(idsOrNoneSql(Prisma.sql`w."cycleId"`, filters.cycleId));
    if (filters.milestoneId !== undefined) items.push(idsOrNoneSql(Prisma.sql`w."milestoneId"`, filters.milestoneId));
    if (filters.goalScope) {
        items.push(Prisma.sql` AND (w."projectId" = ANY(${[...filters.goalScope.projectIds]}::text[]) OR w."goalId" = ANY(${[...filters.goalScope.goalIds]}::text[]))`);
    }
    return { items: items.length ? Prisma.join(items, '') : Prisma.empty, projects: projects.length ? Prisma.join(projects, '') : Prisma.empty };
}

export interface KeyHit {
    projectId: string;
    number: number;
}

/** The list orders: manual (`sortKey`) and recently changed (`updatedAt`, desc). */
export const LIST_ORDERS = {
    manual: { column: 'sortKey', direction: 'asc', kind: 'string' },
    updated: { column: 'updatedAt', direction: 'desc', kind: 'date' },
} as const satisfies Record<string, KeysetOrder>;
export type ListOrderName = keyof typeof LIST_ORDERS;

/**
 * The columns of each named list sort (Islestone's 2.4; A5b): nulls last;
 * `manual` has one direction; `key` is the project's prefix, then the
 * number. Each in-project sort is backed by a `[tenantId, projectId,
 * <column>, id]` index.
 */
export function listSortSpec(sort: ListSort, direction?: SortDirection): SortSpec {
    const dir = sort === 'manual' ? 'asc' : (direction ?? DEFAULT_SORT_DIRECTION[sort]);
    const one = (path: string[], kind: SortColumn['kind'], nullable = false): SortSpec => ({
        columns: [{ path, direction: dir, kind, nullable }],
    });
    switch (sort) {
        case 'manual':
            return one(['sortKey'], 'string');
        case 'updated':
            return one(['updatedAt'], 'date');
        case 'created':
            return one(['createdAt'], 'date');
        case 'due':
            return one(['dueDate'], 'date', true);
        case 'priority':
            return one(['priorityRank'], 'number');
        case 'key':
            return {
                columns: [
                    { path: ['project', 'keyPrefix'], direction: dir, kind: 'string' },
                    { path: ['number'], direction: dir, kind: 'number' },
                ],
            };
    }
}

/** The sort of the waiting sessions (`listByQuestion`, 6.3b): the oldest question first. */
export const QUESTION_SORT: SortSpec = { columns: [{ path: ['waitsSince'], direction: 'asc', kind: 'date' }] };

/** The sort of a custom field's value rows (phase 0 of `listByCustomField`). */
export function customFieldValueSortSpec(type: CustomFieldType, direction: SortDirection): SortSpec {
    const column = CUSTOM_FIELD_TYPE_SPECS[type].column;
    // A checkbox's rows are all `true`: the constant type column carries the
    // direction, and the row id orders them.
    if (type === 'CHECKBOX') return { columns: [{ path: ['fieldType'], direction, kind: 'string' }] };
    if (column === 'optionId') return { columns: [{ path: ['option', 'sortKey'], direction, kind: 'string' }] };
    return { columns: [{ path: [column], direction, kind: column === 'dateValue' ? 'date' : 'string' }] };
}

/**
 * A custom-field condition as a relation filter over `CustomFieldValue`
 * (Islestone's 2.4; A5b). `empty` and every "not" read `none` (no value
 * row), so a negative condition includes empty values. Each is served by the
 * value table's `[tenantId, fieldId, <column>]` index. `contains` finds the
 * text as it was typed: Prisma hands it to `ILIKE` without escaping it.
 */
export function customFieldWhere(
    ctx: Pick<RequestContext, 'tenantId'>,
    field: { id: string; type: CustomFieldType },
    condition: CustomFieldCondition,
): Prisma.WorkItemWhereInput {
    const base = { tenantId: ctx.tenantId, fieldId: field.id };
    const has = (extra: Prisma.CustomFieldValueWhereInput): Prisma.WorkItemWhereInput => ({ customFieldValues: { some: { ...base, ...extra } } });
    const none: Prisma.WorkItemWhereInput = { customFieldValues: { none: base } };
    const column = CUSTOM_FIELD_TYPE_SPECS[field.type].column;
    switch (condition.op) {
        case 'empty':
            return none;
        case 'set':
            return has({});
        case 'is':
            return condition.checked ? has({}) : none;
        case 'any': {
            const or: Prisma.WorkItemWhereInput[] = [];
            if (condition.ids.length) or.push(has({ [column]: { in: condition.ids } }));
            if (condition.orEmpty) or.push(none);
            return { OR: or };
        }
        default:
            break;
    }
    if ('number' in condition) {
        return has({ numberValue: condition.op === 'eq' ? condition.number : { [condition.op]: condition.number } });
    }
    if ('date' in condition) {
        const d = new Date(`${condition.date}T00:00:00.000Z`);
        const ops = { eq: 'equals', before: 'lt', after: 'gt', onOrBefore: 'lte', onOrAfter: 'gte' } as const;
        return has({ dateValue: { [ops[condition.op]]: d } });
    }
    return has({ textValue: condition.op === 'contains' ? { contains: escapeLike(condition.text), mode: 'insensitive' } : condition.text });
}

/** A row's own columns, for a list that reads the rest of the row in one statement (`WorkItemBesideRepository`). */
const workItemColumns = {
    id: true,
    number: true,
    title: true,
    projectId: true,
    teamId: true,
    typeId: true,
    stateId: true,
    stateCategory: true,
    priority: true,
    /** The priority sort's column (A5b): its cursor reads it from the row. */
    priorityRank: true,
    assigneeId: true,
    /** A6a: the cycle the item is planned in. */
    cycleId: true,
    /** A7a: the project milestone the item counts towards. */
    milestoneId: true,
    /** A16b: the goal the item names itself. */
    goalId: true,
    /** A10a: the person a waiting item waits on, or (8.4h) the firm, with its name. */
    waitingOnUserId: true,
    /** 6.3b: the agent it is handed to. `withDelegates` reads it; `toWorkItemDto` answers no bare id. */
    delegateAgentId: true,
    /** A10c: the comment marked as the item's answer. */
    answerCommentId: true,
    /** A19a: the two estimate columns; a page shows the one the item's team's unit counts. */
    estimatePoints: true,
    estimateMinutes: true,
    /** A7d: the repeat the item is an occurrence of, and its date. */
    recurrenceId: true,
    occurrenceOn: true,
    createdByUserId: true,
    parentId: true,
    sortKey: true,
    startDate: true,
    dueDate: true,
    startedAt: true,
    completedAt: true,
    cancelledAt: true,
    version: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.WorkItemSelect;

export const workItemListSelect = {
    ...workItemColumns,
    project: { select: { keyPrefix: true } },
    labels: { select: { labelId: true }, take: ITEM_LABELS_TAKE, orderBy: { labelId: 'asc' } },
    waitingOnFirm: { select: { id: true, firmName: true } },
    /** A7d: the repeat set on the item, for the series mark. */
    repeat: { select: { id: true } },
} satisfies Prisma.WorkItemSelect;

/**
 * A list row with its custom-field values (A5b): every field of the project,
 * and a multi-select's options. Read only for a list of ONE project, the one
 * place fields show (Islestone's 2.4: the Work items page and My Work offer
 * none), so a cross-project list does not pay for values it never shows.
 */
export const workItemListSelectWithValues = {
    ...workItemListSelect,
    customFieldValues: { select: customFieldValueSelect, take: ITEM_VALUES_TAKE, orderBy: { id: 'asc' } },
} satisfies Prisma.WorkItemSelect;

/** A list row; `customFieldValues` only when the list read its values, `reviewRounds` by `withReviewRounds` after the page. */
export type WorkItemListRow = Prisma.WorkItemGetPayload<{ select: typeof workItemListSelect }> & {
    reviewRounds: readonly ReviewGlanceRound[];
    customFieldValues?: Prisma.WorkItemGetPayload<{ select: typeof workItemListSelectWithValues }>['customFieldValues'];
    /** Of a list's row alone ({@link ListedWorkItemRow}). */
    glance?: Beside['glance'];
};

/** A row of a list, with what the list's second statement brought beside it: the status of its agent's live session and the number of its files. */
export type ListedWorkItemRow = WorkItemListRow & Pick<Beside, 'glance'>;

/**
 * What the timeline reads per item (A15): never a description, a comment or a
 * custom-field value (titles are plaintext).
 */
export const workItemTimelineSelect = {
    id: true,
    number: true,
    title: true,
    projectId: true,
    teamId: true,
    typeId: true,
    stateCategory: true,
    assigneeId: true,
    parentId: true,
    sortKey: true,
    startDate: true,
    dueDate: true,
    startedAt: true,
    completedAt: true,
    milestoneId: true,
    version: true,
    project: { select: { keyPrefix: true, name: true, dueDate: true, archivedAt: true } },
} satisfies Prisma.WorkItemSelect;

export type WorkItemTimelineRow = Prisma.WorkItemGetPayload<{ select: typeof workItemTimelineSelect }>;

/**
 * What the calendar view reads per item (A17): never a description, a comment
 * or a custom-field value (titles are plaintext).
 */
export const workItemCalendarSelect = {
    id: true,
    number: true,
    title: true,
    projectId: true,
    teamId: true,
    typeId: true,
    stateCategory: true,
    assigneeId: true,
    parentId: true,
    cycleId: true,
    milestoneId: true,
    startDate: true,
    dueDate: true,
    version: true,
    project: { select: { keyPrefix: true, name: true, dueDate: true, archivedAt: true } },
} satisfies Prisma.WorkItemSelect;

export type WorkItemCalendarRow = Prisma.WorkItemGetPayload<{ select: typeof workItemCalendarSelect }>;

/** What the Workload page reads of a counted item (A21b): no description, comment or field value, no relation. */
export const workItemWorkloadSelect = {
    id: true,
    number: true,
    title: true,
    projectId: true,
    teamId: true,
    assigneeId: true,
    startDate: true,
    dueDate: true,
    estimateMinutes: true,
} satisfies Prisma.WorkItemSelect;

export type WorkItemWorkloadRow = Prisma.WorkItemGetPayload<{ select: typeof workItemWorkloadSelect }>;

/** Whether a list reads its rows' values: it names exactly one project. */
function listReadsValues(filters: WorkItemFilters): boolean {
    return filters.projectId !== undefined && /^[^,]+$/.test(filters.projectId.trim());
}

/** What every write reads first: the live, visible item and its project's state. */
export const workItemGateSelect = {
    id: true,
    number: true,
    title: true,
    projectId: true,
    teamId: true,
    typeId: true,
    stateId: true,
    stateCategory: true,
    assigneeId: true,
    delegateAgentId: true,
    cycleId: true,
    milestoneId: true,
    goalId: true,
    waitingOnUserId: true,
    waitingOnFirmId: true,
    answerCommentId: true,
    estimatePoints: true,
    estimateMinutes: true,
    parentId: true,
    sortKey: true,
    startedAt: true,
    startDate: true,
    dueDate: true,
    /** A7d: the series it is an occurrence of, and its date. */
    recurrenceId: true,
    occurrenceOn: true,
    version: true,
    deletedAt: true,
    deletionId: true,
    project: { select: { keyPrefix: true, archivedAt: true, deletedAt: true, timeBillableByDefault: true, agentMonthlyTokenBudget: true } },
} satisfies Prisma.WorkItemSelect;

export type WorkItemGateRow = Prisma.WorkItemGetPayload<{ select: typeof workItemGateSelect }>;

/** What a due reminder reads: how the item is named, when it is due and whose it is (A12c). */
const dueReminderSelect = {
    id: true,
    number: true,
    title: true,
    dueDate: true,
    stateCategory: true,
    assigneeId: true,
    waitingOnUserId: true,
    projectId: true,
    project: { select: { keyPrefix: true } },
} satisfies Prisma.WorkItemSelect;

export type DueReminderRow = Prisma.WorkItemGetPayload<{ select: typeof dueReminderSelect }>;

/** A write that changes what the item shows (version increases with it). */
export type WorkItemPatch = Partial<{
    title: string;
    description: string | null;
    descriptionJson: string | null;
    priority: WorkItemPriority;
    startDate: Date | null;
    dueDate: Date | null;
    typeId: string;
    assigneeId: string | null;
    stateId: string;
    stateCategory: WorkflowStateCategory;
    startedAt: Date | null;
    completedAt: Date | null;
    cancelledAt: Date | null;
    parentId: string | null;
    /** A6a: the item's cycle (`setWorkItemCycle`). */
    cycleId: string | null;
    /** A7a: the item's milestone (`setWorkItemMilestone`). */
    milestoneId: string | null;
    /** A16b: the goal it names (`setWorkItemGoal`). */
    goalId: string | null;
    /** A10a: the person it waits on (`setWorkItemWaitingOn`, and null on a close). */
    waitingOnUserId: string | null;
    /** 8.4h: the firm it waits on. On a close, and where a person is named, the database clears it. */
    waitingOnFirmId: string | null;
    /** A10c: its marked answer (`work-item-answer.ts`). */
    answerCommentId: string | null;
    /** A19a: its estimate, the column of its team's unit (`setWorkItemEstimate`). */
    estimatePoints: number | null;
    estimateMinutes: number | null;
    /** 6.3a: the agent working on it (`delegate.ts`). Clearing the assignee clears it too, by a trigger. */
    delegateAgentId: string | null;
}>;

/** Whether a patch writes what the item says: what search by meaning is built from (`workItemKnowledgeText`). */
const writesText = (patch: WorkItemPatch): boolean => patch.title !== undefined || patch.description !== undefined;

/** `YYYY-MM-DD` of UTC midnight of `d`. */
export function utcDay(d: Date): Date {
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

/** The user ids a `reviewerId` filter names, `me` being the caller. */
export function reviewersOfFilter(ctx: Pick<RequestContext, 'userId'>, reviewerId: string): string[] {
    const named = reviewerId.split(',').map((m) => m.trim()).filter(Boolean);
    return [...new Set(named.map((m) => (m === 'me' ? ctx.userId : m)))];
}

/** One row of an item's ancestry (`WorkItemRepository.ancestry`, A16b). Never a description. */
export interface AncestryRow {
    kind: 'item' | 'project' | 'initiative' | 'goal' | 'direct_goal';
    id: string;
    /** 0 for the item, its project, its initiative and the nearest goal of each chain; up from there. */
    depth: number;
    label: string;
    /** An item's number. */
    num: number | null;
    /** A project's key prefix, or a goal's or an initiative's status. */
    code: string | null;
    archived: boolean;
}

/** The parent levels an ancestry walks, and the goal levels above the nearest goal. */
export const ANCESTRY_ITEM_DEPTH = 5;
export const ANCESTRY_GOAL_DEPTH = 2;

/** One group of the roadmap's aggregate (`roadmapAggregate`, A16e). */
export interface RoadmapAggregateRow {
    /** `p`: the project path (per project, milestone, category); `g`: the direct path (per goal, project, team, category). */
    path: 'p' | 'g';
    projectId: string;
    goalId: string | null;
    milestoneId: string | null;
    teamId: string | null;
    stateCategory: WorkflowStateCategory;
    count: number;
    minStart: Date | null;
    minDueOnly: Date | null;
    maxDue: Date | null;
    maxStartOnly: Date | null;
}

/** One search row (`WorkItemRepository.findSearchRows`, after `searchTitleIds` or `SearchVectorRepository.matchItems`). */
export interface WorkItemSearchRow {
    id: string;
    title: string;
    number: number;
    keyPrefix: string;
}

/**
 * The rows with their review at a glance (A13d, `reviewSummaryOf`), read after
 * the page by its items alone (A41d): as relations of the row, every list also
 * read the steps and the reviewers of rounds that had ended.
 */
async function withReviewRounds<T extends { id: string }>(db: PrismaTx, ctx: RequestContext, rows: readonly T[]): Promise<Array<T & { reviewRounds: readonly ReviewGlanceRound[] }>> {
    const rounds = await ReviewRepository.glanceOf(db, ctx, rows.map((r) => r.id));
    return rows.map((r) => ({ ...r, reviewRounds: rounds.get(r.id) ?? [] }));
}

export class WorkItemRepository {
    /**
     * The `where` of a list read. `deletedAt: null` is explicit, and the
     * visibility fragment is ANDed so a filter can never overwrite it.
     */
    static _buildWhere(
        ctx: RequestContext,
        v: ProjectVisibility,
        filters: WorkItemFilters = {},
        keyHit: KeyHit | null = null,
        today: Date = new Date(),
    ): Prisma.WorkItemWhereInput {
        const and: Prisma.WorkItemWhereInput[] = [projectVisibilityWhere(v, { includeArchived: filters.includeArchived })];
        const where: Prisma.WorkItemWhereInput = { tenantId: ctx.tenantId, deletedAt: null };

        if (filters.ids) {
            const ids = [...new Set(filters.ids.split(',').map((m) => m.trim()).filter(Boolean))];
            if (ids.length > WORK_ITEM_IDS_FILTER_MAX) throw badRequest(`The ids filter names at most ${WORK_ITEM_IDS_FILTER_MAX} items.`, { reason: 'IDS_FILTER_INVALID' });
            and.push({ id: { in: ids } });
        }
        if (filters.projectId) and.push({ projectId: parseIdListFilter(filters.projectId) });
        if (filters.teamId) and.push({ teamId: parseIdListFilter(filters.teamId) });
        if (filters.typeId) and.push({ typeId: parseIdListFilter(filters.typeId) });
        if (filters.stateId) and.push({ stateId: parseIdListFilter(filters.stateId) });
        const category = parseEnumListFilter<WorkflowStateCategory>(filters.stateCategory, WORKFLOW_STATE_CATEGORIES, 'state category');
        if (category) and.push({ stateCategory: category });
        const priority = parseEnumListFilter<WorkItemPriority>(filters.priority, PRIORITIES, 'priority');
        if (priority) and.push({ priority });
        if (filters.labelId) and.push({ labels: { some: { labelId: parseIdListFilter(filters.labelId) } } });
        if (filters.parentId === 'none') and.push({ parentId: null });
        else if (filters.parentId) and.push({ parentId: parseIdListFilter(filters.parentId) });
        if (filters.assigneeId === 'none') and.push({ assigneeId: null });
        else if (filters.assigneeId) and.push({ assigneeId: parseIdListFilter(filters.assigneeId) });
        if (filters.createdById) and.push({ createdByUserId: parseIdListFilter(filters.createdById) });
        if (filters.cycleId !== undefined) {
            // An empty value (`current` with no current cycle) matches nothing.
            const members = [...new Set(filters.cycleId.split(',').map((m) => m.trim()).filter(Boolean))];
            const none = members.includes('none');
            const ids = members.filter((m) => m !== 'none');
            if (none && ids.length > 0) and.push({ OR: [{ cycleId: null }, { cycleId: { in: ids } }] });
            else if (none) and.push({ cycleId: null });
            else and.push({ cycleId: { in: ids } });
        }
        if (filters.milestoneId !== undefined) {
            const members = [...new Set(filters.milestoneId.split(',').map((m) => m.trim()).filter(Boolean))];
            const none = members.includes('none');
            const ids = members.filter((m) => m !== 'none');
            if (none && ids.length > 0) and.push({ OR: [{ milestoneId: null }, { milestoneId: { in: ids } }] });
            else if (none) and.push({ milestoneId: null });
            else and.push({ milestoneId: { in: ids } });
        }
        // Goals and initiatives (A16b): only their resolved forms are read.
        if ((filters.goalId && !filters.goalScope) || (filters.initiativeId && !filters.initiativeProjectIds)) {
            throw new Error('The goalId and initiativeId filters are resolved by the list usecase before the where is built.');
        }
        if (filters.initiativeProjectIds) and.push({ projectId: { in: [...filters.initiativeProjectIds] } });
        if (filters.goalScope) {
            and.push({ OR: [{ projectId: { in: [...filters.goalScope.projectIds] } }, { goalId: { in: [...filters.goalScope.goalIds] } }] });
        }
        if (filters.waitingOnId !== undefined) {
            const { none, users, firms } = waitingOnAsked(filters.waitingOnId, ctx.userId);
            const ways: Prisma.WorkItemWhereInput[] = [
                ...(none ? [{ waitingOnUserId: null, waitingOnFirmId: null }] : []),
                ...(users.length > 0 ? [{ waitingOnUserId: { in: users } }] : []),
                ...(firms.length > 0 ? [{ waitingOnFirmId: { in: firms } }] : []),
            ];
            // One condition stands by itself, so that it reads its own index.
            and.push(ways.length === 1 ? ways[0]! : ways.length === 0 ? { waitingOnUserId: { in: [] } } : { OR: ways });
        }
        if (filters.reviewItemIds) {
            and.push({ id: { in: [...filters.reviewItemIds] } });
        } else if (filters.reviewerId) {
            // An OPEN step is only ever in an OPEN round: the engine ends steps before rounds.
            and.push({ reviewers: { some: { tenantId: ctx.tenantId, userId: { in: reviewersOfFilter(ctx, filters.reviewerId) }, outcome: null, withdrawnAt: null, step: { status: 'OPEN' } } } });
        }
        if (filters.delegate !== undefined) {
            const members = [...new Set(filters.delegate.split(',').map((m) => m.trim()).filter(Boolean))];
            const ids = members.filter((m) => m !== 'any' && m !== 'none');
            const or: Prisma.WorkItemWhereInput[] = [];
            if (members.includes('none')) or.push({ delegateAgentId: null });
            if (members.includes('any')) or.push({ delegateAgentId: { not: null } });
            else if (ids.length > 0 || or.length === 0) or.push({ delegateAgentId: { in: ids } });
            and.push(or.length === 1 ? or[0]! : { OR: or });
        }
        if (filters.agentAsks) {
            const asking = { tenantId: ctx.tenantId, waitsSince: { not: null } };
            and.push({ OR: [{ assigneeId: ctx.userId, delegateSessions: { some: asking } }, { delegateSessions: { some: { ...asking, startedByUserId: ctx.userId } } }] });
        }
        if (filters.watching !== undefined) {
            if (filters.watching !== 'me') throw badRequest('Invalid watching filter. Must be: me.');
            and.push({ watchers: { some: { tenantId: ctx.tenantId, userId: ctx.userId } } });
        }
        if (filters.due) {
            const day = utcDay(today);
            if (filters.due === 'overdue') {
                and.push({ dueDate: { lt: day }, stateCategory: OPEN_CATEGORY_FILTER });
            } else if (filters.due === 'next7d') {
                and.push({ dueDate: { gte: day, lte: new Date(day.getTime() + 7 * 86_400_000) }, stateCategory: OPEN_CATEGORY_FILTER });
            } else if (filters.due === 'soon') {
                and.push({ dueDate: { lte: new Date(day.getTime() + DUE_SOON_DAYS * 86_400_000) }, stateCategory: OPEN_CATEGORY_FILTER });
            } else {
                throw badRequest(`Invalid due filter. Must be one of: ${DUE_FILTERS.join(', ')}.`);
            }
        }
        if (filters.q) {
            // A typed `%` or `_` matches itself: Prisma passes `contains` into the pattern unescaped.
            const or: Prisma.WorkItemWhereInput[] = filters.titleSubstringMatchIds
                ? [{ id: { in: [...filters.titleSubstringMatchIds] } }]
                : [{ title: { contains: escapeLike(filters.q), mode: 'insensitive' } }];
            if (keyHit) or.push({ projectId: keyHit.projectId, number: keyHit.number });
            // Stemmed titles, descriptions and comments (A11a): ids the same visibility and liveness already filtered.
            if (filters.fullTextMatchIds && filters.fullTextMatchIds.length > 0) or.push({ id: { in: [...filters.fullTextMatchIds] } });
            and.push({ OR: or });
        }
        for (const { field, condition } of filters.customFields ?? []) and.push(customFieldWhere(ctx, field, condition));
        where.AND = and;
        return where;
    }

    /** One page of the live list under a named sort; returns `limit + 1` rows for `computeSortPage`. */
    static async list(
        db: PrismaTx,
        ctx: RequestContext,
        v: ProjectVisibility,
        filters: WorkItemFilters,
        page: { limit: number; sort: SortSpec; cursor?: SortCursor; keyHit?: KeyHit | null; today?: Date },
    ): Promise<ListedWorkItemRow[]> {
        const where = WorkItemRepository._buildWhere(ctx, v, filters, page.keyHit ?? null, page.today);
        if (page.cursor) (where.AND as Prisma.WorkItemWhereInput[]).push(buildSortWhere(page.sort, page.cursor) as Prisma.WorkItemWhereInput);
        const rows = await db.workItem.findMany({
            where,
            orderBy: sortOrderBy(page.sort) as Prisma.WorkItemOrderByWithRelationInput[],
            take: page.limit + 1,
            select: { ...workItemColumns, waitingOnFirmId: true },
        });
        return WorkItemBesideRepository.of(db, ctx, rows, { values: listReadsValues(filters) });
    }

    /**
     * One page of the live list sorted by a custom field (Islestone's 2.4;
     * A5b). Phase 0 reads the field's VALUE rows in value order (a select by
     * its option's order), the items' filters applied as a relation filter;
     * when it runs out, phase 1 reads the items with NO value, by id. Empty
     * values come last in both directions. The cursor is
     * `{ v: [phase, value], id }`, where `id` is the value row's in phase 0
     * and the item's in phase 1. The rows are then read once by id and put
     * in order: three bounded reads, none in a loop. Returns at most
     * `limit + 1` rows, and the cursor of the row at `limit` when there is
     * one more.
     */
    static async listByCustomField(
        db: PrismaTx,
        ctx: RequestContext,
        v: ProjectVisibility,
        filters: WorkItemFilters,
        page: {
            limit: number;
            field: { id: string; type: CustomFieldType };
            direction: SortDirection;
            cursor?: SortCursor;
            keyHit?: KeyHit | null;
            today?: Date;
        },
    ): Promise<{ rows: ListedWorkItemRow[]; next: SortCursor | null }> {
        const itemWhere = WorkItemRepository._buildWhere(ctx, v, filters, page.keyHit ?? null, page.today);
        const spec = customFieldValueSortSpec(page.field.type, page.direction);
        const phase = page.cursor ? page.cursor.v[0] : 0;
        const want = page.limit + 1;
        const picked: Array<{ itemId: string; cursor: SortCursor }> = [];

        if (phase === 0) {
            const where: Prisma.CustomFieldValueWhereInput = {
                tenantId: ctx.tenantId,
                fieldId: page.field.id,
                workItem: itemWhere,
                AND: page.cursor
                    ? [buildSortWhere(spec, { v: page.cursor.v.slice(1, 1 + spec.columns.length), id: page.cursor.id }) as Prisma.CustomFieldValueWhereInput]
                    : [],
            };
            const values = await db.customFieldValue.findMany({
                where,
                orderBy: sortOrderBy(spec) as Prisma.CustomFieldValueOrderByWithRelationInput[],
                take: want,
                select: { id: true, workItemId: true, fieldType: true, textValue: true, numberValue: true, dateValue: true, option: { select: { sortKey: true } } },
            });
            for (const row of values) {
                picked.push({ itemId: row.workItemId, cursor: { v: [0, ...sortValuesOf(spec, row)], id: row.id } });
            }
        }
        if (picked.length < want) {
            const idOp = page.direction === 'asc' ? 'gt' : 'lt';
            const empties = await db.workItem.findMany({
                where: {
                    ...itemWhere,
                    AND: [
                        ...(itemWhere.AND as Prisma.WorkItemWhereInput[]),
                        { customFieldValues: { none: { tenantId: ctx.tenantId, fieldId: page.field.id } } },
                        ...(phase === 1 && page.cursor ? [{ id: idOp === 'gt' ? { gt: page.cursor.id } : { lt: page.cursor.id } }] : []),
                    ],
                },
                orderBy: [{ id: page.direction }],
                take: want - picked.length,
                select: { id: true },
            });
            for (const row of empties) picked.push({ itemId: row.id, cursor: { v: [1, null], id: row.id } });
        }

        const kept = picked.slice(0, want);
        const next = kept.length > page.limit ? kept[page.limit - 1]!.cursor : null;
        return { rows: await WorkItemRepository._rowsInOrder(db, ctx, v, filters, kept.map((p) => p.itemId)), next };
    }

    /**
     * One page of the items whose agent waits for an answer (6.3b), the oldest
     * question first (`QUESTION_SORT`): the waiting sessions are read in that
     * order, `filters` applied to their item, then the rows once by id. A
     * session waits exactly while it has a `waitsSince` (a CHECK), and only
     * that finds the partial index: a bound status does not. Returns
     * at most `limit + 1` rows, and the cursor of the row at `limit` when there
     * is one more; its `id` is the session's.
     */
    static async listByQuestion(
        db: PrismaTx,
        ctx: RequestContext,
        v: ProjectVisibility,
        filters: WorkItemFilters,
        page: { limit: number; cursor?: SortCursor; keyHit?: KeyHit | null },
    ): Promise<{ rows: ListedWorkItemRow[]; next: SortCursor | null }> {
        const { agentAsks, ...ofItem } = filters;
        const and: Prisma.DelegateSessionWhereInput[] = [];
        // Asked of the session at hand: through the item, each one would read every session its item ever had.
        if (agentAsks) and.push({ OR: [{ startedByUserId: ctx.userId }, { workItem: { assigneeId: ctx.userId } }] });
        if (page.cursor) and.push(buildSortWhere(QUESTION_SORT, page.cursor) as Prisma.DelegateSessionWhereInput);
        const waiting = await db.delegateSession.findMany({
            where: {
                tenantId: ctx.tenantId,
                waitsSince: { not: null },
                workItem: WorkItemRepository._buildWhere(ctx, v, ofItem, page.keyHit ?? null),
                AND: and,
            },
            orderBy: sortOrderBy(QUESTION_SORT) as Prisma.DelegateSessionOrderByWithRelationInput[],
            take: page.limit + 1,
            select: { id: true, workItemId: true, waitsSince: true },
        });
        const last = waiting.length > page.limit ? waiting[page.limit - 1]! : null;
        return {
            rows: await WorkItemRepository._rowsInOrder(db, ctx, v, filters, waiting.map((s) => s.workItemId)),
            next: last ? { v: sortValuesOf(QUESTION_SORT, last), id: last.id } : null,
        };
    }

    /** The agents that live, visible items of projects not archived are handed to, by id, at most `take` (6.3b: the filter's options). */
    static async delegateIdsInUse(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, take: number): Promise<string[]> {
        const rows = await db.workItem.groupBy({
            by: ['delegateAgentId'],
            where: { tenantId: ctx.tenantId, deletedAt: null, delegateAgentId: { not: null }, AND: [projectVisibilityWhere(v)] },
            orderBy: { delegateAgentId: 'asc' },
            take,
        });
        return rows.map((r) => r.delegateAgentId).filter((id): id is string => id !== null);
    }

    /** The list rows of a page whose order another table gave, once by id, in the order of `ids`. */
    private static async _rowsInOrder(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, filters: WorkItemFilters, ids: readonly string[]): Promise<ListedWorkItemRow[]> {
        if (ids.length === 0) return [];
        const rows = await db.workItem.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] }, deletedAt: null, AND: [projectVisibilityWhere(v, { includeArchived: true })] },
            take: ids.length,
            select: { ...workItemColumns, waitingOnFirmId: true },
        });
        const byId = new Map<string, ListedWorkItemRow>((await WorkItemBesideRepository.of(db, ctx, rows, { values: listReadsValues(filters) })).map((r) => [r.id, r]));
        return ids.map((id) => byId.get(id)).filter((r): r is ListedWorkItemRow => r !== undefined);
    }

    // ── The timeline (A15) ───────────────────────────────────────────

    /**
     * The timeline's scope: the list's own `where`, so a timeline and a list
     * with the same filters hold the same items, in manual order, at most
     * `take` rows (the caller asks one past its limit to know it is over it,
     * never to cut).
     */
    static async listForTimeline(
        db: PrismaTx,
        ctx: RequestContext,
        v: ProjectVisibility,
        filters: WorkItemFilters,
        page: { take: number; keyHit?: KeyHit | null },
    ): Promise<WorkItemTimelineRow[]> {
        return db.workItem.findMany({
            where: WorkItemRepository._buildWhere(ctx, v, filters, page.keyHit ?? null),
            orderBy: [{ sortKey: 'asc' }, { id: 'asc' }],
            take: page.take,
            select: workItemTimelineSelect,
        });
    }

    /** How many items the list's `where` holds: the count a too-large timeline answers with, and a list the assistant shows (7.3). */
    static async countForTimeline(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, filters: WorkItemFilters, keyHit: KeyHit | null = null): Promise<number> {
        return db.workItem.count({ where: WorkItemRepository._buildWhere(ctx, v, filters, keyHit) });
    }

    /**
     * The timeline's context rows: live items among `ids` in a project the
     * caller sees (archived ones included, shown read-only), in id order, at
     * most `take`.
     */
    static async timelineContextRows(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, ids: readonly string[], take: number): Promise<WorkItemTimelineRow[]> {
        if (ids.length === 0 || take <= 0) return [];
        return db.workItem.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] }, deletedAt: null, AND: [projectVisibilityWhere(v, { includeArchived: true })] },
            orderBy: { id: 'asc' },
            take,
            select: workItemTimelineSelect,
        });
    }

    // ── The calendar (A17) ───────────────────────────────────────────

    /** The list's `where` with one more condition (the calendar's window, its undated items). */
    private static _withCondition(base: Prisma.WorkItemWhereInput, extra: Prisma.WorkItemWhereInput): Prisma.WorkItemWhereInput {
        const and = base.AND === undefined ? [] : Array.isArray(base.AND) ? base.AND : [base.AND];
        return { ...base, AND: [...and, extra] };
    }

    /**
     * The calendar's items: the list's `where` and a due date in `[from, to]`
     * (both date-only, inclusive), by due date, then manual order, at most
     * `take` (the caller reads one past its limit).
     */
    static async listForCalendar(
        db: PrismaTx,
        ctx: RequestContext,
        v: ProjectVisibility,
        filters: WorkItemFilters,
        page: { from: Date; to: Date; take: number; keyHit?: KeyHit | null },
    ): Promise<WorkItemCalendarRow[]> {
        return db.workItem.findMany({
            where: WorkItemRepository._withCondition(WorkItemRepository._buildWhere(ctx, v, filters, page.keyHit ?? null), { dueDate: { gte: page.from, lte: page.to } }),
            orderBy: [{ dueDate: 'asc' }, { sortKey: 'asc' }, { id: 'asc' }],
            take: page.take,
            select: workItemCalendarSelect,
        });
    }

    /** How many items the calendar's window holds: the count a too-large calendar answers with. */
    static async countForCalendar(
        db: PrismaTx,
        ctx: RequestContext,
        v: ProjectVisibility,
        filters: WorkItemFilters,
        page: { from: Date; to: Date; keyHit?: KeyHit | null },
    ): Promise<number> {
        return db.workItem.count({
            where: WorkItemRepository._withCondition(WorkItemRepository._buildWhere(ctx, v, filters, page.keyHit ?? null), { dueDate: { gte: page.from, lte: page.to } }),
        });
    }

    /** The scope's items with no due date: counted on the calendar's summary line, never drawn. */
    static async countWithoutDueDate(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, filters: WorkItemFilters, keyHit: KeyHit | null = null): Promise<number> {
        return db.workItem.count({ where: WorkItemRepository._withCondition(WorkItemRepository._buildWhere(ctx, v, filters, keyHit), { dueDate: null }) });
    }

    // ── Calendar sync (A18; Islestone's 3.3b) ────────────────────────

    /**
     * A member's open items assigned to them with a due date in `[from, to]`,
     * in live, visible, unarchived projects (calendar sync, roadmap 3.3b,
     * decision 226): the desired set of their calendar. Earliest due first,
     * then id; at most `take`. Title, key and due date only: nothing else of
     * an item leaves (decision 229).
     */
    static async listAssignedForCalendarSync(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, userId: string, page: { from: Date; to: Date; take: number }) {
        return db.workItem.findMany({
            where: {
                tenantId: ctx.tenantId,
                assigneeId: userId,
                deletedAt: null,
                stateCategory: OPEN_CATEGORY_FILTER,
                dueDate: { gte: page.from, lte: page.to },
                AND: [projectVisibilityWhere(v)],
            },
            orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
            take: page.take,
            select: { id: true, title: true, number: true, dueDate: true, project: { select: { keyPrefix: true } } },
        });
    }

    /** How many items {@link listAssignedForCalendarSync} would hold without its bound: "1,000 of 1,240". */
    static async countAssignedForCalendarSync(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, userId: string, page: { from: Date; to: Date }): Promise<number> {
        return db.workItem.count({
            where: {
                tenantId: ctx.tenantId,
                assigneeId: userId,
                deletedAt: null,
                stateCategory: OPEN_CATEGORY_FILTER,
                dueDate: { gte: page.from, lte: page.to },
                AND: [projectVisibilityWhere(v)],
            },
        });
    }

    /**
     * The live, visible, unarchived projects in which a member has at least
     * one open item assigned to them, dated or not (calendar sync, decision
     * 227: whose milestones reach their calendar). At most `take`.
     */
    static async projectsWithOpenAssigned(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, userId: string, take: number): Promise<string[]> {
        const rows = await db.workItem.groupBy({
            by: ['projectId'],
            where: {
                tenantId: ctx.tenantId,
                assigneeId: userId,
                deletedAt: null,
                stateCategory: OPEN_CATEGORY_FILTER,
                AND: [projectVisibilityWhere(v)],
            },
            orderBy: { projectId: 'asc' },
            take,
        });
        return rows.map((r) => r.projectId);
    }

    // ── Workload (A21b; Islestone's 3.5b) ────────────────────────────

    /**
     * The counted work of the Workload page (Islestone's decision 292): live,
     * open, assigned or unassigned items in visible, unarchived projects of
     * teams that estimate in hours (read through the project's team in the same
     * statement), with a counted estimate. `assigneeIds` narrows to those people
     * (no unassigned work), `unassignedOnly` to the unassigned; neither, every
     * assignee and the unassigned. `dueOnOrAfter` (a window that starts after the
     * current week) leaves out items due earlier, which only the current week
     * can show; undated and start-only items are always read. By id, at most
     * `take` (the caller reads one past its limit).
     */
    static async listForWorkload(
        db: PrismaTx,
        ctx: RequestContext,
        v: ProjectVisibility,
        query: { assigneeIds?: readonly string[]; unassignedOnly?: boolean; dueOnOrAfter?: Date | null; take: number },
    ): Promise<WorkItemWorkloadRow[]> {
        if (query.assigneeIds && query.assigneeIds.length === 0) return [];
        // The item's team is its project's (the composite key), so the project's team carries the unit.
        const and: Prisma.WorkItemWhereInput[] = [projectVisibilityWhere(v), { project: { team: { estimateUnit: 'HOURS' } } }];
        if (query.dueOnOrAfter) and.push({ OR: [{ dueDate: { gte: query.dueOnOrAfter } }, { dueDate: null }] });
        return db.workItem.findMany({
            where: {
                tenantId: ctx.tenantId,
                deletedAt: null,
                stateCategory: OPEN_CATEGORY_FILTER,
                estimateMinutes: { not: null },
                ...(query.unassignedOnly ? { assigneeId: null } : query.assigneeIds ? { assigneeId: { in: [...query.assigneeIds] } } : {}),
                AND: and,
            },
            orderBy: { id: 'asc' },
            take: query.take,
            select: workItemWorkloadSelect,
        });
    }

    /**
     * What the Workload page names beside the hours (Islestone's decisions 292
     * and 294), per assignee of live, open items in visible, unarchived projects,
     * in ONE statement with each item's team's unit: "Not estimated" (an hours
     * team's items without an hours estimate, and every item of a team that does
     * not estimate) and "Points work" (a points team's items and their points,
     * never converted). Every assignee with an open item is a row, so the caller
     * also learns who holds open work (a deactivated member is shown).
     */
    static async workloadUnplacedCounts(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, query: { assigneeIds?: readonly string[]; take: number }) {
        if (query.assigneeIds && query.assigneeIds.length === 0) return [];
        const all = v.kind === 'ALL';
        const granted = v.kind === 'GRANTED' ? [...v.projectIds] : [];
        // A named set is its own condition (never `$everyone OR …`), so a generic plan can still use the assignee index.
        const narrowed = query.assigneeIds ? Prisma.sql`AND w."assigneeId" = ANY(${[...query.assigneeIds]}::text[])` : Prisma.empty;
        const t = ctx.tenantId;
        const rows = await db.$queryRaw<Array<{ assigneeId: string; notEstimated: number; pointsCount: number; points: number }>>(Prisma.sql`
            SELECT w."assigneeId",
                   (count(*) FILTER (WHERE tm."estimateUnit" IS NULL OR (tm."estimateUnit" = 'HOURS' AND w."estimateMinutes" IS NULL)))::int AS "notEstimated",
                   (count(*) FILTER (WHERE tm."estimateUnit" = 'POINTS'))::int AS "pointsCount",
                   (COALESCE(sum(w."estimatePoints") FILTER (WHERE tm."estimateUnit" = 'POINTS'), 0))::int AS "points"
              FROM "pm"."WorkItem" w
              JOIN "pm"."Project" p ON p."id" = w."projectId" AND p."tenantId" = ${t} AND p."deletedAt" IS NULL AND p."archivedAt" IS NULL
              JOIN "pm"."Team" tm ON tm."id" = w."teamId" AND tm."tenantId" = ${t}
             WHERE w."tenantId" = ${t}
               AND w."deletedAt" IS NULL
               AND w."stateCategory" IN ('BACKLOG', 'UNSTARTED', 'STARTED')
               AND w."assigneeId" IS NOT NULL
               ${narrowed}
               AND (${all}::boolean OR w."projectId" = ANY(${granted}::text[]))
             GROUP BY w."assigneeId"
             ORDER BY w."assigneeId"
             LIMIT ${query.take}`);
        return rows.map((r) => ({ assigneeId: r.assigneeId, notEstimated: r.notEstimated, pointsWork: { count: r.pointsCount, points: r.points } }));
    }

    // ── Analytics (A22a) ─────────────────────────────────────────────

    /**
     * The items a filter on CURRENT values selects (Islestone's decision 315:
     * type, labels, assignee, waiting on, priority, custom fields, goal,
     * created by, reviewer, watching, `q`), deleted ones included: a deletion
     * is a recorded field, judged by the record at each instant, so a deleted
     * item's history still counts while it was live. Only visible, live
     * projects' items (archived included: their history counts); a purged
     * item has no current values and is never selected. At most `take`. The
     * caller passes no recorded or status filter.
     */
    static async idsMatchingCurrentValues(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, filters: WorkItemFilters, opts: { take: number; keyHit?: KeyHit | null }): Promise<string[]> {
        const { deletedAt: _live, ...where } = WorkItemRepository._buildWhere(ctx, v, { ...filters, includeArchived: true }, opts.keyHit ?? null);
        void _live;
        const rows = await db.workItem.findMany({ where, orderBy: { id: 'asc' }, take: opts.take, select: { id: true } });
        return rows.map((r) => r.id);
    }

    /** Live, visible items now per category, under the list's own `where` (the Analytics counts). */
    static async countsByCategory(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, filters: WorkItemFilters, keyHit: KeyHit | null): Promise<Record<WorkflowStateCategory, number>> {
        const where = WorkItemRepository._buildWhere(ctx, v, filters, keyHit);
        const rows = await db.workItem.groupBy({ by: ['stateCategory'], where, _count: { _all: true } });
        const counts: Record<WorkflowStateCategory, number> = { BACKLOG: 0, UNSTARTED: 0, STARTED: 0, DONE: 0, CANCELLED: 0 };
        for (const row of rows) counts[row.stateCategory] = row._count._all;
        return counts;
    }

    /**
     * The open items (Backlog, Unstarted, Started) the filters select now, per
     * project: a forecast's remaining items (A23a). Live items of visible,
     * UNARCHIVED projects only, whatever `includeArchived` says (an archived
     * project's open items are left out of forecasts). One statement, projects
     * with none left out, ordered by project id.
     *
     * One index probe per project in scope (Islestone's decision 557): the
     * visible, live, unarchived projects the project filters name are read from
     * `Project`, and each counts its own items on `"projectId" = p."id"`, which
     * the partial `WorkItem_progress_project_path` answers index only when no
     * item filter needs the row, whatever the statistics say. A filter outside
     * `OPEN_COUNT_PROBE_FILTERS` (labels, a reviewer, watching, custom fields,
     * `q`, ids) keeps a grouped read under the list's own `where`;
     * `tests/integration/pm-forecast-open-counts.test.ts` holds both equal.
     */
    static async openCountsByProject(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, filters: WorkItemFilters, keyHit: KeyHit | null): Promise<Array<{ projectId: string; count: number }>> {
        const probe = openCountProbe(ctx, filters);
        if (!probe) {
            const where = WorkItemRepository._buildWhere(ctx, v, { ...filters, includeArchived: false }, keyHit);
            const grouped = await db.workItem.groupBy({
                by: ['projectId'],
                where: { AND: [where, { tenantId: ctx.tenantId, deletedAt: null, stateCategory: OPEN_CATEGORY_FILTER }] },
                _count: { _all: true },
                orderBy: { projectId: 'asc' },
            });
            return grouped.map((r) => ({ projectId: r.projectId, count: r._count._all }));
        }
        const t = ctx.tenantId;
        const all = v.kind === 'ALL';
        const granted = v.kind === 'GRANTED' ? [...v.projectIds] : [];
        const rows = await db.$queryRaw<Array<{ projectId: string; count: number }>>(Prisma.sql`
            SELECT p."id" AS "projectId", c."count"
              FROM "pm"."Project" p
              CROSS JOIN LATERAL (
                  SELECT count(*)::int AS "count"
                    FROM "pm"."WorkItem" w
                   WHERE w."tenantId" = ${t}
                     AND w."projectId" = p."id"
                     AND w."deletedAt" IS NULL
                     AND w."stateCategory" <> 'CANCELLED'
                     AND w."stateCategory" IN ('BACKLOG', 'UNSTARTED', 'STARTED')${probe.items}
              ) c
             WHERE p."tenantId" = ${t}
               AND p."deletedAt" IS NULL
               AND p."archivedAt" IS NULL
               AND (${all}::boolean OR p."id" = ANY(${granted}::text[]))${probe.projects}
               AND c."count" > 0
             ORDER BY p."id"`);
        return rows.map((r) => ({ projectId: r.projectId, count: Number(r.count) }));
    }

    /** The Deleted view, newest first, `cap + 1` rows. */
    static async listDeleted(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, cap: number = WORK_ITEM_DELETED_LIST_CAP) {
        const rows = await db.workItem.findMany({
            where: { tenantId: ctx.tenantId, deletedAt: { not: null }, AND: [projectVisibilityWhere(v, { includeArchived: true })] },
            orderBy: [{ deletedAt: 'desc' }, { id: 'desc' }],
            take: cap + 1,
            select: { ...workItemListSelect, deletedAt: true, deletedByUserId: true, deletionId: true },
        });
        return withReviewRounds(db, ctx, rows);
    }

    /** The detail read: the item, its state, type, project, labels and parent, bounded. */
    static async getById(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, id: string) {
        const row = await db.workItem.findFirst({
            where: { id, tenantId: ctx.tenantId, deletedAt: null, AND: [projectVisibilityWhere(v, { includeArchived: true })] },
            select: {
                ...workItemListSelect,
                description: true,
                descriptionJson: true,
                project: { select: { id: true, name: true, keyPrefix: true, archivedAt: true } },
                state: { select: { id: true, name: true, category: true } },
                type: { select: { id: true, name: true, icon: true, color: true } },
                parent: { select: { id: true, number: true, title: true, deletedAt: true, project: { select: { keyPrefix: true } } } },
                labels: {
                    select: { labelId: true, label: { select: { id: true, name: true, color: true } } },
                    take: DETAIL_RELATION_TAKE,
                    orderBy: { labelId: 'asc' },
                },
                // Nested reads ignore soft delete unless told: each says `deletedAt: null` itself.
                _count: { select: { subItems: { where: { deletedAt: null } }, comments: { where: { deletedAt: null } }, watchers: true } },
                // A5a: the item's custom-field values, bounded.
                customFieldValues: { select: customFieldValueSelect, take: ITEM_VALUES_TAKE, orderBy: { id: 'asc' } },
            },
        });
        return row ? (await withReviewRounds(db, ctx, [row]))[0]! : null;
    }

    /** The gate every write reads first: the live, visible item, archived projects' included (refused with `PROJECT_ARCHIVED`). */
    static async findVisible(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, id: string): Promise<WorkItemGateRow | null> {
        return onceInRead(db, JSON.stringify(['pm.item', ctx.tenantId, v, id]), () =>
            db.workItem.findFirst({
                where: { id, tenantId: ctx.tenantId, deletedAt: null, AND: [projectVisibilityWhere(v, { includeArchived: true })] },
                select: workItemGateSelect,
            }),
        );
    }

    /** The item a rule's action acts on (A35b): how it is named, and what the action compares. Archived projects' included, so the refusal is named. */
    static async automationSnapshot(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, id: string) {
        return db.workItem.findFirst({
            where: { id, tenantId: ctx.tenantId, deletedAt: null, AND: [projectVisibilityWhere(v, { includeArchived: true })] },
            select: {
                id: true,
                number: true,
                title: true,
                version: true,
                projectId: true,
                assigneeId: true,
                waitingOnUserId: true,
                createdByUserId: true,
                state: { select: { name: true } },
                project: { select: { keyPrefix: true, archivedAt: true } },
            },
        });
    }

    /** Open items of the live, unarchived projects a rule is about, due on a day of the window, the latest first (A36a). Ids and dates only. */
    static async dueForAutomation(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, window: { from: Date; to: Date }, of: ProjectVisibility, take: number) {
        return db.workItem.findMany({
            where: {
                tenantId: ctx.tenantId,
                deletedAt: null,
                stateCategory: OPEN_CATEGORY_FILTER,
                dueDate: { gte: window.from, lte: window.to },
                AND: [projectVisibilityWhere(of)],
            },
            orderBy: [{ dueDate: 'desc' }, { id: 'asc' }],
            take,
            select: { id: true, projectId: true, teamId: true, version: true, dueDate: true },
        });
    }

    /** Which project each of the named items stands in now, deleted ones too: what was said of an item is seen with its project (8.4b). Asked as {@link keyTitlesByIds} is, for as many. Whoever asks answers for who sees it. */
    static async projectIdsOf(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, ids: readonly string[]): Promise<Map<string, string>> {
        if (ids.length === 0) return new Map();
        const rows = await db.$queryRaw<Array<{ id: string; projectId: string }>>(Prisma.sql`
            SELECT w."id", w."projectId"
              FROM pm."WorkItem" w
             WHERE w."tenantId" = ${ctx.tenantId}
               AND w."id" = ANY(ARRAY(SELECT u."id" FROM unnest(${[...ids]}::text[]) AS u("id")))`);
        return new Map(rows.map((r) => [r.id, r.projectId]));
    }

    /** The version of each of the named items that is not deleted: whether something read earlier still stands (7.5b). Asked as {@link projectIdsOf} is; whoever asks names an item only to somebody who sees it. */
    static async versionsOf(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, ids: readonly string[]): Promise<Map<string, number>> {
        if (ids.length === 0) return new Map();
        const rows = await db.$queryRaw<Array<{ id: string; version: number }>>(Prisma.sql`
            SELECT w."id", w."version"
              FROM pm."WorkItem" w
             WHERE w."tenantId" = ${ctx.tenantId}
               AND w."deletedAt" IS NULL
               AND w."id" = ANY(ARRAY(SELECT u."id" FROM unnest(${[...ids]}::text[]) AS u("id")))`);
        return new Map(rows.map((r) => [r.id, r.version]));
    }

    /**
     * The project an item is in, deleted or not, and the item held there until the
     * transaction ends (8.4c): for a row outside the module that keeps the project
     * beside the item, which a move at that moment would miss. Null for one that is gone.
     */
    static async projectIdHeld(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, id: string): Promise<string | null> {
        const rows = await db.$queryRaw<Array<{ projectId: string }>>`
            SELECT "projectId" FROM pm."WorkItem" WHERE "tenantId" = ${ctx.tenantId} AND "id" = ${id} FOR SHARE`;
        return rows[0]?.projectId ?? null;
    }

    /** The live items among `ids` the caller sees, archived projects included (A19c: the items a week's time names). */
    static async findVisibleByIds(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, ids: readonly string[]): Promise<WorkItemGateRow[]> {
        return db.workItem.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] }, deletedAt: null, AND: [projectVisibilityWhere(v, { includeArchived: true })] },
            take: ids.length,
            select: workItemGateSelect,
        });
    }

    /**
     * The list rows of the live items among `ids` the caller sees, archived
     * projects included (A28a: the rows read behind the live views), with their
     * custom-field values.
     */
    static async rowsByIds(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, ids: readonly string[]): Promise<ListedWorkItemRow[]> {
        if (ids.length === 0) return [];
        const rows = await db.workItem.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] }, deletedAt: null, AND: [projectVisibilityWhere(v, { includeArchived: true })] },
            take: ids.length,
            select: { ...workItemColumns, waitingOnFirmId: true },
        });
        return WorkItemBesideRepository.of(db, ctx, rows, { values: true });
    }

    /**
     * The chips' fields of the live items among `ids` the caller sees, archived
     * projects included (A26a: the work items a page names). An absent id reads
     * "No access".
     */
    static async refsByIds(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, ids: readonly string[]) {
        if (ids.length === 0) return [];
        const rows = await db.workItem.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] }, deletedAt: null, AND: [projectVisibilityWhere(v, { includeArchived: true })] },
            take: ids.length,
            select: {
                id: true,
                number: true,
                title: true,
                stateCategory: true,
                assigneeId: true,
                dueDate: true,
                project: { select: { keyPrefix: true } },
                state: { select: { name: true } },
            },
        });
        return withReviewRounds(db, ctx, rows);
    }

    /** How many of these items are in a project of `v`, deleted ones among them: fewer than were named, and one of them is closed or gone. */
    static async countOfThoseSeen(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, ids: readonly string[]): Promise<number> {
        if (ids.length === 0) return 0;
        return db.workItem.count({ where: { tenantId: ctx.tenantId, id: { in: [...ids] }, AND: [projectVisibilityWhere(v, { includeArchived: true })] } });
    }

    /**
     * The keys and titles of up to 50,000 visible, live items (the time
     * export, A20d; Islestone's `keyTitlesByIds`): one statement whatever
     * their number, the ids one array parameter. Read as `ANY(ARRAY(SELECT …))`,
     * whose length the planner cannot see, so each id is probed by its key; a
     * bound array of that size would be planned as a sequential scan.
     */
    static async keyTitlesByIds(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, ids: readonly string[]): Promise<Array<{ id: string; number: number; title: string; keyPrefix: string }>> {
        if (ids.length === 0) return [];
        const visible = v.kind === 'ALL' ? Prisma.empty : Prisma.sql`AND w."projectId" = ANY(${[...v.projectIds]}::text[])`;
        return db.$queryRaw<Array<{ id: string; number: number; title: string; keyPrefix: string }>>(Prisma.sql`
            SELECT w."id", w."number", w."title", p."keyPrefix"
              FROM pm."WorkItem" w
              JOIN pm."Project" p ON p."id" = w."projectId" AND p."tenantId" = ${ctx.tenantId} AND p."deletedAt" IS NULL
             WHERE w."tenantId" = ${ctx.tenantId}
               AND w."id" = ANY(ARRAY(SELECT u."id" FROM unnest(${[...ids]}::text[]) AS u("id")))
               AND w."deletedAt" IS NULL
               ${visible}`);
    }

    /** A DELETED item whatever its project's state, for restore (which must tell a deleted project from no such item). */
    static async findDeletedForRestore(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, id: string): Promise<WorkItemGateRow | null> {
        return db.workItem.findFirst({
            where: { id, tenantId: ctx.tenantId, deletedAt: { not: null }, ...(v.kind === 'GRANTED' ? { projectId: { in: [...v.projectIds] } } : {}) },
            select: workItemGateSelect,
        });
    }

    // ── Search (A11; Islestone's 2.7b and 2.7f) ─────────────────────

    /**
     * Live, visible items of unarchived projects whose title holds the
     * query (substring, `WorkItem_search_title_trgm`) or all of its words
     * (full text through `pm.pm_bg_en`, stemmed; `WorkItem_search_title_fts`), plus the item a typed
     * key resolved to (`keyHitId`), as ids in candidate order (the key
     * hit, an exact title, a title prefix, the full-text rank, the trigram
     * similarity, then the id); the usecase reads their rows by id
     * (`findSearchRows`) and ranks them (`computeRankScore`). Bounded by
     * `limit` (at most {@link SEARCH_ROW_CAP}, which the function also caps).
     *
     * The read is the SECURITY DEFINER function `search_work_item_titles`
     * (Islestone's decision 245; migration `20270116100100_pm_search_vectors`):
     * it reads the workspace from `app.tenant_id` itself and
     * filters it, `deletedAt`, the archived filter and project visibility in
     * its own `WHERE`, so its GIN indexes are searched with their operators
     * under row-level security. The query and the patterns are bind
     * parameters, never interpolated.
     */
    static async searchTitleIds(
        db: PrismaTx,
        _ctx: RequestContext,
        v: ProjectVisibility,
        query: string,
        opts: { limit: number; keyHitId?: string | null },
    ): Promise<Array<{ id: string; ordinal: number }>> {
        const limit = Math.min(Math.max(1, Math.floor(opts.limit)), SEARCH_ROW_CAP);
        const rows = await db.$queryRaw<Array<{ id: string; ordinal: number }>>(Prisma.sql`
            SELECT t."id", t."ordinal"
              FROM "pm"."search_work_item_titles"(${query}::text, ${containsPattern(query)}::text, ${prefixPattern(query)}::text, ${opts.keyHitId ?? null}::text,
                                           ${projectVisibilityArgs(v)}, ${limit}::integer) t
             ORDER BY t."ordinal"`);
        return rows.map((r) => ({ id: r.id, ordinal: Number(r.ordinal) }));
    }

    /**
     * Live, visible items whose title matches the query in full text through
     * `pm.pm_bg_en` (stems in either language, `websearch_to_tsquery`
     * syntax), for the list's `q`; `WorkItem_search_title_fts` serves
     * it, inside the definer function `search_work_item_title_words`
     * (decision 245). At most `cap` (at most `SEARCH_MATCH_CAP`) ids.
     */
    static async titleFullTextIds(db: PrismaTx, _ctx: RequestContext, v: ProjectVisibility, query: string, cap: number): Promise<string[]> {
        const limit = Math.min(Math.max(1, Math.floor(cap)), SEARCH_MATCH_CAP);
        const rows = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT t."id" FROM "pm"."search_work_item_title_words"(${query}::text, ${projectVisibilityArgs(v)}, ${limit}::integer) t`);
        return rows.map((r) => r.id);
    }

    /**
     * Live, visible items whose title holds `q` as a substring (`ILIKE`,
     * `%` and `_` matched as text), for the list's `q` (decision 245):
     * `WorkItem_search_title_trgm`, inside the definer function
     * `search_work_item_title_substring`. A set of at most `cap` (at most
     * `SEARCH_MATCH_CAP`) ids, in no order: a result of `cap` ids means there
     * may be more, and the caller then filters by the pattern itself.
     */
    static async titleSubstringIds(db: PrismaTx, _ctx: RequestContext, v: ProjectVisibility, q: string, cap: number): Promise<string[]> {
        const limit = Math.min(Math.max(1, Math.floor(cap)), SEARCH_MATCH_CAP);
        const rows = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT t."id" FROM "pm"."search_work_item_title_substring"(${containsPattern(q)}::text, ${projectVisibilityArgs(v)}, ${limit}::integer) t`);
        return rows.map((r) => r.id);
    }

    /**
     * The search rows of items found by their title, description or a
     * comment: live, visible, unarchived, by id; at most `SEARCH_MATCH_CAP`.
     */
    static async findSearchRows(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, ids: readonly string[]): Promise<WorkItemSearchRow[]> {
        if (ids.length === 0) return [];
        const rows = await db.workItem.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] }, deletedAt: null, AND: [projectVisibilityWhere(v)] },
            take: SEARCH_MATCH_CAP,
            select: { id: true, title: true, number: true, project: { select: { keyPrefix: true } } },
        });
        return rows.map((r) => ({ id: r.id, title: r.title, number: r.number, keyPrefix: r.project.keyPrefix }));
    }

    /**
     * The texts a search shows its snippets from: the descriptions of
     * live, visible items and the bodies of live comments on them, decrypted
     * by the client's extension. At most `SEARCH_ROW_CAP` of each.
     */
    static async searchSnippetSources(
        db: PrismaTx,
        ctx: RequestContext,
        v: ProjectVisibility,
        ids: { descriptionItemIds: readonly string[]; commentIds: readonly string[] },
    ): Promise<{ descriptions: Map<string, string>; comments: Map<string, string> }> {
        const visible = projectVisibilityWhere(v);
        const [items, comments] = await Promise.all([
            ids.descriptionItemIds.length === 0
                ? Promise.resolve([])
                : db.workItem.findMany({
                      where: { tenantId: ctx.tenantId, id: { in: [...ids.descriptionItemIds] }, deletedAt: null, AND: [visible] },
                      take: SEARCH_ROW_CAP,
                      select: { id: true, description: true },
                  }),
            ids.commentIds.length === 0
                ? Promise.resolve([])
                : db.pmComment.findMany({
                      where: {
                          tenantId: ctx.tenantId,
                          id: { in: [...ids.commentIds] },
                          deletedAt: null,
                          workItem: { deletedAt: null, AND: [visible] },
                      },
                      take: SEARCH_ROW_CAP,
                      select: { id: true, body: true },
                  }),
        ]);
        return {
            descriptions: new Map(items.flatMap((i) => (i.description ? [[i.id, i.description] as const] : []))),
            comments: new Map(comments.map((c) => [c.id, c.body] as const)),
        };
    }

    /** The item a key's project and number name, live and visible. */
    static async findByNumber(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, projectId: string, number: number) {
        return db.workItem.findFirst({
            where: { tenantId: ctx.tenantId, projectId, number, deletedAt: null, AND: [projectVisibilityWhere(v, { includeArchived: true })] },
            select: { id: true },
        });
    }

    /** An old key a move left behind. */
    static async findAlias(db: PrismaTx, ctx: RequestContext, projectId: string, number: number) {
        return db.workItemKeyAlias.findUnique({
            where: { tenantId_projectId_number: { tenantId: ctx.tenantId, projectId, number } },
            select: { workItemId: true },
        });
    }

    /**
     * Which of these numbers a live item has, or had before it was moved, by
     * project. The caller has asked whether the reader sees those projects; where
     * a moved item stands now is asked here, or its old key would tell of it.
     */
    static async numbersHeld(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, at: ReadonlyArray<{ projectId: string; numbers: readonly number[] }>): Promise<Map<string, ReadonlySet<number>>> {
        const held = new Map<string, Set<number>>();
        const take = at.reduce((sum, { numbers }) => sum + numbers.length, 0);
        if (take === 0) return held;
        const where = { tenantId: ctx.tenantId, OR: at.map(({ projectId, numbers }) => ({ projectId, number: { in: [...numbers] } })) };
        const now = await db.workItem.findMany({ where: { ...where, deletedAt: null }, take, select: { projectId: true, number: true } });
        const before = await db.workItemKeyAlias.findMany({ where, take, select: { projectId: true, number: true, workItemId: true } });
        const seen = before.length === 0 ? [] : await WorkItemRepository.findVisibleByIds(db, ctx, v, [...new Set(before.map((a) => a.workItemId))]);
        const moved = before.filter((a) => seen.some((i) => i.id === a.workItemId));
        for (const { projectId, number } of [...now, ...moved]) held.set(projectId, (held.get(projectId) ?? new Set()).add(number));
        return held;
    }

    // ── Row locks for multi-item writes (Islestone's decision 173; `work-item-locks.ts`) ──

    /**
     * Read the items something is written under `FOR KEY SHARE`, in id order,
     * before the write names any person (a new item's parent, a comment's
     * item): the insert's own key check would take the same lock later, after
     * the people's memberships, and a member's removal holding the item while
     * it waits on one of those memberships would be a deadlock.
     */
    static async lockForKeyShare(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<void> {
        if (ids.length === 0) return;
        await db.$queryRaw`SELECT "id" FROM pm."WorkItem" WHERE "tenantId" = ${ctx.tenantId} AND "id" = ANY(${[...new Set(ids)]}::text[]) ORDER BY "id" FOR KEY SHARE`;
    }

    /** Lock the given items in id order, deleted ones included; the ids answered are the rows that exist. */
    static async lockForWrite(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<LockedWorkItemIds> {
        if (ids.length === 0) return mintLockedWorkItemIds([]);
        const rows = await db.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM pm."WorkItem"
             WHERE "tenantId" = ${ctx.tenantId} AND "id" = ANY(${[...new Set(ids)]}::text[])
             ORDER BY "id"
               FOR UPDATE`;
        return mintLockedWorkItemIds(rows.map((r) => r.id));
    }

    /**
     * The items, deleted ones included, that name any of `goalIds` directly,
     * locked in id order (decision 173) before a purge deletes the goals and
     * the database clears their `goalId` (decision 219): what the purge
     * unlinks, counted.
     */
    static async lockItemsNamingGoals(db: PrismaTx, ctx: RequestContext, goalIds: readonly string[]): Promise<LockedWorkItemIds> {
        if (goalIds.length === 0) return mintLockedWorkItemIds([]);
        const rows = await db.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM pm."WorkItem"
             WHERE "tenantId" = ${ctx.tenantId} AND "goalId" = ANY(${[...goalIds]}::text[])
             ORDER BY "id"
             FOR UPDATE`;
        return mintLockedWorkItemIds(rows.map((r) => r.id));
    }

    /** Lock every row in a workflow state, deleted rows included (a state's delete moves them all). */
    static async lockInState(db: PrismaTx, ctx: RequestContext, stateId: string): Promise<LockedWorkItemIds> {
        const rows = await db.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM pm."WorkItem"
             WHERE "tenantId" = ${ctx.tenantId} AND "stateId" = ${stateId}
             ORDER BY "id"
               FOR UPDATE`;
        return mintLockedWorkItemIds(rows.map((r) => r.id));
    }

    // ── Order ────────────────────────────────────────────────────────

    static async lastSortKey(db: PrismaTx, ctx: RequestContext, projectId: string): Promise<string | null> {
        const last = await db.workItem.findFirst({
            where: { tenantId: ctx.tenantId, projectId, deletedAt: null },
            orderBy: [{ sortKey: 'desc' }, { id: 'desc' }],
            select: { sortKey: true },
        });
        return last?.sortKey ?? null;
    }

    /** Of `sortKeys`, the ones a live item of the project holds (a restored row whose kept key was minted again). */
    static async liveSortKeysAmong(db: PrismaTx, ctx: RequestContext, projectId: string, sortKeys: readonly string[]): Promise<Set<string>> {
        const keys = [...new Set(sortKeys)];
        if (keys.length === 0) return new Set();
        const rows = await db.workItem.findMany({
            where: { tenantId: ctx.tenantId, projectId, deletedAt: null, sortKey: { in: keys } },
            distinct: ['sortKey'],
            take: keys.length,
            select: { sortKey: true },
        });
        return new Set(rows.map((r) => r.sortKey));
    }

    /** The sort keys of the given live items of one project (placement anchors). */
    static async sortKeysOf(db: PrismaTx, ctx: RequestContext, projectId: string, ids: readonly string[]) {
        return db.workItem.findMany({
            where: { tenantId: ctx.tenantId, projectId, deletedAt: null, id: { in: [...ids] } },
            take: ids.length,
            select: { id: true, sortKey: true },
        });
    }

    /** The live item placed right after `after` in its project, for "after X". */
    static async nextSortKeyAfter(db: PrismaTx, ctx: RequestContext, projectId: string, after: { sortKey: string; id: string }, exceptId?: string) {
        return db.workItem.findFirst({
            where: {
                tenantId: ctx.tenantId,
                projectId,
                deletedAt: null,
                ...(exceptId ? { NOT: { id: exceptId } } : {}),
                OR: [{ sortKey: { gt: after.sortKey } }, { sortKey: after.sortKey, id: { gt: after.id } }],
            },
            orderBy: [{ sortKey: 'asc' }, { id: 'asc' }],
            select: { id: true, sortKey: true },
        });
    }

    /** The live item placed right before `before`, for "before Y". */
    static async prevSortKeyBefore(db: PrismaTx, ctx: RequestContext, projectId: string, before: { sortKey: string; id: string }, exceptId?: string) {
        return db.workItem.findFirst({
            where: {
                tenantId: ctx.tenantId,
                projectId,
                deletedAt: null,
                ...(exceptId ? { NOT: { id: exceptId } } : {}),
                OR: [{ sortKey: { lt: before.sortKey } }, { sortKey: before.sortKey, id: { lt: before.id } }],
            },
            orderBy: [{ sortKey: 'desc' }, { id: 'desc' }],
            select: { id: true, sortKey: true },
        });
    }

    /** One patch over items the caller locked, each version increased once. */
    static async bulkUpdate(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, ids: LockedWorkItemIds, patch: WorkItemPatch) {
        const list = [...ids];
        if (list.length === 0) return 0;
        const result = await db.workItem.updateMany({
            where: { id: { in: list }, tenantId: ctx.tenantId, deletedAt: null, AND: [projectVisibilityWhere(v)] },
            data: { ...patch, version: { increment: 1 } },
        });
        if (result.count > 0) {
            recordNotice(db, ctx.tenantId, ...itemNotices('upsert', list));
            if (writesText(patch)) markKnowledge(db, ctx, { sources: itemTexts(list) });
        }
        return result.count;
    }

    /**
     * A change of dates across several locked items (A15, `rescheduleWorkItems`):
     * each row gets its own start and due date and its version increases once.
     * Every row must be one the caller locked and still at the version it
     * read, so the count answers whether every write landed. `sortKey` is
     * never touched.
     */
    static async setDatesOfLocked(
        db: PrismaTx,
        ctx: RequestContext,
        v: ProjectVisibility,
        locked: LockedWorkItemIds,
        changes: ReadonlyArray<{ id: string; version: number; startDate: Date | null; dueDate: Date | null }>,
    ): Promise<number> {
        if (!changes.every((c) => isLocked(locked, c.id))) throw badRequest('setDatesOfLocked: a row is not locked');
        let count = 0;
        for (const c of changes) {
            const result = await db.workItem.updateMany({
                where: { id: c.id, tenantId: ctx.tenantId, deletedAt: null, version: c.version, AND: [projectVisibilityWhere(v)] },
                data: { startDate: c.startDate, dueDate: c.dueDate, version: { increment: 1 } },
            });
            count += result.count;
        }
        if (count > 0) recordNotice(db, ctx.tenantId, ...itemNotices('upsert', changes.map((c) => c.id)));
        return count;
    }

    /** A new place for one visible live item; a place is no version change (order belongs to the list). */
    static async setSortKey(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, projectId: string, id: string, sortKey: string) {
        const result = await db.workItem.updateMany({
            where: { id, tenantId: ctx.tenantId, projectId, deletedAt: null, AND: [projectVisibilityWhere(v)] },
            data: { sortKey },
        });
        if (result.count > 0) recordNotice(db, ctx.tenantId, { kind: 'workItemOrder', id, projectId });
        return result.count;
    }

    /**
     * What a bell says about each item, read after the write it is about has
     * committed (A12b, A12c): live items of live, unarchived projects, as a
     * job sees them, since the reader checks each recipient itself.
     */
    static async listForFanOut(db: PrismaTx, ctx: RequestContext, ids: readonly string[]) {
        if (ids.length === 0) return [];
        return db.workItem.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] }, deletedAt: null, AND: [JOB_PROJECT_VISIBILITY_WHERE] },
            take: ids.length,
            select: { version: true, fromOutside: true, type: { select: { name: true } }, ...dueReminderSelect },
        });
    }

    /**
     * The daily digest's due items (A12e, Islestone's decision 133): open items
     * assigned to, or waiting on, one of `userIds`, due on or before
     * `dueOnOrBefore`, overdue included, the earliest first. Live, unarchived
     * projects only, as a job sees them; the digest narrows each person to the
     * projects they see.
     */
    static async digestDueItems(db: PrismaTx, ctx: RequestContext, userIds: readonly string[], dueOnOrBefore: Date, take: number): Promise<DueReminderRow[]> {
        if (userIds.length === 0) return [];
        return db.workItem.findMany({
            where: {
                tenantId: ctx.tenantId,
                deletedAt: null,
                stateCategory: OPEN_CATEGORY_FILTER,
                dueDate: { lte: dueOnOrBefore },
                AND: [JOB_PROJECT_VISIBILITY_WHERE, { OR: [{ assigneeId: { in: [...userIds] } }, { waitingOnUserId: { in: [...userIds] } }] }],
            },
            orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
            take,
            select: dueReminderSelect,
        });
    }

    /** Of `ids`, the live items of live, unarchived projects, each with its project (what a stored bell is about, asked again before it is shown or mailed; A12e). */
    static async projectsOfLiveItems(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<Map<string, string>> {
        if (ids.length === 0) return new Map();
        const rows = await db.workItem.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] }, deletedAt: null, AND: [JOB_PROJECT_VISIBILITY_WHERE] },
            take: ids.length,
            select: { id: true, projectId: true },
        });
        return new Map(rows.map((r) => [r.id, r.projectId]));
    }

    /**
     * One page of the open items due on one of `dueDates` that have somebody
     * to remind: an ACTIVE assignee, or an ACTIVE member they wait on
     * (Islestone's `dueCandidates`, its decision 137). Live, unarchived
     * projects only; keyset on `(dueDate, id)` (A12c).
     */
    static async dueCandidates(db: PrismaTx, ctx: RequestContext, dueDates: readonly Date[], after: { dueDate: Date; id: string } | null, take: number) {
        return db.workItem.findMany({
            where: {
                tenantId: ctx.tenantId,
                deletedAt: null,
                stateCategory: OPEN_CATEGORY_FILTER,
                dueDate: { in: [...dueDates] },
                AND: [
                    JOB_PROJECT_VISIBILITY_WHERE,
                    { OR: [{ assignee: { status: 'ACTIVE' } }, { waitingOn: { status: 'ACTIVE' } }] },
                    ...(after ? [{ OR: [{ dueDate: { gt: after.dueDate } }, { dueDate: after.dueDate, id: { gt: after.id } }] }] : []),
                ],
            },
            orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
            take,
            select: dueReminderSelect,
        });
    }

    /** The gate rows of items the caller locked, archived projects' included (a move reads them before writing). */
    static async listByIds(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, ids: LockedWorkItemIds) {
        const list = [...ids];
        return db.workItem.findMany({
            where: { tenantId: ctx.tenantId, id: { in: list }, deletedAt: null, AND: [projectVisibilityWhere(v, { includeArchived: true })] },
            take: list.length,
            select: workItemGateSelect,
        });
    }

    /**
     * One row of a subtree the caller locked whole, moved to another project:
     * conditional on the row still being in `fromProjectId`, so a concurrent
     * move matches nothing.
     */
    static async moveRow(
        db: PrismaTx,
        ctx: RequestContext,
        locked: LockedWorkItemIds,
        id: string,
        fromProjectId: string,
        data: { projectId: string; teamId: string; number: number; stateId: string; stateCategory: WorkflowStateCategory; sortKey?: string; cycleId?: null; milestoneId: null },
    ) {
        if (!isLocked(locked, id)) throw badRequest('moveRow: the row is not in the locked subtree');
        const result = await db.workItem.updateMany({
            where: { id, tenantId: ctx.tenantId, projectId: fromProjectId, deletedAt: null },
            data: { ...data, version: { increment: 1 } },
        });
        // The destination's notice, naming the source so its views drop the row.
        if (result.count > 0) {
            recordNotice(db, ctx.tenantId, ...movedNotices(fromProjectId, [id]));
            markKnowledge(db, ctx, { workItemIds: [id] });
        }
        return result.count;
    }

    /**
     * The old keys of moved items, so they still resolve (`redirected`). A number
     * left a project once, except in one that took its prefix back from a project
     * an undo deleted (f4): there the key names the item that left last.
     */
    static async createAliases(db: PrismaTx, ctx: RequestContext, rows: ReadonlyArray<{ projectId: string; number: number; workItemId: string }>): Promise<void> {
        if (rows.length === 0) return;
        const { count } = await db.workItemKeyAlias.createMany({ data: rows.map((r) => ({ tenantId: ctx.tenantId, ...r })), skipDuplicates: true });
        if (count === rows.length) return;
        for (const { workItemId, ...at } of rows) {
            // guardrail-allow: n+1 — only after a number left its project twice, at most the moved subtree.
            await db.workItemKeyAlias.updateMany({ where: { tenantId: ctx.tenantId, ...at }, data: { workItemId } });
        }
    }

    // ── Cycles (A6a) ────────────────────────────────────────────────────

    /**
     * Live, visible items per cycle and category: the cycle list's and the
     * cycle page's counts. Archived projects' items drop out, as they drop out
     * of the metrics.
     */
    static async countsByCycle(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, cycleIds: readonly string[]) {
        if (cycleIds.length === 0) return [];
        return db.workItem.groupBy({
            by: ['cycleId', 'stateCategory'],
            where: { tenantId: ctx.tenantId, deletedAt: null, cycleId: { in: [...cycleIds] }, AND: [projectVisibilityWhere(v)] },
            _count: { _all: true },
        });
    }

    /**
     * Every item that names a cycle, deleted ones and those in hidden
     * projects included: deleting an upcoming cycle must clear them all, or
     * the RESTRICT foreign key refuses the delete. Deliberately not narrowed
     * by `deletedAt` or visibility (the usecase is authorised to delete the
     * cycle, and a hidden item only loses its cycle).
     */
    static async idsInCycleIncludingDeleted(db: PrismaTx, ctx: RequestContext, cycleId: string, take: number) {
        return db.workItem.findMany({
            where: { tenantId: ctx.tenantId, cycleId },
            orderBy: { id: 'asc' },
            take,
            select: { id: true, number: true, projectId: true, teamId: true, deletedAt: true, project: { select: { keyPrefix: true } } },
        });
    }

    /** Which of the cycles any item names, deleted items included (the schedule's replace check). */
    static async cycleIdsInUse(db: PrismaTx, ctx: RequestContext, cycleIds: readonly string[]): Promise<string[]> {
        if (cycleIds.length === 0) return [];
        const rows = await db.workItem.groupBy({ by: ['cycleId'], where: { tenantId: ctx.tenantId, cycleId: { in: [...cycleIds] } } });
        return rows.flatMap((r) => (r.cycleId ? [r.cycleId] : []));
    }

    /** Clear the cycle from the given items (see {@link idsInCycleIncludingDeleted}). */
    static async clearCycleIncludingDeleted(db: PrismaTx, ctx: RequestContext, ids: LockedWorkItemIds, cycleId: string) {
        if (ids.length === 0) return 0;
        const result = await db.workItem.updateMany({
            where: { id: { in: [...ids] }, tenantId: ctx.tenantId, cycleId },
            data: { cycleId: null, version: { increment: 1 } },
        });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...itemNotices('upsert', ids));
        return result.count;
    }

    // ── Milestones (A7a) ────────────────────────────────────────────────

    // ── Goals and initiatives (A16; decisions 211 and 212) ──

    /**
     * Live, visible, non-cancelled items per project and category: the
     * project path of an initiative's and a goal's progress (decision
     * 212). Archived projects count (finished projects are usually archived);
     * deleted projects do not. Cancelled items never count towards progress,
     * so the read leaves them out.
     *
     * Raw SQL so the predicate is the literal the partial
     * `WorkItem_progress_project_path` is declared with: Prisma binds an enum
     * as a cast of a text parameter, which the planner cannot prove implies
     * the index's predicate. `tenantId`, `deletedAt` (the item's and the
     * project's) and the caller's visibility are in its own `WHERE`.
     */
    static async countsByProjects(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, projectIds: readonly string[]) {
        if (projectIds.length === 0) return [];
        const all = v.kind === 'ALL';
        const granted = v.kind === 'GRANTED' ? [...v.projectIds] : [];
        const t = ctx.tenantId;
        const rows = await db.$queryRaw<Array<{ projectId: string; stateCategory: WorkflowStateCategory; count: number }>>(Prisma.sql`
            SELECT w."projectId", w."stateCategory", count(*)::int AS "count"
              FROM pm."WorkItem" w
              JOIN pm."Project" p ON p."id" = w."projectId" AND p."tenantId" = ${t} AND p."deletedAt" IS NULL
             WHERE w."tenantId" = ${t}
               AND w."projectId" = ANY(${[...projectIds]}::text[])
               AND w."deletedAt" IS NULL
               AND w."stateCategory" <> 'CANCELLED'
               AND (${all}::boolean OR w."projectId" = ANY(${granted}::text[]))
             GROUP BY w."projectId", w."stateCategory"`);
        return rows.map((r) => ({ projectId: r.projectId, stateCategory: r.stateCategory, count: Number(r.count) }));
    }

    /**
     * The roadmap's one aggregate (A16e; Islestone's decision 215): live,
     * visible, non-cancelled items, grouped so the caller can derive every bar
     * and count without loading an item.
     *
     *   - **The project path** (`path = 'p'`): per project, milestone and
     *     category, the count and the four boundary dates `spanFromBounds`
     *     needs (the earliest start of an item whose start is its first day,
     *     the earliest due date of an item with no start or a start after its
     *     due date, the latest due date, the latest start of an item with no
     *     due date; `domain/pm/schedule/span.ts`, `boundsOf`). Projects' bars,
     *     progress, "latest open item due after it" and their milestones'
     *     progress all come from these rows.
     *   - **The direct path** (`path = 'g'`, only when `goalIds` is given): the
     *     same per direct goal, project, team and category (decision 211), for
     *     a goal's bar and its progress counted once (`goalProgress`).
     *
     * Raw SQL so the project path names the literal `'CANCELLED'` the partial
     * `WorkItem_progress_project_path` is declared with (A16a). `tenantId`,
     * `deletedAt` (the item's and the project's) and the caller's visibility
     * are in each branch's own `WHERE`; archived projects count. No title,
     * description or field value is read.
     */
    static async roadmapAggregate(
        db: PrismaTx,
        ctx: RequestContext,
        v: ProjectVisibility,
        scope: { projectIds: readonly string[]; goalIds: readonly string[]; teamId?: string },
    ): Promise<RoadmapAggregateRow[]> {
        if (scope.projectIds.length === 0 && scope.goalIds.length === 0) return [];
        const all = v.kind === 'ALL';
        const granted = v.kind === 'GRANTED' ? [...v.projectIds] : [];
        const t = ctx.tenantId;
        const team = scope.teamId ?? null;
        const bounds = Prisma.sql`count(*)::int AS "count",
                   min(w."startDate") FILTER (WHERE w."startDate" IS NOT NULL AND (w."dueDate" IS NULL OR w."startDate" <= w."dueDate")) AS "minStart",
                   min(w."dueDate") FILTER (WHERE w."dueDate" IS NOT NULL AND (w."startDate" IS NULL OR w."startDate" > w."dueDate")) AS "minDueOnly",
                   max(w."dueDate") AS "maxDue",
                   max(w."startDate") FILTER (WHERE w."dueDate" IS NULL) AS "maxStartOnly"`;
        const projectPath = Prisma.sql`
            SELECT 'p'::text AS "path", w."projectId", NULL::text AS "goalId", w."milestoneId", NULL::text AS "teamId", w."stateCategory", ${bounds}
              FROM pm."WorkItem" w
              JOIN pm."Project" p ON p."id" = w."projectId" AND p."tenantId" = ${t} AND p."deletedAt" IS NULL
             WHERE w."tenantId" = ${t}
               AND w."projectId" = ANY(${[...scope.projectIds]}::text[])
               AND w."deletedAt" IS NULL
               AND w."stateCategory" <> 'CANCELLED'
               AND (${all}::boolean OR w."projectId" = ANY(${granted}::text[]))
             GROUP BY w."projectId", w."milestoneId", w."stateCategory"`;
        const directPath = Prisma.sql`
            SELECT 'g'::text AS "path", w."projectId", w."goalId", NULL::text AS "milestoneId", w."teamId", w."stateCategory", ${bounds}
              FROM pm."WorkItem" w
              JOIN pm."Project" p ON p."id" = w."projectId" AND p."tenantId" = ${t} AND p."deletedAt" IS NULL
             WHERE w."tenantId" = ${t}
               AND w."goalId" = ANY(${[...scope.goalIds]}::text[])
               AND w."deletedAt" IS NULL
               AND w."stateCategory" <> 'CANCELLED'
               AND (${all}::boolean OR w."projectId" = ANY(${granted}::text[]))
               AND (${team}::text IS NULL OR w."teamId" = ${team}::text)
             GROUP BY w."goalId", w."projectId", w."teamId", w."stateCategory"`;
        const sql =
            scope.projectIds.length === 0 ? directPath : scope.goalIds.length === 0 ? projectPath : Prisma.sql`${projectPath} UNION ALL ${directPath}`;
        const rows = await db.$queryRaw<Array<Omit<RoadmapAggregateRow, 'count'> & { count: number | bigint }>>(sql);
        return rows.map((r) => ({ ...r, count: Number(r.count) }));
    }

    /**
     * Live, visible, non-cancelled items naming one of `goalIds` directly,
     * per goal, project and category (decision 211): the direct path of a
     * goal's progress. The project lets the caller count an item reached both
     * ways once (`goalProgress` in `domain/progress.ts`). Served by
     * `[tenantId, goalId, stateCategory]`.
     */
    static async countsByGoals(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, goalIds: readonly string[]) {
        if (goalIds.length === 0) return [];
        return db.workItem.groupBy({
            by: ['goalId', 'projectId', 'stateCategory'],
            where: {
                tenantId: ctx.tenantId,
                goalId: { in: [...goalIds] },
                deletedAt: null,
                stateCategory: { not: 'CANCELLED' },
                AND: [projectVisibilityWhere(v, { includeArchived: true })],
            },
            _count: { _all: true },
        });
    }

    /**
     * Live, visible items per milestone and category: progress and "late".
     * Unlike a cycle's counts, an archived project's items count, as its
     * milestones are still read on its page.
     */
    static async countsByMilestone(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, milestoneIds: readonly string[]) {
        if (milestoneIds.length === 0) return [];
        return db.workItem.groupBy({
            by: ['milestoneId', 'stateCategory'],
            where: { tenantId: ctx.tenantId, deletedAt: null, milestoneId: { in: [...milestoneIds] }, AND: [projectVisibilityWhere(v, { includeArchived: true })] },
            _count: { _all: true },
        });
    }

    /**
     * The keys of a few items by id (A8: an intake request's accepted item
     * and merge target), live and visible, read without a lock.
     */
    static async keysOf(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, ids: readonly string[]) {
        if (ids.length === 0) return [];
        return db.workItem.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] }, deletedAt: null, AND: [projectVisibilityWhere(v, { includeArchived: true })] },
            take: ids.length,
            select: { id: true, number: true, project: { select: { keyPrefix: true } } },
        });
    }

    /**
     * A repeat's source as the job finds it (A7d): visible to the rule's
     * owner, deleted or not (a deleted source holds the rule,
     * `SOURCE_DELETED`, so the read must see it), its project's and its type's
     * archive state with it.
     */
    static async recurrenceSource(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, id: string) {
        return db.workItem.findFirst({
            // Deliberately not narrowed by `deletedAt`: a deleted source is a finding (it holds the rule).
            where: { id, tenantId: ctx.tenantId, AND: [projectVisibilityWhere(v, { includeArchived: true })] },
            select: { id: true, projectId: true, teamId: true, deletedAt: true, fromOutside: true, project: { select: { keyPrefix: true, archivedAt: true } }, type: { select: { archivedAt: true } } },
        });
    }

    /** Which of these items say that their first words came from outside (6.3e2), for what is about to copy them. */
    static async outsideAmong(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<ReadonlySet<string>> {
        if (ids.length === 0) return new Set();
        const rows = await db.workItem.findMany({ where: { tenantId: ctx.tenantId, id: { in: [...ids] }, fromOutside: true }, take: ids.length, select: { id: true } });
        return new Set(rows.map((r) => r.id));
    }

    /**
     * Is there already an item for this occurrence (a copy made before a hold
     * and a resume)? Deleted ones count: the occurrence unique covers them,
     * and a deleted copy is not made again (A7d).
     */
    static async occurrenceExists(db: PrismaTx, ctx: RequestContext, recurrenceId: string, occurrenceOn: Date): Promise<boolean> {
        // Deliberately not narrowed by `deletedAt` or visibility: the unique index is not.
        const hit = await db.workItem.findFirst({ where: { tenantId: ctx.tenantId, recurrenceId, occurrenceOn }, select: { id: true } });
        return hit !== null;
    }

    /**
     * A project's open, live items for "Save as template" (A7c2): the
     * top-level ones (`parentIds` null) or the open sub-items of the given
     * parents, in the project's order. Bounded by the caller's template caps.
     */
    static async openItemsForTemplate(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, projectId: string, parentIds: readonly string[] | null, take: number) {
        return db.workItem.findMany({
            where: {
                tenantId: ctx.tenantId,
                projectId,
                deletedAt: null,
                stateCategory: { notIn: ['DONE', 'CANCELLED'] },
                ...(parentIds === null ? { parentId: null } : { parentId: { in: [...parentIds] } }),
                AND: [projectVisibilityWhere(v, { includeArchived: true })],
            },
            orderBy: [{ sortKey: 'asc' }, { id: 'asc' }],
            take,
            select: {
                id: true,
                parentId: true,
                title: true,
                description: true,
                descriptionJson: true,
                typeId: true,
                priority: true,
                dueDate: true,
                milestoneId: true,
                estimatePoints: true,
                estimateMinutes: true,
                fromOutside: true,
                labels: { select: { labelId: true }, orderBy: { labelId: 'asc' } },
            },
        });
    }

    /**
     * Every item that names a milestone, deleted ones and those in hidden
     * projects included: the foreign key refuses a plain delete of a named
     * milestone, so the delete clears them all first. Not narrowed by
     * `deletedAt` or visibility, for the reason {@link idsInCycleIncludingDeleted} gives.
     */
    static async idsInMilestoneIncludingDeleted(db: PrismaTx, ctx: RequestContext, milestoneId: string, take: number) {
        return db.workItem.findMany({
            where: { tenantId: ctx.tenantId, milestoneId },
            orderBy: { id: 'asc' },
            take,
            select: { id: true, number: true, projectId: true, teamId: true, deletedAt: true, project: { select: { keyPrefix: true } } },
        });
    }

    /** Clear the milestone from the given items (see {@link idsInMilestoneIncludingDeleted}). */
    static async clearMilestoneIncludingDeleted(db: PrismaTx, ctx: RequestContext, ids: LockedWorkItemIds, milestoneId: string) {
        if (ids.length === 0) return 0;
        const result = await db.workItem.updateMany({
            where: { id: { in: [...ids] }, tenantId: ctx.tenantId, milestoneId },
            data: { milestoneId: null, version: { increment: 1 } },
        });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...itemNotices('upsert', ids));
        return result.count;
    }

    /**
     * The rollover's next page of a closed cycle's unfinished items (A6b):
     * live, open, in a live and unarchived project, by id. Items in archived
     * projects and deleted items stay behind.
     */
    static async rolloverCandidates(db: PrismaTx, ctx: RequestContext, cycleId: string, take: number) {
        return db.workItem.findMany({
            where: { tenantId: ctx.tenantId, cycleId, deletedAt: null, stateCategory: OPEN_CATEGORY_FILTER, AND: [JOB_PROJECT_VISIBILITY_WHERE] },
            orderBy: { id: 'asc' },
            take,
            select: { id: true, number: true, version: true, projectId: true, teamId: true, project: { select: { keyPrefix: true } } },
        });
    }

    /**
     * Move a locked page of items from one cycle to another, or out of cycles
     * (A6b's rollover). The `cycleId: from` predicate makes a repeat a no-op;
     * the version increases, since a cycle is part of what the item shows.
     */
    static async moveCycle(db: PrismaTx, ctx: RequestContext, ids: LockedWorkItemIds, from: string, to: string | null) {
        if (ids.length === 0) return 0;
        const result = await db.workItem.updateMany({
            where: { id: { in: [...ids] }, tenantId: ctx.tenantId, cycleId: from, deletedAt: null, AND: [JOB_PROJECT_VISIBILITY_WHERE] },
            data: { cycleId: to, version: { increment: 1 } },
        });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...itemNotices('upsert', ids));
        return result.count;
    }

    // ── The purge and the rebalance (A2d) ──────────────────────────────

    /** Items deleted before `before`, a batch at a time (the purge, on `WorkItem_deletedAt_idx`). */
    static async purgeableIds(db: PrismaTx, ctx: RequestContext, before: Date, take: number) {
        const rows = await db.workItem.findMany({ where: { tenantId: ctx.tenantId, deletedAt: { lt: before } }, orderBy: { id: 'asc' }, take, select: { id: true } });
        return rows.map((r) => r.id);
    }

    /**
     * A purge batch and every row still pointing at one of its items as a
     * parent, locked in id order in one statement. The ids were read before the
     * lock, so what makes an item purgeable is asked again of the locked rows:
     * `due` holds the items it is still true of, and only those are deleted.
     */
    static async lockPurgeBatch(
        db: PrismaTx,
        ctx: RequestContext,
        ids: readonly string[],
        still: { deletedBefore: Date } | { projectId: string },
    ): Promise<{ locked: LockedWorkItemIds; due: string[] }> {
        const unique = [...new Set(ids)];
        if (unique.length === 0) return { locked: mintLockedWorkItemIds([]), due: [] };
        const rows = await db.$queryRaw<Array<{ id: string; projectId: string; deletedAt: Date | null }>>`
            SELECT "id", "projectId", "deletedAt" FROM pm."WorkItem"
             WHERE "tenantId" = ${ctx.tenantId}
               AND ("id" = ANY(${unique}::text[]) OR "parentId" = ANY(${unique}::text[]))
             ORDER BY "id"
               FOR UPDATE`;
        const batch = new Set(unique);
        const due = rows.filter(
            (r) =>
                batch.has(r.id) &&
                ('projectId' in still ? r.projectId === still.projectId : r.deletedAt !== null && r.deletedAt < still.deletedBefore),
        );
        return { locked: mintLockedWorkItemIds(rows.map((r) => r.id)), due: due.map((r) => r.id) };
    }

    /**
     * Hard-delete a locked batch, detaching a surviving child first so the
     * deferred parent check never sees a live child of a removed parent.
     * Relations, labels, comments, watchers and links cascade.
     */
    static async hardDelete(db: PrismaTx, ctx: RequestContext, locked: LockedWorkItemIds, ids: readonly string[]) {
        if (ids.length === 0) return 0;
        if (!ids.every((id) => isLocked(locked, id))) throw badRequest('hardDelete: the batch is not locked');
        await db.workItem.updateMany({
            where: { tenantId: ctx.tenantId, id: { in: [...locked] }, parentId: { in: [...ids] }, NOT: { id: { in: [...ids] } } },
            data: { parentId: null },
        });
        const result = await db.workItem.deleteMany({ where: { tenantId: ctx.tenantId, id: { in: [...ids] } } });
        return result.count;
    }

    /** Projects deleted before `before` and not yet purged, a batch at a time: a tombstone is never picked again. */
    static async purgeableProjectIds(db: PrismaTx, ctx: RequestContext, before: Date, take: number) {
        const rows = await db.project.findMany({
            where: { tenantId: ctx.tenantId, deletedAt: { lt: before }, purgedAt: null },
            orderBy: { id: 'asc' },
            take,
            select: { id: true },
        });
        return rows.map((r) => r.id);
    }

    /** Lock a project for its purge; false once it is no longer deleted before `before`. A restore waits for the lock. */
    static async lockPurgeableProject(db: PrismaTx, ctx: RequestContext, projectId: string, before: Date): Promise<boolean> {
        const rows = await db.$queryRaw<Array<{ deletedAt: Date | null }>>`
            SELECT "deletedAt" FROM pm."Project" WHERE "id" = ${projectId} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
        const deletedAt = rows[0]?.deletedAt ?? null;
        return deletedAt !== null && deletedAt < before;
    }

    /** A purged project's items, deleted or not, a batch at a time. */
    static async projectItemIds(db: PrismaTx, ctx: RequestContext, projectId: string, take: number) {
        const rows = await db.workItem.findMany({ where: { tenantId: ctx.tenantId, projectId }, orderBy: { id: 'asc' }, take, select: { id: true } });
        return rows.map((r) => r.id);
    }

    /** A purged project and everything it holds, by its cascades (its items are gone first). */
    static async hardDeleteProject(db: PrismaTx, ctx: RequestContext, projectId: string, before: Date) {
        const result = await db.project.deleteMany({ where: { id: projectId, tenantId: ctx.tenantId, deletedAt: { lt: before }, purgedAt: null } });
        return result.count;
    }

    /**
     * Leave a tombstone of a deleted project whose items are gone but which
     * time entries name (Islestone's `tombstoneProject`, its owner decisions
     * 281 and 305). In the caller's transaction: the time entries' link is
     * deferred, the row is deleted, so every child goes by the cascades the
     * database declares, and it is inserted again under the same id with its
     * name, key prefix and stamps, marked `purgedAt`, with no team, due date or
     * initiative; at the commit the deferred check finds it. Its billable rates
     * are written back under their own ids, so its entries' amounts do not
     * change; and, since 8.4b, whether it is private and who was in it, so its
     * name and its hours reach the people they reached before. Raw SQL: the
     * purge's one counts-only audit entry records it.
     */
    static async tombstoneProject(db: PrismaTx, ctx: RequestContext, projectId: string, before: Date, now: Date): Promise<number> {
        await db.$executeRaw`SET CONSTRAINTS pm."TimeEntry_projectId_tenantId_fkey" DEFERRED`;
        // As JSON, whole rows: what comes back is what was there, a column added later included.
        const [rates] = await db.$queryRaw<Array<{ rows: string | null }>>`
            SELECT jsonb_agg(to_jsonb(r))::text AS "rows" FROM pm."BillableRate" r WHERE r."tenantId" = ${ctx.tenantId} AND r."projectId" = ${projectId}`;
        const [people] = await db.$queryRaw<Array<{ rows: string | null }>>`
            SELECT jsonb_agg(to_jsonb(m))::text AS "rows" FROM pm."ProjectMember" m WHERE m."tenantId" = ${ctx.tenantId} AND m."projectId" = ${projectId}`;
        const [row] = await db.$queryRaw<
            Array<{ id: string; name: string; keyPrefix: string; isSample: boolean; isPrivate: boolean; version: number; archivedAt: Date | null; deletedAt: Date; deletedByUserId: string | null; createdAt: Date }>
        >`DELETE FROM pm."Project"
           WHERE "id" = ${projectId} AND "tenantId" = ${ctx.tenantId} AND "deletedAt" < ${before} AND "purgedAt" IS NULL
          RETURNING "id", "name", "keyPrefix", "isSample", "isPrivate", "version", "archivedAt", "deletedAt", "deletedByUserId", "createdAt"`;
        if (!row) return 0;
        await db.$executeRaw`
            INSERT INTO pm."Project" ("id", "tenantId", "teamId", "name", "keyPrefix", "isSample", "isPrivate", "version", "archivedAt", "deletedAt", "deletedByUserId", "purgedAt", "createdAt", "updatedAt")
            VALUES (${row.id}, ${ctx.tenantId}, NULL, ${row.name}, ${row.keyPrefix}, ${row.isSample}, ${row.isPrivate}, ${row.version + 1}, ${row.archivedAt}, ${row.deletedAt}, ${row.deletedByUserId}, ${now}, ${row.createdAt}, ${now})`;
        if (rates?.rows) {
            await db.$executeRaw`INSERT INTO pm."BillableRate" SELECT * FROM jsonb_populate_recordset(NULL::pm."BillableRate", ${rates.rows}::jsonb)`;
        }
        if (people?.rows) {
            await db.$executeRaw`INSERT INTO pm."ProjectMember" SELECT * FROM jsonb_populate_recordset(NULL::pm."ProjectMember", ${people.rows}::jsonb)`;
        }
        return 1;
    }

    /**
     * Projects with a key past the bound, deleted items included (at most 100
     * a run). Asked per project (the workspace's projects, then one index-only
     * probe of each project's keys), so the read stays on a project index
     * rather than scanning the table for one workspace's rows.
     */
    static async projectsNeedingRebalance(db: PrismaTx, ctx: RequestContext, bound: number) {
        const rows = await db.$queryRaw<Array<{ projectId: string }>>`
            SELECT p."id" AS "projectId" FROM pm."Project" p
             WHERE p."tenantId" = ${ctx.tenantId}
               AND EXISTS (SELECT 1 FROM pm."WorkItem" w
                            WHERE w."tenantId" = p."tenantId" AND w."projectId" = p."id" AND length(w."sortKey") > ${bound})
             ORDER BY p."id"
             LIMIT 100`;
        return rows.map((r) => r.projectId);
    }

    /** Every item of a project in order, deleted ones included, a page at a time. */
    static async orderedPageIncludingDeleted(db: PrismaTx, ctx: RequestContext, projectId: string, after: CursorPayload | undefined, take: number) {
        const order = LIST_ORDERS.manual;
        return db.workItem.findMany({
            where: { tenantId: ctx.tenantId, projectId, ...(after ? (buildKeysetWhere(order, after) as Prisma.WorkItemWhereInput) : {}) },
            orderBy: keysetOrderBy(order) as Prisma.WorkItemOrderByWithRelationInput[],
            take,
            select: { id: true, sortKey: true },
        });
    }

    /** A new key for one row of a restored group (the caller holds the project's sequence row and the group). */
    static async rewriteSortKey(db: PrismaTx, ctx: RequestContext, locked: LockedWorkItemIds, id: string, sortKey: string) {
        if (!isLocked(locked, id)) throw badRequest('rewriteSortKey: the row is not locked');
        await db.workItem.updateMany({ where: { id, tenantId: ctx.tenantId }, data: { sortKey } });
    }

    // ── Writes ───────────────────────────────────────────────────────

    static async create(
        db: PrismaTx,
        ctx: RequestContext,
        data: {
            projectId: string;
            teamId: string;
            number: number;
            typeId: string;
            title: string;
            description: string | null;
            descriptionJson: string | null;
            stateId: string;
            stateCategory: WorkflowStateCategory;
            priority: WorkItemPriority;
            assigneeId: string | null;
            parentId: string | null;
            sortKey: string;
            startDate: Date | null;
            dueDate: Date | null;
            startedAt: Date | null;
            completedAt: Date | null;
            cancelledAt: Date | null;
            /** A6c: the cycle the new item joins. */
            cycleId?: string | null;
            /** A7a: the milestone the new item counts towards. */
            milestoneId?: string | null;
            /** A16b: the goal the new item names. */
            goalId?: string | null;
            /** A10a: the person the new item waits on, or (8.4h) the firm. */
            waitingOnUserId?: string | null;
            waitingOnFirmId?: string | null;
            /** A19a: the new item's estimate, in the column of its team's unit. */
            estimatePoints?: number | null;
            estimateMinutes?: number | null;
            /** A7d: the repeat this item is an occurrence of, and its date. */
            recurrenceId?: string | null;
            occurrenceOn?: Date | null;
            /** A39a: when an imported item was made in its source; else now. */
            createdAt?: Date;
            /**
             * 6.3e2: its first words came from outside. Required: the column's
             * default is TRUE, so that a writer naming no value (an older build)
             * never makes an item that an agent may write on by itself.
             */
            fromOutside: boolean;
        },
    ) {
        const row = await db.workItem.create({
            data: { tenantId: ctx.tenantId, createdByUserId: ctx.userId, ...data },
            select: workItemListSelect,
        });
        // Complete at the write: the create path resolves nothing.
        recordNotice(
            db,
            ctx.tenantId,
            { kind: 'workItem', op: 'upsert', id: row.id, projectId: data.projectId, version: row.version },
            ...(data.parentId ? [{ kind: 'workItemPart' as const, id: data.parentId, projectId: data.projectId, part: 'subItems' as const }] : []),
        );
        markKnowledge(db, ctx, { sources: itemTexts([row.id]) });
        // Its type's default steps, when it has any, are planned after it.
        return { ...row, reviewRounds: [] };
    }

    /**
     * The versioned write: ONE `updateMany` whose `WHERE` carries the live,
     * visible, writable item and, when given, the expected version. `count ===
     * 0` is answered by the caller with a re-read (404 versus 409). Every such
     * write increases `version`.
     */
    static async updateVersioned(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, id: string, expectedVersion: number | undefined, patch: WorkItemPatch): Promise<number> {
        const result = await db.workItem.updateMany({
            where: {
                id,
                tenantId: ctx.tenantId,
                deletedAt: null,
                ...(expectedVersion !== undefined ? { version: expectedVersion } : {}),
                AND: [projectVisibilityWhere(v)],
            },
            data: { ...patch, version: { increment: 1 } },
        });
        if (result.count > 0) {
            recordNotice(db, ctx.tenantId, ...itemNotices('upsert', [id]), ...(patch.parentId ? itemPartNotices('subItems', [patch.parentId]) : []));
            if (writesText(patch)) markKnowledge(db, ctx, { sources: itemTexts([id]) });
        }
        return result.count;
    }

    /** Increase the version of locked items (a label taken off them changes what they show). */
    static async bumpVersion(db: PrismaTx, ctx: RequestContext, locked: LockedWorkItemIds): Promise<number> {
        if (locked.length === 0) return 0;
        const result = await db.workItem.updateMany({
            where: { tenantId: ctx.tenantId, id: { in: [...locked] } },
            data: { version: { increment: 1 } },
        });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...itemNotices('upsert', locked));
        return result.count;
    }

    // ── The tree ─────────────────────────────────────────────────────

    /** The ids of `rootIds` and every LIVE descendant, with each row's depth below its root. */
    static async liveSubtree(db: PrismaTx, ctx: RequestContext, rootIds: readonly string[]) {
        if (rootIds.length === 0) return [] as Array<{ id: string; depth: number }>;
        return db.$queryRaw<Array<{ id: string; depth: number }>>`
            WITH RECURSIVE sub AS (
                SELECT "id", 0 AS depth FROM pm."WorkItem"
                 WHERE "tenantId" = ${ctx.tenantId} AND "id" = ANY(${[...rootIds]}::text[]) AND "deletedAt" IS NULL
                UNION
                SELECT w."id", sub.depth + 1 FROM pm."WorkItem" w
                  JOIN sub ON w."parentId" = sub."id"
                 WHERE w."tenantId" = ${ctx.tenantId} AND w."deletedAt" IS NULL
            )
            SELECT "id", depth::int AS depth FROM sub`;
    }

    /** The height of the subtree under `id`, deleted rows included (so a restore cannot exceed the cap). */
    static async subtreeHeight(db: PrismaTx, ctx: RequestContext, id: string): Promise<number> {
        const rows = await db.$queryRaw<Array<{ height: number | null }>>`
            WITH RECURSIVE sub AS (
                SELECT "id", 0 AS depth FROM pm."WorkItem" WHERE "tenantId" = ${ctx.tenantId} AND "id" = ${id}
                UNION
                SELECT w."id", sub.depth + 1 FROM pm."WorkItem" w
                  JOIN sub ON w."parentId" = sub."id"
                 WHERE w."tenantId" = ${ctx.tenantId}
            )
            SELECT MAX(depth)::int AS height FROM sub`;
        return rows[0]?.height ?? 0;
    }

    /** The ancestors of `id` (nearest first), deleted rows included; its length is the item's depth. */
    static async ancestors(db: PrismaTx, ctx: RequestContext, id: string): Promise<string[]> {
        const rows = await db.$queryRaw<Array<{ id: string; d: number }>>`
            WITH RECURSIVE anc AS (
                SELECT "parentId" AS id, 1 AS d FROM pm."WorkItem"
                 WHERE "tenantId" = ${ctx.tenantId} AND "id" = ${id} AND "parentId" IS NOT NULL
                UNION
                SELECT w."parentId", anc.d + 1 FROM pm."WorkItem" w
                  JOIN anc ON w."id" = anc.id
                 WHERE w."tenantId" = ${ctx.tenantId} AND w."parentId" IS NOT NULL AND anc.d < 64
            )
            SELECT id, d::int AS d FROM anc ORDER BY d`;
        return rows.map((r) => r.id);
    }

    /**
     * An item's ancestry in ONE statement (A16b; Islestone's 3.2a, its
     * owner decisions 211 and 220): up `parentId` (at most 5
     * levels), the project, its live initiative and up that initiative's goal
     * (at most 3), and from the item's OWN `goalId` up again (at most 3; a
     * parent's direct goal is not the sub-item's). Each term is depth-capped
     * and path-guarded, and carries
     * `tenantId` and `deletedAt` (the item's, each parent's, each goal's and
     * the initiative's) and the caller's project visibility in its own
     * `WHERE`. Never a description. Empty when the item is missing, deleted or
     * invisible.
     */
    static async ancestry(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, id: string): Promise<AncestryRow[]> {
        const all = v.kind === 'ALL';
        const granted = v.kind === 'GRANTED' ? [...v.projectIds] : [];
        const t = ctx.tenantId;
        const rows = await db.$queryRaw<AncestryRow[]>(Prisma.sql`
            WITH RECURSIVE item_up AS (
                SELECT w."id", w."parentId", w."projectId", w."goalId", w."number", w."title", 0 AS depth, ARRAY[w."id"] AS path
                  FROM pm."WorkItem" w
                  JOIN pm."Project" vp ON vp."id" = w."projectId" AND vp."tenantId" = ${t} AND vp."deletedAt" IS NULL
                 WHERE w."tenantId" = ${t} AND w."id" = ${id} AND w."deletedAt" IS NULL
                   AND (${all}::boolean OR w."projectId" = ANY(${granted}::text[]))
                UNION ALL
                SELECT p."id", p."parentId", p."projectId", p."goalId", p."number", p."title", u.depth + 1, u.path || p."id"
                  FROM pm."WorkItem" p JOIN item_up u ON p."id" = u."parentId"
                 WHERE p."tenantId" = ${t} AND p."deletedAt" IS NULL AND u.depth < ${ANCESTRY_ITEM_DEPTH} AND NOT p."id" = ANY(u.path)
            ),
            goal_up AS (
                SELECT g."id", g."parentId", 0 AS depth, ARRAY[g."id"] AS path
                  FROM item_up u
                  JOIN pm."Project" pr ON pr."id" = u."projectId" AND pr."tenantId" = ${t} AND u.depth = 0
                  JOIN pm."Initiative" i ON i."id" = pr."initiativeId" AND i."tenantId" = ${t} AND i."deletedAt" IS NULL
                  JOIN pm."Goal" g ON g."id" = i."goalId" AND g."tenantId" = ${t} AND g."deletedAt" IS NULL
                UNION ALL
                SELECT g."id", g."parentId", gu.depth + 1, gu.path || g."id"
                  FROM pm."Goal" g JOIN goal_up gu ON g."id" = gu."parentId"
                 WHERE g."tenantId" = ${t} AND g."deletedAt" IS NULL AND gu.depth < ${ANCESTRY_GOAL_DEPTH} AND NOT g."id" = ANY(gu.path)
            ),
            direct_goal_up AS (
                SELECT g."id", g."parentId", 0 AS depth, ARRAY[g."id"] AS path
                  FROM item_up u
                  JOIN pm."Goal" g ON g."id" = u."goalId" AND g."tenantId" = ${t} AND g."deletedAt" IS NULL AND u.depth = 0
                UNION ALL
                SELECT g."id", g."parentId", d.depth + 1, d.path || g."id"
                  FROM pm."Goal" g JOIN direct_goal_up d ON g."id" = d."parentId"
                 WHERE g."tenantId" = ${t} AND g."deletedAt" IS NULL AND d.depth < ${ANCESTRY_GOAL_DEPTH} AND NOT g."id" = ANY(d.path)
            )
            SELECT 'item' AS kind, u."id", u.depth, u."title" AS label, u."number" AS num, NULL::text AS code, false AS archived
              FROM item_up u
            UNION ALL
            SELECT 'project', pr."id", 0, pr."name", NULL::int, pr."keyPrefix", pr."archivedAt" IS NOT NULL
              FROM item_up u JOIN pm."Project" pr ON pr."id" = u."projectId" AND pr."tenantId" = ${t}
             WHERE u.depth = 0
            UNION ALL
            SELECT 'initiative', i."id", 0, i."name", NULL::int, i."status"::text, i."archivedAt" IS NOT NULL
              FROM item_up u
              JOIN pm."Project" pr ON pr."id" = u."projectId" AND pr."tenantId" = ${t}
              JOIN pm."Initiative" i ON i."id" = pr."initiativeId" AND i."tenantId" = ${t} AND i."deletedAt" IS NULL
             WHERE u.depth = 0
            UNION ALL
            SELECT 'goal', g."id", gu.depth, g."title", NULL::int, g."status"::text, g."archivedAt" IS NOT NULL
              FROM goal_up gu JOIN pm."Goal" g ON g."id" = gu."id" AND g."tenantId" = ${t}
            UNION ALL
            SELECT 'direct_goal', g."id", d.depth, g."title", NULL::int, g."status"::text, g."archivedAt" IS NOT NULL
              FROM direct_goal_up d JOIN pm."Goal" g ON g."id" = d."id" AND g."tenantId" = ${t}`);
        return rows.map((r) => ({ ...r, depth: Number(r.depth), num: r.num === null ? null : Number(r.num) }));
    }

    /** Soft-delete locked rows under one deletion id; a row deleted meanwhile is skipped. */
    static async softDelete(db: PrismaTx, ctx: RequestContext, ids: LockedWorkItemIds, deletionId: string, now: Date) {
        if (ids.length === 0) return 0;
        const result = await db.workItem.updateMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] }, deletedAt: null },
            data: { deletedAt: now, deletedByUserId: ctx.userId, deletionId, version: { increment: 1 } },
        });
        if (result.count > 0) {
            recordNotice(db, ctx.tenantId, ...itemNotices('delete', ids));
            markKnowledge(db, ctx, { workItemIds: ids });
        }
        return result.count;
    }

    // ── Imports (A39a) ───────────────────────────────────────────────

    /**
     * The items an import recorded, live or deleted: each one's version, deletion
     * and place, and whether its project is deleted, at most a chunk's (an import
     * again keeps what people edited and makes anew what an undo deleted;
     * Islestone's decision 732). Deleted rows are read on purpose.
     */
    static async importStates(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, ids: readonly string[]) {
        const unique = [...new Set(ids)];
        if (unique.length === 0) return [];
        return db.workItem.findMany({
            where: { tenantId: ctx.tenantId, id: { in: unique }, ...(v.kind === 'GRANTED' ? { projectId: { in: [...v.projectIds] } } : {}) },
            take: unique.length,
            select: { id: true, version: true, deletedAt: true, deletionId: true, projectId: true, parentId: true, number: true, project: { select: { deletedAt: true } } },
        });
    }

    /**
     * Of `ids`, the items somebody worked on without changing the item's own
     * fields, so its version did not move (f4): a comment, a file, a link, a
     * relation, a checklist, a review sent or an agent's session (recorded time is
     * `TimeEntryRepository.itemsWithTime`'s). What an import wrote of these is
     * recorded as the source's and does not count.
     */
    static async workedOn(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<Set<string>> {
        if (ids.length === 0) return new Set();
        const t = ctx.tenantId;
        // A sub-select's array, and one read a table: each is probed by its index, for these items only. As one
        // condition with an OR, the attachments were read for the whole workspace.
        const wanted = Prisma.sql`ANY(ARRAY(SELECT unnest(${[...new Set(ids)]}::text[])))`;
        const ofPeople = (record: Prisma.Sql) => Prisma.sql`(SELECT 1 FROM pm."ImportedEntity" e WHERE e."tenantId" = ${t} AND e."recordId" = ${record} LIMIT 1) IS NULL`;
        const rows = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
                  SELECT c."workItemId" AS "id" FROM pm."PmComment" c WHERE c."tenantId" = ${t} AND c."workItemId" = ${wanted} AND c."deletedAt" IS NULL AND ${ofPeople(Prisma.sql`c."id"`)}
            UNION SELECT a."workItemId" FROM pm."Attachment" a WHERE a."tenantId" = ${t} AND a."workItemId" = ${wanted} AND a."deletedAt" IS NULL AND ${ofPeople(Prisma.sql`a."id"`)}
            UNION SELECT r."fromId" FROM pm."WorkItemRelation" r WHERE r."tenantId" = ${t} AND r."fromId" = ${wanted} AND ${ofPeople(Prisma.sql`r."id"`)}
            UNION SELECT r."toId" FROM pm."WorkItemRelation" r WHERE r."tenantId" = ${t} AND r."toId" = ${wanted} AND ${ofPeople(Prisma.sql`r."id"`)}
            UNION SELECT l."workItemId" FROM pm."WorkItemLink" l WHERE l."tenantId" = ${t} AND l."workItemId" = ${wanted}
            UNION SELECT k."workItemId" FROM pm."ChecklistRecord" k WHERE k."tenantId" = ${t} AND k."workItemId" = ${wanted}
            UNION SELECT v."workItemId" FROM pm."WorkItemReviewRound" v WHERE v."tenantId" = ${t} AND v."workItemId" = ${wanted} AND v."startedAt" IS NOT NULL
            UNION SELECT d."workItemId" FROM pm."DelegateSession" d WHERE d."tenantId" = ${t} AND d."workItemId" = ${wanted}`);
        return new Set(rows.map((r) => r.id));
    }

    /** A deleted item gives its number back (f4: the item an import makes in its place takes it), and is numbered `number` from now on. */
    static async renumberDeleted(db: PrismaTx, ctx: RequestContext, locked: LockedWorkItemIds, id: string, number: number): Promise<boolean> {
        if (!isLocked(locked, id)) throw badRequest('renumberDeleted: the row is not locked');
        return (await db.workItem.updateMany({ where: { id, tenantId: ctx.tenantId, deletedAt: { not: null } }, data: { number } })).count === 1;
    }

    /** The live children of `parentIds`: an import's undo keeps a parent someone added a sub-item to. */
    static async liveChildrenOf(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, parentIds: readonly string[]) {
        const unique = [...new Set(parentIds)];
        if (unique.length === 0) return [];
        return db.workItem.findMany({
            where: { tenantId: ctx.tenantId, parentId: { in: unique }, deletedAt: null, ...(v.kind === 'GRANTED' ? { projectId: { in: [...v.projectIds] } } : {}) },
            orderBy: { id: 'asc' },
            // A parent holds at most a few hundred sub-items; a page of 100 parents far fewer than this.
            take: 20_000,
            select: { id: true, parentId: true },
        });
    }

    /**
     * Whether the project holds something an undo is not to take (its import's
     * undo deletes the project it made only when nothing is left in it): a live
     * item, or what somebody made in the project itself (f4), but for recorded time
     * (`TimeEntryRepository.anyInProject`). A milestone the import made is the
     * source's, and what is left of a deleted record is not here.
     */
    static async anythingLeftInProject(db: PrismaTx, ctx: RequestContext, projectId: string): Promise<boolean> {
        const [t, p] = [ctx.tenantId, projectId];
        const [row] = await db.$queryRaw<Array<{ found: boolean }>>`
            SELECT EXISTS (SELECT 1 FROM pm."WorkItem" x WHERE x."tenantId" = ${t} AND x."projectId" = ${p} AND x."deletedAt" IS NULL)
                OR EXISTS (SELECT 1 FROM pm."Page" x WHERE x."tenantId" = ${t} AND x."projectId" = ${p} AND x."deletedAt" IS NULL)
                OR EXISTS (SELECT 1 FROM pm."Checklist" x WHERE x."tenantId" = ${t} AND x."projectId" = ${p})
                OR EXISTS (SELECT 1 FROM pm."ChecklistRecord" x WHERE x."tenantId" = ${t} AND x."projectId" = ${p})
                OR EXISTS (SELECT 1 FROM pm."CustomField" x WHERE x."tenantId" = ${t} AND x."projectId" = ${p})
                OR EXISTS (SELECT 1 FROM pm."SavedView" x WHERE x."tenantId" = ${t} AND x."projectId" = ${p})
                OR EXISTS (SELECT 1 FROM pm."IntakeForm" x WHERE x."tenantId" = ${t} AND x."projectId" = ${p})
                OR EXISTS (SELECT 1 FROM pm."IntakeRequest" x WHERE x."tenantId" = ${t} AND x."projectId" = ${p})
                OR EXISTS (SELECT 1 FROM pm."WorkItemTemplate" x WHERE x."tenantId" = ${t} AND x."projectId" = ${p})
                OR EXISTS (SELECT 1 FROM pm."PmAutomationRule" x WHERE x."tenantId" = ${t} AND x."projectId" = ${p} AND x."deletedAt" IS NULL)
                OR EXISTS (SELECT 1 FROM pm."Webhook" x WHERE x."tenantId" = ${t} AND x."projectId" = ${p} AND x."deletedAt" IS NULL)
                OR EXISTS (SELECT 1 FROM pm."StatusReportDefinition" x WHERE x."tenantId" = ${t} AND x."projectId" = ${p})
                OR EXISTS (SELECT 1 FROM pm."Milestone" x WHERE x."tenantId" = ${t} AND x."projectId" = ${p}
                            AND NOT EXISTS (SELECT 1 FROM pm."ImportedEntity" e WHERE e."tenantId" = ${t} AND e."recordId" = x."id")) AS "found"`;
        return row!.found;
    }

    /** The rows of one deletion group. */
    static async idsOfDeletion(db: PrismaTx, ctx: RequestContext, deletionId: string) {
        return db.workItem.findMany({
            where: { tenantId: ctx.tenantId, deletionId, deletedAt: { not: null } },
            // A deletion is one subtree: bounded by the depth cap and a parent's sub-items.
            take: 10_000,
            orderBy: { id: 'asc' },
            select: { id: true, parentId: true, projectId: true, sortKey: true },
        });
    }

    /** Of `ids`, the deleted rows of another deletion (a parent deleted on its own blocks a restore). */
    static async deletedOutside(db: PrismaTx, ctx: RequestContext, ids: readonly string[], deletionId: string) {
        if (ids.length === 0) return [];
        return db.workItem.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] }, deletedAt: { not: null }, NOT: { deletionId } },
            take: ids.length,
            select: { id: true },
        });
    }

    /** Restore one deletion group (its rows locked by the caller). */
    static async restoreDeletion(db: PrismaTx, ctx: RequestContext, deletionId: string, ids: LockedWorkItemIds) {
        if (ids.length === 0) return 0;
        const result = await db.workItem.updateMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] }, deletionId, deletedAt: { not: null } },
            data: { deletedAt: null, deletedByUserId: null, deletionId: null, version: { increment: 1 } },
        });
        if (result.count > 0) {
            recordNotice(db, ctx.tenantId, ...itemNotices('upsert', ids));
            markKnowledge(db, ctx, { sources: itemTexts(ids), workItemIds: ids });
        }
        return result.count;
    }

    /** One page of an item's live sub-items, in manual order. */
    static async listSubItems(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, parentId: string, page: { limit: number; cursor?: CursorPayload }) {
        const order = LIST_ORDERS.manual;
        const and: Prisma.WorkItemWhereInput[] = [projectVisibilityWhere(v, { includeArchived: true })];
        if (page.cursor) and.push(buildKeysetWhere(order, page.cursor) as Prisma.WorkItemWhereInput);
        const rows = await db.workItem.findMany({
            where: { tenantId: ctx.tenantId, parentId, deletedAt: null, AND: and },
            orderBy: keysetOrderBy(order) as Prisma.WorkItemOrderByWithRelationInput[],
            take: page.limit + 1,
            select: workItemListSelect,
        });
        return withReviewRounds(db, ctx, rows);
    }
}
