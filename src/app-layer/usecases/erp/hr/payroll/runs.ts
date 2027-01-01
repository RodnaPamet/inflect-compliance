/**
 * Preparing a month's payroll and its corrections (Inflect Business P23).
 *
 * A run freezes the approved month, works everybody out and stores both in one
 * transaction. What it read is never changed: a run with a mistake in its
 * source is discarded and prepared again, and once it is approved and posted
 * a correction carries only the difference, under the rules of the month that
 * was worked, whenever the correction is made.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { ERP_PAYROLL_PREPARE_ACTIVE } from '@/lib/erp/payroll/brakes';
import { monthOfDay } from '@/lib/erp/payroll/deadlines';
import { payrollEngineOf } from '@/lib/erp/payroll/rulesets';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { assertErpCommandId } from '../../policy';
import { actorId, lockTimeMonthsInTx, requireDay } from '../records';
import { calculateSlip, correctionSlips, runInputsHash, runResultsHash, runRulesInTx, runTotals, type RunRules, type RunSlip } from './calculation';
import { asPayrollRefusal, assertPayrollPrepare, lockPayrollInTx } from './gate';
import { approvedMonthInTx, freezePayrollInputsInTx, payMonth, type ApprovedMonth, type PayMonth } from './inputs';
import { assertPostingMapInTx, assertVoucherAccountInTx } from './posting-maps';
import { approvedAmountsInTx, payRunReceipt, payRunSelect, slipData, type PayRunReceipt, type PayRunRow } from './run-records';
import { invalidField, readPayrollBookInTx, requireMonth } from './setup';

/** A month of the largest employer is read, worked out and written in one transaction. */
export const PAY_RUN_TX = { timeout: 120_000 } as const;
const NOTE_MAX = 2_000;

export interface PreparePayRunInput {
    readonly bookId: string;
    /** The service month, `YYYY-MM`. */
    readonly periodCode: string;
    /** When net pay is due to be paid. */
    readonly paymentOn: string;
    /** When income tax is withheld: declarations file tax under this month. */
    readonly withholdingOn: string;
    /** The journal's date. The month's last day for a regular run, the payment day for a correction. */
    readonly accrualOn?: string;
    readonly note?: string | null;
    readonly commandId: string;
}

interface Asked {
    readonly bookId: string;
    readonly month: PayMonth;
    readonly accrualOn: string;
    readonly paymentOn: string;
    readonly withholdingOn: string;
    readonly note: string | null;
    readonly commandId: string;
}

export function payrollNote(value: string | null | undefined, field: string): string | null {
    const text = value == null ? '' : sanitizePlainText(value).trim();
    if (text.length > NOTE_MAX) throw badRequest('A note has at most 2000 characters.', invalidField(field));
    return text === '' ? null : text;
}

function readAsked(input: PreparePayRunInput, runKind: PayRunRow['runKind']): Asked {
    const month = payMonth(requireMonth(input.periodCode, 'periodCode'));
    const paymentOn = requireDay(input.paymentOn, 'paymentOn');
    const withholdingOn = requireDay(input.withholdingOn, 'withholdingOn');
    const accrualOn = input.accrualOn === undefined ? (runKind === 'REGULAR' ? month.endsOn : paymentOn) : requireDay(input.accrualOn, 'accrualOn');
    for (const [field, day] of Object.entries({ paymentOn, withholdingOn, accrualOn })) {
        if (monthOfDay(day) < month.periodCode) {
            throw badRequest('The dates of a pay run are never before its month.', { reason: 'ERP_PAYROLL_DATES', field });
        }
    }
    return {
        bookId: input.bookId, month, accrualOn, paymentOn, withholdingOn, note: payrollNote(input.note, 'note'), commandId: assertErpCommandId(input.commandId),
    };
}

/** The run this command already made, or a refusal when the id was used for anything else. */
async function replayedInTx(db: PrismaTx, ctx: RequestContext, asked: Asked, runKind: PayRunRow['runKind']): Promise<PayRunReceipt | null> {
    const made = await db.erpPayRun.findFirst({ where: { tenantId: ctx.tenantId, commandId: asked.commandId }, select: payRunSelect });
    if (!made) return null;
    const same = made.bookId === asked.bookId && made.periodCode === asked.month.periodCode && made.runKind === runKind
        && dateAsDay(made.accrualOn) === asked.accrualOn && dateAsDay(made.paymentOn) === asked.paymentOn
        && dateAsDay(made.withholdingOn) === asked.withholdingOn && made.runNote === asked.note && made.preparedByUserId === ctx.userId;
    if (!same) throw new ConflictError('This command id was used for another pay run.', { reason: 'ERP_COMMAND_REUSED' });
    return payRunReceipt(made, true);
}

