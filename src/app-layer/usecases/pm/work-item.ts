/**
 * The PM module's work-item usecases (Islestone module A2; Islestone's
 * `work-item.ts`, same licensor, at its 2.2 shape): list, get, key lookup,
 * create, update, state, assign, delete, restore and sub-items. Moves,
 * reorders, relations, labels on an item and the bulk verbs are A2b2;
 * comments, watchers, links, the Activity and the jobs A2c. Every later
 * area's branch came with its area: a description's search vector is written
 * in the transaction that writes it (A11a), an item's goal and the goal
 * filters with A16b, and each change records its automation event (A35a). The field-set checks
 * (A10b) are `field-set.ts`'s, asked here by every create, update, assign and
 * waiting-on write.
 *
 * Every usecase asks its key first (`assertPm`: the module gate, the key,
 * `AUTHZ_DENIED`), then opens its transaction through `runInPmContext`. Every
 * read and write carries project visibility; every write that changes what
 * an item shows goes through the versioned `updateMany`.
 */
import { randomUUID } from 'node:crypto';

import type { EstimateUnit, WorkflowStateCategory, WorkItemPriority } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import { collidingRestoredRows, isValidSortKey, keyBetween, planRestoredSortKeys, type LiveSortKeyNeighbours, type RestoredSortKeyRow } from '@/app-layer/domain/pm/fractional-index';
import { fitsDepthCap, MAX_SUB_ITEM_DEPTH } from '@/app-layer/domain/pm/work-item-graph';
import { templateToCreateInput, type TemplateItemText, type TemplateOverrides, type TemplateProjection, type TemplateSubItem } from '@/app-layer/domain/pm/work-item-template';
import { formatKey, parseKey } from '@/app-layer/domain/pm/work-item-key';
import { checkWorkflowStateTransition, formatStateTransitionError, isClosedCategory, stateTransitionEffects } from '@/app-layer/domain/pm/workflow-state';
import { assertCanReadCycles } from '@/app-layer/policies/pm/cycle';
import { namesFirms } from '@/app-layer/policies/pm/firms';
import { assertCanReadGoals, mayReadGoals } from '@/app-layer/policies/pm/goal';
import { visibleProjects, type OfProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import {
    assertCanAssignWorkItems,
    assertCanCreateWorkItem,
    assertCanDeleteWorkItems,
    assertCanEditWorkItems,
    assertCanReadWorkItems,
} from '@/app-layer/policies/pm/work-item';
import { GoalRepository } from '@/app-layer/repositories/pm/GoalRepository';
import { InitiativeRepository } from '@/app-layer/repositories/pm/InitiativeRepository';
import { ImportedEntityRepository } from '@/app-layer/repositories/pm/ImportRepository';
import { LabelRepository } from '@/app-layer/repositories/pm/LabelRepository';
import { MentionRepository } from '@/app-layer/repositories/pm/MentionRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { ReviewRepository } from '@/app-layer/repositories/pm/ReviewRepository';
import { SEARCH_MATCH_CAP, SearchVectorRepository } from '@/app-layer/repositories/pm/SearchVectorRepository';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { CommentRepository, WorkItemWatcherRepository } from '@/app-layer/repositories/pm/WorkItemCollabRepository';
import { WorkItemTypeRepository } from '@/app-layer/repositories/pm/WorkItemTypeRepository';
import {
    LIST_ORDERS,
    listSortSpec,
    QUESTION_SORT,
    WORK_ITEM_DELETED_LIST_CAP,
    WorkItemRepository,
    reviewersOfFilter,
    type KeyHit,
    type WorkItemFilters,
    type WorkItemGateRow,
    type WorkItemPatch,
} from '@/app-layer/repositories/pm/WorkItemRepository';
import { lockedSubset, type LockedWorkItemIds } from '@/app-layer/repositories/pm/work-item-locks';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, ConflictError, ForbiddenError, badRequest, forbidden, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import {
    clampLimit,
    computeKeysetPage,
    computeSortPage,
    decodeCursor,
    decodeSortCursor,
    encodeSortCursor,
    InvalidCursorError,
    type CursorPayload,
    type KeysetOrder,
    type SortCursor,
    type SortSpec,
} from '@/lib/pm/pagination';
import { firmKey, waitingOnColumns, waitingOnKeyOf } from '@/lib/pm/firms/firm';
import { normaliseSearchQuery } from '@/lib/pm/search/query';
import type { DelegateGlance } from '@/lib/pm/delegate/types';
import { dateChangePhrase, watchPhrase } from '@/lib/modules/pm/notification-sentences';
import { CUSTOM_FIELD_TYPE_SPECS, fieldIdOfOrder } from '@/lib/pm/work-items/custom-fields';
import { countedEstimate, estimateColumnOf } from '@/lib/pm/work-items/estimate';
import { requirementOf, type FieldKey, type FieldValues } from '@/lib/pm/work-items/field-sets';
import { DEFAULT_SORT_DIRECTION, isListSort, LIST_SORTS, QUESTION_ORDER, type SortDirection } from '@/lib/pm/work-items/list-sorts';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { isTenantSystemUserId } from '@/lib/tenant-system-user';

import { draftedAnswersOf } from './answer-sources';
import { auditWords } from './audit-words';
import { recordAutomationEvent, recordWorkItemEvent } from './automation-events';
import { ringAssigned, ringDue, ringWaitingOn, ringWatchers } from './bells';
import { askedAgentsOf, makingAgentOf, writingAgentsOf } from './comment-agents';
import { itemTextFromInput, itemTextFromStored, NO_MENTIONS, tokenAllowance, type ItemText, type ItemTextInput } from './item-text';
import { recordMentionsInTx, writesAsPerson } from './mention';
import { resolveListCustomFields } from './list-custom-fields';
import { syncCalendars } from './calendar-sync-enqueue';
import { assertCycleTakesItems, currentCycleIdsInTx } from './cycle';
import { goalNotFound, initiativeNotFound, lockLinkableGoal } from './goal-shared';
import { assertMilestoneOfProject } from './milestone';
import { writeInitialCustomFieldValues } from './custom-field';
import { assertFieldWrite, checkCreate, checkTypeChange, checkWrite, ESTIMATE_UNIT_IF_RULED, loadFieldSet, type LoadedFieldSet } from './field-set';
import { offeredFirmInTx } from './firms';
import { noteFirstItemOf } from './first-item';
import { refuseForSeat } from './person-refusal';
import { estimateWriteFor } from './work-item-estimate';
import { assertReviewAllowsDone, copiedReviewDefaultsMetadata, copyTypeReviewDefaultsInTx } from './work-item-review-defaults';
import { endOpenRoundsOnClose, withdrawNewAssigneeRows } from './work-item-review-engine';
import { loadUsableTemplate, peopleNamedBy, templateSource, templateUseContextInTx } from './work-item-template';
import { takeOutsidersOffItems } from './project-outsiders';
import { refusePm } from './policy';
import { inProjectSequenceQueue } from './project-sequence-queue';
import { recordWaitingOn, type WaitsOn } from './waiting-on';
import { lockWorkItemGraph } from './work-item-graph-lock';
import { inWorkItemGraphQueue } from './work-item-graph-queue';
import {
    answeredDto,
    assertProjectWritable,
    assertStartNotAfterDue,
    customFieldsOf,
    dateOnly,
    keyOf,
    loadWritableItem,
    parseDateOnly,
    preconditionRequired,
    throwWriteConflict,
    toWorkItemDto,
    toWorkItemListDtos,
    withDelegates,
    type WorkItemDto,
} from './work-item-shared';

// ─── Shared helpers ───────────────────────────────────────────────────────

function cursorOf(raw: string | undefined, order: KeysetOrder): CursorPayload | undefined {
    if (!raw) return undefined;
    try {
        return decodeCursor(raw, order);
    } catch (err) {
        if (err instanceof InvalidCursorError) throw badRequest('Invalid cursor.');
        throw err;
    }
}

function sortCursorOf(raw: string | undefined, spec: SortSpec): SortCursor | undefined {
    if (!raw) return undefined;
    try {
        return decodeSortCursor(raw, spec);
    } catch (err) {
        if (err instanceof InvalidCursorError) throw badRequest('Invalid cursor.');
        throw err;
    }
}

/** De-duplicate ids, keeping their order. */
function uniqueIds(ids: readonly string[]): string[] {
    return [...new Set(ids)];
}

/**
 * The person a write names on an item is an ACTIVE member who sees its project
 * (`projectId`; every one of several), their membership read `FOR KEY SHARE` for the rest of the
 * transaction. The caller holds the item's row first, in a member's
 * removal's order (its items, then the membership). `who` says which person
 * the refusal names: the assignee, whom the item waits on (A10a), or a
 * custom field by its name.
 */
export async function assertActiveMember(db: PrismaTx, ctx: RequestContext, projectId: OfProjects, userId: string, who: 'assignee' | 'waitingOn' | { fieldName: string } = 'assignee') {
    const active = await PmMemberRepository.lockActiveUserIds(db, ctx, projectId, [userId]);
    if (active.has(userId)) return;
    await refuseForSeat(db, ctx, [userId], { reason: 'NOT_A_MEMBER' });
    if (who === 'assignee') throw badRequest('The assignee must be an active member who can see this project.', { reason: 'NOT_A_MEMBER' });
    if (who === 'waitingOn') throw badRequest('The person it waits on must be an active member who can see this project.', { reason: 'NOT_A_MEMBER' });
    throw badRequest(`${who.fieldName} must be an active member who can see this project.`, { reason: 'NOT_A_MEMBER' });
}

/**
 * Make items whose people a template or a repeat's source names. Whether those are
 * still members is read before the rows a create locks, and each is locked after them
 * (a removal's order), so one may leave in between and `assertActiveMember` refuses.
 * `make`, a transaction of its own, is then run once more: it reads that they are gone
 * and leaves them out, as it does anybody who had left before. Somebody the request
 * itself names is refused again.
 */
export async function againWithoutWhoLeft<T>(make: () => Promise<T>): Promise<T> {
    try {
        return await make();
    } catch (err) {
        if (!(err instanceof AppError) || (err.details as { reason?: unknown } | undefined)?.reason !== 'NOT_A_MEMBER') throw err;
        return make();
    }
}

/** Naming whom a closed item waits on is refused: its work is over (A10a; owner decision 104). */
function refuseWaitingOnClosed(): ConflictError {
    return new ConflictError('A closed work item waits on nobody. Reopen it first.', { reason: 'ITEM_CLOSED' });
}

/** To a guest, about a wait on a firm (8.4h). */
function refuseFirmWait(): ForbiddenError {
    return forbidden('Whether an item waits on a firm is said by the people of the workspace. Answer in a comment.', { reason: 'FIRM_WAIT_GUEST' });
}

/** Whom an item under review waits on is its open step's reviewers (A13a). */
function refuseWaitingOnReviewed(): ConflictError {
    return new ConflictError("A review round is open: the item waits on its open step's reviewers. Add a reviewer, skip the step or withdraw the round instead.", {
        reason: 'REVIEW_ROUND_OPEN',
    });
}

/**
 * A `sortKey` for a placement among a project's live items. The caller has
 * locked the project's key sequence first, so placements in one project are
 * serialised and two writers never mint the same key into one gap.
 */
export async function sortKeyForPosition(
    db: PrismaTx,
    ctx: RequestContext,
    projectId: string,
    position: { afterId?: string; beforeId?: string } | undefined,
    selfId?: string,
): Promise<string> {
    if (!position || (!position.afterId && !position.beforeId)) {
        return keyBetween(await WorkItemRepository.lastSortKey(db, ctx, projectId), null);
    }
    if (position.afterId && position.beforeId) throw badRequest('Give either afterId or beforeId, not both.');
    const anchorId = (position.afterId ?? position.beforeId)!;
    if (anchorId === selfId) throw badRequest('An item cannot be placed next to itself.');
    const [anchor] = await WorkItemRepository.sortKeysOf(db, ctx, projectId, [anchorId]);
    if (!anchor) throw badRequest('The position names an item that is not a live item of this project.');
    if (position.afterId) {
        const next = await WorkItemRepository.nextSortKeyAfter(db, ctx, projectId, anchor, selfId);
        return keyBetween(anchor.sortKey, next && next.sortKey > anchor.sortKey ? next.sortKey : null);
    }
    const prev = await WorkItemRepository.prevSortKeyBefore(db, ctx, projectId, anchor, selfId);
    return keyBetween(prev && prev.sortKey < anchor.sortKey ? prev.sortKey : null, anchor.sortKey);
}

/** Checks a parent for a new or re-parented item, under the graph lock the caller holds. */
export async function assertParentAllowed(
    db: PrismaTx,
    ctx: RequestContext,
    v: ProjectVisibility,
    parentId: string,
    child: { id?: string; projectId: string; subtreeHeight: number },
): Promise<void> {
    const parent = await WorkItemRepository.findVisible(db, ctx, v, parentId);
    if (!parent) throw notFound('Parent work item not found');
    if (parent.projectId !== child.projectId) throw badRequest('A sub-item is in the same project as its parent.', { reason: 'PARENT_IN_OTHER_PROJECT' });
    const ancestors = await WorkItemRepository.ancestors(db, ctx, parentId);
    if (child.id && (parentId === child.id || ancestors.includes(child.id))) {
        throw new ConflictError('An item cannot be placed under itself or one of its sub-items.', { reason: 'PARENT_WOULD_CYCLE' });
    }
    if (!fitsDepthCap(ancestors.length, child.subtreeHeight)) {
        throw new ConflictError(`Sub-items nest at most ${MAX_SUB_ITEM_DEPTH} levels deep.`, { reason: 'SUB_ITEM_DEPTH_EXCEEDED' });
    }
}

/**
 * Whether a state or a label is one that is not there for the caller. What a team
 * calls its work is the workspace's, and every role of it reads the lists; a guest
 * reads the words of the projects they are in (8.4f), so another team's, named by its
 * id, is answered as an id nobody has.
 */
const notThereFor = (ctx: RequestContext, ofTeamId: string | null, teamId: string): boolean => ctx.projectGuest !== undefined && ofTeamId !== null && ofTeamId !== teamId;

/** The state a new item starts in: the one named, live and of `teamId`, or the team's default. */
export async function startingState(db: PrismaTx, ctx: RequestContext, teamId: string, stateId?: string) {
    const state = stateId ? await TeamRepository.getState(db, ctx, stateId) : await TeamRepository.defaultState(db, ctx, teamId);
    if (!state) throw stateId ? notFound('Workflow state not found') : new ConflictError('The team has no default state.', { reason: 'NO_DEFAULT_STATE' });
    if (notThereFor(ctx, state.teamId, teamId)) throw notFound('Workflow state not found');
    if (state.teamId !== teamId) throw badRequest(`${state.name} belongs to another team's workflow.`);
    if (state.archivedAt) throw badRequest(`${state.name} is archived and takes no work items.`);
    return state;
}

/** Labels a write may put on an item of `teamId`: live, not being deleted, the workspace's or that team's. */
export async function assertLabelsUsable(db: PrismaTx, ctx: RequestContext, labelIds: readonly string[], teamId: string) {
    const labels = await LabelRepository.getMany(db, ctx, labelIds);
    if (labels.length !== labelIds.length || labels.some((l) => notThereFor(ctx, l.teamId, teamId))) throw notFound('Label not found');
    for (const label of labels) {
        if (label.deletionStartedAt) throw new ConflictError(`The label ${label.name} is being deleted.`, { reason: 'LABEL_BEING_DELETED' });
        if (label.teamId && label.teamId !== teamId) throw badRequest(`The label ${label.name} belongs to another team.`, { reason: 'LABEL_OF_ANOTHER_TEAM' });
    }
}

// ─── List / get / key lookup ──────────────────────────────────────────────

export interface ListWorkItemsQuery extends Omit<WorkItemFilters, 'customFields' | 'goalScope' | 'initiativeProjectIds' | 'fullTextMatchIds' | 'titleSubstringMatchIds'> {
    limit?: number;
    cursor?: string;
    /** A named sort (`LIST_SORTS`), `cf:<fieldId>` (A5b), or `asked` with `agentAsks` (6.3b). */
    order?: string;
    dir?: SortDirection;
    /** `cf.<fieldId>` conditions, keyed by field id (A5b). */
    customFields?: Readonly<Record<string, string>>;
}

/**
 * The live, visible items whose title (stemmed), description or a live comment
 * matches `q` in full text (A11a; Islestone's 2.7f), each at most
 * `SEARCH_MATCH_CAP`; the list keeps its own sort. `contentMatchesBounded`:
 * more descriptions and comments matched than the content match ranks
 * (Islestone's decision 250), so the content half holds the most recently
 * written matches only.
 */
async function fullTextMatchIdsFor(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, q: string): Promise<{ ids: string[]; contentMatchesBounded: boolean }> {
    const query = normaliseSearchQuery(q);
    if (!query) return { ids: [], contentMatchesBounded: false };
    const titles = await WorkItemRepository.titleFullTextIds(db, ctx, v, query, SEARCH_MATCH_CAP);
    const content = await SearchVectorRepository.matchItems(db, ctx, v, query, SEARCH_MATCH_CAP);
    return { ids: [...new Set([...titles, ...content.matches.map((m) => m.workItemId)])], contentMatchesBounded: content.bounded };
}

/**
 * The live, visible items whose title holds `q` (Islestone's decision 245),
 * read on the trigram index through the search function, or `undefined` when
 * the cap came back full: then there may be more, and the list filters by the
 * pattern itself (a broad `q`, whose matches its own order finds quickly).
 */
async function titleSubstringMatchIdsFor(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, q: string): Promise<string[] | undefined> {
    const ids = await WorkItemRepository.titleSubstringIds(db, ctx, v, q, SEARCH_MATCH_CAP);
    return ids.length < SEARCH_MATCH_CAP ? ids : undefined;
}

/** `q` as an exact key: the item it names, if its prefix is one the workspace held. */
async function keyHitFor(db: PrismaTx, ctx: RequestContext, q: string | undefined): Promise<KeyHit | null> {
    const parsed = q ? parseKey(q) : null;
    if (!parsed) return null;
    const prefix = await ProjectRepository.projectIdForPrefix(db, ctx, parsed.prefix);
    return prefix ? { projectId: prefix.projectId, number: parsed.number } : null;
}

/**
 * The cycle filter (A6c; Islestone's 2.5a): ids and `none` as given; `current`
 * becomes the ids of the cycles current today (each team's), beside any ids
 * given. An empty result matches nothing.
 */
async function resolveCycleFilter(db: PrismaTx, ctx: RequestContext, raw: string): Promise<string> {
    const members = raw.split(',').map((m) => m.trim()).filter(Boolean);
    if (!members.includes('current')) return members.join(',');
    const current = await currentCycleIdsInTx(db, ctx);
    return [...members.filter((m) => m !== 'current'), ...current].join(',');
}

/** The projects a goal or initiative filter may reach at most; more is refused with the count, never cut. */
export const GOAL_FILTER_PROJECT_CAP = 1_000;
/** The goals one goal filter's subtrees may hold. */
const GOAL_FILTER_GOAL_CAP = 2_000;

/** A comma-joined filter's ids, once each. */
const filterIds = (raw: string): string[] => uniqueIds(raw.split(',').map((m) => m.trim()).filter(Boolean));

function goalScopeTooLarge(count: number): AppError {
    return new AppError(`This filter reaches more than ${GOAL_FILTER_PROJECT_CAP} projects (${count}). Narrow it.`, 'GOAL_SCOPE_TOO_LARGE', 422, true, {
        reason: 'GOAL_SCOPE_TOO_LARGE',
        count,
        limit: GOAL_FILTER_PROJECT_CAP,
    });
}

/**
 * Filtering by a goal or an initiative names one, so it asks `pm_goals.view`
 * (A16b; Islestone's decision 220). Asked before the list's transaction: a
 * refusal writes its `AUTHZ_DENIED` entry on its own connection.
 */
export async function assertMayFilterByGoals(ctx: RequestContext, query: Pick<WorkItemFilters, 'goalId' | 'initiativeId'>): Promise<void> {
    if (query.goalId) await assertCanReadGoals(ctx, 'Goal');
    else if (query.initiativeId) await assertCanReadGoals(ctx, 'Initiative');
}

/**
 * `initiativeId` (A16b; Islestone's decision 220): the initiatives' visible,
 * live projects (archived ones included). A deleted or unknown initiative is
 * 404 `INITIATIVE_NOT_FOUND`.
 */
async function resolveInitiativeFilter(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, raw: string): Promise<string[]> {
    if (!mayReadGoals(ctx)) initiativeNotFound();
    const ids = filterIds(raw);
    const found = await InitiativeRepository.liveness(db, ctx, ids);
    if (found.length !== ids.length || found.some((i) => i.deletedAt)) initiativeNotFound();
    const projectIds = await ProjectRepository.idsOfInitiatives(db, ctx, v, ids, GOAL_FILTER_PROJECT_CAP + 1);
    if (projectIds.length > GOAL_FILTER_PROJECT_CAP) throw goalScopeTooLarge(projectIds.length);
    return projectIds;
}

/**
 * `goalId` (A16b; Islestone's decisions 211 and 220): each goal's live
 * subtree, and the visible projects of those goals' live initiatives. An item
 * matches through its project OR through its own goal. A deleted or unknown
 * goal is 404 `GOAL_NOT_FOUND`.
 */
async function resolveGoalFilter(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, raw: string): Promise<{ projectIds: string[]; goalIds: string[] }> {
    if (!mayReadGoals(ctx)) goalNotFound();
    const ids = filterIds(raw);
    const found = await GoalRepository.getManyLite(db, ctx, ids);
    if (found.length !== ids.length || found.some((g) => g.deletedAt)) goalNotFound();
    const goalIds = await GoalRepository.liveSubtreeIds(db, ctx, ids, GOAL_FILTER_GOAL_CAP);
    const initiativeIds = await InitiativeRepository.liveIdsOfGoals(db, ctx, goalIds);
    const projectIds = await ProjectRepository.idsOfInitiatives(db, ctx, v, initiativeIds, GOAL_FILTER_PROJECT_CAP + 1);
    if (projectIds.length > GOAL_FILTER_PROJECT_CAP) throw goalScopeTooLarge(projectIds.length);
    return { projectIds, goalIds };
}

/**
 * The list's filters as the repository reads them: `q`'s key hit and its
 * full-text matches (A11a), the `cf.<fieldId>` conditions parsed against their fields, `cycleId=current`
 * resolved, `reviewerId` to the items whose open step asks them (A41d), and
 * `goalId` and `initiativeId` to the projects and goals they reach (A16b). The
 * list and the timeline (A15) both call it, so a timeline and a list with the
 * same filters hold the same items. The caller
 * asked `assertMayFilterByGoals` before its transaction.
 */
export async function resolveListFiltersInTx(
    db: PrismaTx,
    ctx: RequestContext,
    v: ProjectVisibility,
    query: Omit<ListWorkItemsQuery, 'limit' | 'cursor' | 'order' | 'dir'>,
    sortFieldId: string | null = null,
) {
    const { customFields: rawConditions, ...filters } = query;
    const keyHit = await keyHitFor(db, ctx, filters.q);
    const { conditions, sortField } = await resolveListCustomFields(db, ctx, rawConditions ?? {}, sortFieldId);
    const listFilters: WorkItemFilters = { ...filters, customFields: conditions };
    if (filters.cycleId) listFilters.cycleId = await resolveCycleFilter(db, ctx, filters.cycleId);
    // One bounded read each; the resolved forms are never the request's.
    delete listFilters.goalScope;
    delete listFilters.initiativeProjectIds;
    if (filters.initiativeId) listFilters.initiativeProjectIds = await resolveInitiativeFilter(db, ctx, v, filters.initiativeId);
    if (filters.goalId) listFilters.goalScope = await resolveGoalFilter(db, ctx, v, filters.goalId);
    // The items a reviewer is asked about, read first (A41d); past the bound, the list asks inside its own read.
    listFilters.reviewItemIds = filters.reviewerId ? ((await ReviewRepository.itemIdsAsking(db, ctx, reviewersOfFilter(ctx, filters.reviewerId))) ?? undefined) : undefined;
    // `q` also matches stemmed titles, descriptions and comments (A11a): the ids are the usecase's, never the request's.
    const fullText = filters.q ? await fullTextMatchIdsFor(db, ctx, v, filters.q) : null;
    listFilters.fullTextMatchIds = fullText?.ids;
    // The functions leave archived projects out, so a read that includes them keeps the title pattern itself.
    listFilters.titleSubstringMatchIds = filters.q && !filters.includeArchived ? await titleSubstringMatchIdsFor(db, ctx, v, filters.q) : undefined;
    return { listFilters, keyHit, sortField, contentMatchesBounded: fullText?.contentMatchesBounded ?? false };
}

/**
 * The live list, one cursor page (A5b; Islestone's 2.4 sorts): a named sort
 * over the item's own columns, or `cf:<fieldId>`, a custom field's value
 * (empty values last). `cf.<fieldId>` conditions filter by a field. My Work's
 * "An agent asks you" reads `agentAsks` in its own order, `asked` (6.3b).
 */
export async function listWorkItems(ctx: RequestContext, query: ListWorkItemsQuery = {}) {
    await assertCanReadWorkItems(ctx);
    const { limit: rawLimit, cursor: rawCursor, order = 'manual', dir, ...filters } = query;
    const sortFieldId = fieldIdOfOrder(order);
    const byQuestion = order === QUESTION_ORDER && filters.agentAsks !== undefined;
    if (!sortFieldId && !byQuestion && !isListSort(order)) {
        throw badRequest(`Invalid order. Must be one of: ${LIST_SORTS.join(', ')}, or cf:<fieldId>.`);
    }
    await assertMayFilterByGoals(ctx, filters);
    const limit = clampLimit(rawLimit);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const { listFilters, keyHit, sortField, contentMatchesBounded } = await resolveListFiltersInTx(db, ctx, v, filters, sortFieldId);
        if (sortField) {
            const direction = dir ?? 'asc';
            const valueKind = CUSTOM_FIELD_TYPE_SPECS[sortField.type].column === 'dateValue' ? 'date' : 'string';
            const cursor = sortCursorOf(rawCursor, {
                columns: [
                    { path: ['phase'], direction: 'asc', kind: 'number' },
                    { path: ['value'], direction, kind: valueKind, nullable: true },
                ],
            });
            if (cursor && cursor.v[0] !== 0 && cursor.v[0] !== 1) throw badRequest('Invalid cursor.');
            const page = await WorkItemRepository.listByCustomField(db, ctx, v, listFilters, { limit, field: sortField, direction, cursor, keyHit });
            return {
                items: await toWorkItemListDtos(db, ctx, page.rows.slice(0, limit)),
                pageInfo: page.next ? { hasNextPage: true, nextCursor: encodeSortCursor(page.next) } : { hasNextPage: false },
                contentMatchesBounded,
            };
        }
        if (byQuestion) {
            const page = await WorkItemRepository.listByQuestion(db, ctx, v, listFilters, { limit, cursor: sortCursorOf(rawCursor, QUESTION_SORT), keyHit });
            return {
                items: await toWorkItemListDtos(db, ctx, page.rows.slice(0, limit)),
                pageInfo: page.next ? { hasNextPage: true, nextCursor: encodeSortCursor(page.next) } : { hasNextPage: false },
                contentMatchesBounded,
            };
        }
        const named = order as (typeof LIST_SORTS)[number];
        const sort = listSortSpec(named, named === 'manual' ? undefined : (dir ?? DEFAULT_SORT_DIRECTION[named]));
        const cursor = sortCursorOf(rawCursor, sort);
        const rows = await WorkItemRepository.list(db, ctx, v, listFilters, { limit, sort, cursor, keyHit });
        const page = computeSortPage(rows, limit, sort);
        return { items: await toWorkItemListDtos(db, ctx, page.items), pageInfo: page.pageInfo, contentMatchesBounded };
    });
}

