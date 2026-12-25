/**
 * The documents a SAF-T file cannot copy as they read (Inflect Business P19),
 * against the real database: a bill in dollars, a protocol the buyer writes to
 * itself, a document whose entry was taken back, and a month whose VAT
 * registration is not today's. Every figure is worked out here by hand.
 */
jest.mock('@/lib/erp/filing/brake', () => ({ ...jest.requireActual('@/lib/erp/filing/brake'), ERP_FILING_DISPATCH_ACTIVE: true }));

import { writeFileSync } from 'fs';
import type { Prisma } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { saftWorld, months } from '../helpers/erp-saft-world';
import type { AssetBook } from '../helpers/erp-assets-fixture';
import { closeErpFiscalPeriod, decideErpAccountingPolicy, draftErpAccountingPolicy } from '@/app-layer/usecases/erp/books';
import { postErpJournal, reverseErpJournal } from '@/app-layer/usecases/erp/journals';
import { decideErpTaxEntry } from '@/app-layer/usecases/erp/tax-entries';
import { withdrawErpFilingPacket } from '@/app-layer/usecases/erp/filing/packets';
import { getErpSaftReadiness } from '@/app-layer/usecases/erp/saft/readiness';
import { saftFileName } from '@/lib/erp/saft/file-names';
import { validateSaft } from '@/lib/erp/saft/validator';

jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

const prisma = prismaTestClient();
jest.setTimeout(600_000);
const s = saftWorld(prisma, 'erpsaftdocs');
const OWN = '999999995';

const tamper = (act: (tx: Prisma.TransactionClient) => Promise<unknown>) => prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
    await act(tx);
});
type Packet = Awaited<ReturnType<typeof s.f.draft>>;
const blockersOf = (p: Packet) => p.findings.filter((x) => x.severity === 'BLOCKER').map((x) => x.code);
const findingOf = (p: Packet, code: string) => p.findings.filter((x) => x.code === code);
const tieOf = (p: Packet, code: string) => (p.content as { ties: Array<{ code: string; file: string; books: string }> }).ties.find((x) => x.code === code);
const flat = (bytes: Buffer) => bytes.toString('utf8').replace(/>\s+</g, '><').replaceAll('nsSAFT:', '');
const between = (xml: string, tag: string) => xml.split(`<${tag}>`).slice(1).map((x) => x.slice(0, x.indexOf(`</${tag}>`)));

/** Prepare, look, and take back: one packet of a month stands at a time. */
async function looked<T>(book: AssetBook, periodLabel: string, look: (p: Packet) => Promise<T> | T): Promise<T> {
    const packet = await s.f.draft(book.bookId, 'SAF_T', periodLabel);
    const seen = await look(packet);
    await withdrawErpFilingPacket(await s.t.as('clerk'), packet.id, { expectedVersion: packet.version, code: 'PREPARED_IN_ERROR' });
    return seen;
}

/** One person drafts the reversal, another posts it. */
async function reverse(journalId: string, entryDate: string) {
    const draft = await reverseErpJournal(await s.t.as('clerk'), journalId, { commandId: s.t.cmd(), entryDate });
    await postErpJournal(await s.t.as('controller'), draft.id, { expectedVersion: draft.version });
}
const journalOf = async (invoiceId: string) => (await prisma.erpSalesDocument.findUniqueOrThrow({ where: { id: invoiceId }, select: { journalId: true } })).journalId as string;

let book: AssetBook;
let dollars: string;
let taken: string;

beforeAll(async () => {
    await s.w.setUp();
    book = await s.openBook('SD1', OWN, months(2026, 4));
    const bg = await s.t.customer('Клиент ООД', 'BG', '200000803');
    const [us, de] = [await s.t.supplier('Example Tools Inc', 'US', null), await s.t.supplier('Muster GmbH', 'DE', '123456788')];

    await s.post(book, '2026-01-02', [{ accountCode: '503', side: 'DEBIT', amount: '5000.00' }, { accountCode: '101', side: 'CREDIT', amount: '5000.00' }]);

    const inv = await s.t.invoice(book, bg, '2026-02-10', 100_000);
    await s.t.classify(book, 'SALES_DOCUMENT', inv.id, 'OUT_DOM_20');
    // 1 000.01 dollars at 0.9 is 900.01 euro.
    const foreign = await s.t.bill(book, us, 'US-9', '2026-02-11', 100_001, 0, { currency: 'USD', rate: '0.9' });
    dollars = foreign.id;
    const left = await s.t.classify(book, 'SUPPLIER_BILL', foreign.id, 'IN_EXEMPT', { decision: 'EXCLUDE', exclusionCode: 'OUTSIDE_SCOPE', supportRef: 'Synthetic note 1', lines: undefined });
    // Leaving a document out of the return is a second person's to confirm.
    await decideErpTaxEntry(await s.t.as('controller'), left.id, { outcome: 'ACCEPT', expectedVersion: left.version });
    // Paid within the month at the same rate, so the close has no dollars left to revalue.
    await s.post(book, '2026-02-27', [
        { accountCode: '401', side: 'DEBIT', amount: '1000.01', supplierId: us, currency: 'USD', rate: '0.9' }, { accountCode: '503', side: 'CREDIT', amount: '900.01' },
    ], 'PAYABLE');
    // The supplier's bill is DE-5 of the 16th; the company's own protocol is another number on another day.
    const service = await s.t.bill(book, de, 'DE-5', '2026-02-16', 20_000, 0);
    await s.t.classify(book, 'SUPPLIER_BILL', service.id, 'IN_SERVICE_RC', { protocolDay: '2026-02-18', protocolNumber: '9000000002' });
    // Invoiced in February, taken back in March.
    const wrong = await s.t.invoice(book, bg, '2026-02-20', 30_000);
    taken = wrong.id;
    await s.t.classify(book, 'SALES_DOCUMENT', wrong.id, 'OUT_DOM_20');

    await s.describeCompany(book);
    await s.describeParties(book);
    await s.mapCodes(book);
    await s.closeMonth(book, '2026-01');
    await s.closeMonth(book, '2026-02');
});
afterAll(async () => {
    await s.tearDown();
    await prisma.$disconnect();
});

