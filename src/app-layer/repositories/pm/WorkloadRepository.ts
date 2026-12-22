/**
 * Capacity and the workspace's workload settings in the PM module (Islestone
 * module A21; Islestone's `WorkloadRepository.ts`, sub-phase 3.5, same
 * licensor; its ADR 0013 §1). Every query filters by `tenantId` (row-level
 * security also scopes it). The only caller that writes is
 * `usecases/pm/workload-capacity.ts`.
 *
 *   - A person's rows read `MemberCapacity_tenantId_userId_effectiveFrom_key`.
 *   - The settings row is keyed by the workspace.
 */
import { Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** The most capacity rows one person's history returns (history grows a few rows a year). */
export const CAPACITY_HISTORY_TAKE = 200;

export const memberCapacitySelect = {
    id: true,
    userId: true,
    effectiveFrom: true,
    weeklyMinutes: true,
    calendarTeamId: true,
    version: true,
    createdAt: true,
} satisfies Prisma.MemberCapacitySelect;

export type MemberCapacityRow = Prisma.MemberCapacityGetPayload<{ select: typeof memberCapacitySelect }>;

/** What `capacityInputs` returns: dates as `YYYY-MM-DD`; `defaultWeeklyMinutes` NULL while no settings row is saved. */
export interface CapacityInputs {
    defaultWeeklyMinutes: number | null;
    rows: Array<{ userId: string; effectiveFrom: string; weeklyMinutes: number; calendarTeamId: string | null }>;
    timeOff: Array<{ userId: string; day: string; minutes: number | null }>;
}

export class WorkloadRepository {
    // ── Settings ─────────────────────────────────────────────────────

    /** The workspace's settings row, or null (the default of 40 hours). */
    static async settings(db: PrismaTx, ctx: Ctx): Promise<{ defaultWeeklyMinutes: number; version: number } | null> {
        return db.tenantWorkloadSettings.findUnique({ where: { tenantId: ctx.tenantId }, select: { defaultWeeklyMinutes: true, version: true } });
    }

    /** Serialise the writes of the workspace's settings, the first one included (there is no row to lock yet), for the transaction. */
    static async lockSettings(db: PrismaTx, ctx: Ctx): Promise<void> {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pm-workload-settings:${ctx.tenantId}`}))`;
    }

    /** Write the default at `version` (0: there is no row yet); 0 rows when it moved. */
    static async writeSettings(db: PrismaTx, ctx: Ctx, defaultWeeklyMinutes: number, version: number): Promise<number> {
        if (version === 0) {
            await db.tenantWorkloadSettings.create({ data: { tenantId: ctx.tenantId, defaultWeeklyMinutes } });
            return 1;
        }
        const result = await db.tenantWorkloadSettings.updateMany({
            where: { tenantId: ctx.tenantId, version },
            data: { defaultWeeklyMinutes, version: { increment: 1 } },
        });
        return result.count;
    }

    // ── Capacity rows ────────────────────────────────────────────────

    /** One person's rows, newest first. */
    static async historyOf(db: PrismaTx, ctx: Ctx, userId: string): Promise<MemberCapacityRow[]> {
        return db.memberCapacity.findMany({
            where: { tenantId: ctx.tenantId, userId },
            orderBy: { effectiveFrom: 'desc' },
            take: CAPACITY_HISTORY_TAKE,
            select: memberCapacitySelect,
        });
    }

    /** The rows of several people, each person's oldest first, at most `take`. */
    static async rowsOf(db: PrismaTx, ctx: Ctx, userIds: readonly string[], take: number): Promise<MemberCapacityRow[]> {
        if (userIds.length === 0) return [];
        return db.memberCapacity.findMany({
            where: { tenantId: ctx.tenantId, userId: { in: [...userIds] } },
            orderBy: [{ userId: 'asc' }, { effectiveFrom: 'asc' }],
            take,
            select: memberCapacitySelect,
        });
    }

    static async findForMonday(db: PrismaTx, ctx: Ctx, userId: string, effectiveFrom: Date): Promise<MemberCapacityRow | null> {
        return db.memberCapacity.findUnique({
            where: { tenantId_userId_effectiveFrom: { tenantId: ctx.tenantId, userId, effectiveFrom } },
            select: memberCapacitySelect,
        });
    }

    static async findById(db: PrismaTx, ctx: Ctx, userId: string, id: string): Promise<MemberCapacityRow | null> {
        return db.memberCapacity.findFirst({ where: { tenantId: ctx.tenantId, userId, id }, select: memberCapacitySelect });
    }

    /** Add one Monday's row, or null when another write added that Monday's first. */
    static async create(
        db: PrismaTx,
        ctx: Ctx,
        data: { userId: string; effectiveFrom: Date; weeklyMinutes: number; calendarTeamId: string | null; createdByUserId: string },
    ): Promise<MemberCapacityRow | null> {
        const made = await db.memberCapacity.createMany({ data: [{ tenantId: ctx.tenantId, ...data }], skipDuplicates: true });
        return made.count === 1 ? WorkloadRepository.findForMonday(db, ctx, data.userId, data.effectiveFrom) : null;
    }

    /** Replace one row's hours and calendar, naming the version read: 0 rows when it moved. */
    static async updateVersioned(db: PrismaTx, ctx: Ctx, id: string, version: number, data: { weeklyMinutes: number; calendarTeamId: string | null }): Promise<number> {
        const result = await db.memberCapacity.updateMany({ where: { tenantId: ctx.tenantId, id, version }, data: { ...data, version: { increment: 1 } } });
        return result.count;
    }

    static async deleteVersioned(db: PrismaTx, ctx: Ctx, id: string, version: number): Promise<number> {
        return (await db.memberCapacity.deleteMany({ where: { tenantId: ctx.tenantId, id, version } })).count;
    }

    /**
     * Everything capacity is read from for several people, in ONE statement
     * (A21b): the workspace's default, the people's capacity rows, and their
     * time-off dates in `[from, to]` with the hours off (never a type: the
     * column is not read). Each part bounded by its own `LIMIT`.
     */
    static async capacityInputs(db: PrismaTx, ctx: Ctx, query: { userIds: readonly string[]; from: string; to: string; rowsTake: number; timeOffTake: number }): Promise<CapacityInputs> {
        const t = ctx.tenantId;
        const ids = [...query.userIds];
        const rows = await db.$queryRaw<Array<{ part: string; userId: string | null; day: string | null; minutes: number | null; teamId: string | null }>>(Prisma.sql`
            (SELECT 's' AS "part", NULL::text AS "userId", NULL::text AS "day", s."defaultWeeklyMinutes" AS "minutes", NULL::text AS "teamId"
               FROM pm."TenantWorkloadSettings" s WHERE s."tenantId" = ${t})
            UNION ALL
            (SELECT 'c', c."userId", to_char(c."effectiveFrom", 'YYYY-MM-DD'), c."weeklyMinutes", c."calendarTeamId"
               FROM pm."MemberCapacity" c
              WHERE c."tenantId" = ${t} AND c."userId" = ANY(${ids}::text[])
              ORDER BY c."userId", c."effectiveFrom"
              LIMIT ${query.rowsTake})
            UNION ALL
            (SELECT 'o', o."userId", to_char(o."day", 'YYYY-MM-DD'), o."minutes", NULL::text
               FROM pm."TimeOff" o
              WHERE o."tenantId" = ${t} AND o."userId" = ANY(${ids}::text[]) AND o."day" BETWEEN ${query.from}::date AND ${query.to}::date
              ORDER BY o."userId", o."day"
              LIMIT ${query.timeOffTake})`);
        const out: CapacityInputs = { defaultWeeklyMinutes: null, rows: [], timeOff: [] };
        for (const r of rows) {
            if (r.part === 's') out.defaultWeeklyMinutes = r.minutes;
            else if (r.part === 'c') out.rows.push({ userId: r.userId!, effectiveFrom: r.day!, weeklyMinutes: r.minutes!, calendarTeamId: r.teamId });
            else out.timeOff.push({ userId: r.userId!, day: r.day!, minutes: r.minutes });
        }
        return out;
    }

    // ── Teams ────────────────────────────────────────────────────────

    /** The workspace's teams by name, for the capacity dialog's calendar (bounded). */
    static async teams(db: PrismaTx, ctx: Ctx, take: number): Promise<{ id: string; name: string }[]> {
        return db.team.findMany({ where: { tenantId: ctx.tenantId }, orderBy: { name: 'asc' }, take, select: { id: true, name: true } });
    }
}