/** How many work items the list with these filters holds, by the list's own `where` (7.3). */
export async function countWorkItems(ctx: RequestContext, query: Omit<ListWorkItemsQuery, 'limit' | 'cursor' | 'order' | 'dir'> = {}): Promise<number> {
    await assertCanReadWorkItems(ctx);
    await assertMayFilterByGoals(ctx, query);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const { listFilters, keyHit } = await resolveListFiltersInTx(db, ctx, v, query);
        return WorkItemRepository.countForTimeline(db, ctx, v, listFilters, keyHit);
    });
}

/** The Deleted view: the restore surface, capped (one past the cap marks truncation). */
export async function listDeletedWorkItems(ctx: RequestContext) {
    await assertCanDeleteWorkItems(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const rows = await WorkItemRepository.listDeleted(db, ctx, await visibleProjects(ctx, db), WORK_ITEM_DELETED_LIST_CAP);
        return {
            rows: rows.slice(0, WORK_ITEM_DELETED_LIST_CAP).map((r) => ({
                ...toWorkItemDto(r),
                deletedAt: r.deletedAt,
                deletedByUserId: r.deletedByUserId,
                deletionId: r.deletionId,
            })),
            truncated: rows.length > WORK_ITEM_DELETED_LIST_CAP,
        };
    });
}

