/**
 * One workspace holding CRM with finance entries in it, for the suites that
 * rehearse or shadow a release: a seller, a finance reviewer, an account, a
 * deal, products and the synthetic company's book, each entry made through the
 * product's own usecases. Fictional data only.
 *
 * The suite mocks the accounting seam itself (`jest.mock` is per file):
 *   jest.mock('@/lib/crm/accounting/resolve', () => jest.requireActual('../helpers/crm-finance-workspace').fixtureAccounting());
 */
import { randomUUID } from 'crypto';
import { Role, type PrismaClient } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import type { FixtureFaults } from '@/lib/crm/accounting/fixture';
import type { CrmInvoiceIntentView } from '@/app-layer/usecases/crm/invoice-intents';
import { crmInvoiceIssuedDigest, CRM_INVOICE_ISSUED_CONTRACT, type CrmInvoiceIssued } from '@/lib/modules/crm/contract/invoice-issued';
import { hashForLookup } from '@/lib/security/encryption';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from './audit-cleanup';
import { makeRequestContext } from './make-context';

/** The synthetic company's faults for the next request. */
export const accountingFaults: { current: FixtureFaults } = { current: {} };

/** The accounting seam over the synthetic company alone; a real provider stays unreachable. */
export function fixtureAccounting() {
    const { nulaAdapter, unreachableTransport } = jest.requireActual('@/lib/crm/accounting/nula');
    const { fixtureTransport } = jest.requireActual('@/lib/crm/accounting/fixture');
    return {
        accountingAdapterFor: (connection: { id: string; provider: string }, options: { book?: unknown } = {}) =>
            nulaAdapter(
                connection.provider === 'FIXTURE'
                    ? fixtureTransport(connection.id, { book: options.book, faults: accountingFaults.current })
                    : unreachableTransport,
            ),
    };
}

export const command = () => `cmd-${randomUUID()}`;
export const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

