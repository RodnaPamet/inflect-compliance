/**
 * An approved run's salary instructions, as amounts to pay (Inflect Business
 * P24). One instruction is one amount: what it asks for is already what the
 * month still owes, so runs are never added together. Each is a proposal
 * somebody else approves, to the very account the instruction names.
 *
 * A refusal names no person, amount or account: only the instruction's key.
 */
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { dayAsDate } from '@/lib/erp/books';
import { SALARY_PAYMENT_SOURCE } from '@/lib/erp/declarations/payments';
import { minorAsText } from '@/lib/erp/ledger';
import { lockErpBook } from '../../bank-accounts';
import { isLiveObligation, liabilityRefusalInTx, proposeSourcedObligationInTx } from '../../payment-obligations';
import { askedUnderKeysInTx, payableInstructionsInTx, type AskedUnderKey, type PayableInstruction } from '../../payment-sources';
import { assertErpCommandId, erpFingerprint } from '../../policy';
import { erpIbanHash } from '../../supplier-bills';
import { assertPaymentRegistrar, assertPayrollPaymentsRead, assertRegistrationActive, assertSameCommand, mayRegisterPayments, rowCommandId, typedAmountsInTx } from '../payment-registration';
import { lockPayrollInTx } from './gate';
import { assertPayoutActive } from './instructions';
import { pinnedPostingMapInTx } from './posting-maps';
import { readPayRunInTx, recordPayRead, type PayRunRow } from './run-records';
import { PAY_RUN_TX } from './runs';
import { invalidField, readPayrollBookInTx } from './setup';
import { assertErpEffectsOpenInTx } from '../../cutover/authority';

export const SALARY_PAYMENT_EXCLUSIONS = [
    /** The run has no instruction of that key. */
    'NOT_FOUND', 'WITHDRAWN', 'WITHDRAW_FIRST', 'NOT_PAYABLE',
    /** The run posted what it owes to an account no payment can settle. */
    'ACCOUNT_NOT_PAYABLE',
    /** No payee of the book is that person's account. */
    'PAYEE_MISSING', 'PAYEE_NOT_VERIFIED',
    /** The account changed after the approval, and the payee was checked before that. */
    'PAYEE_NOT_REVERIFIED',
    'POSSIBLE_DUPLICATE',
] as const;
export type SalaryPaymentExclusion = (typeof SALARY_PAYMENT_EXCLUSIONS)[number];

/** A day typed by hand this near to the pay day is likely the same salary. */
const NEAR_MS = 31 * 86_400_000;

type Decision =
    | { readonly state: 'READY'; readonly payeeId: string; readonly amountMinor: number; readonly revision: number; readonly accountId: string }
    | { readonly state: 'ASKED'; readonly asked: AskedUnderKey }
    | { readonly state: 'EXCLUDED'; readonly code: SalaryPaymentExclusion; readonly duplicates: readonly string[] };

const excluded = (code: SalaryPaymentExclusion, duplicates: readonly string[] = []): Decision => ({ state: 'EXCLUDED', code, duplicates });

interface Weighed {
    readonly run: PayRunRow;
    readonly writtenKeys: ReadonlySet<string>;
    readonly rows: ReadonlyArray<{ readonly instruction: PayableInstruction; readonly decision: Decision; readonly asked: readonly AskedUnderKey[] }>;
}

