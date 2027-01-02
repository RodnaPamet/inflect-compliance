/**
 * The overtime a collective agreement allows an employer in a year (Inflect
 * Business P32.3): КТ чл. 146, ал. 1 and 2.
 *
 * One person proposes the hours with the agreement's reference and another
 * decides, once. The approved one that starts latest by a year is in force in
 * it, so an agreement that ended is a new proposal of 150 hours.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, notFound } from '@/lib/errors/types';
import { OVERTIME_YEAR_HOURS, OVERTIME_YEAR_HOURS_MAX } from '@/lib/erp/hr/labour-limits';
import type { OvertimeAgreementInput, OvertimeAgreementsView, OvertimeAgreementView } from '@/lib/erp/hr/labour-wire';
import { erpStaleVersion, isErpRecordId } from '../../policy';
import { asPayrollRefusal, assertPayrollApprove, assertPayrollPrepare, assertPayrollRead, lockPayrollInTx } from './gate';
import { invalidField, mayApprovePayroll, mayPreparePayroll, readPayrollBookInTx, requireOneOf, requireReference } from './setup';
import { refuseHr } from '../policy';
import { actorId, lockTimeMonthsInTx, memberNamesInTx } from '../records';

/** More than an employer agrees in many years; the newest are listed. */
const LISTED = 100;
const DECISIONS = ['APPROVED', 'REJECTED'] as const;
type Row = Prisma.ErpOvertimeAgreementGetPayload<object>;

async function viewsInTx(db: PrismaTx, ctx: RequestContext, rows: readonly Row[], bookOpen: boolean): Promise<OvertimeAgreementView[]> {
    const names = await memberNamesInTx(db, ctx.tenantId, rows.flatMap((r) => [r.preparedByUserId, r.decidedByUserId]));
    return rows.map((r) => ({
        id: r.id, agreementNumber: r.agreementNumber, fromYear: r.fromYear, yearHours: r.yearHours, sourceReference: r.sourceReference, status: r.agreementStatus,
        preparedByName: names.get(r.preparedByUserId) ?? null, preparedAt: r.preparedAt.toISOString(),
        decidedByName: r.decidedByUserId ? (names.get(r.decidedByUserId) ?? null) : null, decidedAt: r.decidedAt?.toISOString() ?? null, version: r.version,
        can: { decide: bookOpen && mayApprovePayroll(ctx) && r.agreementStatus === 'DRAFT' && r.preparedByUserId !== ctx.userId },
    }));
}

async function listInTx(db: PrismaTx, ctx: RequestContext, bookId: string, bookOpen: boolean): Promise<OvertimeAgreementsView> {
    const rows = await db.erpOvertimeAgreement.findMany({ where: { tenantId: ctx.tenantId, bookId }, orderBy: { agreementNumber: 'desc' }, take: LISTED });
    return {
        bookId, latestNumber: rows[0]?.agreementNumber ?? 0, agreements: await viewsInTx(db, ctx, rows, bookOpen),
        can: { propose: bookOpen && mayPreparePayroll(ctx) },
    };
}

/** Every agreement proposed for an employer, newest first. */
export async function listErpOvertimeAgreements(ctx: RequestContext, bookId: string): Promise<OvertimeAgreementsView> {
    await assertPayrollRead(ctx, 'ErpOvertimeAgreement');
    return runInTenantReadContext(ctx, async (db) => listInTx(db, ctx, bookId, (await readPayrollBookInTx(db, ctx, bookId, false)).open));
}

/** Propose the year's hours from a year on. Somebody else decides them. */
export async function proposeErpOvertimeAgreement(
    ctx: RequestContext, bookId: string, input: OvertimeAgreementInput,
): Promise<OvertimeAgreementsView & { replayed: boolean }> {
    await assertPayrollPrepare(ctx, 'ErpOvertimeAgreement');
    const { fromYear, yearHours } = input;
    if (!Number.isInteger(fromYear) || fromYear < 2020 || fromYear > 2100) throw badRequest('A year is written with four digits.', invalidField('fromYear'));
    if (!Number.isInteger(yearHours) || yearHours < OVERTIME_YEAR_HOURS || yearHours > OVERTIME_YEAR_HOURS_MAX) {
        throw badRequest('A collective agreement allows from 150 to 300 hours of overtime a year.', invalidField('yearHours'));
    }
    const sourceReference = requireReference(input.sourceReference, 'sourceReference');
    return runInTenantContext(ctx, (db) =>
        asPayrollRefusal(async () => {
            await readPayrollBookInTx(db, ctx, bookId, true);
            await lockPayrollInTx(db, ctx.tenantId, bookId);
            const last = await db.erpOvertimeAgreement.findFirst({ where: { tenantId: ctx.tenantId, bookId }, orderBy: { agreementNumber: 'desc' } });
            const number = last?.agreementNumber ?? 0;
            if (last && number === input.expectedNumber + 1 && last.preparedByUserId === ctx.userId && last.fromYear === fromYear
                && last.yearHours === yearHours && last.sourceReference === sourceReference) {
                return { ...(await listInTx(db, ctx, bookId, true)), replayed: true };
            }
            if (number !== input.expectedNumber) throw erpStaleVersion('list of agreements', { latestNumber: number });
            const row = await db.erpOvertimeAgreement.create({
                data: { tenantId: ctx.tenantId, bookId, agreementNumber: number + 1, fromYear, yearHours, sourceReference, preparedByUserId: actorId(ctx) },
                select: { id: true, agreementNumber: true },
            });
            await logEvent(db, ctx, {
                action: 'ERP_OVERTIME_AGREEMENT_PROPOSED', entityType: 'ErpOvertimeAgreement', entityId: row.id,
                detailsJson: { category: 'custom', event: 'erp_overtime_agreement_proposed', bookId, agreementNumber: row.agreementNumber, fromYear, yearHours },
            });
            return { ...(await listInTx(db, ctx, bookId, true)), replayed: false };
        }),
    );
}

