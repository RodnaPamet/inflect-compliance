/**
 * Selling abroad and collecting, tried as one piece (Inflect Business P31.H),
 * against the real database with row-level security live and the real route
 * handlers: a workspace whose organization holds ERP and nothing else, one
 * that holds nothing, one of another organization, and an organization whose
 * plan only reads. Beside them, an invoice in another currency followed from
 * the invoice to the receivable and the reminder about it.
 *
 * Every number, name and rate here is made up.
 */
import { PrismaClient } from '@prisma/client';
import { deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { callRoute } from '../helpers/erp-payment-master-fixture';
import { grantRestricted } from '../helpers/erp-bank-fixture';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { address, saftProfile } from '../helpers/erp-saft-files';
import { taxWorld, type TaxBook } from '../helpers/erp-tax-fixture';
import { randomUUID } from 'node:crypto';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { ERP_MANIFEST } from '@/lib/modules/erp/manifest';
import { readModuleJobAdmission } from '@/lib/server/module-grants.server';
import { getErpCollection, getErpCollectionItem } from '@/app-layer/usecases/erp/collection';
import { postErpSalesDocument } from '@/app-layer/usecases/erp/document-posting';
import { previewErpDueReminders } from '@/app-layer/usecases/erp/due-reminders';
import { listErpLateInterestRates, recordErpLateInterestRate } from '@/app-layer/usecases/erp/late-interest-rates';
import { listErpPayableReturns } from '@/app-layer/usecases/erp/nap-payment-offers';
import { saveErpSaftParty, saveErpSaftProfile } from '@/app-layer/usecases/erp/saft/profile';
import { writeErpSalesInvoice } from '@/app-layer/usecases/erp/sales-documents';
import { quickSearchErp } from '@/app-layer/usecases/erp/search';
import { recordModuleBillingEvent } from '@/app-layer/usecases/module-subscriptions';
import * as crmAccounts from '@/app/api/t/[tenantSlug]/crm/accounts/route';
import * as controls from '@/app/api/t/[tenantSlug]/controls/route';
import * as collection from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/collection/route';
import * as payable from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/payable-returns/route';
import * as reminders from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/due-reminders/route';
import * as rates from '@/app/api/t/[tenantSlug]/erp/late-interest-rates/route';
import * as item from '@/app/api/t/[tenantSlug]/erp/open-items/[openItemId]/collection/route';

let mockBillingMode: 'SAAS' | 'SELFHOSTED' = 'SELFHOSTED';
jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => mockBillingMode }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpsellrev', { explicitT1: true });
const t = taxWorld(prisma, w);

/** Ten days after the invoice below fell due. */
const NOW = new Date('2026-12-30T10:00:00Z');
const AS_OF = '2026-12-30';
const RATE = { fromDay: '2027-07-01', mainRate: '3.15', source: 'https://www.ecb.europa.eu/stats/policy_and_exchange_rates/' };
let book: TaxBook;
let customerId = '';
let receivable = '';
const keys: Record<string, string> = {};

interface Answer { status: number; reason: string | null; json: Record<string, unknown> | null }
async function ask(handler: unknown, method: string, tenant: string, url: string, body?: unknown): Promise<Answer> {
    const { status, json } = await callRoute(handler, method, tenant, url, { bookId: book.bookId, openItemId: receivable }, { key: keys[tenant], body });
    return { status, json, reason: (json?.error as { details?: { reason?: string } } | undefined)?.details?.reason ?? null };
}
/** Every route this phase added or changed: the reads, then the writes. */
const reads = (): [string, unknown, string][] => [
    ['receivables', collection.GET, `erp/books/${book.bookId}/collection`],
    ['one receivable', item.GET, `erp/open-items/${receivable}/collection`],
    ['reminders to read', reminders.GET, `erp/books/${book.bookId}/due-reminders`],
    ['interest rates', rates.GET, 'erp/late-interest-rates'],
];
const writes = (): [string, unknown, string, unknown][] => [
    ['send reminders', reminders.POST, `erp/books/${book.bookId}/due-reminders`, { asOfDay: '2027-01-01', reminders: [] }],
    ['record a rate', rates.POST, 'erp/late-interest-rates', RATE],
];
async function sweep(tenant: string) {
    const out: Record<string, string> = {};
    for (const [name, handler, url] of reads()) {
        const a = await ask(handler, 'GET', tenant, url);
        out[name] = [a.status, a.reason].filter(Boolean).join(' ');
    }
    for (const [name, handler, url, body] of writes()) {
        const a = await ask(handler, 'POST', tenant, url, body);
        out[name] = [a.status, a.reason].filter(Boolean).join(' ');
    }
    const a = await ask(payable.GET, 'GET', tenant, `erp/books/${book.bookId}/payable-returns`);
    out['returns to pay'] = [a.status, a.reason].filter(Boolean).join(' ');
    return out;
}
const everywhere = (answer: string) => Object.fromEntries([...reads().map(([n]) => n), ...writes().map(([n]) => n), 'returns to pay'].map((n) => [n, answer]));