describe('a month with a bill in dollars and a protocol', () => {
    it('becomes one valid file: euro as booked, the dollars and the rate beside it, the protocol under its own number', async () => {
        await looked(book, '2026-02', async (packet) => {
            expect(blockersOf(packet)).toEqual([]);
            const bytes = await s.fileOf(packet.id);
            if (process.env.WRITE_SAFT_FIXTURES) writeFileSync('tests/fixtures/erp-saft/generated/monthly_foreign_2026_02.xml', bytes);
            const v = validateSaft(bytes, { datasetKind: 'MONTHLY', periodLabel: '2026-02', taxpayerId: OWN, fileName: saftFileName(OWN, '2026-02') });
            expect({ status: v.status, errors: v.findings.filter((x) => x.severity !== 'WARNING') }).toEqual({ status: 'VALID', errors: [] });
            // 900.01 for the dollars and 200.00 for the service.
            expect(v.totals).toMatchObject({ purchasesDebit: '110001', purchasesCredit: '0' });

            const xml = flat(bytes);
            const bill = between(between(xml, 'PurchaseInvoices')[0], 'Invoice').find((x) => x.includes('US-9')) as string;
            for (const part of ['<Amount>900.01</Amount>', '<CurrencyCode>USD</CurrencyCode>', '<CurrencyAmount>1000.01</CurrencyAmount>', '<ExchangeRate>0.9']) expect(bill).toContain(part);
            // The entry of the bill says the same three things.
            const entry = between(xml, 'Transaction').find((x) => x.includes('<CurrencyCode>USD</CurrencyCode>')) as string;
            expect(entry).toContain('<CurrencyAmount>1000.01</CurrencyAmount>');

            const protocol = between(between(xml, 'SalesInvoices')[0], 'Invoice').find((x) => x.includes('<InvoiceType>09</InvoiceType>')) as string;
            for (const part of ['<InvoiceNo>9000000002</InvoiceNo>', '<InvoiceDate>2026-02-18</InvoiceDate>']) expect(protocol).toContain(part);
            expect(protocol).not.toContain('DE-5');
        });
    });

    it('ties the documents of every currency to what the ledger holds for them', async () => {
        await looked(book, '2026-02', (packet) => {
            expect(tieOf(packet, 'PURCHASES_LEDGER')).toEqual({ code: 'PURCHASES_LEDGER', file: '110001', books: '110001' });
            expect(tieOf(packet, 'SALES_LEDGER')).toEqual({ code: 'SALES_LEDGER', file: '156000', books: '156000' });
            // The register's own euro total still holds the euro bills alone.
            expect(tieOf(packet, 'PURCHASES_NET')).toEqual({ code: 'PURCHASES_NET', file: '20000', books: '20000' });
        });
    });

    it('writes no file when a foreign bill and its entry no longer say the same', async () => {
        const move = (by: number) => tamper((tx) => tx.$executeRaw`UPDATE "ErpSupplierBill" SET "linesJson" = jsonb_set("linesJson"::jsonb, '{0,netMinor}', to_jsonb((("linesJson"::jsonb)->0->>'netMinor')::int + ${by}::int)) WHERE "id" = ${dollars}`);
        await move(1);
        const codes = await looked(book, '2026-02', (p) => ({ blockers: blockersOf(p), subject: findingOf(p, 'DOCUMENT_CURRENCY')[0]?.subject, files: p.files }));
        await move(-1);
        expect(codes.blockers).toContain('DOCUMENT_CURRENCY');
        expect(codes).toMatchObject({ subject: dollars, files: [] });
    });
});

