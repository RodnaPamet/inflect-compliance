/**
 * VIES and the European Central Bank in ERP (Inflect Business P30), against
 * the real database with row-level security live and both services stood in
 * for. The failure this looks for: an outage that reads as an invalid number,
 * while an invoice is issued on a day without a rate.
 *
 * Every number and name here is made up.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { ecbFile, publicSources, viesDown, viesSays, VIES, ECB } from '../helpers/erp-public-sources';
import { address, saftProfile } from '../helpers/erp-saft-files';
import { taxWorld, type TaxBook } from '../helpers/erp-tax-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { ERP_BILL_FLAGS } from '@/lib/erp/bills';
import { addErpTaxRegistration, getErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { getErpRateProposal, readErpReferenceRates } from '@/app-layer/usecases/erp/reference-rates';
import { saveErpSaftParty, saveErpSaftProfile } from '@/app-layer/usecases/erp/saft/profile';
import { getErpSalesDocumentPage, writeErpSalesInvoice } from '@/app-layer/usecases/erp/sales-documents';
import { approveErpSupplierBill, captureErpSupplierBill, getErpSupplierBill } from '@/app-layer/usecases/erp/supplier-bills';
import { askErpVatNumber, listErpVatChecks, recordErpVatCheck } from '@/app-layer/usecases/erp/vat-checks';

const mockOn = { vies: true, ecb: true };
jest.mock('@/lib/erp/checks/lookup-brake', () => ({ get ERP_VIES_LOOKUP_ACTIVE() { return mockOn.vies; }, get ERP_ECB_RATES_ACTIVE() { return mockOn.ecb; } }));
const mockSources = publicSources();
jest.mock('@/app-layer/automation/webhook-safety', () => {
    const actual = jest.requireActual<typeof import('@/app-layer/automation/webhook-safety')>('@/app-layer/automation/webhook-safety');
    return { ...actual, safeFetch: (url: string, init?: RequestInit) => mockSources.fetch(url, init) };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erppub', { explicitT1: true });
const t = taxWorld(prisma, w);
let book: TaxBook;
let kunde = '';
let kundeVat = '';
let cloud = '';

const vatOf = async (customerId: string) => {
    const r = (await getErpCustomer(await t.as('clerk'), customerId)).registrations.find((x) => x.registrationKind === 'VAT');
    if (!r) throw new Error('no VAT number');
    return r.id;
};
const ask = async (registrationId: string, commandId = t.cmd()) => askErpVatNumber(await t.as('clerk'), { registrationId, bookId: book.bookId, commandId });
const invoice = async (customerId: string) => writeErpSalesInvoice(await t.as('clerk'), {
    commandId: t.cmd(), bookId: book.bookId, customerId, taxPointDay: '2027-01-01', issueDay: '2027-01-04', dueDay: '2027-02-14', paymentChannel: 'BANK_TRANSFER',
    lines: [{ label: 'Разработка', netMinor: 100_000, vatRateBp: 0, quantity: '10', unit: 'час', unitPrice: '100', ground: 'SERVICE_TO_EU' }],
});
const pageOf = async (documentId: string) => getErpSalesDocumentPage(await t.as('reader'), documentId);

beforeAll(async () => {
    await forgetRates();
    await w.setUp();
    book = await t.openTaxBook('PUB', '200000613', ['2026-12', '2027-01', '2027-02']);
    const clerk = await t.as('clerk');
    await saveErpSaftProfile(clerk, { bookId: book.bookId, expectedRevision: 0, profile: saftProfile() });
    kunde = await t.customer('Kunde GmbH', 'DE', '123456789');
    await saveErpSaftParty(clerk, {
        bookId: book.bookId, partyKind: 'CUSTOMER', partyId: kunde, expectedRevision: 0,
        details: { address: { ...address(), country: 'DE', region: null, city: 'Berlin', street: 'Hauptstrasse' }, identifier: { kind: 'FROM_RECORD', value: null }, related: false },
    });
    kundeVat = await vatOf(kunde);
    cloud = await t.supplier('Cloud SARL', 'FR', 'AB123456789');
});
/** The rates belong to no workspace, so no teardown by workspace reaches them. */
async function forgetRates() {
    await prisma.$executeRaw`ALTER TABLE "ErpReferenceRate" DISABLE TRIGGER erp_reference_rate_guard`;
    await prisma.erpReferenceRate.deleteMany({});
    await prisma.$executeRaw`ALTER TABLE "ErpReferenceRate" ENABLE TRIGGER erp_reference_rate_guard`;
    await prisma.erpReferenceRateRead.deleteMany({});
}
afterAll(async () => {
    await forgetRates();
    await w.tearDown([(q) => prisma.erpVatNumberCheck.deleteMany(q), (q) => prisma.erpDutyRecord.deleteMany(q), (q) => prisma.erpSaftParty.deleteMany(q), (q) => prisma.erpSaftProfile.deleteMany(q), ...t.tables()]);
    await prisma.$disconnect();
});
beforeEach(() => {
    mockOn.vies = true;
    mockOn.ecb = true;
});

