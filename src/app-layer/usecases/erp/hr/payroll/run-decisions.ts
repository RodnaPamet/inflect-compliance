/**
 * Submitting, discarding and approving a pay run (Inflect Business P23).
 *
 * Whoever prepared or submitted a run never approves it. The approval works
 * the run out again from what was frozen, compares every hash, asks every
 * reconciliation, and only then writes what is owed and to whom net pay goes.
 */
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { liabilityDueOn } from '@/lib/erp/payroll/deadlines';
import { planPayrollJournal, runLiabilities } from '@/lib/erp/payroll/posting';
import { declarationSource, reconcilePayRun, type PayrollCheck } from '@/lib/erp/payroll/reconcile';
import { erpStaleVersion } from '../../policy';
import { actorId, lockTimeMonthsInTx } from '../records';
import { holdsHrKey, refuseHr } from '../policy';
import { slipAmounts } from './calculation';
import { asPayrollRefusal, assertPayrollApprove, assertPayrollPrepare, lockPayrollInTx } from './gate';
import { salaryInstructionRowsInTx } from './instruction-rows';
import {
    isPaidByRunInTx, PAY_RUN_SHARED_TOTALS_MIN, payRunReceipt, payRunSelect, readPayRunInTx, readRunContentInTx, readSlipsInTx,
    recalculateRunInTx, runDates, type PayRunReceipt, type PayRunRow, type RunContent, type StoredSlip,
} from './run-records';
import { invalidField, readPayrollBookInTx, requireOneOf } from './setup';
import { PAY_RUN_TX, payrollNote } from './runs';

export const PAY_RUN_DISCARD_CODES = ['SOURCE_CHANGED', 'SOURCE_WRONG', 'DATES_WRONG', 'RESULT_REFUSED', 'OTHER'] as const;
export type PayRunDiscardCode = (typeof PAY_RUN_DISCARD_CODES)[number];

/** The run under its book's locks, at the version the caller read. */
async function lockedRunInTx(db: PrismaTx, ctx: RequestContext, runId: string, expectedVersion: number): Promise<PayRunRow> {
    const { bookId } = await readPayRunInTx(db, ctx, runId);
    await lockTimeMonthsInTx(db, ctx.tenantId, bookId);
    await lockPayrollInTx(db, ctx.tenantId, bookId);
    const run = await readPayRunInTx(db, ctx, runId);
    if (run.version !== expectedVersion) throw erpStaleVersion('pay run', payRunReceipt(run));
    return run;
}

const wrongStep = () => new ConflictError('This pay run is not at that step.', { reason: 'ERP_PAYROLL_RUN_STEP' });

/** Whether the month's time is still the approval the run was worked out from. */
export async function timeStillStandsInTx(db: PrismaTx, tenantId: string, run: PayRunRow): Promise<boolean> {
    const last = await db.erpTimeMonthApproval.findFirst({
        where: { tenantId, bookId: run.bookId, periodCode: run.periodCode }, orderBy: { revision: 'desc' },
        select: { revision: true, approvalStatus: true, contentHash: true },
    });
    return last?.approvalStatus === 'APPROVED' && last.revision === run.timeRevision && last.contentHash === run.timeContentHash;
}

export async function submitErpPayRun(ctx: RequestContext, runId: string, input: { readonly expectedVersion: number }): Promise<PayRunReceipt> {
    await assertPayrollPrepare(ctx, 'ErpPayRun', runId);
    return asPayrollRefusal(() => runInTenantContext(ctx, async (db) => {
        const run = await lockedRunInTx(db, ctx, runId, input.expectedVersion);
        if (run.runStatus !== 'PREPARED') throw wrongStep();
        await readPayrollBookInTx(db, ctx, run.bookId, true);
        await db.erpPayRun.update({
            where: { id: run.id, version: run.version },
            data: { runStatus: 'SUBMITTED', submittedByUserId: actorId(ctx), submittedAt: new Date(), version: { increment: 1 } },
            select: { id: true },
        });
        await logEvent(db, ctx, {
            action: 'ERP_PAY_RUN_SUBMITTED', entityType: 'ErpPayRun', entityId: run.id,
            detailsJson: { category: 'custom', event: 'erp_pay_run_submitted', bookId: run.bookId, periodCode: run.periodCode },
        });
        return payRunReceipt(await readPayRunInTx(db, ctx, run.id));
    }, PAY_RUN_TX));
}

