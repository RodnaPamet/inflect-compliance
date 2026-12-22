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
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { ERP_PAYROLL_PAYOUT_ACTIVE } from '@/lib/erp/payroll/brakes';
import { erpStaleVersion, isErpRecordId } from '../../policy';
import { holdsBankView, refuseHr } from '../policy';
import { actorId, lockTimeMonthsInTx } from '../records';
import { asPayrollRefusal, assertPayrollApprove, assertPayrollRead, lockPayrollInTx } from './gate';
import { PAY_RUN_PEOPLE_MAX } from './inputs';
import { salaryInstructionRowsInTx } from './instruction-rows';
import { isOwnEmploymentInTx, readPayRunInTx, readSlipsInTx, recordPayRead, type PayRunRow } from './run-records';
import { PAY_RUN_TX } from './runs';
import { invalidField, readPayrollBookInTx, requireOneOf } from './setup';

export const SALARY_INSTRUCTIONS_CONTRACT = 'erp-salary-instructions/1';

/** Why an instruction is withdrawn. A salary paid another way is not a reason here: that is a payment to record, not an instruction to repeat. */
export const SALARY_INSTRUCTION_WITHDRAWAL_CODES = ['WRONG_ACCOUNT', 'WRONG_AMOUNT', 'OTHER_SPECIALIST'] as const;
export type SalaryInstructionWithdrawalCode = (typeof SALARY_INSTRUCTION_WITHDRAWAL_CODES)[number];

export interface SalaryInstruction {
    readonly id: string;
    /** A withdrawal names it. */
    readonly version: number;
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
    /** Owed pay that a later approved run of the month asks for. */
    readonly laterRun: readonly string[];
    /** Owed more than their standing instruction of this run: withdraw it, then complete. */
    readonly withdrawFirst: readonly string[];
    /** Asked for too much: settled by a person, never by a payment. */
    readonly recoveries: readonly string[];
    /** Taken back before they were paid, for the record. */
    readonly withdrawn: ReadonlyArray<{ readonly instructionKey: string; readonly employmentId: string; readonly withdrawalCode: SalaryInstructionWithdrawalCode; readonly withdrawnAt: string }>;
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

const planInTx = async (db: PrismaTx, tenantId: string, run: PayRunRow) =>
    salaryInstructionRowsInTx(db, tenantId, run, await readSlipsInTx(db, tenantId, run.id));

/** More than one per person only by withdrawal, so a run never holds more than this. */
const RUN_INSTRUCTIONS_MAX = PAY_RUN_PEOPLE_MAX * 10;

/** The instructions of one approved run. A correction's ask for what the month still owes, never for the month again. */
export async function readSalaryInstructionsForPayment(ctx: RequestContext, input: { readonly runId: string }): Promise<SalaryInstructions> {
    await assertPayrollRead(ctx, 'ErpPayRun', input.runId);
    if (!holdsBankView(ctx)) await refuseHr(ctx, 'ErpPayRun', input.runId, 'ERP_BANK_VIEW_REQUIRED');
    assertPayoutActive();
    return runInTenantReadContext(ctx, async (db) => {
        const run = await readPayRunInTx(db, ctx, input.runId);
        assertApproved(run);
        const plan = await planInTx(db, ctx.tenantId, run);
        const written = await db.erpSalaryInstruction.findMany({
            where: { tenantId: ctx.tenantId, runId: run.id }, take: RUN_INSTRUCTIONS_MAX, orderBy: { instructionKey: 'asc' },
            select: {
                id: true, version: true, employmentId: true, instructionKey: true, instructionStatus: true, instructionAmount: true,
                instructionIban: true, instructionPayee: true, payOn: true, withdrawalCode: true, withdrawnAt: true,
            },
        });
        await recordPayRead(db, ctx, 'ErpPayRun', run.id);
        return {
            contract: SALARY_INSTRUCTIONS_CONTRACT, runId: run.id, periodCode: run.periodCode, runKind: run.runKind, currency: 'EUR',
            instructions: written.filter((w) => w.instructionStatus === 'PREPARED').map((w) => ({
                id: w.id, version: w.version, instructionKey: w.instructionKey, employmentId: w.employmentId, amount: w.instructionAmount,
                iban: w.instructionIban, payee: w.instructionPayee, payOn: dateAsDay(w.payOn),
            })),
            missingBankDetails: plan.missingBankDetails, notInstructed: plan.rows.map((r) => r.employmentId), laterRun: plan.laterRun,
            withdrawFirst: plan.withdrawFirst, recoveries: plan.recoveries.map((r) => r.employmentId),
            withdrawn: written.flatMap((w) => (w.withdrawalCode === null || w.withdrawnAt === null ? [] : [{
                instructionKey: w.instructionKey, employmentId: w.employmentId, withdrawalCode: w.withdrawalCode, withdrawnAt: w.withdrawnAt.toISOString(),
            }])),
        };
    }, PAY_RUN_TX);
}

/**
 * Write what approval could not: a bank account recorded since, a pause since
 * ended, or an instruction since withdrawn. Each person's is written on the
 * newest approved run that holds them, for what the month still owes.
 */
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
        const { rows, laterRun, withdrawFirst } = await planInTx(db, ctx.tenantId, run);
        if (rows.length === 0 && laterRun.length > 0) {
            throw new ConflictError('A later approved pay run of this month holds these people. Complete the instructions there.', { reason: 'ERP_PAYROLL_INSTRUCTION_LATER_RUN' });
        }
        if (rows.length === 0 && withdrawFirst.length > 0) {
            throw new ConflictError('This pay run already has an instruction for less than is owed. Withdraw it first, then complete the instructions.', { reason: 'ERP_PAYROLL_INSTRUCTION_STANDS' });
        }
        if (rows.length === 0) return { id: run.id, written: false };
        // Nested, so the trail holds that it happened and never an amount or an account.
        await db.erpPayRun.update({ where: { id: run.id }, data: { salaryInstructions: { createMany: { data: rows } } }, select: { id: true } });
        await logEvent(db, ctx, {
            action: 'ERP_PAY_RUN_INSTRUCTIONS_COMPLETED', entityType: 'ErpPayRun', entityId: run.id,
            detailsJson: { category: 'custom', event: 'erp_pay_run_instructions_completed', bookId, periodCode: run.periodCode },
        });
        return { id: run.id, written: true };
    }, PAY_RUN_TX));
}

