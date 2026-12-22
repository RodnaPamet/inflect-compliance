/**
 * The PM module's timesheets and time tracking settings (Islestone module A20a;
 * Islestone's `TimesheetRepository.ts`, same licensor; its ADR 0012 §5). Every
 * query filters by `tenantId` (row-level security also scopes it). The only
 * caller that writes is `usecases/pm/timesheet.ts`; the rates (A20b) take the
 * settings' lock.
 *
 *   - A person's week is the unique `(tenantId, userId, weekStart)`.
 *   - The weeks waiting for a decision and the decided ones read
 *     `Timesheet_tenantId_status_weekStart_idx`.
 *   - Every act locks its row (`FOR UPDATE`) under the week's advisory lock,
 *     then claims it with one conditional update naming the statuses it
 *     starts from and the version it read.
 */
import type { Prisma, TimesheetStatus } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { buildKeysetWhere, keysetOrderBy, type CursorPayload, type KeysetOrder } from '@/lib/pm/pagination';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** Weeks waiting for a decision, oldest first. */
export const PENDING_TIMESHEET_ORDER: KeysetOrder<'weekStart'> = { column: 'weekStart', direction: 'asc', kind: 'date' };
/** Decided weeks, newest first. */
export const DECIDED_TIMESHEET_ORDER: KeysetOrder<'weekStart'> = { column: 'weekStart', direction: 'desc', kind: 'date' };

export const timesheetSelect = {
    id: true,
    userId: true,
    weekStart: true,
    status: true,
    submittedAt: true,
    decidedAt: true,
    decidedByUserId: true,
    returnExplanation: true,
    version: true,
} satisfies Prisma.TimesheetSelect;

export type TimesheetRow = Prisma.TimesheetGetPayload<{ select: typeof timesheetSelect }>;

export interface TimesheetClaim {
    status: TimesheetStatus;
    submittedAt?: Date;
    decidedAt: Date | null;
    decidedByUserId: string | null;
    returnExplanation: string | null;
}

export class TimesheetRepository {
    // ── Settings ─────────────────────────────────────────────────────

    /** The workspace's settings row, or null (the defaults). */
    static async settings(db: PrismaTx, ctx: Ctx) {
        return db.tenantTimeSettings.findUnique({
            where: { tenantId: ctx.tenantId },
            select: { approvalRequired: true, approvalRecipientListId: true, currency: true, version: true },
        });
    }

    /** Write the settings at `expectedVersion` (when given); 0 rows when it moved. Creates the row the first time. */
    static async writeSettings(
        db: PrismaTx,
        ctx: Ctx,
        data: { approvalRequired: boolean; approvalRecipientListId: string | null; currency: string | null },
        expectedVersion: number | undefined,
        exists: boolean,
    ): Promise<number> {
        if (!exists) {
            await db.tenantTimeSettings.create({ data: { tenantId: ctx.tenantId, ...data } });
            return 1;
        }
        const result = await db.tenantTimeSettings.updateMany({
            where: { tenantId: ctx.tenantId, ...(expectedVersion !== undefined ? { version: expectedVersion } : {}) },
            data: { ...data, version: { increment: 1 } },
        });
        return result.count;
    }

    /** Serialise the writes of the workspace's settings, the first one included (there is no row to lock yet), for the transaction. */
    static async lockSettings(db: PrismaTx, ctx: Ctx): Promise<void> {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pm-time-settings:${ctx.tenantId}`}))`;
    }

    // ── Weeks ────────────────────────────────────────────────────────

    /** The person's row for the week starting `weekStart`, or null. */
    static async forWeek(db: PrismaTx, ctx: Ctx, userId: string, weekStart: Date): Promise<TimesheetRow | null> {
        return db.timesheet.findUnique({
            where: { tenantId_userId_weekStart: { tenantId: ctx.tenantId, userId, weekStart } },
            select: timesheetSelect,
        });
    }

    /** One row of the workspace, or null. */
    static async get(db: PrismaTx, ctx: Ctx, id: string): Promise<TimesheetRow | null> {
        return db.timesheet.findFirst({ where: { id, tenantId: ctx.tenantId }, select: timesheetSelect });
    }

