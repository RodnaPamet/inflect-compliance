/**
 * Paid leave balances, and a person's own leave (Inflect Business P22.3).
 *
 * What was brought in is recorded once an employment; what is earned is
 * worked out from the contract each time; what is taken is the ledger's, one
 * entry an approved absence. Nobody types a balance.
 *
 * A person's own leave is read through the employment HR linked to their
 * account. Without a link there is nothing of theirs to show, and nothing
 * they can ask for.
 *
 * @module usecases/erp/hr/leave
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import type { AbsenceView, LeaveBalanceView, LeaveRequestInput, MyLeave } from '@/lib/erp/hr/wire';
import { isErpRecordId } from '../policy';
import { absenceSelect, absenceViewsInTx, employmentNotFound, readHrCallerInTx } from './absence-views';
import { createAbsence } from './absences';
import { employedFrom, leaveBalanceView, readLeaveLedgerInTx } from './leave-ledger';
import { assertNotOwnRecord } from './own';
import { assertErpHr, openEmploymentWhere } from './policy';
import { actorId, asHrRefusal, lockTimeMonthsInTx, requireDay, todayIn } from './records';
import { readTimeEmploymentsInTx, type TimeEmployment } from './time-employments';

const OPENING_MAX_DAYS = 365;
const MY_ABSENCES = 100;

async function findEmploymentInTx(db: PrismaTx, ctx: RequestContext, employmentId: string): Promise<TimeEmployment> {
    const [e] = isErpRecordId(employmentId)
        ? await readTimeEmploymentsInTx(db, ctx.tenantId, { id: employmentId, ...openEmploymentWhere(ctx) }, 1)
        : [];
    if (!e) throw employmentNotFound();
    return e;
}

/** The balance through 31 December of this year. */
export async function readLeaveBalance(ctx: RequestContext, employmentId: string, now: Date = new Date()): Promise<LeaveBalanceView> {
    await assertErpHr(ctx, 'view', 'ErpLeaveEntry');
    return runInTenantContext(ctx, async (db) => {
        const e = await findEmploymentInTx(db, ctx, employmentId);
        return leaveBalanceView(e, await readLeaveLedgerInTx(db, ctx.tenantId, e.id), now);
    });
}

/**
 * Record the days a person brings into the register, once an employment.
 * They hold everything earned and taken before `asOf`, which the ledger then
 * counts from.
 */
export async function recordOpeningLeave(
    ctx: RequestContext,
    employmentId: string,
    input: { readonly openingDays: number; readonly asOf: string },
    now: Date = new Date(),
): Promise<LeaveBalanceView & { replayed: boolean }> {
    await assertErpHr(ctx, 'manage', 'ErpLeaveEntry');
    await assertNotOwnRecord(ctx, 'employment', employmentId);
    if (!Number.isInteger(input.openingDays) || input.openingDays < 0 || input.openingDays > OPENING_MAX_DAYS) {
        throw badRequest('An opening balance is a whole number of days from 0 to 365.', { reason: 'ERP_FIELD_INVALID', field: 'openingDays' });
    }
    const asOf = requireDay(input.asOf, 'asOf');
    return asHrRefusal(() =>
        runInTenantContext(ctx, async (db) => {
            const seen = await findEmploymentInTx(db, ctx, employmentId);
            await lockTimeMonthsInTx(db, ctx.tenantId, seen.bookId);
            const e = await findEmploymentInTx(db, ctx, employmentId);
            const before = await db.erpLeaveEntry.findFirst({
                where: { tenantId: ctx.tenantId, employmentId: e.id, entryKind: 'OPENING' },
                select: { days: true, entryOn: true },
            });
            if (before) {
                if (before.days !== input.openingDays || dateAsDay(before.entryOn) !== asOf) {
                    throw new ConflictError('The opening balance of this employment is already recorded.', { reason: 'ERP_HR_OPENING_RECORDED' });
                }
                return { ...leaveBalanceView(e, await readLeaveLedgerInTx(db, ctx.tenantId, e.id), now), replayed: true };
            }
            const start = employedFrom(e);
            if (start === null || asOf < start || asOf > todayIn(e.timeZone, now) || (e.endedOn !== null && asOf > e.endedOn)) {
                throw new ConflictError('An opening balance is counted on a day of the employment, not later than today.', {
                    reason: 'ERP_HR_OPENING_DAY',
                });
            }
            const earlier = await db.erpAbsence.findFirst({
                where: {
                    tenantId: ctx.tenantId, employmentId: e.id, absenceKind: 'PAID_LEAVE',
                    absenceStatus: { in: ['REQUESTED', 'APPROVED'] }, startsOn: { lt: dayAsDate(asOf) },
                },
                select: { id: true },
            });
            if (earlier) {
                throw new ConflictError('Paid leave before this day is already recorded, so the opening balance would count it twice.', {
                    reason: 'ERP_HR_OPENING_TOO_LATE',
                });
            }
            const entry = await db.erpLeaveEntry.create({
                data: {
                    tenantId: ctx.tenantId, employmentId: e.id, entryKind: 'OPENING', days: input.openingDays,
                    entryOn: dayAsDate(asOf), createdByUserId: actorId(ctx),
                },
                select: { id: true },
            });
            await logEvent(db, ctx, {
                action: 'ERP_HR_LEAVE_OPENING_RECORDED', entityType: 'ErpLeaveEntry', entityId: entry.id,
                detailsJson: {
                    category: 'custom', event: 'erp_hr_leave_opening_recorded', employmentNumber: e.employmentNumber,
                    openingDays: input.openingDays, asOf,
                },
            });
            return { ...leaveBalanceView(e, await readLeaveLedgerInTx(db, ctx.tenantId, e.id), now), replayed: false };
        }),
    );
}

