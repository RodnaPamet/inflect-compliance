/**
 * Pay runs as they are stored, and the recalculation that proves one
 * (Inflect Business P23). Reading a run here decides no access: each caller
 * asks its own key first.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { canonicalJson } from '@/lib/canonical-json';
import { internal, notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import type { RunDates } from '@/lib/erp/payroll/deadlines';
import { amountsOfDelta, type PayAmounts } from '@/lib/erp/payroll/delta';
import { payrollRulesetHash } from '@/lib/erp/payroll/ruleset-hash';
import { payrollEngineOf } from '@/lib/erp/payroll/rulesets';
import type {
    PayrollEmployerProfile, PayrollInput, PayrollIsolation, PayrollRuleset, PayslipDelta, PayslipFigures,
} from '@/lib/erp/payroll/types';
import { isErpRecordId } from '../../policy';
import { ownEmployeeIdsInTx } from '../own';
import { calculateSlip, figuresHashOf, runInputsHash, runResultsHash, runTotals, type RunSlip } from './calculation';
import { PAY_RUN_PEOPLE_MAX } from './inputs';

/** Below this, a run's totals say what one person earns to whoever knows the other's pay. */
export const PAY_RUN_SHARED_TOTALS_MIN = 3;
/** Whether a run pays too few people for its totals to be shown without the pay key. */
export const paysTooFew = (run: { readonly peopleCount: number; readonly isolatedCount: number }) =>
    run.peopleCount - run.isolatedCount < PAY_RUN_SHARED_TOTALS_MIN;

export const payRunSelect = {
    id: true, bookId: true, periodCode: true, runKind: true, runNumber: true, sequence: true, originalRunId: true, runStatus: true,
    accrualOn: true, paymentOn: true, withholdingOn: true, rulesetCode: true, rulesetHash: true, ruleReviewId: true, profileId: true, postingMapId: true,
    timeRevision: true, timeContentHash: true, engineVersion: true, inputsHash: true, resultsHash: true, peopleCount: true,
    isolatedCount: true, preparedByUserId: true, preparedAt: true, submittedByUserId: true, submittedAt: true, decidedByUserId: true,
    decidedAt: true, discardCode: true, postedJournalId: true, postedAt: true, postedByUserId: true, commandId: true, runNote: true,
    specialistNote: true, approverEnteredPay: true, isolatedAcknowledged: true, smallGroupAcknowledged: true, version: true,
} satisfies Prisma.ErpPayRunSelect;
export type PayRunRow = Prisma.ErpPayRunGetPayload<{ select: typeof payRunSelect }>;

const runNotFound = () => notFound('Pay run not found.', { reason: 'ERP_HR_NOT_FOUND' });

export async function readPayRunInTx(db: PrismaTx, ctx: RequestContext, runId: string): Promise<PayRunRow> {
    const run = isErpRecordId(runId)
        ? await db.erpPayRun.findFirst({ where: { id: runId, tenantId: ctx.tenantId }, select: payRunSelect })
        : null;
    if (!run) throw runNotFound();
    return run;
}

/** Record that somebody read pay: which record, and never what it says. */
export async function recordPayRead(db: PrismaTx, ctx: RequestContext, entityType: 'ErpPayRun' | 'ErpPayslip' | 'ErpYearSettlement' | 'ErpYearStatement', entityId: string): Promise<void> {
    await logEvent(db, ctx, { action: 'ERP_PAY_READ', entityType, entityId, detailsJson: { category: 'access', event: 'erp_pay_read' } });
}

export function runDates(run: Pick<PayRunRow, 'runKind' | 'periodCode' | 'accrualOn' | 'paymentOn' | 'withholdingOn'>): RunDates {
    return {
        runKind: run.runKind, periodCode: run.periodCode, accrualOn: dateAsDay(run.accrualOn), paymentOn: dateAsDay(run.paymentOn),
        withholdingOn: dateAsDay(run.withholdingOn),
    };
}

/** What a write answers: never a figure, whose every read is recorded. */
export interface PayRunReceipt {
    readonly id: string;
    readonly runNumber: number;
    readonly status: PayRunRow['runStatus'];
    readonly version: number;
    /** The keyed hash an approval names. */
    readonly resultsHash: string;
    readonly replayed: boolean;
}

