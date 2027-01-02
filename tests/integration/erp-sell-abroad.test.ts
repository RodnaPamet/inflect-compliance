/**
 * Selling abroad (Inflect Business P31), against the real database with
 * row-level security live: which sales to another country are invoiced and
 * which are refused by name, an invoice in another currency from its rate to
 * the ledger, the account every document names from July 2028, and the month
 * in which a foreign sale must land in its own box and nowhere else.
 *
 * Every number, name and rate here is made up.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { address, saftProfile } from '../helpers/erp-saft-files';
import { taxWorld, type TaxBook } from '../helpers/erp-tax-fixture';
import type { ErpVatGround, SaleLine } from '@/lib/erp/pricing';
import { postErpSalesDocument } from '@/app-layer/usecases/erp/document-posting';
import { getErpJournal } from '@/app-layer/usecases/erp/journals';
import { createErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { bindErpSource } from '@/app-layer/usecases/erp/routing';
import { saveErpSaftParty, saveErpSaftProfile } from '@/app-layer/usecases/erp/saft/profile';
import {
    issueErpSalesInvoice, issueErpSalesNote, printErpSalesDocument, renderErpSalesDocument, writeErpSalesInvoice, type ErpWrittenInvoiceInput,
} from '@/app-layer/usecases/erp/sales-documents';
import { readErpTaxFile, withdrawErpTaxPackage } from '@/app-layer/usecases/erp/tax-packages';
import { listErpTaxSources } from '@/app-layer/usecases/erp/tax-sources';
import { recordErpVatCheck } from '@/app-layer/usecases/erp/vat-checks';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpabroad');
const t = taxWorld(prisma, w);

/** The month whose return is checked. The refusals are tried in February, so they leave nothing in it. */
const MONTH = '2027-01';
const SALES = { receivableAccount: '411', revenueAccount: '703', vatAccount: '4532' };
const SECOND_ACCOUNT = 'BG18RZBB91550123456789';
let book: TaxBook;
let later: TaxBook;
const buyer: Record<string, string> = {};

const sale = (net: string, ground?: ErpVatGround): SaleLine => ({
    label: 'Разработка на софтуер', netMinor: Math.round(Number(net) * 1000), vatRateBp: ground ? 0 : 2000, quantity: '10', unit: 'час', unitPrice: net, ...(ground ? { ground } : {}),
});
const FEBRUARY = { taxPointDay: '2027-02-10', issueDay: '2027-02-10', dueDay: '2027-02-24' };
const JANUARY = { taxPointDay: '2027-01-29', issueDay: '2027-01-31', dueDay: '2027-02-14' };
const USD = { currency: 'USD', eurRate: '1.0834', eurRateDay: '2027-01-28', eurRateSource: 'TYPED' as const };

async function write(customer: string, lines: SaleLine[], over: Partial<ErpWrittenInvoiceInput> = {}) {
    return writeErpSalesInvoice(await t.as('clerk'), {
        commandId: t.cmd(), bookId: book.bookId, customerId: buyer[customer], lines, paymentChannel: 'BANK_TRANSFER', ...FEBRUARY, ...over,
    });
}

/** What a refusal says: its code, and the problem it names. */
async function refusal(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const d = (err as { details?: { reason?: string; problem?: string } }).details;
        return [d?.reason, d?.problem].filter(Boolean).join(' ');
    }
    return 'ISSUED';
}

async function addressOf(bookId: string, customer: string, country: string) {
    await saveErpSaftParty(await t.as('clerk'), {
        bookId, partyKind: 'CUSTOMER', partyId: buyer[customer], expectedRevision: 0,
        details: { address: { ...address(), country, ...(country === 'BG' ? {} : { region: null, city: 'City', street: 'Street' }) }, identifier: { kind: 'FROM_RECORD', value: null }, related: false },
    });
}

/** What VIES's own page said about a customer's number, written down by a person. */
async function viesSaid(customer: string, outcome: 'VALID' | 'INVALID') {
    const { id: registrationId } = await prisma.erpTaxRegistration.findFirstOrThrow({ where: { tenantId: w.T1, customerId: buyer[customer] }, select: { id: true } });
    await recordErpVatCheck(await t.as('clerk'), {
        registrationId, bookId: book.bookId, outcome, consultationNumber: 'WAPIAAAAW1', answeredOn: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10), commandId: t.cmd(),
    });
}

