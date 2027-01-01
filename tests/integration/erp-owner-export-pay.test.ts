/**
 * ERP's owner export and what the books say of pay (#6956): a pay run's entry, the one that pays a
 * person's salary by transfer, from the bank's own site or in cash, and what takes either back or
 * enters it again are in no kind an Owner reads without the payroll key, nor is the monthly SAF-T
 * file, which holds them all. They go out with `payroll`, so nothing of the books is lost to an
 * Owner who holds it, and a tax paid the same way stays with the books.
 */
import type { PrismaClient } from '@prisma/client';

import { approveErpBankMatch, decideErpBankUnmatch, requestErpBankUnmatch } from '@/app-layer/usecases/erp/bank-match-posting';
import { proposeErpBankMatch } from '@/app-layer/usecases/erp/bank-matches';
import { createErpCashBox } from '@/app-layer/usecases/erp/cash-boxes';
import { decideErpCashVoucher, proposeErpCashVoucher } from '@/app-layer/usecases/erp/cash-vouchers';
import { draftErpJournal, postErpJournal, postErpSourceEvent } from '@/app-layer/usecases/erp/journals';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { decideErpPaymentBatch, submitErpPaymentBatch } from '@/app-layer/usecases/erp/payment-approvals';
import { createErpPaymentBatch } from '@/app-layer/usecases/erp/payment-batches';
import { releaseErpPaymentBatch } from '@/app-layer/usecases/erp/payment-dispatch';
import { createErpPaymentObligation, decideErpPaymentObligation } from '@/app-layer/usecases/erp/payment-obligations';
import { createErpPayee, decideErpPayee } from '@/app-layer/usecases/erp/payment-payees';

import { prismaTestClient } from '../helpers/db';
import { CODES, cmd, grantRestricted, importLines } from '../helpers/erp-bank-fixture';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { filingWorld } from '../helpers/erp-filing-fixture';
import { exportedTo, exportedWithoutKeys } from '../helpers/erp-owner-export';
import { PAY_BIC, TREASURY_KEYS, payDay, payeeIban, paymentBook, paymentTables, type PaymentBook } from '../helpers/erp-payment-fixture';
import { taxWorld } from '../helpers/erp-tax-fixture';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpexppay');
const filings = filingWorld(prisma, w, taxWorld(prisma, w));
let b: PaymentBook;

const SALARY = { minor: 183429, amount: '1834.29' };
const SECOND = { minor: 276183, amount: '2761.83' };
const TAX = { minor: 9000, amount: '90.00' };
/** Salaries no payment batch carries: paid from the bank's own site, in cash, and the undone one entered again by hand. */
const OWN_SITE = { minor: 164757, amount: '1647.57' };
const CASH = { minor: 73861, amount: '738.61' };
const LUNCH = { minor: 1275, amount: '12.75' };
const OPENING = 9000_00;
const text = (minor: number) => (minor / 100).toFixed(2);

/** One approved amount owed to a person or the revenue office, on an account of its own. */
async function owed(kind: 'PAYROLL' | 'TAX', accountCode: string, amount: string): Promise<{ ledgerAccountId: string; payeeId: string; obligationId: string }> {
    const { id: ledgerAccountId } = await createErpAccount(await b.clerk(), b.bookId, { code: accountCode, label: 'Owed', nature: 'CREDIT', kind: 'POSTING', effectiveFrom: '2026-01-01' });
    const { payee } = await createErpPayee(await b.clerk(), b.bookId, { payeeKind: kind === 'TAX' ? 'TAX_AUTHORITY' : 'EMPLOYEE', legalName: `Payee ${accountCode}`, iban: payeeIban(), bic: PAY_BIC, commandId: cmd() });
    await decideErpPayee(await b.owner(), payee.id, { expectedVersion: 1, decision: 'VERIFY', verifyMethod: 'OFFICIAL_REGISTER', verifyEvidenceRef: 'REG-1' });
    const { obligation } = await createErpPaymentObligation(await b.clerk(), b.bookId, {
        obligationKind: kind, sourceKey: `${kind}/${accountCode}`, sourceRevision: 1, label: 'Owed', payeeId: payee.id, ledgerAccountId, amount, currency: 'EUR', dueDay: payDay(), commandId: cmd(),
    });
    await decideErpPaymentObligation(await b.owner(), obligation.id, { expectedVersion: 1, decision: 'APPROVE' });
    return { ledgerAccountId, payeeId: payee.id, obligationId: obligation.id };
}