async function readAgreement(db: PrismaTx, ctx: RequestContext, agreementId: string): Promise<Row> {
    const row = isErpRecordId(agreementId) ? await db.erpOvertimeAgreement.findFirst({ where: { id: agreementId, tenantId: ctx.tenantId } }) : null;
    if (!row) throw notFound('Overtime agreement not found.', { reason: 'ERP_HR_NOT_FOUND' });
    return row;
}

/** Approve or reject what somebody else proposed, once. */
export async function decideErpOvertimeAgreement(
    ctx: RequestContext, agreementId: string, input: { readonly expectedVersion: number; readonly decision: 'APPROVED' | 'REJECTED' },
): Promise<OvertimeAgreementView & { replayed: boolean }> {
    await assertPayrollApprove(ctx, 'ErpOvertimeAgreement', agreementId);
    const decision = requireOneOf(input.decision, DECISIONS, 'decision');
    const seen = await runInTenantReadContext(ctx, (db) => readAgreement(db, ctx, agreementId));
    // Outside the write, so the refusal's audit row stands on its own.
    if (seen.preparedByUserId === ctx.userId) await refuseHr(ctx, 'ErpOvertimeAgreement', agreementId, 'ERP_PAYROLL_SELF_APPROVAL');
    return runInTenantContext(ctx, (db) =>
        asPayrollRefusal(async () => {
            await readPayrollBookInTx(db, ctx, seen.bookId, true);
            // The year's limit decides what a month waits for, so the month's lock comes first.
            await lockTimeMonthsInTx(db, ctx.tenantId, seen.bookId);
            await lockPayrollInTx(db, ctx.tenantId, seen.bookId);
            const row = await readAgreement(db, ctx, agreementId);
            if (row.agreementStatus === decision && row.version === input.expectedVersion + 1 && row.decidedByUserId === ctx.userId) {
                return { ...(await viewsInTx(db, ctx, [row], true))[0], replayed: true };
            }
            if (row.version !== input.expectedVersion || row.agreementStatus !== 'DRAFT') {
                throw erpStaleVersion('overtime agreement', (await viewsInTx(db, ctx, [row], true))[0]);
            }
            const decided = await db.erpOvertimeAgreement.update({
                where: { id: row.id, version: row.version },
                data: { agreementStatus: decision, decidedByUserId: actorId(ctx), decidedAt: new Date(), version: { increment: 1 } },
            });
            await logEvent(db, ctx, {
                action: 'ERP_OVERTIME_AGREEMENT_DECIDED', entityType: 'ErpOvertimeAgreement', entityId: row.id,
                detailsJson: { category: 'custom', event: 'erp_overtime_agreement_decided', bookId: row.bookId, agreementNumber: row.agreementNumber, decision },
            });
            return { ...(await viewsInTx(db, ctx, [decided], true))[0], replayed: false };
        }),
    );
}

/** The hours an employer may have somebody work over in a year, and what allows more than the law's 150. */
export async function yearOvertimeHoursInTx(
    db: PrismaTx, tenantId: string, bookId: string, year: number,
): Promise<{ readonly hours: number; readonly sourceReference: string | null }> {
    const row = await db.erpOvertimeAgreement.findFirst({
        where: { tenantId, bookId, agreementStatus: 'APPROVED', fromYear: { lte: year } },
        orderBy: [{ fromYear: 'desc' }, { agreementNumber: 'desc' }], select: { yearHours: true, sourceReference: true },
    });
    return row && row.yearHours > OVERTIME_YEAR_HOURS ? { hours: row.yearHours, sourceReference: row.sourceReference } : { hours: OVERTIME_YEAR_HOURS, sourceReference: null };
}