async function post(doc: { id: string; version: number }) {
    const posted = await postErpSalesDocument(await t.as('clerk'), doc.id, { ...SALES, expectedVersion: doc.version });
    return getErpJournal(await t.as('reader'), posted.journals[0].journalId);
}

/** The rates belong to no workspace, so no teardown by workspace reaches them. */
async function forgetRates() {
    await prisma.$executeRaw`ALTER TABLE "ErpReferenceRate" DISABLE TRIGGER erp_reference_rate_guard`;
    await prisma.erpReferenceRate.deleteMany({});
    await prisma.$executeRaw`ALTER TABLE "ErpReferenceRate" ENABLE TRIGGER erp_reference_rate_guard`;
    await prisma.erpReferenceRateRead.deleteMany({});
}

beforeAll(async () => {
    await forgetRates();
    await w.setUp();
    book = await t.openTaxBook('ABROAD', '200000613', ['2026-12', MONTH, '2027-02'], { reviewed: false });
    await t.approveRules(book, MONTH);
    later = await t.openTaxBook('LATER', '200000614', ['2028-06', '2028-07'], { reviewed: false });
    await saveErpSaftProfile(await t.as('clerk'), { bookId: book.bookId, expectedRevision: 0, profile: saftProfile() });
    buyer.home = await t.customer('Клиент ООД', 'BG', '987654321');
    buyer.german = await t.customer('Kunde GmbH', 'DE', '123456789');
    buyer.french = await t.customer('Client SARL', 'FR', 'AB123456789');
    buyer.unnumbered = await t.customer('Ohne Nummer GmbH', 'DE', null);
    buyer.british = await t.customer('Client Ltd', 'GB', '987654321');
    buyer.american = await t.customer('Client Inc', 'US', null);
    const clerk = await t.as('clerk');
    buyer.personInEu = (await createErpCustomer(clerk, { legalName: 'Private Person', countryCode: 'DE', partyKind: 'PERSON' })).id;
    buyer.personOutside = (await createErpCustomer(clerk, { legalName: 'Another Person', countryCode: 'US', partyKind: 'PERSON' })).id;
    for (const [who, country] of [
        ['home', 'BG'], ['german', 'DE'], ['french', 'FR'], ['unnumbered', 'DE'], ['british', 'GB'], ['american', 'US'], ['personInEu', 'DE'], ['personOutside', 'US'],
    ]) await addressOf(book.bookId, who, country);
});

afterAll(async () => {
    await forgetRates();
    await w.tearDown([
        (q) => prisma.erpVatNumberCheck.deleteMany(q),
        (q) => prisma.erpSaftParty.deleteMany(q),
        (q) => prisma.erpSaftProfile.deleteMany(q),
        ...t.tables(),
    ]);
    await prisma.$disconnect();
});