export async function readWorkItem(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, id: string) {
    const item = await WorkItemRepository.getById(db, ctx, v, id);
    if (!item) throw notFound('Work item not found');
    // The marked answer, pinned on the detail (A10c); live by the trigger.
    const answer = item.answerCommentId ? await CommentRepository.getWithBody(db, ctx, item.id, item.answerCommentId) : null;
    // Who the description and the answer mention (A12d): what a reader's text shows as people.
    const descriptionMentions = item.description ? [...(await MentionRepository.listForSource(db, ctx, { workItemId: item.id, commentId: null }))] : [];
    const answerMentions = answer ? [...(await MentionRepository.listForSource(db, ctx, { workItemId: item.id, commentId: answer.id }))] : [];
    return {
        ...(await withDelegates(db, ctx, [item]))[0]!,
        // The item-text document: the stored one while its projection is the stored text.
        description: itemTextFromStored(item.description, item.descriptionJson, descriptionMentions),
        descriptionMentions,
        createdByUserId: item.createdByUserId,
        // An agent made it for that person with nobody approving it (6.3e).
        byAgent: await makingAgentOf(db, ctx, item.id),
        project: item.project,
        state: item.state,
        type: item.type,
        parent: item.parent && !item.parent.deletedAt
            ? { id: item.parent.id, key: formatKey(item.parent.project.keyPrefix, item.parent.number), title: item.parent.title }
            : null,
        labels: item.labels.map((l) => l.label),
        counts: { subItems: item._count.subItems, comments: item._count.comments, watchers: item._count.watchers },
        customFields: customFieldsOf(item.customFieldValues),
        // Whether there are imported changes to ask for (#6904): on the detail alone, never on a list's row.
        imported: await ImportedEntityRepository.namesItem(db, ctx, item.id),
        answer: answer
            ? {
                  id: answer.id,
                  authorUserId: answer.authorUserId,
                  body: itemTextFromStored(answer.body, answer.bodyJson, answerMentions),
                  mentions: answerMentions,
                  askedAgent: (await askedAgentsOf(db, ctx, [answer.id])).get(answer.id) ?? null,
                  byAgent: (await writingAgentsOf(db, ctx, [answer.id])).get(answer.id) ?? null,
                  drafted: (await draftedAnswersOf(db, ctx, [answer.id])).get(answer.id) ?? null,
                  editedAt: answer.editedAt,
                  createdAt: answer.createdAt,
              }
            : null,
    };
}

export async function getWorkItem(ctx: RequestContext, id: string) {
    await assertCanReadWorkItems(ctx, id);
    return runInPmReadContext(ctx, async (db) => readWorkItem(db, ctx, await visibleProjects(ctx, db), id));
}

/**
 * Resolve a key: the current prefix, then a retired one (`ProjectKeyPrefix`),
 * then an alias left by a move (`WorkItemKeyAlias`). `redirected` tells the
 * client to rewrite an old key's URL to `canonicalKey`. Unknown and invisible
 * keys are the same 404.
 */
export async function getWorkItemByKey(ctx: RequestContext, rawKey: string) {
    await assertCanReadWorkItems(ctx);
    const parsed = parseKey(rawKey);
    if (!parsed) throw notFound('Work item not found');
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const prefix = await ProjectRepository.projectIdForPrefix(db, ctx, parsed.prefix);
        if (!prefix) throw notFound('Work item not found');
        let id = (await WorkItemRepository.findByNumber(db, ctx, v, prefix.projectId, parsed.number))?.id;
        let redirected = prefix.retiredAt !== null;
        if (!id) {
            const alias = await WorkItemRepository.findAlias(db, ctx, prefix.projectId, parsed.number);
            if (alias) {
                id = alias.workItemId;
                redirected = true;
            }
        }
        if (!id) throw notFound('Work item not found');
        const item = await WorkItemRepository.getById(db, ctx, v, id);
        if (!item) throw notFound('Work item not found');
        const [dto] = await withDelegates(db, ctx, [item]);
        return { item: dto!, canonicalKey: dto!.key, redirected };
    });
}

// ─── Create ───────────────────────────────────────────────────────────────

export interface CreateWorkItemInput {
    projectId: string;
    /** Required unless `templateId` names a template that gives one (A7c1). */
    typeId?: string;
    /** Required unless `templateId` names a template (A7c1). */
    title?: string;
    /** An item-text document, or a plain string converted by its lines; `null` for none. */
    description?: ItemTextInput;
    stateId?: string;
    priority?: WorkItemPriority;
    assigneeId?: string | null;
    parentId?: string | null;
    labelIds?: string[];
    /** A cycle of the project's team that is not completed (A6c). */
    cycleId?: string | null;
    /** A milestone of the item's own project (A7a). */
    milestoneId?: string | null;
    /** A live, unarchived goal of the workspace (A16b); naming one asks `pm_goals.view`. */
    goalId?: string | null;
    /** The active member the item waits on (A10a), or (8.4h) the firm; refused into a closed state. */
    waitingOnUserId?: string | null;
    waitingOnFirmId?: string | null;
    /**
     * The estimate (A19a) in the column of the project's team's unit: the
     * other column is 400 `ESTIMATE_UNIT`, any value on a team that does not
     * estimate 409 `ESTIMATES_OFF`.
     */
    estimatePoints?: number | null;
    estimateMinutes?: number | null;
    startDate?: string | null;
    dueDate?: string | null;
    /** Values of the project's live fields, keyed by field id (A7c1). */
    customFields?: Readonly<Record<string, unknown>>;
    /** An item template of the project (A7c1): the request wins for every field it names. */
    templateId?: string;
    position?: { afterId?: string; beforeId?: string };
}

/** A create's result: the item, and what a template held that the project no longer takes (A7c1). */
export type CreatedWorkItemDto = WorkItemDto & { delegate: DelegateGlance | null; templateSkipped?: string[] };

/** A create with a parent, or from a template (whose sub-items are parent links), takes the graph lock. */
function takesGraphLock(input: Pick<CreateWorkItemInput, 'parentId' | 'templateId'>): boolean {
    return !!(input.parentId || input.templateId);
}

