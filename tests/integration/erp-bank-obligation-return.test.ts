/**
 * A tax payment the bank sent back (Inflect Business P21), against the real
 * database with row-level security live: the return reverses what was booked
 * to the same account, the amount is to pay again and is paid once more, and
 * undoing the return puts the first payment back. Money that settled no
 * payment of ours is not taken back this way.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { cmd, CODES, importLines } from '../helpers/erp-bank-fixture';
import { PAY_BIC, payDay, payeeIban, paymentBook, paymentTables, type PaymentBook } from '../helpers/erp-payment-fixture';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { createErpPaymentBatch } from '@/app-layer/usecases/erp/payment-batches';
import { decideErpPaymentBatch, submitErpPaymentBatch } from '@/app-layer/usecases/erp/payment-approvals';
import { releaseErpPaymentBatch } from '@/app-layer/usecases/erp/payment-dispatch';
import { createErpPaymentObligation, decideErpPaymentObligation, getErpPaymentObligation } from '@/app-layer/usecases/erp/payment-obligations';
import { createErpPayee, decideErpPayee } from '@/app-layer/usecases/erp/payment-payees';
import { proposeErpBankMatch, suggestErpBankMatches } from '@/app-layer/usecases/erp/bank-matches';
import { approveErpBankMatch, decideErpBankUnmatch, requestErpBankUnmatch } from '@/app-layer/usecases/erp/bank-match-posting';
import { getErpTrialBalance } from '@/app-layer/usecases/erp/ledger-reports';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
let n = 0;
let w: ReturnType<typeof ledgerWorld>;
let b: PaymentBook;
let payeeId: string;
let obligationId: string;

beforeEach(async () => {
    w = ledgerWorld(prisma, `erpor${++n}`);
    await w.setUp();
    b = await paymentBook(prisma, w, { opening: '1000.00' });
    const { id: ledgerAccountId } = await createErpAccount(await b.clerk(), b.bookId, { code: '454', label: 'Tax payable', nature: 'CREDIT', kind: 'POSTING', effectiveFrom: '2026-01-01' });
    const { payee } = await createErpPayee(await b.clerk(), b.bookId, { payeeKind: 'TAX_AUTHORITY', legalName: 'Synthetic revenue agency', iban: payeeIban(), bic: PAY_BIC, commandId: cmd() });
    await decideErpPayee(await b.owner(), payee.id, { expectedVersion: 1, decision: 'VERIFY', verifyMethod: 'OFFICIAL_REGISTER', verifyEvidenceRef: 'REG-1' });
    payeeId = payee.id;
    const { obligation } = await createErpPaymentObligation(await b.clerk(), b.bookId, {
        obligationKind: 'TAX', sourceKey: 'VAT/1', sourceRevision: 1, label: 'VAT', payeeId, ledgerAccountId, amount: '90.00', currency: 'EUR', dueDay: payDay(), commandId: cmd(),
    });
    await decideErpPaymentObligation(await b.owner(), obligation.id, { expectedVersion: 1, decision: 'APPROVE' });
    obligationId = obligation.id;
});
afterEach(async () => { await w.tearDown(paymentTables(prisma)); });
afterAll(async () => { await prisma.$disconnect(); });

/** A batch paying the tax, approved by a second person and sent. */
async function sent(retryOfInstructionId?: string) {
    const lines = [{ obligationId, payeeId, amount: '90.00', remittance: 'VAT', ...(retryOfInstructionId ? { retryOfInstructionId } : {}) }];
    const draft = (await createErpPaymentBatch(await b.clerk(), b.bookId, { batchKind: 'TAX', bankAccountId: b.bankAccountId, executionDay: payDay(), lines, commandId: cmd() })).batch;
    const sub = (await submitErpPaymentBatch(await b.clerk(), draft.id, { expectedVersion: draft.version })).batch;
    const yes = (await decideErpPaymentBatch(await b.owner(), draft.id, { expectedVersion: sub.version, decision: 'APPROVE', contentHash: sub.contentHash as string })).batch;
    await releaseErpPaymentBatch(await b.owner(), draft.id, { expectedVersion: yes.version, channel: 'PROVIDER', provider: 'SYNTHETIC' });
    return prisma.erpPaymentInstruction.findFirstOrThrow({ where: { batchId: draft.id } });
}
async function booked(reference: string): Promise<string> {
    const { match } = await proposeErpBankMatch(await b.clerk(), b.bookId, {
        commandId: cmd(), movements: [{ movementId: await b.movedOut('90.00', reference) }], targets: [{ kind: 'OTHER', accountCode: '454', amount: '-90.00' }],
    });
    await approveErpBankMatch(await b.owner(), match.id, { expectedVersion: 1 });
    return match.id;
}
async function credited(reference = 'RETURN'): Promise<string> {
    const day = payDay();
    const s = await importLines(await b.clerk(), b, { from: day, to: day, opening: '910.00', closing: '1000.00', lines: [{ day, amount: '90,00', id: cmd(), reference }] });
    return (await prisma.erpBankStatementLine.findFirstOrThrow({ where: { statementId: s.statement.id } })).movementId as string;
}
const takeBack = async (movementId: string, matchId: string) =>
    proposeErpBankMatch(await b.clerk(), b.bookId, { commandId: cmd(), movements: [{ movementId }], targets: [{ kind: 'RETURN', returnsMatchId: matchId }] });
