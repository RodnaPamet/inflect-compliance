/**
 * Which people of a pay run get a payment instruction, and for how much
 * (Inflect Business P23). An instruction pays nobody: the treasury phase reads
 * it (P21).
 *
 * Instructions are cumulative. A month owes somebody its approved net pay,
 * every correction included, less the instructions that already stand. A run
 * asks for exactly that, so a correction that lowers pay and one that raises
 * it back never ask for the same money twice, and an account recorded late
 * gets what the month comes to by then. The amounts are encrypted, so the
 * database cannot add them up: every caller that writes holds the payroll lock.
 *
 * Once a month asks for more than it owes somebody, no instruction of theirs is
 * paid, on whichever run it stands: one is withdrawn first, and what is still
 * owed is asked for again.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { internal } from '@/lib/errors/types';
import { minorAsText, parseAmountMinor } from '@/lib/erp/ledger';
import { ERP_PAYROLL_PAYOUT_ACTIVE } from '@/lib/erp/payroll/brakes';
import { PAY_RUN_PEOPLE_MAX } from './inputs';
import { approvedAmountsInTx, type PayRunRow, type StoredSlip } from './run-records';

type InstructionRow = Prisma.ErpSalaryInstructionCreateManyRunInput;

/** A month's instructions read at once: every person, over every run of it. */
const MONTH_INSTRUCTIONS_MAX = PAY_RUN_PEOPLE_MAX * 20;

export interface InstructionPlan {
    readonly rows: InstructionRow[];
    /** Owed net pay, with no bank account recorded for them. */
    readonly missingBankDetails: readonly string[];
    /** Owed net pay that a later approved run of the month asks for. */
    readonly laterRun: readonly string[];
    /** This run's standing instruction is not for what is owed. One run asks for one person once, so that one is withdrawn first. */
    readonly withdrawFirst: readonly string[];
    /** Of those, the ones the month asks for too much for: nothing of theirs is paid until then. */
    readonly notPayable: ReadonlySet<string>;
    /** Who withdrew the instructions that `rows` would replace. None of them writes the new one. */
    readonly withdrawnBy: ReadonlySet<string>;
    /** Asked for more than the month comes to: taken back by a person, never by a payment. */
    readonly recoveries: ReadonlyArray<{ readonly employmentId: string; readonly amountMinor: number }>;
}

/** What this run changes in somebody's net pay. */
export const netChange = (s: Pick<StoredSlip, 'figures' | 'delta'>): number =>
    s.delta !== null ? s.delta.difference.netPayMinor : (s.figures?.totals.netPayMinor ?? 0);

export interface StoredInstruction {
    readonly runId: string;
    readonly employmentId: string;
    readonly instructionStatus: 'PREPARED' | 'WITHDRAWN';
    readonly instructionAmount: string;
    readonly createdAt: Date;
    readonly withdrawnAt: Date | null;
    readonly withdrawnByUserId: string | null;
}

/** What the standing instructions of a month ask for, by person. A withdrawn one asks for nothing. */
export function standingByPerson(
    instructions: ReadonlyArray<Pick<StoredInstruction, 'employmentId' | 'instructionStatus' | 'instructionAmount'>>,
): Map<string, number> {
    const out = new Map<string, number>();
    for (const i of instructions) {
        if (i.instructionStatus !== 'PREPARED') continue;
        const minor = parseAmountMinor(i.instructionAmount);
        // An amount that cannot be read could hide a payment already asked for.
        if (minor === null) throw internal('A salary instruction holds an amount that cannot be read.');
        out.set(i.employmentId, (out.get(i.employmentId) ?? 0) + minor);
    }
    return out;
}

/** The number a run's next instruction to somebody carries. Withdrawn ones keep theirs. */
export const nextInstructionKey = (
    runId: string, employmentId: string, instructions: ReadonlyArray<Pick<StoredInstruction, 'runId' | 'employmentId'>>,
): string =>
    `payroll:${runId}:${employmentId}:${instructions.filter((i) => i.runId === runId && i.employmentId === employmentId).length + 1}`;

/** Who withdrew what these people were to be paid, where nothing has taken its place since. */
export function openWithdrawals(
    people: ReadonlySet<string>, instructions: ReadonlyArray<Omit<StoredInstruction, 'runId' | 'instructionAmount'>>,
): Set<string> {
    const lastMade = new Map<string, number>();
    for (const i of instructions) lastMade.set(i.employmentId, Math.max(lastMade.get(i.employmentId) ?? 0, i.createdAt.getTime()));
    return new Set(instructions.flatMap((i) =>
        people.has(i.employmentId) && i.withdrawnByUserId !== null && i.withdrawnAt !== null
            && i.withdrawnAt.getTime() >= (lastMade.get(i.employmentId) ?? 0)
            ? [i.withdrawnByUserId]
            : []));
}

