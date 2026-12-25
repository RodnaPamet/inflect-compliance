/**
 * Paying suppliers in the bank suites' synthetic treasury (Inflect Business
 * P21.3): the book open through this month, a payment limit in force, both
 * restricted keys given to the owner, the controller and the clerk of T1, and
 * helpers that take a payable to a released batch and to the bank statement.
 *
 * The clerk prepares, the owner approves, and either OWNER releases. Every
 * IBAN is made up and nothing leaves the process.
 */
import type { PrismaClient } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { postErpSourceEvent } from '@/app-layer/usecases/erp/journals';
import { createErpPayee, decideErpPayee } from '@/app-layer/usecases/erp/payment-payees';
import { decideErpPaymentLimit, proposeErpPaymentLimit } from '@/app-layer/usecases/erp/payment-limits';
import { createErpPaymentBatch, type ErpPaymentLineInput } from '@/app-layer/usecases/erp/payment-batches';
import { decideErpPaymentBatch, submitErpPaymentBatch } from '@/app-layer/usecases/erp/payment-approvals';
import { proposeErpBankMatch } from '@/app-layer/usecases/erp/bank-matches';
import { approveErpBankMatch } from '@/app-layer/usecases/erp/bank-match-posting';
import { listErpOpenItems } from '@/app-layer/usecases/erp/open-items';
import { localDateOf } from '@/lib/tasks/deadline';
import { bankBook, bankTables, cmd, CODES, grantRestricted, ibanOf, importLines, type BankBook } from './erp-bank-fixture';
import type { LedgerWorld } from './erp-ledger-fixture';

export const PAY_BIC = 'BNBGBGSF';
export const TREASURY_KEYS = ['erp.bank_view', 'erp.treasury_view'];
/** Today where the book is kept. */
export const payDay = () => localDateOf(new Date(), 'Europe/Sofia');

/** Synthetic payee accounts, a new one each time. */
let accounts = 0;
export const payeeIban = () => ibanOf('BG', `BNBG966110203${String(50000 + ++accounts)}`);

const minorOf = (text: string) => Math.round(Number(text) * 100);
const textOf = (minor: number) => (minor / 100).toFixed(2);

export interface PaymentBook extends BankBook {
    clerk(): Promise<RequestContext>;
    owner(): Promise<RequestContext>;
    controller(): Promise<RequestContext>;
    /** Something the book owes its supplier; the open item's id. */
    payable(ref: string, amount: string): Promise<string>;
    /** An account of the supplier, verified unless told not to. */
    payee(legalName: string, opts?: { verify?: boolean }): Promise<string>;
    /** What a batch line says about one item. */
    line(openItemId: string, payeeId: string, amount: string, retryOfInstructionId?: string): ErpPaymentLineInput;
    prepared(lines: readonly ErpPaymentLineInput[]): Promise<Batch>;
    approved(lines: readonly ErpPaymentLineInput[]): Promise<Batch>;
    /** Money leaving the main account today; the movement's id. */
    movedOut(amount: string, reference?: string): Promise<string>;
    /** A match of a movement with what it paid, approved; its id. */
    matched(movementId: string, parts: ReadonlyArray<{ openItemId: string; amount: string }>): Promise<string>;
    /** What is still owed on an item. */
    owed(openItemId: string): Promise<string>;
}
type Batch = Awaited<ReturnType<typeof createErpPaymentBatch>>['batch'];