/** Money that left the bank, booked to that account; the match. */
async function bookedTo(accountCode: string, amount: string, reference?: string): Promise<string> {
    const { match } = await proposeErpBankMatch(await b.clerk(), b.bookId, {
        commandId: cmd(), movements: [{ movementId: await b.movedOut(amount, reference) }], targets: [{ kind: 'OTHER', accountCode, amount: `-${amount}` }],
    });
    await approveErpBankMatch(await b.owner(), match.id, { expectedVersion: 1 });
    return match.id;
}

/** What is owed, paid through the synthetic provider and matched; the match. */
async function paidAndMatched(kind: 'PAYROLL' | 'TAX', accountCode: string, amount: string): Promise<string> {
    const { payeeId, obligationId } = await owed(kind, accountCode, amount);
    const draft = (await createErpPaymentBatch(await b.clerk(), b.bookId, {
        batchKind: kind, bankAccountId: b.bankAccountId, executionDay: payDay(), commandId: cmd(), lines: [{ obligationId, payeeId, amount, remittance: 'Owed' }],
    })).batch;
    const sent = (await submitErpPaymentBatch(await b.clerk(), draft.id, { expectedVersion: draft.version })).batch;
    const yes = (await decideErpPaymentBatch(await b.owner(), draft.id, { expectedVersion: sent.version, decision: 'APPROVE', contentHash: sent.contentHash as string })).batch;
    await releaseErpPaymentBatch(await b.owner(), draft.id, { expectedVersion: yes.version, channel: 'PROVIDER', provider: 'SYNTHETIC' });
    const { endToEndRef } = await prisma.erpPaymentInstruction.findFirstOrThrow({ where: { batchId: draft.id } });
    return bookedTo(accountCode, amount, `PAY ${endToEndRef}`);
}

async function undo(matchId: string): Promise<void> {
    const { version } = await prisma.erpBankMatch.findUniqueOrThrow({ where: { id: matchId } });
    await requestErpBankUnmatch(await b.clerk(), matchId, { expectedVersion: version, unmatchCode: 'WRONG_ITEM', unmatchDay: payDay() });
    await decideErpBankUnmatch(await b.owner(), matchId, { expectedVersion: version + 1, decision: 'APPROVE' });
}

/** The entry a match posted, and the one that reverses it, if any. */
async function entriesOf(matchId: string): Promise<string[]> {
    const posted = (await prisma.erpSourceEvent.findMany({ where: { tenantId: w.T1, documentType: 'BANK_MATCH', sourceId: matchId } })).map((e) => e.journalId);
    return [...posted, ...(await prisma.erpJournal.findMany({ where: { tenantId: w.T1, reversesJournalId: { in: posted } }, select: { id: true } })).map((j) => j.id)];
}

beforeAll(async () => {
    await w.setUp();
    b = await paymentBook(prisma, w, { opening: text(OPENING) });
    for (const who of ['owner', 'clerk'] as const) await grantRestricted(prisma, w.T1, w.user[who], [...TREASURY_KEYS, 'erp.payroll_view']);
});
afterAll(async () => {
    await w.tearDown([...filings.tables(), ...paymentTables(prisma)]);
    await prisma.$disconnect();
});

