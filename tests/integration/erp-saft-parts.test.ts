/**
 * Each part a SAF-T file is made of, asked on its own (Inflect Business P19),
 * against the real database: what a section reads, what it says is missing,
 * and that the steps give one file however they are taken.
 */
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { prismaTestClient } from '../helpers/db';
import { reasonOf } from '../helpers/erp-ledger-fixture';
import { months, saftWorld } from '../helpers/erp-saft-world';
import type { AssetBook } from '../helpers/erp-assets-fixture';
import { updateErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { createErpItem, createErpUnit } from '@/app-layer/usecases/erp/master-records';
import { annualFlow } from '@/app-layer/usecases/erp/saft/annual-build';
import { runSaftStep } from '@/app-layer/usecases/erp/saft/build';
import { loadSaftCompanyInTx, nraAccountOf, saftSpanOf, type SaftCompany } from '@/app-layer/usecases/erp/saft/company';
import { SaftFindings } from '@/app-layer/usecases/erp/saft/findings';
import { monthlyFlow } from '@/app-layer/usecases/erp/saft/monthly-build';
import { findSaftMonthInTx, requireSaftMonthInTx, requireSaftYearInTx } from '@/app-layer/usecases/erp/saft/period';
import { assetCode, loadAssets } from '@/app-layer/usecases/erp/saft/sections/assets';
import { loadDocuments, reportUnpostedDocuments } from '@/app-layer/usecases/erp/saft/sections/documents';
import { startFile } from '@/app-layer/usecases/erp/saft/sections/header';
import { accountSumsInTx, closingOf, ledgerPartyIdsInTx, partySumsInTx } from '@/app-layer/usecases/erp/saft/sections/ledger-sums';
import { loadProducts, unitsOf } from '@/app-layer/usecases/erp/saft/sections/products';
import { readSaftSourceHash, requireStockSourceInTx, saftContributorsInTx } from '@/app-layer/usecases/erp/saft/source';
import { addKey, addTo, bothOf, tally, totalsOf } from '@/app-layer/usecases/erp/saft/tally';
import { tie, type SaftTie } from '@/app-layer/usecases/erp/saft/tie-outs';
import { readTaxBook } from '@/app-layer/usecases/erp/tax-support';
import { SaftXmlWriter } from '@/lib/erp/saft/xml-writer';
import { address } from '../helpers/erp-saft-files';

jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

const prisma = prismaTestClient();
jest.setTimeout(600_000);
const s = saftWorld(prisma, 'erpsaftparts');
let book: AssetBook;
let [customerId, supplierId, invoiceId] = ['', '', ''];

/** One question to the books, over one period, with the findings it raised. */
async function ask<T>(label: string, act: (db: PrismaTx, c: SaftCompany) => Promise<T>) {
    const ctx = await s.t.as('clerk');
    return runInTenantContext(ctx, async (db) => {
        const c = await loadSaftCompanyInTx(db, ctx.tenantId, await readTaxBook(db, ctx, book.bookId), saftSpanOf(label), new SaftFindings({}));
        const answer = await act(db, c);
        return { answer, findings: c.findings.list() };
    });
}

beforeAll(async () => {
    await s.w.setUp();
    book = await s.openBook('SP1', '999999995', months(2026, 3).slice(1));
    customerId = await s.t.customer('Клиент ООД', 'BG', '200000803');
    supplierId = await s.t.supplier('Доставчик ЕООД', 'BG', '200000810');
    invoiceId = (await s.t.invoice(book, customerId, '2026-02-10', 100_000)).id;
    const bill = await s.t.bill(book, supplierId, 'F-1', '2026-02-12', 30_000);
    await s.t.classify(book, 'SALES_DOCUMENT', invoiceId, 'OUT_DOM_20');
    await s.t.classify(book, 'SUPPLIER_BILL', bill.id, 'IN_DOM_20');
    await s.received(book, '2026-02-20', customerId, '500.00');
    await s.describeCompany(book);
    await s.describeParties(book);
    await s.mapCodes(book);
    await s.closeMonth(book, '2026-02');
});
afterAll(async () => {
    await s.tearDown();
    await prisma.$disconnect();
});

it('takes a month once it is locked and a year once all of it is', async () => {
    const { answer } = await ask('2026-02', async (db, c) => [await findSaftMonthInTx(db, c.tenantId, book.bookId, '2026-02'), await findSaftMonthInTx(db, c.tenantId, book.bookId, '2026-03')]);
    // The month before the first one kept here was never closed here, so there is nothing to open with.
    expect(answer).toMatchObject([{ label: '2026-02', startsOn: '2026-02-01', endsOn: '2026-02-28', before: null }, null]);
    expect(await reasonOf(ask('2026-03', (db, c) => requireSaftMonthInTx(db, c.tenantId, book.bookId, '2026-03')))).toBe('ERP_SAFT_PERIOD_NOT_LOCKED');
    expect(await reasonOf(ask('2026', (db, c) => requireSaftYearInTx(db, c.tenantId, book.bookId, '2026')))).toBe('ERP_SAFT_PERIOD_NOT_LOCKED');
});

it('gives the bytes of the packet when its steps are taken by hand', async () => {
    const packet = await s.f.draft(book.bookId, 'SAF_T', '2026-02');
    const filed = await s.fileOf(packet.id);
    const taken: Uint8Array[] = [];
    let state: unknown = null;
    for (let step = 0, done = false; !done && step < 20; step += 1) {
        const { answer } = await ask('2026-02', async (db, c) =>
            runSaftStep(db, c.tenantId, c.book, { id: packet.id, periodLabel: '2026-02' }, saftSpanOf('2026-02'), monthlyFlow(await requireSaftMonthInTx(db, c.tenantId, book.bookId, '2026-02')), state));
        taken.push(...answer.parts.map((p) => p.bytes));
        // As it is kept between two transactions.
        if (answer.done) done = true;
        else state = JSON.parse(JSON.stringify(answer.state));
    }
    expect(Buffer.concat(taken).equals(filed)).toBe(true);
});

it('adds the ledger up by account and by party', async () => {
    const { answer } = await ask('2026-02', async (db, c) => {
        const sums = await accountSumsInTx(db, c);
        const parties = await partySumsInTx(db, c, 'CUSTOMER', await ledgerPartyIdsInTx(db, c, 'CUSTOMER', '', 10));
        return { receivable: closingOf(sums.get(c.byCode.get('411')?.id ?? '') as NonNullable<ReturnType<typeof sums.get>>), party: parties.get(customerId)?.map(closingOf), rest: await ledgerPartyIdsInTx(db, c, 'CUSTOMER', customerId, 10) };
    });
    expect(answer).toEqual({ receivable: BigInt(70_000), party: [BigInt(70_000)], rest: [] });
});

it('reads the documents of the month, and says which have no entry in the ledger', async () => {
    const { answer, findings } = await ask('2026-02', async (db, c) => [await loadDocuments(db, c, 'SALES', 0), await loadDocuments(db, c, 'PURCHASES', 0), await loadDocuments(db, c, 'PROTOCOLS', 0)]);
    expect(findings).toEqual([]);
    expect(answer.map((x) => x.documents.map((d) => [d.vatPeriod, d.invoice.lines.map((l) => [l.netMinor, l.vatMinor, l.taxCode])]))).toEqual([
        [['2026-02', [[100_000, 20_000, '100211']]]], [['2026-02', [[30_000, 6_000, expect.any(String)]]]], [],
    ]);
    const waiting = await s.t.invoice(book, customerId, '2026-03-03', 5_000, 2000, { post: false });
    const { findings: found } = await ask('2026-03', reportUnpostedDocuments);
    expect(found).toEqual([expect.objectContaining({ code: 'DOCUMENT_NOT_POSTED', severity: 'BLOCKER', subject: waiting.id, values: { register: 'SALES' } })]);
});

it('asks for the commodity code of goods and for the unit of what is sold', async () => {
    const clerk = await s.t.as('clerk');
    const unit = await createErpUnit(clerk, { unitCode: 'PAL', unitLabel: 'палет' });
    const item = await createErpItem(clerk, { sku: 'G-1', itemLabel: 'Стока', unitId: unit.id, listPrice: '10.50', vatRateBp: 2000 });
    const { answer, findings } = await ask('2026-02', (db, c) => loadProducts(db, c, [item.id]));
    expect(findings.map((f) => [f.code, f.subject])).toEqual(expect.arrayContaining([['ITEM_UNMAPPED', 'G-1'], ['UNIT_UNMAPPED', 'PAL']]));
    expect(answer).toMatchObject([{ code: 'G-1', service: false }]);
    expect(unitsOf([]).map((u) => u.code)).toEqual(['H87']);
});

it('begins a file with who files it and for what', async () => {
    const { answer } = await ask('2026-02', async (db, c) => {
        const w = new SaftXmlWriter();
        await startFile({ db, c, w, createdOn: '2026-11-05' }, { kind: 'MONTHLY', year: 2026, month: 2 });
        return w.take();
    });
    expect(answer).toMatch(/^<\?xml version="1.0" encoding="utf-8"\?>/i);
    expect(answer).toContain('<nsSAFT:RegistrationNumber>999999995</nsSAFT:RegistrationNumber>');
    expect(answer).toContain('<nsSAFT:AuditFileDateCreated>2026-11-05</nsSAFT:AuditFileDateCreated>');
});

it('reports an account without a code, and any two figures that differ', async () => {
    const ties: SaftTie[] = [];
    const { findings } = await ask('2026-02', async (_db, c) => {
        nraAccountOf(c, { id: 'x', code: '999', label: 'x', controlKind: 'NONE', nra: null, type: 'Active' });
        tie(c, ties, 'SALES_NET', BigInt(5), BigInt(5));
        tie(c, ties, 'SALES_VAT', 7, 8);
    });
    expect(ties).toEqual([{ code: 'SALES_NET', file: '5', books: '5' }, { code: 'SALES_VAT', file: '7', books: '8' }]);
    expect(findings.map((f) => [f.code, f.severity])).toEqual(expect.arrayContaining([['ACCOUNT_UNMAPPED', 'BLOCKER'], ['SALES_VAT_DIFFERS', 'BLOCKER']]));
    expect(findings).toHaveLength(2);
});

it('sees a changed code in the sources and names who chose it', async () => {
    const hashOf = async () => (await ask('2026-02', (db, c) => readSaftSourceHash(db, c.tenantId, c.book, '2026-02'))).answer;
    const [first, second] = [await hashOf(), await hashOf()];
    expect(second).toBe(first);
    const clerk = await s.t.as('clerk');
    expect((await ask('2026-02', (db, c) => saftContributorsInTx(db, c.tenantId, book.bookId))).answer).toEqual([clerk.userId]);
    const scope = { tenantId: clerk.tenantId, bookId: book.bookId, startsOn: '2026-07-01', endsOn: '2026-07-15' };
    expect(await reasonOf(ask('2026-02', (db) => requireStockSourceInTx(db, scope)))).toBe('ERP_SAFT_STOCK_SOURCE_MISSING');
    const account = await prisma.erpAccount.findFirstOrThrow({ where: { bookId: book.bookId, code: '504' }, select: { id: true, version: true } });
    await updateErpAccount(clerk, account.id, { expectedVersion: account.version, label: 'Savings account' });
    expect(await hashOf()).not.toBe(first);
});

it('has no asset to write in a year without one', async () => {
    const own = { id: '10999999995', name: 'x', address: address() };
    expect((await ask('2026', (db, c) => loadAssets(db, c, own, 0))).answer).toEqual({ entries: [], next: null });
    expect(assetCode(7)).toBe('FA-0007');
    const flow = annualFlow({ label: '2026', startsOn: '2026-01-01', endsOn: '2026-12-31', december: {} as never });
    expect(flow.expected({ assets: 2, movements: 5, balances: {}, ties: [] })).toEqual({ assets: 2, assetTransactions: 5 });
});

it('adds amounts as whole numbers past what a number holds', () => {
    const [a, b] = [tally(), tally()];
    addTo(a, 1, BigInt('9007199254740993'), 0);
    addTo(b, 2, 1, 7);
    expect(totalsOf(bothOf(a, b))).toEqual({ entries: 3, debitMinor: BigInt('9007199254740994'), creditMinor: BigInt(7) });
    const sums: Record<string, string> = {};
    addKey(sums, '411', 5);
    addKey(sums, '411', -7);
    expect(sums).toEqual({ 411: '-2' });
});