export async function paymentBook(prisma: PrismaClient, w: LedgerWorld, opts: { opening?: string } = {}): Promise<PaymentBook> {
    const b = await bankBook(prisma, w, { opening: opts.opening ?? '1000.00' });
    for (const who of ['owner', 'controller', 'clerk'] as const) await grantRestricted(prisma, w.T1, w.user[who], TREASURY_KEYS);
    await grantRestricted(prisma, w.T2, w.user.owner2, TREASURY_KEYS);
    const clerk = () => w.ctxOf(w.T1, 'clerk');
    const owner = () => w.ctxOf(w.T1, 'owner');
    const controller = () => w.ctxOf(w.T1, 'controller');
    const now = payDay();
    for (let y = 2026, m = 4; `${y}-${String(m).padStart(2, '0')}` <= now.slice(0, 7); m === 12 ? (y += 1, m = 1) : (m += 1)) {
        await openErpFiscalPeriod(await clerk(), b.bookId, { periodCode: `${y}-${String(m).padStart(2, '0')}` });
    }
    const limit = await proposeErpPaymentLimit(await clerk(), b.bookId, {
        bankAccountId: b.bankAccountId, debtorBic: PAY_BIC, instructionMax: '5000.00', batchMax: '20000.00', dayMax: '100000.00', approvalDays: 7, commandId: cmd(),
    });
    await decideErpPaymentLimit(await owner(), limit.limit.id, { expectedVersion: limit.limit.version, decision: 'IN_FORCE' });

    let bank = minorOf(opts.opening ?? '1000.00');
    const prepared = async (lines: readonly ErpPaymentLineInput[]): Promise<Batch> => {
        const made = await createErpPaymentBatch(await clerk(), b.bookId, { batchKind: 'SUPPLIER', bankAccountId: b.bankAccountId, executionDay: payDay(), lines, commandId: cmd() });
        return (await submitErpPaymentBatch(await clerk(), made.batch.id, { expectedVersion: made.batch.version })).batch;
    };
    return {
        ...b, clerk, owner, controller, prepared,
        approved: async (lines) => {
            const s = await prepared(lines);
            return (await decideErpPaymentBatch(await owner(), s.id, { expectedVersion: s.version, decision: 'APPROVE', contentHash: s.contentHash as string })).batch;
        },
        payable: async (ref, amount) => {
            const sourceId = cmd();
            await postErpSourceEvent(await clerk(), b.bookId, {
                eventId: sourceId, sourceSystem: 'TEST_PURCHASING', documentType: 'BILL', sourceId, revision: 1, effectType: 'BILL', subledger: 'PAYABLE', entryDate: payDay(),
                lines: [{ accountCode: CODES.fee, side: 'DEBIT', amount }, { accountCode: CODES.payable, side: 'CREDIT', amount, supplierId: b.supplierId, documentRef: ref }],
            });
            return (await prisma.erpOpenItem.findFirstOrThrow({ where: { tenantId: w.T1, documentRef: ref } })).id;
        },
        payee: async (legalName, o = {}) => {
            const made = await createErpPayee(await clerk(), b.bookId, { payeeKind: 'SUPPLIER', supplierId: b.supplierId, legalName, iban: payeeIban(), bic: PAY_BIC, commandId: cmd() });
            if (o.verify !== false) {
                await decideErpPayee(await owner(), made.payee.id, { expectedVersion: made.payee.version, decision: 'VERIFY', verifyMethod: 'CALL_BACK_KNOWN_NUMBER', verifyEvidenceRef: 'CALL-1' });
            }
            return made.payee.id;
        },
        line: (openItemId, payeeId, amount, retryOfInstructionId) => ({ openItemId, payeeId, amount, remittance: 'Invoice', ...(retryOfInstructionId ? { retryOfInstructionId } : {}) }),
        movedOut: async (amount, reference = '') => {
            const minor = minorOf(amount);
            const day = payDay();
            const s = await importLines(await clerk(), b, {
                from: day, to: day, opening: textOf(bank), closing: textOf(bank - minor), lines: [{ day, amount: `-${amount.replace('.', ',')}`, id: cmd(), reference }],
            });
            bank -= minor;
            return (await prisma.erpBankStatementLine.findFirstOrThrow({ where: { statementId: s.statement.id } })).movementId as string;
        },
        matched: async (movementId, parts) => {
            const m = await proposeErpBankMatch(await clerk(), b.bookId, { commandId: cmd(), movements: [{ movementId }], targets: parts.map((p) => ({ kind: 'OPEN_ITEM' as const, openItemId: p.openItemId, amount: `-${p.amount}` })) });
            await approveErpBankMatch(await owner(), m.match.id, { expectedVersion: 1 });
            return m.match.id;
        },
        owed: async (openItemId) =>
            (await listErpOpenItems(await clerk(), b.bookId, { counterparty: 'SUPPLIER', asOfDay: payDay(), includeSettled: true })).items.find((i) => i.id === openItemId)?.owed as string,
    };
}

type Del = ReturnType<typeof bankTables>[number];
/** What a payment suite removes, in order, before the bank suites' own tables. */
export function paymentTables(prisma: PrismaClient): Del[] {
    return [
        (q) => prisma.taskLink.deleteMany(q),
        (q) => prisma.task.deleteMany(q),
        (q) => prisma.erpPaymentNotice.deleteMany(q),
        (q) => prisma.erpPaymentApproval.deleteMany(q),
        (q) => prisma.erpPaymentDispatch.deleteMany(q),
        (q) => prisma.erpPaymentInstruction.deleteMany({ where: { ...q.where, retryOfInstructionId: { not: null } } }),
        (q) => prisma.erpPaymentInstruction.deleteMany(q),
        (q) => prisma.erpPaymentBatch.deleteMany(q),
        (q) => prisma.erpPaymentLimit.deleteMany(q),
        (q) => prisma.erpPaymentObligation.deleteMany(q),
        (q) => prisma.erpPayee.deleteMany(q),
        ...bankTables(prisma),
    ];
}
