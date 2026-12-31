/**
 * A work item's review rounds, their steps, the lists they name and their
 * reviewers (Islestone modules A13a and A13e; Islestone's
 * `ReviewRepository.ts`, its ADR 0009, same licensor).
 * Every query filters by `tenantId` (RLS also scopes it); the caller has
 * already passed the item's gate (`loadWritableItem` / `loadVisibleItem`),
 * which carries `deletedAt` and project visibility, and a writer holds the
 * item's row (`WorkItemRepository.lockForWrite`), so two responses, a
 * response and a skip, a response and a step edit, or a send and a waiting-on
 * write queue on it.
 *
 * What the database holds besides (migration `20261230100000_pm_reviews`):
 * one live round per item, one open step per round, and the triggers that
 * keep an ended round, an ended step and their responses from being
 * rewritten. A write here that the triggers refuse is a bug in the caller,
 * never a path to work around.
 *
 * Only `recordResponse` writes a reviewer's `outcome`, and only the respond
 * usecase calls it (`tests/guards/pm-review-response-seam.test.ts`).
 */
import { Prisma, type ReviewOutcome, type ReviewRoundStatus, type ReviewStepMode } from '@prisma/client';

import type { ReviewSpan } from '@/app-layer/domain/pm/analytics/waiting';
import { REVIEW_LIMITS } from '@/app-layer/domain/pm/review-steps';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { recordNotice, rowNotices, type RowResolver } from '@/lib/pm/live/collector';
import type { ChangeNotice } from '@/lib/pm/live/notice-schema';
import { RECIPIENT_LIST_MEMBERS_MAX } from '@/lib/pm/recipient-lists/types';

import { itemPartNotices } from './work-item-notices';

type Ctx = Pick<RequestContext, 'tenantId' | 'userId'>;

type Raw = { $queryRaw: (q: TemplateStringsArray, ...v: unknown[]) => Promise<unknown> };

type ReviewTable = 'round' | 'step' | 'reviewer';

/**
 * The items some review rows belong to, as their `review` part notices: one
 * statement over the three tables before the commit. A key is
 * `<table>:<id>`. Here, so the reviewer table stays this file's.
 */
const resolveReviewRows: RowResolver = async (db, tenantId, keys) => {
    const of = (table: ReviewTable) => keys.filter((k) => k.startsWith(`${table}:`)).map((k) => k.slice(table.length + 1));
    const rows = (await (db as unknown as Raw).$queryRaw`
        SELECT w."id", w."projectId" FROM pm."WorkItem" w
         WHERE w."tenantId" = ${tenantId} AND w."id" IN (
               SELECT "workItemId" FROM pm."WorkItemReviewRound" WHERE "tenantId" = ${tenantId} AND "id" = ANY(${of('round')}::text[])
               UNION SELECT "workItemId" FROM pm."WorkItemReviewStep" WHERE "tenantId" = ${tenantId} AND "id" = ANY(${of('step')}::text[])
               UNION SELECT "workItemId" FROM pm."WorkItemReviewer" WHERE "tenantId" = ${tenantId} AND "id" = ANY(${of('reviewer')}::text[]))`) as Array<{ id: string; projectId: string }>;
    return rows.map((r): ChangeNotice => ({ kind: 'workItemPart', id: r.id, projectId: r.projectId, part: 'review' }));
};

/** The `review` part notices of the items some review rows belong to (resolved before the commit). */
function reviewNotices(table: ReviewTable, ids: readonly string[]) {
    return rowNotices(resolveReviewRows, ids.map((id) => `${table}:${id}`));
}

/** Rounds shown for one item: far beyond a real item's history. */
export const REVIEW_ROUNDS_TAKE = 50;
/** A person's pending rows across the workspace (member removal). */
export const REVIEWER_PENDING_TAKE = 2_000;
/**
 * Rows of one step: every person its lists can bring, and far more members
 * than one may name. A step is decided from these rows, so the bound is above
 * what a step can hold, never a page of it.
 */
export const STEP_REVIEWERS_TAKE = REVIEW_LIMITS.maxListsPerStep * RECIPIENT_LIST_MEMBERS_MAX + 500;

const reviewerSelect = {
    id: true,
    stepId: true,
    roundId: true,
    workItemId: true,
    userId: true,
    viaRecipientListId: true,
    outcome: true,
    respondedAt: true,
    responseText: true,
    itemVersionAt: true,
    withdrawnAt: true,
    withdrawnReason: true,
    createdAt: true,
} satisfies Prisma.WorkItemReviewerSelect;