    /** One row with its person's name: a week outlives its person's membership, so the name is read off the person. */
    static async getWithPerson(db: PrismaTx, ctx: Ctx, id: string) {
        return db.timesheet.findFirst({ where: { id, tenantId: ctx.tenantId }, select: { ...timesheetSelect, user: { select: { name: true } } } });
    }

    /** Lock one row for the rest of the transaction; false when there is none. */
    static async lock(db: PrismaTx, ctx: Ctx, id: string): Promise<boolean> {
        const rows = await db.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM pm."Timesheet" WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
        return rows.length === 1;
    }

    /** Insert the person's week as SUBMITTED (no row yet). */
    static async createSubmitted(db: PrismaTx, ctx: Ctx, userId: string, weekStart: Date, submittedAt: Date): Promise<TimesheetRow> {
        return db.timesheet.create({
            data: { tenantId: ctx.tenantId, userId, weekStart, status: 'SUBMITTED', submittedAt },
            select: timesheetSelect,
        });
    }

    /**
     * Move a row from one of `from` at `version` to `to`; the version
     * increases. 0 when its status or version moved (or it is another
     * workspace's).
     */
    static async claim(db: PrismaTx, ctx: Ctx, id: string, from: readonly TimesheetStatus[], version: number, to: TimesheetClaim): Promise<number> {
        const result = await db.timesheet.updateMany({
            where: { id, tenantId: ctx.tenantId, status: { in: [...from] }, version },
            data: { ...to, version: { increment: 1 } },
        });
        return result.count;
    }

    /**
     * One page of weeks: waiting for a decision (oldest first), or decided
     * (APPROVED or RETURNED) since `decidedSince` (newest first); `limit + 1`
     * rows after the cursor, each with its person's name.
     */
    static async page(
        db: PrismaTx,
        ctx: Ctx,
        view: { kind: 'SUBMITTED' } | { kind: 'DECIDED'; since: Date },
        page: { limit: number; cursor?: CursorPayload },
    ) {
        const order = view.kind === 'SUBMITTED' ? PENDING_TIMESHEET_ORDER : DECIDED_TIMESHEET_ORDER;
        return db.timesheet.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(view.kind === 'SUBMITTED' ? { status: 'SUBMITTED' } : { status: { in: ['APPROVED', 'RETURNED'] }, weekStart: { gte: view.since } }),
                ...(page.cursor ? buildKeysetWhere(order, page.cursor) : {}),
            },
            orderBy: keysetOrderBy(order),
            take: page.limit + 1,
            select: { ...timesheetSelect, user: { select: { name: true } } },
        });
    }

    /** Who of `userIds` has their week starting `weekStart` SUBMITTED or APPROVED (the Monday reminder skips them, A20d). */
    static async submittedFor(db: PrismaTx, ctx: Ctx, weekStart: Date, userIds: readonly string[]): Promise<Set<string>> {
        if (userIds.length === 0) return new Set();
        const rows = await db.timesheet.findMany({
            where: { tenantId: ctx.tenantId, weekStart, userId: { in: [...userIds] }, status: { in: ['SUBMITTED', 'APPROVED'] } },
            take: userIds.length,
            select: { userId: true },
        });
        return new Set(rows.map((r) => r.userId));
    }

    /**
     * The APPROVED weeks starting in `[from, to]` (A20b: their entries' rates
     * are frozen, decision 273), of one person or everyone; at most `take`.
     */
    static async approvedWeeksIn(db: PrismaTx, ctx: Ctx, from: Date, to: Date, userId: string | undefined, take: number): Promise<Array<{ userId: string; weekStart: Date }>> {
        return db.timesheet.findMany({
            where: { tenantId: ctx.tenantId, status: 'APPROVED', weekStart: { gte: from, lte: to }, ...(userId ? { userId } : {}) },
            orderBy: [{ weekStart: 'asc' }, { userId: 'asc' }],
            take,
            select: { userId: true, weekStart: true },
        });
    }
}
