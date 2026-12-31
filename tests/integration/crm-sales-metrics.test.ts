/**
 * P11.1 — CRM'S SALES METRIC DICTIONARY (Inflect Business), against the real
 * database with row-level security live.
 *
 * The release gate this part carries: THE FIXTURE DRILLS INTO €9,450 OPEN AND
 * €20,500 WON ON THE BOARD, and THE SEPARATE €4,800 CASE CONTRIBUTES NO CASH
 * BY ACCEPTANCE ALONE. Around it: each headline's drill-down lists exactly the
 * records it counts, and the export writes the same rows; a private record is
 * in nobody's figures but its owner's; outstanding invoices read UNAVAILABLE
 * until the books are read and settled money appears only from a reading;
 * a reopened deal leaves the win rate and is reported; an idle deal and an
 * overdue task are counted; a workspace without CRM is refused. The
 * organization holding CRM holds nothing else (EXPLICIT, CRM only), so ERP,
 * GRC and Audit are off.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { previewAndCommitHandoff } from '../helpers/crm-invoice-handoff';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import type { CrmMetricMoneyTotal } from '@/lib/crm/sales-metrics';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal, getCrmDeal } from '@/app-layer/usecases/crm/deals';
import { moveCrmDeal } from '@/app-layer/usecases/crm/deal-moves';
import { createCrmPipeline, listCrmPipelines, type CrmPipelineView } from '@/app-layer/usecases/crm/pipelines';
import { createCrmProduct } from '@/app-layer/usecases/crm/products';
import { getCrmQuoteSettings, updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import { createCrmQuote } from '@/app-layer/usecases/crm/quotes';
import { decideCrmQuoteRevision } from '@/app-layer/usecases/crm/quote-decisions';
import { getCrmInvoiceIntent, offerCrmInvoiceIntents } from '@/app-layer/usecases/crm/invoice-intents';
import { recordCrmInvoiceReference } from '@/app-layer/usecases/crm/invoice-links';
import { recordCrmInvoiceBalanceCheck } from '@/app-layer/usecases/crm/invoice-status';
import { createCrmTask } from '@/app-layer/usecases/crm/tasks';
import {
    exportCrmSalesMetricRecords,
    getCrmSalesMetrics,
    listCrmSalesMetricRecords,
    type CrmMetricDealRecord,
} from '@/app-layer/usecases/crm/sales-metrics';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `csm-a-${SUITE}`;
const ORG_C = `csm-c-${SUITE}`;
/** The small company: CRM alone (EXPLICIT policy, CRM granted, nothing else). */
const T1 = `csm-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T3 = `csm-t3-${SUITE}`;
const TENANTS = [T1, T3];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'manager' | 'seller' | 'seller2' | 'reader' | 'owner3', string> = {
    owner: '',
    manager: '',
    seller: '',
    seller2: '',
    reader: '',
    owner3: '',
};

async function ctxOf(tenantId: string, userId: string): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, userId);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId,
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: t.appPermissions,
        heldModules: t.heldModules,
    });
}

const command = () => randomUUID();
const eur = (totals: readonly CrmMetricMoneyTotal[]): string => totals.find((t) => t.currency === 'EUR')?.sum ?? '0.00';
const sumMinor = (items: readonly { amountMinor: number }[]) => String(items.reduce((n, d) => n + d.amountMinor, 0));

function stageNamed(pipeline: CrmPipelineView, name: string) {
    const stage = pipeline.stages.find((s) => s.name === name);
    if (!stage) throw new Error(`no stage ${name}`);
    return stage;
}

const fixture = {
    /** The five deals of the small company, by title. */
    deals: {} as Record<string, string>,
    pipeline: null as unknown as CrmPipelineView,
    /** The €4,800 case: a second pipeline's deal and its accepted revision. */
    fitOutDealId: '',
    fitOutRevisionId: '',
    /** The second seller's deal at a PRIVATE account. */
    privateDealId: '',
};

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    orgId[ORG_A] = (await prisma.organization.create({ data: { name: ORG_A, slug: ORG_A, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_C] = (await prisma.organization.create({ data: { name: ORG_C, slug: ORG_C } })).id;
    await prisma.organizationModuleGrant.create({ data: { organizationId: orgId[ORG_A], module: 'CRM' } });
    await prisma.tenant.create({ data: { id: T1, name: T1, slug: T1, organizationId: orgId[ORG_A] } });
    await prisma.tenant.create({ data: { id: T3, name: T3, slug: T3, organizationId: orgId[ORG_C] } });
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `csm-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CSM ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.manager, role: Role.ADMIN },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T1, userId: user.seller2, role: Role.EDITOR },
            { tenantId: T1, userId: user.reader, role: Role.READER },
            { tenantId: T3, userId: user.owner3, role: Role.OWNER },
        ],
    });

    // The small company: five deals worth €29,950, all the seller's, two won.
    const seller = await ctxOf(T1, user.seller);
    const accounts: Record<string, string> = {};
    for (const name of ['Albatross Holdings', 'Brightwater Supply', 'Cedar Partners']) {
        accounts[name] = (await createCrmAccount(seller, { name })).id;
    }
    fixture.pipeline = (await listCrmPipelines(seller))[0];
    const seed: Array<[string, string, string, string]> = [
        ['Albatross renewal', 'Albatross Holdings', '1250', 'New'],
        ['Brightwater fit-out', 'Brightwater Supply', '4800.00', 'Quote'],
        ['Cedar support', 'Cedar Partners', '3400', 'Negotiation'],
        ['Albatross licences', 'Albatross Holdings', '12000', 'Negotiation'],
        ['Brightwater rollout', 'Brightwater Supply', '8500', 'Quote'],
    ];
    for (const [title, account, amount, stage] of seed) {
        const { deal } = await createCrmDeal(seller, {
            accountId: accounts[account],
            title,
            amount,
            stageId: stageNamed(fixture.pipeline, stage).id,
        });
        fixture.deals[title] = deal.id;
    }
    const won = stageNamed(fixture.pipeline, 'Won');
    for (const title of ['Albatross licences', 'Brightwater rollout']) {
        const { deal } = await getCrmDeal(seller, fixture.deals[title]);
        await moveCrmDeal(seller, deal.id, { toStageId: won.id, expectedVersion: deal.version, commandId: command() });
    }

    // A deal at the second seller's PRIVATE account, in the same pipeline.
    const seller2 = await ctxOf(T1, user.seller2);
    const hidden = await createCrmAccount(seller2, { name: 'Hidden Holdings', visibility: 'PRIVATE' });
    fixture.privateDealId = (await createCrmDeal(seller2, { accountId: hidden.id, title: 'Hidden deal', amount: '700' })).deal.id;

    // The separate €4,800 case: a quote accepted on a deal in a second
    // pipeline, so the board of the first pipeline is untouched.
    const manager = await ctxOf(T1, user.manager);
    const settings = await getCrmQuoteSettings(manager);
    await updateCrmQuoteSettings(manager, {
        expectedVersion: settings.version,
        seller: { legalName: 'Синтетичен Продавач ЕООД', address: 'ул. Примерна 1, София', vatNumber: 'BG000000000' },
    });
    const productId = (await createCrmProduct(manager, {
        productName: 'Пакет обзавеждане',
        unitLabel: 'бр.',
        unitPrice: '2000',
        taxRatePercent: '20',
    })).id;
    const fitOuts = await createCrmPipeline(manager, { name: 'Fit-outs' });
    const fitting = await createCrmAccount(seller, { name: 'Fitting Trade Ltd' });
    fixture.fitOutDealId = (await createCrmDeal(seller, {
        accountId: fitting.id,
        title: 'Showroom fit-out',
        amount: '4800',
        pipelineId: fitOuts.id,
    })).deal.id;
    const { detail } = await createCrmQuote(seller, { dealId: fixture.fitOutDealId, lines: [{ productId, quantity: '2' }] });
    const revisionId = detail.current.id;
    const hash = detail.current.contentHash;
    for (const action of ['SUBMIT', 'PRESENT', 'ACCEPT'] as const) {
        await decideCrmQuoteRevision(seller, revisionId, {
            action,
            expectedHash: hash,
            commandId: command(),
            ...(action === 'ACCEPT'
                ? {
                      acceptance: {
                          method: 'SIGNED_DOCUMENT' as const,
                          customerAcceptedAt: new Date().toISOString(),
                          signatoryName: 'Maria Customerova',
                          reference: 'PO-2026-0042',
                      },
                  }
                : {}),
        });
    }
    fixture.fitOutRevisionId = revisionId;
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.taskReminder.deleteMany(inTenants);
    await prisma.taskLink.deleteMany(inTenants);
    await prisma.task.deleteMany(inTenants);
    await prisma.taskKeySequence.deleteMany(inTenants);
    await prisma.crmInvoiceIntentEvent.deleteMany(inTenants);
    await prisma.crmInvoiceBalanceObservation.deleteMany(inTenants);
    await prisma.crmInvoiceStatusFact.deleteMany(inTenants);
    await prisma.crmInvoiceLink.deleteMany(inTenants);
    await prisma.crmInvoiceHandoffRow.deleteMany(inTenants);
    await prisma.crmInvoiceHandoffBatch.deleteMany(inTenants);
    await prisma.crmInvoiceIntent.deleteMany(inTenants);
    await prisma.crmQuotePresentation.deleteMany(inTenants);
    await prisma.crmQuoteDocumentLink.deleteMany(inTenants);
    await prisma.crmQuoteDocument.deleteMany(inTenants);
    await prisma.fileRecord.deleteMany(inTenants);
    await prisma.crmQuoteDecision.deleteMany(inTenants);
    await prisma.crmQuoteLine.deleteMany(inTenants);
    await prisma.crmQuoteRevision.deleteMany(inTenants);
    await prisma.crmQuote.deleteMany(inTenants);
    await prisma.crmProduct.deleteMany(inTenants);
    await prisma.crmQuoteSettings.deleteMany(inTenants);
    await prisma.crmStageChange.deleteMany(inTenants);
    await prisma.crmDeal.deleteMany(inTenants);
    await prisma.crmStage.deleteMany(inTenants);
    await prisma.crmPipeline.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmAccount.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = Object.values(user);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('the gate', () => {
    it('drills into €9,450 open and €20,500 won, each drill-down summing to its headline', async () => {
        const seller = await ctxOf(T1, user.seller);
        const report = await getCrmSalesMetrics(seller);
        expect(report.dictionaryVersion).toBe(2);
        expect(report.filters).toMatchObject({ pipelineId: fixture.pipeline.id, pipelineNamed: false, ownerUserId: null, currency: null });

        const open = report.metrics.open_value;
        expect(open).toMatchObject({ state: 'AVAILABLE', count: 3 });
        expect(open.totals).toStrictEqual([{ currency: 'EUR', count: 3, sumMinor: '945000', sum: '9450.00' }]);
        const openRecords = await listCrmSalesMetricRecords(seller, 'open_value', {});
        expect(openRecords.kind).toBe('DEALS');
        const openItems = openRecords.items as CrmMetricDealRecord[];
        expect(openItems.map((d) => d.title).sort()).toStrictEqual(['Albatross renewal', 'Brightwater fit-out', 'Cedar support']);
        expect(sumMinor(openItems)).toBe(open.totals[0].sumMinor);

        const winRate = report.metrics.closed_win_rate;
        expect(winRate).toMatchObject({ state: 'AVAILABLE', closed: 2, won: 2, lost: 0, rateBp: 10_000, reopened: 0, corrections: 0 });
        expect(eur(winRate.wonTotals)).toBe('20500.00');
        expect(winRate.lostTotals).toStrictEqual([]);
        expect(winRate.byCurrency).toStrictEqual([{ currency: 'EUR', won: 2, lost: 0, rateBp: 10_000, wonSumMinor: '2050000', wonSum: '20500.00' }]);
        const closed = (await listCrmSalesMetricRecords(seller, 'closed_win_rate', {})).items as CrmMetricDealRecord[];
        expect(closed.map((d) => d.title).sort()).toStrictEqual(['Albatross licences', 'Brightwater rollout']);
        expect(sumMinor(closed)).toBe(winRate.wonTotals[0].sumMinor);
    });

    it('counts the separate €4,800 acceptance as accepted value and as no cash, until the books say otherwise', async () => {
        const seller = await ctxOf(T1, user.seller);
        const report = await getCrmSalesMetrics(seller);
        // The second pipeline's deal is in no figure of the first pipeline.
        expect(eur(report.metrics.open_value.totals)).toBe('9450.00');
        const accepted = report.metrics.accepted_value;
        expect(accepted).toMatchObject({ state: 'AVAILABLE', count: 1, late: 0 });
        expect(accepted.totals).toStrictEqual([{ currency: 'EUR', count: 1, sumMinor: '480000', sum: '4800.00' }]);
        const acceptances = await listCrmSalesMetricRecords(seller, 'accepted_value', {});
        expect(acceptances.kind).toBe('ACCEPTANCES');
        expect(acceptances.items).toHaveLength(1);
        expect(acceptances.items[0]).toMatchObject({ revisionId: fixture.fitOutRevisionId, grossMinor: 480_000, late: false });

        // Accepted is not issued, and issued is not paid: no cash anywhere.
        const outstanding = report.metrics.outstanding_invoices;
        expect(outstanding).toMatchObject({ state: 'AVAILABLE', issued: 0, paid: 0, voided: 0 });
        // What is owed and received is finance's to read: nothing issued is still no amount, never an empty total.
        expect(outstanding).toMatchObject({ amounts: 'FINANCE_ONLY', outstanding: null, settled: null });

        // Naming the first pipeline narrows accepted value to it: nothing.
        const firstOnly = await getCrmSalesMetrics(seller, { pipelineId: fixture.pipeline.id });
        expect(firstOnly.metrics.accepted_value).toMatchObject({ count: 0, totals: [] });
    });

    it('reads an issued invoice as unavailable until a reading, and settled money only from one', async () => {
        const finance = await ctxOf(T1, user.manager);
        const { rows } = await offerCrmInvoiceIntents(finance, { revisionIds: [fixture.fitOutRevisionId] });
        const intentId = rows[0].intent!.id;
        await previewAndCommitHandoff(finance, { intentIds: [intentId], commandId: command() });
        const handed = (await getCrmInvoiceIntent(finance, intentId)).intent;
        await recordCrmInvoiceReference(finance, intentId, {
            externalIssuer: 'Manual books',
            externalReference: `INV-${SUITE}`,
            sourceTimestamp: new Date(Date.now() - 60_000).toISOString(),
            expectedVersion: handed.version,
            commandId: command(),
        });

        let o = (await getCrmSalesMetrics(finance)).metrics.outstanding_invoices;
        expect(o).toMatchObject({ state: 'UNAVAILABLE', reason: 'BALANCE_NOT_OBSERVED', issued: 1 });
        expect(o.notObserved).toStrictEqual({ count: 1, gross: [{ currency: 'EUR', count: 1, sumMinor: '480000', sum: '4800.00' }] });
        expect(o.outstanding).toStrictEqual([]);
        expect(o.settled).toStrictEqual([]);

        const when = new Date(Date.now() - 3_600_000).toISOString();
        await recordCrmInvoiceBalanceCheck(finance, intentId, { unpaid: '4800', sourceTimestamp: when, commandId: command() });
        o = (await getCrmSalesMetrics(finance)).metrics.outstanding_invoices;
        expect(o).toMatchObject({ state: 'AVAILABLE', issued: 1, paid: 0 });
        expect(o).toMatchObject({ amounts: 'SHOWN', unpaid: 1, partlyPaid: 0 });
        expect(eur(o.outstanding!)).toBe('4800.00');
        expect(o.settled).toStrictEqual([]);

        await recordCrmInvoiceBalanceCheck(finance, intentId, { unpaid: '1800', sourceTimestamp: new Date().toISOString(), commandId: command() });
        o = (await getCrmSalesMetrics(finance)).metrics.outstanding_invoices;
        expect(eur(o.outstanding!)).toBe('1800.00');
        expect(eur(o.settled!)).toBe('3000.00');
        const invoices = await listCrmSalesMetricRecords(finance, 'outstanding_invoices', {});
        expect(invoices.kind).toBe('INVOICES');
        expect(invoices.items).toStrictEqual([
            expect.objectContaining({ intentId, standing: 'OUTSTANDING', payment: 'PARTIAL', unpaidMinor: 180_000, settledMinor: 300_000, dealId: fixture.fitOutDealId }),
        ]);
        const financeCsv = (await exportCrmSalesMetricRecords(finance, 'outstanding_invoices', {}, { locale: 'en' })).csv;
        expect(financeCsv).toContain('unpaid');
        expect(financeCsv).toContain('1800.00');

        // The deal's seller reads that the same invoice is partly paid, and no amount of it, in every form of the figure.
        const seller = await ctxOf(T1, user.seller);
        const sellers = (await getCrmSalesMetrics(seller)).metrics;
        expect(sellers.outstanding_invoices).toMatchObject({
            state: 'AVAILABLE', issued: 1, amounts: 'FINANCE_ONLY', currencies: ['EUR'], outstanding: null, settled: null,
            unpaid: 0, partlyPaid: 1, paid: 0, voided: 0, notObserved: { count: 0, gross: null }, stale: { count: 0 },
        });
        const theirs = await listCrmSalesMetricRecords(seller, 'outstanding_invoices', {});
        expect(theirs).toMatchObject({
            kind: 'INVOICES',
            amounts: 'FINANCE_ONLY',
            items: [{ intentId, standing: 'OUTSTANDING', payment: 'PARTIAL', unpaidMinor: null, settledMinor: null, gross: '4800.00' }],
        });
        const { csv } = await exportCrmSalesMetricRecords(seller, 'outstanding_invoices', {}, { locale: 'en' });
        const csvLines = csv.replace(/^\uFEFF/, '').replace(/"/g, '').trim().split(/\r?\n/);
        expect(csvLines[0]).toBe('quote,revision_number,currency,gross,standing,payment,reading_as_of');
        expect(csvLines[1]).toContain('PARTIAL');
        const everything = [JSON.stringify(sellers.outstanding_invoices), JSON.stringify(theirs), csv].join('\n');
        expect(everything).not.toMatch(/1800\.00|3000\.00|180000|300000/);
        // Accepted value is still the acceptance, not the payment.
        expect(eur(sellers.accepted_value.totals)).toBe('4800.00');
    });
});

describe('who sees what', () => {
    it('leaves a private record out of everybody’s figures but its owner’s', async () => {
        for (const who of [user.seller, user.manager, user.owner, user.reader]) {
            const report = await getCrmSalesMetrics(await ctxOf(T1, who));
            expect(eur(report.metrics.open_value.totals)).toBe('9450.00');
        }
        const seller2 = await ctxOf(T1, user.seller2);
        const theirs = await getCrmSalesMetrics(seller2);
        expect(eur(theirs.metrics.open_value.totals)).toBe('10150.00');
        const mine = await getCrmSalesMetrics(seller2, { ownerUserId: 'me' });
        expect(mine.metrics.open_value.totals).toStrictEqual([{ currency: 'EUR', count: 1, sumMinor: '70000', sum: '700.00' }]);
        const records = (await listCrmSalesMetricRecords(seller2, 'open_value', { ownerUserId: 'me' })).items as CrmMetricDealRecord[];
        expect(records.map((d) => d.id)).toStrictEqual([fixture.privateDealId]);
    });

    it('refuses a workspace without CRM, and a filter that names nothing it reads', async () => {
        const owner3 = await ctxOf(T3, user.owner3);
        await expect(getCrmSalesMetrics(owner3)).rejects.toMatchObject({ status: 404 });
        await expect(listCrmSalesMetricRecords(owner3, 'open_value', {})).rejects.toMatchObject({ status: 404 });
        await expect(exportCrmSalesMetricRecords(owner3, 'open_value', {}, { locale: 'en' })).rejects.toMatchObject({ status: 404 });
        expect(await prisma.crmPipeline.count({ where: { tenantId: T3 } })).toBe(0);

        const seller = await ctxOf(T1, user.seller);
        await expect(listCrmSalesMetricRecords(seller, 'revenue', {})).rejects.toMatchObject({ status: 404 });
        await expect(getCrmSalesMetrics(seller, { from: '2026-02-30' })).rejects.toMatchObject({ status: 400 });
        await expect(getCrmSalesMetrics(seller, { from: '2026-05-06', to: '2026-05-05' })).rejects.toMatchObject({ status: 400 });
        await expect(getCrmSalesMetrics(seller, { from: '2025-01-01', to: '2026-01-02' })).rejects.toMatchObject({ status: 400 });
        await expect(getCrmSalesMetrics(seller, { days: 0 })).rejects.toMatchObject({
            status: 400,
            details: { reason: 'CRM_METRIC_PERIOD_DAYS_INVALID', field: 'days' },
        });
        await expect(getCrmSalesMetrics(seller, { timeZone: 'Mars/Olympus' })).rejects.toMatchObject({ status: 400 });
        await expect(getCrmSalesMetrics(seller, { currency: 'EURO' })).rejects.toMatchObject({ status: 400 });
        await expect(getCrmSalesMetrics(seller, { ownerUserId: 'unassigned' })).rejects.toMatchObject({ status: 400 });
    });
});

describe('the export', () => {
    it('writes the drill-down’s own rows, and records who exported which figure', async () => {
        const seller = await ctxOf(T1, user.seller);
        const out = await exportCrmSalesMetricRecords(seller, 'open_value', {}, { locale: 'en' });
        expect(out.rows).toBe(3);
        expect(out.filename).toBe('sales-open_value.csv');
        const lines = out.csv.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
        expect(lines).toHaveLength(4);
        for (const title of ['Albatross renewal', 'Brightwater fit-out', 'Cedar support']) {
            expect(lines.some((l) => l.includes(title))).toBe(true);
        }
        const audit = await prisma.auditLog.findFirst({
            where: { tenantId: T1, action: 'CRM_METRIC_RECORDS_EXPORTED', userId: user.seller },
            orderBy: { createdAt: 'desc' },
            select: { entity: true, detailsJson: true },
        });
        expect(audit).toMatchObject({ entity: 'CrmSalesMetric', detailsJson: { metric: 'open_value', rows: 3 } });

        const period = await exportCrmSalesMetricRecords(seller, 'closed_win_rate', { from: '2026-01-01', to: '2026-12-31' }, { locale: 'en' });
        expect(period.filename).toBe('sales-closed_win_rate-2026-01-01-2026-12-31.csv');
    });
});

describe('time in a stage, overdue work and reopening', () => {
    it('counts a deal idle after seven days in one stage, and a task past its deadline', async () => {
        const seller = await ctxOf(T1, user.seller);
        await prisma.crmDeal.update({
            where: { id: fixture.deals['Cedar support'] },
            data: { stageEnteredAt: new Date(Date.now() - 10 * 86_400_000) },
        });
        const age = (await getCrmSalesMetrics(seller)).metrics.stage_age;
        expect(age).toMatchObject({ state: 'AVAILABLE', count: 3, idle: 1 });
        const negotiation = age.stages.find((s) => s.name === 'Negotiation')!;
        expect(negotiation).toMatchObject({ count: 1, idle: 1, medianDays: 10, oldestDays: 10 });
        const byAge = (await listCrmSalesMetricRecords(seller, 'stage_age', {})).items as CrmMetricDealRecord[];
        expect(byAge[0]).toMatchObject({ id: fixture.deals['Cedar support'], stageAgeDays: 10 });

        const before = (await getCrmSalesMetrics(seller)).metrics.overdue_tasks;
        // Nothing open: a count of none, and no share of nothing.
        expect(before).toMatchObject({ overdue: 0, open: 0, shareBp: null });
        const account = (await getCrmDeal(seller, fixture.deals['Cedar support'])).deal.accountId;
        await createCrmTask(seller, { accountId: account, title: 'Call Cedar back', deadline: { kind: 'DATE', on: '2026-01-05', timeZone: 'Europe/Sofia' } });
        await createCrmTask(seller, { accountId: account, title: 'Send the plan', deadline: { kind: 'DATE', on: '2099-01-05', timeZone: 'Europe/Sofia' } });
        const after = (await getCrmSalesMetrics(seller)).metrics.overdue_tasks;
        expect(after).toMatchObject({ state: 'AVAILABLE', overdue: 1, open: 2, shareBp: 5000 });
        const tasks = await listCrmSalesMetricRecords(seller, 'overdue_tasks', {});
        expect(tasks.kind).toBe('TASKS');
        expect(tasks.items.map((t) => (t as { title: string }).title)).toStrictEqual(['Call Cedar back']);
    });

    it('takes a reopened deal out of the win rate until it closes again, and says it was reopened', async () => {
        const seller = await ctxOf(T1, user.seller);
        const { deal } = await getCrmDeal(seller, fixture.deals['Brightwater rollout']);
        await moveCrmDeal(seller, deal.id, {
            toStageId: stageNamed(fixture.pipeline, 'Negotiation').id,
            expectedVersion: deal.version,
            commandId: command(),
            moveNote: 'The customer asked for a new scope.',
        });
        const report = await getCrmSalesMetrics(seller);
        expect(report.metrics.closed_win_rate).toMatchObject({ closed: 1, won: 1, reopened: 1 });
        expect(eur(report.metrics.closed_win_rate.wonTotals)).toBe('12000.00');
        expect(eur(report.metrics.open_value.totals)).toBe('17950.00');
    });
});
