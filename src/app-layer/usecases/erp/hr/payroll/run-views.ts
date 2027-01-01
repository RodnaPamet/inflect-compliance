/**
 * Pay runs as a specialist reads them (Inflect Business P23): the list, one
 * run with everything an approver decides from, and its difference from the
 * month before. Amounts are whole cents. Each read that shows pay is recorded.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { dateAsDay } from '@/lib/erp/books';
import { ERP_PAYROLL_PAYOUT_ACTIVE, ERP_PAYROLL_PREPARE_ACTIVE } from '@/lib/erp/payroll/brakes';
import { liabilityDay, monthOfDay } from '@/lib/erp/payroll/deadlines';
import { runLiabilities } from '@/lib/erp/payroll/posting';
import type { PayrollCheck } from '@/lib/erp/payroll/reconcile';
import type { FundAmount, PayrollIsolation, PayrollLiability, PayslipTotals } from '@/lib/erp/payroll/types';
import { addCalendarDays } from '@/lib/working-days';
import { erpPageSize, holdsErpKey } from '../../policy';
import { holdsMedicalView } from '../policy';
import { employeeNamesInTx, memberNamesInTx, pageGone } from '../records';
import { enteredPayInTx } from './approver-inputs';
import { callerBlock, contentBlockInTx, reconcileStoredRun, timeStillStandsInTx, type PayRunApproveBlock, type PayRunSourceChange } from './approval-check';
import { compareFigures, totalsOf, type FiguresChange } from './comparison';
import { slipAmounts } from './calculation';
import { assertPayrollRead } from './gate';
import { effectiveFiguresInTx, figuresKey, PAY_RUN_PEOPLE_MAX, payMonth } from './inputs';
import { salaryInstructionRowsInTx } from './instruction-rows';
import { laterMonthsToReviewInTx } from './later-months';
import { withoutSicknessChanges } from './medical-redaction';
import {
    isPaidByRunInTx, PAY_RUN_SHARED_TOTALS_MIN, payRunSelect, readPayRunInTx, readRunContentInTx, readSlipsInTx, recordPayRead, runDates,
    type PayRunRow,
} from './run-records';
import { PAY_RUN_TX } from './runs';
import { mayApprovePayroll, mayPreparePayroll, readPayrollBookInTx, type PayrollBook, requireMonth, requireOneOf } from './setup';

const RUN_STATUSES = ['PREPARED', 'SUBMITTED', 'APPROVED', 'DISCARDED'] as const satisfies readonly PayRunRow['runStatus'][];

export interface PayRunSummary {
    readonly id: string;
    readonly bookId: string;
    readonly runNumber: number;
    readonly periodCode: string;
    readonly runKind: PayRunRow['runKind'];
    /** 0 for the regular run, then one for each correction. */
    readonly sequence: number;
    readonly originalRunId: string | null;
    readonly status: PayRunRow['runStatus'];
    readonly version: number;
    readonly accrualOn: string;
    readonly paymentOn: string;
    readonly withholdingOn: string;
    readonly preparedByName: string | null;
    readonly preparedAt: string;
    readonly submittedByName: string | null;
    readonly submittedAt: string | null;
    readonly decidedByName: string | null;
    readonly decidedAt: string | null;
    readonly discardCode: PayRunRow['discardCode'];
    readonly posted: boolean;
}

function summaryOf(run: PayRunRow, names: ReadonlyMap<string, string>): PayRunSummary {
    const name = (id: string | null) => (id === null ? null : (names.get(id) ?? null));
    return {
        id: run.id, bookId: run.bookId, runNumber: run.runNumber, periodCode: run.periodCode, runKind: run.runKind, sequence: run.sequence,
        originalRunId: run.originalRunId, status: run.runStatus, version: run.version,
        accrualOn: dateAsDay(run.accrualOn), paymentOn: dateAsDay(run.paymentOn), withholdingOn: dateAsDay(run.withholdingOn),
        preparedByName: name(run.preparedByUserId), preparedAt: run.preparedAt.toISOString(),
        submittedByName: name(run.submittedByUserId), submittedAt: run.submittedAt?.toISOString() ?? null,
        decidedByName: name(run.decidedByUserId), decidedAt: run.decidedAt?.toISOString() ?? null,
        discardCode: run.discardCode, posted: run.postedAt !== null,
    };
}

const actorsOf = (runs: readonly PayRunRow[]) =>
    memberIds(runs.flatMap((r) => [r.preparedByUserId, r.submittedByUserId, r.decidedByUserId]));
const memberIds = (ids: ReadonlyArray<string | null>) => [...new Set(ids.filter((id): id is string => id !== null))];

