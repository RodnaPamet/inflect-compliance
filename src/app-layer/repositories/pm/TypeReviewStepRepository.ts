/**
 * A work item type's default review steps and its Done check (Islestone
 * module A13b; Islestone's `TypeReviewStepRepository.ts`, its ADR 0009 and
 * owner decisions 149 and 159, same licensor). Every query filters by
 * `tenantId` (RLS also scopes it). A type's defaults are replaced as a whole.
 * A default reviewer names exactly one of a member or a workspace list (A13e;
 * the CHECK `WorkItemTypeReviewStepReviewer_one_target`).
 */
import type { Prisma, ReviewStepMode } from '@prisma/client';

import { REVIEW_LIMITS } from '@/app-layer/domain/pm/review-steps';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

type Ctx = Pick<RequestContext, 'tenantId' | 'userId'>;

const defaultStepSelect = {
    id: true,
    position: true,
    name: true,
    mode: true,
    dueInWorkingDays: true,
    reviewers: {
        select: { userId: true, recipientListId: true, list: { select: { id: true, name: true, projectId: true, archivedAt: true } } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: (REVIEW_LIMITS.maxMembersPerStep + REVIEW_LIMITS.maxListsPerStep) * 2,
    },
} satisfies Prisma.WorkItemTypeReviewStepSelect;

export type TypeReviewStepRow = Prisma.WorkItemTypeReviewStepGetPayload<{ select: typeof defaultStepSelect }>;

export interface NewDefaultStep {
    name: string;
    mode: ReviewStepMode;
    dueInWorkingDays: number;
    memberIds: readonly string[];
    recipientListIds: readonly string[];
}

export class TypeReviewStepRepository {
    /**
     * Lock the type's row: two replacements of its defaults take turns (the
     * positions are unique per type, so an interleaved pair would collide).
     */
    static async lockType(db: PrismaTx, ctx: Ctx, typeId: string): Promise<void> {
        await db.$queryRaw`SELECT "id" FROM pm."WorkItemType" WHERE "id" = ${typeId} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
    }

    /** A type's default steps, in order, with whom each names. */
    static async list(db: PrismaTx, ctx: Ctx, typeId: string): Promise<TypeReviewStepRow[]> {
        return db.workItemTypeReviewStep.findMany({
            where: { tenantId: ctx.tenantId, typeId },
            orderBy: { position: 'asc' },
            take: REVIEW_LIMITS.maxSteps * 2,
            select: defaultStepSelect,
        });
    }

    /** Replace a type's default steps as a whole (the caller holds `lockType`). */
    static async replace(db: PrismaTx, ctx: Ctx, typeId: string, steps: readonly NewDefaultStep[]): Promise<void> {
        await db.workItemTypeReviewStep.deleteMany({ where: { tenantId: ctx.tenantId, typeId } });
        for (const [i, s] of steps.entries()) {
            // guardrail-allow: n+1 — at most REVIEW_LIMITS.maxSteps steps, each a create that needs its own id.
            const step = await db.workItemTypeReviewStep.create({
                data: { tenantId: ctx.tenantId, typeId, position: i + 1, name: s.name, mode: s.mode, dueInWorkingDays: s.dueInWorkingDays },
                select: { id: true },
            });
            await db.workItemTypeReviewStepReviewer.createMany({
                data: [
                    ...s.memberIds.map((userId) => ({ tenantId: ctx.tenantId, stepId: step.id, userId, recipientListId: null })),
                    ...s.recipientListIds.map((recipientListId) => ({ tenantId: ctx.tenantId, stepId: step.id, userId: null, recipientListId })),
                ],
            });
        }
    }

    static async setRequiredForDone(db: PrismaTx, ctx: Ctx, typeId: string, value: boolean): Promise<void> {
        await db.workItemType.updateMany({ where: { id: typeId, tenantId: ctx.tenantId }, data: { reviewRequiredForDone: value } });
    }

    /** Of these types, the ones whose review must finish before Done. */
    static async requiringReview(db: PrismaTx, ctx: Ctx, typeIds: readonly string[]): Promise<Set<string>> {
        const ids = [...new Set(typeIds)];
        if (ids.length === 0) return new Set();
        const rows = await db.workItemType.findMany({
            where: { tenantId: ctx.tenantId, id: { in: ids }, reviewRequiredForDone: true },
            take: ids.length,
            select: { id: true },
        });
        return new Set(rows.map((r) => r.id));
    }
}
