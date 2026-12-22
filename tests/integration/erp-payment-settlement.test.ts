/**
 * P21.3 — CASH CLEARING PAYMENTS, ONCE (Inflect Business), against the real
 * database with row-level security live and the synthetic provider only.
 *
 * The release gate: of a three-payment batch, two settlements clear exactly
 * their two items, the rejected third stays due, and exporting or releasing
 * again dispatches nothing and settles nothing twice.
 *
 * The failure case: a partial batch is paid twice. With one payment settled,
 * one rejected and one unanswered, only the rejected one can be paid again,
 * to a payee verified anew and under a new approval.
 *
 * And: undoing a match, a payment the bank returns and a return undone each
 * take the payment with them; money whose payment is not certain settles none
 * until a person says which.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { cmd, CODES, importLines } from '../helpers/erp-bank-fixture';
import { PAY_BIC, payDay, payeeIban, paymentBook, paymentTables, type PaymentBook } from '../helpers/erp-payment-fixture';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { createErpPaymentBatch, readErpPaymentBatch } from '@/app-layer/usecases/erp/payment-batches';
import { decideErpPaymentBatch, submitErpPaymentBatch } from '@/app-layer/usecases/erp/payment-approvals';
import { exportErpPaymentFile, refreshErpPaymentStatus, releaseErpPaymentBatch } from '@/app-layer/usecases/erp/payment-dispatch';
import { recordErpPaymentNotice } from '@/app-layer/usecases/erp/payment-notices';
import { linkErpPaymentSettlement } from '@/app-layer/usecases/erp/payment-settlement';
import { createErpPaymentObligation, decideErpPaymentObligation } from '@/app-layer/usecases/erp/payment-obligations';
import { createErpPayee, decideErpPayee } from '@/app-layer/usecases/erp/payment-payees';
import { proposeErpBankMatch } from '@/app-layer/usecases/erp/bank-matches';
import { approveErpBankMatch, decideErpBankUnmatch, requestErpBankUnmatch } from '@/app-layer/usecases/erp/bank-match-posting';
import { getErpSubledgerReconciliation, getErpTrialBalance } from '@/app-layer/usecases/erp/ledger-reports';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
let n = 0;
let w: ReturnType<typeof ledgerWorld>;
let b: PaymentBook;

beforeEach(async () => {
    w = ledgerWorld(prisma, `erpps${++n}`);
    await w.setUp();
    b = await paymentBook(prisma, w, { opening: '1000.00' });
});
afterEach(async () => { await w.tearDown(paymentTables(prisma)); });
afterAll(async () => { await prisma.$disconnect(); });

const cents = (text: string) => Math.round(Number(text) * 100);
async function balance(code: string): Promise<number> {
    const [eur] = (await getErpTrialBalance(await b.clerk(), b.bookId)).currencies;
    const row = eur.rows.find((r) => r.code === code);
    return row ? cents(row.closingDebit) - cents(row.closingCredit) : 0;
}
const linesOf = (batchId: string) => prisma.erpPaymentInstruction.findMany({ where: { batchId, lineState: { not: 'WITHDRAWN' } }, orderBy: { position: 'asc' } });
const states = async (batchId: string) => (await linesOf(batchId)).map((l) => [l.lineState, l.stateCode]);
const counts = () => Promise.all([
    prisma.erpPaymentDispatch.count({ where: { tenantId: w.T1 } }), prisma.erpJournal.count({ where: { tenantId: w.T1 } }),
    prisma.erpAllocation.count({ where: { tenantId: w.T1 } }), prisma.erpPaymentNotice.count({ where: { tenantId: w.T1 } }), prisma.erpPaymentInstruction.count({ where: { tenantId: w.T1 } }),
]);
async function assertBooksAgree() {
    expect((await getErpTrialBalance(await b.clerk(), b.bookId)).currencies.every((c) => c.balanced)).toBe(true);
    expect((await getErpSubledgerReconciliation(await b.clerk(), b.bookId)).agrees).toBe(true);
}
/** What was settled is what bank matches allocated to the bills and what left the bank account. */
async function assertAligned(settledMinor: number) {
    const settled = await prisma.erpPaymentInstruction.aggregate({ where: { tenantId: w.T1, lineState: 'SETTLED' }, _sum: { amountMinor: true } });
    const bills = await prisma.erpJournal.findMany({ where: { tenantId: w.T1, source: { sourceSystem: 'TEST_PURCHASING' } }, select: { openItems: { select: { id: true } } } });
    const allocated = await prisma.erpAllocation.aggregate({ where: { tenantId: w.T1, reversedAt: null, creditItemId: { in: bills.flatMap((j) => j.openItems.map((i) => i.id)) } }, _sum: { amountMinor: true } });
    expect([settled._sum.amountMinor ?? 0, allocated._sum.amountMinor ?? 0, 100000 - await balance(CODES.bank)]).toEqual([settledMinor, settledMinor, settledMinor]);
    await assertBooksAgree();
}