describe('which sales to another country are invoiced', () => {
    const SERVICE_IN = 'SERVICE_TO_EU' as const;
    const SERVICE_OUT = 'SERVICE_OUTSIDE_EU' as const;
    it.each<[string, string, ErpVatGround | undefined, 'BANK_TRANSFER' | 'CASH' | 'CARD', string]>([
        ['a service to a business in the EU with its VAT number', 'german', SERVICE_IN, 'BANK_TRANSFER', 'ISSUED'],
        ['a service to a business outside the EU with a number of its own', 'british', SERVICE_OUT, 'BANK_TRANSFER', 'ISSUED'],
        ['a service to a business outside the EU with no number', 'american', SERVICE_OUT, 'BANK_TRANSFER', 'ISSUED'],
        ['a service to a business in the EU with no VAT number', 'unnumbered', SERVICE_IN, 'BANK_TRANSFER', 'ERP_SALES_GROUND EU_VAT_NUMBER_MISSING'],
        ['the ground of the EU given for a business outside it', 'american', SERVICE_IN, 'BANK_TRANSFER', 'ERP_SALES_GROUND GROUND_FOR_ANOTHER_COUNTRY'],
        ['a ground of a sale abroad given at home', 'home', SERVICE_OUT, 'BANK_TRANSFER', 'ERP_SALES_GROUND GROUND_FOR_ANOTHER_COUNTRY'],
        ['goods to a business in the EU', 'german', undefined, 'BANK_TRANSFER', 'ERP_SALES_GOODS_ABROAD GOODS_ABROAD'],
        ['goods to a business outside the EU', 'american', undefined, 'BANK_TRANSFER', 'ERP_SALES_GOODS_ABROAD GOODS_ABROAD'],
        ['a service to a private person in the EU', 'personInEu', SERVICE_IN, 'BANK_TRANSFER', 'ERP_SALES_PRIVATE_BUYER_ABROAD BUYER_NOT_A_BUSINESS'],
        ['a sale with VAT to a private person in the EU', 'personInEu', undefined, 'BANK_TRANSFER', 'ERP_SALES_PRIVATE_BUYER_ABROAD BUYER_NOT_A_BUSINESS'],
        ['a service to a private person outside the EU', 'personOutside', SERVICE_OUT, 'BANK_TRANSFER', 'ERP_SALES_PRIVATE_BUYER_ABROAD BUYER_NOT_A_BUSINESS'],
        ['a service abroad paid in cash', 'german', SERVICE_IN, 'CASH', 'ERP_SALES_CASH_OR_CARD'],
        ['a service abroad paid by card', 'american', SERVICE_OUT, 'CARD', 'ERP_SALES_CASH_OR_CARD'],
        ['a sale at home paid in cash', 'home', undefined, 'CASH', 'ERP_SALES_CASH_OR_CARD'],
    ])('%s', async (_case, who, ground, paymentChannel, expected) => {
        const count = () => prisma.erpSalesDocument.count({ where: { bookId: book.bookId } });
        const routed = () => prisma.erpRoutedSource.count({ where: { bookId: book.bookId } });
        const before = [await count(), await routed()];
        expect(await refusal(write(who, [sale('10', ground)], { paymentChannel }))).toBe(expected);
        const more = expected === 'ISSUED' ? 1 : 0;
        expect([await count(), await routed()]).toEqual([before[0] + more, before[1] + more]);
    });

    it('prints why no VAT was charged', async () => {
        const text = async (who: string, ground: ErpVatGround) => (await renderErpSalesDocument(await t.as('reader'), (await write(who, [sale('10', ground)])).id)).text;
        expect(await text('german', 'SERVICE_TO_EU')).toContain('обратно начисляване');
        expect(await text('american', 'SERVICE_OUTSIDE_EU')).toContain('обратно начисляване, чл. 21, ал. 2');
    });
});

describe('the days and the numbers', () => {
    it('an invoice is issued up to five days after its tax point, and up to ten from July 2028', async () => {
        expect(await refusal(write('home', [sale('10')], { ...FEBRUARY, issueDay: '2027-02-15' }))).toBe('ISSUED');
        expect(await refusal(write('home', [sale('10')], { ...FEBRUARY, issueDay: '2027-02-16' }))).toBe('ERP_SALES_ISSUE_DAY');

        await saveErpSaftProfile(await t.as('clerk'), { bookId: later.bookId, expectedRevision: 0, profile: saftProfile() });
        await addressOf(later.bookId, 'home', 'BG');
        const in2028 = (taxPointDay: string, issueDay: string) => refusal(write('home', [sale('10')], { bookId: later.bookId, taxPointDay, issueDay, dueDay: '2028-08-31' }));
        expect(await in2028('2028-06-30', '2028-07-05')).toBe('ISSUED');
        expect(await in2028('2028-06-30', '2028-07-06')).toBe('ERP_SALES_ISSUE_DAY');
        expect(await in2028('2028-07-01', '2028-07-11')).toBe('ISSUED');
        expect(await in2028('2028-07-01', '2028-07-12')).toBe('ERP_SALES_ISSUE_DAY');
    });

    it('two invoices written at once take two numbers, and the database refuses a number twice', async () => {
        const [a, b] = await Promise.all([write('home', [sale('10')]), write('home', [sale('10')])]);
        expect(new Set([a.documentNumber, b.documentNumber]).size).toBe(2);
        const row = await prisma.erpSalesDocument.findUniqueOrThrow({ where: { id: a.id } });
        const routed = await prisma.erpRoutedSource.findUniqueOrThrow({ where: { id: row.routedSourceId as string } });
        const copy = (r: object) => Object.fromEntries(Object.entries(r).filter(([k, v]) => k !== 'id' && v !== null)) as never;
        const source = await prisma.erpRoutedSource.create({ data: { ...(copy(routed) as object), sourceRef: 'COPY-1', eventId: 'copy-event-1' } as never });
        await expect(prisma.erpSalesDocument.create({
            data: { ...(copy(row) as object), routedSourceId: source.id, commandId: 'copy-command-1' } as never,
        })).rejects.toMatchObject({ code: 'P2002' });
    });
});