/** What the request itself names, each overriding the template's (A7c1). */
function overridesOf(input: CreateWorkItemInput): TemplateOverrides {
    const out: TemplateOverrides = {};
    if (input.title !== undefined) out.title = input.title;
    if (input.description !== undefined) out.description = input.description as TemplateItemText;
    if (input.typeId !== undefined) out.typeId = input.typeId;
    if (input.priority !== undefined) out.priority = input.priority;
    if (input.labelIds !== undefined) out.labelIds = input.labelIds;
    if (input.assigneeId !== undefined) out.assigneeId = input.assigneeId;
    if (input.dueDate !== undefined) out.dueDate = input.dueDate;
    if (input.milestoneId !== undefined) out.milestoneId = input.milestoneId;
    if (input.estimatePoints !== undefined) out.estimatePoints = input.estimatePoints;
    if (input.estimateMinutes !== undefined) out.estimateMinutes = input.estimateMinutes;
    if (input.customFields !== undefined) out.customFields = input.customFields;
    return out;
}

/**
 * The estimate a create names, checked against the team's unit (A19a): the
 * value in the unit's column, `null` when it names none, `undefined` when it
 * does not name the estimate.
 */
function requestedEstimate(input: Pick<CreateWorkItemInput, 'estimatePoints' | 'estimateMinutes'>, unit: EstimateUnit | null): number | null | undefined {
    if (input.estimatePoints === undefined && input.estimateMinutes === undefined) return undefined;
    const points = input.estimatePoints ?? null;
    const minutes = input.estimateMinutes ?? null;
    if (points !== null && minutes !== null) throw badRequest('Give the estimate in one unit.', { reason: 'ESTIMATE_UNIT' });
    if (points === null && minutes === null) return null;
    const patch = estimateWriteFor(unit, points ?? minutes, points !== null ? 'POINTS' : 'HOURS');
    return countedEstimate(unit, patch);
}

/** Does the create request name `key` itself (rather than take it from a template)? */
function requestNames(input: CreateWorkItemInput, key: FieldKey): boolean {
    if (key.startsWith('cf:')) return input.customFields !== undefined && Object.prototype.hasOwnProperty.call(input.customFields, key.slice(3));
    switch (key) {
        case 'description':
            return input.description !== undefined;
        case 'assignee':
            return input.assigneeId !== undefined;
        case 'waitingOn':
            return input.waitingOnUserId !== undefined || input.waitingOnFirmId !== undefined;
        case 'priority':
            return input.priority !== undefined;
        case 'labels':
            return input.labelIds !== undefined;
        case 'startDate':
            return input.startDate !== undefined;
        case 'dueDate':
            return input.dueDate !== undefined;
        case 'cycle':
            return input.cycleId !== undefined;
        case 'milestone':
            return input.milestoneId !== undefined;
        case 'goal':
            return input.goalId !== undefined;
        case 'estimate':
            return input.estimatePoints !== undefined || input.estimateMinutes !== undefined;
        default:
            return true;
    }
}

/** An existing item's values as the field set reads them (a type change checks them all), the estimate under its team's unit. */
function itemFieldValues(row: NonNullable<Awaited<ReturnType<typeof WorkItemRepository.getById>>>, estimateUnit: EstimateUnit | null): FieldValues {
    const dto = toWorkItemDto(row);
    return {
        description: row.description,
        assigneeId: dto.assigneeId,
        waitingOnUserId: waitingOnKeyOf(dto),
        priority: dto.priority,
        labelIds: dto.labelIds,
        startDate: dto.startDate,
        dueDate: dto.dueDate,
        cycleId: dto.cycleId,
        milestoneId: dto.milestoneId,
        goalId: dto.goalId,
        answerCommentId: dto.answerCommentId,
        estimate: countedEstimate(estimateUnit, row),
        customFields: customFieldsOf(row.customFieldValues),
    };
}

/**
 * A create's values as the field set reads them. The description is its item
 * text's projection: a document holding text is present, an empty one is not.
 * `estimate` is already the unit's value (A19a).
 */
function createValues(plan: CreateWorkItemInput, description: ItemText | null, estimate: number | null): FieldValues {
    return {
        description: description?.plainText ?? null,
        assigneeId: plan.assigneeId ?? null,
        waitingOnUserId: plan.waitingOnFirmId ? firmKey(plan.waitingOnFirmId) : (plan.waitingOnUserId ?? null),
        priority: plan.priority ?? 'NONE',
        labelIds: plan.labelIds ?? [],
        startDate: plan.startDate ?? null,
        dueDate: plan.dueDate ?? null,
        cycleId: plan.cycleId ?? null,
        milestoneId: plan.milestoneId ?? null,
        goalId: plan.goalId ?? null,
        estimate,
        customFields: plan.customFields ?? {},
    };
}

/**
 * The creator of an item whose type shows the answer watches it (A10c;
 * Islestone's decision 117), so the asker hears when it is answered (the
 * watchers' bell, A12b). Never the workspace's system user, who
 * holds no membership. The creator's membership is read `FOR KEY SHARE` after
 * the item's own row: a removal of the creator in flight is waited for and the
 * watch skipped.
 */
async function watchIfAnswerShown(db: PrismaTx, ctx: RequestContext, fieldSet: LoadedFieldSet, projectId: string, workItemId: string): Promise<boolean> {
    if (requirementOf(fieldSet.set, 'answer') === 'HIDDEN' || isTenantSystemUserId(ctx.userId)) return false;
    if (!(await PmMemberRepository.lockActiveUserIds(db, ctx, projectId, [ctx.userId])).has(ctx.userId)) return false;
    await WorkItemWatcherRepository.add(db, ctx, workItemId, ctx.userId);
    return true;
}

/** What only an in-process caller passes to a create: the repeat job (A7d), the intake accept (A8). */
export interface CreateInTxOptions {
    /**
     * Which of the input's values the caller projected from a source rather
     * than a person naming them (A10b): every one (a repeat's copy) or the
     * custom fields (an intake request's answers). A projected value of a
     * hidden field is skipped and named; one a person named is refused. A
     * template's projected values are always skipped so.
     */
    projected?: 'all' | 'customFields';
    /** The repeat this item is an occurrence of, and its date. */
    recurrence?: { recurrenceId: string; occurrenceOn: string };
    /** Sub-items the caller projected itself (a repeat's copy of its source's). */
    subItems?: ReadonlyArray<TemplateSubItem>;
    /** Added to the `WORK_ITEM_CREATED` entry's metadata. */
    metadata?: Readonly<Record<string, unknown>>;
    /**
     * An import's create (A39a; Islestone's decisions 729, 730, 734 and 735): every
     * rule of a create, with the source's number when it may be kept, its order
     * and its created, started and completed times, audited `via: 'import'`. It
     * is silent: no automation event, no bell and no calendar push. The caller has
     * set `app.import_id` in the transaction, so the transition record marks the
     * insert row as the item's arrival.
     */
    import?: ImportCreateOptions;
    /** The input is the caller's own request (A12d): a description it names mentions people. A template's, a repeat's and a requester's text names nobody. */
    ownRequest?: boolean;
    /** Its words came from outside (6.3e2): a request's, an agent's that nobody read, or copied from an item that says so. An import's, and what a key makes, always do. */
    fromOutside?: boolean;
}

export interface ImportCreateOptions {
    importId: string;
    /** The key the import planned for the row (`keyAt` from the project's last key when it began), used while it sorts after the project's last. */
    sortKey?: string;
    /** The source's number, kept when the project's sequence is below it. */
    keptNumber?: number;
    /** The number of the deleted copy an undo left in this project, given back for this item (`giveNumberBackInTx`). */
    number?: number;
    createdAt?: Date;
    startedAt?: Date;
    completedAt?: Date;
}

/**
 * An imported row's sort key: the planned one while it is a valid key after the
 * project's last, else the next appended one, so a create made beside a running
 * import can only make some rows append.
 */
async function importSortKey(db: PrismaTx, ctx: RequestContext, projectId: string, planned: string): Promise<string> {
    const last = await WorkItemRepository.lastSortKey(db, ctx, projectId);
    if (isValidSortKey(planned) && (last === null || last < planned)) return planned;
    return keyBetween(last, null);
}

/** The lifecycle times a create writes: its own (`stateTransitionEffects`), or an import's source times where the state has them (A39a). */
function createdTimes(imported: ImportCreateOptions | undefined, category: WorkflowStateCategory, effects: { startedAt?: Date | null; completedAt?: Date | null; cancelledAt?: Date | null }) {
    const startedAt = effects.startedAt ?? null;
    const completedAt = effects.completedAt ?? null;
    const cancelledAt = effects.cancelledAt ?? null;
    if (!imported) return { startedAt, completedAt, cancelledAt };
    return {
        startedAt: startedAt && imported.startedAt ? imported.startedAt : startedAt,
        completedAt: category === 'DONE' && imported.completedAt ? imported.completedAt : completedAt,
        cancelledAt: category === 'CANCELLED' && imported.completedAt ? imported.completedAt : cancelledAt,
    };
}

/**
 * The create inside a caller's transaction (the caller holds the project's
 * sequence queue and, with a parent or sub-items, the graph queue).
 */
