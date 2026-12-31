/**
 * The records behind the CRM, ERP and client-data pages the mobile audit opens.
 *
 * `prisma/seed.ts` makes no CRM or ERP workspace and no imported client data,
 * so a page about one such record had nothing to show and the audit reported it
 * as not captured. This makes four workspaces with the builders the integration
 * suites use, which go through the product's own usecases, and then gives them
 * the fixed addresses the audit and the workflow's module flags name.
 *
 * It runs once, against the audit's throwaway database, after the seed and
 * before the server starts. Every name, number and account in it is made up.
 *
 *   npx tsx --tsconfig scripts/mobile-audit/tsconfig.seed.json scripts/mobile-audit/business-seed.ts
 *
 * That tsconfig gives it the test environment module, which reads the module
 * flags the builders set as they run.
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { OrgRole, Role, type PrismaClient } from '@prisma/client';
import { expect } from '@playwright/test';
import { inventoryWorld } from '../../tests/helpers/inventory-world';
import { ledgerWorld } from '../../tests/helpers/erp-ledger-fixture';
import { closeWorld } from '../../tests/helpers/erp-close';
import { assetWorld, type AssetBook } from '../../tests/helpers/erp-assets-fixture';
import { filingWorld } from '../../tests/helpers/erp-filing-fixture';
import { statementsFixture } from '../../tests/helpers/erp-statements-fixture';
import { paymentBook } from '../../tests/helpers/erp-payment-fixture';
import { taxWorld } from '../../tests/helpers/erp-tax-fixture';
import { at, MET, sickNote } from '../../tests/helpers/erp-benefits-fixtures';
import { openFilingShop } from '../../tests/helpers/erp-declaration-review';
import { openCrmFinanceWorkspace } from '../../tests/helpers/crm-finance-workspace';
import { prismaTestClient } from '../../tests/helpers/db';
import { MakeAgeingRunSchema, MakeComparisonRunSchema, MakeCutoffTestSchema, MakeInventoryRunSchema, StartInventoryCountSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { makeAgeingRun } from '@/app-layer/usecases/audit-inventory-ageing';
import { makeComparisonRun } from '@/app-layer/usecases/audit-inventory-comparison';
import { makeCutoffTest } from '@/app-layer/usecases/audit-inventory-cutoff';
import { startInventoryCount } from '@/app-layer/usecases/audit-inventory-counts';
import { makeInventoryRun } from '@/app-layer/usecases/audit-inventory-runs';
import { prepareErpFilingPacket } from '@/app-layer/usecases/erp/filing/packets';
import { recordAbsence } from '@/app-layer/usecases/erp/hr/absences';
import { recordBenefitDocument } from '@/app-layer/usecases/erp/hr/benefits/documents';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmBookingSchedule, listCrmBookingSlots } from '@/app-layer/usecases/crm/booking-schedules';
import { holdCrmBooking } from '@/app-layer/usecases/crm/bookings';
import { syncCrmCalendar } from '@/app-layer/usecases/crm/calendar-sync';
import { createCrmChannelConnection, updateCrmChannelConnection } from '@/app-layer/usecases/crm/channel-connections';
import { stageCrmImport } from '@/app-layer/usecases/crm/imports';
import { createCrmLead } from '@/app-layer/usecases/crm/leads';
import { createCrmCampaign } from '@/app-layer/usecases/crm/marketing-campaigns';
import { createCrmMarketingList } from '@/app-layer/usecases/crm/marketing-lists';
import { createCrmPerson } from '@/app-layer/usecases/crm/people';
import { hashForLookup } from '@/lib/security/encryption';
import { hashPassword } from '@/lib/auth/passwords';
import { BUSINESS_BOOKING_TOKEN_FILE, BUSINESS_SLUGS } from './business';
import { BUSINESS_OWNER_USER } from './users';

const RESTRICTED_KEYS = ['erp.payroll_view', 'erp.medical_view', 'erp.bank_view', 'erp.treasury_view'];

/** Give a workspace and its organization the fixed address the audit opens, and the audit's own owner. */
async function settle(prisma: PrismaClient, tenantId: string, slug: string, ownerUserId: string, restrictedAccess: string[]): Promise<void> {
    const { organizationId } = await prisma.tenant.update({ where: { id: tenantId }, data: { slug, name: slug } });
    await prisma.organization.update({ where: { id: organizationId as string }, data: { slug, name: slug } });
    await prisma.tenantMembership.create({ data: { tenantId, userId: ownerUserId, role: Role.OWNER, restrictedAccess, acceptedAt: new Date() } });
    await prisma.orgMembership.create({ data: { organizationId: organizationId as string, userId: ownerUserId, role: OrgRole.ORG_OWNER } });
}