interface Prepared {
    readonly runKind: PayRunRow['runKind'];
    readonly sequence: number;
    readonly originalRunId: string | null;
    readonly rules: RunRules;
    readonly time: ApprovedMonth;
    readonly slips: readonly RunSlip[];
}

async function insertRunInTx(db: PrismaTx, ctx: RequestContext, asked: Asked, p: Prepared): Promise<PayRunReceipt> {
    const { tenantId } = ctx;
    const last = await db.erpPayRun.findFirst({ where: { tenantId, bookId: asked.bookId }, orderBy: { runNumber: 'desc' }, select: { runNumber: true } });
    const totals = runTotals(p.slips);
    await assertVoucherAccountInTx(db, tenantId, asked.bookId, totals.totals.voucherTaxMinor ?? 0);
    const inputsHash = runInputsHash({
        bookId: asked.bookId, periodCode: asked.month.periodCode, engine: payrollEngineOf(p.rules.ruleset), rulesetHash: p.rules.rulesetHash, profile: p.rules.profile,
        timeContentHash: p.time.contentHash,
    }, p.slips);
    // The payslips go in with the run, and only the id comes back: the audit
    // row of a write holds what it returned, and a total is somebody's wage.
    const { id } = await db.erpPayRun.create({
        data: {
            tenantId, bookId: asked.bookId, periodCode: asked.month.periodCode, runKind: p.runKind, runNumber: (last?.runNumber ?? 0) + 1,
            sequence: p.sequence, originalRunId: p.originalRunId,
            accrualOn: dayAsDate(asked.accrualOn), paymentOn: dayAsDate(asked.paymentOn), withholdingOn: dayAsDate(asked.withholdingOn),
            rulesetCode: p.rules.ruleset.code, rulesetHash: p.rules.rulesetHash, ruleReviewId: p.rules.ruleReviewId, profileId: p.rules.profileId,
            rulesJson: p.rules.ruleset as unknown as Prisma.InputJsonValue, profileJson: p.rules.profile as unknown as Prisma.InputJsonValue,
            timeRevision: p.time.revision, timeContentHash: p.time.contentHash, engineVersion: payrollEngineOf(p.rules.ruleset),
            inputsHash, resultsHash: runResultsHash(inputsHash, p.slips, totals),
            peopleCount: p.slips.length, isolatedCount: p.slips.filter((s) => s.figures === null).length,
            totalsJson: totals as unknown as Prisma.InputJsonValue, preparedByUserId: actorId(ctx), commandId: asked.commandId, runNote: asked.note,
            payslips: { createMany: { data: p.slips.map((s) => slipData(s)) } },
        },
        select: { id: true },
    });
    await logEvent(db, ctx, {
        action: 'ERP_PAY_RUN_PREPARED', entityType: 'ErpPayRun', entityId: id,
        detailsJson: {
            category: 'custom', event: 'erp_pay_run_prepared', bookId: asked.bookId, periodCode: asked.month.periodCode, runKind: p.runKind,
            originalRunId: p.originalRunId, timeRevision: p.time.revision, rulesetCode: p.rules.ruleset.code,
        },
    });
    return payRunReceipt(await db.erpPayRun.findUniqueOrThrow({ where: { id }, select: payRunSelect }));
}

type Prepare = (db: PrismaTx, asked: Asked) => Promise<Omit<Prepared, 'runKind'>>;

