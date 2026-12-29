/**
 * A work item type's default review steps and its Done check (Islestone
 * modules A13b and A13e; Islestone's `usecases/review-defaults.ts`, its ADR
 * 0009 sections 14 and 15 and owner decisions 149, 158, 159 and 160, same
 * licensor).
 *
 *   - **Defaults** belong to a type across the workspace, read under
 *     `pm_projects.view` and replaced as a whole under `pm_admin.manage`, as a
 *     type's built-in field rules. A default step names ACTIVE members who see
 *     the projects and the workspace's live recipient lists (a type spans
 *     projects, so never a project's list), and names somebody.
 *   - **Copying** (`copyTypeReviewDefaultsInTx`) is the one path from a type's
 *     defaults to an item: every create path calls it in the create's own
 *     transaction (`createWorkItemInTx`, `insertTemplateItemInTx`; the dialog
 *     and the API, template sub-items, starter items, an accepted request and
 *     a repeat's copies all go through those two;
 *     `tests/guards/pm-review-defaults-copy-paths.test.ts`). The copy is round
 *     1, PLANNED: nothing opens it, and a later change to the defaults changes
 *     no item. Who is copied is decided when the item is made: its assignee is
 *     dropped, and so is a member who may not review it now, and an archived
 *     list. A list is copied as a list: its people are asked when the step
 *     opens. A step left naming nobody is kept, so the item still shows the review its type asks
 *     for and cannot be sent until somebody is named (`NO_REVIEWERS`). What was
 *     dropped is named in the create's audit entry, never silently.
 *   - **The Done check** (`assertReviewAllowsDone`, `assertReviewAllowsDoneInState`)
 *     runs in every state path into DONE before it writes
 *     (`tests/guards/pm-review-done-paths.test.ts`). A move into DONE of an
 *     item whose type requires review is refused, 409 `REVIEW_INCOMPLETE`,
 *     while the newest round with steps is not COMPLETED (`reviewHoldsDone`).
 *     Cancelling is never held, nor is a move between two Done states. A create
 *     into a Done state copies defaults it could not finish, so it is refused
 *     the same way. The check binds every caller alike (a person, an admin, a
 *     job): no path overrides it.
 */
import type { WorkflowStateCategory } from '@prisma/client';

import { REVIEW_LIMITS, reviewHoldsDone, type DoneCheckRound, type ReviewHold } from '@/app-layer/domain/pm/review-steps';
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { logEvent } from '@/app-layer/events/audit';
import { seesProject, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanManageWorkConfig, assertCanReadWorkConfig } from '@/app-layer/policies/pm/work-config';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { RecipientListRepository } from '@/app-layer/repositories/pm/RecipientListRepository';
import { ReviewRepository } from '@/app-layer/repositories/pm/ReviewRepository';
import { TypeReviewStepRepository, type NewDefaultStep, type TypeReviewStepRow } from '@/app-layer/repositories/pm/TypeReviewStepRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { WorkItemTypeRepository } from '@/app-layer/repositories/pm/WorkItemTypeRepository';
import type { WorkItemReviewStepInput } from '@/app-layer/schemas/pm/review.schemas';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import type { TypeReviewStepsData } from '@/lib/pm/work-items/types';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { refuseForSeat } from './person-refusal';
import { eligibleReviewers } from './work-item-review-engine';

// ─── A type's defaults ─────────────────────────────────────────────────────

/** The answer of the read and of the write: the client's shape, so the two never differ. */
export type TypeReviewSteps = TypeReviewStepsData;