describe('the account on the document', () => {
    it('from July 2028 an invoice without one is refused before it takes a number', async () => {
        const empty = await t.openTaxBook('NOACCT', '200000615', ['2028-06', '2028-07'], { reviewed: false });
        const clerk = await t.as('clerk');
        const plain = async (day: string) => {
            const lines = [{ label: 'Услуга', netMinor: 10_000, vatRateBp: 2000 }];
            const source = await bindErpSource(clerk, {
                bookId: empty.bookId, eventId: t.cmd(), sourceKind: 'NATIVE_ORDER', sourceRef: t.cmd(), sourceRevision: 1, contractVersion: 'erp-source/1', documentDay: day, currency: 'EUR', lines,
            });
            return issueErpSalesInvoice(clerk, { commandId: t.cmd(), routedSourceId: source.id, lines, customerId: buyer.home, issueDay: day, dueDay: '2028-08-31', paymentChannel: 'BANK_TRANSFER' });
        };
        const before = await plain('2028-06-30');
        expect(before.documentNumber).toBe('0000000001');
        expect((await renderErpSalesDocument(await t.as('reader'), before.id)).text).not.toContain('IBAN:');

        expect(await reasonOf(plain('2028-07-01'))).toBe('ERP_INVOICE_IBAN_MISSING');
        expect(await reasonOf(write('home', [sale('10')], { bookId: empty.bookId, taxPointDay: '2028-07-01', issueDay: '2028-07-01', dueDay: '2028-08-31' }))).toBe('ERP_INVOICE_IBAN_MISSING');
        const note = { kind: 'CREDIT_NOTE' as const, lines: [{ label: 'Услуга', netMinor: 1_000, vatRateBp: 2000 }], noteReason: 'DISCOUNT' as const, taxPointDay: '2028-07-02', issueDay: '2028-07-02', paymentChannel: 'BANK_TRANSFER' as const };
        expect(await reasonOf(issueErpSalesNote(clerk, before.id, { commandId: t.cmd(), ...note }))).toBe('ERP_INVOICE_IBAN_MISSING');
        expect(await prisma.erpSalesDocument.count({ where: { bookId: empty.bookId } })).toBe(1);

        await saveErpSaftProfile(clerk, { bookId: empty.bookId, expectedRevision: 0, profile: saftProfile() });
        const after = await plain('2028-07-01');
        expect(after.documentNumber).toBe('0000000002');
        expect((await renderErpSalesDocument(await t.as('reader'), after.id)).text).toContain(`IBAN: ${saftProfile().ibans[0]}`);
        // The one issued before the change still reads as it was issued.
        expect((await renderErpSalesDocument(await t.as('reader'), before.id)).text).not.toContain('IBAN:');
    });

    it('from then on a note names its invoice\'s account', async () => {
        const clerk = await t.as('clerk');
        await saveErpSaftProfile(clerk, { bookId: later.bookId, expectedRevision: 1, profile: saftProfile({ ibans: [...saftProfile().ibans, SECOND_ACCOUNT] }) });
        const doc = await write('home', [sale('10')], { bookId: later.bookId, taxPointDay: '2028-07-03', issueDay: '2028-07-03', dueDay: '2028-08-31', payToIban: SECOND_ACCOUNT });
        const note = await issueErpSalesNote(clerk, doc.id, {
            commandId: t.cmd(), kind: 'CREDIT_NOTE', lines: [sale('1')], noteReason: 'DISCOUNT', taxPointDay: '2028-07-04', issueDay: '2028-07-04', paymentChannel: 'BANK_TRANSFER',
        });
        expect(note.seller.iban).toBe(SECOND_ACCOUNT);
        expect((await renderErpSalesDocument(await t.as('reader'), note.id)).text).toContain(SECOND_ACCOUNT);
    });
});

