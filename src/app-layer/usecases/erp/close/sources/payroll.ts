/**
 * A month's payroll beside the ledger (Inflect Business P23): the approved
 * pay runs accrued in it, against what the month's payroll journals moved on
 * the accounts each run was approved with.
 *
 * A month with a pay run in ERP is read from its runs, and nobody states its
 * balance. Only a month with none, in a company that runs payroll elsewhere,
 * keeps the stated balance; while it has people and no statement it says its
 * payroll is missing. A month where nothing was read does not apply: it is
 * never said to match.
 *
 * Every reading here is for people who may not see pay: the amounts of a
 * month with a run of too few people are withheld, and only a keyed digest of
 * them reaches the watermark. `revealPayrollReadingInTx` shows them to a
 * holder of the pay key, on screen only and on record.
 *
 * A run that left somebody out is named by its number, as a warning: who and
 * how many are read in payroll. It holds nothing, because a person may be paid
 * outside ERP.
 */
import type { RequestContext } from '@/app-layer/types';
import { canonicalJson } from '@/lib/canonical-json';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, internal } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import type { CloseSourceReading } from '@/lib/erp/close/contract';
import { payrollFigures, type PayrollAccountCodes, type PayrollRunOwed } from '@/lib/erp/close/payroll';
import { blockersOf, closeReading, withholdFigure, withWarnings } from '@/lib/erp/close/readings';
import { PAYROLL_POSTING_ROLES } from '@/lib/erp/payroll/posting';
import { keyedChangeDigest } from '@/lib/security/encryption';
import { employedInMonth } from '../../hr/payroll/inputs';
import { pinnedPostingMapInTx } from '../../hr/payroll/posting-maps';
import { paysTooFew, recordPayRead } from '../../hr/payroll/run-records';
import { holdsPayrollView } from '../../hr/policy';
import type { CloseScope } from '../scope';
import { readExternalSourceInTx } from './external';

/** More runs than one month holds. */
const RUNS_MAX = 100;
const ACCOUNTS_MAX = 2000;

/** The runs that make a month one ERP pays: of the month, or accrued in it. A discarded one is no run. */
const runsOfMonth = (scope: Pick<CloseScope, 'tenantId' | 'bookId' | 'periodCode' | 'startsOn' | 'endsOn'>) => ({
    tenantId: scope.tenantId, bookId: scope.bookId, runStatus: { not: 'DISCARDED' as const },
    OR: [{ periodCode: scope.periodCode }, { accrualOn: { gte: scope.startsOn, lte: scope.endsOn } }],
});

/** Whether ERP itself runs the month's payroll, so that nobody states its balance. */
export async function monthHasPayRunInTx(db: PrismaTx, month: Parameters<typeof runsOfMonth>[0]): Promise<boolean> {
    return (await db.erpPayRun.findFirst({ where: runsOfMonth(month), select: { id: true } })) !== null;
}

/** What the month's posted payroll journals moved per account code, a debit positive; one taken back by hand counts back. */
async function bookedInTx(db: PrismaTx, scope: CloseScope): Promise<Map<string, bigint>> {
    const source = { is: { subledger: 'PAYROLL' as const } };
    const groups = await db.erpJournalLine.groupBy({
        by: ['accountId'],
        where: {
            tenantId: scope.tenantId, bookId: scope.bookId,
            journal: {
                bookId: scope.bookId, status: 'POSTED', currency: scope.currency, entryDate: { gte: scope.startsOn, lte: scope.endsOn },
                OR: [{ source }, { reverses: { is: { source } } }],
            },
        },
        _sum: { debitMinor: true, creditMinor: true }, orderBy: { accountId: 'asc' }, take: ACCOUNTS_MAX,
    });
    // Every account with a posting by the month's end is in the scope's ledger.
    const codes = new Map(scope.ledger.map((l) => [l.accountId, l.accountCode]));
    return new Map(groups.map((g) => [codes.get(g.accountId) ?? g.accountId, BigInt(g._sum.debitMinor ?? 0) - BigInt(g._sum.creditMinor ?? 0)]));
}

interface PayrollMonth {
    /** What the public reading says. */
    readonly reading: CloseSourceReading;
    /** The same figures with every amount. */
    readonly open: CloseSourceReading['figures'];
    readonly runIds: readonly string[];
}