const stepSelect = {
    id: true,
    roundId: true,
    workItemId: true,
    position: true,
    name: true,
    mode: true,
    dueInWorkingDays: true,
    status: true,
    openedAt: true,
    dueOn: true,
    endedAt: true,
    skippedByUserId: true,
    skipReason: true,
    lists: {
        select: { recipientListId: true, list: { select: { name: true, archivedAt: true } } },
        orderBy: [{ createdAt: 'asc' }, { recipientListId: 'asc' }],
        take: REVIEW_LIMITS.maxListsPerStep * 2,
    },
    reviewers: { select: reviewerSelect, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: STEP_REVIEWERS_TAKE },
} satisfies Prisma.WorkItemReviewStepSelect;

const roundSelect = {
    id: true,
    workItemId: true,
    number: true,
    status: true,
    startedByUserId: true,
    startedAt: true,
    endedAt: true,
    endedByUserId: true,
    endReason: true,
    version: true,
    createdById: true,
    createdAt: true,
    steps: { select: stepSelect, orderBy: { position: 'asc' }, take: REVIEW_LIMITS.maxSteps * 2 },
} satisfies Prisma.WorkItemReviewRoundSelect;

export type ReviewRoundRow = Prisma.WorkItemReviewRoundGetPayload<{ select: typeof roundSelect }>;
export type ReviewStepRow = ReviewRoundRow['steps'][number];
export type ReviewerRow = ReviewStepRow['reviewers'][number];

/** One of an item's two newest rounds, as the lists show it (`reviewSummaryOf`). */
export interface ReviewGlanceRound {
    number: number;
    status: ReviewRoundStatus;
    /** The steps of a PLANNED round; 0 for every other, where nothing asks it. */
    stepCount: number;
    /** The newest round's OPEN step, while that round is open. */
    steps: ReadonlyArray<{ name: string; dueOn: Date | null; pendingCount: number }>;
}

/** A reviewer filter is resolved to at most this many items (A41d); past it, the list asks inside its own read. */
export const REVIEW_FILTER_ITEMS_MAX = 2_000;

export interface NewStep {
    position: number;
    name: string;
    mode: ReviewStepMode;
    dueInWorkingDays: number;
    memberIds: readonly string[];
    recipientListIds: readonly string[];
}

/** A round as a list shows it, before its step is folded in. `dueOn` is text where the row came as JSON. */
export interface GlanceRow {
    workItemId: string;
    number: number;
    status: ReviewRoundStatus;
    stepCount: number;
    stepName: string | null;
    dueOn: Date | string | null;
    pendingCount: number | null;
}

/** The statement of `ReviewRepository.glanceOf`, for a read that brings more of a page of items with it (`WorkItemBesideRepository`). */
export function glanceSql(t: string, workItemIds: readonly string[]): Prisma.Sql {
    return Prisma.sql`
            SELECT g."workItemId", g."number", g."status"::text AS "status",
                   CASE WHEN g."status" = 'PLANNED'
                        THEN (SELECT count(*)::int FROM "pm"."WorkItemReviewStep" p WHERE p."tenantId" = ${t} AND p."roundId" = g."id")
                        ELSE 0 END AS "stepCount",
                   o."name" AS "stepName", o."dueOn", o."pendingCount"
              FROM unnest(${[...new Set(workItemIds)]}::text[]) AS i("id")
              JOIN LATERAL (
                    SELECT r."id", r."workItemId", r."number", r."status", row_number() OVER (ORDER BY r."number" DESC) AS "nth"
                      FROM "pm"."WorkItemReviewRound" r
                     WHERE r."tenantId" = ${t} AND r."workItemId" = i."id"
                     ORDER BY r."number" DESC
                     LIMIT 2) g ON true
              LEFT JOIN LATERAL (
                    SELECT s."name", s."dueOn",
                           (SELECT count(*)::int
                              FROM (SELECT 1 FROM "pm"."WorkItemReviewer" v
                                     WHERE v."tenantId" = ${t} AND v."stepId" = s."id" AND v."outcome" IS NULL AND v."withdrawnAt" IS NULL
                                     LIMIT ${STEP_REVIEWERS_TAKE}) asked) AS "pendingCount"
                      FROM "pm"."WorkItemReviewStep" s
                     WHERE s."tenantId" = ${t} AND s."roundId" = g."id" AND s."status" = 'OPEN' AND g."status" = 'OPEN' AND g."nth" = 1
                     LIMIT 1) o ON true`;
}