describe('an outage while an invoice is issued on a holiday', () => {
    it('leaves the invoice issued and unchecked, then shows the answer without changing the invoice', async () => {
        mockSources.next.vies = viesDown;
        const lost = await ask(kundeVat);
        expect(lost.check).toMatchObject({ outcome: 'UNKNOWN', serviceCode: 'MS_UNAVAILABLE', consultationNumber: null, answeredOn: null });

        const doc = await invoice(kunde);
        const before = await pageOf(doc.id);
        expect(before.document.status).toBe('ISSUED');
        expect(before.vatCheck).toMatchObject({ then: { state: 'UNCHECKED', answer: null, unanswered: { serviceCode: 'MS_UNAVAILABLE' } }, now: { state: 'UNCHECKED' } });

        mockSources.next.vies = viesSays('DE', '123456789', true);
        const found = await ask(kundeVat);
        expect(found.check).toMatchObject({ outcome: 'VALID', serviceCode: null, consultationNumber: 'WAPIAAAAY1234567', answeredOn: '2027-01-04', nameDiffers: false, source: 'VIES', number: 'DE123456789', askedBy: 'BG200000613' });
        const after = await pageOf(doc.id);
        expect(after.document).toEqual(before.document);
        expect(after.vatCheck).toMatchObject({ then: { state: 'UNCHECKED' }, now: { state: 'VALID', answer: { consultationNumber: 'WAPIAAAAY1234567' }, unanswered: null } });
    });

    it('keeps the older answer, with its day, through the next outage', async () => {
        mockSources.next.vies = () => Promise.reject(new Error('ECONNRESET'));
        expect((await ask(kundeVat)).check).toMatchObject({ outcome: 'UNKNOWN', serviceCode: 'UNREACHABLE' });
        const { standings } = await listErpVatChecks(await t.as('reader'), { partyKind: 'CUSTOMER', partyId: kunde });
        expect(standings).toEqual([{ registrationId: kundeVat, standing: expect.objectContaining({ state: 'VALID', answer: expect.objectContaining({ answeredOn: '2027-01-04' }), unanswered: expect.objectContaining({ serviceCode: 'UNREACHABLE' }) }) }]);
        const doc = await invoice(kunde);
        expect((await pageOf(doc.id)).vatCheck?.then).toMatchObject({ state: 'VALID', answer: { answeredOn: '2027-01-04' } });
    });

    it('says a plain no and still issues: what to do is a person\'s', async () => {
        mockSources.next.vies = viesSays('DE', '123456789', false, { name: '---', address: '---' });
        expect((await ask(kundeVat)).check).toMatchObject({ outcome: 'INVALID', answeredOn: '2027-01-04' });
        const doc = await invoice(kunde);
        expect((await pageOf(doc.id)).document.status).toBe('ISSUED');
        expect((await pageOf(doc.id)).vatCheck?.then?.state).toBe('INVALID');
    });
});

