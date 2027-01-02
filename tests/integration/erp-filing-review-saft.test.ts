/**
 * The SAF-T files of one small company held against everything they are made
 * from (Inflect Business P19), against the real database: the published
 * schema, the ledger, the VAT return and the asset register, each read here by
 * its own SQL or worked out by hand, and never by the product's rules.
 */
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import type { Prisma } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { months, saftWorld } from '../helpers/erp-saft-world';
import { reasonOf } from '../helpers/erp-ledger-fixture';
import type { AssetBook } from '../helpers/erp-assets-fixture';
import { OWN as OWN_FILES, PUBLISHED } from '../fixtures/erp-saft/files';
import { all, drop, set, swapText, type Edit } from '../fixtures/erp-saft/edit';
import { continueErpFilingPacket, getErpFilingPacket, prepareErpFilingPacket, submitErpFilingPacket, withdrawErpFilingPacket } from '@/app-layer/usecases/erp/filing/packets';
import { updateErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { saftSchemaOn } from '@/lib/erp/saft/rules';
import { publishedSchemaBytes, SAFT_SCHEMA_SHA256 } from '@/lib/erp/saft/schema';
import { validateSaft, type SaftExpected } from '@/lib/erp/saft/validator';

/** The schema the product's own check reads, when a test gives it another one. */
const stand = { schema: null as Uint8Array | null };
jest.mock('@/lib/erp/saft/validator', () => {
    const actual = jest.requireActual('@/lib/erp/saft/validator');
    return {
        ...actual,
        validateSaft: (bytes: Uint8Array, expected: SaftExpected) =>
            (stand.schema ? actual.validateAgainst(actual.loadSchema(stand.schema), bytes, expected) : actual.validateSaft(bytes, expected)),
    };
});
jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

const prisma = prismaTestClient();
jest.setTimeout(900_000);
const s = saftWorld(prisma, 'erpsaftrev');
const TAXPAYER = '999999995';
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const at = (...parts: string[]) => join(process.cwd(), ...parts);
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

let book: AssetBook;
let march: Awaited<ReturnType<typeof s.f.draft>>;
let marchXml: string;

/** Only the date moves: December is closed and filed after it ends. */
const inJanuary = () => jest.useFakeTimers({
    now: new Date('2027-01-20T10:00:00Z'),
    doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
});
const blockers = (p: { findings: ReadonlyArray<{ severity: string; code: string }> }) => p.findings.filter((x) => x.severity === 'BLOCKER').map((x) => x.code);
const errorsOf = (v: ReturnType<typeof validateSaft>) => [...new Set(v.findings.filter((x) => x.severity === 'ERROR').map((x) => x.code))].sort();
const asMarch = { datasetKind: 'MONTHLY', periodLabel: '2026-03', taxpayerId: TAXPAYER, fileName: `${TAXPAYER}_03_2026.xml` } as const;

// The file read by the test itself: text between two tags, and amounts as whole cents.
const within = (xml: string, name: string): string[] => xml.split(`<nsSAFT:${name}>`).slice(1).map((x) => x.split(`</nsSAFT:${name}>`)[0]);
const one = (xml: string, name: string): string => {
    const found = within(xml, name);
    if (found.length !== 1) throw new Error(`${found.length} of ${name}, not one.`);
    return found[0];
};
const cents = (amount: string | undefined) => (amount === undefined ? 0 : Number(amount.replace('.', '')));
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
/** The VAT of an invoice section: every line's own tax, taken off where the line is on the other side. */
const vatOf = (section: string, plus: 'D' | 'C') => sum(within(section, 'InvoiceLine').map((l) => (one(l, 'DebitCreditIndicator') === plus ? 1 : -1) * sum(within(l, 'TaxAmount').map((x) => cents(one(x, 'Amount'))))));

beforeAll(async () => {
    await s.w.setUp();
    book = await s.openBook('SR1', TAXPAYER, [...months(2026), '2027-01']);
    await s.f.approveRules(book.bookId, 'SAF_T', '2026');
    const [first, second] = [await s.t.customer('Първи клиент ООД', 'BG', '200000803'), await s.t.customer('Втори клиент АД', 'BG', '200000835')];
    const [seller, abroad] = [await s.t.supplier('Доставчик ЕООД', 'BG', '200000810'), await s.t.supplier('Muster GmbH', 'DE', '123456788')];
    await s.post(book, '2026-01-05', [{ accountCode: '503', side: 'DEBIT', amount: '8000.00' }, { accountCode: '101', side: 'CREDIT', amount: '8000.00' }]);

    const large = await s.t.invoice(book, first, '2026-03-03', 250_000);
    const small = await s.t.invoice(book, second, '2026-03-09', 33_000);
    const exempt = await s.t.invoice(book, second, '2026-03-12', 9_000, 0);
    const note = await s.t.creditNote(large.id, '2026-03-20', 25_000);
    const goods = await s.t.bill(book, seller, 'F-101', '2026-03-10', 64_000);
    const service = await s.t.bill(book, abroad, 'DE-9', '2026-03-17', 16_000, 0);
    for (const [id, code] of [[large.id, 'OUT_DOM_20'], [small.id, 'OUT_DOM_20'], [exempt.id, 'OUT_EXEMPT'], [note.id, 'OUT_DOM_20']] as const) await s.t.classify(book, 'SALES_DOCUMENT', id, code);
    await s.t.classify(book, 'SUPPLIER_BILL', goods.id, 'IN_DOM_20');
    await s.t.classify(book, 'SUPPLIER_BILL', service.id, 'IN_SERVICE_RC', { protocolDay: '2026-03-17', protocolNumber: '9000000001' });
    await s.a.owned(book, '2026-03-04', 360_000);
    const sold = await s.a.owned(book, '2026-05-06', 120_000);
    // A month's life in the books, so they have written it off in full before it is scrapped.
    const scrapped = await s.a.owned(book, '2026-10-05', 60_000, { components: [{ label: 'Laptop', costMinor: 60_000, lifeMonths: 1 }] });
    const bought = await prisma.erpSupplierBill.findMany({ where: { bookId: book.bookId, id: { notIn: [goods.id, service.id] } }, select: { id: true } });
    for (const b of bought) await s.t.classify(book, 'SUPPLIER_BILL', b.id, 'IN_DOM_20');
    await s.received(book, '2026-03-25', first, '1000.00');
    await s.paid(book, '2026-03-26', seller, '500.00');

    await s.describeCompany(book);
    await s.describeParties(book);
    for (const m of months(2026)) {
        if (m > '2026-02') await s.a.charge(book, m);
        if (m === '2026-10') await s.a.changed(book, sold.id, '2026-10-30', { kind: 'DISPOSAL', proceedsMinor: 50_000, proceedsAccount: '499' });
        if (m === '2026-12') await s.a.changed(book, scrapped.id, '2026-12-15', { kind: 'DISPOSAL', proceedsMinor: 0 });
        if (m !== '2026-12') await s.closeMonth(book, m);
    }
    await s.mapCodes(book);
    march = await s.f.draft(book.bookId, 'SAF_T', '2026-03');
    marchXml = (await s.fileOf(march.id)).toString('utf8');
});
afterAll(async () => {
    jest.useRealTimers();
    await s.tearDown();
    await prisma.$disconnect();
});
beforeEach(() => { stand.schema = null; });

describe('the published schema', () => {
    const record = json(at('src/lib/erp/saft/schema/provenance.json')) as { file: string; publishedSha256: string; bytes: number };

    it('is the official download recorded with it, in the file, in the module and in every verdict', () => {
        const onDisk = readFileSync(at('src/lib/erp/saft/schema', record.file));
        expect([sha256(onDisk), sha256(publishedSchemaBytes()), SAFT_SCHEMA_SHA256]).toEqual([record.publishedSha256, record.publishedSha256, record.publishedSha256]);
        expect(onDisk.length).toBe(record.bytes);
        expect(validateSaft(Buffer.from(marchXml), asMarch)).toMatchObject({ status: 'VALID', schemaVersion: '1.0.3', schemaSha256: record.publishedSha256 });
    });

    it('judges nothing, and lets no file through to approval, once a single byte of it differs', async () => {
        const changed = Uint8Array.from(publishedSchemaBytes());
        const spot = changed.length >> 1;
        changed[spot] ^= 1;
        expect(sha256(changed)).not.toBe(record.publishedSha256);
        stand.schema = changed;
        const verdict = validateSaft(Buffer.from(marchXml), asMarch);
        expect(verdict.status).toBe('UNRESOLVED');
        expect(verdict.findings.map((x) => x.code)).toContain('SCHEMA_NOT_PUBLISHED_ONE');

        const held = await s.f.draft(book.bookId, 'SAF_T', '2026-02');
        expect(blockers(held)).toContain('VALIDATOR_UNRESOLVED');
        const clerk = await s.t.as('clerk');
        expect(await reasonOf(submitErpFilingPacket(clerk, held.id, { expectedVersion: held.version }))).toBe('ERP_FILING_PACKET_BLOCKED');
        await withdrawErpFilingPacket(clerk, held.id, { expectedVersion: held.version, code: 'PREPARED_IN_ERROR' });
    });

    it('is chosen by the day of filing, and a file is not written under one that was not in force', async () => {
        // Orders of the agency: 1.0.2 is taken from April to October 2026 and 1.0.3 after it.
        expect(['2026-03-31', '2026-04-01', '2026-10-31', '2026-11-01', '2027-06-01'].map((d) => saftSchemaOn(d)?.auditFileVersion ?? null)).toEqual([null, '1.0.2', '1.0.2', '1.0.3', '1.0.3']);
        const clerk = await s.t.as('clerk');
        for (const day of ['2026-03-20', '2026-10-15']) {
            const started = await prepareErpFilingPacket(clerk, { bookId: book.bookId, service: 'SAF_T', periodLabel: '2026-02', commandId: s.t.cmd() });
            await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
                await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
                await tx.$executeRaw`UPDATE "ErpFilingPacket" SET "createdAt" = ${new Date(`${day}T09:00:00Z`)} WHERE "id" = ${started.id}`;
            });
            let p: Awaited<ReturnType<typeof continueErpFilingPacket>> = started;
            for (let i = 0; p.packetStatus === 'BUILDING' && i < 50; i += 1) p = await continueErpFilingPacket(clerk, p.id, { expectedVersion: p.version });
            expect({ day, blockers: blockers(p), files: p.files }).toEqual({ day, blockers: ['SCHEMA_NOT_IN_FORCE'], files: [] });
            await withdrawErpFilingPacket(clerk, p.id, { expectedVersion: p.version, code: 'PREPARED_IN_ERROR' });
        }
    });
});

