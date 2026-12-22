/**
 * One payslip (Inflect Business P23): as a specialist reads it, with every
 * step and the difference from the month before, and as the person it pays
 * reads their own once it is approved. Nobody else reads one, a manager
 * included, and every read is recorded.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { monthOfDay } from '@/lib/erp/payroll/deadlines';
import type { FundAmount, PayrollInput, PayrollIsolation, PayslipDelta, PayslipLine, PayslipTotals } from '@/lib/erp/payroll/types';
import { addCalendarDays } from '@/lib/working-days';
import { isErpRecordId } from '../../policy';
import { assertErpHr, holdsMedicalView } from '../policy';
import { employeeNamesInTx } from '../records';
import { compareFigures, type FiguresChange } from './comparison';
import { assertPayrollRead } from './gate';
import { effectiveFiguresInTx, figuresKey, payMonth } from './inputs';
import { netChange } from './instruction-rows';
import { withoutSicknessChanges, withoutSicknessDetail, withoutSicknessInput, type WithheldInput } from './medical-redaction';
import { payslipSelect, recordPayRead, storedSlip, type StoredSlip } from './run-records';

const OWN_PAYSLIPS_MAX = 600;

const runOfSlip = { select: { id: true, bookId: true, runNumber: true, periodCode: true, runKind: true, runStatus: true, paymentOn: true } } as const;
const slipWithRun = { ...payslipSelect, run: runOfSlip } as const;
const payslipGone = () => notFound('We could not find that payslip.', { reason: 'ERP_PAYSLIP_NOT_FOUND' });

export interface PayslipView {
    readonly id: string;
    readonly runId: string;
    readonly runNumber: number;
    readonly periodCode: string;
    readonly runKind: 'REGULAR' | 'DELTA';
    readonly paymentOn: string;
    /** Every step, with the amounts it was worked out from and its rule. */
    readonly lines: readonly PayslipLine[];
    readonly totals: PayslipTotals | null;
    readonly funds: readonly FundAmount[];
    /** On a correction: what had been approved before, and the difference it settles. */
    readonly correction: PayslipDelta | null;
    /** What this run pays, in cents: a correction's difference may be less than nothing. */
    readonly netChangeMinor: number;
}

type RunOfSlip = { readonly id: string; readonly runNumber: number; readonly periodCode: string; readonly runKind: 'REGULAR' | 'DELTA'; readonly paymentOn: Date };

const viewOf = (slip: StoredSlip, run: RunOfSlip): PayslipView => ({
    id: slip.id, runId: run.id, runNumber: run.runNumber, periodCode: run.periodCode, runKind: run.runKind, paymentOn: dateAsDay(run.paymentOn),
    lines: slip.figures?.lines ?? [], totals: slip.figures?.totals ?? null, funds: slip.figures?.funds ?? [],
    correction: slip.delta, netChangeMinor: netChange(slip),
});

export interface SpecialistPayslip extends PayslipView {
    readonly runStatus: 'PREPARED' | 'SUBMITTED' | 'APPROVED' | 'DISCARDED';
    readonly employmentId: string;
    readonly employmentNumber: string;
    readonly name: string | null;
    readonly isolation: PayrollIsolation | null;
    readonly notices: readonly string[];
    /** What it was calculated from, frozen when the run was prepared. */
    readonly input: PayrollInput | WithheldInput | null;
    /** The reader may not read medical details: when a sickness began, and the absence it came from, are left out. */
    readonly medicalWithheld: boolean;
    readonly lastMonth: FiguresChange & { readonly periodCode: string };
}

export async function getErpPayslip(ctx: RequestContext, payslipId: string): Promise<SpecialistPayslip> {
    await assertPayrollRead(ctx, 'ErpPayslip', payslipId);
    if (!isErpRecordId(payslipId)) throw payslipGone();
    return specialistPayslip(ctx, { id: payslipId });
}

/** The same payslip, named by its run and the employment it pays. */
export async function getErpPayslipOfRun(ctx: RequestContext, runId: string, employmentId: string): Promise<SpecialistPayslip> {
    await assertPayrollRead(ctx, 'ErpPayRun', runId);
    if (!isErpRecordId(runId) || !isErpRecordId(employmentId)) throw payslipGone();
    return specialistPayslip(ctx, { runId, employmentId });
}