function toDto(typeId: string, reviewRequiredForDone: boolean, rows: readonly TypeReviewStepRow[]): TypeReviewSteps {
    return {
        typeId,
        reviewRequiredForDone,
        steps: rows.map((s) => ({
            id: s.id,
            position: s.position,
            name: s.name,
            mode: s.mode,
            dueInWorkingDays: s.dueInWorkingDays,
            memberIds: s.reviewers.flatMap((r) => (r.userId ? [r.userId] : [])),
            recipientListIds: s.reviewers.flatMap((r) => (r.recipientListId ? [r.recipientListId] : [])),
            lists: s.reviewers.flatMap((r) => (r.list ? [{ id: r.list.id, name: r.list.name, archived: r.list.archivedAt !== null }] : [])),
        })),
    };
}

async function loadType(db: PrismaTx, ctx: RequestContext, typeId: string) {
    const type = await WorkItemTypeRepository.getById(db, ctx, typeId);
    if (!type) throw notFound('Work item type not found');
    return type;
}

const read = async (db: PrismaTx, ctx: RequestContext, typeId: string): Promise<TypeReviewSteps> => {
    const type = await loadType(db, ctx, typeId);
    return toDto(type.id, type.reviewRequiredForDone, await TypeReviewStepRepository.list(db, ctx, type.id));
};

/** A type's default review steps and whether its review must finish before Done (`pm_projects.view`). */
export async function getTypeReviewSteps(ctx: RequestContext, typeId: string): Promise<TypeReviewSteps> {
    await assertCanReadWorkConfig(ctx);
    return runInPmReadContext(ctx, (db) => read(db, ctx, typeId));
}

/**
 * Check and clean the defaults an admin sends: names, active members whose role in the module sees the projects, and
 * the workspace's live lists. A reviewer named `before` stays, also one who may not be chosen any more (8.1d): every
 * save sends all the steps, and an item asks each reviewer again as its review opens.
 */
async function cleanDefaultSteps(db: PrismaTx, ctx: RequestContext, input: readonly WorkItemReviewStepInput[], before: ReadonlySet<string>): Promise<NewDefaultStep[]> {
    const memberIds = [...new Set(input.flatMap((s) => s.memberIds))];
    // FOR KEY SHARE: a removal in flight is waited for and refused as naming a
    // non-member, never met by the reviewer rows' foreign key.
    const staying = await PmMemberRepository.lockMembers(db, ctx, memberIds.filter((id) => before.has(id)));
    const added = memberIds.filter((id) => !staying.has(id));
    const active = await PmMemberRepository.lockActiveUserIds(db, ctx, null, added);
    const inactive = added.filter((id) => !active.has(id));
    if (inactive.length > 0) {
        await refuseForSeat(db, ctx, inactive, { reason: 'REVIEWER_NOT_ELIGIBLE', userIds: inactive });
        throw badRequest('A default reviewer must be an active member who can see projects.', { reason: 'REVIEWER_NOT_ELIGIBLE', userIds: inactive });
    }
    const listIds = [...new Set(input.flatMap((s) => s.recipientListIds))];
    const lists = await RecipientListRepository.byIds(db, ctx, listIds);
    const unusable = listIds.find((id) => {
        const list = lists.get(id);
        return !list || list.archivedAt !== null || list.projectId !== null;
    });
    if (unusable !== undefined) {
        throw badRequest("A type's default steps name the workspace's live recipient lists only: a type spans every project.", {
            reason: 'RECIPIENT_LIST_NOT_USABLE',
            recipientListId: unusable,
        });
    }
    return input.map((s, i) => {
        const name = sanitizePlainText(s.name).trim();
        if (!name || name.length > REVIEW_LIMITS.stepNameMax) {
            throw badRequest(`A review step needs a name of 1 to ${REVIEW_LIMITS.stepNameMax} characters.`, { reason: 'STEP_NAME_INVALID', index: i });
        }
        const members = [...new Set(s.memberIds)];
        const recipientListIds = [...new Set(s.recipientListIds)];
        if (members.length === 0 && recipientListIds.length === 0) {
            throw badRequest(`The step "${name}" names nobody: name a member or a recipient list.`, { reason: 'STEP_HAS_NO_REVIEWERS', index: i });
        }
        return { name, mode: s.mode, dueInWorkingDays: s.dueInWorkingDays, memberIds: members, recipientListIds };
    });
}