async function readPayrollMonthInTx(db: PrismaTx, scope: CloseScope): Promise<PayrollMonth | null> {
    const { tenantId, bookId, periodCode } = scope;
    const runs = await db.erpPayRun.findMany({
        where: runsOfMonth(scope), orderBy: [{ periodCode: 'asc' }, { sequence: 'asc' }, { id: 'asc' }], take: RUNS_MAX + 1,
        select: {
            id: true, bookId: true, periodCode: true, runNumber: true, runKind: true, runStatus: true, sequence: true, accrualOn: true, postingMapId: true, peopleCount: true, isolatedCount: true,
            obligations: { select: { liability: true, employerMinor: true, employeeMinor: true }, orderBy: { liability: 'asc' }, take: 20 },
        },
    });
    if (runs.length === 0) return null;
    if (runs.length > RUNS_MAX) {
        throw new ConflictError('This month holds more pay runs than one close reads.', { reason: 'ERP_CLOSE_TOO_LARGE', max: RUNS_MAX });
    }
    const accrued = runs.filter((r) => r.accrualOn >= scope.startsOn && r.accrualOn <= scope.endsOn);
    const approved = accrued.filter((r) => r.runStatus === 'APPROVED');
    const waiting = accrued.filter((r) => r.runStatus !== 'APPROVED');
    const regular = runs.some((r) => r.runKind === 'REGULAR' && r.runStatus === 'APPROVED' && r.periodCode === periodCode);

    const maps = new Map<string, PayrollAccountCodes>();
    for (const run of approved) {
        if (run.postingMapId === null || maps.has(run.postingMapId)) continue;
        const map = await pinnedPostingMapInTx(db, tenantId, run); // guardrail-allow: n+1 — one map per change of accounts within a month, almost always one.
        if (map) maps.set(run.postingMapId, Object.fromEntries(PAYROLL_POSTING_ROLES.flatMap((role) => (map.accounts[role] === null ? [] : [[role, map.accounts[role].code]]))) as PayrollAccountCodes);
    }
    // Approval writes every liability, the zero ones too. A run with none was not read, and must never read as matching.
    if (approved.some((r) => r.obligations.length === 0)) throw internal('An approved pay run holds no liabilities.');
    const owed: PayrollRunOwed[] = approved.map((r) => ({ accounts: r.postingMapId === null ? null : (maps.get(r.postingMapId) ?? null), obligations: r.obligations }));
    const booked = await bookedInTx(db, scope);
    const payrollAccounts = new Set(scope.ledger.filter((l) => l.controlKind === 'PAYROLL').map((l) => l.accountCode));
    const open = payrollFigures(scope.currency, owed, booked, payrollAccounts);
    const figures = approved.some(paysTooFew) ? open.map(withholdFigure) : open;

    const blockers = [
        ...(!regular && (await somebodyEmployedInTx(db, scope)) ? [{ code: 'PAYROLL_MISSING' }] : []),
        ...blockersOf('PAY_RUN_NOT_APPROVED', waiting.map((r) => `${r.periodCode}/${r.runNumber}`)),
    ];
    const reading = closeReading('PAYROLL', open.length > 0 || blockers.length > 0, figures, blockers, {
        runs: approved.map((r) => r.id),
        // The amounts themselves would be guessed from a plain hash of so few of them.
        amounts: keyedChangeDigest('erp-close-payroll/1', canonicalJson({ bookId, periodCode, open })),
    });
    const leftOut = blockersOf('PAY_RUN_PEOPLE_LEFT_OUT', (await runsLeavingOutInTx(db, tenantId, approved)).map((r) => `${r.periodCode}/${r.runNumber}`));
    return { reading: withWarnings({ ...reading, readFrom: 'PAY_RUNS' as const }, leftOut), open, runIds: approved.map((r) => r.id) };
}

/** The approved runs that left somebody out whom no later approved run of the same month worked out. */
async function runsLeavingOutInTx<R extends { readonly id: string; readonly bookId: string; readonly periodCode: string; readonly sequence: number; readonly isolatedCount: number }>(
    db: PrismaTx, tenantId: string, approved: readonly R[],
): Promise<R[]> {
    const partial = approved.filter((r) => r.isolatedCount > 0);
    if (partial.length === 0) return [];
    const left = await db.erpPayslip.findMany({
        where: { tenantId, slipStatus: 'ISOLATED', runId: { in: partial.map((r) => r.id) } }, select: { runId: true, employmentId: true },
        orderBy: { id: 'asc' }, take: partial.reduce((sum, r) => sum + r.isolatedCount, 0),
    });
    const later = await db.erpPayRun.findMany({
        where: { tenantId, bookId: partial[0].bookId, periodCode: { in: partial.map((r) => r.periodCode) }, runStatus: 'APPROVED', sequence: { gt: Math.min(...partial.map((r) => r.sequence)) } },
        orderBy: { sequence: 'asc' }, take: RUNS_MAX,
        select: { periodCode: true, sequence: true, payslips: { where: { slipStatus: 'CALCULATED', employmentId: { in: left.map((s) => s.employmentId) } }, select: { employmentId: true }, take: left.length } },
    });
    const workedOut = (run: R, employmentId: string) =>
        later.some((l) => l.periodCode === run.periodCode && l.sequence > run.sequence && l.payslips.some((s) => s.employmentId === employmentId));
    return partial.filter((r) => left.some((s) => s.runId === r.id && !workedOut(r, s.employmentId)));
}

async function somebodyEmployedInTx(db: PrismaTx, scope: CloseScope): Promise<boolean> {
    const month = employedInMonth({ startsOn: dateAsDay(scope.startsOn), endsOn: scope.endDay });
    return (await db.erpEmployment.findFirst({ where: { tenantId: scope.tenantId, bookId: scope.bookId, ...month }, select: { id: true } })) !== null;
}

export async function readPayrollSourceInTx(db: PrismaTx, scope: CloseScope): Promise<CloseSourceReading> {
    const month = await readPayrollMonthInTx(db, scope);
    if (month) return month.reading;
    return readExternalSourceInTx(db, scope, 'PAYROLL', { owed: (await somebodyEmployedInTx(db, scope)) ? 'PAYROLL_MISSING' : null });
}

/**
 * The reading with the amounts it withheld, for a person holding the pay key,
 * each run recorded as read. The same reading for anybody else, and never the
 * one that is signed, frozen or named in a refusal.
 */
export async function revealPayrollReadingInTx<R extends Pick<CloseSourceReading, 'figures' | 'watermark'>>(
    db: PrismaTx, ctx: RequestContext, scope: CloseScope, reading: R,
): Promise<R> {
    if (!holdsPayrollView(ctx) || !reading.figures.some((f) => f.withheld)) return reading;
    const month = await readPayrollMonthInTx(db, scope);
    if (!month || month.reading.watermark !== reading.watermark) return reading;
    for (const id of month.runIds) await recordPayRead(db, ctx, 'ErpPayRun', id);
    return { ...reading, figures: month.open };
}