export const glanceRound = (r: GlanceRow): ReviewGlanceRound => ({
    number: r.number,
    status: r.status,
    stepCount: r.stepCount,
    steps: r.stepName === null ? [] : [{ name: r.stepName, dueOn: r.dueOn === null ? null : new Date(r.dueOn), pendingCount: r.pendingCount ?? 0 }],
});

export class ReviewRepository {
    /**
     * The two newest rounds of each of a page's items, the newest first (A41d).
     * Each item's rounds are looked up in `WorkItemReviewRound_workItemId_idx`, a
     * hash index: a page an item. The ids are joined one by one, not asked by
     * `= ANY`, which the planner answers with a b-tree or the whole table. A step
     * is read only for a round that is open, a count of steps only for one that is
     * planned, and the reviewers only of that open step. The status is a literal,
     * so the open step is found by its own partial index (A41a). An item without a
     * round is absent.
     */
    static async glanceOf(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, workItemIds: readonly string[]): Promise<Map<string, ReviewGlanceRound[]>> {
        const byItem = new Map<string, ReviewGlanceRound[]>();
        if (workItemIds.length === 0) return byItem;
        const rows = await db.$queryRaw<GlanceRow[]>`${glanceSql(ctx.tenantId, workItemIds)} ORDER BY "workItemId", "number" DESC`;
        for (const row of rows) byItem.set(row.workItemId, [...(byItem.get(row.workItemId) ?? []), glanceRound(row)]);
        return byItem;
    }

    /**
     * The items whose open step still asks one of `userIds` (A41d), or `null`
     * when there are more than `REVIEW_FILTER_ITEMS_MAX`. Whether the caller may
     * see an item is the list's own question. Two indexes answer it alone
     * (`WorkItemReviewer_asked_idx`, the partial `WorkItemReviewStep_open`).
     */
    static async itemIdsAsking(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, userIds: readonly string[]): Promise<string[] | null> {
        if (userIds.length === 0) return [];
        const rows = await db.$queryRaw<Array<{ workItemId: string }>>`
            SELECT DISTINCT v."workItemId"
              FROM "pm"."WorkItemReviewer" v
              JOIN "pm"."WorkItemReviewStep" s ON s."tenantId" = ${ctx.tenantId} AND s."id" = v."stepId" AND s."status" = 'OPEN'
             WHERE v."tenantId" = ${ctx.tenantId} AND v."userId" = ANY(${[...userIds]}::text[]) AND v."outcome" IS NULL AND v."withdrawnAt" IS NULL
             LIMIT ${REVIEW_FILTER_ITEMS_MAX + 1}`;
        return rows.length > REVIEW_FILTER_ITEMS_MAX ? null : rows.map((r) => r.workItemId);
    }

    /** The item's PLANNED or OPEN round, with its steps, lists and reviewers. */
    static async liveRound(db: PrismaTx, ctx: Ctx, workItemId: string): Promise<ReviewRoundRow | null> {
        return db.workItemReviewRound.findFirst({
            where: { tenantId: ctx.tenantId, workItemId, status: { in: ['PLANNED', 'OPEN'] } },
            select: roundSelect,
        });
    }

    /** The item's rounds, newest first. */
    static async listRounds(db: PrismaTx, ctx: Ctx, workItemId: string): Promise<ReviewRoundRow[]> {
        return db.workItemReviewRound.findMany({
            where: { tenantId: ctx.tenantId, workItemId },
            orderBy: { number: 'desc' },
            take: REVIEW_ROUNDS_TAKE,
            select: roundSelect,
        });
    }

    /** Is this a step of one of the item's rounds (any round, ended ones included)? */
    static async stepOfItemExists(db: PrismaTx, ctx: Ctx, workItemId: string, stepId: string): Promise<boolean> {
        const row = await db.workItemReviewStep.findFirst({ where: { id: stepId, tenantId: ctx.tenantId, workItemId }, select: { id: true } });
        return row !== null;
    }