/**
 * Replace a type's default review steps and its Done check
 * (`pm_admin.manage`). No item changes: items already made keep what they
 * copied. Audited `WORK_ITEM_TYPE_REVIEW_STEPS_SET` with ids and counts, never
 * a step's name.
 */
export async function setTypeReviewSteps(
    ctx: RequestContext,
    typeId: string,
    input: { reviewRequiredForDone: boolean; steps: readonly WorkItemReviewStepInput[] },
): Promise<TypeReviewSteps> {
    await assertCanManageWorkConfig(ctx);
    if (input.steps.length > REVIEW_LIMITS.maxSteps) {
        throw badRequest(`A type has at most ${REVIEW_LIMITS.maxSteps} default review steps.`, { reason: 'TOO_MANY_STEPS' });
    }
    return runInPmContext(ctx, async (db) => {
        await TypeReviewStepRepository.lockType(db, ctx, typeId);
        const type = await loadType(db, ctx, typeId);
        const before = await TypeReviewStepRepository.list(db, ctx, type.id);
        const steps = await cleanDefaultSteps(db, ctx, input.steps, new Set(before.flatMap((s) => s.reviewers.flatMap((r) => (r.userId ? [r.userId] : [])))));
        const switched = type.reviewRequiredForDone !== input.reviewRequiredForDone;
        await TypeReviewStepRepository.replace(db, ctx, type.id, steps);
        if (switched) await TypeReviewStepRepository.setRequiredForDone(db, ctx, type.id, input.reviewRequiredForDone);
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_TYPE_REVIEW_STEPS_SET',
            entityType: 'WorkItemType',
            entityId: type.id,
            details: `Set the default review steps of the type ${type.name}`,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'WorkItemTypeReviewStep',
                operation: 'updated',
                changedFields: ['reviewSteps', ...(switched ? ['reviewRequiredForDone'] : [])],
            },
            metadata: {
                stepCountBefore: before.length,
                stepCount: steps.length,
                memberIds: [...new Set(steps.flatMap((s) => s.memberIds))],
                recipientListIds: [...new Set(steps.flatMap((s) => s.recipientListIds))],
                reviewRequiredForDone: input.reviewRequiredForDone,
            },
        });
        return read(db, ctx, type.id);
    });
}

// ─── The Done check ────────────────────────────────────────────────────────

/** The refusal of a move into Done that the review holds, one sentence a case so each has its translation. */
function heldError(key: string, workItemId: string, hold: ReviewHold, extra: Record<string, unknown> = {}): ConflictError {
    const details = { reason: 'REVIEW_INCOMPLETE', workItemId, roundNumber: hold.roundNumber, roundStatus: hold.status, ...extra };
    const n = hold.roundNumber;
    switch (hold.status) {
        case 'OPEN':
            return new ConflictError(`${key} cannot move to Done: round ${n} of its review is open at the step "${hold.openStepName ?? ''}". Cancelling is always allowed.`, details);
        case 'PLANNED':
            return new ConflictError(`${key} cannot move to Done: round ${n} of its review has not been sent. Cancelling is always allowed.`, details);
        case 'RETURNED':
            return new ConflictError(`${key} cannot move to Done: round ${n} of its review was returned. Send the next round and finish it. Cancelling is always allowed.`, details);
        case 'WITHDRAWN':
            return new ConflictError(`${key} cannot move to Done: round ${n} of its review was withdrawn. Send a new round and finish it. Cancelling is always allowed.`, details);
    }
}