export async function createWorkItemInTx(db: PrismaTx, ctx: RequestContext, input: CreateWorkItemInput, opts: CreateInTxOptions = {}): Promise<CreatedWorkItemDto> {
    // The graph lock comes FIRST, before any row read or lock (a template may
    // bring sub-items, which are parent links).
    if (takesGraphLock(input) || (opts.subItems?.length ?? 0) > 0) await lockWorkItemGraph(db, ctx.tenantId);
    const v = await visibleProjects(ctx, db);
    const project = await ProjectRepository.getVisible(db, ctx, v, input.projectId);
    if (!project) throw notFound('Project not found');
    assertProjectWritable(project);
    if (input.waitingOnFirmId && input.waitingOnUserId) throw badRequest('An item waits on a person or on a firm, not on both.', { reason: 'WAITING_ON_BOTH' });
    if (input.waitingOnFirmId && !namesFirms(ctx)) throw refuseFirmWait();
    // The team's estimate unit (A19a): it decides the column and refuses a
    // value in the other one. Read only when the create names an estimate (a
    // template's context brings its own read).
    const namesEstimate = input.estimatePoints !== undefined || input.estimateMinutes !== undefined;
    let estimateUnit: EstimateUnit | null | undefined = namesEstimate ? ((await TeamRepository.estimateUnitOf(db, ctx, project.teamId)) ?? null) : undefined;
    const asked = requestedEstimate(input, estimateUnit ?? null);

    // A template is projected into the create (the ONE projection,
    // `templateToCreateInput`), then the create runs as any other.
    let fromTemplate: TemplateProjection | null = null;
    let plan: CreateWorkItemInput = input;
    if (input.templateId) {
        const template = await loadUsableTemplate(db, ctx, project.id, input.templateId);
        const source = templateSource(template);
        const use = await templateUseContextInTx(db, ctx, project, peopleNamedBy(source));
        if (estimateUnit === undefined) estimateUnit = use.estimateUnit;
        fromTemplate = templateToCreateInput(source, overridesOf(input), use);
        plan = {
            ...input,
            title: fromTemplate.title,
            description: fromTemplate.description,
            typeId: fromTemplate.typeId ?? undefined,
            priority: fromTemplate.priority,
            labelIds: fromTemplate.labelIds,
            assigneeId: fromTemplate.assigneeId,
            dueDate: fromTemplate.dueDate,
            milestoneId: fromTemplate.milestoneId,
            estimatePoints: fromTemplate.estimatePoints,
            estimateMinutes: fromTemplate.estimateMinutes,
            customFields: fromTemplate.customFields,
        };
    }
    // The projection keeps only the unit's column; a request's value was checked above.
    let estimate = asked !== undefined ? asked : countedEstimate(estimateUnit, plan);
    const title = sanitizePlainText(plan.title ?? '').trim();
    if (!title) throw badRequest('A work item needs a title.');
    if (!plan.typeId) throw badRequest('A work item needs a type.', { reason: 'TYPE_REQUIRED' });

    const type = await WorkItemTypeRepository.getById(db, ctx, plan.typeId);
    if (!type) throw notFound('Work item type not found');
    if (type.archivedAt && fromTemplate && input.typeId === undefined) {
        throw new ConflictError(`The template's type ${type.name} is archived. Choose another type.`, { reason: 'TEMPLATE_TYPE_ARCHIVED' });
    }
    if (type.archivedAt) throw badRequest(`The type ${type.name} is archived and takes no new work items.`);

    const state = await startingState(db, ctx, project.teamId, input.stateId);

    const mentions = Boolean(opts.ownRequest) && input.description !== undefined && writesAsPerson(ctx);
    let descriptionText = itemTextFromInput(plan.description, { field: 'description', mentions: tokenAllowance(mentions) });
    // The type's field set (A10b; Islestone's decisions 109 to 111): a hidden
    // value a template or a source brought is skipped and named; one the
    // request named is refused; an open item fills every required field.
    const fieldSet = await loadFieldSet(db, ctx, type.id, project.id, estimateUnit !== undefined ? estimateUnit : ESTIMATE_UNIT_IF_RULED);
    const checked = checkCreate(fieldSet, createValues(plan, descriptionText, estimate), {
        open: !isClosedCategory(state.category),
        projected: (key) =>
            opts.projected === 'all' || (opts.projected === 'customFields' && key.startsWith('cf:')) || (fromTemplate !== null && !requestNames(input, key)),
    });
    if (checked.skipped.length > 0) {
        const kept = checked.values;
        if (!kept.description) descriptionText = null;
        plan = {
            ...plan,
            assigneeId: kept.assigneeId ?? null,
            ...waitingOnColumns(kept.waitingOnUserId ?? null),
            priority: (kept.priority ?? 'NONE') as WorkItemPriority,
            labelIds: [...(kept.labelIds ?? [])],
            startDate: (kept.startDate as string | null | undefined) ?? null,
            dueDate: (kept.dueDate as string | null | undefined) ?? null,
            cycleId: kept.cycleId ?? null,
            milestoneId: kept.milestoneId ?? null,
            goalId: kept.goalId ?? null,
            customFields: kept.customFields ?? {},
        };
        estimate = kept.estimate ?? null;
    }
    if ((plan.waitingOnUserId || plan.waitingOnFirmId) && isClosedCategory(state.category)) throw refuseWaitingOnClosed();
    assertStartNotAfterDue(plan.startDate, plan.dueDate);
    const labelIds = uniqueIds(plan.labelIds ?? []);
    if (labelIds.length > 0) await assertLabelsUsable(db, ctx, labelIds, project.teamId);
    const subItems = fromTemplate?.subItems ?? opts.subItems ?? [];
    if (input.parentId) await assertParentAllowed(db, ctx, v, input.parentId, { projectId: project.id, subtreeHeight: subItems.length > 0 ? 1 : 0 });
    if (plan.cycleId) await assertCycleTakesItems(db, ctx, plan.cycleId, project.teamId);
    if (plan.milestoneId) await assertMilestoneOfProject(db, ctx, plan.milestoneId, project.id);
    // The item's own goal (A16b): live and unarchived, read FOR KEY SHARE. The
    // calling usecase asked `pm_goals.view` before its transaction.
    if (plan.goalId) {
        if (!mayReadGoals(ctx)) goalNotFound();
        await lockLinkableGoal(db, ctx, plan.goalId);
    }

    // The number first: its row lock serialises creates in the project, so
    // the append below reads a settled last key.
    const number =
        opts.import?.number ??
        (opts.import?.keptNumber ? await ProjectRepository.claimKeptNumber(db, ctx, project.id, opts.import.keptNumber) : await ProjectRepository.claimNumber(db, ctx, project.id));
    // An import says it once, when it ends (`import-run.ts`).
    if (number === 1 && !opts.import && !project.isSample) noteFirstItemOf(db, ctx, project.id, 'created');
    // The people it names, after the rows the insert's keys will hold: the
    // parent first, after the sequence row, then each person's membership.
    if (input.parentId && (plan.assigneeId || plan.waitingOnUserId)) await WorkItemRepository.lockForKeyShare(db, ctx, [input.parentId]);
    if (plan.assigneeId) await assertActiveMember(db, ctx, project.id, plan.assigneeId);
    if (plan.waitingOnUserId) await assertActiveMember(db, ctx, project.id, plan.waitingOnUserId, 'waitingOn');
    if (plan.waitingOnFirmId) await offeredFirmInTx(db, ctx, plan.waitingOnFirmId);
    const sortKey = opts.import?.sortKey !== undefined && !input.position ? await importSortKey(db, ctx, project.id, opts.import.sortKey) : await sortKeyForPosition(db, ctx, project.id, input.position);
    const now = new Date();
    // A new item is created INTO its state: the timestamps a move from the backlog into it writes.
    const times = createdTimes(opts.import, state.category, stateTransitionEffects('BACKLOG', state.category, {}, now));

    // A key is a program: what it passes on may be anybody's (a form's, a mailbox's).
    const fromOutside = opts.fromOutside === true || opts.import !== undefined || ctx.apiKeyId !== undefined;
    const row = await WorkItemRepository.create(db, ctx, {
        projectId: project.id,
        teamId: project.teamId,
        number,
        typeId: type.id,
        title,
        description: descriptionText?.plainText ?? null,
        descriptionJson: descriptionText?.json ?? null,
        stateId: state.id,
        stateCategory: state.category,
        priority: plan.priority ?? 'NONE',
        assigneeId: plan.assigneeId ?? null,
        parentId: input.parentId ?? null,
        sortKey,
        startDate: parseDateOnly(plan.startDate),
        dueDate: parseDateOnly(plan.dueDate),
        ...times,
        ...(opts.import?.createdAt ? { createdAt: opts.import.createdAt } : {}),
        cycleId: plan.cycleId ?? null,
        milestoneId: plan.milestoneId ?? null,
        goalId: plan.goalId ?? null,
        waitingOnUserId: plan.waitingOnUserId ?? null,
        waitingOnFirmId: plan.waitingOnFirmId ?? null,
        ...(estimate !== null && estimateUnit ? { [estimateColumnOf(estimateUnit)]: estimate } : {}),
        recurrenceId: opts.recurrence?.recurrenceId ?? null,
        occurrenceOn: parseDateOnly(opts.recurrence?.occurrenceOn ?? null),
        fromOutside,
    });
    // The description's search vector, in this transaction (A11a).
    if (descriptionText) await SearchVectorRepository.replaceForSource(db, ctx, { workItemId: row.id, commentId: null }, descriptionText.plainText);
    if (labelIds.length > 0) await LabelRepository.attach(db, ctx, row.id, labelIds);
    // The values after the row: a person value's membership is locked after the item (a removal's order).
    const customFieldIds = await writeInitialCustomFieldValues(db, ctx, { id: row.id, projectId: project.id }, plan.customFields ?? {});
    const key = formatKey(project.keyPrefix, number);
    const creatorWatching = await watchIfAnswerShown(db, ctx, fieldSet, project.id, row.id);
    // The type's default review steps, round 1 PLANNED (A13b).
    const reviewDefaults = await copyTypeReviewDefaultsInTx(db, ctx, { id: row.id, typeId: type.id, projectId: project.id, assigneeId: row.assigneeId, stateCategory: state.category, key });
    const say = await auditWords(db, ctx, project.id);
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_CREATED',
        entityType: 'WorkItem',
        entityId: row.id,
        details: `Created work item ${key}: ${say(title)}`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'created', ...(opts.import ? { via: 'import' } : {}) },
        metadata: {
            ...(opts.import ? { importId: opts.import.importId } : {}),
            typeId: type.id,
            priority: row.priority,
            projectId: project.id,
            parentId: row.parentId,
            cycleId: row.cycleId,
            milestoneId: row.milestoneId,
            ...(row.goalId ? { goalId: row.goalId } : {}),
            ...(row.waitingOnUserId ? { waitingOnUserId: row.waitingOnUserId } : {}),
            ...(row.waitingOnFirm ? { waitingOnFirmId: row.waitingOnFirm.id } : {}),
            ...(estimate !== null && estimateUnit ? { estimateUnit, estimate } : {}),
            ...(customFieldIds.length ? { customFieldIds } : {}),
            ...(fromTemplate ? { templateId: input.templateId, ...(fromTemplate.skipped.length ? { templateSkipped: fromTemplate.skipped } : {}) } : {}),
            ...(checked.skipped.length ? { fieldSetSkipped: checked.skipped } : {}),
            ...(creatorWatching ? { creatorWatching: true } : {}),
            ...copiedReviewDefaultsMetadata(reviewDefaults),
            ...opts.metadata,
        },
    });
    if (mentions && descriptionText) await recordMentionsInTx(db, ctx, { workItemId: row.id, projectId: project.id, key, commentId: null }, descriptionText.mentionIds);
    // An import is silent (A39a): its items arrive, and nobody is told of each.
    if (!opts.import) {
        recordAutomationEvent(db, ctx, {
            event: 'WORK_ITEM_CREATED',
            entityId: row.id,
            stableKey: row.id,
            data: { projectId: project.id, teamId: project.teamId, version: row.version, typeId: type.id, stateId: state.id, stateCategory: state.category, priority: row.priority, assigneeId: row.assigneeId, parentId: row.parentId },
        });
        ringAssigned(db, ctx, row.id, row.assigneeId, opts.recurrence !== undefined);
        ringWaitingOn(db, ctx, row.id, row.waitingOnUserId);
        ringDue(db, ctx, row.id, row.dueDate);
        syncCalendars(db, ctx, { userIds: [row.assigneeId] });
    }
    // The template's sub-items, in its order, in this transaction, each
    // checked by the same type's field set.
    const subSkipped = new Set<string>();
    for (const sub of subItems) {
        // guardrail-allow: n+1 — a template's sub-items, at most TEMPLATE_LIMITS.subItems (50), each claiming its number in order.
        const made = await insertTemplateItemInTx(db, ctx, project, { parentId: row.id, typeId: type.id, title: sub.title, milestoneId: row.milestoneId, templateId: input.templateId ?? null, fromOutside: fromOutside || sub.fromOutside }, fieldSet);
        for (const s of made.skipped) subSkipped.add(s);
    }
    const withLabels = labelIds.length > 0 ? { ...row, labels: labelIds.map((labelId) => ({ labelId })) } : row;
    // What a template or a source brought that was left out, for the maker to read.
    const allSkipped = [...new Set([...(fromTemplate?.skipped ?? []), ...checked.skipped, ...subSkipped])];
    const skipped = allSkipped.length > 0 ? { templateSkipped: allSkipped } : {};
    // A new item has no agent yet: handing one over is its own act (6.3a).
    const made = { ...answeredDto(ctx, withLabels), delegate: null, ...skipped };
    if (customFieldIds.length === 0) return made;
    return { ...made, customFields: (await readWorkItem(db, ctx, v, row.id)).customFields };
}

/**
 * An item a template makes alongside a create (A7c1): an item template's
 * sub-items, and from A7c2 a project template's starter items. Made in the
 * caller's transaction in the team's default state, numbered and placed after
 * the project's last item, audited with the template it came from. Its fields
 * were projected by `templateToCreateInput`; no person is assigned. Its type's
 * field set is asked as of any create (A10b): every value here came from a
 * template, so a hidden one is skipped and named in `skipped`.
 */