/** A person's context, read as a request reads it. */
export async function personContext(tenantId: string, userId: string): Promise<RequestContext> {
    const { resolveTenantContext } = await import('@/lib/tenant-context');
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

export interface AcceptedQuote {
    quoteId: string;
    revisionId: string;
}

let erpDocuments = 0;
/** What ERP tells CRM about an invoice it issued for the entry, as `crm-invoice-issued/1` carries it. */
export function erpAnswer(
    entry: Pick<CrmInvoiceIntentView, 'id' | 'currency' | 'grossMinor'> & { tenantId: string },
    over: Partial<Pick<CrmInvoiceIssued, 'documentId' | 'documentNumber' | 'grossMinor' | 'voidedAt'>> = {},
): CrmInvoiceIssued {
    const { voidedAt = null, ...told } = over;
    const content = {
        contractVersion: CRM_INVOICE_ISSUED_CONTRACT, tenantId: entry.tenantId, requestRef: entry.id, requestRevision: 1,
        documentId: `erp-doc-${randomUUID()}`, bookId: 'erp-book', documentNumber: String(++erpDocuments).padStart(10, '0'), issueDay: '2026-02-12',
        currency: entry.currency, grossMinor: entry.grossMinor, ...told,
    } as const;
    return { ...content, contentDigest: crmInvoiceIssuedDigest(content), voidedAt };
}

/** Every table these suites write, children first. */
const CRM_TABLES = [
    'moduleOutboxEvent', 'crmSalesOrderEvent', 'crmSalesOrderLine', 'crmSalesOrder', 'crmOrderSettings',
    'crmInvoiceIntentEvent', 'crmInvoiceBalanceObservation', 'crmInvoiceStatusFact', 'crmInvoiceErpNotice', 'crmInvoiceLink', 'crmInvoiceAttempt',
    'crmAccountingFixtureInvoice', 'crmInvoiceHandoffRow', 'crmInvoiceHandoffBatch', 'crmInvoiceIntent',
    'crmAccountingCustomerLink', 'crmAccountingItemLink', 'crmAccountingConnection', 'crmQuotePresentation',
    'crmQuoteDocumentLink', 'crmQuoteDocument', 'fileRecord', 'crmQuoteDecision', 'crmQuoteLine', 'crmQuoteRevision', 'crmQuote',
    'crmProduct', 'crmQuoteSettings', 'taskReminder', 'taskLink', 'task', 'taskKeySequence', 'crmStageChange', 'crmDeal', 'crmStage',
    'crmPipeline', 'crmTimelineEvent', 'crmAccountPerson', 'crmIdentifier', 'crmPerson', 'crmAccount', 'tenantModuleOptOut',
] as const;

/** A workspace of a new organization holding CRM; GRC, Audit and the Platform stay beside it. */
export async function openCrmFinanceWorkspace(prisma: PrismaClient, prefix: string) {
    const suite = randomUUID().slice(0, 8);
    const tenantId = `${prefix}-${suite}`;
    const savedFlag = process.env.MODULE_PREVIEW_CRM_TENANTS;
    process.env.MODULE_PREVIEW_CRM_TENANTS = tenantId;

    const org = await prisma.organization.create({ data: { name: tenantId, slug: tenantId } });
    await prisma.organizationModuleGrant.create({ data: { organizationId: org.id, module: 'CRM' } });
    await prisma.tenant.create({ data: { id: tenantId, name: tenantId, slug: tenantId, organizationId: org.id } });
    const user: Record<'finance' | 'seller', string> = { finance: '', seller: '' };
    for (const k of ['finance', 'seller'] as const) {
        const email = `${tenantId}-${k}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `${prefix} ${k}` } })).id;
        await prisma.tenantMembership.create({ data: { tenantId, userId: user[k], role: k === 'finance' ? Role.OWNER : Role.EDITOR } });
    }
    const financeCtx = () => personContext(tenantId, user.finance);
    const sellerCtx = () => personContext(tenantId, user.seller);

    const accounts = await import('@/app-layer/usecases/crm/accounts');
    const deals = await import('@/app-layer/usecases/crm/deals');
    const products = await import('@/app-layer/usecases/crm/products');
    const quoteSettings = await import('@/app-layer/usecases/crm/quote-settings');
    const quotes = await import('@/app-layer/usecases/crm/quotes');
    const decisions = await import('@/app-layer/usecases/crm/quote-decisions');
    const intents = await import('@/app-layer/usecases/crm/invoice-intents');
    const links = await import('@/app-layer/usecases/crm/invoice-links');
    const connections = await import('@/app-layer/usecases/crm/accounting-connections');
    const accountingLinks = await import('@/app-layer/usecases/crm/accounting-links');
    const issuing = await import('@/app-layer/usecases/crm/invoice-issue');
    const { fixtureCompany } = await import('@/lib/crm/accounting/fixture');
    const { previewAndCommitHandoff } = await import('./crm-invoice-handoff');

    const finance = await financeCtx();
    const seller = await sellerCtx();
    const settings = await quoteSettings.getCrmQuoteSettings(finance);
    await quoteSettings.updateCrmQuoteSettings(finance, {
        expectedVersion: settings.version,
        seller: { legalName: 'Синтетичен Продавач ЕООД', address: 'ул. Примерна 1, София', vatNumber: 'BG000000000' },
    });
    /** €6,583.33 net at 20%: €7,900.00 gross. */
    const productId = (await products.createCrmProduct(finance, { productName: 'Кухня по поръчка', unitLabel: 'бр.', unitPrice: '6583.33', taxRatePercent: '20' })).id;
    const accountId = (await accounts.createCrmAccount(seller, { name: 'Пример Трейд ООД' })).id;
    const newDeal = async (title: string) => (await deals.createCrmDeal(seller, { accountId, title, amount: '7900' })).deal;
    const dealId = (await newDeal('Fit-out')).id;

    async function accepted(onDeal = dealId): Promise<AcceptedQuote> {
        const { detail } = await quotes.createCrmQuote(seller, { dealId: onDeal, lines: [{ productId, quantity: '1' }] });
        const { id: revisionId, contentHash: expectedHash } = detail.current;
        for (const action of ['SUBMIT', 'PRESENT', 'ACCEPT'] as const) {
            await decisions.decideCrmQuoteRevision(seller, revisionId, {
                action, expectedHash, commandId: randomUUID(),
                ...(action === 'ACCEPT'
                    ? { acceptance: { method: 'SIGNED_DOCUMENT' as const, customerAcceptedAt: new Date().toISOString(), signatoryName: 'Maria Customerova', reference: 'PO-1' } }
                    : {}),
            });
        }
        return { quoteId: detail.quote.id, revisionId };
    }
    async function queued(): Promise<CrmInvoiceIntentView> {
        const { rows } = await intents.offerCrmInvoiceIntents(seller, { revisionIds: [(await accepted()).revisionId] });
        if (!rows[0].intent) throw new Error(`offer refused: ${rows[0].exclusion?.code}`);
        return rows[0].intent;
    }
    async function handedOff(): Promise<CrmInvoiceIntentView> {
        const intent = await queued();
        await previewAndCommitHandoff(finance, { intentIds: [intent.id], commandId: command() });
        return (await intents.getCrmInvoiceIntent(finance, intent.id)).intent;
    }
    /** Finance types an invoice number on an entry; a second, different one goes to review. */
    async function typeReference(entry: { id: string; version: number }) {
        return links.recordCrmInvoiceReference(finance, entry.id, {
            externalIssuer: 'Manual books',
            externalReference: `INV-${randomUUID().slice(0, 8)}`,
            sourceTimestamp: minutesAgo(1),
            expectedVersion: entry.version,
            commandId: command(),
        });
    }
    async function linked(): Promise<CrmInvoiceIntentView> {
        return (await typeReference(await handedOff())).intent as CrmInvoiceIntentView;
    }
    let connection: { id: string } | null = null;
    /** The synthetic company's connection, checked and issuing, made once. */
    async function issuingConnection() {
        if (connection) return connection;
        const created = await connections.createCrmAccountingConnection(finance, { provider: 'FIXTURE', connectionLabel: `Book ${suite}` });
        const checked = await connections.checkCrmAccountingConnection(finance, created.id, { expectedVersion: created.version });
        await connections.updateCrmAccountingConnection(finance, created.id, { expectedVersion: checked.version, writesEnabled: true });
        await accountingLinks.setCrmAccountingLink(finance, created.id, {
            kind: 'CUSTOMER', localId: accountId, externalId: String(fixtureCompany(created.id).customers[0].id), expectedLinkId: null, commandId: command(),
        });
        connection = { id: created.id };
        return connection;
    }
    /** Issue a queued entry with the given fault on the way. */
    async function issued(faults: FixtureFaults = {}) {
        const { id: connectionId } = await issuingConnection();
        const intent = await queued();
        accountingFaults.current = faults;
        try {
            return await issuing.issueCrmInvoiceIntent(finance, intent.id, { connectionId, expectedVersion: intent.version, commandId: command() });
        } finally {
            accountingFaults.current = {};
        }
    }

    async function cleanup() {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
        else process.env.MODULE_PREVIEW_CRM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [tenantId]);
        for (const table of CRM_TABLES) {
            await (prisma[table] as unknown as { deleteMany: (a: unknown) => Promise<unknown> }).deleteMany({ where: { tenantId } });
        }
        await prisma.tenant.update({ where: { id: tenantId }, data: { deletedAt: new Date() } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId } });
        await prisma.user.deleteMany({ where: { id: `sys_${tenantId}` } });
        await prisma.tenant.deleteMany({ where: { id: tenantId } });
        await deleteOrgAuditRowsForOrganizations(prisma, [org.id]);
        await prisma.organization.delete({ where: { id: org.id } });
        await deleteAuditRowsForUsers(prisma, Object.values(user));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(user) } } });
    }

    return {
        tenantId, organizationId: org.id, user, accountId, financeCtx, sellerCtx, newDeal,
        accepted, queued, handedOff, linked, typeReference, issuingConnection, issued, cleanup,
    };
}

export type CrmFinanceWorkspace = Awaited<ReturnType<typeof openCrmFinanceWorkspace>>;
