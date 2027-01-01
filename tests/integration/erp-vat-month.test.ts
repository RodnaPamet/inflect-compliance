/**
 * One VAT month of a services company, January 2027, from its documents to
 * the files for НАП, against the real database with row-level security live:
 * an invoice at home, services to a business in the EU and outside it, a bill
 * at home, and software bought in dollars from the United States with the
 * protocol by which the company charges itself its tax.
 *
 * Every number and name here is made up.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { address, saftProfile } from '../helpers/erp-saft-files';
import { taxWorld, type TaxBook } from '../helpers/erp-tax-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { ERP_BILL_FLAGS } from '@/lib/erp/bills';
import type { SaleLine } from '@/lib/erp/pricing';
import { createErpBook, draftErpAccountingPolicy } from '@/app-layer/usecases/erp/books';
import { installErpStarterChart, listErpAccounts } from '@/app-layer/usecases/erp/ledger-accounts';
import { createErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { getErpJournal } from '@/app-layer/usecases/erp/journals';
import { saveErpSaftParty, saveErpSaftProfile } from '@/app-layer/usecases/erp/saft/profile';
import {
    getErpSalesDocument, issueErpSalesNote, printErpSalesDocument, renderErpSalesDocument, writeErpSalesInvoice, type ErpWrittenInvoiceInput,
} from '@/app-layer/usecases/erp/sales-documents';
import {
    getErpSelfChargeProtocol, issueErpSelfChargeProtocol, listErpSelfChargeProtocols, printErpSelfChargeProtocol, voidErpSelfChargeProtocol,
} from '@/app-layer/usecases/erp/self-charge-protocols';
import { approveErpSupplierBill, captureErpSupplierBill, getErpSupplierBill, listErpSupplierBills } from '@/app-layer/usecases/erp/supplier-bills';
import { postErpSupplierBill } from '@/app-layer/usecases/erp/document-posting';
import { listErpTaxSources } from '@/app-layer/usecases/erp/tax-sources';
import { readErpTaxFile } from '@/app-layer/usecases/erp/tax-packages';
import { recordErpVatCheck } from '@/app-layer/usecases/erp/vat-checks';
import { getErpTaxRules } from '@/app-layer/usecases/erp/tax-rules';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpvatm');
const t = taxWorld(prisma, w);

const MONTH = '2027-01';
const AFTER_THE_MONTH = new Date('2027-02-10T09:00:00Z');
let book: TaxBook;
let atHome = '';
let inGermany = '';
let inAmerica = '';
let localSupplier = '';
let cloud = '';

const line = (net: string, over: Partial<SaleLine> = {}): SaleLine => ({
    label: 'Разработка на софтуер', netMinor: Math.round(Number(net) * 100 * 10), vatRateBp: 2000, quantity: '10', unit: 'час', unitPrice: net, ...over,
});

async function write(customerId: string, lines: SaleLine[], over: Partial<ErpWrittenInvoiceInput> = {}) {
    return writeErpSalesInvoice(await t.as('clerk'), {
        commandId: t.cmd(), bookId: book.bookId, customerId, lines, taxPointDay: '2027-01-29', issueDay: '2027-01-31', dueDay: '2027-02-14', paymentChannel: 'BANK_TRANSFER', ...over,
    });
}

/** A bill in dollars, approved with the rate a person read. */
async function dollarBill(number: string, net: string, over: { eurRate?: string | null; eurRateDay?: string | null } = {}) {
    const captured = await captureErpSupplierBill(await t.as('clerk'), {
        bookId: book.bookId, supplierId: cloud, commandId: t.cmd(), mimeType: 'text/plain', bytes: Buffer.from(`NUMBER: ${number}\n${t.cmd()}`, 'utf8'),
    });
    return approveErpSupplierBill(await t.as('controller'), captured.bill.id, {
        expectedVersion: captured.bill.version, billNumber: number, documentDay: '2027-01-31', dueDay: '2027-02-14', currency: 'USD', eurRate: '1.0834', eurRateDay: '2027-01-29',
        lines: [{ vatRateBp: 0, net }], total: net, iban: null, expenseAccountCode: '602', acknowledgedFlags: [...ERP_BILL_FLAGS], ...over,
    });
}

const protocolOf = async (billId: string, over: Record<string, string> = {}) => issueErpSelfChargeProtocol(await t.as('clerk'), {
    commandId: t.cmd(), billId, groundCode: 'SERVICE_FROM_OUTSIDE_EU', supplyLabel: 'Облачни услуги', taxPointDay: '2027-01-31', protocolDay: '2027-02-05', ...over,
});