export async function insertTemplateItemInTx(
    db: PrismaTx,
    ctx: RequestContext,
    project: { id: string; teamId: string; keyPrefix: string },
    sub: {
        parentId: string | null;
        typeId: string;
        title: string;
        /** A template's item text, never mentioning. */
        description?: ItemTextInput;
        priority?: WorkItemPriority;
        labelIds?: readonly string[];
        dueDate?: string | null;
        milestoneId: string | null;
        /** A starter item's estimate (A19a), already projected to its team's unit's column. */
        estimatePoints?: number | null;
        estimateMinutes?: number | null;
        templateId: string | null;
        /** It copies an item whose words came from outside (6.3e2). */
        fromOutside?: boolean;
        projectTemplateId?: string;
    },
    /** The type's field set in the project, when the caller has read it. */
    fieldSet?: LoadedFieldSet,
) {
    const state = await TeamRepository.defaultState(db, ctx, project.teamId);
    if (!state) throw new ConflictError('The team has no default state.', { reason: 'NO_DEFAULT_STATE' });
    const title = sanitizePlainText(sub.title).trim();
    if (!title) throw badRequest('A template item needs a title.');
    let descriptionText = itemTextFromInput(sub.description, { field: 'description', mentions: NO_MENTIONS });
    const loaded = fieldSet ?? (await loadFieldSet(db, ctx, sub.typeId, project.id, ESTIMATE_UNIT_IF_RULED));
    const checked = checkCreate(
        loaded,
        {
            description: descriptionText?.plainText ?? null,
            assigneeId: null,
            waitingOnUserId: null,
            priority: sub.priority ?? 'NONE',
            labelIds: sub.labelIds ?? [],
            startDate: null,
            dueDate: sub.dueDate ?? null,
            cycleId: null,
            milestoneId: sub.milestoneId,
            estimate: sub.estimatePoints ?? sub.estimateMinutes ?? null,
            customFields: {},
        },
        { open: !isClosedCategory(state.category), projected: () => true, subject: { kind: 'templateItem', title } },
    );
    if (!checked.values.description) descriptionText = null;
    sub = {
        ...sub,
        priority: (checked.values.priority ?? 'NONE') as WorkItemPriority,
        labelIds: checked.values.labelIds ?? [],
        dueDate: (checked.values.dueDate as string | null | undefined) ?? null,
        milestoneId: checked.values.milestoneId ?? null,
        // A hidden estimate is skipped (`hidden:estimate`).
        ...(checked.values.estimate == null ? { estimatePoints: null, estimateMinutes: null } : {}),
    };
    const number = await ProjectRepository.claimNumber(db, ctx, project.id);
    if (number === 1) noteFirstItemOf(db, ctx, project.id, 'created');
    const sortKey = await sortKeyForPosition(db, ctx, project.id, undefined);
    const effects = stateTransitionEffects('BACKLOG', state.category, {}, new Date());
    const row = await WorkItemRepository.create(db, ctx, {
        projectId: project.id,
        teamId: project.teamId,
        number,
        typeId: sub.typeId,
        title,
        description: descriptionText?.plainText ?? null,
        descriptionJson: descriptionText?.json ?? null,
        stateId: state.id,
        stateCategory: state.category,
        priority: sub.priority ?? 'NONE',
        assigneeId: null,
        parentId: sub.parentId,
        sortKey,
        startDate: null,
        dueDate: parseDateOnly(sub.dueDate ?? null),
        startedAt: effects.startedAt ?? null,
        completedAt: effects.completedAt ?? null,
        cancelledAt: effects.cancelledAt ?? null,
        cycleId: null,
        milestoneId: sub.milestoneId,
        estimatePoints: sub.estimatePoints ?? null,
        estimateMinutes: sub.estimateMinutes ?? null,
        fromOutside: sub.fromOutside ?? false,
    });
    // The description's search vector, in this transaction (A11a).
    if (descriptionText) await SearchVectorRepository.replaceForSource(db, ctx, { workItemId: row.id, commentId: null }, descriptionText.plainText);
    if (sub.labelIds && sub.labelIds.length > 0) await LabelRepository.attach(db, ctx, row.id, [...sub.labelIds]);
    const key = formatKey(project.keyPrefix, number);
    const creatorWatching = await watchIfAnswerShown(db, ctx, loaded, project.id, row.id);
    // The type's default review steps, round 1 PLANNED (A13b).
    const reviewDefaults = await copyTypeReviewDefaultsInTx(db, ctx, { id: row.id, typeId: sub.typeId, projectId: project.id, assigneeId: null, stateCategory: state.category, key });
    const say = await auditWords(db, ctx, project.id);
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_CREATED',
        entityType: 'WorkItem',
        entityId: row.id,
        details: `Created work item ${key}: ${say(title)}`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'created' },
        metadata: {
            typeId: sub.typeId,
            priority: row.priority,
            projectId: project.id,
            parentId: sub.parentId,
            ...(sub.templateId ? { templateId: sub.templateId } : {}),
            ...(sub.projectTemplateId ? { projectTemplateId: sub.projectTemplateId } : {}),
            ...(checked.skipped.length ? { fieldSetSkipped: checked.skipped } : {}),
            ...(creatorWatching ? { creatorWatching: true } : {}),
            ...copiedReviewDefaultsMetadata(reviewDefaults),
        },
    });
    recordAutomationEvent(db, ctx, {
        event: 'WORK_ITEM_CREATED',
        entityId: row.id,
        stableKey: row.id,
        data: { projectId: project.id, teamId: project.teamId, version: row.version, typeId: sub.typeId, stateId: state.id, stateCategory: state.category, priority: row.priority, assigneeId: null, parentId: sub.parentId },
    });
    return { row, key, skipped: checked.skipped };
}

/** What an in-process caller does inside the create's own transaction (A35b: a rule makes one open item per source). */
export interface CreateWorkItemSteps {
    /** Before anything is read or locked; what it throws ends the create. */
    before(db: PrismaTx): Promise<void>;
    /** Whether its words came from outside (6.3e2). */
    fromOutside?(db: PrismaTx): Promise<boolean>;
    after(db: PrismaTx, made: CreatedWorkItemDto): Promise<void>;
}

/**
 * A create's transaction, in its turn. Creates in one project take turns
 * before opening one, so a waiting create holds no pooled connection; a create
 * with a parent first takes its workspace's graph turn, in the locks' order. A
 * template's sub-items (up to 50) are made in the same transaction.
 */
export function inCreateTurn<T>(ctx: RequestContext, input: Pick<CreateWorkItemInput, 'projectId' | 'parentId' | 'templateId'>, work: (db: PrismaTx) => Promise<T>): Promise<T> {
    const create = () => inProjectSequenceQueue(ctx.tenantId, input.projectId, () => runInPmContext(ctx, work, input.templateId ? { timeout: 20_000 } : undefined));
    return takesGraphLock(input) ? inWorkItemGraphQueue(ctx.tenantId, create) : create();
}

export async function createWorkItem(ctx: RequestContext, input: CreateWorkItemInput, steps?: CreateWorkItemSteps): Promise<CreatedWorkItemDto> {
    await assertCanCreateWorkItem(ctx);
    if (input.goalId) await assertCanReadGoals(ctx, 'Goal', input.goalId);
    // The cycles are closed to a guest (8.4f), who names none and is not told whose one is.
    if (input.cycleId && ctx.projectGuest) await assertCanReadCycles(ctx, input.cycleId);
    const make = () =>
        inCreateTurn(ctx, input, async (db) => {
            await steps?.before(db);
            const made = await createWorkItemInTx(db, ctx, input, { ownRequest: true, fromOutside: await steps?.fromOutside?.(db) });
            await steps?.after(db, made);
            return made;
        });
    return input.templateId ? againWithoutWhoLeft(make) : make();
}

// ─── Update ───────────────────────────────────────────────────────────────

export interface UpdateWorkItemInput {
    title?: string;
    /** An item-text document, or a plain string. */
    description?: ItemTextInput;
    priority?: WorkItemPriority;
    typeId?: string;
    startDate?: string | null;
    dueDate?: string | null;
}

/**
 * Where an edit came from, when not the item's own forms (A18b): the calendar
 * read-back applies a day a member moved in their calendar as that member's own
 * edit, refused on a closed item (Islestone's decision 225) and audited with
 * `via` and the provider.
 */
export interface UpdateWorkItemVia {
    via: 'calendar';
    provider: 'GOOGLE' | 'MICROSOFT';
}

/** An import again's update (A39a; Islestone's decision 732): audited `via: 'import'` with the import, and silent, as an import's create is. */
export interface ImportUpdateVia {
    via: 'import';
    importId: string;
}

/**
 * A multi-field edit. A title or description change must name the version
 * it was based on (`If-Match`): a 428 without it, a 409 when the item has
 * moved on. The audit entry lists the changed field NAMES only, never the
 * description's text.
 */
export async function updateWorkItem(ctx: RequestContext, id: string, input: UpdateWorkItemInput, expectedVersion?: number, origin?: UpdateWorkItemVia) {
    await assertCanEditWorkItems(ctx, id);
    if ((input.title !== undefined || input.description !== undefined) && expectedVersion === undefined) throw preconditionRequired();
    const plan = plannedUpdate(ctx, input, origin);
    return runInPmContext(ctx, (db) => updateWorkItemInTx(db, ctx, id, input, plan, expectedVersion, origin));
}

/** An import again's update of an item nobody has changed since its import, in its chunk's transaction (A39a). The caller holds the import's keys. */
export async function updateImportedWorkItemInTx(db: PrismaTx, ctx: RequestContext, id: string, input: UpdateWorkItemInput, expectedVersion: number, origin: ImportUpdateVia) {
    return updateWorkItemInTx(db, ctx, id, input, plannedUpdate(ctx, input, origin), expectedVersion, origin);
}

/** The same edit in the caller's transaction, which has asked the key and holds the item's row (an approved proposal, 6.2c). */
export async function editWorkItemInTx(db: PrismaTx, ctx: RequestContext, id: string, input: UpdateWorkItemInput) {
    return updateWorkItemInTx(db, ctx, id, input, plannedUpdate(ctx, input), undefined, undefined);
}

/** An edit's values, cleaned before any transaction. An import's text names nobody (Islestone's decision 129): it is not the importer's own. */
function plannedUpdate(ctx: RequestContext, input: UpdateWorkItemInput, origin?: UpdateWorkItemVia | ImportUpdateVia) {
    const patch: WorkItemPatch = {};
    if (input.title !== undefined) {
        patch.title = sanitizePlainText(input.title).trim();
        if (!patch.title) throw badRequest('A work item needs a title.');
    }
    const text = input.description === undefined ? undefined : itemTextFromInput(input.description, { field: 'description', mentions: tokenAllowance(writesAsPerson(ctx) && origin?.via !== 'import') });
    if (text !== undefined) {
        patch.description = text?.plainText ?? null;
        patch.descriptionJson = text?.json ?? null;
    }
    if (input.priority !== undefined) patch.priority = input.priority;
    if (input.startDate !== undefined) patch.startDate = parseDateOnly(input.startDate);
    if (input.dueDate !== undefined) patch.dueDate = parseDateOnly(input.dueDate);
    return { patch, text };
}

/**
 * What an edit of an item refuses, read and never written: a value its field
 * set hides, a required field it empties (A10b; Islestone's decision 109), a
 * new type whose whole set the item would not fill, and a start after the due
 * date. Asked by the edit, and by an agent's proposal of one (6.2b).
 */
export async function assertEditFits(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, before: WorkItemGateRow, patch: WorkItemPatch): Promise<void> {
    // The field set (A10b; Islestone's decision 109): of the item's type, or
    // of the new type, whose whole set the item must then fill.
    const open = !isClosedCategory(before.stateCategory);
    const named: FieldValues = {};
    if (patch.description !== undefined) named.description = patch.description;
    if (patch.priority !== undefined) named.priority = patch.priority;
    if (patch.startDate !== undefined) named.startDate = patch.startDate;
    if (patch.dueDate !== undefined) named.dueDate = patch.dueDate;
    // Only a change of type asks the estimate's rule (A19a): the write names no estimate.
    const estimateUnit = patch.typeId ? ((await TeamRepository.estimateUnitOf(db, ctx, before.teamId)) ?? null) : null;
    const fieldSet = await loadFieldSet(db, ctx, patch.typeId ?? before.typeId, before.projectId, estimateUnit);
    checkWrite(fieldSet, named, { open });
    if (patch.startDate !== undefined || patch.dueDate !== undefined) {
        assertStartNotAfterDue(patch.startDate !== undefined ? patch.startDate : before.startDate, patch.dueDate !== undefined ? patch.dueDate : before.dueDate);
    }
    if (patch.typeId) {
        const current = await WorkItemRepository.getById(db, ctx, v, before.id);
        if (current) checkTypeChange(fieldSet, { ...itemFieldValues(current, estimateUnit), ...named }, { open });
    }
}