describe('files that are right and files that are not', () => {
    const generated = (file: string, datasetKind: SaftExpected['datasetKind'], periodLabel: string, fileName: string) =>
        ({ file, xml: readFileSync(at('tests/fixtures/erp-saft/generated', file), 'utf8'), expected: { datasetKind, periodLabel, taxpayerId: TAXPAYER, fileName } });
    const right = [
        ...Object.values(OWN_FILES),
        generated('monthly_2026_02.xml', 'MONTHLY', '2026-02', `${TAXPAYER}_02_2026.xml`),
        generated('monthly_empty_2026_03.xml', 'MONTHLY', '2026-03', `${TAXPAYER}_03_2026.xml`),
        generated('monthly_foreign_2026_02.xml', 'MONTHLY', '2026-02', `${TAXPAYER}_02_2026.xml`),
        generated('annual_2026.xml', 'ANNUAL', '2026', `${TAXPAYER}_2026.xml`),
    ];
    it.each(right.map((x) => [x.file, x] as const))('%s is valid', (_file, x) => {
        const v = validateSaft(Buffer.from(x.xml), x.expected);
        expect({ status: v.status, errors: errorsOf(v) }).toEqual({ status: 'VALID', errors: [] });
    });

    it('the office\'s own samples are the recorded ones, written for earlier versions, and none is taken for a valid file of this one', () => {
        const record = json(at('tests/fixtures/erp-saft/nra-samples/provenance.json')) as { samples: Array<{ maskedSha256: string }> };
        const samples = Object.values(PUBLISHED);
        expect(samples.map((x) => sha256(x.xml)).sort()).toEqual(record.samples.map((x) => x.maskedSha256).sort());
        expect(samples.map((x) => one(x.xml, 'AuditFileVersion')).filter((v) => v.startsWith('1.0.3'))).toEqual([]);
        expect(samples.map((x) => validateSaft(Buffer.from(x.xml), x.expected).status)).toEqual(['INVALID', 'INVALID', 'INVALID']);
    });

    const otherMonth = { periodLabel: '2026-04', fileName: `${TAXPAYER}_04_2026.xml` };
    const wrong: Array<[string, Edit, string, Partial<SaftExpected>?]> = [
        ['whose ledger section is missing', drop('GeneralLedgerEntries'), 'SCHEMA_ORDER'],
        ['whose source documents are missing', drop('SourceDocumentsMonthly'), 'SCHEMA_MISSING_ELEMENT'],
        ['whose document type is in no code list', set('InvoiceType', '99'), 'CODE_INVOICE_TYPE'],
        ['whose invoice names a customer it does not list', (xml) => set('CustomerID', '10999999963', 1 + within(xml.split('<nsSAFT:GeneralLedgerEntries>')[0], 'CustomerID').length)(xml), 'REFERENCE_CUSTOMER'],
        ['whose section total is a cent out', (xml) => set('TotalDebit', '1.00')(xml), 'SECTION_TOTAL'],
        ['that is filed for another month', (xml) => xml, 'HEADER_PERIOD', otherMonth],
        ['whose namespace is another version\'s', swapText('mf:nra:dgti:dxxxx:declaration:v1', 'mf:nra:dgti:dxxxx:declaration:v2'), 'SCHEMA_WRONG_NAMESPACE'],
        ['that is of a year, not a month', (xml) => xml, 'HEADER_PERIOD', { datasetKind: 'ANNUAL', periodLabel: '2026', fileName: `${TAXPAYER}_2026.xml` }],
        ['of another company', (xml) => xml, 'HEADER_EIK', { taxpayerId: '200000842', fileName: '200000842_03_2026.xml' }],
    ];
    it.each(wrong)('a real month %s is refused, and for that reason', (_name, edit, code, over = {}) => {
        const v = validateSaft(Buffer.from(edit(marchXml)), { ...asMarch, ...over } as SaftExpected);
        expect(v.status).toBe('INVALID');
        expect(errorsOf(v)).toContain(code);
    });

    it('a file that names a schema other than the one it is held to is refused', () => {
        expect(validateSaft(Buffer.from(all(set('AuditFileVersion', '1.0.2'))(marchXml)), asMarch).status).toBe('INVALID');
    });
});