async function addressOf(partyKind: 'CUSTOMER' | 'SUPPLIER', partyId: string, country: string) {
    await saveErpSaftParty(await t.as('clerk'), {
        bookId: book.bookId, partyKind, partyId, expectedRevision: 0,
        details: { address: { ...address(), country, ...(country === 'BG' ? {} : { region: null, city: 'Berlin', street: 'Hauptstrasse' }) }, identifier: { kind: 'FROM_RECORD', value: null }, related: false },
    });
}

beforeAll(async () => {
    await w.setUp();
    book = await t.openTaxBook('VATM', '200000613', ['2026-12', MONTH, '2027-02'], { reviewed: false });
    await t.approveRules(book, MONTH);
    atHome = await t.customer('Клиент ООД', 'BG', '987654321');
    inGermany = await t.customer('Kunde GmbH', 'DE', '123456789');
    inAmerica = await t.customer('Client Inc', 'US', null);
    localSupplier = await t.supplier('Доставчик ЕООД', 'BG', '123456789');
    cloud = await t.supplier('Cloud Inc', 'US', null);
});

afterAll(async () => {
    await w.tearDown([
        (q) => prisma.erpVatNumberCheck.deleteMany(q),
        (q) => prisma.erpSaftParty.deleteMany(q),
        (q) => prisma.erpSaftProfile.deleteMany(q),
        ...t.tables(),
    ]);
    await prisma.$disconnect();
});

describe('an invoice says what the VAT Act lists', () => {
    it('is refused while an address it prints is missing, and then takes the first number', async () => {
        expect(await reasonOf(write(atHome, [line('100')]))).toBe('ERP_SALES_SELLER_DETAILS');
        await saveErpSaftProfile(await t.as('clerk'), { bookId: book.bookId, expectedRevision: 0, profile: saftProfile() });
        expect(await reasonOf(write(atHome, [line('100')]))).toBe('ERP_SALES_BUYER_ADDRESS');
        for (const [id, country] of [[atHome, 'BG'], [inGermany, 'DE'], [inAmerica, 'US']] as const) await addressOf('CUSTOMER', id, country);
        // A refusal leaves nothing: no routed sale, no number.
        expect(await prisma.erpRoutedSource.count({ where: { tenantId: w.T1, bookId: book.bookId } })).toBe(0);

        const input = { commandId: t.cmd(), bookId: book.bookId, customerId: atHome, lines: [line('100')], taxPointDay: '2027-01-29', issueDay: '2027-01-31', dueDay: '2027-02-14', paymentChannel: 'BANK_TRANSFER' as const };
        const doc = await writeErpSalesInvoice(await t.as('clerk'), input);
        expect(doc).toMatchObject({ status: 'ISSUED', documentNumber: '0000000001', netMinor: 100000, vatMinor: 20000, artifactRevision: 2, replayed: false });
        expect(doc.seller).toMatchObject({ iban: saftProfile().ibans[0], address: expect.stringContaining('София') });
        expect(doc.buyer.address).toBeTruthy();
        expect(await writeErpSalesInvoice(await t.as('clerk'), input)).toMatchObject({ id: doc.id, replayed: true });

        const text = (await renderErpSalesDocument(await t.as('reader'), doc.id)).text;
        expect(text).toContain('10 час x 100 EUR');
        const pdf = await printErpSalesDocument(await t.as('reader'), doc.id, 'bg');
        expect(Buffer.from(pdf.bytes).subarray(0, 5).toString()).toBe('%PDF-');
        expect(pdf.fileName).toBe('invoice-0000000001-bg.pdf');
    });

    it('refuses a line that does not add up, a ground that does not fit, and a sale it does not cover', async () => {
        const zero = (ground?: SaleLine['ground']) => [line('50', { vatRateBp: 0, ...(ground ? { ground } : {}) })];
        expect(await reasonOf(write(atHome, [line('100', { netMinor: 1 })]))).toBe('ERP_LINE_DETAILS');
        expect(await reasonOf(write(inGermany, zero()))).toBe('ERP_LINE_DETAILS');
        expect(await reasonOf(write(inGermany, zero('SERVICE_OUTSIDE_EU')))).toBe('ERP_SALES_GROUND');
        expect(await reasonOf(write(inGermany, [line('50')]))).toBe('ERP_SALES_GOODS_ABROAD');
        expect(await reasonOf(write(atHome, zero('NOT_REGISTERED')))).toBe('ERP_SALES_GROUND');
        expect(await reasonOf(write(atHome, [line('100')], { paymentChannel: 'CARD' }))).toBe('ERP_SALES_CASH_OR_CARD');
        expect(await reasonOf(write(atHome, [line('100')], { issueDay: '2027-02-04' }))).toBe('ERP_SALES_ISSUE_DAY');
        expect(await reasonOf(write(atHome, [line('100')], { payToIban: 'BG00XXXX00000000000000' }))).toBe('ERP_FIELD_INVALID');
        const person = await createErpCustomer(await t.as('clerk'), { legalName: 'Private Person', countryCode: 'DE', partyKind: 'PERSON' });
        expect(await reasonOf(write(person.id, zero('SERVICE_TO_EU')))).toBe('ERP_SALES_PRIVATE_BUYER_ABROAD');
        expect(await prisma.erpSalesDocument.count({ where: { tenantId: w.T1, bookId: book.bookId } })).toBe(1);
    });

    it('a business abroad is invoiced for services with no VAT, and a note keeps the ground', async () => {
        const german = await write(inGermany, [line('50', { vatRateBp: 0, ground: 'SERVICE_TO_EU' })]);
        expect(german).toMatchObject({ status: 'ISSUED', vatMinor: 0, netMinor: 50000 });
        expect((await renderErpSalesDocument(await t.as('reader'), german.id)).text).toContain('обратно начисляване');
        await write(inAmerica, [line('30', { vatRateBp: 0, ground: 'SERVICE_OUTSIDE_EU' })]);
        const note = await issueErpSalesNote(await t.as('clerk'), german.id, {
            commandId: t.cmd(), kind: 'CREDIT_NOTE', lines: [line('5', { vatRateBp: 0, ground: 'SERVICE_TO_EU' })], noteReason: 'DISCOUNT', taxPointDay: '2027-01-31', issueDay: '2027-01-31', paymentChannel: 'BANK_TRANSFER',
        });
        expect(note).toMatchObject({ status: 'ISSUED', netMinor: 5000, artifactRevision: 2 });
        expect((await printErpSalesDocument(await t.as('reader'), note.id, 'en')).fileName).toBe(`credit-note-${note.documentNumber}-en.pdf`);
        expect((await getErpSalesDocument(await t.as('reader'), german.id)).lines[0].ground).toBe('SERVICE_TO_EU');
    });
});