export interface PayRunListQuery {
    readonly bookId: string;
    readonly periodCode?: string;
    readonly status?: string;
    readonly pageSize?: number;
    /** The `nextCursor` of the page before. */
    readonly cursor?: string;
}

export interface PayRunList {
    readonly items: PayRunSummary[];
    readonly nextCursor: string | null;
    readonly can: { readonly prepare: boolean };
}

/** Newest first, without a figure. */
export async function listErpPayRuns(ctx: RequestContext, query: PayRunListQuery): Promise<PayRunList> {
    await assertPayrollRead(ctx);
    const size = erpPageSize(query.pageSize);
    const where: Prisma.ErpPayRunWhereInput = { tenantId: ctx.tenantId };
    if (query.periodCode !== undefined) where.periodCode = requireMonth(query.periodCode, 'periodCode');
    if (query.status !== undefined) where.runStatus = requireOneOf(query.status, RUN_STATUSES, 'status');
    if (query.cursor !== undefined) {
        // The cursor is a place in the list: a run number of this book.
        if (!/^[1-9][0-9]{0,8}$/.test(query.cursor)) throw pageGone();
        where.runNumber = { lt: Number(query.cursor) };
    }
    return runInTenantReadContext(ctx, async (db) => {
        const book = await readPayrollBookInTx(db, ctx, query.bookId, false);
        const rows = await db.erpPayRun.findMany({ where: { ...where, bookId: book.id }, orderBy: { runNumber: 'desc' }, select: payRunSelect, take: size + 1 });
        const shown = rows.slice(0, size);
        const names = await memberNamesInTx(db, ctx.tenantId, actorsOf(shown));
        return {
            items: shown.map((r) => summaryOf(r, names)),
            nextCursor: rows.length > size ? String(shown[shown.length - 1].runNumber) : null,
            can: { prepare: mayPreparePayroll(ctx) && book.open && ERP_PAYROLL_PREPARE_ACTIVE },
        };
    });
}

export interface PayRunPerson {
    readonly employmentId: string;
    readonly employmentNumber: string;
    readonly name: string | null;
    /** Why somebody is left to a specialist; null when worked out. */
    readonly isolation: PayrollIsolation | null;
    /** What this run adds: the whole payslip, or a correction's difference. */
    readonly totals: PayslipTotals | null;
    readonly notices: readonly string[];
}

export interface PayRunView extends PayRunSummary {
    readonly book: Pick<PayrollBook, 'code' | 'name'>;
    readonly rulesetCode: string;
    readonly rulesetHash: string;
    readonly timeRevision: number;
    /** False when the month was opened again, or approved again, since. */
    readonly timeCurrent: boolean;
    readonly inputsHash: string;
    /** An approval names it. */
    readonly resultsHash: string;
    readonly note: string | null;
    readonly specialistNote: string | null;
    readonly peopleCount: number;
    readonly isolatedCount: number;
    readonly totals: PayslipTotals;
    readonly funds: readonly FundAmount[];
    readonly liabilities: ReadonlyArray<{ readonly liability: PayrollLiability; readonly amountMinor: number; readonly dueOn: string | null;
        /** The day is a day off: until when it probably still counts. Nobody confirmed that it moves. */
        readonly possiblyUntil: string | null;
    }>;
    readonly reconciled: boolean;
    readonly checks: readonly PayrollCheck[];
    readonly people: PayRunPerson[];
    /** Employments owed net pay that no instruction can reach. */
    readonly missingBankDetails: readonly string[];
    /** Employments paid too much before, for a person to settle. */
    readonly recoveries: readonly string[];
    readonly journalId: string | null;
    /** Whoever approved the run, or is reading one still to be approved, is paid by it. */
    readonly approverIsPaid: boolean;
    /** The same person entered some of the pay this run is the first to use. Recorded at the approval; before it, about the reader who could approve. */
    readonly approverEnteredPay: boolean;
    /** What the approver confirmed; null while nobody has approved. */
    readonly isolatedAcknowledged: boolean | null;
    readonly smallGroupAcknowledged: boolean | null;
    readonly needs: { readonly acknowledgeIsolated: boolean; readonly acknowledgeSmallGroup: boolean };
    /** Why the reader cannot approve this run now, as the approval would refuse it. Null when they can. */
    readonly approveBlockedBecause: PayRunApproveBlock | null;
    /** What changed since the run was prepared, named only when that is what stops it. */
    readonly sourceChanged: readonly PayRunSourceChange[];
    /** Later approved months whose leave or sick pay this correction moved. */
    readonly laterMonthsToReview: readonly string[];
    readonly can: {
        readonly submit: boolean; readonly discard: boolean; readonly approve: boolean; readonly post: boolean; readonly correct: boolean;
        /** Somebody owed net pay can be instructed on this run now. */
        readonly completeInstructions: boolean;
        /** An instruction of this run still stands. */
        readonly withdrawInstruction: boolean;
    };
}