async function specialistPayslip(ctx: RequestContext, which: Prisma.ErpPayslipWhereInput): Promise<SpecialistPayslip> {
    return runInTenantReadContext(ctx, async (db) => {
        const row = await db.erpPayslip.findFirst({
            where: { ...which, tenantId: ctx.tenantId },
            select: { ...slipWithRun, employment: { select: { employmentNumber: true, employeeId: true } } },
        });
        if (!row) throw payslipGone();
        const slip = storedSlip(row);
        const periodCode = monthOfDay(addCalendarDays(payMonth(row.run.periodCode).startsOn, -1));
        const before = await effectiveFiguresInTx(db, ctx.tenantId, row.run.bookId, [slip.employmentId], [periodCode]);
        const names = await employeeNamesInTx(db, ctx.tenantId, [row.employment.employeeId]);
        const change = compareFigures(slip.figures, before.get(figuresKey(slip.employmentId, periodCode)) ?? null);
        const view = viewOf(slip, row.run);
        const medical = holdsMedicalView(ctx);
        await recordPayRead(db, ctx, 'ErpPayslip', row.id);
        return {
            ...view, lines: medical ? view.lines : withoutSicknessDetail(view.lines), runStatus: row.run.runStatus,
            employmentId: slip.employmentId, employmentNumber: row.employment.employmentNumber, name: names.get(row.employment.employeeId) ?? null,
            isolation: slip.isolation, notices: slip.figures?.notices ?? [],
            input: medical || slip.input === null ? slip.input : withoutSicknessInput(slip.input), medicalWithheld: !medical,
            lastMonth: { periodCode, ...(medical ? change : withoutSicknessChanges(change)) },
        };
    });
}

/** The employments HR linked to the caller's own account, ended ones too: a past payslip stays theirs. */
async function myEmploymentIdsInTx(db: PrismaTx, ctx: RequestContext): Promise<string[]> {
    const mine = await db.erpEmployment.findMany({ where: { tenantId: ctx.tenantId, accountUserId: ctx.userId }, select: { id: true }, take: 100 });
    if (mine.length === 0) throw notFound('HR has not linked an employment to your account.', { reason: 'ERP_HR_NO_LINKED_EMPLOYMENT' });
    return mine.map((e) => e.id);
}

export interface MyPayslipSummary {
    readonly id: string;
    readonly periodCode: string;
    readonly runKind: 'REGULAR' | 'DELTA';
    readonly paymentOn: string;
}

/** The caller's own approved payslips, newest first, without a figure. */
export async function listMyPayslips(ctx: RequestContext): Promise<MyPayslipSummary[]> {
    await assertErpHr(ctx, 'team_view', 'ErpPayslip');
    return runInTenantReadContext(ctx, async (db) => {
        const rows = await db.erpPayslip.findMany({
            where: {
                tenantId: ctx.tenantId, employmentId: { in: await myEmploymentIdsInTx(db, ctx) }, slipStatus: 'CALCULATED', run: { runStatus: 'APPROVED' },
            },
            select: { id: true, run: { select: { periodCode: true, runKind: true, paymentOn: true } } }, orderBy: [{ run: { periodCode: 'desc' } }, { run: { sequence: 'desc' } }], take: OWN_PAYSLIPS_MAX,
        });
        return rows.map((r) => ({ id: r.id, periodCode: r.run.periodCode, runKind: r.run.runKind, paymentOn: dateAsDay(r.run.paymentOn) }));
    });
}

export interface OwnPayslip extends PayslipView {
    /** Against the person's last approved month before this one, its corrections included. Null for their first. */
    readonly previousMonth: (FiguresChange & { readonly periodCode: string }) | null;
}

/** One of the caller's own. Anybody else's, and one not approved, is not found. */
export async function getMyPayslip(ctx: RequestContext, payslipId: string): Promise<OwnPayslip> {
    await assertErpHr(ctx, 'team_view', 'ErpPayslip', payslipId);
    if (!isErpRecordId(payslipId)) throw payslipGone();
    return runInTenantReadContext(ctx, async (db) => {
        const row = await db.erpPayslip.findFirst({
            where: {
                id: payslipId, tenantId: ctx.tenantId, employmentId: { in: await myEmploymentIdsInTx(db, ctx) }, slipStatus: 'CALCULATED',
                run: { runStatus: 'APPROVED' },
            },
            select: slipWithRun,
        });
        if (!row) throw payslipGone();
        const slip = storedSlip(row);
        const last = await db.erpPayslip.findFirst({
            where: {
                tenantId: ctx.tenantId, employmentId: slip.employmentId, slipStatus: 'CALCULATED',
                run: { bookId: row.run.bookId, runStatus: 'APPROVED', periodCode: { lt: row.run.periodCode } },
            },
            select: { run: { select: { periodCode: true } } }, orderBy: { run: { periodCode: 'desc' } },
        });
        const periodCode = last?.run.periodCode;
        const before = periodCode === undefined
            ? undefined
            : (await effectiveFiguresInTx(db, ctx.tenantId, row.run.bookId, [slip.employmentId], [periodCode])).get(figuresKey(slip.employmentId, periodCode));
        await recordPayRead(db, ctx, 'ErpPayslip', row.id);
        return {
            ...viewOf(slip, row.run),
            previousMonth: periodCode === undefined || before === undefined ? null : { periodCode, ...compareFigures(slip.figures, before) },
        };
    });
}
