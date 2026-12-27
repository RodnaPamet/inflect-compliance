/**
 * What an amount to pay was made from, asked again before a payment of it goes
 * on (Inflect Business P24). An approved amount outlives what it came from: a
 * salary instruction is taken back or its account changes, a filing turns out
 * to be in doubt. Submitting, approving and releasing a batch each ask this.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { ConflictError, internal } from '@/lib/errors/types';
import { DECLARATION_PAYMENT_SOURCE, SALARY_PAYMENT_SOURCE, monthOfPaymentKey, type AskedAmount } from '@/lib/erp/declarations/payments';
import { parseAmountMinor } from '@/lib/erp/ledger';
import { ERP_LINE_RESERVING } from '@/lib/erp/payments';
import { disputedMonthsInTx } from './hr/declarations/disputes';
import { salaryInstructionRowsInTx } from './hr/payroll/instruction-rows';
import { readPayRunInTx, readSlipsInTx } from './hr/payroll/run-records';
import { accountChangesInTx, standingInstructionsInTx, type SalaryInstruction } from './hr/payroll/standing-instructions';
import { inPaymentsInTx, type ErpPayrollPaymentSource } from './payment-obligations';
import { erpIbanHash } from './supplier-bills';

interface Sourced {
    readonly id: string;
    readonly bookId: string;
    readonly obligationSource: string;
    readonly sourceKey: string;
}

/** Which of these amounts are of a month whose filing is in doubt. */
export async function doubtedAmountsInTx(db: PrismaTx, ctx: RequestContext, amounts: readonly Sourced[]): Promise<ReadonlySet<string>> {
    const declared = amounts.flatMap((a) => {
        const month = a.obligationSource === DECLARATION_PAYMENT_SOURCE ? monthOfPaymentKey(a.sourceKey) : null;
        return month ? [{ id: a.id, bookId: a.bookId, ...month }] : [];
    });
    const found = new Set<string>();
    for (const bookId of new Set(declared.map((d) => d.bookId))) {
        const own = declared.filter((d) => d.bookId === bookId);
        const disputed = await disputedMonthsInTx(db, ctx.tenantId, bookId, own.map((d) => d.periodLabel));
        for (const d of own) if (disputed.has(`${d.kind}:${d.periodLabel}`)) found.add(d.id);
    }
    return found;
}

/** What one approved run still asks to be paid, by instruction key. */
export interface PayableInstruction extends SalaryInstruction {
    readonly amountMinor: number;
    /** Set when the approval did not ask for this account: a payee checked before then was not checked for it. */
    readonly accountChangedAt: Date | null;
    readonly refusal: 'NOT_PAYABLE' | 'WITHDRAW_FIRST' | null;
}

export async function payableInstructionsInTx(db: PrismaTx, ctx: RequestContext, runId: string) {
    const run = await readPayRunInTx(db, ctx, runId);
    const { written, standing } = await standingInstructionsInTx(db, ctx.tenantId, run);
    const plan = await salaryInstructionRowsInTx(db, ctx.tenantId, run, await readSlipsInTx(db, ctx.tenantId, run.id));
    const changes = await accountChangesInTx(db, ctx.tenantId, standing, written);
    const rows = standing.map((s): PayableInstruction => {
        const amountMinor = parseAmountMinor(s.amount);
        return {
            ...s, amountMinor: amountMinor ?? 0, accountChangedAt: changes.get(s.id) ?? null,
            refusal: amountMinor === null || plan.notPayable.has(s.employmentId) ? 'NOT_PAYABLE' : plan.withdrawFirst.includes(s.employmentId) ? 'WITHDRAW_FIRST' : null,
        };
    });
    return { run, rows, writtenKeys: new Set(written.map((w) => w.instructionKey)) };
}

/** An amount asked for under a key, with what payments did with it, in minor units. */
export interface AskedUnderKey extends AskedAmount {
    readonly sourceKey: string;
    readonly payeeId: string;
    readonly commandId: string;
    readonly commandHash: string;
}

/** A key's amounts are few: one live, and what was taken back or turned down before it. */
const ASKED_PER_KEY = 50;