export function payRunReceipt(run: Pick<PayRunRow, 'id' | 'runNumber' | 'runStatus' | 'version' | 'resultsHash'>, replayed = false): PayRunReceipt {
    return { id: run.id, runNumber: run.runNumber, status: run.runStatus, version: run.version, resultsHash: run.resultsHash, replayed };
}

// ─── Payslips ────────────────────────────────────────────────────────

export const payslipSelect = {
    id: true, runId: true, employmentId: true, slipStatus: true, isolationCode: true, frozenInput: true, inputHash: true,
    payslipFigures: true, payslipDelta: true, figuresHash: true,
} satisfies Prisma.ErpPayslipSelect;
type PayslipRow = Prisma.ErpPayslipGetPayload<{ select: typeof payslipSelect }>;

export interface StoredSlip {
    readonly id: string;
    readonly runId: string;
    readonly employmentId: string;
    readonly input: PayrollInput | null;
    readonly inputHash: string | null;
    readonly figures: PayslipFigures | null;
    readonly delta: PayslipDelta | null;
    readonly figuresHash: string | null;
    readonly isolation: PayrollIsolation | null;
}

const parsed = <T>(text: string | null): T | null => (text === null ? null : (JSON.parse(text) as T));

export function storedSlip(row: PayslipRow): StoredSlip {
    return {
        id: row.id, runId: row.runId, employmentId: row.employmentId, inputHash: row.inputHash, figuresHash: row.figuresHash,
        input: parsed<PayrollInput>(row.frozenInput), figures: parsed<PayslipFigures>(row.payslipFigures),
        delta: parsed<PayslipDelta>(row.payslipDelta), isolation: row.isolationCode as PayrollIsolation | null,
    };
}

/** The stored form of one worked-out slip. Its workspace is the run's, which the relation itself names. */
export function slipData(s: RunSlip): Prisma.ErpPayslipCreateManyRunInput {
    return {
        employmentId: s.employmentId, slipStatus: s.figures === null ? 'ISOLATED' : 'CALCULATED', isolationCode: s.isolation,
        frozenInput: canonicalJson(s.input), inputHash: s.inputHash,
        payslipFigures: s.figures === null ? null : canonicalJson(s.figures),
        payslipDelta: s.delta === null ? null : canonicalJson(s.delta), figuresHash: s.figuresHash,
    };
}

export async function readSlipsInTx(db: PrismaTx, tenantId: string, runId: string): Promise<StoredSlip[]> {
    const rows = await db.erpPayslip.findMany({
        where: { tenantId, runId }, select: payslipSelect, orderBy: { employmentId: 'asc' }, take: PAY_RUN_PEOPLE_MAX + 1,
    });
    if (rows.length > PAY_RUN_PEOPLE_MAX) throw internal('A pay run holds more payslips than one run may.');
    return rows.map(storedSlip);
}

/** What the approved runs of a month gave each person, up to and not including one sequence. */
export async function approvedAmountsInTx(
    db: PrismaTx, tenantId: string, bookId: string, periodCode: string, beforeSequence?: number,
): Promise<Map<string, PayAmounts[]>> {
    const max = PAY_RUN_PEOPLE_MAX * 20;
    const rows = await db.erpPayslip.findMany({
        where: {
            tenantId, slipStatus: 'CALCULATED',
            run: { bookId, periodCode, runStatus: 'APPROVED', ...(beforeSequence === undefined ? {} : { sequence: { lt: beforeSequence } }) },
        },
        select: { ...payslipSelect, run: { select: { sequence: true } } },
        orderBy: [{ run: { sequence: 'asc' } }, { employmentId: 'asc' }],
        take: max + 1,
    });
    if (rows.length > max) throw internal('A month holds more payslips than one correction reads.');
    const out = new Map<string, PayAmounts[]>();
    for (const row of rows) {
        const { figures, delta } = storedSlip(row);
        if (figures === null) continue;
        const amounts = delta === null ? { totals: figures.totals, funds: figures.funds } : amountsOfDelta(delta);
        out.set(row.employmentId, [...(out.get(row.employmentId) ?? []), amounts]);
    }
    return out;
}

// ─── The recalculation ──────────────────────────────────────────