async function updateWorkItemInTx(
    db: PrismaTx,
    ctx: RequestContext,
    id: string,
    input: UpdateWorkItemInput,
    { patch, text }: ReturnType<typeof plannedUpdate>,
    expectedVersion: number | undefined,
    origin: UpdateWorkItemVia | ImportUpdateVia | undefined,
) {
    const v = await visibleProjects(ctx, db);
    const before = await loadWritableItem(db, ctx, v, id);
    if (origin?.via === 'calendar' && isClosedCategory(before.stateCategory)) {
        throw new ConflictError('The work item is closed; its due date is not changed from a calendar.', { reason: 'ITEM_CLOSED' });
    }
    if (input.typeId !== undefined && input.typeId !== before.typeId) {
        const type = await WorkItemTypeRepository.getById(db, ctx, input.typeId);
        if (!type) throw notFound('Work item type not found');
        if (type.archivedAt) throw badRequest(`The type ${type.name} is archived.`);
        patch.typeId = type.id;
    }
    // The document is the description's own column: the audit names `description` only.
    const changedFields = Object.keys(patch).filter((f) => f !== 'descriptionJson');
    if (changedFields.length === 0) return readWorkItem(db, ctx, v, id);
    await assertEditFits(db, ctx, v, before, patch);
    const count = await WorkItemRepository.updateVersioned(db, ctx, v, id, expectedVersion, patch);
    if (count === 0) await throwWriteConflict(db, ctx, v, id);
    // Its search vector, in this transaction; a cleared description has none (A11a).
    if (text !== undefined) await SearchVectorRepository.replaceForSource(db, ctx, { workItemId: id, commentId: null }, text?.plainText);
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_UPDATED',
        entityType: 'WorkItem',
        entityId: id,
        details: `Updated work item ${keyOf(before)}`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields, ...origin },
        metadata: { changedFields, ...origin },
    });
    if (origin?.via === 'import') return readWorkItem(db, ctx, v, id);
    recordWorkItemEvent(db, ctx, 'WORK_ITEM_UPDATED', before, { changed: changedFields });
    if (text !== undefined) await recordMentionsInTx(db, ctx, { workItemId: id, projectId: before.projectId, key: keyOf(before), commentId: null }, text?.mentionIds ?? []);
    // The watchers hear of new dates only: a title or description edit rings nobody but whom it mentions.
    const moved = (from: Date | null, to: Date | null | undefined) => (to === undefined || dateOnly(from) === dateOnly(to) ? undefined : dateOnly(to));
    const dates = dateChangePhrase({ dueDate: moved(before.dueDate, patch.dueDate), startDate: moved(before.startDate, patch.startDate) });
    if (dates) ringWatchers(db, ctx, id, 'updated', dates);
    if (moved(before.dueDate, patch.dueDate)) ringDue(db, ctx, id, patch.dueDate);
    // A connected calendar shows the title and the due date.
    if (patch.title !== undefined || patch.dueDate !== undefined) syncCalendars(db, ctx, { userIds: [before.assigneeId] });
    return readWorkItem(db, ctx, v, id);
}

// ─── State ────────────────────────────────────────────────────────────────

/** The state change's audit entry, its automation event and its watchers' bell (inside the transaction; the bell is written after it). */
export async function applyStateAudit(
    db: PrismaTx,
    ctx: RequestContext,
    item: { id: string; number: number; projectId: string; teamId: string; project: { keyPrefix: string }; waitingOnFirmId?: string | null },
    from: { id: string; name: string; category: WorkflowStateCategory },
    to: { id: string; name: string; category: WorkflowStateCategory },
) {
    // 8.4d: a closed item keeps its people. Opened again, it lets go of whoever lost its project meanwhile.
    if (isClosedCategory(from.category) && !isClosedCategory(to.category)) await takeOutsidersOffItems(db, ctx, item.projectId, await WorkItemRepository.lockForWrite(db, ctx, [item.id]));
    const say = await auditWords(db, ctx, item.projectId);
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_STATE_CHANGED',
        entityType: 'WorkItem',
        entityId: item.id,
        details: `Changed the state of ${keyOf(item)}: ${say(from.name)} → ${say(to.name)}`,
        detailsJson: { category: 'custom', event: 'state_changed', fromStateId: from.id, toStateId: to.id, fromCategory: from.category, toCategory: to.category },
        // 8.4h: closing it ended its wait on a firm, which its history says.
        metadata: { fromStateId: from.id, toStateId: to.id, ...(item.waitingOnFirmId && isClosedCategory(to.category) ? { fromFirmId: item.waitingOnFirmId } : {}) },
    });
    recordWorkItemEvent(db, ctx, 'WORK_ITEM_STATE_CHANGED', item, { fromStateId: from.id, toStateId: to.id, fromCategory: from.category, toCategory: to.category });
    ringWatchers(db, ctx, item.id, 'state_changed', watchPhrase('state', { from: from.name, to: to.name }));
    syncCalendars(db, ctx, { workItemIds: [item.id] });
}

/**
 * The state an item is in and the one it may move to: refused where it is there
 * already, and where the state is another team's or archived. Asked by the move,
 * and by an agent's proposal of one (6.2b). The caller then asks the review's
 * Done check, as every path into Done does (`assertReviewAllowsDone`).
 */
export async function assertStateMove(db: PrismaTx, ctx: RequestContext, item: Pick<WorkItemGateRow, 'stateId'>, stateId: string) {
    const [from, to] = await Promise.all([TeamRepository.getState(db, ctx, item.stateId), TeamRepository.getState(db, ctx, stateId)]);
    if (!to || notThereFor(ctx, to.teamId, from!.teamId)) throw notFound('Workflow state not found');
    const err = checkWorkflowStateTransition(from!, to);
    if (err) throw badRequest(formatStateTransitionError(err), { reason: err.kind });
    return { from: from!, to };
}

/** Move an item to another state of its team, with the lifecycle timestamps the move writes. */
export async function setWorkItemState(ctx: RequestContext, id: string, input: { stateId: string }, expectedVersion?: number) {
    await assertCanEditWorkItems(ctx, id);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const item = await loadWritableItem(db, ctx, v, id);
        const { from, to } = await assertStateMove(db, ctx, item, input.stateId);
        // The type may require its review to finish before Done (A13b).
        await assertReviewAllowsDone(db, ctx, [{ item, fromCategory: from.category, toCategory: to.category }]);
        const effects = stateTransitionEffects(from.category, to.category, item);
        const count = await WorkItemRepository.updateVersioned(db, ctx, v, id, expectedVersion, { stateId: to.id, stateCategory: to.category, ...effects });
        if (count === 0) await throwWriteConflict(db, ctx, v, id);
        await applyStateAudit(db, ctx, item, from, to);
        if (isClosedCategory(to.category)) await endOpenRoundsOnClose(db, ctx, [id], 'ITEM_CLOSED');
        return readWorkItem(db, ctx, v, id);
    });
}

// ─── Assign ───────────────────────────────────────────────────────────────

/** Assign the item to one active member holding a role in the module, or clear the assignee. */
export async function assignWorkItem(ctx: RequestContext, id: string, input: { assigneeId: string | null }, expectedVersion?: number) {
    await assertCanAssignWorkItems(ctx, id);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        await loadWritableItem(db, ctx, v, id);
        // The item's row first, then the person's membership (a removal's order).
        await WorkItemRepository.lockForWrite(db, ctx, [id]);
        const item = await loadWritableItem(db, ctx, v, id);
        if (item.assigneeId !== input.assigneeId) await assignLockedItem(db, ctx, v, item, input.assigneeId, expectedVersion);
        return readWorkItem(db, ctx, v, id);
    });
}

/**
 * Give a locked, writable item another assignee, with all that follows from it:
 * the one core of assigning by hand and of handing an unassigned item to an
 * agent, which makes the person its assignee first (6.3a). The caller asked the
 * key. A delegated item's agent session ends with its assignee (a trigger).
 */
export async function assignLockedItem(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, item: WorkItemGateRow, assigneeId: string | null, expectedVersion?: number): Promise<void> {
    await assertFieldWrite(db, ctx, item, { assigneeId });
    if (assigneeId) await assertActiveMember(db, ctx, item.projectId, assigneeId);
    const count = await WorkItemRepository.updateVersioned(db, ctx, v, item.id, expectedVersion, { assigneeId });
    if (count === 0) await throwWriteConflict(db, ctx, v, item.id);
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_ASSIGNED',
        entityType: 'WorkItem',
        entityId: item.id,
        details: `Assigned work item ${keyOf(item)}`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields: ['assigneeId'] },
        metadata: { fromAssigneeId: item.assigneeId, toAssigneeId: assigneeId },
    });
    recordWorkItemEvent(db, ctx, 'WORK_ITEM_ASSIGNED', item, { fromAssigneeId: item.assigneeId, toAssigneeId: assigneeId });
    // A person never reviews their own work: the new assignee's pending reviews are withdrawn (A13a).
    await withdrawNewAssigneeRows(db, ctx, v, [item], assigneeId);
    ringAssigned(db, ctx, item.id, assigneeId);
    if (assigneeId) ringDue(db, ctx, item.id, item.dueDate);
    ringWatchers(db, ctx, item.id, 'assigned', watchPhrase(assigneeId ? 'assigneeChanged' : 'assigneeCleared'));
    syncCalendars(db, ctx, { userIds: [item.assigneeId, assigneeId] });
}

// ─── Waiting on ───────────────────────────────────────────────────────────

/** Whom an item is said to wait on: a person, nobody (`userId` null), or (8.4h) a firm. */
export type WaitingOnInput = { userId: string | null; firmId?: undefined } | { firmId: string; userId?: undefined };

/**
 * Name the active member an open item waits on, or nobody (A10a; Islestone's
 * 2.4b, its ADR 0002 §14 and owner decisions 103 to 105). A single-field
 * change: `If-Match` is optional and the version increases. It never makes
 * the person accountable (ADR 0003 §1) and never makes them a watcher.
 * Naming a person on a closed item is refused. The person named and the
 * item's watchers are rung (A12b). While a review round is open the item
 * waits on its open step's reviewers, so a person is named by adding a
 * reviewer: 409 `REVIEW_ROUND_OPEN` (A13a; Islestone's decision 153).
 *
 * OR A FIRM IN A PERSON'S PLACE (8.4h), where the next step is somebody's there and
 * nobody here knows whose. One field, so naming the one ends the other. Nobody at the
 * firm is rung: no one of them was asked. A guest neither sets such a wait nor ends it
 * (`policies/pm/firms.ts`), and is told so before anything is looked up.
 */
export async function setWorkItemWaitingOn(ctx: RequestContext, id: string, input: WaitingOnInput, expectedVersion?: number) {
    await assertCanEditWorkItems(ctx, id);
    if (input.firmId && !namesFirms(ctx)) await refusePm(ctx, 'WorkItem', id, 'FIRM_WAIT_GUEST', refuseFirmWait().message);
    return runInPmContext(ctx, async (db) => {
        await setWaitingOnInTx(db, ctx, id, input, expectedVersion);
        return readWorkItem(db, ctx, await visibleProjects(ctx, db), id);
    });
}

/**
 * What saying that an item waits on somebody, a firm or nobody refuses, read and
 * never written: what `setWorkItemWaitingOn` says above. Asked by the write, and
 * by an agent's proposal of one (6.2c).
 */
export async function assertWaitingOnFits(db: PrismaTx, ctx: RequestContext, item: WorkItemGateRow, to: WaitsOn): Promise<void> {
    if ((to.firmId || item.waitingOnFirmId) && !namesFirms(ctx)) throw refuseFirmWait();
    // Read under the item's lock where it is written, which a round's opening takes too.
    if (await ReviewRepository.hasOpenRound(db, ctx, item.id)) throw refuseWaitingOnReviewed();
    await assertFieldWrite(db, ctx, item, { waitingOnUserId: to.firmId ? firmKey(to.firmId) : to.userId });
    if ((to.userId || to.firmId) && isClosedCategory(item.stateCategory)) throw refuseWaitingOnClosed();
    if (to.userId) await assertActiveMember(db, ctx, item.projectId, to.userId, 'waitingOn');
    if (to.firmId) await offeredFirmInTx(db, ctx, to.firmId);
}