async function peopleInTx(db: PrismaTx, tenantId: string, ids: readonly string[]): Promise<Map<string, { number: string; name: string | null }>> {
    const rows = await db.erpEmployment.findMany({
        where: { tenantId, id: { in: [...ids] } }, select: { id: true, employmentNumber: true, employeeId: true }, take: PAY_RUN_PEOPLE_MAX,
    });
    const names = await employeeNamesInTx(db, tenantId, rows.map((r) => r.employeeId));
    return new Map(rows.map((r) => [r.id, { number: r.employmentNumber, name: names.get(r.employeeId) ?? null }]));
}

const byNumber = <T extends { readonly employmentNumber: string }>(rows: T[]) =>
    rows.sort((a, b) => a.employmentNumber.localeCompare(b.employmentNumber, 'en', { numeric: true }));

/** One run, and what the caller may do with it, decided as each act decides it. */
export async function getErpPayRun(ctx: RequestContext, runId: string): Promise<PayRunView> {
    await assertPayrollRead(ctx, 'ErpPayRun', runId);
    return runInTenantReadContext(ctx, async (db) => {
        const { tenantId } = ctx;
        const run = await readPayRunInTx(db, ctx, runId);
        const book = await readPayrollBookInTx(db, ctx, run.bookId, false);
        const slips = await readSlipsInTx(db, tenantId, run.id);
        const stored = await readRunContentInTx(db, tenantId, run.id);
        const reconciled = reconcileStoredRun(run, slips, stored);
        const people = await peopleInTx(db, tenantId, slips.map((s) => s.employmentId));
        const amounts = new Map(slipAmounts(slips).map((a) => [a.employmentId, a.totals]));
        // A discarded run owes nobody anything.
        const plan = await salaryInstructionRowsInTx(db, tenantId, run, run.runStatus === 'DISCARDED' ? [] : slips);
        const timeCurrent = await timeStillStandsInTx(db, tenantId, run);
        const openCorrection = await db.erpPayRun.findFirst({
            where: { tenantId, bookId: run.bookId, periodCode: run.periodCode, runKind: 'DELTA', runStatus: { in: ['PREPARED', 'SUBMITTED'] } }, select: { id: true },
        });
        const undecided = run.runStatus === 'PREPARED' || run.runStatus === 'SUBMITTED';
        const approver = undecided ? ctx.userId : run.runStatus === 'APPROVED' ? run.decidedByUserId : null;
        const paid = run.peopleCount - run.isolatedCount;
        const [prepares, approves] = [mayPreparePayroll(ctx), mayApprovePayroll(ctx)];
        const dates = runDates(run);
        const stopped = callerBlock(ctx, run);
        const block = stopped === null ? await contentBlockInTx(db, ctx, run, book.open, slips, stored) : null;
        // Whoever made or handed over the run never withdraws what it pays.
        const standing = approves && run.runStatus === 'APPROVED' && ![run.preparedByUserId, run.submittedByUserId].includes(ctx.userId)
            ? await db.erpSalaryInstruction.findFirst({ where: { tenantId, runId: run.id, instructionStatus: 'PREPARED' }, select: { id: true } })
            : null;
        await recordPayRead(db, ctx, 'ErpPayRun', run.id);
        return {
            book: { code: book.code, name: book.name },
            ...summaryOf(run, await memberNamesInTx(db, tenantId, actorsOf([run]))),
            rulesetCode: run.rulesetCode, rulesetHash: run.rulesetHash, timeRevision: run.timeRevision, timeCurrent,
            inputsHash: run.inputsHash, resultsHash: run.resultsHash, note: run.runNote, specialistNote: run.specialistNote,
            peopleCount: run.peopleCount, isolatedCount: run.isolatedCount, totals: stored.totals.totals, funds: stored.totals.funds,
            liabilities: runLiabilities(stored.totals).map(({ liability, amountMinor }) => ({ liability, amountMinor, ...liabilityDay(liability, dates) })),
            reconciled: reconciled.ok, checks: reconciled.checks,
            people: byNumber(slips.map((s) => ({
                employmentId: s.employmentId, employmentNumber: people.get(s.employmentId)?.number ?? '', name: people.get(s.employmentId)?.name ?? null,
                isolation: s.isolation, totals: amounts.get(s.employmentId) ?? null, notices: s.figures?.notices ?? [],
            }))),
            missingBankDetails: plan.missingBankDetails, recoveries: plan.recoveries.map((r) => r.employmentId), journalId: run.postedJournalId,
            approverIsPaid: typeof approver === 'string' && (await isPaidByRunInTx(db, ctx, run.id, approver)),
            approverEnteredPay: run.approverEnteredPay ?? (undecided && stopped === null && (await enteredPayInTx(db, tenantId, run, ctx.userId, slips))),
            isolatedAcknowledged: run.isolatedAcknowledged, smallGroupAcknowledged: run.smallGroupAcknowledged,
            needs: { acknowledgeIsolated: run.isolatedCount > 0, acknowledgeSmallGroup: paid < PAY_RUN_SHARED_TOTALS_MIN },
            approveBlockedBecause: stopped ?? block?.code ?? null, sourceChanged: block?.code === 'SOURCE_CHANGED' ? block.changed : [],
            laterMonthsToReview: await laterMonthsToReviewInTx(db, tenantId, run, slips),
            can: {
                submit: prepares && book.open && run.runStatus === 'PREPARED',
                discard: (prepares || approves) && undecided,
                approve: stopped === null && block === null,
                post: (prepares || approves) && holdsErpKey(ctx, 'accounting_manage') && book.open && run.runStatus === 'APPROVED' && run.postedAt === null,
                correct: prepares && book.open && ERP_PAYROLL_PREPARE_ACTIVE && run.runKind === 'REGULAR' && run.postedAt !== null && openCorrection === null,
                completeInstructions: approves && ERP_PAYROLL_PAYOUT_ACTIVE && book.open && run.runStatus === 'APPROVED' && plan.rows.length > 0
                    && !plan.withdrawnBy.has(ctx.userId),
                withdrawInstruction: standing !== null,
            },
        };
    }, PAY_RUN_TX);
}

