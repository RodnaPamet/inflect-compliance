/**
 * The PM module's initiatives (Islestone module A16; Islestone's
 * `InitiativeRepository.ts`, sub-phase 3.2, same licensor; its ADR 0002 §2
 * and §17). Every query names `tenantId` and raw SQL the `pm` schema. A
 * project's link to its initiative is `Project.initiativeId`, written by
 * `ProjectRepository.setInitiative`. No change notice names an initiative, as
 * none names a goal.
 */
import type { Health, PmInitiativeStatus, Prisma } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** The initiatives a list or picker reads at once. */
export const INITIATIVES_LIST_TAKE = 2_000;

export const initiativeSelect = {
    id: true,
    goalId: true,
    name: true,
    description: true,
    status: true,
    dueDate: true,
    leadUserId: true,
    health: true,
    healthSetAt: true,
    healthSetByUserId: true,
    version: true,
    archivedAt: true,
    deletedAt: true,
    deletionId: true,
    createdByUserId: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.InitiativeSelect;

export type InitiativeRow = Prisma.InitiativeGetPayload<{ select: typeof initiativeSelect }>;

export interface InitiativeListOptions {
    deleted?: boolean;
    includeArchived?: boolean;
    statuses?: readonly PmInitiativeStatus[];
    leadUserId?: string;
    health?: ReadonlyArray<Health | null>;
    goalId?: string;
}

export type InitiativePatch = Partial<{
    goalId: string | null;
    name: string;
    description: string | null;
    status: PmInitiativeStatus;
    dueDate: Date | null;
    leadUserId: string | null;
    archivedAt: Date | null;
    archivedByUserId: string | null;
    health: Health | null;
    healthSetAt: Date | null;
    healthSetByUserId: string | null;
}>;

export class InitiativeRepository {
    static async list(db: PrismaTx, ctx: Ctx, opts: InitiativeListOptions = {}): Promise<InitiativeRow[]> {
        const and: Prisma.InitiativeWhereInput[] = [];
        if (opts.health && opts.health.length > 0) {
            const values = opts.health.filter((h): h is Health => h !== null);
            const or: Prisma.InitiativeWhereInput[] = [];
            if (values.length) or.push({ health: { in: values } });
            if (values.length !== opts.health.length) or.push({ health: null });
            and.push({ OR: or });
        }
        return db.initiative.findMany({
            where: {
                tenantId: ctx.tenantId,
                deletedAt: opts.deleted ? { not: null } : null,
                ...(opts.deleted || opts.includeArchived ? {} : { archivedAt: null }),
                ...(opts.statuses && opts.statuses.length ? { status: { in: [...opts.statuses] } } : {}),
                ...(opts.leadUserId ? { leadUserId: opts.leadUserId } : {}),
                ...(opts.goalId ? { goalId: opts.goalId } : {}),
                ...(and.length ? { AND: and } : {}),
            },
            orderBy: [{ id: 'asc' }],
            take: INITIATIVES_LIST_TAKE,
            select: initiativeSelect,
        });
    }

    /** Live, unarchived initiatives as a picker or a filter names them (A16c): never a description. */
    static async listLinkable(db: PrismaTx, ctx: Ctx): Promise<Array<{ id: string; goalId: string | null; name: string }>> {
        return db.initiative.findMany({
            where: { tenantId: ctx.tenantId, deletedAt: null, archivedAt: null },
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
            take: INITIATIVES_LIST_TAKE,
            select: { id: true, goalId: true, name: true },
        });
    }

    static async getAny(db: PrismaTx, ctx: Ctx, id: string): Promise<InitiativeRow | null> {
        return db.initiative.findFirst({ where: { id, tenantId: ctx.tenantId }, select: initiativeSelect });
    }

    /** A live initiative's due date (its forecast, A23a); null when it is deleted or unknown. */
    static async liveDueDate(db: PrismaTx, ctx: Ctx, id: string): Promise<{ dueDate: Date | null } | null> {
        return db.initiative.findFirst({ where: { id, tenantId: ctx.tenantId, deletedAt: null }, select: { dueDate: true } });
    }

    /** Whether each named initiative exists and is live (the list's `initiativeId` filter, A16b). */
    static async liveness(db: PrismaTx, ctx: Ctx, ids: readonly string[]): Promise<Array<{ id: string; deletedAt: Date | null }>> {
        if (ids.length === 0) return [];
        return db.initiative.findMany({ where: { tenantId: ctx.tenantId, id: { in: [...ids] } }, take: INITIATIVES_LIST_TAKE, select: { id: true, deletedAt: true } });
    }

    /** Lock one initiative's row for a versioned write. */
    static async lock(db: PrismaTx, ctx: Ctx, id: string): Promise<boolean> {
        const rows = await db.$queryRaw<{ id: string }[]>`
            SELECT "id" FROM pm."Initiative" WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
        return rows.length === 1;
    }

    /** Read an initiative `FOR KEY SHARE`: a concurrent purge cannot delete it before the caller's link commits. */
    static async lockForKeyShare(db: PrismaTx, ctx: Ctx, id: string): Promise<{ id: string; name: string; archivedAt: Date | null; deletedAt: Date | null } | null> {
        const rows = await db.$queryRaw<Array<{ id: string; name: string; archivedAt: Date | null; deletedAt: Date | null }>>`
            SELECT "id", "name", "archivedAt", "deletedAt" FROM pm."Initiative"
             WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId}
             FOR KEY SHARE`;
        return rows[0] ?? null;
    }

    /** The live initiatives of the given goals (a goal delete's group). */
    static async liveIdsOfGoals(db: PrismaTx, ctx: Ctx, goalIds: readonly string[]): Promise<string[]> {
        if (goalIds.length === 0) return [];
        const rows = await db.initiative.findMany({
            where: { tenantId: ctx.tenantId, goalId: { in: [...goalIds] }, deletedAt: null },
            orderBy: { id: 'asc' },
            take: INITIATIVES_LIST_TAKE,
            select: { id: true },
        });
        return rows.map((r) => r.id);
    }

    /** The live initiatives (archived ones included) of the given goals, each with its goal (progress). */
    static async liveOfGoals(db: PrismaTx, ctx: Ctx, goalIds: readonly string[]): Promise<Array<{ id: string; goalId: string }>> {
        if (goalIds.length === 0) return [];
        const rows = await db.initiative.findMany({
            where: { tenantId: ctx.tenantId, goalId: { in: [...goalIds] }, deletedAt: null },
            orderBy: { id: 'asc' },
            take: INITIATIVES_LIST_TAKE,
            select: { id: true, goalId: true },
        });
        return rows.flatMap((r) => (r.goalId ? [{ id: r.id, goalId: r.goalId }] : []));
    }

    static async create(
        db: PrismaTx,
        ctx: Pick<RequestContext, 'tenantId' | 'userId'>,
        data: { goalId: string | null; name: string; description: string | null; status: PmInitiativeStatus; dueDate: Date | null; leadUserId: string | null },
    ): Promise<InitiativeRow> {
        return db.initiative.create({ data: { tenantId: ctx.tenantId, createdByUserId: ctx.userId, ...data }, select: initiativeSelect });
    }

    static async updateVersioned(db: PrismaTx, ctx: Ctx, id: string, expectedVersion: number | undefined, data: InitiativePatch): Promise<number> {
        const r = await db.initiative.updateMany({
            where: { id, tenantId: ctx.tenantId, deletedAt: null, ...(expectedVersion !== undefined ? { version: expectedVersion } : {}) },
            data: { ...data, version: { increment: 1 } },
        });
        return r.count;
    }

    static async softDeleteMany(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId' | 'userId'>, ids: readonly string[], deletionId: string, at: Date): Promise<number> {
        if (ids.length === 0) return 0;
        const r = await db.initiative.updateMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] }, deletedAt: null },
            data: { deletedAt: at, deletedByUserId: ctx.userId, deletionId, version: { increment: 1 } },
        });
        return r.count;
    }

    static async restoreGroup(db: PrismaTx, ctx: Ctx, deletionId: string): Promise<number> {
        const r = await db.initiative.updateMany({
            where: { tenantId: ctx.tenantId, deletionId, deletedAt: { not: null } },
            data: { deletedAt: null, deletedByUserId: null, deletionId: null, version: { increment: 1 } },
        });
        return r.count;
    }

    static async clearLead(db: PrismaTx, ctx: Ctx, userId: string): Promise<Array<{ id: string; name: string }>> {
        const rows = await db.initiative.findMany({
            where: { tenantId: ctx.tenantId, leadUserId: userId },
            orderBy: { id: 'asc' },
            take: INITIATIVES_LIST_TAKE,
            select: { id: true, name: true },
        });
        if (rows.length === 0) return [];
        await db.initiative.updateMany({
            where: { tenantId: ctx.tenantId, id: { in: rows.map((r) => r.id) }, leadUserId: userId },
            data: { leadUserId: null, version: { increment: 1 } },
        });
        return rows;
    }

    // ── Purge (decision 219) ─────────────────────────────────────────

    static async purgeableIds(db: PrismaTx, ctx: Ctx, before: Date, take: number): Promise<string[]> {
        const rows = await db.initiative.findMany({
            where: { tenantId: ctx.tenantId, deletedAt: { lt: before } },
            orderBy: { id: 'asc' },
            take,
            select: { id: true },
        });
        return rows.map((r) => r.id);
    }

    /** Hard-delete a page: the only DELETE on `Initiative`; the `SET NULL` key clears projects' links. */
    static async purgeBatch(db: PrismaTx, ctx: Ctx, ids: readonly string[], before: Date): Promise<number> {
        if (ids.length === 0) return 0;
        const r = await db.initiative.deleteMany({ where: { tenantId: ctx.tenantId, id: { in: [...ids] }, deletedAt: { lt: before } } });
        return r.count;
    }
}