const undo = async (matchId: string) => {
    const { version } = await prisma.erpBankMatch.findFirstOrThrow({ where: { id: matchId } });
    await requestErpBankUnmatch(await b.clerk(), matchId, { expectedVersion: version, unmatchCode: 'WRONG_ITEM', unmatchDay: payDay() });
    await decideErpBankUnmatch(await b.owner(), matchId, { expectedVersion: version + 1, decision: 'APPROVE' });
};
const line = async (id: string) => {
    const l = await prisma.erpPaymentInstruction.findUniqueOrThrow({ where: { id } });
    return [l.lineState, l.settledMatchId];
};
const left = async () => (await getErpPaymentObligation(await b.owner(), obligationId)).remaining;
async function net(code: string): Promise<number> {
    const [eur] = (await getErpTrialBalance(await b.clerk(), b.bookId)).currencies;
    expect(eur.balanced).toBe(true);
    const row = eur.rows.find((r) => r.code === code);
    return row ? Math.round((Number(row.closingDebit) - Number(row.closingCredit)) * 100) : 0;
}

test('a tax payment sent back is to pay again, and a new batch pays it once more', async () => {
    const first = await sent();
    const match = await booked(`PAY ${first.endToEndRef}`);
    expect([await line(first.id), await left(), await net('454')]).toEqual([['SETTLED', match], '0.00', 9000]);

    const movementId = await credited(`PAY ${first.endToEndRef}`);
    const { suggestions } = await suggestErpBankMatches(await b.clerk(), movementId);
    expect(suggestions).toContainEqual(expect.objectContaining({ kind: 'RETURN', returnsMatchId: match }));
    const back = await takeBack(movementId, match);
    // Whoever proposed it does not approve it.
    expect(await reasonOf(approveErpBankMatch(await b.clerk(), back.match.id, { expectedVersion: 1 }))).not.toBe('resolved');
    await approveErpBankMatch(await b.owner(), back.match.id, { expectedVersion: 1 });
    expect([await line(first.id), await left(), await net('454'), await net(CODES.bank)]).toEqual([['RETURNED', match], '90.00', 0, 100000]);
    expect(await prisma.erpBankMatch.findUniqueOrThrow({ where: { id: match } })).toMatchObject({ matchStatus: 'RETURNED', returnedByMatchId: back.match.id });

    const second = await sent(first.id);
    const paid = await booked(`PAY ${second.endToEndRef}`);
    expect([await line(first.id), await line(second.id), await left(), await net('454')]).toEqual([['RETURNED', match], ['SETTLED', paid], '0.00', 9000]);
});

test('undoing the return settles the first payment again', async () => {
    const first = await sent();
    const match = await booked(`PAY ${first.endToEndRef}`);
    const back = await takeBack(await credited(), match);
    await approveErpBankMatch(await b.owner(), back.match.id, { expectedVersion: 1 });
    await undo(back.match.id);
    expect([await line(first.id), await left(), await net('454'), await net(CODES.bank)]).toEqual([['SETTLED', match], '0.00', 9000, 91000]);
    expect(await prisma.erpBankMatch.findUniqueOrThrow({ where: { id: match } })).toMatchObject({ matchStatus: 'APPROVED', returnedByMatchId: null });
});

test('money that settled no payment of ours is not taken back this way, nor once it stopped settling one', async () => {
    const other = await booked('Something else');
    const movementId = await credited('Something else');
    expect(await reasonOf(takeBack(movementId, other))).toBe('ERP_BANK_RETURN_NOT_WHOLE');
    expect((await suggestErpBankMatches(await b.clerk(), movementId)).suggestions.filter((s) => s.kind === 'RETURN')).toEqual([]);

    const first = await sent();
    const match = await booked(`PAY ${first.endToEndRef}`);
    const back = await takeBack(movementId, match);
    // Between the proposal and its approval the payment is no longer settled by it.
    await prisma.$transaction([
        prisma.$executeRawUnsafe('SET LOCAL session_replication_role = replica'),
        prisma.$executeRawUnsafe('UPDATE "ErpPaymentInstruction" SET "settledMatchId" = $1 WHERE "id" = $2', other, first.id),
    ]);
    expect(await reasonOf(approveErpBankMatch(await b.owner(), back.match.id, { expectedVersion: 1 }))).toBe('ERP_BANK_RETURN_NOT_WHOLE');
    expect(await prisma.erpBankMatch.findUniqueOrThrow({ where: { id: match } })).toMatchObject({ matchStatus: 'APPROVED' });
});