/** CRM: a customer with a deal and an accepted quote, a lead, a person, an import, marketing and a held booking. */
async function seedSales(prisma: PrismaClient): Promise<{ tenantId: string; bookingToken: string }> {
    const w = await openCrmFinanceWorkspace(prisma, 'mobile-sales');
    await w.queued();
    const owner = await w.financeCtx();
    const seller = await w.sellerCtx();
    await createCrmAccount(seller, { name: 'Морски Бриз ООД', identifiers: [{ kind: 'COMPANY_NUMBER', jurisdiction: 'BG', value: '201234567' }] });
    await createCrmLead(seller, { companyName: 'Orchid Analytics', personName: 'Olive Example', email: 'olive@buyer.example.test' });
    const person = await createCrmPerson(seller, { fullName: 'Мария Примерова', email: 'maria@buyer.example.test', accountId: w.accountId, role: 'Отговорник доставки' });
    await stageCrmImport(owner, {
        importKey: `mobile-${randomUUID()}`, kind: 'ACCOUNTS', sourceCode: 'legacy-crm',
        bytes: Buffer.from('фирма,company_number\nBrightwater Supply Ltd,202345678\nZephyr Freight,205678901\n', 'utf8'),
    });
    const list = await createCrmMarketingList(owner, { label: 'Offers by e-mail', purposeKey: 'offers', defaultLanguage: 'en' });
    await createCrmCampaign(owner, { label: 'Autumn offers', listId: list.id });

    const calendar = await createCrmChannelConnection(owner, { kind: 'CALENDAR', provider: 'SYNTHETIC', connectionLabel: 'Sales calendar', channelAddress: 'sales@sales.example.test' });
    const { version } = await prisma.crmChannelConnection.findUniqueOrThrow({ where: { id: calendar.id } });
    await updateCrmChannelConnection(owner, calendar.id, { expectedVersion: version, assigneeUserIds: [w.user.seller] });
    await syncCrmCalendar(owner, calendar.id);
    const schedule = await createCrmBookingSchedule(owner, {
        scheduleLabel: 'First meeting', hostUserId: w.user.seller, connectionId: calendar.id, timeZone: 'Europe/Sofia',
        // Held for as long as CRM allows: the audit opens the customer's link hours after this runs.
        durationMinutes: 60, slotStepMinutes: 30, horizonDays: 30, holdMinutes: 1440,
        weeklyHours: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, startMinute: 0, endMinute: 1440 })),
    });
    const fromDate = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    const { slots } = await listCrmBookingSlots(seller, schedule.id, { fromDate, days: 1 });
    const held = await holdCrmBooking(seller, { scheduleId: schedule.id, personId: person.id, startsAt: slots[0].startsAt, commandId: randomUUID() });
    return { tenantId: w.tenantId, bookingToken: held.confirmLink!.token };
}

