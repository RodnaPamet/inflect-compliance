/**
 * Time off in the PM module (Islestone module A21a; Islestone's
 * `TimeOffRepository.ts`, sub-phase 3.5a, same licensor; its ADR 0013 §2 and §3
 * and owner decisions 286, 287 and 303). Every query filters by `tenantId`
 * (row-level security also scopes it) and reads
 * `TimeOff_tenantId_userId_day_key`. The only caller that writes is
 * `usecases/pm/time-off.ts`.
 *
 * The type is held apart: it is selected ONLY by `listDays` when its caller
 * says the reader may see it (`withType`), so every other read never decrypts
 * it (`tests/unit/pm/workload/time-off-repository.test.ts` holds the select
 * lists). A write pads the code to one width before the encryption extension
 * sees it; a read trims it. Every write is a batch call (`createMany`,
 * `updateMany`, `deleteMany`), which the audit extension records with no value.
 */
import type { Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { padTimeOffType, unpadTimeOffType, type TimeOffType } from '@/lib/pm/workload/time-off';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** Every column a time-off read may return, BUT the type. */
export const timeOffDaySelect = {
    id: true,
    userId: true,
    day: true,
    minutes: true,
    version: true,
    updatedByUserId: true,
} satisfies Prisma.TimeOffSelect;

export type TimeOffDayRow = Prisma.TimeOffGetPayload<{ select: typeof timeOffDaySelect }>;
/** A row as read for a caller: with its type only when that caller may see it. */
export type TimeOffDayRead = TimeOffDayRow & { type?: TimeOffType };

export class TimeOffRepository {
    /** The advisory lock every write of one person's time off takes FIRST. */
    static async lockPerson(db: PrismaTx, ctx: Ctx, userId: string): Promise<void> {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pm-time-off:${ctx.tenantId}:${userId}`}))`;
    }

    /**
     * One person's dates in `[from, to]`, ascending, at most `take`. The type is
     * selected and decrypted only when `withType` (the reader is the person or a
     * holder of `pm_workload.manage`).
     */
    static async listDays(db: PrismaTx, ctx: Ctx, userId: string, window: { from: Date; to: Date }, take: number, withType: boolean): Promise<TimeOffDayRead[]> {
        const where = { tenantId: ctx.tenantId, userId, day: { gte: window.from, lte: window.to } };
        if (!withType) return db.timeOff.findMany({ where, orderBy: { day: 'asc' }, take, select: timeOffDaySelect });
        const rows = await db.timeOff.findMany({ where, orderBy: { day: 'asc' }, take, select: { ...timeOffDaySelect, offType: true } });
        return rows.map(({ offType, ...row }) => ({ ...row, type: unpadTimeOffType(offType) }));
    }

    /** The dates a write names, with their versions; never the type. */
    static async daysOf(db: PrismaTx, ctx: Ctx, userId: string, days: readonly Date[]): Promise<TimeOffDayRow[]> {
        if (days.length === 0) return [];
        return db.timeOff.findMany({
            where: { tenantId: ctx.tenantId, userId, day: { in: [...days] } },
            orderBy: { day: 'asc' },
            take: days.length,
            select: timeOffDaySelect,
        });
    }

    static async insertMany(db: PrismaTx, ctx: Ctx, rows: readonly { userId: string; day: Date; minutes: number | null; type: TimeOffType; actorUserId: string }[]): Promise<void> {
        if (rows.length === 0) return;
        await db.timeOff.createMany({
            data: rows.map((r) => ({
                tenantId: ctx.tenantId,
                userId: r.userId,
                day: r.day,
                minutes: r.minutes,
                offType: padTimeOffType(r.type),
                createdByUserId: r.actorUserId,
                updatedByUserId: r.actorUserId,
            })),
        });
    }

    /** Replace one date's hours and type, naming the version read: 0 rows when it moved. */
    static async replaceDay(db: PrismaTx, ctx: Ctx, id: string, version: number, data: { minutes: number | null; type: TimeOffType; actorUserId: string }): Promise<number> {
        const result = await db.timeOff.updateMany({
            where: { tenantId: ctx.tenantId, id, version },
            data: { minutes: data.minutes, offType: padTimeOffType(data.type), updatedByUserId: data.actorUserId, version: { increment: 1 } },
        });
        return result.count;
    }

    static async deleteDay(db: PrismaTx, ctx: Ctx, id: string, version: number): Promise<number> {
        return (await db.timeOff.deleteMany({ where: { tenantId: ctx.tenantId, id, version } })).count;
    }
}