it('hands out a pay run\'s entry and a paid salary with payroll, whatever became of them, and a paid tax with the books', async () => {
    await createErpAccount(await b.clerk(), b.bookId, { code: '604', label: 'Pay', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01' });
    await createErpAccount(await b.clerk(), b.bookId, { code: '422', label: 'Net pay', nature: 'CREDIT', kind: 'POSTING', controlKind: 'PAYROLL', effectiveFrom: '2026-01-01' });
    const run = await postErpSourceEvent(await b.owner(), b.bookId, {
        eventId: cmd(), sourceSystem: 'ERP', documentType: 'PAY_RUN', sourceId: cmd(), revision: 1, effectType: 'POST', subledger: 'PAYROLL', entryDate: payDay(),
        lines: [{ accountCode: '604', side: 'DEBIT', amount: '3333.33' }, { accountCode: '422', side: 'CREDIT', amount: '3333.33' }],
    });
    const salary = await paidAndMatched('PAYROLL', '421', SALARY.amount);
    const second = await paidAndMatched('PAYROLL', '423', SECOND.amount);
    const tax = await paidAndMatched('TAX', '454', TAX.amount);

    // The first salary comes back from the bank, and that return is then undone. The second is undone itself,
    // which takes the match away from the payment, and then entered again by hand.
    const held = OPENING - SALARY.minor - SECOND.minor - TAX.minor;
    const { statement } = await importLines(await b.clerk(), b, {
        from: payDay(), to: payDay(), opening: text(held), closing: text(held + SALARY.minor), lines: [{ day: payDay(), amount: SALARY.amount.replace('.', ','), id: cmd(), reference: 'RETURN' }],
    });
    const movementId = (await prisma.erpBankStatementLine.findFirstOrThrow({ where: { statementId: statement.id } })).movementId as string;
    const back = (await proposeErpBankMatch(await b.clerk(), b.bookId, { commandId: cmd(), movements: [{ movementId }], targets: [{ kind: 'RETURN', returnsMatchId: salary }] })).match.id;
    await approveErpBankMatch(await b.owner(), back, { expectedVersion: 1 });
    await undo(back);
    await undo(second);
    expect(await prisma.erpPaymentInstruction.count({ where: { tenantId: w.T1, settledMatchId: second } })).toBe(0);
    const again = await draftErpJournal(await b.clerk(), b.bookId, {
        commandId: cmd(), entryDate: payDay(), documentDate: payDay(), memo: 'Again',
        lines: [{ accountCode: '423', side: 'DEBIT', amount: SECOND.amount }, { accountCode: CODES.transit, side: 'CREDIT', amount: SECOND.amount }],
    });
    await postErpJournal(await b.owner(), again.id, { expectedVersion: again.version });

    // Two more are paid outside any batch: one from the bank's own site, one in cash, and a lunch beside it.
    await owed('PAYROLL', '424', OWN_SITE.amount);
    const ownSite = await bookedTo('424', OWN_SITE.amount);
    const inCash = await owed('PAYROLL', '425', CASH.amount);
    const till = await createErpAccount(await b.clerk(), b.bookId, { code: '501', label: 'Till', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01' });
    const meals = await createErpAccount(await b.clerk(), b.bookId, { code: '609', label: 'Meals', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01' });
    const transit = await prisma.erpAccount.findFirstOrThrow({ where: { bookId: b.bookId, code: CODES.transit } });
    const box = await createErpCashBox(await b.clerk(), b.bookId, { boxLabel: 'Till', currency: 'EUR', ledgerAccountId: till.id, custodianUserId: w.user.owner });
    const voucher = async (kind: 'RECEIPT' | 'PAYMENT', amount: string, counterAccountId: string) => {
        const { voucher: v } = await proposeErpCashVoucher(await b.clerk(), b.bookId, { commandId: cmd(), cashBoxId: box.id, kind, amount, day: payDay(), counterAccountId, memo: 'Till money' });
        await decideErpCashVoucher(await b.owner(), v.id, { expectedVersion: 1, decision: 'APPROVE' });
        return prisma.erpCashVoucher.findUniqueOrThrow({ where: { id: v.id } });
    };
    await voucher('RECEIPT', '1000.00', transit.id);
    const salaryInCash = await voucher('PAYMENT', CASH.amount, inCash.ledgerAccountId);
    const lunch = await voucher('PAYMENT', LUNCH.amount, meals.id);

    const ofPay = [run.id, ...await entriesOf(salary), ...await entriesOf(back), ...await entriesOf(second), again.id, ...await entriesOf(ownSite), salaryInCash.journalId as string].sort();
    expect(ofPay).toHaveLength(9);

    // An Owner with the keys takes every entry of the books, each in one kind.
    const { rows } = await exportedTo(await b.owner());
    const entries = (kind: string) => rows.filter((r) => r.kind === kind && r.record === 'journal').map((r) => r.id as string);
    expect(entries('payroll').sort()).toEqual(ofPay);
    expect([...entries('books'), ...entries('payroll')].sort()).toEqual((await prisma.erpJournal.findMany({ where: { tenantId: w.T1 }, select: { id: true } })).map((j) => j.id).sort());
    expect(entries('books')).toEqual(expect.arrayContaining([...await entriesOf(tax), lunch.journalId]));
    const vouchers = (kind: string) => rows.filter((r) => r.kind === kind && r.record === 'cash-voucher').map((r) => r.id as string);
    expect(vouchers('payroll-payments')).toEqual([salaryInCash.id]);
    expect(vouchers('payments')).toHaveLength(2);

    // And one without them is told of no pay in any kind.
    await grantRestricted(prisma, w.T1, w.user.owner, []);
    const open = await exportedWithoutKeys(await b.owner());
    expect(open).toContain(`"totalMinor":${TAX.minor}`);
    const figures = [SALARY, SECOND, OWN_SITE, CASH, { minor: 333333, amount: '3333.33' }].flatMap(({ minor, amount }) => [String(minor), amount]);
    expect(figures.filter((figure) => open.includes(figure))).toEqual([]);
    expect(open).not.toContain('PAY_RUN');
});

it('hands out the monthly SAF-T file with payroll, and every other file of a filing with the filings', async () => {
    const part = async (filingService: string, datasetKind: string, periodLabel: string, partKind: string) => {
        const packet = await prisma.erpFilingPacket.create({ data: {
            tenantId: w.T1, bookId: b.bookId, filingService, datasetKind, periodLabel, revision: 1, packetStatus: 'BUILDING', rulesetVersion: 'stand-in/1',
            rulesetHash: 'c'.repeat(64), sourceHash: 'b'.repeat(64), preparedByUserId: w.user.clerk, commandId: cmd(), commandHash: 'd'.repeat(64),
        } });
        return (await prisma.erpFilingPacketPart.create({ data: {
            tenantId: w.T1, packetId: packet.id, partKind, partNo: 1, partSha256: 'e'.repeat(64), byteLength: 3, recordCount: 1, filingPartBase64: 'YWJj',
        } })).id;
    };
    await filings.approveScope(b.bookId, 'SAF_T');
    await filings.approveScope(b.bookId, 'CIT_ANNUAL_RETURN');
    const month = await part('SAF_T', 'MONTHLY', '2026-01', 'SAFT_XML');
    const others = [await part('SAF_T', 'ANNUAL', '2026', 'SAFT_XML'), await part('CIT_ANNUAL_RETURN', 'ANNUAL_RETURN', '2026', 'CIT_SCHEDULE')];

    await grantRestricted(prisma, w.T1, w.user.owner, ['erp.payroll_view']);
    const { rows } = await exportedTo(await b.owner());
    const parts = (kind: string) => rows.filter((r) => r.kind === kind && r.record === 'filing-packet-part').map((r) => r.id as string);
    expect(parts('payroll')).toEqual([month]);
    expect(parts('filings').sort()).toEqual([...others].sort());

    await grantRestricted(prisma, w.T1, w.user.owner, []);
    expect(await exportedWithoutKeys(await b.owner())).not.toContain(month);
});