/** ERP's books: assets, a closed month, a tax package, a filing packet, statements, a bank account and a payment. */
async function seedBooks(prisma: PrismaClient): Promise<string> {
    const w = ledgerWorld(prisma, 'mobile-books');
    const closes = closeWorld(prisma, w);
    const assets = assetWorld(prisma, w);
    const filings = filingWorld(prisma, w, assets.t);
    const statements = statementsFixture(prisma, w);
    await w.setUp();

    const year = await statements.companyYear();
    await statements.closeYear(year);
    await statements.profile(year);
    await statements.approved(year);

    const company = await closes.company(['2025-12']);
    await company.closeMonth('2025-12');
    await filings.approveScope(company.bookId, 'CIT_ANNUAL_RETURN');
    await prepareErpFilingPacket(company.clerk, { bookId: company.bookId, service: 'CIT_ANNUAL_RETURN', periodLabel: '2025', commandId: randomUUID() });

    const tax: AssetBook = await assets.openAssetBook('TAX', '200000501', ['2026-01', '2026-02']);
    await assets.owned(tax, '2026-01-10', 120_000);
    await taxWorld(prisma, w).generate(tax, 'VAT_RETURN', '2026-01');

    const payments = await paymentBook(prisma, w);
    const payee = await payments.payee('Mobile Supplier EOOD');
    await payments.approved([payments.line(await payments.payable('BILL-1', '120.00'), payee, '120.00')]);
    return w.T1;
}

/** ERP's people: employments, a posted pay run, a prepared declaration (nothing is filed) and a sick note. */
async function seedPeople(prisma: PrismaClient): Promise<string> {
    const shop = await openFilingShop(prisma, 'mobile-people', ['Ana Example', 'Boris Example', 'Vera Example', 'Georgi Example']);
    const { clerk, tenantId } = shop.w;
    await shop.prepare();

    const [, boris] = shop.people;
    const on = at('2026-08-04');
    const absence = await recordAbsence(clerk, { employmentId: boris.id, absenceKind: 'SICKNESS', startsOn: '2026-08-03', endsOn: '2026-08-07', commandId: randomUUID() }, on);
    const details = sickNote({ number: 'E20269000311', issuedOn: '2026-08-03', leaveFrom: '2026-08-03', leaveTo: '2026-08-07', logNumber: 'IN-1' });
    await recordBenefitDocument(clerk, { employmentId: boris.id, presentedOn: '2026-08-04', service: { ...MET, evidenceReference: 'BOOK-1' }, commandId: randomUUID(), details, absenceId: absence.id }, on);
    return tenantId;
}