/** The same of an item about to be made in this state, beside its field set: what `createWorkItemInTx` refuses of whom it waits on. Asked by an agent's proposal of one (6.2c). */
export async function assertNewItemMayWaitOn(db: PrismaTx, ctx: RequestContext, item: { projectId: string; stateCategory: WorkflowStateCategory }, to: WaitsOn): Promise<void> {
    if (to.firmId && !namesFirms(ctx)) throw refuseFirmWait();
    if ((to.userId || to.firmId) && isClosedCategory(item.stateCategory)) throw refuseWaitingOnClosed();
    if (to.userId) await assertActiveMember(db, ctx, item.projectId, to.userId, 'waitingOn');
    if (to.firmId) await offeredFirmInTx(db, ctx, to.firmId);
}

/** The same write in the caller's transaction, which has asked the key (an approved proposal, 6.2c). */
export async function setWaitingOnInTx(db: PrismaTx, ctx: RequestContext, id: string, input: WaitingOnInput, expectedVersion?: number): Promise<void> {
    const v = await visibleProjects(ctx, db);
    await loadWritableItem(db, ctx, v, id);
    // The item's row first, then the person's membership (a removal's order).
    await WorkItemRepository.lockForWrite(db, ctx, [id]);
    const item = await loadWritableItem(db, ctx, v, id);
    const to = { userId: input.userId ?? null, firmId: input.firmId ?? null };
    if (item.waitingOnUserId === to.userId && item.waitingOnFirmId === to.firmId) return;
    await assertWaitingOnFits(db, ctx, item, to);
    const count = await WorkItemRepository.updateVersioned(db, ctx, v, id, expectedVersion, { waitingOnUserId: to.userId, waitingOnFirmId: to.firmId });
    if (count === 0) await throwWriteConflict(db, ctx, v, id);
    await recordWaitingOn(db, ctx, item, to);
    ringWaitingOn(db, ctx, id, to.userId);
    if (to.userId) ringDue(db, ctx, id, item.dueDate);
    ringWatchers(db, ctx, id, 'updated', watchPhrase(to.userId || to.firmId ? 'waitingOnChanged' : 'waitingOnCleared'));
}

// ─── Delete / restore ─────────────────────────────────────────────────────

/**
 * Soft-delete items with their live sub-items, all under ONE new
 * `deletionId`, so a restore brings back exactly what was deleted together.
 * Never a hard delete: rows, numbers, relations and comments stay until the
 * purge.
 */
async function softDeleteSubtrees(db: PrismaTx, ctx: RequestContext, rootIds: readonly string[]) {
    const subtree = await WorkItemRepository.liveSubtree(db, ctx, rootIds);
    // Every row of the subtrees, locked in id order before anything is written.
    const locked = await WorkItemRepository.lockForWrite(db, ctx, subtree.map((r) => r.id));
    const deletionId = randomUUID();
    // An open review round ends with its item; a restore does not reopen it (A13a).
    await endOpenRoundsOnClose(db, ctx, locked, 'ITEM_DELETED');
    const count = await WorkItemRepository.softDelete(db, ctx, locked, deletionId, new Date());
    syncCalendars(db, ctx, { workItemIds: locked });
    return { deletionId, count };
}

export async function deleteWorkItem(ctx: RequestContext, id: string) {
    await assertCanDeleteWorkItems(ctx, id);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const item = await loadWritableItem(db, ctx, v, id);
        const { deletionId, count } = await softDeleteSubtrees(db, ctx, [id]);
        const say = await auditWords(db, ctx, item.projectId);
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_DELETED',
            entityType: 'WorkItem',
            entityId: id,
            details: `Deleted work item ${keyOf(item)}: ${say(item.title)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'deleted' },
            metadata: { key: keyOf(item), typeId: item.typeId, deletionId, subtreeCount: count },
        });
        recordWorkItemEvent(db, ctx, 'WORK_ITEM_DELETED', item, { deletionId }, `${id}:deleted:${deletionId}`);
        return { deleted: true, deletionId, count };
    });
}

/**
 * New keys for the restored rows a live row now shares a key with, each
 * placed where it was: between the live rows around its old `(sortKey, id)`.
 * The caller holds the project's sequence row and the group's rows. A
 * `sortKey` write does not bump the version. Returns how many changed.
 */
async function rekeyRestoredRows(db: PrismaTx, ctx: RequestContext, projectId: string, rows: readonly RestoredSortKeyRow[], locked: LockedWorkItemIds): Promise<number> {
    const live = await WorkItemRepository.liveSortKeysAmong(db, ctx, projectId, rows.map((r) => r.sortKey));
    const colliding = collidingRestoredRows(rows, live);
    if (colliding.size === 0) return 0;
    const neighbours = new Map<string, LiveSortKeyNeighbours>();
    for (const row of rows.filter((r) => colliding.has(r.id))) {
        const anchor = { sortKey: row.sortKey, id: row.id };
        // guardrail-allow: n+1 — two reads per colliding row (a key a placement minted again while it was deleted; one in practice).
        const prev = await WorkItemRepository.prevSortKeyBefore(db, ctx, projectId, anchor);
        // guardrail-allow: n+1 — as above.
        let next = await WorkItemRepository.nextSortKeyAfter(db, ctx, projectId, anchor);
        // Live rows that share a key leave no room between them: the row goes after the last of them.
        for (let step = 0; prev && next && next.sortKey === prev.sortKey && step < 100; step++) {
            // guardrail-allow: n+1 — steps past live rows sharing one key, at most 100.
            next = await WorkItemRepository.nextSortKeyAfter(db, ctx, projectId, next);
        }
        neighbours.set(row.id, { prev: prev?.sortKey ?? null, next: next?.sortKey ?? null });
    }
    const planned = planRestoredSortKeys(rows, colliding, neighbours);
    for (const [rowId, sortKey] of planned) {
        // guardrail-allow: n+1 — one row per colliding restored row, each locked by the caller.
        await WorkItemRepository.rewriteSortKey(db, ctx, locked, rowId, sortKey);
    }
    return planned.size;
}

/**
 * An import's undo (A39a; Islestone's decision 733): exactly these items
 * soft-deleted under the import's one deletion group, never their subtrees (the
 * undo keeps a parent someone added a sub-item to), each row locked in id order.
 * No calendar push: the quarter-hourly sync reads what changed.
 */
export async function softDeleteImportedItemsInTx(db: PrismaTx, ctx: RequestContext, ids: readonly string[], deletionId: string): Promise<number> {
    const locked = await WorkItemRepository.lockForWrite(db, ctx, ids);
    if (locked.length === 0) return 0;
    await endOpenRoundsOnClose(db, ctx, locked, 'ITEM_DELETED');
    return WorkItemRepository.softDelete(db, ctx, locked, deletionId, new Date());
}

/**
 * An item an undo deleted gives its number back to the item a later import makes
 * in its place, in the same project (f4): the deleted copy, while it waits in
 * Recently deleted, takes the project's next number, so no two rows share one
 * and `APP-12` names the same source issue as before. Under the project's
 * sequence row, which the caller's create then finds locked. The number given back.
 */
export async function giveNumberBackInTx(db: PrismaTx, ctx: RequestContext, copy: { id: string; projectId: string; number: number }): Promise<number | undefined> {
    const next = await ProjectRepository.claimNumber(db, ctx, copy.projectId);
    const locked = await WorkItemRepository.lockForWrite(db, ctx, [copy.id]);
    if (locked.length === 0) return undefined;
    return (await WorkItemRepository.renumberDeleted(db, ctx, locked, copy.id, next)) ? copy.number : undefined;
}

/** The project of a deleted item the caller may restore, read before the restore queues. */
async function projectOfDeletedItem(ctx: RequestContext, id: string): Promise<string | null> {
    return runInPmReadContext(ctx, async (db) => (await WorkItemRepository.findDeletedForRestore(db, ctx, await visibleProjects(ctx, db), id))?.projectId ?? null);
}

/**
 * Restore every row deleted together with this item. Refused while the
 * project is deleted (restore the project), while it is archived, and while
 * a parent of the group is deleted under another deletion (restore the
 * parent first). A restored row whose kept key a placement minted again
 * while it was deleted gets a new one between its old neighbours, under the
 * project's sequence row, so the restore waits its turn in the project's
 * queue and takes the sequence row before the item rows.
 */
export async function restoreWorkItem(ctx: RequestContext, id: string) {
    await assertCanDeleteWorkItems(ctx, id);
    const projectId = await projectOfDeletedItem(ctx, id);
    const restore = () =>
        runInPmContext(ctx, async (db) => {
            const v = await visibleProjects(ctx, db);
            const item = await WorkItemRepository.findDeletedForRestore(db, ctx, v, id);
            if (!item || !item.deletionId) throw notFound('Deleted work item not found');
            if (item.project.deletedAt) throw new ConflictError('The project is deleted; restore the project first.', { reason: 'PROJECT_DELETED' });
            assertProjectWritable(item.project);
            // The project's sequence row first (the order across kinds), then the
            // whole deletion group in id order, then read again under the lock.
            await ProjectRepository.lockSequences(db, ctx, [item.projectId]);
            const locked = await WorkItemRepository.lockForWrite(db, ctx, (await WorkItemRepository.idsOfDeletion(db, ctx, item.deletionId)).map((r) => r.id));
            const group = await WorkItemRepository.idsOfDeletion(db, ctx, item.deletionId);
            const inGroup = new Set(group.map((r) => r.id));
            const outsideParents = [...new Set(group.map((r) => r.parentId).filter((p): p is string => !!p && !inGroup.has(p)))];
            if ((await WorkItemRepository.deletedOutside(db, ctx, outsideParents, item.deletionId)).length > 0) {
                throw new ConflictError('A parent of this work item is deleted; restore the parent first.', { reason: 'PARENT_DELETED' });
            }
            const placed = group.filter((r) => r.projectId === item.projectId);
            const rekeyed = await rekeyRestoredRows(db, ctx, item.projectId, placed, lockedSubset(locked, placed.map((r) => r.id)));
            const count = await WorkItemRepository.restoreDeletion(db, ctx, item.deletionId, lockedSubset(locked, [...inGroup]));
            // 8.4d: whoever lost the project while the items were deleted is still named on them.
            await takeOutsidersOffItems(db, ctx, item.projectId, lockedSubset(locked, placed.map((r) => r.id)));
            syncCalendars(db, ctx, { workItemIds: [...inGroup] });
            await logEvent(db, ctx, {
                action: 'WORK_ITEM_RESTORED',
                entityType: 'WorkItem',
                entityId: id,
                details: `Restored work item ${keyOf(item)}`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'restored' },
                metadata: { deletionId: item.deletionId, restoredCount: count, sortKeysReplaced: rekeyed },
            });
            recordWorkItemEvent(db, ctx, 'WORK_ITEM_RESTORED', item, { deletionId: item.deletionId }, `${id}:restored:${item.deletionId}`);
            return { restored: true, count };
        });
    return projectId ? inProjectSequenceQueue(ctx.tenantId, projectId, restore) : restore();
}

// ─── Sub-items ────────────────────────────────────────────────────────────

/** One page of an item's live sub-items, in manual order. */
export async function listSubItems(ctx: RequestContext, id: string, page: { limit?: number; cursor?: string } = {}) {
    await assertCanReadWorkItems(ctx, id);
    const limit = clampLimit(page.limit);
    const cursor = cursorOf(page.cursor, LIST_ORDERS.manual);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        if (!(await WorkItemRepository.findVisible(db, ctx, v, id))) throw notFound('Work item not found');
        const rows = await WorkItemRepository.listSubItems(db, ctx, v, id, { limit, cursor });
        const out = computeKeysetPage(rows, limit, LIST_ORDERS.manual);
        return { items: await withDelegates(db, ctx, out.items), pageInfo: out.pageInfo };
    });
}