describe('what a check keeps and sends', () => {
    it('sent nothing but two VAT numbers, every time', () => {
        const toVies = mockSources.asked.filter((a) => a.url === VIES);
        expect(toVies.length).toBeGreaterThanOrEqual(4);
        for (const a of toVies) {
            expect(a.body).toEqual({ countryCode: 'DE', vatNumber: '123456789', requesterMemberStateCode: 'BG', requesterNumber: '200000613' });
            expect(JSON.stringify(a.headers)).not.toMatch(/inflect-compliance|Kunde|erppub|@/i);
        }
    });

    it('says when VIES names another trader, and changes no record', async () => {
        const id = await t.customer('Renamed GmbH', 'DE', '222222222');
        mockSources.next.vies = viesSays('DE', '222222222', true, { name: 'NACHFOLGER AG' });
        expect((await ask(await vatOf(id))).check.nameDiffers).toBe(true);
        const { checks } = await listErpVatChecks(await t.as('reader'), { partyKind: 'CUSTOMER', partyId: id });
        expect(checks[0].trader).toEqual({ name: 'NACHFOLGER AG', address: 'BERLIN' });
        expect((await getErpCustomer(await t.as('clerk'), id)).customer.legalName).toBe('Renamed GmbH');
    });

    it('is written before the question leaves, sealed after, and settled once', async () => {
        const row = await prisma.erpVatNumberCheck.findFirstOrThrow({ where: { tenantId: w.T1, outcome: 'VALID' } });
        const [raw] = await prisma.$queryRaw<Array<{ text: string }>>`SELECT "viesAnswerText" AS text FROM "ErpVatNumberCheck" WHERE "id" = ${row.id}`;
        expect(raw.text).toMatch(/^v[12]:/);
        expect(row.answerHash).toMatch(/^[0-9a-f]{64}$/);
        await expect(prisma.erpVatNumberCheck.update({ where: { id: row.id }, data: { outcome: 'INVALID' } })).rejects.toThrow('ERP_VAT_CHECK_FIXED');
        await expect(prisma.erpVatNumberCheck.update({ where: { id: row.id }, data: { checkedNumber: '999999999' } })).rejects.toThrow('ERP_VAT_CHECK_FIXED');
        const audited = await prisma.auditLog.findMany({ where: { tenantId: w.T1, entity: 'ErpVatNumberCheck', action: 'ERP_VAT_NUMBER_CHECKED' } });
        expect(audited.length).toBeGreaterThan(0);
        expect(JSON.stringify(audited)).not.toMatch(/123456789|KUNDE|WAPI/);
    });

    it('asks once for a command sent twice, and never twice at a time', async () => {
        const id = await t.customer('Langsam GmbH', 'DE', '333333333');
        const reg = await vatOf(id);
        const cmd = t.cmd();
        const open = { answer: (_: Response) => {} };
        const waiting = new Promise<Response>((resolve) => (open.answer = resolve));
        const reached = new Promise<void>((resolve) => {
            mockSources.next.vies = () => {
                resolve();
                return waiting;
            };
        });
        const first = ask(reg, cmd);
        await reached;
        expect(await reasonOf(ask(reg))).toBe('ERP_VAT_CHECK_RUNNING');
        open.answer(await viesSays('DE', '333333333', true)());
        expect((await first).replayed).toBe(false);
        const count = mockSources.asked.length;
        expect(await ask(reg, cmd)).toMatchObject({ replayed: true, check: { outcome: 'VALID' } });
        expect(mockSources.asked.length).toBe(count);
        expect(await reasonOf(ask(kundeVat, cmd))).toBe('ERP_COMMAND_REUSED');
    });

    it('reads a question whose answer was lost as one without an answer', async () => {
        const id = await t.customer('Verloren GmbH', 'DE', '444444444');
        const reg = await vatOf(id);
        await prisma.erpVatNumberCheck.create({
            data: {
                tenantId: w.T1, bookId: book.bookId, partyKind: 'CUSTOMER', partyId: id, registrationId: reg, viesCountryCode: 'DE', checkedNumber: '444444444', checkSource: 'VIES',
                requestedByUserId: w.user.clerk, requestedAt: new Date(Date.now() - 120_000), commandId: t.cmd(),
            },
        });
        const { checks, standings } = await listErpVatChecks(await t.as('reader'), { partyKind: 'CUSTOMER', partyId: id });
        expect(checks[0]).toMatchObject({ outcome: 'UNKNOWN', serviceCode: 'NO_ANSWER_RECORDED' });
        expect(standings[0].standing.state).toBe('UNCHECKED');
    });

    it('is refused for a number VIES does not cover, and to a reader', async () => {
        const clerk = await t.as('clerk');
        const us = await t.customer('Client Inc', 'US', '987654321');
        const company = await addErpTaxRegistration(clerk, { customerId: kunde }, { registrationKind: 'COMPANY', countryCode: 'DE', registrationNumber: 'HRB1', validFrom: '2025-01-01' });
        expect(await reasonOf(ask(await vatOf(us)))).toBe('ERP_VAT_CHECK_NOT_EU');
        expect(await reasonOf(ask(company.registration.id))).toBe('ERP_VAT_CHECK_NOT_EU');
        expect(await reasonOf(askErpVatNumber(await t.as('reader'), { registrationId: kundeVat, bookId: book.bookId, commandId: t.cmd() }))).toBe('ERP_RECORDS_MANAGE_REQUIRED');
        expect(await reasonOf(askErpVatNumber({ ...clerk, apiKeyId: 'key-1' }, { registrationId: kundeVat, bookId: book.bookId, commandId: t.cmd() }))).toBe('ERP_PERSON_REQUIRED');
    });
});