describe('the opening of a month whose month before was not closed here', () => {
    it('is written, and says it was compared with nothing', async () => {
        const { id, ...was } = await prisma.erpCloseRun.findFirstOrThrow({ where: { bookId: book.bookId, periodCode: '2026-01' }, select: { id: true, closeStatus: true, lockedByUserId: true, lockedAt: true, lockedPeriodVersion: true } });
        expect(await looked(book, '2026-02', (p) => findingOf(p, 'OPENING_NOT_COMPARED'))).toEqual([]);
        await tamper((tx) => tx.erpCloseRun.update({ where: { id }, data: { closeStatus: 'PROVISIONAL', lockedByUserId: null, lockedAt: null, lockedPeriodVersion: null } }));
        const seen = await looked(book, '2026-02', (p) => ({ blockers: blockersOf(p), found: findingOf(p, 'OPENING_NOT_COMPARED') }));
        await tamper((tx) => tx.erpCloseRun.update({ where: { id }, data: was }));
        // 503 and 101.
        expect(seen).toEqual({ blockers: [], found: [{ code: 'OPENING_NOT_COMPARED', severity: 'WARNING', subject: '2026-02', values: { accounts: '2' } }] });
    });
});

describe('a document whose entry was taken back', () => {
    it('is named in the file of both months, and the months’ totals still agree', async () => {
        await reverse(await journalOf(taken), '2026-03-05');
        await s.closeMonth(book, '2026-03');
        const warning = { code: 'DOCUMENT_REVERSED', severity: 'WARNING', subject: taken, values: { register: 'SALES', reversedOn: '2026-03-05' } };
        for (const label of ['2026-02', '2026-03']) {
            expect(await looked(book, label, (p) => ({ blockers: blockersOf(p), found: findingOf(p, 'DOCUMENT_REVERSED') }))).toEqual({ blockers: [], found: [warning] });
            const r = await getErpSaftReadiness(await s.t.as('reader'), { bookId: book.bookId, periodLabel: label });
            expect(r).toMatchObject({ ready: true, gaps: [], warnings: [{ code: 'DOCUMENT_REVERSED', count: 1, subjects: [taken] }] });
        }
    });

    it('stops the file of its own month when nothing was posted in its place', async () => {
        const other = await s.openBook('SD2', '200000867', ['2026-02']);
        const buyer = await s.t.customer('Друг клиент ООД', 'BG', '200000835');
        const doc = await s.t.invoice(other, buyer, '2026-02-10', 30_000);
        await s.t.classify(other, 'SALES_DOCUMENT', doc.id, 'OUT_DOM_20');
        await reverse(await journalOf(doc.id), '2026-02-12');
        await s.describeCompany(other);
        await s.describeParties(other);
        await s.mapCodes(other);
        await s.closeMonth(other, '2026-02');
        const packet = await s.f.draft(other.bookId, 'SAF_T', '2026-02');
        expect(blockersOf(packet)).toContain('SALES_LEDGER_DIFFERS');
        expect(findingOf(packet, 'SALES_LEDGER_DIFFERS')[0].values).toEqual({ file: '36000', books: '0' });
        expect(findingOf(packet, 'DOCUMENT_REVERSED')).toHaveLength(1);
        expect(packet.files).toEqual([]);
    });
});

describe('the registration a month is filed under', () => {
    const number = (vatNumber: string | null) => tamper((tx) => tx.erpBook.update({ where: { id: book.bookId }, data: { vatNumber } }));

    it('is the month’s: a number missing today stops the file of a registered month', async () => {
        await number(null);
        const codes = await looked(book, '2026-02', blockersOf);
        const { gaps } = await getErpSaftReadiness(await s.t.as('reader'), { bookId: book.bookId, periodLabel: '2026-02' });
        await number(`BG${OWN}`);
        expect(codes).toContain('VAT_NUMBER_MISSING');
        expect(gaps).toEqual([expect.objectContaining({ code: 'VAT_NUMBER_MISSING', count: 1 })]);
    });

    it('ends with the registration and leaves the months before it as they were', async () => {
        const draft = await draftErpAccountingPolicy(await s.t.as('clerk'), book.bookId, { effectiveFrom: '2026-04-01', vatStatus: 'NOT_REGISTERED', documentSeries: [{ documentKind: 'INVOICE', prefix: '', nextNumber: 1 }] });
        await decideErpAccountingPolicy(await s.t.as('owner'), draft.id, { decision: 'APPROVE', contentHash: draft.contentHash });
        const april = await prisma.erpFiscalPeriod.findFirstOrThrow({ where: { bookId: book.bookId, periodCode: '2026-04' } });
        await closeErpFiscalPeriod(await s.t.as('controller'), april.id, { expectedVersion: april.version });
        const header = (label: string) => looked(book, label, async (p) => between(flat(await s.fileOf(p.id)), 'TaxRegistration')[0]);
        expect(await header('2026-03')).toContain(`<TaxRegistrationNumber>BG${OWN}</TaxRegistrationNumber>`);
        expect(await header('2026-04')).toContain(`<TaxRegistrationNumber>${OWN}</TaxRegistrationNumber>`);
    });
});