export interface RunContent {
    readonly rules: { readonly ruleset: PayrollRuleset; readonly profile: PayrollEmployerProfile };
    readonly totals: PayAmounts;
}

/** A run's totals as they were kept when it was prepared. */
export const payTotalsOf = (stored: unknown): PayAmounts => stored as PayAmounts;

/** The rules, the profile and the totals a run was prepared with, out of the run itself. */
export async function readRunContentInTx(db: PrismaTx, tenantId: string, runId: string): Promise<RunContent> {
    const row = await db.erpPayRun.findFirst({ where: { id: runId, tenantId }, select: { rulesJson: true, profileJson: true, totalsJson: true } });
    if (!row) throw runNotFound();
    return {
        rules: { ruleset: row.rulesJson as unknown as PayrollRuleset, profile: row.profileJson as unknown as PayrollEmployerProfile },
        totals: payTotalsOf(row.totalsJson),
    };
}

export interface RecalculatedSlip {
    readonly stored: StoredSlip;
    readonly again: RunSlip | null;
    readonly same: boolean;
}

export interface Recalculation {
    /** Every hash, every figure and every total is what it was. False over no payslip at all. */
    readonly same: boolean;
    readonly rulesSame: boolean;
    readonly totalsSame: boolean;
    readonly slips: readonly RecalculatedSlip[];
}

/** Work a run out again from its own frozen content, and compare everything. Writes nothing. */
export async function recalculateRunInTx(
    db: PrismaTx, tenantId: string, run: PayRunRow, slips: readonly StoredSlip[], content: RunContent,
): Promise<Recalculation> {
    const before = run.runKind === 'DELTA' ? await approvedAmountsInTx(db, tenantId, run.bookId, run.periodCode, run.sequence) : null;
    const compared = slips.map((stored): RecalculatedSlip => {
        if (stored.input === null) return { stored, again: null, same: stored.figures === null && stored.inputHash === null };
        const again = calculateSlip(stored.input, content.rules, before === null ? null : (before.get(stored.employmentId) ?? []));
        const storedFiguresHash = stored.figures === null ? null : figuresHashOf(stored.figures, stored.delta);
        return {
            stored, again,
            same: again.inputHash === stored.inputHash && again.figuresHash === stored.figuresHash
                && storedFiguresHash === stored.figuresHash && again.isolation === stored.isolation && stored.input.employmentId === stored.employmentId,
        };
    });
    const again = compared.flatMap((s) => (s.again === null ? [] : [s.again]));
    const rulesSame = payrollRulesetHash(content.rules.ruleset) === run.rulesetHash;
    const totals = runTotals(again);
    const inputsHash = runInputsHash({
        bookId: run.bookId, periodCode: run.periodCode, engine: payrollEngineOf(content.rules.ruleset), rulesetHash: run.rulesetHash, profile: content.rules.profile, timeContentHash: run.timeContentHash,
    }, again);
    const totalsSame = canonicalJson(totals) === canonicalJson(content.totals) && inputsHash === run.inputsHash
        && runResultsHash(inputsHash, again, totals) === run.resultsHash;
    return {
        rulesSame, totalsSame, slips: compared,
        same: compared.length > 0 && compared.length === run.peopleCount && rulesSame && totalsSame && compared.every((s) => s.same),
    };
}

/** Whether an employment is one member's own, by the rule that says whose record is whose. */
export async function isOwnEmploymentInTx(db: PrismaTx, ctx: RequestContext, employmentId: string, userId: string): Promise<boolean> {
    const own = await ownEmployeeIdsInTx(db, { ...ctx, userId });
    if (own.size === 0) return false;
    const row = await db.erpEmployment.findFirst({ where: { id: employmentId, tenantId: ctx.tenantId, employeeId: { in: [...own] } }, select: { id: true } });
    return row !== null;
}

/** Whether one member's own pay is in the run, by the rule that says whose record is whose. */
export async function isPaidByRunInTx(db: PrismaTx, ctx: RequestContext, runId: string, userId: string): Promise<boolean> {
    const own = await ownEmployeeIdsInTx(db, { ...ctx, userId });
    if (own.size === 0) return false;
    const slip = await db.erpPayslip.findFirst({
        where: { tenantId: ctx.tenantId, runId, employment: { employeeId: { in: [...own] } } }, select: { id: true },
    });
    return slip !== null;
}