test.each(['BANK_FILE', 'PROVIDER'] as const)('the release gate by %s: two settlements clear two items, the rejected third stays due, and nothing is sent or settled twice', async (channel) => {
    const items = [await b.payable('BILL-1', '300.00'), await b.payable('BILL-2', '120.00'), await b.payable('BILL-3', '75.50')];
    const [alfa, beta, gama] = [await b.payee('Alfa EOOD'), await b.payee('Beta EOOD'), await b.payee('SYN REJECT Gama')];
    const batch = await b.approved([b.line(items[0], alfa, '300.00'), b.line(items[1], beta, '120.00'), b.line(items[2], gama, '75.50')]);
    const release = { expectedVersion: batch.version, channel, ...(channel === 'PROVIDER' ? { provider: 'SYNTHETIC' as const } : {}) };
    const sent = await releaseErpPaymentBatch(await b.owner(), batch.id, release);
    expect(sent).toMatchObject({ replayed: false, batch: { status: 'RELEASED', releasedByUserId: w.user.owner, dispatch: { channel, state: 'SENT', environment: 'TEST' } } });

    const file = channel === 'BANK_FILE' ? await exportErpPaymentFile(await b.clerk(), batch.id) : null;
    if (channel === 'BANK_FILE') {
        expect(await states(batch.id)).toEqual([['DISPATCHED', null], ['DISPATCHED', null], ['DISPATCHED', null]]);
        // Taken again before the bank has answered, it is the same file and sends nothing.
        const first = await counts();
        expect(await exportErpPaymentFile(await b.clerk(), batch.id)).toEqual(file);
        expect(await counts()).toEqual(first);
        const lines = await linesOf(batch.id);
        expect(file?.filename).toMatch(/TEST/);
        expect(file?.body).toContain(lines[2].endToEndRef);
        const say = async (i: number, state: 'ACCEPTED' | 'REJECTED', code?: string) =>
            recordErpPaymentNotice(await b.clerk(), lines[i].id, { expectedVersion: lines[i].version, state, code, at: new Date().toISOString(), evidenceRef: 'STATUS-1', commandId: cmd() });
        for (const i of [0, 1]) expect(await say(i, 'ACCEPTED')).toMatchObject({ outcome: 'APPLIED', payment: { state: 'ACCEPTED' } });
        // Payments the bank took are still the payments in the file.
        expect(await exportErpPaymentFile(await b.clerk(), batch.id)).toEqual(file);
        expect(await say(2, 'REJECTED', 'ACCOUNT_CLOSED')).toMatchObject({ outcome: 'APPLIED', payment: { state: 'REJECTED' } });
    }
    // An acceptance is not cash: everything is still owed.
    expect(await states(batch.id)).toEqual([['ACCEPTED', null], ['ACCEPTED', null], ['REJECTED', channel === 'PROVIDER' ? 'AC04' : 'ACCOUNT_CLOSED']]);
    expect(await Promise.all(items.map((i) => b.owed(i)))).toEqual(['300.00', '120.00', '75.50']);

    const lines = await linesOf(batch.id);
    const first = await b.matched(await b.movedOut('300.00', `PAY ${lines[0].endToEndRef}`), [{ openItemId: items[0], amount: '300.00' }]);
    const second = await b.matched(await b.movedOut('120.00'), [{ openItemId: items[1], amount: '120.00' }]);
    expect((await linesOf(batch.id)).map((l) => [l.lineState, l.settledMatchId])).toEqual([['SETTLED', first], ['SETTLED', second], ['REJECTED', null]]);
    expect(await Promise.all(items.map((i) => b.owed(i)))).toEqual(['0.00', '0.00', '75.50']);
    await assertAligned(42000);

    const before = await counts();
    if (file) {
        // The bank refused one and paid two: the file would pay them again.
        expect(await reasonOf(exportErpPaymentFile(await b.clerk(), batch.id))).toBe('ERP_PAYMENT_FILE_OUT_OF_DATE');
        expect((await readErpPaymentBatch(await b.clerk(), batch.id)).can.export).toBe(false);
    } else {
        await refreshErpPaymentStatus(await b.clerk(), batch.id);
    }
    expect(await releaseErpPaymentBatch(await b.owner(), batch.id, release)).toMatchObject({ replayed: true, batch: { status: 'RELEASED' } });
    expect(await releaseErpPaymentBatch(await b.controller(), batch.id, release)).toMatchObject({ replayed: true });
    expect(await counts()).toEqual(before);
    expect(before[0]).toBe(1);
    expect((await linesOf(batch.id)).map((l) => l.lineState)).toEqual(['SETTLED', 'SETTLED', 'REJECTED']);
    expect(await Promise.all(items.map((i) => b.owed(i)))).toEqual(['0.00', '0.00', '75.50']);
    await assertAligned(42000);
});

