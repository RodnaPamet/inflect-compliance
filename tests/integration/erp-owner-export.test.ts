/**
 * ERP's owner export (Inflect Business P27), contract `inflect-erp-export/1`,
 * through the Platform export and against the real database: every kind reads,
 * amounts are text, pages follow each other by id, and nothing says what a
 * person is paid or where anybody banks.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { CODES, cmd, grantRestricted, importLines, postedInvoice } from '../helpers/erp-bank-fixture';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { PAY_BIC, TREASURY_KEYS, payDay, payeeIban, paymentBook, paymentTables, type PaymentBook } from '../helpers/erp-payment-fixture';
import { rawRows } from '../helpers/erp-raw-rows';
import { approveErpBankMatch, decideErpBankUnmatch, requestErpBankUnmatch } from '@/app-layer/usecases/erp/bank-match-posting';
import { proposeErpBankMatch } from '@/app-layer/usecases/erp/bank-matches';
import { postErpSourceEvent } from '@/app-layer/usecases/erp/journals';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { decideErpPaymentBatch, submitErpPaymentBatch } from '@/app-layer/usecases/erp/payment-approvals';
import { createErpPaymentBatch } from '@/app-layer/usecases/erp/payment-batches';
import { releaseErpPaymentBatch } from '@/app-layer/usecases/erp/payment-dispatch';
import { createErpPaymentObligation, decideErpPaymentObligation } from '@/app-layer/usecases/erp/payment-obligations';
import { createErpPayee, decideErpPayee } from '@/app-layer/usecases/erp/payment-payees';
import { MODULE_EXPORT_PAGE_SIZE, exportModuleRecordsPage, readModuleExportStatus } from '@/app-layer/usecases/module-owner-export';
import { ERP_EXPORT_KINDS, type ErpExportKind } from '@/lib/modules/erp/exports';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpownexp');
let b: PaymentBook;

type Row = Record<string, unknown>;
async function all(kind: ErpExportKind): Promise<Row[]> {
    const rows: Row[] = [];
    let cursor: string | null = null;
    do {
        const page: Awaited<ReturnType<typeof exportModuleRecordsPage>> = await exportModuleRecordsPage(await b.owner(), 'erp', kind, cursor);
        expect([page.contract, page.module, page.kind]).toEqual(['inflect-erp-export/1', 'ERP', kind]);
        rows.push(...page.rows);
        cursor = page.nextCursor;
    } while (cursor !== null);
    return rows;
}

const SALARY = { minor: 123456, amount: '1234.56' };
const TAX = { minor: 9000, amount: '90.00' };

/** One amount owed, paid through the synthetic provider and matched; the match. */
async function paidAndMatched(kind: 'PAYROLL' | 'TAX', accountCode: string, amount: string): Promise<string> {
    const iban = payeeIban();
    const { id: ledgerAccountId } = await createErpAccount(await b.clerk(), b.bookId, { code: accountCode, label: 'Owed', nature: 'CREDIT', kind: 'POSTING', effectiveFrom: '2026-01-01' });
    const { payee } = await createErpPayee(await b.clerk(), b.bookId, { payeeKind: kind === 'TAX' ? 'TAX_AUTHORITY' : 'EMPLOYEE', legalName: `Payee ${accountCode}`, iban, bic: PAY_BIC, commandId: cmd() });
    await decideErpPayee(await b.owner(), payee.id, { expectedVersion: 1, decision: 'VERIFY', verifyMethod: 'OFFICIAL_REGISTER', verifyEvidenceRef: 'REG-1' });
    const { obligation } = await createErpPaymentObligation(await b.clerk(), b.bookId, {
        obligationKind: kind, sourceKey: `${kind}/1`, sourceRevision: 1, label: 'Owed', payeeId: payee.id, ledgerAccountId, amount, currency: 'EUR', dueDay: payDay(), commandId: cmd(),
    });
    await decideErpPaymentObligation(await b.owner(), obligation.id, { expectedVersion: 1, decision: 'APPROVE' });
    const draft = (await createErpPaymentBatch(await b.clerk(), b.bookId, {
        batchKind: kind, bankAccountId: b.bankAccountId, executionDay: payDay(), commandId: cmd(), lines: [{ obligationId: obligation.id, payeeId: payee.id, amount, remittance: 'Owed' }],
    })).batch;
    const sent = (await submitErpPaymentBatch(await b.clerk(), draft.id, { expectedVersion: draft.version })).batch;
    const yes = (await decideErpPaymentBatch(await b.owner(), draft.id, { expectedVersion: sent.version, decision: 'APPROVE', contentHash: sent.contentHash as string })).batch;
    await releaseErpPaymentBatch(await b.owner(), draft.id, { expectedVersion: yes.version, channel: 'PROVIDER', provider: 'SYNTHETIC' });
    const { endToEndRef } = await prisma.erpPaymentInstruction.findFirstOrThrow({ where: { batchId: draft.id } });
    const { match } = await proposeErpBankMatch(await b.clerk(), b.bookId, {
        commandId: cmd(), movements: [{ movementId: await b.movedOut(amount, `PAY ${endToEndRef}`) }], targets: [{ kind: 'OTHER', accountCode, amount: `-${amount}` }],
    });
    await approveErpBankMatch(await b.owner(), match.id, { expectedVersion: 1 });
    return match.id;
}
const journalsOf = async (matchId: string) => (await prisma.erpSourceEvent.findMany({ where: { tenantId: w.T1, documentType: 'BANK_MATCH', sourceId: matchId } })).map((e) => e.journalId as string);