beforeAll(async () => {
    await w.setUp();
    book = await t.openTaxBook('SELL', '200000613', ['2026-12', '2027-01'], { reviewed: false });
    await t.approveRules(book, '2026-12');
    const clerk = await t.as('clerk');
    await saveErpSaftProfile(clerk, { bookId: book.bookId, expectedRevision: 0, profile: saftProfile() });
    customerId = await t.customer('Client Inc', 'US', null);
    await saveErpSaftParty(clerk, {
        bookId: book.bookId, partyKind: 'CUSTOMER', partyId: customerId, expectedRevision: 0,
        details: { address: { ...address(), country: 'US', region: null, city: 'City', street: 'Street' }, identifier: { kind: 'FROM_RECORD', value: null }, related: false },
    });
    const invoice = await writeErpSalesInvoice(clerk, {
        commandId: t.cmd(), bookId: book.bookId, customerId, paymentChannel: 'BANK_TRANSFER', taxPointDay: '2026-12-10', issueDay: '2026-12-12', dueDay: '2026-12-20',
        currency: 'USD', eurRate: '1.0834', eurRateDay: '2026-12-09', eurRateSource: 'TYPED',
        lines: [{ label: 'Разработка на софтуер', netMinor: 100_000, vatRateBp: 0, quantity: '10', unit: 'час', unitPrice: '100', ground: 'SERVICE_OUTSIDE_EU' }],
    });
    await postErpSalesDocument(clerk, invoice.id, { receivableAccount: '411', revenueAccount: '703', vatAccount: '4532', expectedVersion: invoice.version });
    receivable = (await prisma.erpOpenItem.findFirstOrThrow({ where: { tenantId: w.T1, bookId: book.bookId }, select: { id: true } })).id;
    for (const [tenant, person] of [[w.T1, w.user.owner], [w.T2, w.user.owner2], [w.T3, w.user.owner3]]) {
        const k = generateApiKey();
        keys[tenant] = k.plaintext;
        await prisma.tenantApiKey.create({ data: { tenantId: tenant, name: 'sell review', keyPrefix: k.keyPrefix, keyHash: k.keyHash, scopes: ['*'], createdById: person } });
    }
});

afterAll(async () => {
    const mine = { where: { tenantId: { in: w.tenants } } };
    await prisma.tenantApiKey.deleteMany(mine);
    await w.tearDown([
        (q) => prisma.erpLateInterestRate.deleteMany(q),
        (q) => prisma.erpDueReminder.deleteMany(q),
        (q) => prisma.erpSaftParty.deleteMany(q),
        (q) => prisma.erpSaftProfile.deleteMany(q),
        ...t.tables(),
    ]);
    await prisma.$disconnect();
});

describe('an invoice in dollars, followed to its reminder', () => {
    it('is owed in euro and still says what the customer was asked to pay', async () => {
        const one = await getErpCollectionItem(await t.as('reader'), receivable, { asOfDay: AS_OF }, NOW);
        // 1,000.00 USD at 1.0834 dollars for one euro.
        expect(one).toMatchObject({ original: { amount: '1000.00', currency: 'USD' } });
        const all = await getErpCollection(await t.as('reader'), book.bookId, { asOfDay: AS_OF }, NOW);
        expect(JSON.stringify(all)).toContain('923.02');

        const read = await previewErpDueReminders(await t.as('clerk'), book.bookId, { asOfDay: AS_OF }, NOW);
        expect(read.reminders).toHaveLength(1);
        const { text } = read.reminders[0];
        expect(text.bg.body).toMatch(/1\s000,00\sUSD/);
        expect(text.en.body).toMatch(/1,?000\.00|USD 1,000/);
        expect(text.bg.body).toContain('923,02');
        // Reading sends nothing.
        expect(await prisma.erpDueReminder.count({ where: { tenantId: w.T1 } })).toBe(0);
    });
});

describe('with CRM, GRC and Audit off', () => {
    it('every new ERP route reads, and nothing of the other modules answers', async () => {
        expect(await sweep(w.T1)).toEqual({
            receivables: '200', 'one receivable': '200', 'reminders to read': '200', 'interest rates': '200',
            'send reminders': '403 ERP_PERSON_REQUIRED', 'record a rate': '403 ERP_PERSON_REQUIRED', 'returns to pay': expect.stringMatching(/^403/),
        });
        expect((await ask(crmAccounts.GET, 'GET', w.T1, 'crm/accounts')).status).toBe(404);
        expect([403, 404]).toContain((await ask(controls.GET, 'GET', w.T1, 'controls')).status);
        expect(await prisma.erpLateInterestRate.count({ where: { tenantId: w.T1 } })).toBe(0);
    });

    it('a person with the payments key reads what is left to pay, and nobody else does', async () => {
        await grantRestricted(prisma, w.T1, w.user.owner, ['erp.treasury_view']);
        try {
            expect((await listErpPayableReturns(await t.as('owner'), book.bookId)).items).toEqual([]);
            expect(await reasonOf(listErpPayableReturns(await t.as('clerk'), book.bookId))).toMatch(/TREASURY/);
        } finally {
            await grantRestricted(prisma, w.T1, w.user.owner, []);
        }
    });
});