/** The employment HR linked to the caller's account and that is under way (at most one is live: partial unique). */
async function myEmploymentInTx(db: PrismaTx, ctx: RequestContext): Promise<TimeEmployment | null> {
    const where = { accountUserId: actorId(ctx), status: { in: ['READY_TO_START' as const, 'ACTIVE' as const] }, ...openEmploymentWhere(ctx) };
    return (await readTimeEmploymentsInTx(db, ctx.tenantId, where, 1))[0] ?? null;
}

/** The caller's own balance and absences, the latest first; their own sickness reads as what it is, without the note. */
export async function readMyLeave(ctx: RequestContext, now: Date = new Date()): Promise<MyLeave> {
    await assertErpHr(ctx, 'team_view', 'ErpAbsence');
    return runInTenantContext(ctx, async (db) => {
        const e = await myEmploymentInTx(db, ctx);
        if (!e) return { employment: null, balance: null, absences: [] };
        const rows = await db.erpAbsence.findMany({
            where: { tenantId: ctx.tenantId, employmentId: e.id },
            select: absenceSelect,
            orderBy: [{ startsOn: 'desc' }, { id: 'desc' }],
            take: MY_ABSENCES,
        });
        return {
            employment: { id: e.id, employmentNumber: e.employmentNumber },
            balance: leaveBalanceView(e, await readLeaveLedgerInTx(db, ctx.tenantId, e.id), now),
            absences: await absenceViewsInTx(db, ctx, rows, await readHrCallerInTx(db, ctx, now)),
        };
    });
}

/** Ask for one's own leave. Sickness is HR's to record, from the certificate. */
export async function requestMyLeave(ctx: RequestContext, input: LeaveRequestInput, now: Date = new Date()): Promise<AbsenceView & { replayed: boolean }> {
    await assertErpHr(ctx, 'team_view', 'ErpAbsence');
    if (input.absenceKind === 'SICKNESS') {
        throw badRequest('Sickness is recorded by HR from the certificate.', { reason: 'ERP_FIELD_INVALID', field: 'absenceKind' });
    }
    const e = await runInTenantContext(ctx, (db) => myEmploymentInTx(db, ctx));
    if (!e) throw notFound('HR has not linked an employment to your account.', { reason: 'ERP_HR_NO_LINKED_EMPLOYMENT' });
    const { absenceKind, startsOn, endsOn, commandId } = input;
    return createAbsence(ctx, { absenceKind, startsOn, endsOn, commandId, employmentId: e.id, medical: null }, now);
}