export interface DiscardPayRunInput {
    readonly expectedVersion: number;
    readonly discardCode: PayRunDiscardCode;
    /** Required with `OTHER`. */
    readonly note?: string | null;
}

/** Put a run aside before it is approved. By whoever prepares payroll or whoever approves it. */
export async function discardErpPayRun(ctx: RequestContext, runId: string, input: DiscardPayRunInput): Promise<PayRunReceipt> {
    await (holdsHrKey(ctx, 'payroll_approve') ? assertPayrollApprove : assertPayrollPrepare)(ctx, 'ErpPayRun', runId);
    const discardCode = requireOneOf(input.discardCode, PAY_RUN_DISCARD_CODES, 'discardCode');
    const specialistNote = payrollNote(input.note, 'note');
    if (discardCode === 'OTHER' && specialistNote === null) throw badRequest('Say why in a note.', invalidField('note'));
    return asPayrollRefusal(() => runInTenantContext(ctx, async (db) => {
        const run = await lockedRunInTx(db, ctx, runId, input.expectedVersion);
        if (run.runStatus !== 'PREPARED' && run.runStatus !== 'SUBMITTED') throw wrongStep();
        await db.erpPayRun.update({
            where: { id: run.id, version: run.version },
            data: {
                runStatus: 'DISCARDED', decidedByUserId: actorId(ctx), decidedAt: new Date(), discardCode, specialistNote, version: { increment: 1 },
            },
            select: { id: true },
        });
        await logEvent(db, ctx, {
            action: 'ERP_PAY_RUN_DISCARDED', entityType: 'ErpPayRun', entityId: run.id,
            detailsJson: { category: 'custom', event: 'erp_pay_run_discarded', bookId: run.bookId, periodCode: run.periodCode, discardCode },
        });
        return payRunReceipt(await readPayRunInTx(db, ctx, run.id));
    }, PAY_RUN_TX));
}

export interface PayRunReconciliation {
    readonly ok: boolean;
    readonly checks: readonly PayrollCheck[];
}

/** Payslips, run, liabilities, journal and declarations, held against each other. */
export function reconcileStoredRun(run: PayRunRow, slips: readonly StoredSlip[], content: RunContent): PayRunReconciliation {
    const amounts = slipAmounts(slips);
    const { totals } = content;
    const dates = { periodCode: run.periodCode, withholdingOn: dateAsDay(run.withholdingOn) };
    return reconcilePayRun({
        slips: amounts, run: totals, liabilities: runLiabilities(totals), journal: planPayrollJournal(totals, run.periodCode),
        declarations: declarationSource(amounts, totals, dates), ...dates,
    });
}

export interface ApprovePayRunInput {
    readonly expectedVersion: number;
    /** The hash of the figures the approver was shown. */
    readonly resultsHash: string;
    /** Somebody was left out for a specialist, and is not paid by this run. */
    readonly acknowledgeIsolated?: boolean;
    /** The run pays so few people that its journal says what somebody earns. */
    readonly acknowledgeSmallGroup?: boolean;
}

/** Refuse somebody who prepared or submitted the run. In a read of its own, so the denial is recorded either way. */
async function assertSecondPerson(ctx: RequestContext, runId: string): Promise<void> {
    const run = await runInTenantReadContext(ctx, (db) => readPayRunInTx(db, ctx, runId));
    if (run.preparedByUserId === ctx.userId || run.submittedByUserId === ctx.userId) {
        await refuseHr(ctx, 'ErpPayRun', runId, 'ERP_PAYROLL_SAME_PERSON');
    }
}