test('a partial batch is paid twice: only the rejected payment returns, to a payee verified again and approved again', async () => {
    const items = [await b.payable('BILL-1', '300.00'), await b.payable('BILL-2', '120.00'), await b.payable('BILL-3', '75.50')];
    const [alfa, gama, silent] = [await b.payee('Alfa EOOD'), await b.payee('SYN REJECT Gama'), await b.payee('SYN SILENT Delta')];
    const lineInputs = [b.line(items[0], alfa, '300.00'), b.line(items[1], gama, '120.00'), b.line(items[2], silent, '75.50')];
    const batch = await b.approved(lineInputs);
    await releaseErpPaymentBatch(await b.owner(), batch.id, { expectedVersion: batch.version, channel: 'PROVIDER', provider: 'SYNTHETIC' });
    expect(await states(batch.id)).toEqual([['ACCEPTED', null], ['REJECTED', 'AC04'], ['UNKNOWN', 'NO_ANSWER']]);
    const [paid, rejected, unknown] = await linesOf(batch.id);
    expect(unknown.holdOwnerUserId).toBe(w.user.owner);
    await b.matched(await b.movedOut('300.00', paid.endToEndRef), [{ openItemId: items[0], amount: '300.00' }]);
    await assertAligned(30000);

    // The whole batch again, or any payment of it but the rejected one, is refused.
    const again = (lines: Parameters<typeof b.approved>[0]) => b.approved(lines);
    expect(await reasonOf(again(lineInputs))).toBe('ERP_PAYMENT_EXCEEDS');
    expect(await reasonOf(again([b.line(items[0], alfa, '300.00', paid.id)]))).toBe('ERP_PAYMENT_RETRY_INVALID');
    expect(await reasonOf(again([b.line(items[2], silent, '75.50')]))).toBe('ERP_PAYMENT_EXCEEDS');
    expect(await reasonOf(again([b.line(items[2], silent, '75.50', unknown.id)]))).toBe('ERP_PAYMENT_RETRY_INVALID');
    expect(await reasonOf(releaseErpPaymentBatch(await b.owner(), batch.id, { expectedVersion: batch.version + 1, channel: 'BANK_FILE' }))).toBe('ERP_PAYMENT_ALREADY_RELEASED');

    // The new account is paid only once somebody else confirmed it.
    const moved = await b.payee('Gama Nova EOOD', { verify: false });
    const retry = b.line(items[1], moved, '120.00', rejected.id);
    expect(await reasonOf(again([retry]))).toBe('ERP_PAYEE_NOT_VERIFIED');
    await decideErpPayee(await b.owner(), moved, { expectedVersion: 1, decision: 'VERIFY', verifyMethod: 'BANK_CONFIRMATION', verifyEvidenceRef: 'LETTER-2' });

    // And under an approval of its own.
    const prepared = (await createErpPaymentBatch(await b.clerk(), b.bookId, { batchKind: 'SUPPLIER', bankAccountId: b.bankAccountId, executionDay: payDay(), lines: [retry], commandId: cmd() })).batch;
    const provider = { channel: 'PROVIDER' as const, provider: 'SYNTHETIC' as const };
    expect(await reasonOf(releaseErpPaymentBatch(await b.owner(), prepared.id, { expectedVersion: prepared.version, ...provider }))).not.toBe('resolved');
    const submitted = (await submitErpPaymentBatch(await b.clerk(), prepared.id, { expectedVersion: prepared.version })).batch;
    expect(await reasonOf(releaseErpPaymentBatch(await b.owner(), prepared.id, { expectedVersion: submitted.version, ...provider }))).not.toBe('resolved');
    expect(await prisma.erpPaymentDispatch.count({ where: { tenantId: w.T1 } })).toBe(1);
    const approved = (await decideErpPaymentBatch(await b.owner(), prepared.id, { expectedVersion: submitted.version, decision: 'APPROVE', contentHash: submitted.contentHash as string })).batch;
    await releaseErpPaymentBatch(await b.controller(), prepared.id, { expectedVersion: approved.version, ...provider });
    const [second] = await linesOf(prepared.id);
    expect(second).toMatchObject({ lineState: 'ACCEPTED', retryOfInstructionId: rejected.id, providerLineRef: `SYN-${second.endToEndRef}` });
    expect(await reasonOf(again([b.line(items[1], moved, '120.00', rejected.id)]))).toBe('ERP_PAYMENT_RETRY_INVALID');
    await b.matched(await b.movedOut('120.00', second.endToEndRef), [{ openItemId: items[1], amount: '120.00' }]);

    // The rejected payment stays rejected; the money went to the one made again.
    expect(await states(batch.id)).toEqual([['SETTLED', null], ['REJECTED', 'AC04'], ['UNKNOWN', 'NO_ANSWER']]);
    expect(await states(prepared.id)).toEqual([['SETTLED', null]]);
    expect(await Promise.all(items.map((i) => b.owed(i)))).toEqual(['0.00', '0.00', '75.50']);
    await assertAligned(42000);

    // Asked, the provider answers for the held one. It sends nothing again.
    await refreshErpPaymentStatus(await b.clerk(), batch.id);
    const [a, r, u] = await linesOf(batch.id);
    expect([a, r, u].map((l) => [l.lineState, l.providerLineRef])).toEqual([['SETTLED', `SYN-${a.endToEndRef}`], ['REJECTED', null], ['ACCEPTED', `SYN-${u.endToEndRef}`]]);
    expect(await prisma.erpPaymentDispatch.count({ where: { tenantId: w.T1 } })).toBe(2);
    await b.matched(await b.movedOut('75.50', u.endToEndRef), [{ openItemId: items[2], amount: '75.50' }]);
    expect(await Promise.all(items.map((i) => b.owed(i)))).toEqual(['0.00', '0.00', '0.00']);
    expect(await balance(CODES.payable)).toBe(0);
    await assertAligned(49550);
});