describe('where ERP is not held, or held by somebody else', () => {
    it('refuses every route and usecase, and runs no job', async () => {
        expect(await sweep(w.T3)).toEqual(everywhere('404 MODULE_NOT_GRANTED'));
        const owner3 = await w.ctxOf(w.T3, 'owner3');
        for (const p of [
            getErpCollection(owner3, book.bookId, {}), getErpCollectionItem(owner3, receivable), previewErpDueReminders(owner3, book.bookId, {}),
            listErpLateInterestRates(owner3), recordErpLateInterestRate(owner3, RATE), listErpPayableReturns(owner3, book.bookId), quickSearchErp(owner3, 'Client'),
        ]) expect(await reasonOf(p)).toMatch(/MODULE_NOT_GRANTED|MODULE_NOT_HELD/);
        expect(await readModuleJobAdmission('ERP', { tenantId: w.T3 })).toEqual({ admitted: false, reason: 'MODULE_NOT_HELD' });
        expect(await readModuleJobAdmission('ERP', { tenantId: w.T1 })).toMatchObject({ admitted: true });
    });

    it('adds no job, no search and no export to ERP', () => {
        expect(ERP_MANIFEST.jobs.filter((j) => /remind|interest|collect|mandate/.test(j))).toEqual([]);
        expect(ERP_MANIFEST.search).toEqual(['erp.search.quick']);
        expect(ERP_MANIFEST.apis.filter((a) => /(collection|payable-returns|late-interest).*(export|csv|download)/.test(a))).toEqual([]);
    });

    it('another organization finds none of it, and its rates are its own', async () => {
        const got = await sweep(w.T2);
        expect(got).toMatchObject({ receivables: '404', 'one receivable': '404', 'reminders to read': '404', 'interest rates': '200' });
        await recordErpLateInterestRate(await t.as('clerk'), RATE, new Date('2027-07-02T08:00:00Z'));
        expect(JSON.stringify(await listErpLateInterestRates(await w.ctxOf(w.T2, 'owner2')))).not.toContain(RATE.fromDay);
        expect(JSON.stringify(await listErpLateInterestRates(await t.as('reader')))).toContain(RATE.fromDay);
    });
});

describe('a plan that only reads', () => {
    it('still shows what is owed, and records and sends nothing', async () => {
        const { organization } = await prisma.tenant.findUniqueOrThrow({ where: { id: w.T1 }, select: { organization: { select: { id: true, slug: true } } } });
        const { id: organizationId, slug: organizationSlug } = organization!;
        let minute = 0;
        const bill = (kind: 'ACTIVATED' | 'SUSPENDED', more: { seats?: number | null } = {}) => recordModuleBillingEvent({
            organizationSlug, provider: 'SANDBOX', providerEventId: `evt-${randomUUID()}`, offer: 'ERP', kind, occurredAt: new Date(Date.now() - 3_600_000 + (minute += 1) * 60_000), ...more,
        });
        mockBillingMode = 'SAAS';
        try {
            expect((await bill('ACTIVATED', { seats: null })).outcome).toBe('APPLIED');
            expect((await bill('SUSPENDED')).outcome).toBe('APPLIED');
            const before = await prisma.erpLateInterestRate.count({ where: { tenantId: w.T1 } });
            expect(await sweep(w.T1)).toMatchObject({
                receivables: '200', 'one receivable': '200', 'reminders to read': '200', 'interest rates': '200',
                'send reminders': '403 MODULE_READ_ONLY', 'record a rate': '403 MODULE_READ_ONLY',
            });
            expect(await prisma.erpLateInterestRate.count({ where: { tenantId: w.T1 } })).toBe(before);
            expect(await readModuleJobAdmission('ERP', { tenantId: w.T1 })).toEqual({ admitted: false, reason: 'MODULE_READ_ONLY' });
        } finally {
            mockBillingMode = 'SELFHOSTED';
            await prisma.organizationModuleSeat.deleteMany({ where: { organizationId } });
            await prisma.moduleBillingEvent.deleteMany({ where: { organizationId } });
            await prisma.organizationModuleSubscription.deleteMany({ where: { organizationId } });
            await deleteOrgAuditRowsForOrganizations(prisma, [organizationId]);
        }
    });
});