describe('the rate of an invoice in another currency', () => {
    it.each<[string, Partial<ErpWrittenInvoiceInput>, string]>([
        ['none is stated', { currency: 'USD' }, 'ERP_INVOICE_RATE_NEEDED'],
        ['one is stated for euro', { eurRate: '1.0834', eurRateDay: '2027-02-09' }, 'ERP_FIELD_INVALID'],
        ['it has a comma', { ...USD, eurRate: '1,0834' }, 'ERP_FIELD_INVALID'],
        ['its day is after the tax point', { ...USD, eurRateDay: '2027-02-11' }, 'ERP_FIELD_INVALID'],
        ['its day is months before the tax point', { ...USD, eurRateDay: '2026-12-01' }, 'ERP_FIELD_INVALID'],
        ['it is called the ECB\'s and is not', { ...USD, eurRateDay: '2027-02-09', eurRateSource: 'ECB' }, 'ERP_INVOICE_RATE_NOT_PUBLISHED'],
        ['the currency is the lev', { currency: 'BGN', eurRate: '1.95583', eurRateDay: '2027-02-09' }, 'ERP_SOURCE_CURRENCY'],
    ])('is refused when %s', async (_case, over, expected) => {
        expect(await refusal(write('american', [sale('10', 'SERVICE_OUTSIDE_EU')], over))).toBe(expected);
    });

    it('is taken as the ECB\'s when the bank published it on that day', async () => {
        const read = await prisma.erpReferenceRateRead.create({ data: { publisher: 'ECB', requestedAt: new Date() }, select: { id: true } });
        await prisma.erpReferenceRate.create({ data: { publisher: 'ECB', currency: 'USD', rateDay: new Date('2027-02-09T00:00:00Z'), unitsPerEuro: '1.1', readId: read.id } });
        const doc = await write('american', [sale('10', 'SERVICE_OUTSIDE_EU')], { ...USD, eurRate: '1.1', eurRateDay: '2027-02-09', eurRateSource: 'ECB' });
        expect(doc).toMatchObject({ currency: 'USD', eurRate: '1.1', eurRateDay: '2027-02-09', eurRateSource: 'ECB' });
    });
});

/**
 * The month a foreign sale must not get wrong. At home 1,000 euro and 1,000
 * dollars with 20 %, less a note of 100 dollars; a service of 500 euro to a
 * German business VIES confirms, one of 300 dollars to an American one, and
 * one of 400 euro to a French number VIES does not confirm.
 */