describe('a month against its books', () => {
    const [from, to] = [new Date('2026-03-01'), new Date('2026-04-01')];

    it('holds the ledger: every entry, both sides and each account\'s balance at the end', async () => {
        const [ledger] = await prisma.$queryRaw<{ entries: number; lines: number; debit: number; credit: number }[]>`
            SELECT count(DISTINCT j."id")::int AS entries, count(l."id")::int AS lines, sum(l."debitMinor")::int AS debit, sum(l."creditMinor")::int AS credit
            FROM "ErpJournal" j JOIN "ErpJournalLine" l ON l."journalId" = j."id"
            WHERE j."bookId" = ${book.bookId} AND j."status" = 'POSTED' AND j."entryDate" >= ${from} AND j."entryDate" < ${to}`;
        const section = one(marchXml, 'GeneralLedgerEntries');
        const lines = within(section, 'TransactionLine');
        expect(ledger.entries).toBeGreaterThan(7);
        expect({ entries: within(section, 'Transaction').length, lines: lines.length, debit: sum(within(section, 'DebitAmount').map((x) => cents(one(x, 'Amount')))), credit: sum(within(section, 'CreditAmount').map((x) => cents(one(x, 'Amount')))) }).toEqual(ledger);
        expect([cents(within(section, 'TotalDebit')[0]), cents(within(section, 'TotalCredit')[0]), Number(within(section, 'NumberOfEntries')[0])]).toEqual([ledger.debit, ledger.credit, ledger.entries]);

        const balances = await prisma.$queryRaw<{ code: string; balance: number }[]>`
            SELECT a."code", sum(l."debitMinor" - l."creditMinor")::int AS balance
            FROM "ErpJournalLine" l JOIN "ErpJournal" j ON j."id" = l."journalId" JOIN "ErpAccount" a ON a."id" = l."accountId"
            WHERE j."bookId" = ${book.bookId} AND j."status" = 'POSTED' AND j."entryDate" < ${to} GROUP BY a."code" HAVING sum(l."debitMinor" - l."creditMinor") <> 0`;
        const accounts = within(one(marchXml, 'GeneralLedgerAccounts'), 'Account');
        const closing = accounts.map((a) => ({ code: one(a, 'TaxpayerAccountID'), balance: cents(within(a, 'ClosingDebitBalance')[0]) - cents(within(a, 'ClosingCreditBalance')[0]) }));
        const byCode = (x: { code: string }, y: { code: string }) => x.code.localeCompare(y.code);
        expect(closing.filter((x) => x.balance !== 0).sort(byCode)).toEqual(balances.sort(byCode));
    });

    it('holds the VAT return: its documents, what they come to, and the tax in the boxes the office was given', async () => {
        const [sales, purchases] = [one(marchXml, 'SalesInvoices'), one(marchXml, 'PurchaseInvoices')];
        const [issued] = await prisma.$queryRaw<{ count: number; net: number }[]>`
            SELECT count(*)::int AS count, sum(CASE WHEN "kind"::text = 'CREDIT_NOTE' THEN -"netMinor" ELSE "netMinor" END)::int AS net
            FROM "ErpSalesDocument" WHERE "bookId" = ${book.bookId} AND "issueDay" >= ${from} AND "issueDay" < ${to} AND "status"::text NOT IN ('DRAFT', 'VOID')`;
        const [billed] = await prisma.$queryRaw<{ count: number; net: number }[]>`
            SELECT count(*)::int AS count, sum("netMinor")::int AS net FROM "ErpSupplierBill" WHERE "bookId" = ${book.bookId} AND "documentDay" >= ${from} AND "documentDay" < ${to} AND "journalId" IS NOT NULL`;
        const [vat] = await prisma.$queryRaw<{ charged: number; credited: number }[]>`
            SELECT ("boxesJson"->>'20')::int AS charged, ("boxesJson"->>'41')::int AS credited
            FROM "ErpTaxPackage" WHERE "bookId" = ${book.bookId} AND "taxService" = 'VAT_RETURN' AND "periodCode" = '2026-03' AND "packageStatus" = 'APPROVED'`;
        // 2500 + 330 + 90 - 250 sold; 640 + 160 + 3600 bought. The foreign service has a protocol among the sales.
        expect([issued, billed]).toEqual([{ count: 4, net: 267_000 }, { count: 3, net: 440_000 }]);
        // 500 + 66 - 50 charged and 32 on the service; 128 + 32 + 720 credited.
        expect(vat).toEqual({ charged: 54_800, credited: 88_000 });

        expect(within(sales, 'Invoice').length).toBe(issued.count + 1);
        expect(within(purchases, 'Invoice').length).toBe(billed.count);
        expect(cents(within(sales, 'TotalDebit')[0]) - cents(within(sales, 'TotalCredit')[0])).toBe(issued.net + 16_000);
        expect(cents(within(purchases, 'TotalDebit')[0]) - cents(within(purchases, 'TotalCredit')[0])).toBe(billed.net);
        expect({ charged: vatOf(sales, 'D'), credited: vatOf(purchases, 'D') }).toEqual(vat);
        const payments = one(marchXml, 'Payments');
        expect([cents(within(payments, 'TotalDebit')[0]), cents(within(payments, 'TotalCredit')[0]), within(payments, 'Payment').length]).toEqual([100_000, 50_000, 2]);
    });
});