/** What holds each of these items from Done, read under their row locks. */
async function holdsOf(db: PrismaTx, ctx: RequestContext, workItemIds: readonly string[]): Promise<Map<string, ReviewHold>> {
    await WorkItemRepository.lockForWrite(db, ctx, [...workItemIds]);
    const byItem = new Map<string, DoneCheckRound[]>();
    for (const r of await ReviewRepository.doneCheckRounds(db, ctx, workItemIds)) {
        byItem.set(r.workItemId, [...(byItem.get(r.workItemId) ?? []), r]);
    }
    const out = new Map<string, ReviewHold>();
    for (const [id, rounds] of byItem) {
        const hold = reviewHoldsDone(rounds);
        if (hold) out.set(id, hold);
    }
    return out;
}

/** One state move a path is about to write. */
export interface DoneCheckMove {
    item: { id: string; typeId: string; number: number; project: { keyPrefix: string } };
    fromCategory: WorkflowStateCategory;
    toCategory: WorkflowStateCategory;
}

/**
 * Refuse a move into DONE that an item's review holds: every state path calls
 * it before it writes (single, bulk, the board move, the answer). One refusal
 * refuses the batch, naming its item; the details list every held item. Takes
 * the items' row locks, as every review write does.
 */
export async function assertReviewAllowsDone(db: PrismaTx, ctx: RequestContext, moves: readonly DoneCheckMove[]): Promise<void> {
    const intoDone = moves.filter((m) => m.toCategory === 'DONE' && m.fromCategory !== 'DONE');
    if (intoDone.length === 0) return;
    const requiring = await TypeReviewStepRepository.requiringReview(db, ctx, intoDone.map((m) => m.item.typeId));
    const candidates = intoDone.filter((m) => requiring.has(m.item.typeId));
    if (candidates.length === 0) return;
    const holds = await holdsOf(db, ctx, candidates.map((m) => m.item.id));
    const held = candidates.filter((m) => holds.has(m.item.id));
    const first = held[0];
    if (!first) return;
    const key = formatKey(first.item.project.keyPrefix, first.item.number);
    throw heldError(key, first.item.id, holds.get(first.item.id)!, held.length > 1 ? { heldCount: held.length, workItemIds: held.map((m) => m.item.id) } : {});
}

/**
 * A state's delete that moves its items into a Done state: refused while any
 * of them, deleted ones included (a restore would bring one back into the
 * target), is held by its review. The admin names another target, or finishes
 * the reviews first. Items of a project they do not see hold it too, and are
 * counted and not named (8.4b).
 */
export async function assertReviewAllowsDoneInState(
    db: PrismaTx,
    ctx: RequestContext,
    from: { id: string; category: WorkflowStateCategory },
    to: { category: WorkflowStateCategory },
): Promise<void> {
    if (to.category !== 'DONE' || from.category === 'DONE') return;
    const items = await ReviewRepository.itemsInStateRequiringReview(db, ctx, from.id);
    if (items.length === 0) return;
    const holds = await holdsOf(db, ctx, items.map((i) => i.id));
    const held = items.filter((i) => holds.has(i.id));
    if (held.length === 0) return;
    const v = await visibleProjects(ctx, db);
    const shown = held.filter((i) => seesProject(v, i.projectId));
    const keys = shown.slice(0, 5).map((i) => formatKey(i.project.keyPrefix, i.number));
    const named = `${keys.join(', ')}${held.length > keys.length ? ', …' : ''}`;
    const details = { reason: 'REVIEW_INCOMPLETE', itemCount: held.length, workItemIds: shown.slice(0, 50).map((i) => i.id) };
    if (shown.length === 0) {
        throw new ConflictError('Work items in this state, of projects you do not see, cannot move to Done until their reviews are complete. Move the items to another state.', details);
    }
    if (held.length === 1) {
        throw new ConflictError(`A work item in this state cannot move to Done until its review is complete (${named}). Move the items to another state.`, details);
    }
    throw new ConflictError(`${held.length} work items in this state cannot move to Done until their reviews are complete (${named}). Move the items to another state.`, details);
}

// ─── Copying onto a new item ───────────────────────────────────────────────