describe('with the look-up off', () => {
    it('asks nothing, and a person writes down what VIES\'s page said', async () => {
        mockOn.vies = false;
        const clerk = await t.as('clerk');
        const count = mockSources.asked.length;
        expect(await reasonOf(ask(kundeVat))).toBe('ERP_VIES_LOOKUP_OFF');
        expect(mockSources.asked.length).toBe(count);
        const write = (over: Record<string, string> = {}) => recordErpVatCheck(
            clerk, { registrationId: kundeVat, bookId: book.bookId, outcome: 'VALID', consultationNumber: 'WAPIHAND12345678', answeredOn: '2027-01-05', commandId: t.cmd(), ...over }, new Date('2027-01-06T08:00:00Z'),
        );
        expect((await write()).check).toMatchObject({ source: 'TYPED', outcome: 'VALID', consultationNumber: 'WAPIHAND12345678', answeredOn: '2027-01-05' });
        expect(await reasonOf(write({ outcome: 'UNKNOWN' }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(write({ consultationNumber: ' ' }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(write({ answeredOn: '2027-01-07' }))).toBe('ERP_FIELD_INVALID');
        expect((await listErpVatChecks(clerk, { partyKind: 'CUSTOMER', partyId: kunde })).can).toEqual({ ask: false, record: true });
    });
});

describe('the European Central Bank\'s rate on a bill', () => {
    const at = (iso: string) => new Date(iso);
    const propose = async (day: string, now: Date, currency = 'USD') => getErpRateProposal(await t.as('reader'), { currency, day }, now);
    const read = async (now: Date) => readErpReferenceRates(await t.as('clerk'), now);
    const bill = async (over: Record<string, unknown>) => {
        const captured = await captureErpSupplierBill(await t.as('clerk'), { bookId: book.bookId, supplierId: cloud, commandId: t.cmd(), mimeType: 'text/plain', bytes: Buffer.from(t.cmd(), 'utf8') });
        return approveErpSupplierBill(await t.as('controller'), captured.bill.id, {
            expectedVersion: captured.bill.version, billNumber: `B-${t.cmd()}`.slice(0, 30), documentDay: '2027-01-01', dueDay: '2027-02-14', currency: 'USD', lines: [{ vatRateBp: 0, net: '100.00' }], total: '100.00',
            iban: null, expenseAccountCode: '602', acknowledgedFlags: [...ERP_BILL_FLAGS], ...over,
        } as never);
    };

    it('proposes nothing until the file was read, and a failed reading changes nothing', async () => {
        expect((await propose('2027-01-01', at('2027-01-02T10:00:00Z'))).proposal).toBeNull();
        expect(await read(at('2027-01-02T10:00:00Z'))).toMatchObject({ outcome: 'FAILED', failureCode: 'SERVICE_UNAVAILABLE' });
        expect(await reasonOf(read(at('2027-01-02T10:01:00Z')))).toBe('ERP_ECB_RATES_JUST_READ');
        expect((await propose('2027-01-01', at('2027-01-02T10:00:00Z'))).proposal).toBeNull();
    });

    it('proposes the last rate before a holiday with its own day, and keeps it on the bill', async () => {
        mockSources.next.ecb = ecbFile({ '2026-12-30': { USD: '1.0410', GBP: '0.8301' }, '2026-12-31': { USD: '1.0389', GBP: '0.8292' } });
        expect(await read(at('2027-01-02T10:10:00Z'))).toMatchObject({ outcome: 'READ', latestDay: '2026-12-31', changed: 0 });
        const { proposal } = await propose('2027-01-01', at('2027-01-02T11:00:00Z'));
        expect(proposal).toEqual({ currency: 'USD', day: '2027-01-01', unitsPerEuro: '1.0389', rateDay: '2026-12-31', standing: 'LAST_BEFORE' });
        const approved = await bill({ eurRate: '1.0389', eurRateDay: '2026-12-31', eurRateSource: 'ECB' });
        expect(approved).toMatchObject({ eurRate: '1.0389', eurRateDay: '2026-12-31', eurRateSource: 'ECB' });
        mockOn.ecb = false;
        expect(await getErpSupplierBill(await t.as('reader'), approved.id)).toMatchObject({ eurRate: '1.0389', eurRateDay: '2026-12-31', eurRateSource: 'ECB' });
        expect((await propose('2027-01-01', at('2027-01-02T11:00:00Z'))).proposal).toEqual(proposal);
        expect(await reasonOf(read(at('2027-01-03T11:00:00Z')))).toBe('ERP_ECB_RATES_OFF');
    });

    it('takes a typed rate as typed, and no rate as the bank\'s that the bank did not publish', async () => {
        expect(await bill({ eurRate: '1.05', eurRateDay: '2026-12-31' })).toMatchObject({ eurRate: '1.05', eurRateSource: 'TYPED' });
        expect(await reasonOf(bill({ eurRate: '1.05', eurRateDay: '2026-12-31', eurRateSource: 'ECB' }))).toBe('ERP_BILL_RATE_NOT_PUBLISHED');
        expect(await reasonOf(bill({ eurRate: '1.0389', eurRateDay: '2027-01-01', eurRateSource: 'ECB' }))).toBe('ERP_BILL_RATE_NOT_PUBLISHED');
    });

    it('says a file is older than the day, then that the bank left the day out', async () => {
        expect((await propose('2027-01-04', at('2027-01-05T10:00:00Z'))).proposal).toMatchObject({ rateDay: '2026-12-31', standing: 'READ_AGAIN' });
        mockSources.next.ecb = ecbFile({ '2026-12-31': { USD: '9.9999' }, '2027-01-05': { USD: '1.0355' } });
        // The first reading of a day stands: a file that says otherwise later is counted, not taken.
        expect(await read(at('2027-01-05T20:00:00Z'))).toMatchObject({ outcome: 'READ', changed: 1 });
        expect((await propose('2027-01-04', at('2027-01-06T10:00:00Z'))).proposal).toMatchObject({ unitsPerEuro: '1.0389', rateDay: '2026-12-31', standing: 'DAY_MISSING' });
        await expect(prisma.erpReferenceRate.updateMany({ where: { currency: 'USD' }, data: { unitsPerEuro: '2' } })).rejects.toThrow('ERP_REFERENCE_RATE_FIXED');
    });

    it('asked the bank for its file and told it nothing', () => {
        const toBank = mockSources.asked.filter((a) => a.url === ECB);
        expect(toBank.length).toBe(3);
        expect(toBank.every((a) => a.body === null)).toBe(true);
    });

    it('shows a foreign supplier\'s number as it stood at approval', async () => {
        const approved = await bill({ eurRate: '1.0389', eurRateDay: '2026-12-31', eurRateSource: 'ECB' });
        expect((await getErpSupplierBill(await t.as('reader'), approved.id)).vatCheck).toMatchObject({ then: { number: 'FRAB123456789', state: 'UNCHECKED' }, now: { state: 'UNCHECKED' } });
    });
});

it('keeps one workspace\'s checks from another, and from itself once ERP is off', async () => {
    const other = await t.as('owner2');
    const clerk = await t.as('clerk');
    const mine = (db: { erpVatNumberCheck: { count: () => Promise<number> } }) => db.erpVatNumberCheck.count();
    expect(await runInTenantContext(clerk, mine)).toBeGreaterThan(0);
    expect(await runInTenantContext(other, mine)).toBe(0);
    expect(await runInTenantContext({ ...clerk, heldModules: [] }, mine)).toBe(0);
    await expect(runInTenantContext(clerk, (db) => db.erpVatNumberCheck.deleteMany({}))).rejects.toThrow();
});