/** Every amount asked for under these keys, live or not, oldest revision first. */
export async function askedUnderKeysInTx(
    db: PrismaTx, ctx: RequestContext, q: { readonly bookId: string; readonly source: ErpPayrollPaymentSource; readonly keys: readonly string[] },
): Promise<AskedUnderKey[]> {
    if (q.keys.length === 0) return [];
    const take = q.keys.length * ASKED_PER_KEY;
    const rows = await db.erpPaymentObligation.findMany({
        where: { tenantId: ctx.tenantId, bookId: q.bookId, obligationSource: q.source, sourceKey: { in: [...q.keys] } },
        select: { id: true, version: true, sourceKey: true, sourceRevision: true, obligationStatus: true, amountMinor: true, payeeId: true, commandId: true, commandHash: true },
        orderBy: [{ sourceRevision: 'asc' }, { id: 'asc' }], take: take + 1,
    });
    // A part of them would read as less asked for than was.
    if (rows.length > take) throw internal('More amounts to pay stand under these keys than one read takes.');
    const ids = rows.map((r) => r.id);
    const held = await inPaymentsInTx(db, ctx, ids, ERP_LINE_RESERVING);
    const settled = await inPaymentsInTx(db, ctx, ids, ['SETTLED']);
    return rows.map((r) => ({
        id: r.id, version: r.version, revision: r.sourceRevision, status: r.obligationStatus, amountMinor: r.amountMinor, heldMinor: held.get(r.id) ?? 0, settledMinor: settled.get(r.id) ?? 0,
        sourceKey: r.sourceKey, payeeId: r.payeeId, commandId: r.commandId, commandHash: r.commandHash,
    }));
}

const conflict = (reason: string, message: string, l: { position: number; obligationId: string | null }): never => {
    throw new ConflictError(message, { reason, itemId: l.obligationId, position: l.position });
};

/**
 * Refuse a batch paying something payroll no longer stands behind. No refusal
 * names a person, an amount or an account. The caller holds payroll's lock and
 * then the book's.
 */
export async function assertSourcesPayableInTx(
    db: PrismaTx, ctx: RequestContext, bookId: string, lines: ReadonlyArray<{ readonly position: number; readonly obligationId: string | null; readonly payeeId: string }>,
): Promise<void> {
    const ids = [...new Set(lines.flatMap((l) => l.obligationId ?? []))];
    if (ids.length === 0) return;
    const amounts = await db.erpPaymentObligation.findMany({
        where: { tenantId: ctx.tenantId, bookId, id: { in: ids }, obligationSource: { in: [DECLARATION_PAYMENT_SOURCE, SALARY_PAYMENT_SOURCE] } },
        select: { id: true, bookId: true, obligationSource: true, sourceKey: true, amountMinor: true, payeeId: true }, take: ids.length,
    });
    if (amounts.length === 0) return;
    const lineOf = (id: string) => lines.find((l) => l.obligationId === id) as (typeof lines)[number];

    const [doubted] = await doubtedAmountsInTx(db, ctx, amounts);
    if (doubted !== undefined) conflict('ERP_DECLARATION_DISPUTED', 'The filing of the month this pays is in doubt. Close that dispute first.', lineOf(doubted));

    const salaries = amounts.filter((a) => a.obligationSource === SALARY_PAYMENT_SOURCE);
    if (salaries.length === 0) return;
    const gone = (a: { id: string }) => conflict('ERP_PAYROLL_INSTRUCTION_GONE', 'A salary this batch pays was taken back. Take it out of the batch.', lineOf(a.id));
    const keys = salaries.map((a) => a.sourceKey);
    const source = await db.erpSalaryInstruction.findMany({ where: { tenantId: ctx.tenantId, instructionKey: { in: keys } }, select: { runId: true, instructionKey: true }, take: keys.length });
    const payable = new Map<string, PayableInstruction>();
    for (const runId of new Set(source.map((s) => s.runId))) {
        const run = await payableInstructionsInTx(db, ctx, runId);
        if (run.run.bookId === bookId && run.run.runStatus === 'APPROVED') for (const r of run.rows) payable.set(r.instructionKey, r);
    }
    const asked = await askedUnderKeysInTx(db, ctx, { bookId, source: SALARY_PAYMENT_SOURCE, keys });
    const payeeIds = [...new Set(salaries.map((a) => a.payeeId))];
    const payees = await db.erpPayee.findMany({ where: { tenantId: ctx.tenantId, id: { in: payeeIds } }, select: { id: true, payeeKind: true, payeeAccountHash: true, decidedAt: true }, take: payeeIds.length });
    for (const a of salaries) {
        const now = payable.get(a.sourceKey);
        if (!now) return gone(a);
        const paidBefore = asked.filter((o) => o.sourceKey === a.sourceKey && o.id !== a.id).reduce((n, o) => n + o.settledMinor, 0);
        if (now.refusal !== null || a.amountMinor + paidBefore !== now.amountMinor) {
            conflict('ERP_PAYROLL_INSTRUCTION_NOT_PAYABLE', 'Payroll no longer asks for one of these salaries. Take it out of the batch.', lineOf(a.id));
        }
        const payee = payees.find((p) => p.id === a.payeeId);
        if (payee?.payeeKind !== 'EMPLOYEE' || payee.payeeAccountHash !== erpIbanHash(now.iban) || (now.accountChangedAt !== null && (payee.decidedAt === null || payee.decidedAt < now.accountChangedAt))) {
            conflict('ERP_PAYROLL_INSTRUCTION_ACCOUNT', 'The account of one of these salaries changed. Check the payee again first.', lineOf(a.id));
        }
    }
}