export interface WithdrawSalaryInstructionInput {
    readonly expectedVersion: number;
    readonly withdrawalCode: SalaryInstructionWithdrawalCode;
    /** Whoever withdraws it says it was not paid: the month then owes it again. */
    readonly confirmNotPaid: boolean;
}

export interface SalaryInstructionReceipt {
    readonly id: string;
    readonly status: 'PREPARED' | 'WITHDRAWN';
    readonly version: number;
}

/** Take back one prepared instruction that was not paid. What the month owes is then completed with a new one. */
export async function withdrawErpSalaryInstruction(
    ctx: RequestContext, runId: string, instructionId: string, input: WithdrawSalaryInstructionInput,
): Promise<SalaryInstructionReceipt> {
    await assertPayrollApprove(ctx, 'ErpPayRun', runId);
    const withdrawalCode = requireOneOf(input.withdrawalCode, SALARY_INSTRUCTION_WITHDRAWAL_CODES, 'withdrawalCode');
    if (input.confirmNotPaid !== true) throw badRequest('Confirm that this instruction was not paid.', invalidField('confirmNotPaid'));
    const { bookId } = await runInTenantReadContext(ctx, (db) => readPayRunInTx(db, ctx, runId));
    return asPayrollRefusal(() => runInTenantContext(ctx, async (db) => {
        await lockPayrollInTx(db, ctx.tenantId, bookId);
        const run = await readPayRunInTx(db, ctx, runId);
        const found = isErpRecordId(instructionId)
            ? await db.erpSalaryInstruction.findFirst({
                where: { id: instructionId, tenantId: ctx.tenantId, runId: run.id }, select: { id: true, version: true, instructionStatus: true, employmentId: true },
            })
            : null;
        if (!found) throw notFound('Payment instruction not found.', { reason: 'ERP_HR_NOT_FOUND' });
        if (found.version !== input.expectedVersion) {
            throw erpStaleVersion('payment instruction', { id: found.id, status: found.instructionStatus, version: found.version });
        }
        if (found.instructionStatus !== 'PREPARED') {
            throw new ConflictError('This payment instruction was already withdrawn.', { reason: 'ERP_PAYROLL_INSTRUCTION_STEP' });
        }
        await db.erpSalaryInstruction.update({
            where: { id: found.id, version: found.version },
            data: { instructionStatus: 'WITHDRAWN', withdrawalCode, withdrawnByUserId: actorId(ctx), withdrawnAt: new Date(), version: { increment: 1 } },
            select: { id: true },
        });
        await logEvent(db, ctx, {
            action: 'ERP_SALARY_INSTRUCTION_WITHDRAWN', entityType: 'ErpSalaryInstruction', entityId: found.id,
            detailsJson: {
                category: 'custom', event: 'erp_salary_instruction_withdrawn', runId: run.id, bookId, periodCode: run.periodCode, withdrawalCode,
                ownInstruction: await isOwnEmploymentInTx(db, ctx, found.employmentId, actorId(ctx)),
            },
        });
        return { id: found.id, status: 'WITHDRAWN', version: found.version + 1 };
    }, PAY_RUN_TX));
}