/** What each standing instruction of a run would come to now: the read and the registration ask the same. */
async function weighInTx(db: PrismaTx, ctx: RequestContext, runId: string, acknowledged: readonly string[]): Promise<Weighed> {
    const { run, rows, writtenKeys } = await payableInstructionsInTx(db, ctx, runId);
    const asked = await askedUnderKeysInTx(db, ctx, { bookId: run.bookId, source: SALARY_PAYMENT_SOURCE, keys: rows.map((r) => r.instructionKey) });
    const hashOf = new Map(rows.map((r) => [r.instructionKey, erpIbanHash(r.iban)]));
    const hashes = [...new Set(hashOf.values())];
    const payees = hashes.length === 0 ? [] : await db.erpPayee.findMany({
        where: { tenantId: ctx.tenantId, bookId: run.bookId, payeeKind: 'EMPLOYEE', payeeAccountHash: { in: hashes } },
        select: { id: true, payeeAccountHash: true, payeeStatus: true, decidedAt: true }, orderBy: { id: 'asc' }, take: hashes.length * 50,
    });
    const accountId = (await pinnedPostingMapInTx(db, ctx.tenantId, run))?.accounts.NET_PAY.accountId ?? null;
    const payable = accountId !== null && (await liabilityRefusalInTx(db, ctx, run.bookId, accountId, 'EUR')) === null;
    const days = rows.map((r) => dayAsDate(r.payOn).getTime());
    const typed = rows.length === 0 ? [] : await typedAmountsInTx(db, ctx, {
        bookId: run.bookId, obligationKinds: ['PAYROLL'], payeeIds: payees.map((p) => p.id), amountsMinor: rows.map((r) => r.amountMinor),
        from: new Date(Math.min(...days) - NEAR_MS), to: new Date(Math.max(...days) + NEAR_MS),
    });

    const decide = (r: PayableInstruction, own: readonly AskedUnderKey[]): Decision => {
        const live = own.find((a) => isLiveObligation(a.status));
        if (live) return { state: 'ASKED', asked: live };
        const amountMinor = r.amountMinor - own.reduce((n, a) => n + a.settledMinor, 0);
        const last = own[own.length - 1];
        if (amountMinor <= 0 && last) return { state: 'ASKED', asked: last };
        if (r.refusal !== null) return excluded(r.refusal);
        if (accountId === null || !payable) return excluded('ACCOUNT_NOT_PAYABLE');
        // A payee checked again is a new one, so typed amounts of the old one count too.
        const same = payees.filter((p) => p.payeeAccountHash === hashOf.get(r.instructionKey));
        const payee = same.find((p) => p.payeeStatus === 'VERIFIED') ?? same.find((p) => p.payeeStatus === 'PENDING');
        if (!payee) return excluded('PAYEE_MISSING');
        if (payee.payeeStatus !== 'VERIFIED') return excluded('PAYEE_NOT_VERIFIED');
        if (r.accountChangedAt !== null && (payee.decidedAt === null || payee.decidedAt < r.accountChangedAt)) return excluded('PAYEE_NOT_REVERIFIED');
        const payOn = dayAsDate(r.payOn).getTime();
        const twice = typed.filter((t) => t.amountMinor === amountMinor && !acknowledged.includes(t.id) && same.some((p) => p.id === t.payeeId) && Math.abs(t.dueDay.getTime() - payOn) <= NEAR_MS);
        if (twice.length > 0) return excluded('POSSIBLE_DUPLICATE', twice.map((t) => t.id));
        return { state: 'READY', payeeId: payee.id, amountMinor, revision: (last?.revision ?? 0) + 1, accountId };
    };
    return {
        run, writtenKeys,
        rows: rows.map((instruction) => {
            const own = asked.filter((a) => a.sourceKey === instruction.instructionKey);
            return { instruction, asked: own, decision: decide(instruction, own) };
        }),
    };
}

function assertApproved(run: PayRunRow): void {
    if (run.runStatus !== 'APPROVED') throw new ConflictError('Only an approved pay run has payment instructions.', { reason: 'ERP_PAYROLL_NOT_APPROVED' });
}

export interface RegisterSalaryPaymentsInput {
    /** Left out, every instruction of the run that stands. */
    readonly instructionKeys?: readonly string[];
    /** Amounts typed by hand that look the same and are not. */
    readonly acknowledgedDuplicates?: readonly string[];
    readonly commandId: string;
}

export interface SalaryPaymentRow {
    readonly instructionKey: string;
    readonly outcome: 'CREATED' | 'EXISTING' | 'EXCLUDED';
    readonly code: SalaryPaymentExclusion | null;
    readonly obligationId: string | null;
    readonly obligationStatus: string | null;
    /** The payee's account must be checked against the person again. */
    readonly accountChangedSinceApproval: boolean;
    /** With `POSSIBLE_DUPLICATE`: the typed amounts to withdraw or confirm. */
    readonly duplicates: readonly string[];
}