async function monthInstructionsInTx(db: PrismaTx, tenantId: string, run: Pick<PayRunRow, 'bookId' | 'periodCode'>): Promise<StoredInstruction[]> {
    const rows = await db.erpSalaryInstruction.findMany({
        where: { tenantId, run: { bookId: run.bookId, periodCode: run.periodCode } },
        select: {
            runId: true, employmentId: true, instructionStatus: true, instructionAmount: true, createdAt: true, withdrawnAt: true, withdrawnByUserId: true,
        },
        take: MONTH_INSTRUCTIONS_MAX + 1,
    });
    if (rows.length > MONTH_INSTRUCTIONS_MAX) throw internal('A month holds more salary instructions than one run reads.');
    return rows;
}

/** Whom a later approved run of the same month holds. */
async function heldLaterInTx(db: PrismaTx, tenantId: string, run: Pick<PayRunRow, 'bookId' | 'periodCode' | 'sequence'>): Promise<Set<string>> {
    const rows = await db.erpPayslip.findMany({
        where: {
            tenantId, slipStatus: 'CALCULATED',
            run: { bookId: run.bookId, periodCode: run.periodCode, runStatus: 'APPROVED', sequence: { gt: run.sequence } },
        },
        select: { employmentId: true }, distinct: ['employmentId'], take: PAY_RUN_PEOPLE_MAX,
    });
    return new Set(rows.map((r) => r.employmentId));
}

/**
 * Everybody's instruction as this run would write it now: approved already, or
 * about to be. Only the newest run that holds somebody asks for them. No row at
 * all while paying out is paused.
 */
export async function salaryInstructionRowsInTx(
    db: PrismaTx, tenantId: string, run: Pick<PayRunRow, 'id' | 'bookId' | 'periodCode' | 'sequence' | 'runStatus' | 'paymentOn'>, slips: readonly StoredSlip[],
): Promise<InstructionPlan> {
    const approved = await approvedAmountsInTx(db, tenantId, run.bookId, run.periodCode);
    const instructions = await monthInstructionsInTx(db, tenantId, run);
    const heldLater = await heldLaterInTx(db, tenantId, run);
    const standing = standingByPerson(instructions);
    const due = slips.filter((s) => s.figures !== null).map((s) => {
        const before = (approved.get(s.employmentId) ?? []).reduce((sum, a) => sum + a.totals.netPayMinor, 0);
        const net = before + (run.runStatus === 'APPROVED' ? 0 : netChange(s));
        return { employmentId: s.employmentId, amountMinor: net - (standing.get(s.employmentId) ?? 0) };
    });
    const current = due.filter((d) => !heldLater.has(d.employmentId));
    const owed = current.filter((d) => d.amountMinor > 0);
    const employments = await db.erpEmployment.findMany({
        where: { tenantId, id: { in: owed.map((d) => d.employmentId) } }, select: { id: true, employeeId: true }, take: PAY_RUN_PEOPLE_MAX,
    });
    const employeeOf = new Map(employments.map((e) => [e.id, e.employeeId]));
    const records = await db.erpEmployeeStatutoryRecord.findMany({
        where: { tenantId, employeeId: { in: [...new Set(employeeOf.values())] } },
        select: { employeeId: true, statutoryName: true, bankIban: true }, take: PAY_RUN_PEOPLE_MAX,
    });
    const bankOf = new Map(records.map((r) => [r.employeeId, r]));
    const rows: InstructionRow[] = [];
    const missingBankDetails: string[] = [];
    const asked = new Set(instructions.filter((i) => i.runId === run.id && i.instructionStatus === 'PREPARED').map((i) => i.employmentId));
    const notPayable = new Set(due.filter((d) => d.amountMinor < 0 && asked.has(d.employmentId)).map((d) => d.employmentId));
    const withdrawFirst: string[] = [...notPayable];
    for (const { employmentId, amountMinor } of owed) {
        if (asked.has(employmentId)) {
            withdrawFirst.push(employmentId);
            continue;
        }
        const bank = bankOf.get(employeeOf.get(employmentId) ?? '');
        if (!bank?.bankIban) {
            missingBankDetails.push(employmentId);
            continue;
        }
        if (!ERP_PAYROLL_PAYOUT_ACTIVE) continue;
        rows.push({
            tenantId, employmentId, instructionKey: nextInstructionKey(run.id, employmentId, instructions), payOn: run.paymentOn,
            instructionAmount: minorAsText(amountMinor), instructionIban: bank.bankIban, instructionPayee: bank.statutoryName,
        });
    }
    return {
        rows, missingBankDetails, withdrawFirst, notPayable, withdrawnBy: openWithdrawals(new Set(rows.map((r) => r.employmentId)), instructions),
        laterRun: due.filter((d) => heldLater.has(d.employmentId) && d.amountMinor > 0).map((d) => d.employmentId),
        recoveries: current.filter((d) => d.amountMinor < 0).map((d) => ({ employmentId: d.employmentId, amountMinor: 0 - d.amountMinor })),
    };
}
