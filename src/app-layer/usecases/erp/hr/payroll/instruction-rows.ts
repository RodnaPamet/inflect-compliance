/**
 * Which people of an approved run get a payment instruction, and which do not
 * (Inflect Business P23). An instruction pays nobody: the treasury phase reads
 * it (P21). There is at most one per person and run, so a correction instructs
 * its own difference and never the month again.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { minorAsText } from '@/lib/erp/ledger';
import { ERP_PAYROLL_PAYOUT_ACTIVE } from '@/lib/erp/payroll/brakes';
import { PAY_RUN_PEOPLE_MAX } from './inputs';
import type { PayRunRow, StoredSlip } from './run-records';

type InstructionRow = Prisma.ErpSalaryInstructionCreateManyRunInput;

export interface InstructionPlan {
    readonly rows: InstructionRow[];
    /** Owed net pay, with no bank account recorded for them. */
    readonly missingBankDetails: readonly string[];
    /** Paid too much before: taken back by a person, never by a payment. */
    readonly recoveries: ReadonlyArray<{ readonly employmentId: string; readonly amountMinor: number }>;
}

/** What this run changes in somebody's net pay. */
export const netChange = (s: Pick<StoredSlip, 'figures' | 'delta'>): number =>
    s.delta !== null ? s.delta.difference.netPayMinor : (s.figures?.totals.netPayMinor ?? 0);

/** Everybody's instruction as it would be written now. No row at all while paying out is paused. */
export async function salaryInstructionRowsInTx(
    db: PrismaTx, tenantId: string, run: Pick<PayRunRow, 'id' | 'paymentOn'>, slips: readonly StoredSlip[],
): Promise<InstructionPlan> {
    const owed = slips.filter((s) => netChange(s) > 0);
    const employments = await db.erpEmployment.findMany({
        where: { tenantId, id: { in: owed.map((s) => s.employmentId) } }, select: { id: true, employeeId: true }, take: PAY_RUN_PEOPLE_MAX,
    });
    const employeeOf = new Map(employments.map((e) => [e.id, e.employeeId]));
    const records = await db.erpEmployeeStatutoryRecord.findMany({
        where: { tenantId, employeeId: { in: [...new Set(employeeOf.values())] } },
        select: { employeeId: true, statutoryName: true, bankIban: true }, take: PAY_RUN_PEOPLE_MAX,
    });
    const bankOf = new Map(records.map((r) => [r.employeeId, r]));
    const rows: InstructionRow[] = [];
    const missingBankDetails: string[] = [];
    for (const s of owed) {
        const bank = bankOf.get(employeeOf.get(s.employmentId) ?? '');
        if (!bank?.bankIban) {
            missingBankDetails.push(s.employmentId);
            continue;
        }
        if (!ERP_PAYROLL_PAYOUT_ACTIVE) continue;
        rows.push({
            tenantId, employmentId: s.employmentId, instructionKey: `payroll:${run.id}:${s.employmentId}`, payOn: run.paymentOn,
            instructionAmount: minorAsText(netChange(s)), instructionIban: bank.bankIban, instructionPayee: bank.statutoryName,
        });
    }
    return {
        rows, missingBankDetails,
        recoveries: slips.filter((s) => netChange(s) < 0).map((s) => ({ employmentId: s.employmentId, amountMinor: 0 - netChange(s) })),
    };
}