describe('the year against the register of assets', () => {
    it('holds what each asset cost, what is left of it and what the tax schedule takes', async () => {
        inJanuary();
        for (const [code, statementLine] of [['411', 'BS.B.II.1'], ['4532', 'BS.E.8.3'], ['703', 'PL.1']]) {
            const account = await prisma.erpAccount.findFirstOrThrow({ where: { bookId: book.bookId, code }, select: { id: true, version: true } });
            await updateErpAccount(await s.t.as('clerk'), account.id, { expectedVersion: account.version, statementLine });
        }
        await s.closeYear(book, '2026');
        const packet = await s.f.draft(book.bookId, 'SAF_T', '2026');
        expect(blockers(packet)).toEqual([]);
        const xml = (await s.fileOf(packet.id)).toString('utf8');
        const register = await prisma.$queryRaw<{ id: string; cost: number; left: number; tax: number }[]>`
            SELECT 'FA-' || lpad(a."assetNumber"::text, 4, '0') AS id,
                   CASE WHEN a."disposedOn" IS NULL THEN a."costMinor" ELSE 0 END::int AS cost,
                   CASE WHEN a."disposedOn" IS NULL THEN a."costMinor" - coalesce(sum(l."amountMinor") FILTER (WHERE l."schedulePurpose" = 'BOOK'), 0) ELSE 0 END::int AS left,
                   coalesce(sum(l."amountMinor") FILTER (WHERE l."schedulePurpose" = 'TAX' AND (a."disposedOn" IS NULL OR l."periodCode" < to_char(a."disposedOn", 'YYYY-MM'))), 0)::int AS tax
            FROM "FixedAsset" a LEFT JOIN ("ErpDepreciationLine" l JOIN "ErpDepreciationRun" r ON r."id" = l."runId" AND r."runStatus" = 'POSTED') ON l."assetId" = a."id"
            WHERE a."bookId" = ${book.bookId} AND a."assetNumber" < 3 GROUP BY a."id" ORDER BY a."assetNumber"`;
        // 3600 over 12 months from April: nine of 300, 900 left. 1200 bought in May and sold in October: nothing left.
        // For tax, 50% a year from the month of use: ten months are 1500, and five are 250:
        // the month of the sale carries none (чл. 60, ал. 2 ЗКПО), though the register charged it before the sale.
        expect(register).toEqual([{ id: 'FA-0001', cost: 360_000, left: 90_000, tax: 150_000 }, { id: 'FA-0002', cost: 0, left: 0, tax: 25_000 }]);
        const assets = within(xml, 'Asset').map((a) => ({
            id: one(a, 'AssetID'), cost: cents(within(a, 'AcquisitionAndProductionCostsEnd')[0]), left: cents(within(a, 'BookValueEnd')[0]), tax: cents(within(one(a, 'ValuationDAP'), 'DepreciationForPeriod')[0]),
        }));
        expect(assets.slice(0, 2)).toEqual(register);
        // Scrapped when the books had written it off in full: for tax it goes on (чл. 60, ал. 3, т. 1), three months of 25 off 600.
        const goesOn = one(within(xml, 'Asset')[2], 'ValuationDAP');
        expect(['MonthWriteOffAccounting', 'MonthWriteOffTax', 'NumberMonthsDepreciationDuring', 'DepreciationForPeriod', 'AccumulatedDepreciation', 'TaxValueEndPeriod'].map((name) => within(goesOn, name)[0]))
            .toEqual(['12', '0', '3', '75.00', '75.00', '525.00']);
        const [onBooks] = await prisma.$queryRaw<{ balance: number }[]>`
            SELECT sum(l."debitMinor" - l."creditMinor")::int AS balance FROM "ErpJournalLine" l JOIN "ErpJournal" j ON j."id" = l."journalId" JOIN "ErpAccount" a ON a."id" = l."accountId"
            WHERE j."bookId" = ${book.bookId} AND j."status" = 'POSTED' AND a."code" IN ('204', '2414')`;
        expect(sum(assets.map((a) => a.left))).toBe(onBooks.balance);
    });
});