/** What both kinds share: the key, the brake, the locks, the replay and the write. */
async function prepare(ctx: RequestContext, input: PreparePayRunInput, runKind: PayRunRow['runKind'], build: Prepare): Promise<PayRunReceipt> {
    await assertPayrollPrepare(ctx);
    const asked = readAsked(input, runKind);
    return asPayrollRefusal(() => runInTenantContext(ctx, async (db) => {
        await lockTimeMonthsInTx(db, ctx.tenantId, asked.bookId);
        await lockPayrollInTx(db, ctx.tenantId, asked.bookId);
        const replayed = await replayedInTx(db, ctx, asked, runKind);
        if (replayed) return replayed;
        await readPayrollBookInTx(db, ctx, asked.bookId, true);
        if (!ERP_PAYROLL_PREPARE_ACTIVE) {
            throw new ConflictError('Preparing payroll is paused. Approved payslips stay readable.', { reason: 'ERP_PAYROLL_PREPARE_PAUSED' });
        }
        await assertPostingMapInTx(db, ctx.tenantId, asked.bookId);
        return insertRunInTx(db, ctx, asked, { runKind, ...(await build(db, asked)) });
    }, PAY_RUN_TX));
}

/** Freeze and work out a month. One live regular run per book and month. */
export async function prepareErpPayRun(ctx: RequestContext, input: PreparePayRunInput): Promise<PayRunReceipt> {
    return prepare(ctx, input, 'REGULAR', async (db, { bookId, month }) => {
        const { tenantId } = ctx;
        const live = await db.erpPayRun.findFirst({
            where: { tenantId, bookId, periodCode: month.periodCode, runKind: 'REGULAR', runStatus: { not: 'DISCARDED' } }, select: { id: true },
        });
        if (live) throw new ConflictError('This month already has a pay run.', { reason: 'ERP_PAYROLL_RUN_EXISTS', runId: live.id });
        const rules = await runRulesInTx(db, tenantId, bookId, month.periodCode);
        const time = await approvedMonthInTx(db, tenantId, bookId, month.periodCode);
        const inputs = await freezePayrollInputsInTx(db, tenantId, { bookId, month, ruleset: rules.ruleset, time, also: [] });
        if (inputs.length === 0) throw new ConflictError('Nobody is employed in this month.', { reason: 'ERP_PAYROLL_NOBODY_EMPLOYED' });
        return { sequence: 0, originalRunId: null, rules, time, slips: inputs.map((i) => calculateSlip(i, rules, null)) };
    });
}

/**
 * Work a posted month out again from its source as it is now, and keep only
 * the people whose pay changes. Somebody left out before starts from nothing.
 */
export async function prepareErpPayRunCorrection(ctx: RequestContext, input: PreparePayRunInput): Promise<PayRunReceipt> {
    return prepare(ctx, input, 'DELTA', async (db, { bookId, month }) => {
        const { tenantId } = ctx;
        const live = await db.erpPayRun.findMany({
            where: { tenantId, bookId, periodCode: month.periodCode, runStatus: { not: 'DISCARDED' } },
            orderBy: { sequence: 'desc' }, select: { id: true, runKind: true, runStatus: true, sequence: true, postedAt: true }, take: 1_000,
        });
        const original = live.find((r) => r.runKind === 'REGULAR');
        if (original?.runStatus !== 'APPROVED' || original.postedAt === null) {
            throw new ConflictError('A month is corrected once its pay run is approved and posted.', { reason: 'ERP_PAYROLL_NOTHING_POSTED' });
        }
        const open = live.find((r) => r.runStatus !== 'APPROVED');
        if (open) throw new ConflictError('Another correction of this month is not decided yet.', { reason: 'ERP_PAYROLL_CORRECTION_OPEN', runId: open.id });

        const rules = await runRulesInTx(db, tenantId, bookId, month.periodCode);
        const time = await approvedMonthInTx(db, tenantId, bookId, month.periodCode);
        const approved = await approvedAmountsInTx(db, tenantId, bookId, month.periodCode);
        const inputs = await freezePayrollInputsInTx(db, tenantId, { bookId, month, ruleset: rules.ruleset, time, also: [...approved.keys()] });
        const restated = inputs.map((i) => calculateSlip(i, rules, approved.get(i.employmentId) ?? []));
        const { changed, needsSpecialist } = correctionSlips(restated, approved);
        if (changed.length === 0) {
            throw needsSpecialist.length > 0
                ? new ConflictError('Everybody this correction would change needs a specialist.', { reason: 'ERP_PAYROLL_CORRECTION_NEEDS_SPECIALIST' })
                : new ConflictError('Nobody\'s pay changes in this month.', { reason: 'ERP_PAYROLL_NOTHING_TO_CORRECT' });
        }
        return { sequence: live[0].sequence + 1, originalRunId: original.id, rules, time, slips: [...changed, ...needsSpecialist] };
    });
}