test('undoing a match, a payment the bank returned and that return undone take the payment with them', async () => {
    const item = await b.payable('BILL-1', '300.00');
    const payee = await b.payee('Alfa EOOD');
    const batch = await b.approved([b.line(item, payee, '300.00')]);
    await releaseErpPaymentBatch(await b.owner(), batch.id, { expectedVersion: batch.version, channel: 'PROVIDER', provider: 'SYNTHETIC' });
    const state = async () => (await linesOf(batch.id)).map((l) => [l.lineState, l.settledMatchId])[0];
    const out = await b.movedOut('300.00');
    const undo = async (matchId: string) => {
        const { version } = await prisma.erpBankMatch.findFirstOrThrow({ where: { id: matchId } });
        await requestErpBankUnmatch(await b.clerk(), matchId, { expectedVersion: version, unmatchCode: 'WRONG_ITEM', unmatchDay: payDay() });
        await decideErpBankUnmatch(await b.owner(), matchId, { expectedVersion: version + 1, decision: 'APPROVE' });
    };
    const first = await b.matched(out, [{ openItemId: item, amount: '300.00' }]);
    expect(await state()).toEqual(['SETTLED', first]);
    await undo(first);
    expect(await state()).toEqual(['ACCEPTED', null]);
    expect(await b.owed(item)).toBe('300.00');
    await assertAligned(0);

    const second = await b.matched(out, [{ openItemId: item, amount: '300.00' }]);
    expect(await state()).toEqual(['SETTLED', second]);
    await assertAligned(30000);

    // The bank sends it back: the item is owed again and may be paid again.
    const day = payDay();
    const s = await importLines(await b.clerk(), b, { from: day, to: day, opening: '700.00', closing: '1000.00', lines: [{ day, amount: '300,00', id: cmd(), reference: 'RETURN' }] });
    const back = (await prisma.erpBankStatementLine.findFirstOrThrow({ where: { statementId: s.statement.id } })).movementId as string;
    const returned = await proposeErpBankMatch(await b.clerk(), b.bookId, { commandId: cmd(), movements: [{ movementId: back }], targets: [{ kind: 'RETURN', returnsMatchId: second }] });
    await approveErpBankMatch(await b.owner(), returned.match.id, { expectedVersion: 1 });
    expect(await state()).toEqual(['RETURNED', second]);
    expect([await b.owed(item), await balance(CODES.bank)]).toEqual(['300.00', 100000]);
    await assertBooksAgree();

    // The return was a mistake: undone, the payment is settled again.
    await undo(returned.match.id);
    expect(await state()).toEqual(['SETTLED', second]);
    expect(await b.owed(item)).toBe('0.00');
    await assertAligned(30000);

    // Paid another way while it was returned, the item is not covered twice.
    const again = await proposeErpBankMatch(await b.clerk(), b.bookId, { commandId: cmd(), movements: [{ movementId: back }], targets: [{ kind: 'RETURN', returnsMatchId: second }] });
    await approveErpBankMatch(await b.owner(), again.match.id, { expectedVersion: 1 });
    await b.matched(await b.movedOut('300.00'), [{ openItemId: item, amount: '300.00' }]);
    expect([await state(), await b.owed(item)]).toEqual([['RETURNED', second], '0.00']);
    await undo(again.match.id);
    expect([await state(), await b.owed(item)]).toEqual([['SETTLED', second], '0.00']);
    await assertBooksAgree();
});

