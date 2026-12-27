/**
 * The salary instructions of one approved run as they stand now (Inflect
 * Business P23, P24): what the payment contract hands on, what a registration
 * makes amounts to pay from, and what a batch is held against again before it
 * leaves.
 */
import type { PrismaTx } from '@/lib/db-context';
import { dateAsDay } from '@/lib/erp/books';
import { PAY_RUN_PEOPLE_MAX } from './inputs';
import type { PayRunRow } from './run-records';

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
    /** The approval did not ask for this person on this account: it was recorded, or changed, since. */
    readonly accountChangedSinceApproval: boolean;
}

/** More than one per person only by withdrawal, so a run never holds more than this. */
const RUN_INSTRUCTIONS_MAX = PAY_RUN_PEOPLE_MAX * 10;

/** What the approval itself asked for: each person, and the account it goes to. */
function approvedAccounts(run: PayRunRow, written: ReadonlyArray<{ employmentId: string; instructionIban: string; createdAt: Date }>): ReadonlySet<string> {
    const { decidedAt } = run;
    return new Set(written.filter((w) => decidedAt !== null && w.createdAt <= decidedAt).map((w) => `${w.employmentId} ${w.instructionIban}`));
}

/** Every instruction a run wrote, and the ones nobody took back. Whether one may be paid is the plan's to say. */
export async function standingInstructionsInTx(db: PrismaTx, tenantId: string, run: PayRunRow) {
    const written = await db.erpSalaryInstruction.findMany({
        where: { tenantId, runId: run.id }, take: RUN_INSTRUCTIONS_MAX, orderBy: { instructionKey: 'asc' },
        select: {
            id: true, version: true, employmentId: true, instructionKey: true, instructionStatus: true, instructionAmount: true,
            instructionIban: true, instructionPayee: true, payOn: true, withdrawalCode: true, withdrawnAt: true, createdAt: true,
        },
    });
    const asApproved = approvedAccounts(run, written);
    const standing = written.filter((w) => w.instructionStatus === 'PREPARED').map((w): SalaryInstruction => ({
        id: w.id, version: w.version, instructionKey: w.instructionKey, employmentId: w.employmentId, amount: w.instructionAmount,
        iban: w.instructionIban, payee: w.instructionPayee, payOn: dateAsDay(w.payOn),
        accountChangedSinceApproval: !asApproved.has(`${w.employmentId} ${w.instructionIban}`),
    }));
    return { written, standing };
}

/**
 * When the account of each instruction the approval did not ask for became
 * that person's, at the latest. A payee checked before then was not checked
 * for this.
 */
export async function accountChangesInTx(db: PrismaTx, tenantId: string, standing: readonly SalaryInstruction[], written: ReadonlyArray<{ readonly id: string; readonly createdAt: Date }>): Promise<ReadonlyMap<string, Date>> {
    const changed = standing.filter((s) => s.accountChangedSinceApproval);
    if (changed.length === 0) return new Map();
    const employments = await db.erpEmployment.findMany({
        where: { tenantId, id: { in: changed.map((c) => c.employmentId) } }, select: { id: true, employeeId: true }, take: changed.length,
    });
    const records = await db.erpEmployeeStatutoryRecord.findMany({
        where: { tenantId, employeeId: { in: employments.map((e) => e.employeeId) } }, select: { employeeId: true, updatedAt: true }, take: changed.length,
    });
    return new Map(changed.map((c) => {
        const made = written.find((w) => w.id === c.id)?.createdAt ?? new Date();
        const employeeId = employments.find((e) => e.id === c.employmentId)?.employeeId;
        const recorded = records.find((r) => r.employeeId === employeeId)?.updatedAt;
        return [c.id, recorded !== undefined && recorded < made ? recorded : made];
    }));
}