const PAYROLL_BOOKS_MAX = 500;

/** The books a payroll reader chooses between: which, and nothing else about them. */
export async function listErpPayrollBooks(ctx: RequestContext): Promise<{ readonly items: PayrollBook[] }> {
    await assertPayrollRead(ctx, 'ErpBook');
    return runInTenantReadContext(ctx, async (db) => {
        const rows = await db.erpBook.findMany({
            where: { tenantId: ctx.tenantId }, orderBy: [{ code: 'asc' }], select: { id: true, code: true, entityLabel: true }, take: PAYROLL_BOOKS_MAX,
        });
        return { items: rows.map((b) => ({ id: b.id, code: b.code, name: b.entityLabel })) };
    });
}

export interface PayRunComparison {
    readonly periodCode: string;
    readonly previousPeriodCode: string;
    readonly now: PayslipTotals;
    readonly previous: PayslipTotals;
    readonly people: Array<FiguresChange & { readonly employmentId: string; readonly employmentNumber: string; readonly name: string | null }>;
}

/** Everybody in the run against what the month before came to, its corrections included. */
export async function compareErpPayRunWithLastMonth(ctx: RequestContext, runId: string): Promise<PayRunComparison> {
    await assertPayrollRead(ctx, 'ErpPayRun', runId);
    return runInTenantReadContext(ctx, async (db) => {
        const run = await readPayRunInTx(db, ctx, runId);
        const slips = await readSlipsInTx(db, ctx.tenantId, run.id);
        const previousPeriodCode = monthOfDay(addCalendarDays(payMonth(run.periodCode).startsOn, -1));
        const ids = slips.map((s) => s.employmentId);
        const before = await effectiveFiguresInTx(db, ctx.tenantId, run.bookId, ids, [previousPeriodCode]);
        const people = await peopleInTx(db, ctx.tenantId, ids);
        const shown = holdsMedicalView(ctx) ? (change: FiguresChange) => change : withoutSicknessChanges;
        await recordPayRead(db, ctx, 'ErpPayRun', run.id);
        return {
            periodCode: run.periodCode, previousPeriodCode,
            now: totalsOf(slips.flatMap((s) => s.figures ?? [])), previous: totalsOf([...before.values()]),
            people: byNumber(slips.map((s) => ({
                employmentId: s.employmentId, employmentNumber: people.get(s.employmentId)?.number ?? '', name: people.get(s.employmentId)?.name ?? null,
                ...shown(compareFigures(s.figures, before.get(figuresKey(s.employmentId, previousPeriodCode)) ?? null)),
            }))),
        };
    }, PAY_RUN_TX);
}