test('money that could be either of two payments settles none until a person says which; the bank\'s own reference decides it at once', async () => {
    const item = await b.payable('BILL-1', '400.00');
    const payee = await b.payee('Alfa EOOD');
    const batch = await b.approved([b.line(item, payee, '100.00'), b.line(item, payee, '100.00'), b.line(item, payee, '50.00')]);
    await releaseErpPaymentBatch(await b.owner(), batch.id, { expectedVersion: batch.version, channel: 'PROVIDER', provider: 'SYNTHETIC' });
    const ambiguous = () => prisma.auditLog.count({ where: { tenantId: w.T1, action: 'ERP_PAYMENT_SETTLEMENT_AMBIGUOUS' } });

    const match = await b.matched(await b.movedOut('100.00', 'no reference of ours'), [{ openItemId: item, amount: '100.00' }]);
    expect((await linesOf(batch.id)).map((l) => l.lineState)).toEqual(['ACCEPTED', 'ACCEPTED', 'ACCEPTED']);
    expect([await b.owed(item), await ambiguous()]).toEqual(['300.00', 1]);

    const [one, two, three] = await linesOf(batch.id);
    const link = async (id: string, version: number, matchId = match) => linkErpPaymentSettlement(await b.clerk(), id, { expectedVersion: version, matchId });
    expect(await reasonOf(link(two.id, two.version + 5))).toBe('ERP_STALE_VERSION');
    expect(await link(two.id, two.version)).toMatchObject({ replayed: false, payment: { state: 'SETTLED', settledMatchId: match } });
    expect(await link(two.id, two.version)).toMatchObject({ replayed: true });
    // The money is used up: it was one payment's.
    expect(await reasonOf(link(one.id, one.version))).toBe('ERP_PAYMENT_SETTLEMENT_UNPROVEN');
    expect(await reasonOf(link(three.id, three.version))).toBe('ERP_PAYMENT_SETTLEMENT_UNPROVEN');
    expect(await reasonOf(linkErpPaymentSettlement({ ...(await b.clerk()), apiKeyId: 'k' }, one.id, { expectedVersion: one.version, matchId: match }))).toBe('ERP_PERSON_REQUIRED');
    expect(await reasonOf(linkErpPaymentSettlement(await w.ctxOf(w.T2, 'owner2'), one.id, { expectedVersion: one.version, matchId: match }))).toBe('status-404');
    await assertAligned(10000);

    // An amount no payment has settles none, and is on record.
    await b.matched(await b.movedOut('60.00'), [{ openItemId: item, amount: '60.00' }]);
    expect((await linesOf(batch.id)).map((l) => l.lineState)).toEqual(['ACCEPTED', 'SETTLED', 'ACCEPTED']);
    expect(await ambiguous()).toBe(2);

    // A reference to a payment already settled is not somebody else's money.
    await b.matched(await b.movedOut('100.00', `ref ${two.endToEndRef}`), [{ openItemId: item, amount: '100.00' }]);
    expect((await linesOf(batch.id)).map((l) => l.lineState)).toEqual(['ACCEPTED', 'SETTLED', 'ACCEPTED']);
    expect(await ambiguous()).toBe(3);
    await b.matched(await b.movedOut('50.00', `ref ${three.endToEndRef}`), [{ openItemId: item, amount: '50.00' }]);
    expect((await linesOf(batch.id)).map((l) => l.lineState)).toEqual(['ACCEPTED', 'SETTLED', 'SETTLED']);
});