    /** Is a round of the item OPEN (the waiting-on refusal, Islestone's decision 153)? */
    static async hasOpenRound(db: PrismaTx, ctx: Ctx, workItemId: string): Promise<boolean> {
        const row = await db.workItemReviewRound.findFirst({
            where: { tenantId: ctx.tenantId, workItemId, status: 'OPEN' },
            select: { id: true },
        });
        return row !== null;
    }

    static async lastRoundNumber(db: PrismaTx, ctx: Ctx, workItemId: string): Promise<number> {
        const row = await db.workItemReviewRound.findFirst({
            where: { tenantId: ctx.tenantId, workItemId },
            orderBy: { number: 'desc' },
            select: { number: true },
        });
        return row?.number ?? 0;
    }

    /**
     * The rounds the Done check reads (A13b): every round of these items that
     * has at least one step, with its OPEN step's name. A planned round with
     * no steps left is no review, so it is not read.
     */
    static async doneCheckRounds(db: PrismaTx, ctx: Ctx, workItemIds: readonly string[]) {
        const ids = [...new Set(workItemIds)];
        if (ids.length === 0) return [];
        const rows = await db.workItemReviewRound.findMany({
            where: { tenantId: ctx.tenantId, workItemId: { in: ids }, steps: { some: {} } },
            orderBy: [{ workItemId: 'asc' }, { number: 'desc' }],
            take: ids.length * REVIEW_ROUNDS_TAKE,
            select: {
                workItemId: true,
                number: true,
                status: true,
                // Rows, not `_count`, as the list reads them (A41a).
                steps: { select: { status: true, name: true }, orderBy: { position: 'asc' }, take: REVIEW_LIMITS.maxSteps * 2 },
            },
        });
        return rows.map((r) => ({ workItemId: r.workItemId, number: r.number, status: r.status, stepCount: r.steps.length, openStepName: r.steps.find((s) => s.status === 'OPEN')?.name ?? null }));
    }

    /**
     * The items in one workflow state whose type requires review before Done
     * (a state's delete moves them all; A13b), deleted ones included: a
     * restore would bring one back into the target state.
     */
    static async itemsInStateRequiringReview(db: PrismaTx, ctx: Ctx, stateId: string) {
        return db.workItem.findMany({
            where: { tenantId: ctx.tenantId, stateId, type: { reviewRequiredForDone: true } },
            orderBy: { id: 'asc' },
            // A state's items whose type requires review: far above a real state's.
            take: 10_000,
            select: { id: true, number: true, projectId: true, project: { select: { keyPrefix: true } } },
        });
    }

    static async createRound(db: PrismaTx, ctx: Ctx, workItemId: string, number: number): Promise<{ id: string; number: number }> {
        const row = await db.workItemReviewRound.create({
            data: { tenantId: ctx.tenantId, workItemId, number, createdById: ctx.userId },
            select: { id: true, number: true },
        });
        recordNotice(db, ctx.tenantId, ...itemPartNotices('review', [workItemId]));
        return row;
    }