beforeAll(async () => {
    await w.setUp();
    b = await paymentBook(prisma, w, { opening: '5000.00' });
    for (const who of ['owner', 'clerk'] as const) await grantRestricted(prisma, w.T1, w.user[who], [...TREASURY_KEYS, 'erp.payroll_view']);
});
const EXTRA = ['ErpStockMovementLine', 'ErpStockMovement', 'ErpSupplierBill', 'ErpItem', 'ErpUnit'];
afterAll(async () => {
    await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        for (const table of EXTRA) await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = ANY($1::text[])`, w.tenants);
    });
    await w.tearDown(paymentTables(prisma));
    await prisma.$disconnect();
});

test('the export says what it holds, and refuses what it does not', async () => {
    expect(await readModuleExportStatus(await b.owner(), 'erp')).toMatchObject({ module: 'ERP', open: true, contract: 'inflect-erp-export/1', kinds: [...ERP_EXPORT_KINDS] });
    for (const kind of ['payslips', 'bank-accounts', 'payees']) {
        expect(await reasonOf(exportModuleRecordsPage(await b.owner(), 'erp', kind, null))).toBe('MODULE_EXPORT_UNKNOWN_KIND');
    }
    expect(await reasonOf(exportModuleRecordsPage(await b.clerk(), 'erp', 'customers', null))).toBe('MODULE_EXPORT_NEEDS_OWNER');
});

test('every kind reads, with amounts, quantities and days as text, and no other workspace\'s record', async () => {
    await postedInvoice(prisma, await b.clerk(), b, 40000);
    await b.payable('BILL-9', '55.10');
    const [unitId] = await rawRows(prisma, [['ErpUnit', { tenantId: w.T1, unitCode: 'PCE' }]]);
    const [itemId] = await rawRows(prisma, [['ErpItem', { tenantId: w.T1, sku: 'SKU-1', itemKind: 'GOODS', listPrice: '12.5000', unitId, source: 'DIRECT', status: 'ACTIVE' }]]);
    const [, movementId] = await rawRows(prisma, [
        ['ErpSupplierBill', {
            tenantId: w.T1, bookId: b.bookId, supplierId: b.supplierId, status: 'APPROVED', billNumber: 'B-77', billNumberKey: 'B77', documentDay: '2026-03-01', dueDay: '2026-03-31',
            currency: 'EUR', linesJson: JSON.stringify([{ vatRateBp: 2000, netMinor: 10050 }]), netMinor: 10050, vatMinor: 2010, grossMinor: 12060, expenseAccountCode: '602',
            fileStorageKey: `statutory/${w.T1}/bill.pdf`, fileSha256: 'a'.repeat(64), commandHash: 'b'.repeat(64), sizeBytes: 100, mimeType: 'application/pdf', ocrProvider: 'SYNTHETIC', uploadedByUserId: w.user.clerk,
            captureFlags: [], reviewFlags: [], correctedFields: [], decidedByUserId: w.user.owner, decidedAt: new Date('2026-03-02T00:00:00.000Z'),
            payeeIbanHash: 'hash-of-an-account', payeeIbanTail: 'QXZQ', readingJson: JSON.stringify({ iban: 'BG80BNBG9661102034QXZQ' }),
        }],
        ['ErpStockMovement', { tenantId: w.T1, kind: 'RECEIPT', sourceKind: 'DIRECT', warehouseCode: 'MAIN', movementNumber: 7, lineCount: 1, commandHash: 'c'.repeat(64) }],
    ]);
    await rawRows(prisma, [['ErpStockMovementLine', { tenantId: w.T1, movementId, itemId, lineNo: 1, itemSku: 'SKU-1', kind: 'RECEIPT', onHandDelta: '2.500000', reservedDelta: '0', quantityText: '2.5', unitCode: 'PCE' }]]);

    const by = Object.fromEntries(await Promise.all(ERP_EXPORT_KINDS.map(async (k) => [k, await all(k)] as const))) as Record<ErpExportKind, Row[]>;
    for (const kind of ERP_EXPORT_KINDS) {
        expect([kind, by[kind].length > 0]).toEqual([kind, true]);
        expect([kind, by[kind].flatMap((r) => Object.keys(r)).filter((k) => /minor|tenantId|iban|hash$|commandId|UserId/i.test(k) && k !== 'contentHash')]).toEqual([kind, []]);
    }
    expect(by['catalog-items'][0]).toMatchObject({ sku: 'SKU-1', unitCode: 'PCE', listPrice: '12.5000' });
    expect(by['sales-documents'][0]).toMatchObject({ kind: 'INVOICE', issueDay: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), net: '400.00', lines: [{ net: '400.00' }] });
    expect(by['supplier-bills'][0]).toMatchObject({ billNumber: 'B-77', net: '100.50', vat: '20.10', gross: '120.60', lines: [{ vatRateBp: 2000, net: '100.50' }] });
    expect(by['open-items'].map((r) => r.amount)).toContain('-55.10');
    expect(by['stock-movements'][0]).toMatchObject({ movementNumber: 7, lines: [{ itemSku: 'SKU-1', quantity: '2.5', onHandDelta: '2.5', reservedDelta: '0' }] });
    // The files hold together: each journal has its lines, and they balance.
    for (const j of by.journals) {
        const lines = by['journal-lines'].filter((l) => l.journalId === j.id);
        expect(lines).toHaveLength(j.lineCount as number);
        expect(lines.reduce((s, l) => s + Math.round(Number(l.debit) * 100), 0)).toBe(lines.reduce((s, l) => s + Math.round(Number(l.credit) * 100), 0));
    }
    // The account's last characters are capital letters, which no generated id holds: four digits once turned up inside a random id.
    expect(JSON.stringify(by)).not.toMatch(/QXZQ|BNBG9661|hash-of-an-account/);
    const theirs = await exportModuleRecordsPage(await w.ctxOf(w.T2, 'owner2'), 'erp', 'journals', null);
    expect(theirs).toMatchObject({ rows: [], nextCursor: null });
});

test('a pay run\'s journal and a paid salary stay out with their lines, a paid tax stays in', async () => {
    const cost = await createErpAccount(await b.clerk(), b.bookId, { code: '604', label: 'Pay', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01' });
    await createErpAccount(await b.clerk(), b.bookId, { code: '422', label: 'Net pay', nature: 'CREDIT', kind: 'POSTING', controlKind: 'PAYROLL', effectiveFrom: '2026-01-01' });
    expect(cost.id).toBeTruthy();
    const run = await postErpSourceEvent(await b.owner(), b.bookId, {
        eventId: cmd(), sourceSystem: 'ERP', documentType: 'PAY_RUN', sourceId: cmd(), revision: 1, effectType: 'POST', subledger: 'PAYROLL', entryDate: payDay(),
        lines: [{ accountCode: '604', side: 'DEBIT', amount: '3333.33' }, { accountCode: '422', side: 'CREDIT', amount: '3333.33' }],
    });
    const salary = await paidAndMatched('PAYROLL', '421', SALARY.amount);
    const tax = await paidAndMatched('TAX', '454', TAX.amount);

    // The salary comes back, and the return is then undone: four journals that each name the amount.
    const day = payDay();
    const held = 5000_00 - SALARY.minor - TAX.minor;
    const text = (minor: number) => (minor / 100).toFixed(2);
    const s = await importLines(await b.clerk(), b, {
        from: day, to: day, opening: text(held), closing: text(held + SALARY.minor), lines: [{ day, amount: SALARY.amount.replace('.', ','), id: cmd(), reference: 'RETURN' }],
    });
    const movementId = (await prisma.erpBankStatementLine.findFirstOrThrow({ where: { statementId: s.statement.id } })).movementId as string;
    const back = (await proposeErpBankMatch(await b.clerk(), b.bookId, { commandId: cmd(), movements: [{ movementId }], targets: [{ kind: 'RETURN', returnsMatchId: salary }] })).match.id;
    await approveErpBankMatch(await b.owner(), back, { expectedVersion: 1 });
    const { version } = await prisma.erpBankMatch.findUniqueOrThrow({ where: { id: back } });
    await requestErpBankUnmatch(await b.clerk(), back, { expectedVersion: version, unmatchCode: 'WRONG_ITEM', unmatchDay: day });
    await decideErpBankUnmatch(await b.owner(), back, { expectedVersion: version + 1, decision: 'APPROVE' });

    const named = [...await journalsOf(salary), ...await journalsOf(back)];
    const undone = (await prisma.erpJournal.findMany({ where: { tenantId: w.T1, reversesJournalId: { in: named } } })).map((j) => j.id);
    expect([named.length, undone.length]).toEqual([2, 1]);
    const [journals, lines] = [await all('journals'), await all('journal-lines')];
    const out = [run.id, ...named, ...undone];
    expect(journals.filter((j) => out.includes(j.id as string))).toEqual([]);
    expect(lines.filter((l) => out.includes(l.journalId as string))).toEqual([]);
    for (const kind of ERP_EXPORT_KINDS) expect([kind, JSON.stringify(await all(kind)).match(/1234\.56|3333\.33/g)]).toEqual([kind, null]);
    const [taxJournal] = await journalsOf(tax);
    expect(journals.find((j) => j.id === taxJournal)).toMatchObject({ total: TAX.amount, source: { documentType: 'BANK_MATCH' } });
    expect(lines.filter((l) => l.journalId === taxJournal).map((l) => l.accountCode).sort()).toEqual(['454', CODES.bank]);
});

test('a long list reads page by page, each record once', async () => {
    await prisma.erpCustomer.createMany({
        data: Array.from({ length: MODULE_EXPORT_PAGE_SIZE + 3 }, (_, i) => ({ tenantId: w.T1, customerNumber: 9000 + i, legalName: `Many ${i}`, legalNameKey: `many ${i}`, partyKind: 'COMPANY' as const, countryCode: 'BG' })),
    });
    const first = await exportModuleRecordsPage(await b.owner(), 'erp', 'customers', null);
    expect([first.rows.length, first.nextCursor]).toEqual([MODULE_EXPORT_PAGE_SIZE, first.rows[MODULE_EXPORT_PAGE_SIZE - 1].id]);
    const rows = await all('customers');
    expect(rows).toHaveLength(await prisma.erpCustomer.count({ where: { tenantId: w.T1 } }));
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
});