test('two people approving the same match settle its payment once, and money from before the release is nobody\'s payment', async () => {
    const item = await b.payable('BILL-1', '200.00');
    const payee = await b.payee('Alfa EOOD');
    // Booked in March, long before this batch existed.
    const early = await importLines(await b.clerk(), b, { from: '2026-03-05', to: '2026-03-05', opening: '0.00', closing: '-100.00', lines: [{ day: '2026-03-05', amount: '-100,00', id: cmd() }] });
    const earlyId = (await prisma.erpBankStatementLine.findFirstOrThrow({ where: { statementId: early.statement.id } })).movementId as string;
    const batch = await b.approved([b.line(item, payee, '100.00')]);
    await releaseErpPaymentBatch(await b.owner(), batch.id, { expectedVersion: batch.version, channel: 'BANK_FILE' });
    const old = await b.matched(earlyId, [{ openItemId: item, amount: '100.00' }]);
    const [line] = await linesOf(batch.id);
    expect(line.lineState).toBe('DISPATCHED');
    expect(await reasonOf(linkErpPaymentSettlement(await b.clerk(), line.id, { expectedVersion: line.version, matchId: old }))).toBe('ERP_PAYMENT_SETTLEMENT_UNPROVEN');

    const m = await proposeErpBankMatch(await b.clerk(), b.bookId, { commandId: cmd(), movements: [{ movementId: await b.movedOut('100.00') }], targets: [{ kind: 'OPEN_ITEM', openItemId: item, amount: '-100.00' }] });
    const [owner, controller] = [await b.owner(), await b.controller()];
    await Promise.all([owner, controller].map((ctx) => approveErpBankMatch(ctx, m.match.id, { expectedVersion: 1 })));
    expect(await linesOf(batch.id)).toMatchObject([{ lineState: 'SETTLED', settledMatchId: m.match.id, version: line.version + 1 }]);
    expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'ERP_PAYMENT_SETTLED' } })).toBe(1);
    expect(await b.owed(item)).toBe('0.00');
});