/** An audit firm's client: imported stock, movements and prices, with a test count, a valuation, an ageing, a comparison and a cut-off test of them. */
async function seedStock(prisma: PrismaClient): Promise<string> {
    // The builder checks its own work with Jest's global.
    Object.assign(globalThis, { expect });
    const { A, at, ctxOf, dataset, make, stockList } = inventoryWorld(prisma);
    await make();
    const auditId = at[A].audit;
    const items = [
        { itemCode: 'K-20', itemName: 'Enamelled kettle, 2 litres', productGroup: 'Kitchen', unit: 'бр', warehouse: 'Main', quantity: '40', unitCost: '19.37' },
        { itemCode: 'K-3', itemName: 'Тиган с дебело дъно', productGroup: 'Kitchen', unit: 'бр', warehouse: 'Main', quantity: '120', unitCost: '12.5' },
        { itemCode: 'G-7', itemName: 'Garden hose', productGroup: 'Garden', unit: 'm', warehouse: 'Yard', quantity: '900', unitCost: '1.2' },
    ];
    const stock = await stockList(items, { label: 'Наличности 2025' });
    const prices = await dataset('PRICE_LIST', [{ itemCode: 'K-20', unitPrice: '16', unit: 'бр' }, { itemCode: 'K-3', unitPrice: '21', unit: 'бр' }], { vatIncluded: true, label: 'Цени 2025' });
    const moves = await dataset('STOCK_MOVEMENTS', [
        { itemCode: 'K-20', onDate: '2025-12-01', flow: 'OUT', quantity: '-30' },
        { itemCode: 'K-3', onDate: '2025-05-04', flow: 'OUT', quantity: '-1' },
        { itemCode: 'G-7', onDate: '2024-10-02', flow: 'OUT', quantity: '-5' },
    ], { label: 'Движения 2025', from: '2024-01-01' });
    const count = await startInventoryCount(ctxOf(), StartInventoryCountSchema.parse({
        auditId, label: 'Year end', countedOn: '2025-12-31', countMoment: 'END_OF_DAY', commandKey: randomUUID(),
        draw: { method: 'VALUE', datasetId: stock, tolerable: '100', certainty: 95 },
    }));
    await makeInventoryRun(ctxOf(), MakeInventoryRunSchema.parse({
        auditId, procedure: 'VALUATION', datasetId: stock, groups: null, purchases: null, smallest: { amount: '1', percent: '0' }, commandKey: randomUUID(),
        selling: { from: 'PRICE_LIST', datasetId: prices, sellingCost: '5', completionCost: '0', vatRate: '20', discount: '0', later: { days: 90, used: true } },
    }));
    await makeAgeingRun(ctxOf(), MakeAgeingRunSchema.parse({
        auditId, procedure: 'AGEING', datasetId: stock, groups: null, slowDays: 180, obsoleteDays: 365, yearsLimit: '2', commandKey: randomUUID(),
        source: { from: 'MOVEMENTS', datasetIds: [moves], basis: 'LAST_ISSUE', leftOut: [] },
    }));
    // Counted on the list's day, so no movement is needed to bring it there.
    await makeComparisonRun(ctxOf(), MakeComparisonRunSchema.parse({ auditId, procedure: 'COUNT_COMPARISON', countId: count.id, datasetId: stock, movements: [], leftOut: [], commandKey: randomUUID() }));
    // The documents either side of the year end, with their numbers.
    const documents = await dataset('STOCK_MOVEMENTS', [
        { itemCode: 'K-20', onDate: '2025-12-30', flow: 'IN', quantity: '10', unitCost: '19.37', docNo: 'ПР-1001' },
        { itemCode: 'K-3', onDate: '2026-01-02', flow: 'IN', quantity: '4', unitCost: '12.5', docNo: 'ПР-1002' },
        { itemCode: 'G-7', onDate: '2025-12-31', flow: 'OUT', quantity: '-50', unitCost: '1.2', docNo: 'РК-2001' },
    ], { label: 'Движения декември–януари', from: '2025-12-01', day: '2026-01-31' });
    await makeCutoffTest(ctxOf(), MakeCutoffTestSchema.parse({ auditId, datasetId: documents, periodEndOn: '2025-12-31', commandKey: randomUUID() }));
    return A;
}

async function main(): Promise<void> {
    const prisma = prismaTestClient();
    const { email, password } = BUSINESS_OWNER_USER;
    const owner = await prisma.user.create({
        data: { email, emailHash: hashForLookup(email), passwordHash: await hashPassword(password), name: 'Bora Business', emailVerified: new Date() },
    });
    const sales = await seedSales(prisma);
    await settle(prisma, sales.tenantId, BUSINESS_SLUGS.sales, owner.id, []);
    const books = await seedBooks(prisma);
    await settle(prisma, books, BUSINESS_SLUGS.books, owner.id, RESTRICTED_KEYS);
    const people = await seedPeople(prisma);
    await settle(prisma, people, BUSINESS_SLUGS.people, owner.id, RESTRICTED_KEYS);
    await settle(prisma, await seedStock(prisma), BUSINESS_SLUGS.stock, owner.id, []);
    mkdirSync(dirname(BUSINESS_BOOKING_TOKEN_FILE), { recursive: true });
    writeFileSync(BUSINESS_BOOKING_TOKEN_FILE, sales.bookingToken, { mode: 0o600 });
    await prisma.$disconnect();
}

main().then(
    () => process.exit(0),
    (err) => {
        console.error(err);
        process.exit(1);
    },
);