/** Turn a run's instructions into amounts to pay. Each one answers for itself; asking again makes none twice. */
export async function registerSalaryPayments(ctx: RequestContext, runId: string, input: RegisterSalaryPaymentsInput): Promise<{ readonly runId: string; readonly items: readonly SalaryPaymentRow[] }> {
    await assertPaymentRegistrar(ctx, 'ErpPayRun', runId);
    assertRegistrationActive();
    assertPayoutActive();
    const commandId = assertErpCommandId(input.commandId);
    const wanted = input.instructionKeys === undefined ? null : [...new Set(input.instructionKeys)];
    if (wanted !== null && wanted.length === 0) throw badRequest('Choose at least one salary instruction.', invalidField('instructionKeys'));
    const { bookId, periodCode } = await runInTenantReadContext(ctx, (db) => readPayRunInTx(db, ctx, runId));
    return runInTenantContext(ctx, async (db) => {
        await lockPayrollInTx(db, ctx.tenantId, bookId);
        await lockErpBook(db, bookId);
        assertApproved(await readPayRunInTx(db, ctx, runId));
        await readPayrollBookInTx(db, ctx, bookId, true);
        const { rows, writtenKeys } = await weighInTx(db, ctx, runId, input.acknowledgedDuplicates ?? []);
        const items: SalaryPaymentRow[] = [];
        const keys = wanted ?? rows.map((r) => r.instruction.instructionKey);
        // What was registered before is answered whoever writes the payroll now.
        const making = rows.some((r) => keys.includes(r.instruction.instructionKey) && r.decision.state === 'READY'
            && !r.asked.some((a) => a.commandId === rowCommandId(commandId, r.instruction.instructionKey)));
        if (making) await assertErpEffectsOpenInTx(db, ctx, { bookId, domain: 'PAYROLL', act: 'ISSUE' });
        for (const key of keys) {
            const row = rows.find((r) => r.instruction.instructionKey === key);
            if (!row) {
                items.push({ instructionKey: key, outcome: 'EXCLUDED', code: writtenKeys.has(key) ? 'WITHDRAWN' : 'NOT_FOUND', obligationId: null, obligationStatus: null, accountChangedSinceApproval: false, duplicates: [] });
                continue;
            }
            const { instruction, decision } = row;
            const base = { instructionKey: key, accountChangedSinceApproval: instruction.accountChangedSinceApproval };
            const command = rowCommandId(commandId, key);
            const commandHash = erpFingerprint({ by: ctx.userId, runId, sourceKey: key });
            const mine = row.asked.find((a) => a.commandId === command);
            if (mine) assertSameCommand(mine, commandHash);
            const before = mine ?? (decision.state === 'ASKED' ? decision.asked : undefined);
            if (before) items.push({ ...base, outcome: 'EXISTING', code: null, obligationId: before.id, obligationStatus: before.status, duplicates: [] });
            else if (decision.state === 'EXCLUDED') items.push({ ...base, outcome: 'EXCLUDED', code: decision.code, obligationId: null, obligationStatus: null, duplicates: decision.duplicates });
            else if (decision.state === 'READY') {
                const made = await proposeSourcedObligationInTx(db, ctx, {
                    bookId, obligationKind: 'PAYROLL', source: SALARY_PAYMENT_SOURCE, sourceKey: key, sourceRevision: decision.revision, label: `Salary for ${periodCode}`,
                    payeeId: decision.payeeId, ledgerAccountId: decision.accountId, amountMinor: decision.amountMinor, dueDay: dayAsDate(instruction.payOn), napPaymentCode: null, commandId: command, commandHash,
                });
                items.push({ ...base, outcome: 'CREATED', code: null, obligationId: made.id, obligationStatus: made.obligationStatus, duplicates: [] });
            }
        }
        return { runId, items };
    }, PAY_RUN_TX);
}

export interface SalaryPaymentView {
    readonly instructionKey: string;
    readonly employmentId: string;
    readonly payee: string;
    /** Decimal text in euro. */
    readonly amount: string;
    readonly payOn: string;
    readonly accountChangedSinceApproval: boolean;
    /** `READY` may be registered now; `ASKED` has an amount to pay already. */
    readonly state: 'READY' | 'ASKED' | 'EXCLUDED';
    readonly code: SalaryPaymentExclusion | null;
    readonly duplicates: readonly string[];
    readonly paid: string;
    readonly obligation: { readonly id: string; readonly version: number; readonly status: string; readonly amount: string; readonly inPayments: string; readonly paid: string } | null;
}

/** Each standing instruction of a run, and where its payment is. */
export async function readSalaryPayments(ctx: RequestContext, runId: string) {
    await assertPayrollPaymentsRead(ctx, 'ErpPayRun', runId);
    return runInTenantReadContext(ctx, async (db) => {
        assertApproved(await readPayRunInTx(db, ctx, runId));
        const { run, rows } = await weighInTx(db, ctx, runId, []);
        await recordPayRead(db, ctx, 'ErpPayRun', run.id);
        const items = rows.map(({ instruction: i, decision, asked }): SalaryPaymentView => {
            const o = decision.state === 'ASKED' ? decision.asked : asked[asked.length - 1];
            return {
                instructionKey: i.instructionKey, employmentId: i.employmentId, payee: i.payee, amount: i.amount, payOn: i.payOn, accountChangedSinceApproval: i.accountChangedSinceApproval,
                state: decision.state, code: decision.state === 'EXCLUDED' ? decision.code : null, duplicates: decision.state === 'EXCLUDED' ? decision.duplicates : [],
                paid: minorAsText(asked.reduce((n, a) => n + a.settledMinor, 0)),
                obligation: o ? { id: o.id, version: o.version, status: o.status, amount: minorAsText(o.amountMinor), inPayments: minorAsText(o.heldMinor + o.settledMinor), paid: minorAsText(o.settledMinor) } : null,
            };
        });
        return {
            runId: run.id, bookId: run.bookId, periodCode: run.periodCode, currency: 'EUR' as const, items,
            can: { register: mayRegisterPayments(ctx) && items.some((i) => i.state === 'READY' || i.code === 'POSSIBLE_DUPLICATE') },
        };
    }, PAY_RUN_TX);
}
export type SalaryPaymentsView = Awaited<ReturnType<typeof readSalaryPayments>>;