test('a tax payment is settled by the bank naming it; money that only fits its amount waits for a person', async () => {
    const { id: ledgerAccountId } = await createErpAccount(await b.clerk(), b.bookId, { code: '454', label: 'Tax payable', nature: 'CREDIT', kind: 'POSTING', effectiveFrom: '2026-01-01' });
    const { payee } = await createErpPayee(await b.clerk(), b.bookId, { payeeKind: 'TAX_AUTHORITY', legalName: 'Synthetic revenue agency', iban: payeeIban(), bic: PAY_BIC, commandId: cmd() });
    await decideErpPayee(await b.owner(), payee.id, { expectedVersion: 1, decision: 'VERIFY', verifyMethod: 'OFFICIAL_REGISTER', verifyEvidenceRef: 'REG-1' });
    const lines = [];
    for (const [i, amount] of ['90.00', '60.00'].entries()) {
        const { obligation } = await createErpPaymentObligation(await b.clerk(), b.bookId, {
            obligationKind: 'TAX', sourceKey: `VAT/${i}`, sourceRevision: 1, label: 'VAT', payeeId: payee.id, ledgerAccountId, amount, currency: 'EUR', dueDay: payDay(), commandId: cmd(),
        });
        await decideErpPaymentObligation(await b.owner(), obligation.id, { expectedVersion: 1, decision: 'APPROVE' });
        lines.push({ obligationId: obligation.id, payeeId: payee.id, amount, remittance: 'VAT' });
    }
    const draft = (await createErpPaymentBatch(await b.clerk(), b.bookId, { batchKind: 'TAX', bankAccountId: b.bankAccountId, executionDay: payDay(), lines, commandId: cmd() })).batch;
    const sub = (await submitErpPaymentBatch(await b.clerk(), draft.id, { expectedVersion: draft.version })).batch;
    const yes = (await decideErpPaymentBatch(await b.owner(), draft.id, { expectedVersion: sub.version, decision: 'APPROVE', contentHash: sub.contentHash as string })).batch;
    expect(yes.can.channels).toEqual(['PROVIDER']);
    await releaseErpPaymentBatch(await b.owner(), draft.id, { expectedVersion: yes.version, channel: 'PROVIDER', provider: 'SYNTHETIC' });
    const [one, two] = await linesOf(draft.id);
    const paid = async (amount: string, reference: string) => {
        const { match } = await proposeErpBankMatch(await b.clerk(), b.bookId, { commandId: cmd(), movements: [{ movementId: await b.movedOut(amount, reference) }], targets: [{ kind: 'OTHER', accountCode: '454', amount: `-${amount}` }] });
        await approveErpBankMatch(await b.owner(), match.id, { expectedVersion: 1 });
        return match.id;
    };

    // Another debit of the same amount to the same account is not this payment.
    const unnamed = await paid('90.00', 'VAT');
    expect(await states(draft.id)).toEqual([['ACCEPTED', null], ['ACCEPTED', null]]);
    const said = await prisma.auditLog.findMany({ where: { tenantId: w.T1, action: 'ERP_PAYMENT_SETTLEMENT_AMBIGUOUS' } });
    expect(said).toMatchObject([{ entityId: unnamed, detailsJson: { reason: 'REFERENCE', candidates: 1 } }]);
    // A person says it was.
    const linked = await linkErpPaymentSettlement(await b.clerk(), one.id, { expectedVersion: one.version, matchId: unnamed });
    expect(linked).toMatchObject({ payment: { state: 'SETTLED', settledMatchId: unnamed } });
    const named = await paid('60.00', `PAY ${two.endToEndRef}`);
    expect((await linesOf(draft.id)).map((l) => [l.lineState, l.settledMatchId])).toEqual([['SETTLED', unnamed], ['SETTLED', named]]);
});