describe('a service bought in dollars', () => {
    it('is approved only with a euro rate, and posts at it', async () => {
        expect(await reasonOf(dollarBill('US-0', '108.34', { eurRate: null, eurRateDay: null }))).toBe('ERP_BILL_RATE_MISSING');
        expect(await reasonOf(dollarBill('US-0', '108.34', { eurRate: '1,0834' }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(dollarBill('US-0', '108.34', { eurRateDay: '2026-11-01' }))).toBe('ERP_FIELD_INVALID');
        const bill = await dollarBill('US-1', '108.34');
        expect(bill).toMatchObject({ currency: 'USD', netMinor: 10834, eurRate: '1.0834', eurRateDay: '2027-01-29' });
        const posted = await postErpSupplierBill(await t.as('clerk'), bill.id, { payableAccount: '401', expectedVersion: bill.version });
        const journal = await getErpJournal(await t.as('reader'), posted.journals[0].journalId);
        expect(journal).toMatchObject({ status: 'POSTED', total: '100.00' });
    });

    it('takes one protocol, numbered apart from the invoices, within fifteen days', async () => {
        const bill = await prisma.erpSupplierBill.findFirstOrThrow({ where: { tenantId: w.T1, billNumber: 'US-1' }, select: { id: true } });
        // Read back, the bill names its supplier and says a protocol is still missing.
        const readBill = async () => getErpSupplierBill(await t.as('reader'), bill.id);
        expect(await readBill()).toMatchObject({ supplier: { legalName: expect.any(String), countryCode: 'US', paymentTermsDays: expect.any(Number) }, protocol: null, needsProtocol: true });
        expect(await reasonOf(protocolOf(bill.id, { protocolDay: '2027-02-16' }))).toBe('ERP_PROTOCOL_DAY');
        expect(await reasonOf(protocolOf(bill.id, { groundCode: 'SERVICE_FROM_EU' }))).toBe('ERP_PROTOCOL_GROUND');
        const wrong = await protocolOf(bill.id, { supplyLabel: 'Грешка' });
        expect(wrong).toMatchObject({ documentNumber: '0000000001', baseMinor: 10000, vatMinor: 2000, currency: 'EUR', protocolStatus: 'ISSUED' });
        expect(await reasonOf(protocolOf(bill.id))).toBe('ERP_PROTOCOL_EXISTS');
        await voidErpSelfChargeProtocol(await t.as('clerk'), wrong.id, { expectedVersion: 1, voidCode: 'ISSUED_IN_ERROR' });
        expect(await readBill()).toMatchObject({ protocol: null, needsProtocol: true });
        expect(await protocolOf(bill.id)).toMatchObject({ documentNumber: '0000000002' });
        expect(await readBill()).toMatchObject({ protocol: { documentNumber: '0000000002', protocolDay: '2027-02-05' }, needsProtocol: false });
        const listed = (await listErpSupplierBills(await t.as('reader'), { bookId: book.bookId, status: 'APPROVED' })).items;
        expect(listed.find((b) => b.id === bill.id)).toMatchObject({ supplier: { countryCode: 'US' }, protocol: { documentNumber: '0000000002' }, needsProtocol: false });
        const { items } = await listErpSelfChargeProtocols(await t.as('reader'), { bookId: book.bookId });
        expect(items.map((p) => [p.documentNumber, p.protocolStatus])).toEqual([['0000000002', 'ISSUED'], ['0000000001', 'VOIDED']]);
        const pdf = await printErpSelfChargeProtocol(await t.as('reader'), items[0].id, 'bg');
        expect(Buffer.from(pdf.bytes).subarray(0, 5).toString()).toBe('%PDF-');
    });

    it('the database keeps what a protocol says, and another workspace sees none', async () => {
        const row = await prisma.erpSelfChargeProtocol.findFirstOrThrow({ where: { tenantId: w.T1, protocolStatus: 'ISSUED' } });
        await expect(prisma.erpSelfChargeProtocol.update({ where: { id: row.id }, data: { baseMinor: 1 } })).rejects.toThrow('ERP_PROTOCOL_FIXED');
        await expect(prisma.erpSelfChargeProtocol.create({ data: { ...row, id: undefined, commandId: 'another-command', number: 99, supplierJson: {}, bookJson: {}, billJson: {} } })).rejects.toThrow();
        const other = await w.ctxOf(w.T2, 'owner2');
        expect(await reasonOf(getErpSelfChargeProtocol(other, row.id))).toBe('status-404');
        expect(await runInTenantContext(other, (db) => db.erpSelfChargeProtocol.count())).toBe(0);
        await expect(runInTenantContext(await t.as('clerk'), (db) => db.erpSelfChargeProtocol.deleteMany({ where: { id: row.id } }))).rejects.toThrow();
    });
});

describe('the month\'s return', () => {
    it('is prepared under the 2027 rules, due 15 February, from the documents\' own suggestions', async () => {
        const rules = await getErpTaxRules(await t.as('reader'), { bookId: book.bookId, periodCode: MONTH });
        expect(rules).toMatchObject({ version: 'BG-VAT/2027.1', approved: true, deadline: { dueDay: '2027-02-15' } });
        await t.bill(book, localSupplier, 'BG-1', '2027-01-20', 20000);

        const { rows } = await listErpTaxSources(await t.as('clerk'), { bookId: book.bookId, periodCode: MONTH });
        const bySubject = new Map(rows.map((r) => [r.documentNumber, r]));
        expect([...bySubject].map(([n, r]) => [n, r.suggestions[0]])).toEqual([
            ['0000000001', 'OUT_DOM_20'], ['0000000002', 'OUT_EU_SERVICE'], ['0000000003', 'OUT_OUTSIDE_BG'], ['0000000004', 'OUT_EU_SERVICE'], ['BG-1', 'IN_DOM_20'], ['US-1', 'IN_SERVICE_RC'],
        ]);
        expect(bySubject.get('US-1')).toMatchObject({ currency: 'EUR', netMinor: 10000, sentIn: { currency: 'USD', netMinor: 10834 }, protocol: { documentNumber: '0000000002' } });

        // What VIES answered about the German number is written down before its services are included.
        const { id: registrationId } = await prisma.erpTaxRegistration.findFirstOrThrow({ where: { tenantId: w.T1, customerId: inGermany }, select: { id: true } });
        await recordErpVatCheck(await t.as('clerk'), {
            registrationId, bookId: book.bookId, outcome: 'VALID', consultationNumber: 'WAPIAAAAW1', answeredOn: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10), commandId: t.cmd(),
        });

        for (const r of rows) {
            const abroad = r.register === 'SALES' && r.vatMinor === 0;
            const entry = await t.classify(book, r.sourceKind, r.sourceId, r.suggestions[0] as string, abroad ? { evidenceCodes: ['CONTRACT'], supportRef: 'Contract 1' } : {});
            expect(entry.entryStatus).toBe('INCLUDED');
        }
    });

    it('comes to 160 euro to pay, with the German service in VIES and the protocol in both registers', async () => {
        const draft = await t.generate(book, 'VAT_RETURN', MONTH);
        // Sold: 200 at home and 20 charged to itself. Bought: 40 at home and the same 20 back.
        expect(draft.boxes).toMatchObject({ '11': 100000, '21': 20000, '12': 10000, '22': 2000, '17': 45000, '18': 30000, '20': 22000, '31': 30000, '41': 6000, '40': 6000, '50': 16000, '71': 16000 });
        expect(draft.blockerCount).toBe(0);
        const done = await t.approve(draft, AFTER_THE_MONTH);
        const text = async (kind: string) => new TextDecoder('windows-1251').decode((await readErpTaxFile(await t.as('controller'), done.id, kind)).bytes);
        const purchases = (await text('POKUPKI')).trimEnd().split('\r\n');
        expect(purchases).toHaveLength(2);
        expect(purchases.join('\n')).toContain('0000000002');
        expect((await text('PRODAGBI')).trimEnd().split('\r\n')).toHaveLength(5);
        const vies = await t.approved(book, 'VIES_RETURN', MONTH, AFTER_THE_MONTH);
        const viesText = new TextDecoder('windows-1251').decode((await readErpTaxFile(await t.as('controller'), vies.id, 'VIES')).bytes);
        expect(viesText).toContain('DE123456789');
        expect(viesText).toContain('450.00');

        // What an approved return reports is not taken back.
        const protocol = await prisma.erpSelfChargeProtocol.findFirstOrThrow({ where: { tenantId: w.T1, protocolStatus: 'ISSUED' }, select: { id: true } });
        expect(await reasonOf(voidErpSelfChargeProtocol(await t.as('clerk'), protocol.id, { expectedVersion: 1, voidCode: 'SUPPLY_CANCELLED' }))).toBe('ERP_PROTOCOL_REPORTED');
    });
});

describe('setting a book up', () => {
    it('the starter chart adds what is missing, once, and leaves the rest', async () => {
        const clerk = await t.as('clerk');
        const first = await installErpStarterChart(clerk, book.bookId);
        expect(first.kept).toBe(6);
        expect(await installErpStarterChart(clerk, book.bookId)).toEqual({ created: 0, kept: first.created + first.kept });
        const { items } = await listErpAccounts(clerk, book.bookId);
        expect(items.find((a) => a.code === '411')?.label).toBe('Account 411');
        expect(items.find((a) => a.code === '503')).toMatchObject({ controlKind: 'BANK', effectiveFrom: '2026-12-01' });
        expect(await reasonOf(installErpStarterChart(await t.as('reader'), book.bookId))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
    });

    it('invoices and protocols are numbered with digits only, and a customer is written with its numbers or not at all', async () => {
        const clerk = await t.as('clerk');
        const other = await createErpBook(clerk, { code: 'SECOND', entityLabel: 'Second OOD', taxpayerId: '200000614', openingPeriod: MONTH });
        const draft = (documentKind: string, prefix: string) => draftErpAccountingPolicy(clerk, other.id, { effectiveFrom: '2027-01-01', vatStatus: 'REGISTERED', documentSeries: [{ documentKind, prefix, nextNumber: 1 }] });
        expect(await reasonOf(draft('INVOICE', 'A'))).toBe('ERP_SERIES_DIGITS_ONLY');
        expect(await reasonOf(draft('PROTOCOL', 'P'))).toBe('ERP_SERIES_DIGITS_ONLY');
        expect((await draft('INVOICE', '1')).documentSeries).toEqual([{ documentKind: 'INVOICE', prefix: '1', nextNumber: 1 }]);
        const before = await prisma.erpCustomer.count({ where: { tenantId: w.T1 } });
        const vat = { registrationKind: 'VAT' as const, countryCode: 'BG', registrationNumber: '987654321', validFrom: '2027-01-01' };
        expect(await reasonOf(createErpCustomer(clerk, { legalName: 'Twin OOD', countryCode: 'BG', registrations: [vat] }))).toBe('ERP_TAX_REGISTRATION_TAKEN');
        expect(await prisma.erpCustomer.count({ where: { tenantId: w.T1 } })).toBe(before);
    });
});
