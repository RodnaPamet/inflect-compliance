/**
 * What the treasury phase will pay salaries from (Inflect Business P23, the
 * contract P21 reads). Reading takes the payroll key and the bank key, both
 * held by a person, because a row says who earns what and into which account.
 * Nothing here pays anybody.
 */
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import { ConflictError } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { ERP_PAYROLL_PAYOUT_ACTIVE } from '@/lib/erp/payroll/brakes';
import { holdsBankView, refuseHr } from '../policy';
import { lockTimeMonthsInTx } from '../records';
import { asPayrollRefusal, assertPayrollApprove, assertPayrollRead, lockPayrollInTx } from './gate';
import { PAY_RUN_PEOPLE_MAX } from './inputs';
import { salaryInstructionRowsInTx } from './instruction-rows';
import { readPayRunInTx, readSlipsInTx, recordPayRead, type PayRunRow } from './run-records';
import { PAY_RUN_TX } from './runs';
import { readPayrollBookInTx } from './setup';

export const SALARY_INSTRUCTIONS_CONTRACT = 'erp-salary-instructions/1';

export interface SalaryInstruction {
    /** The key a payment carries, so one instruction is paid at most once. */
    readonly instructionKey: string;
    readonly employmentId: string;
    /** Decimal text in euro, more than zero. */
    readonly amount: string;
    readonly iban: string;
    readonly payee: string;
    readonly payOn: string;
}

export interface SalaryInstructions {
    readonly contract: typeof SALARY_INSTRUCTIONS_CONTRACT;
    readonly runId: string;
    readonly periodCode: string;
    readonly runKind: 'REGULAR' | 'DELTA';
    readonly currency: 'EUR';
    readonly instructions: SalaryInstruction[];
    /** Owed pay, with no bank account recorded. */
    readonly missingBankDetails: readonly string[];
    /** Owed pay and an account recorded since, with no instruction yet. */
    readonly notInstructed: readonly string[];
    /** Paid too much before: settled by a person, never by a payment. */
    readonly recoveries: readonly string[];
}

function assertPayoutActive(): void {
    if (!ERP_PAYROLL_PAYOUT_ACTIVE) {
        throw new ConflictError('Paying salaries is paused. Approved payslips stay readable.', { reason: 'ERP_PAYROLL_PAYOUT_PAUSED' });
    }
}

function assertApproved(run: PayRunRow): void {
    if (run.runStatus !== 'APPROVED') {
        throw new ConflictError('Only an approved pay run has payment instructions.', { reason: 'ERP_PAYROLL_NOT_APPROVED' });
    }
}

async function planInTx(db: PrismaTx, tenantId: string, run: PayRunRow) {
    const plan = await salaryInstructionRowsInTx(db, tenantId, run, await readSlipsInTx(db, tenantId, run.id));
    const written = await db.erpSalaryInstruction.findMany({
        where: { tenantId, runId: run.id }, take: PAY_RUN_PEOPLE_MAX, orderBy: { instructionKey: 'asc' },
        select: { employmentId: true, instructionKey: true, instructionStatus: true, instructionAmount: true, instructionIban: true, instructionPayee: true, payOn: true },
    });
    const has = new Set(written.map((w) => w.employmentId));
    return {
        written, recoveries: plan.recoveries.map((r) => r.employmentId),
        missing: plan.rows.filter((r) => !has.has(r.employmentId)), missingBankDetails: plan.missingBankDetails.filter((id) => !has.has(id)),
    };
}

/** The instructions of one approved run. A correction's are its own differences, never the month again. */
export async function readSalaryInstructionsForPayment(ctx: RequestContext, input: { readonly runId: string }): Promise<SalaryInstructions> {
    await assertPayrollRead(ctx, 'ErpPayRun', input.runId);
    if (!holdsBankView(ctx)) await refuseHr(ctx, 'ErpPayRun', input.runId, 'ERP_BANK_VIEW_REQUIRED');
    assertPayoutActive();
    return runInTenantReadContext(ctx, async (db) => {
        const run = await readPayRunInTx(db, ctx, input.runId);
        assertApproved(run);
        const plan = await planInTx(db, ctx.tenantId, run);
        await recordPayRead(db, ctx, 'ErpPayRun', run.id);
        return {
            contract: SALARY_INSTRUCTIONS_CONTRACT, runId: run.id, periodCode: run.periodCode, runKind: run.runKind, currency: 'EUR',
            instructions: plan.written.filter((w) => w.instructionStatus === 'PREPARED').map((w) => ({
                instructionKey: w.instructionKey, employmentId: w.employmentId, amount: w.instructionAmount, iban: w.instructionIban,
                payee: w.instructionPayee, payOn: dateAsDay(w.payOn),
            })),
            missingBankDetails: plan.missingBankDetails, notInstructed: plan.missing.map((r) => r.employmentId), recoveries: plan.recoveries,
        };
    }, PAY_RUN_TX);
}

/** Write what approval could not: a bank account recorded since, or a pause since ended. Each person once. */
export async function completeErpSalaryInstructions(ctx: RequestContext, runId: string): Promise<{ readonly id: string; readonly written: boolean }> {
    await assertPayrollApprove(ctx, 'ErpPayRun', runId);
    assertPayoutActive();
    const bookId = (await runInTenantReadContext(ctx, (db) => readPayRunInTx(db, ctx, runId))).bookId;
    return asPayrollRefusal(() => runInTenantContext(ctx, async (db) => {
        await lockTimeMonthsInTx(db, ctx.tenantId, bookId);
        await lockPayrollInTx(db, ctx.tenantId, bookId);
        const run = await readPayRunInTx(db, ctx, runId);
        assertApproved(run);
        await readPayrollBookInTx(db, ctx, bookId, true);
        const { missing } = await planInTx(db, ctx.tenantId, run);
        if (missing.length === 0) return { id: run.id, written: false };
        // Nested, so the trail holds that it happened and never an amount or an account.
        await db.erpPayRun.update({ where: { id: run.id }, data: { salaryInstructions: { createMany: { data: missing } } }, select: { id: true } });
        await logEvent(db, ctx, {
            action: 'ERP_PAY_RUN_INSTRUCTIONS_COMPLETED', entityType: 'ErpPayRun', entityId: run.id,
            detailsJson: { category: 'custom', event: 'erp_pay_run_instructions_completed', bookId, periodCode: run.periodCode },
        });
        return { id: run.id, written: true };
    }, PAY_RUN_TX));
}