/** What a copy did, for the create's audit entry. */
export interface CopiedReviewDefaults {
    roundId: string;
    stepCount: number;
    /** Members not copied, and why: the assignee, or not able to review the item now. */
    dropped: Array<{ userId: string; reason: 'BECAME_ASSIGNEE' | 'NOT_ELIGIBLE' }>;
    /** Archived lists not copied. */
    droppedListIds: string[];
}

/**
 * Copy the type's default review steps onto a new item as its round 1,
 * PLANNED, in the create's transaction; null when the type has none. Called by
 * every create path once the item's row exists. A create into a Done state of
 * a type whose review must finish first is refused here, 409
 * `REVIEW_INCOMPLETE`: the round it copies has not been sent.
 */
export async function copyTypeReviewDefaultsInTx(
    db: PrismaTx,
    ctx: RequestContext,
    item: { id: string; typeId: string; projectId: string; assigneeId: string | null; stateCategory: WorkflowStateCategory; key: string },
): Promise<CopiedReviewDefaults | null> {
    const defaults = await TypeReviewStepRepository.list(db, ctx, item.typeId);
    if (defaults.length === 0) return null;
    if (item.stateCategory === 'DONE' && (await TypeReviewStepRepository.requiringReview(db, ctx, [item.typeId])).has(item.typeId)) {
        throw heldError(item.key, item.id, { roundNumber: 1, status: 'PLANNED', openStepName: null }, { atCreate: true });
    }
    const named = defaults.flatMap((s) => s.reviewers.flatMap((r) => (r.userId ? [r.userId] : [])));
    const eligible = await eligibleReviewers(db, ctx, item, { memberIds: named, listIds: [] });
    // Who only lacks a seat stays named (8.1d): the item asks each reviewer again as its review opens.
    const unseated = await PmMemberRepository.lockLackingOnlyASeat(db, ctx, eligible.dropped.flatMap((d) => (d.reason === 'NOT_ELIGIBLE' ? [d.userId] : [])));
    const allowed = new Set([...eligible.userIds, ...unseated]);
    const lists = defaults.flatMap((s) => s.reviewers.flatMap((r) => (r.list ? [r.list] : [])));
    // Only the workspace's live lists: the defaults' own rule, asked again now.
    const liveLists = new Set(lists.filter((l) => l.archivedAt === null && l.projectId === null).map((l) => l.id));
    const round = await ReviewRepository.createRound(db, ctx, item.id, (await ReviewRepository.lastRoundNumber(db, ctx, item.id)) + 1);
    await ReviewRepository.createSteps(
        db,
        ctx,
        { id: round.id, workItemId: item.id },
        defaults.map((s, i) => ({
            position: i + 1,
            name: s.name,
            mode: s.mode,
            dueInWorkingDays: s.dueInWorkingDays,
            memberIds: s.reviewers.flatMap((r) => (r.userId && allowed.has(r.userId) ? [r.userId] : [])),
            recipientListIds: s.reviewers.flatMap((r) => (r.recipientListId && liveLists.has(r.recipientListId) ? [r.recipientListId] : [])),
        })),
    );
    const droppedListIds = [...new Set(lists.map((l) => l.id).filter((id) => !liveLists.has(id)))];
    return { roundId: round.id, stepCount: defaults.length, dropped: eligible.dropped.filter((d) => !unseated.has(d.userId)), droppedListIds };
}

/** The create's audit metadata for a copy: counts and ids, never a name. */
export function copiedReviewDefaultsMetadata(copied: CopiedReviewDefaults | null): Record<string, unknown> {
    if (!copied) return {};
    return {
        reviewStepsFromType: copied.stepCount,
        ...(copied.dropped.length ? { reviewDefaultsDropped: copied.dropped } : {}),
        ...(copied.droppedListIds.length ? { reviewDefaultListsDropped: copied.droppedListIds } : {}),
    };
}