    /**
     * A write to a live round that increases its version; with
     * `expectedVersion`, only when it still has that version. Returns the
     * count (0: the round moved on, or ended).
     */
    static async updateRound(
        db: PrismaTx,
        ctx: Ctx,
        roundId: string,
        expectedVersion: number | undefined,
        data: Prisma.WorkItemReviewRoundUpdateManyMutationInput,
    ): Promise<number> {
        const result = await db.workItemReviewRound.updateMany({
            where: { id: roundId, tenantId: ctx.tenantId, status: { in: ['PLANNED', 'OPEN'] }, ...(expectedVersion !== undefined ? { version: expectedVersion } : {}) },
            data: { ...data, version: { increment: 1 } },
        });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...reviewNotices('round', [roundId]));
        return result.count;
    }

    /** End OPEN rounds (the item closed or was deleted): every one at once. */
    static async endRounds(db: PrismaTx, ctx: Ctx, roundIds: readonly string[], data: { status: 'WITHDRAWN'; endReason: string; endedAt: Date; endedByUserId: string | null }) {
        if (roundIds.length === 0) return 0;
        const result = await db.workItemReviewRound.updateMany({
            where: { id: { in: [...roundIds] }, tenantId: ctx.tenantId, status: 'OPEN' },
            data: { ...data, version: { increment: 1 } },
        });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...reviewNotices('round', roundIds));
        return result.count;
    }

    /** The OPEN rounds of some items (a state path into a closed category, a delete). */
    static async openRoundsOf(db: PrismaTx, ctx: Ctx, workItemIds: readonly string[]) {
        if (workItemIds.length === 0) return [];
        return db.workItemReviewRound.findMany({
            where: { tenantId: ctx.tenantId, workItemId: { in: [...workItemIds] }, status: 'OPEN' },
            take: workItemIds.length,
            select: { id: true, workItemId: true, number: true },
        });
    }

    /** The OPEN rounds of the items in one workflow state (a state's delete moves them). */
    static async openRoundsInState(db: PrismaTx, ctx: Ctx, stateId: string) {
        return db.workItemReviewRound.findMany({
            where: { tenantId: ctx.tenantId, status: 'OPEN', workItem: { stateId } },
            // An open round per item at most; far above a real state's open reviews.
            take: 10_000,
            select: { id: true, workItemId: true, number: true },
        });
    }

    /** Remove a round's PENDING steps (their lists and named reviewers go with them). */
    static async deletePendingSteps(db: PrismaTx, ctx: Ctx, roundId: string, stepIds: readonly string[]) {
        if (stepIds.length === 0) return 0;
        const result = await db.workItemReviewStep.deleteMany({
            where: { id: { in: [...stepIds] }, tenantId: ctx.tenantId, roundId, status: 'PENDING' },
        });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...reviewNotices('round', [roundId]));
        return result.count;
    }

    /** Add PENDING steps with their named members and lists. */
    static async createSteps(db: PrismaTx, ctx: Ctx, round: { id: string; workItemId: string }, steps: readonly NewStep[]) {
        if (steps.length > 0) recordNotice(db, ctx.tenantId, ...itemPartNotices('review', [round.workItemId]));
        for (const s of steps) {
            // at most REVIEW_LIMITS.maxSteps steps, each a create that needs its own id.
            const step = await db.workItemReviewStep.create({
                data: {
                    tenantId: ctx.tenantId,
                    roundId: round.id,
                    workItemId: round.workItemId,
                    position: s.position,
                    name: s.name,
                    mode: s.mode,
                    dueInWorkingDays: s.dueInWorkingDays,
                },
                select: { id: true },
            });
            if (s.recipientListIds.length > 0) {
                await db.workItemReviewStepList.createMany({
                    data: s.recipientListIds.map((recipientListId) => ({ tenantId: ctx.tenantId, stepId: step.id, recipientListId })),
                });
            }
            if (s.memberIds.length > 0) {
                await db.workItemReviewer.createMany({
                    data: s.memberIds.map((userId) => ({
                        tenantId: ctx.tenantId,
                        stepId: step.id,
                        roundId: round.id,
                        workItemId: round.workItemId,
                        userId,
                        addedById: ctx.userId,
                    })),
                });
            }
        }
    }

    /** Add people to a PENDING or OPEN step: a list's when it opens, or one person added (`viaRecipientListId` null). */
    static async addReviewers(
        db: PrismaTx,
        ctx: Ctx,
        step: { id: string; roundId: string; workItemId: string },
        rows: ReadonlyArray<{ userId: string; viaRecipientListId: string | null }>,
    ) {
        if (rows.length === 0) return 0;
        const result = await db.workItemReviewer.createMany({
            data: rows.map((r) => ({
                tenantId: ctx.tenantId,
                stepId: step.id,
                roundId: step.roundId,
                workItemId: step.workItemId,
                userId: r.userId,
                viaRecipientListId: r.viaRecipientListId,
                addedById: ctx.userId,
            })),
            skipDuplicates: true,
        });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...itemPartNotices('review', [step.workItemId]));
        return result.count;
    }

    /** Withdraw reviewers still asked (no response, not withdrawn). */
    static async withdrawReviewers(db: PrismaTx, ctx: Ctx, ids: readonly string[], reason: string, now: Date) {
        if (ids.length === 0) return 0;
        const result = await db.workItemReviewer.updateMany({
            where: { id: { in: [...ids] }, tenantId: ctx.tenantId, outcome: null, withdrawnAt: null },
            data: { withdrawnAt: now, withdrawnReason: reason },
        });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...reviewNotices('reviewer', ids));
        return result.count;
    }

    /**
     * Withdraw every reviewer still asked in some rounds' PENDING and OPEN
     * steps (a round's withdrawal: the item closed or was deleted, or a person
     * withdrew it). Ended steps' rows are frozen and not touched.
     */
    static async withdrawPendingInRounds(db: PrismaTx, ctx: Ctx, roundIds: readonly string[], now: Date) {
        if (roundIds.length === 0) return 0;
        const result = await db.workItemReviewer.updateMany({
            where: {
                tenantId: ctx.tenantId,
                roundId: { in: [...roundIds] },
                outcome: null,
                withdrawnAt: null,
                step: { status: { in: ['PENDING', 'OPEN'] } },
            },
            data: { withdrawnAt: now, withdrawnReason: 'STEP_ENDED' },
        });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...reviewNotices('round', roundIds));
        return result.count;
    }

    /** End some rounds' PENDING and OPEN steps as WITHDRAWN. */
    static async withdrawLiveSteps(db: PrismaTx, ctx: Ctx, roundIds: readonly string[], now: Date) {
        if (roundIds.length === 0) return 0;
        const result = await db.workItemReviewStep.updateMany({
            where: { tenantId: ctx.tenantId, roundId: { in: [...roundIds] }, status: { in: ['PENDING', 'OPEN'] } },
            data: { status: 'WITHDRAWN', endedAt: now },
        });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...reviewNotices('round', roundIds));
        return result.count;
    }

    /** Open a PENDING step: its time and its stored due day. */
    static async openStep(db: PrismaTx, ctx: Ctx, stepId: string, now: Date, dueOn: Date) {
        const result = await db.workItemReviewStep.updateMany({
            where: { id: stepId, tenantId: ctx.tenantId, status: 'PENDING' },
            data: { status: 'OPEN', openedAt: now, dueOn },
        });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...reviewNotices('step', [stepId]));
        return result.count;
    }

    /** End a PENDING or OPEN step. */
    static async endStep(
        db: PrismaTx,
        ctx: Ctx,
        stepId: string,
        data: { status: 'COMPLETED' | 'RETURNED' | 'SKIPPED' | 'WITHDRAWN'; endedAt: Date; skippedByUserId?: string; skipReason?: string },
    ) {
        const result = await db.workItemReviewStep.updateMany({
            where: { id: stepId, tenantId: ctx.tenantId, status: { in: ['PENDING', 'OPEN'] } },
            data,
        });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...reviewNotices('step', [stepId]));
        return result.count;
    }

    /**
     * Record or change one reviewer's response: the claim on the row still
     * being what was read (`previous`: its outcome, `null` for a first
     * response) and still asked. The step being OPEN is held by the trigger.
     * Count 0: someone else's write got there first (409).
     */
    static async recordResponse(
        db: PrismaTx,
        ctx: Ctx,
        reviewerId: string,
        previous: ReviewOutcome | null,
        data: { outcome: ReviewOutcome; responseText: string | null; itemVersionAt: number; respondedAt: Date },
    ): Promise<number> {
        const result = await db.workItemReviewer.updateMany({
            where: { id: reviewerId, tenantId: ctx.tenantId, userId: ctx.userId, withdrawnAt: null, outcome: previous },
            data,
        });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...reviewNotices('reviewer', [reviewerId]));
        return result.count;
    }

    /**
     * Whose response the items `i` that meet `on` still wait for: the reviewers' arm of
     * what people hold in a project (`ProjectHoldingsRepository`, 8.4d), in the words of
     * {@link pendingRowsOf}. A piece of SQL, here so the reviewer table stays this file's.
     */
    static askedOnItems(on: Prisma.Sql): Prisma.Sql {
        return Prisma.sql`
    SELECT DISTINCT 'REVIEWER', r."userId", i."id"
      FROM "pm"."WorkItem" i
      JOIN "pm"."WorkItemReviewer" r ON r."workItemId" = i."id" AND r."tenantId" = i."tenantId" AND r."outcome" IS NULL AND r."withdrawnAt" IS NULL
      JOIN "pm"."WorkItemReviewStep" s ON s."id" = r."stepId" AND s."tenantId" = r."tenantId" AND s."status" IN ('PENDING', 'OPEN')
      JOIN "pm"."WorkItemReviewRound" o ON o."id" = r."roundId" AND o."tenantId" = r."tenantId" AND o."status" IN ('PLANNED', 'OPEN')
     WHERE ${on} AND i."deletedAt" IS NULL`;
    }

    /**
     * A person's rows still asked, in steps not yet ended of live rounds:
     * member removal (a person who left is withdrawn)
     * and an assignee change.
     */
    static async pendingRowsOf(db: PrismaTx, ctx: Ctx, userId: string | readonly string[], workItemIds?: readonly string[]) {
        return db.workItemReviewer.findMany({
            where: {
                tenantId: ctx.tenantId,
                userId: typeof userId === 'string' ? userId : { in: [...userId] },
                outcome: null,
                withdrawnAt: null,
                ...(workItemIds ? { workItemId: { in: [...workItemIds] } } : {}),
                step: { status: { in: ['PENDING', 'OPEN'] }, round: { status: { in: ['PLANNED', 'OPEN'] } } },
            },
            take: REVIEWER_PENDING_TAKE,
            select: { id: true, stepId: true, roundId: true, workItemId: true, step: { select: { status: true } } },
        });
    }

    /**
     * Time waiting's review spans (A22b; Islestone's decision 317): each reviewer
     * of a step that opened at or before `asOf`, from the opening (or their
     * being added, when later) to their latest response, their withdrawal or
     * the step's end (NULL while none of those), leaving out spans that ended
     * before `start`. The steps are found as open ones or ones that ended at
     * or after `start` (`WorkItemReviewStep_open`,
     * `WorkItemReviewStep_tenantId_endedAt_idx`); their reviewers by step.
     * Of the items `itemIds` names when given (a filter on current values);
     * the record decides which of the rest are in scope at each instant. At
     * most `take`; the caller reads one past its bound. Never a response's
     * text or outcome.
     */
    static async reviewSpans(db: PrismaTx, ctx: Ctx, window: { start: Date; asOf: Date; itemIds: readonly string[] | null; take: number }): Promise<ReviewSpan[]> {
        const t = ctx.tenantId;
        const at = (d: Date) => Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
        const begun = Prisma.sql`GREATEST(st."openedAt", rv."createdAt")`;
        const ended = Prisma.sql`LEAST(rv."respondedAt", rv."withdrawnAt", st."endedAt")`;
        const items = window.itemIds ? Prisma.sql`AND rv."workItemId" = ANY(${[...window.itemIds]}::text[])` : Prisma.empty;
        const rows = await db.$queryRaw<Array<{ workItemId: string; userId: string; start: Date; end: Date | null }>>(Prisma.sql`
            SELECT rv."workItemId", rv."userId", ${begun} AS "start", ${ended} AS "end"
              FROM "pm"."WorkItemReviewStep" st
              JOIN "pm"."WorkItemReviewer" rv ON rv."tenantId" = ${t} AND rv."stepId" = st."id"
             WHERE st."tenantId" = ${t} AND st."openedAt" IS NOT NULL AND st."openedAt" <= ${at(window.asOf)}
               AND (st."status" = 'OPEN' OR st."endedAt" >= ${at(window.start)})
               AND ${begun} <= ${at(window.asOf)}
               AND (${ended} IS NULL OR ${ended} >= ${at(window.start)})
               ${items}
             ORDER BY rv."workItemId", rv."userId", 3
             LIMIT ${window.take}`);
        return rows.map((r) => ({ workItemId: r.workItemId, userId: r.userId, start: r.start.getTime(), end: r.end ? r.end.getTime() : null }));
    }

    /**
     * The reviewers still asked in the workspace's open steps due by
     * `dueOnOrBefore`, on live items of live, unarchived projects, a page at a
     * time by row id: the morning's reminder reads them (A13c).
     */
    static async dueReviewCandidates(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, dueOnOrBefore: Date, afterId: string | null, take: number) {
        return db.workItemReviewer.findMany({
            where: {
                tenantId: ctx.tenantId,
                outcome: null,
                withdrawnAt: null,
                ...(afterId ? { id: { gt: afterId } } : {}),
                step: { status: 'OPEN', dueOn: { lte: dueOnOrBefore }, round: { status: 'OPEN' } },
                workItem: { deletedAt: null, project: { deletedAt: null, archivedAt: null } },
            },
            orderBy: { id: 'asc' },
            take,
            select: {
                id: true,
                userId: true,
                stepId: true,
                step: { select: { name: true, dueOn: true } },
                workItem: { select: { id: true, title: true, number: true, teamId: true, projectId: true, project: { select: { keyPrefix: true } } } },
            },
        });
    }
}

export type DueReviewRow = Awaited<ReturnType<typeof ReviewRepository.dueReviewCandidates>>[number];
