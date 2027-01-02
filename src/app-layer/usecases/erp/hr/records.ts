/**
 * What ERP's employment usecases share (Inflect Business P22): the names
 * behind ids, the days they judge by, the locks they take turns with, and the
 * database's own refusals read as the API's.
 *
 * The database holds every rule that must not depend on a usecase being
 * right (migration `20261223181100_erp_employment_records`). A usecase asks
 * first, so a person reads a sentence about their own act; when a concurrent
 * act got there in between, the trigger refuses and `asHrRefusal` turns it
 * into the same kind of 409, never a 500.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { badRequest, ConflictError, isAppError } from '@/lib/errors/types';
import { isCalendarDay } from '@/lib/erp/books';
import { localDateOf } from '@/lib/tasks/deadline';

/** The guards' own prefixes; the text after one is for the database's log. */
const DB_REFUSALS = [
    'ERP_HR_CROSS_TENANT',
    'ERP_TIME_MONTH_APPROVED',
    'ERP_EMPLOYMENT_STEP',
    'ERP_EMPLOYMENT_FIXED',
    'ERP_EMPLOYMENT_RESTRICTED',
    'ERP_START_NEEDS_REGISTRATION',
    'ERP_STATUTORY_FIXED',
    'ERP_CONTRACT_WRITTEN_ONCE',
    'ERP_EVENT_STEP',
    'ERP_EVENT_FIXED',
    'ERP_SUBMISSION_FIXED',
    'ERP_SUBMISSION_STEP',
    'ERP_SUBMISSION_NEEDS_REGISTERED_HIRE',
    'ERP_NAP_AUTHORITY_NOT_LIVE',
    'ERP_SHIFT_STEP',
    'ERP_SHIFT_DAY',
    'ERP_SHIFT_FIXED',
    'ERP_TIME_OUTSIDE_EMPLOYMENT',
    'ERP_TIME_SELF_APPROVAL',
    'ERP_ABSENCE_FIXED',
    'ERP_ABSENCE_STEP',
    'ERP_LEAVE_WRITTEN_ONCE',
    'ERP_TIME_MONTH_STEP',
    'ERP_TIME_MONTH_FIXED',
    'ERP_LABOUR_RECORD_STEP',
    'ERP_LABOUR_RECORD_FIXED',
] as const;
export type HrDbRefusal = (typeof DB_REFUSALS)[number];

/** Which employment guard refused a write; null for any other failure. */
export function hrRefusalOfDbError(err: unknown): HrDbRefusal | null {
    if (isAppError(err)) return null;
    const text = err instanceof Error ? err.message : '';
    return DB_REFUSALS.find((r) => text.includes(`${r}:`)) ?? null;
}

/** Run a write; a guard's refusal is a 409 naming the guard, anything else passes through. */
export async function asHrRefusal<T>(write: () => Promise<T>): Promise<T> {
    try {
        return await write();
    } catch (err) {
        const reason = hrRefusalOfDbError(err);
        if (reason === null) throw err;
        throw new ConflictError('The employment record changed meanwhile. Read it again and repeat the change.', { reason });
    }
}

/**
 * Take turns on one employment: its contracts, events, records and dates.
 * Asked before anything is read for a write.
 */
export async function lockEmploymentInTx(db: PrismaTx, tenantId: string, employmentId: string): Promise<void> {
    const key = `erp-employment:${tenantId}:${employmentId}`;
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

/**
 * Take turns on an employer's time: every write of a shift, an absence or a
 * month takes this FIRST, before any row. The database's month guard takes
 * the same key, so taking it late would let two writers deadlock.
 */
export async function lockTimeMonthsInTx(db: PrismaTx, tenantId: string, bookId: string): Promise<void> {
    const key = `erp-time-month:${tenantId}:${bookId}`;
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

/** The HR directory's names, by Employee id. Read, never written (P22; U22). */
export async function employeeNamesInTx(db: PrismaTx, tenantId: string, ids: readonly string[]): Promise<Map<string, string>> {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) return new Map();
    const rows = await db.employee.findMany({
        where: { tenantId, id: { in: wanted } },
        select: { id: true, fullName: true },
        take: wanted.length,
    });
    return new Map(rows.map((r) => [r.id, r.fullName]));
}

/** Members' display names, by user id. An address is never used in place of a name. */
export async function memberNamesInTx(db: PrismaTx, tenantId: string, ids: ReadonlyArray<string | null>): Promise<Map<string, string>> {
    const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
    if (wanted.length === 0) return new Map();
    const rows = await db.tenantMembership.findMany({
        where: { tenantId, userId: { in: wanted } },
        select: { userId: true, user: { select: { name: true } } },
        take: wanted.length,
    });
    return new Map(rows.flatMap((r) => (r.user.name ? [[r.userId, r.user.name] as const] : [])));
}

/** Today in a record's own time zone. */
export function todayIn(timeZone: string, now: Date): string {
    return localDateOf(now, timeZone);
}

/** A day as the API takes it, or a 400 naming the field. */
export function requireDay(value: unknown, field: string): string {
    if (!isCalendarDay(value)) throw badRequest('A date is written YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field });
    return value;
}

/** A page starts after a record the caller may open; any other cursor says nothing about its record. */
export const pageGone = () =>
    badRequest('That page is no longer there. Read the list from the start.', { reason: 'ERP_FIELD_INVALID', field: 'cursor' });

/** The person acting. The gate has already refused anybody who is not one. */
export function actorId(ctx: RequestContext): string {
    return ctx.userId as string;
}