describe('a foreign sale lands in the wrong box', () => {
    let dollars: Awaited<ReturnType<typeof write>>;
    let french = '';
    const boxesOf = async () => t.generate(book, 'VAT_RETURN', MONTH);
    const include = async (sourceId: string, code: string, over: Parameters<typeof t.classify>[4] = {}) => t.classify(book, 'SALES_DOCUMENT', sourceId, code, over);

    it('an invoice in dollars says its base and VAT in euro, and is posted at its own rate', async () => {
        const euro = await write('home', [sale('100')], JANUARY);
        expect((await post(euro)).total).toBe('1200.00');
        dollars = await write('home', [sale('100')], { ...JANUARY, ...USD });
        expect(dollars).toMatchObject({ currency: 'USD', netMinor: 100_000, vatMinor: 20_000, eurRate: '1.0834', eurRateDay: '2027-01-28', eurRateSource: 'TYPED' });
        const { text } = await renderErpSalesDocument(await t.as('reader'), dollars.id);
        // 1,000.00 / 1.0834 = 923.02, and 200.00 / 1.0834 = 184.60.
        expect(text).toContain('923.02');
        expect(text).toContain('184.60');
        expect(text).toContain('1.0834');
        expect(Buffer.from((await printErpSalesDocument(await t.as('reader'), dollars.id, 'bg')).bytes).subarray(0, 5).toString()).toBe('%PDF-');

        const journal = await post(dollars);
        expect(journal).toMatchObject({ status: 'POSTED', total: '1107.62' });
        // The book keeps the debt in euro, and its line the dollars it was invoiced in.
        const item = await prisma.erpOpenItem.findFirstOrThrow({ where: { bookId: book.bookId, journalId: journal.id }, include: { line: true } });
        expect(item).toMatchObject({ customerId: buyer.home, currency: 'EUR', signedMinor: 110_762 });
        expect(item.line).toMatchObject({ amountMinor: 120_000, lineCurrency: 'USD' });
    });

    it('its note takes the invoice\'s currency and rate', async () => {
        const note = await issueErpSalesNote(await t.as('clerk'), dollars.id, {
            commandId: t.cmd(), kind: 'CREDIT_NOTE', lines: [sale('10')], noteReason: 'DISCOUNT', taxPointDay: '2027-01-31', issueDay: '2027-01-31', paymentChannel: 'BANK_TRANSFER',
        });
        expect(note).toMatchObject({ currency: 'USD', netMinor: 10_000, eurRate: '1.0834', eurRateDay: '2027-01-28', eurRateSource: 'TYPED' });
        expect((await post(note)).total).toBe('110.76');
    });

    it('a number VIES does not confirm keeps the sale out of every box until somebody has proof', async () => {
        await post(await write('german', [sale('50', 'SERVICE_TO_EU')], JANUARY));
        await post(await write('american', [sale('30', 'SERVICE_OUTSIDE_EU')], { ...JANUARY, ...USD }));
        const unsure = await write('french', [sale('40', 'SERVICE_TO_EU')], JANUARY);
        await post(unsure);
        french = unsure.id;
        await viesSaid('german', 'VALID');

        const { rows } = await listErpTaxSources(await t.as('clerk'), { bookId: book.bookId, periodCode: MONTH });
        // The dollar documents arrive converted, with what was sent beside them.
        expect(rows.map((r) => [r.suggestions[0], r.currency, r.netMinor, r.vatMinor, r.sentIn?.netMinor ?? null, r.numberStanding ?? null]).sort()).toEqual([
            ['OUT_DOM_20', 'EUR', 100_000, 20_000, null, null],
            ['OUT_DOM_20', 'EUR', 92_302, 18_460, 100_000, null],
            ['OUT_DOM_20', 'EUR', 9_230, 1_846, 10_000, null],
            ['OUT_EU_SERVICE', 'EUR', 40_000, 0, null, 'NONE'],
            ['OUT_EU_SERVICE', 'EUR', 50_000, 0, null, 'VALID'],
            ['OUT_OUTSIDE_BG', 'EUR', 27_691, 0, 30_000, null],
        ].sort());

        const contract = { evidenceCodes: ['CONTRACT'], supportRef: 'Contract 1' } as Parameters<typeof t.classify>[4];
        for (const r of rows.filter((x) => x.sourceId !== french)) await include(r.sourceId, r.suggestions[0] as string, r.vatMinor === 0 ? contract : {});
        expect(await reasonOf(include(french, 'OUT_EU_SERVICE', contract))).toBe('ERP_TAX_EU_NUMBER_NOT_CONFIRMED');
        await viesSaid('french', 'INVALID');
        expect(await reasonOf(include(french, 'OUT_EU_SERVICE', contract))).toBe('ERP_TAX_EU_NUMBER_NOT_CONFIRMED');

        const draft = await boxesOf();
        // The French sale is undecided: it is in no box, and it holds the return back.
        expect(draft.blockerCount).toBeGreaterThan(0);
        expect(draft.boxes).toMatchObject({ '11': 183_072, '21': 36_614, '17': 50_000, '18': 27_691 });
        await withdrawErpTaxPackage(await t.as('controller'), draft.id, { expectedVersion: draft.version, code: 'SOURCE_CORRECTION' });

        const entry = await include(french, 'OUT_EU_SERVICE', { ...contract, numberProofRef: 'Registration certificate 7' });
        expect(entry).toMatchObject({ entryStatus: 'INCLUDED', numberStanding: 'INVALID' });
    });

    it('then box 17 and VIES hold the services to the EU, box 18 the one outside it, and the VAT is the ledger\'s', async () => {
        const draft = await boxesOf();
        expect(draft.blockerCount).toBe(0);
        // 1,000.00 + 923.02 - 92.30, and 200.00 + 184.60 - 18.46.
        expect(draft.boxes).toMatchObject({ '11': 183_072, '21': 36_614, '17': 90_000, '18': 27_691, '20': 36_614, '50': 36_614 });
        expect(draft.bridge).toMatchObject({ ledgerMinor: 36_614, returnMinor: 36_614, differenceMinor: 0, needsSignoff: [] });

        const vies = await t.generate(book, 'VIES_RETURN', MONTH);
        const file = new TextDecoder('windows-1251').decode((await readErpTaxFile(await t.as('controller'), vies.id, 'VIES')).bytes);
        const named = file.split('\r\n').filter((l) => /(DE123456789|FRAB123456789)/.test(l));
        expect(named).toHaveLength(2);
        expect(named.find((l) => l.includes('DE123456789'))).toContain('500.00');
        expect(named.find((l) => l.includes('FRAB123456789'))).toContain('400.00');
        expect(file).not.toContain('276.91');
    });
});