describe('a file once it is kept', () => {
    it('stays what it was, hash for hash, whatever is posted afterwards, and comes out the same again', async () => {
        inJanuary();
        // The bytes are encrypted at rest, so the row is asked for its own hash and the file for its bytes.
        const row = () => prisma.erpFilingPacketPart.findMany({ where: { packetId: march.id, partKind: 'SAFT_XML' }, select: { id: true, partSha256: true, byteLength: true, filingPartBase64: true } });
        const kept: Array<{ id: string; partSha256: string; byteLength: number; filingPartBase64: string }> = await row();
        const written = Buffer.from(marchXml);
        const recorded = (march.content as { sha256: string; byteLength: number });
        expect(kept.map((p) => [p.partSha256, p.byteLength])).toEqual([[sha256(written), written.length]]);
        expect([recorded.sha256, recorded.byteLength]).toEqual([sha256(written), written.length]);

        const invoice = await prisma.erpSalesDocument.findFirstOrThrow({ where: { bookId: book.bookId, netMinor: 250_000 } });
        await s.t.creditNote(invoice.id, '2027-01-11', 10_000);
        await s.t.invoice(book, invoice.customerId, '2027-01-12', 77_700);
        await s.received(book, '2027-01-13', invoice.customerId, '400.00');
        const late = s.post(book, '2026-03-31', [{ accountCode: '503', side: 'DEBIT', amount: '1.00' }, { accountCode: '101', side: 'CREDIT', amount: '1.00' }]);
        expect(await reasonOf(late)).not.toBe('resolved');

        expect(await row()).toEqual(kept);
        expect((await s.fileOf(march.id)).equals(written)).toBe(true);
        const seen = await getErpFilingPacket(await s.t.as('reader'), march.id);
        expect([seen.current, seen.packet.contentHash]).toEqual([true, march.contentHash]);
        // The same closed month written again is the same file, but for the day it is written on.
        await withdrawErpFilingPacket(await s.t.as('clerk'), march.id, { expectedVersion: march.version, code: 'PREPARED_IN_ERROR' });
        const again = await s.f.draft(book.bookId, 'SAF_T', '2026-03');
        const undated = (xml: string) => xml.replace(/(<nsSAFT:AuditFileDateCreated>)[\d-]+/, '$1');
        expect(undated((await s.fileOf(again.id)).toString('utf8'))).toBe(undated(marchXml));
    });
});
