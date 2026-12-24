/**
 * Submitting, discarding and approving a pay run (Inflect Business P23).
 *
 * Whoever prepared or submitted a run never approves it. The approval reads
 * the month's sources again, works the run out again from what was frozen,
 * compares every hash, asks every reconciliation (approval-check.ts), and only
 * then writes what is owed and to whom net pay goes.
 *
 * Each act repeats for whoever did it: asked again at the version it moved
 * from, it answers the run as that act left it. Anybody else gets the 409.
 */
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { dayAsDate } from '@/lib/erp/books';
import { liabilityDueOn } from '@/lib/erp/payroll/deadlines';
import { runLiabilities } from '@/lib/erp/payroll/posting';
import { erpStaleVersion } from '../../policy';
import { actorId, lockTimeMonthsInTx } from '../records';
import { holdsHrKey, refuseHr } from '../policy';
import { blockRefusal, contentBlockInTx, resultsChanged } from './approval-check';
import { enteredPayInTx } from './approver-inputs';
import { asPayrollRefusal, assertPayrollApprove, assertPayrollPrepare, lockPayrollInTx } from './gate';
import { salaryInstructionRowsInTx } from './instruction-rows';
import {
    isPaidByRunInTx, PAY_RUN_SHARED_TOTALS_MIN, payRunReceipt, payRunSelect, readPayRunInTx, readRunContentInTx, readSlipsInTx,
    runDates, type PayRunReceipt, type PayRunRow,
} from './run-records';
import { invalidField, readPayrollBookInTx, requireOneOf } from './setup';
import { PAY_RUN_TX, payrollNote } from './runs';
import { assertErpEffectsOpenInTx } from '../../cutover/authority';

export const PAY_RUN_DISCARD_CODES = ['SOURCE_CHANGED', 'SOURCE_WRONG', 'DATES_WRONG', 'RESULT_REFUSED', 'OTHER'] as const;
export type PayRunDiscardCode = (typeof PAY_RUN_DISCARD_CODES)[number];

interface LockedRun {
    readonly run: PayRunRow;
    /** The caller's own act already moved the run from the version they name. Nothing is written again. */
    readonly replayed: boolean;
}

/** The run under its book's locks, at the version the caller read, or as this very act by them left it. */
async function lockedRunInTx(
    db: PrismaTx, ctx: RequestContext, runId: string, expectedVersion: number, inEffect: (run: PayRunRow) => boolean,
): Promise<LockedRun> {
    const { bookId } = await readPayRunInTx(db, ctx, runId);
    await lockTimeMonthsInTx(db, ctx.tenantId, bookId);
    await lockPayrollInTx(db, ctx.tenantId, bookId);
    const run = await readPayRunInTx(db, ctx, runId);
    if (run.version === expectedVersion + 1 && inEffect(run)) return { run, replayed: true };
    if (run.version !== expectedVersion) throw erpStaleVersion('pay run', payRunReceipt(run));
    return { run, replayed: false };
}

const wrongStep = () => new ConflictError('This pay run is not at that step.', { reason: 'ERP_PAYROLL_RUN_STEP' });

export async function submitErpPayRun(ctx: RequestContext, runId: string, input: { readonly expectedVersion: number }): Promise<PayRunReceipt> {
    await assertPayrollPrepare(ctx, 'ErpPayRun', runId);
    return asPayrollRefusal(() => runInTenantContext(ctx, async (db) => {
        const { run, replayed } = await lockedRunInTx(
            db, ctx, runId, input.expectedVersion, (r) => r.runStatus === 'SUBMITTED' && r.submittedByUserId === ctx.userId,
        );
        if (replayed) return payRunReceipt(run, true);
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
        const { run, replayed } = await lockedRunInTx(db, ctx, runId, input.expectedVersion, (r) =>
            r.runStatus === 'DISCARDED' && r.decidedByUserId === ctx.userId && r.discardCode === discardCode && r.specialistNote === specialistNote);
        if (replayed) return payRunReceipt(run, true);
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
        const { run, replayed } = await lockedRunInTx(db, ctx, runId, input.expectedVersion, (r) =>
            r.runStatus === 'APPROVED' && r.decidedByUserId === ctx.userId && r.resultsHash === input.resultsHash);
        if (replayed) return payRunReceipt(run, true);
        if (run.runStatus !== 'SUBMITTED') throw wrongStep();
        const book = await readPayrollBookInTx(db, ctx, run.bookId, true);
        const slips = await readSlipsInTx(db, ctx.tenantId, run.id);
        const content = await readRunContentInTx(db, ctx.tenantId, run.id);
        const block = await contentBlockInTx(db, ctx, run, book.open, slips, content);
        if (block !== null) throw blockRefusal(block);
        const [isolated, smallGroup] = [run.isolatedCount > 0, run.peopleCount - run.isolatedCount < PAY_RUN_SHARED_TOTALS_MIN];
        if (isolated && input.acknowledgeIsolated !== true) {
            throw new ConflictError('Somebody is left out of this pay run for a specialist. Confirm that first.', { reason: 'ERP_PAYROLL_ISOLATED_NOT_ACKNOWLEDGED' });
        }
        if (smallGroup && input.acknowledgeSmallGroup !== true) {
            throw new ConflictError("This pay run pays so few people that everybody who may read the books can work out somebody's pay from its journal. Confirm that first.", { reason: 'ERP_PAYROLL_SMALL_GROUP_NOT_ACKNOWLEDGED' });
        }
        if (input.resultsHash !== run.resultsHash) throw resultsChanged();
        const approverIsPaid = await isPaidByRunInTx(db, ctx, run.id, actorId(ctx));
        const approverEnteredPay = await enteredPayInTx(db, ctx.tenantId, run, actorId(ctx), slips);
        const dates = runDates(run);
        const decidedAt = new Date();
        const instructions = (await salaryInstructionRowsInTx(db, ctx.tenantId, run, slips)).rows.map((r) => ({ ...r, createdAt: decidedAt }));
        await assertErpEffectsOpenInTx(db, ctx, { bookId: run.bookId, domain: 'PAYROLL', act: 'ISSUE' });
        // The run's row first, then what hangs on it: a guard admits each only on an approved run.
        await db.erpPayRun.update({
            where: { id: run.id, version: run.version },
            data: {
                runStatus: 'APPROVED', decidedByUserId: actorId(ctx), decidedAt, version: { increment: 1 },
                approverEnteredPay, isolatedAcknowledged: isolated, smallGroupAcknowledged: smallGroup,
                obligations: {
                    createMany: {
                        data: runLiabilities(content.totals).map((l) => {
                            const dueOn = liabilityDueOn(l.liability, dates);
                            return { tenantId: ctx.tenantId, ...l, dueOn: dueOn === null ? null : dayAsDate(dueOn) };
                        }),
                    },
                },
                ...(instructions.length > 0 ? { salaryInstructions: { createMany: { data: instructions } } } : {}),
            },
            select: { id: true },
        });
        await logEvent(db, ctx, {
            action: 'ERP_PAY_RUN_APPROVED', entityType: 'ErpPayRun', entityId: run.id,
            detailsJson: {
                // Nothing here says how many the run pays, or that it pays few: the run itself keeps what was confirmed.
                category: 'custom', event: 'erp_pay_run_approved', bookId: run.bookId, periodCode: run.periodCode, runKind: run.runKind, approverIsPaid,
                approverEnteredPay,
            },
        });
        return payRunReceipt(await db.erpPayRun.findUniqueOrThrow({ where: { id: run.id }, select: payRunSelect }));
    }, PAY_RUN_TX));
}