export async function approveErpPayRun(ctx: RequestContext, runId: string, input: ApprovePayRunInput): Promise<PayRunReceipt> {
    await assertPayrollApprove(ctx, 'ErpPayRun', runId);
    await assertSecondPerson(ctx, runId);
    return asPayrollRefusal(() => runInTenantContext(ctx, async (db) => {
        const run = await lockedRunInTx(db, ctx, runId, input.expectedVersion);
        if (run.runStatus !== 'SUBMITTED') throw wrongStep();
        await readPayrollBookInTx(db, ctx, run.bookId, true);
        if (run.peopleCount === run.isolatedCount) {
            throw new ConflictError('Everybody in this pay run needs a specialist, so there is nothing to approve.', { reason: 'ERP_PAYROLL_NOBODY_CALCULATED' });
        }
        if (run.isolatedCount > 0 && input.acknowledgeIsolated !== true) {
            throw new ConflictError('Somebody is left out of this pay run for a specialist. Confirm that first.', { reason: 'ERP_PAYROLL_ISOLATED_NOT_ACKNOWLEDGED' });
        }
        if (run.peopleCount - run.isolatedCount < PAY_RUN_SHARED_TOTALS_MIN && input.acknowledgeSmallGroup !== true) {
            throw new ConflictError("This pay run pays so few people that its journal can show somebody's pay. Confirm that first.", { reason: 'ERP_PAYROLL_SMALL_GROUP_NOT_ACKNOWLEDGED' });
        }
        if (!(await timeStillStandsInTx(db, ctx.tenantId, run))) {
            throw new ConflictError('The approved time of this month changed since this pay run was prepared. Discard it and prepare it again.', { reason: 'ERP_PAYROLL_SOURCE_CHANGED' });
        }
        const slips = await readSlipsInTx(db, ctx.tenantId, run.id);
        const content = await readRunContentInTx(db, ctx.tenantId, run.id);
        const again = await recalculateRunInTx(db, ctx.tenantId, run, slips, content);
        if (input.resultsHash !== run.resultsHash || !again.same) {
            throw new ConflictError('The results of this pay run are not what was prepared.', { reason: 'ERP_PAYROLL_RESULTS_CHANGED' });
        }
        const reconciled = reconcileStoredRun(run, slips, content);
        if (!reconciled.ok) {
            throw new ConflictError('This pay run does not reconcile.', {
                reason: 'ERP_PAYROLL_NOT_RECONCILED', checks: reconciled.checks.filter((c) => !c.ok).map((c) => c.code),
            });
        }
        const approverIsPaid = await isPaidByRunInTx(db, ctx, run.id, actorId(ctx));
        const dates = runDates(run);
        const instructions = await salaryInstructionRowsInTx(db, ctx.tenantId, run, slips);
        // The run's row first, then what hangs on it: a guard admits each only on an approved run.
        await db.erpPayRun.update({
            where: { id: run.id, version: run.version },
            data: {
                runStatus: 'APPROVED', decidedByUserId: actorId(ctx), decidedAt: new Date(), version: { increment: 1 },
                obligations: {
                    createMany: {
                        data: runLiabilities(content.totals).map((l) => {
                            const dueOn = liabilityDueOn(l.liability, dates);
                            return { tenantId: ctx.tenantId, ...l, dueOn: dueOn === null ? null : dayAsDate(dueOn) };
                        }),
                    },
                },
                ...(instructions.rows.length > 0 ? { salaryInstructions: { createMany: { data: instructions.rows } } } : {}),
            },
            select: { id: true },
        });
        await logEvent(db, ctx, {
            action: 'ERP_PAY_RUN_APPROVED', entityType: 'ErpPayRun', entityId: run.id,
            detailsJson: {
                category: 'custom', event: 'erp_pay_run_approved', bookId: run.bookId, periodCode: run.periodCode, runKind: run.runKind, approverIsPaid,
                isolatedAcknowledged: input.acknowledgeIsolated === true, smallGroupAcknowledged: input.acknowledgeSmallGroup === true,
            },
        });
        return payRunReceipt(await db.erpPayRun.findUniqueOrThrow({ where: { id: run.id }, select: payRunSelect }));
    }, PAY_RUN_TX));
}
