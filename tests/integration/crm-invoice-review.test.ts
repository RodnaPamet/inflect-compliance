/**
 * P07.H — CRM INVOICE HANDOFF: THE HARDENING REVIEW (Inflect Business),
 * against the real database with row-level security live and the synthetic
 * test company's book kept in the database. No accounting provider is
 * contacted: a real provider gets the unreachable transport.
 *
 * The review's challenge, gate, drills and recovery, end to end, in a
 * workspace holding CRM and nothing else (GRC, Audit and ERP off):
 *
 *   - the challenge: a test issuer accepts the request and drops its reply;
 *     the first attempt is unknown, a retry of the same click replays it, the
 *     manual export, a typed invoice number, a hold and a route switch to
 *     another connection are all refused for the same accepted revision, even
 *     after the grace period and with issuing paused; finance resolves it by
 *     the provider's reference, and one invoice, one acceptance decision, one
 *     resolution and the attempt history survive;
 *   - the gate: accepted quotes worth €7,900 and €12,600 become exactly two
 *     instructions totalling €20,500, a pending third is excluded, and
 *     replays of the offer, the handoff and the issue add nothing;
 *   - the drills: a duplicate click, a crash after the book accepted, a
 *     partial batch, one €4,800 invoice through €1,800 and €3,000 settled and
 *     a reversed payment, a book outage, a stale balance and an ambiguous
 *     match, none of them issuing anything again;
 *   - the recovery rehearsal: issuing stopped, the pending attempt kept and
 *     reconciled by the book's reference, the rest handed to the manual route
 *     with its external reference, nothing deleted and nothing reissued;
 *   - a person demoted between reading and acting, refused at the next
 *     request;
 *   - the real routes with a workspace key where CRM is held alone, and every
 *     P07 route, usecase, export and job refused where it is not, a
 *     workspace that switches CRM off included;
 *   - an organization holding CRM and ERP that has ERP and then CRM withdrawn
 *     while a request to the book is still unknown: it stays unknown, blocked
 *     and listed, and a seller there reads no ledger, pay, evidence,
 *     workpaper or evidence chain.
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { Prisma, PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { previewAndCommitHandoff } from '../helpers/crm-invoice-handoff';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { readModuleJobAdmission } from '@/lib/server/module-grants.server';
import { MODULE_NOT_GRANTED } from '@/lib/modules/gate';
import { getPermissionsForRole } from '@/lib/permissions';
import type { RequestContext } from '@/app-layer/types';
import type { FixtureFaults } from '@/lib/crm/accounting/fixture';

/** The synthetic company's faults for the next requests; a real provider stays unreachable. */
const mockFaults: { current: FixtureFaults } = { current: {} };
jest.mock('@/lib/crm/accounting/resolve', () => {
    const { nulaAdapter, unreachableTransport } = jest.requireActual('@/lib/crm/accounting/nula');
    const { fixtureTransport } = jest.requireActual('@/lib/crm/accounting/fixture');
    return {
        accountingAdapterFor: (connection: { id: string; provider: string }, options: { book?: unknown } = {}) =>
            nulaAdapter(
                connection.provider === 'FIXTURE'
                    ? fixtureTransport(connection.id, { book: options.book, faults: mockFaults.current })
                    : unreachableTransport,
            ),
    };
});

/** The brake and the grace period, held per test. */
const mockPolicy = { writesActive: true, graceMs: 120_000 };
jest.mock('@/lib/crm/accounting/issue-policy', () => ({
    get CRM_ACCOUNTING_WRITES_ACTIVE() {
        return mockPolicy.writesActive;
    },
    get CRM_INVOICE_DISPATCH_GRACE_MS() {
        return mockPolicy.graceMs;
    },
}));

import { FixtureCrash, fixtureCompany } from '@/lib/crm/accounting/fixture';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { createCrmProduct } from '@/app-layer/usecases/crm/products';
import { getCrmQuoteSettings, updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import { createCrmQuote } from '@/app-layer/usecases/crm/quotes';
import { decideCrmQuoteRevision } from '@/app-layer/usecases/crm/quote-decisions';
import { searchCrm } from '@/app-layer/usecases/crm/search';
import {
    getCrmInvoiceIntent,
    holdCrmInvoiceIntent,
    listCrmInvoiceIntents,
    offerCrmInvoiceIntents,
    releaseCrmInvoiceIntent,
    type CrmInvoiceIntentView,
} from '@/app-layer/usecases/crm/invoice-intents';
import {
    commitCrmInvoiceHandoff,
    downloadCrmInvoiceHandoff,
    getCrmInvoiceHandoff,
    listCrmInvoiceHandoffs,
    previewCrmInvoiceHandoff,
} from '@/app-layer/usecases/crm/invoice-handoffs';
import { decideCrmInvoiceReview, recordCrmInvoiceReference } from '@/app-layer/usecases/crm/invoice-links';
import {
    checkCrmAccountingConnection,
    createCrmAccountingConnection,
    getCrmAccountingConnection,
    listCrmAccountingConnections,
    updateCrmAccountingConnection,
} from '@/app-layer/usecases/crm/accounting-connections';
import {
    listCrmAccountingLinks,
    listCrmAccountingProviderRecords,
    setCrmAccountingLink,
} from '@/app-layer/usecases/crm/accounting-links';
import {
    issueCrmInvoiceIntent,
    listCrmInvoiceAttemptCandidates,
    reconcileCrmInvoiceAttempt,
} from '@/app-layer/usecases/crm/invoice-issue';
import {
    recordCrmInvoiceBalanceCheck,
    recordCrmInvoiceFact,
    refreshCrmInvoiceBalance,
} from '@/app-layer/usecases/crm/invoice-status';
import { getCrmInvoiceEvidenceChain } from '@/app-layer/usecases/crm/invoice-evidence-chain';
import { getErpTrialBalance } from '@/app-layer/usecases/erp/ledger-reports';
import { readPay } from '@/app-layer/usecases/erp/hr/contracts';
import { listEvidence } from '@/app-layer/usecases/evidence';
import { listAuditWorkpaperPage } from '@/app-layer/usecases/audit-workpaper';
import { setOrganizationModuleGrantAsPlatform } from '@/app-layer/usecases/org-module-grants';
import { CRM_INVOICE_BALANCE_STALE_MS } from '@/lib/crm/invoice-status';
import * as connectionsRoute from '@/app/api/t/[tenantSlug]/admin/crm/accounting-connections/route';
import * as connectionRoute from '@/app/api/t/[tenantSlug]/admin/crm/accounting-connections/[connectionId]/route';
import * as capabilityCheckRoute from '@/app/api/t/[tenantSlug]/admin/crm/accounting-connections/[connectionId]/capability-check/route';
import * as accountingRoute from '@/app/api/t/[tenantSlug]/crm/finance/accounting/route';
import * as linksRoute from '@/app/api/t/[tenantSlug]/crm/finance/accounting/[connectionId]/links/route';
import * as providerRecordsRoute from '@/app/api/t/[tenantSlug]/crm/finance/accounting/[connectionId]/provider-records/route';
import * as handoffsRoute from '@/app/api/t/[tenantSlug]/crm/finance/handoffs/route';
import * as handoffPreviewRoute from '@/app/api/t/[tenantSlug]/crm/finance/handoffs/preview/route';
import * as handoffRoute from '@/app/api/t/[tenantSlug]/crm/finance/handoffs/[batchId]/route';
import * as handoffDownloadRoute from '@/app/api/t/[tenantSlug]/crm/finance/handoffs/[batchId]/download/route';
import * as candidatesRoute from '@/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/attempts/[attemptId]/candidates/route';
import * as balanceChecksRoute from '@/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/balance/checks/route';
import * as balanceRefreshRoute from '@/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/balance/refresh/route';
import * as factsRoute from '@/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/facts/route';
import * as evidenceChainRoute from '@/app/api/t/[tenantSlug]/crm/finance/evidence-chain/route';
import * as issueRoute from '@/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/issue/route';
import * as reconcileRoute from '@/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/reconcile/route';
import * as referencesRoute from '@/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/references/route';
import * as reviewRoute from '@/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/review/route';
import * as controlsRoute from '@/app/api/t/[tenantSlug]/controls/route';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const SUITE = randomUUID().slice(0, 8);
/** EXPLICIT mode, CRM granted, nothing else. */
const ORG_X = `cirev-x-${SUITE}`;
/** Legacy mode, nothing granted. */
const ORG_L = `cirev-l-${SUITE}`;
/** Legacy mode, CRM and ERP granted: every product beside each other. */
const ORG_B = `cirev-b-${SUITE}`;
/** CRM and the Platform; GRC, Audit and ERP off (flagged for ERP too, so the refusal is the grant's). */
const ALONE = `cirev-1-${SUITE}`;
/** A second workspace of that organization, which opts out of CRM part way through and back in. */
const SWITCHED = `cirev-2-${SUITE}`;
/** A legacy workspace flagged for CRM whose organization holds no grant. */
const LEGACY = `cirev-3-${SUITE}`;
/** Holds CRM and ERP beside GRC and Audit; its organization has them withdrawn part way through. */
const BOTH = `cirev-4-${SUITE}`;
const TENANTS = [ALONE, SWITCHED, LEGACY, BOTH];

const saved = { crm: process.env.MODULE_PREVIEW_CRM_TENANTS, erp: process.env.MODULE_PREVIEW_ERP_TENANTS };
const orgId: Record<string, string> = {};
/** ALONE's people: the owner and the manager are finance reviewers, the seller is not. */
const user = { owner: '', manager: '', seller: '', lateFinance: '', crmOnly: '' };
/** Each workspace's owner (ALONE's is `user.owner`) and workspace key. */
const owner: Record<string, string> = {};
const key: Record<string, string> = {};

interface Fixture {
    /** €6,583.33 net at 20%: €7,900.00 gross. */
    kitchenId: string;
    /** €10,500 net at 20%: €12,600 gross. */
    officeId: string;
    /** €4,000 net at 20%: €4,800 gross. */
    fittingId: string;
    accountId: string;
    dealId: string;
}
const fixture: Record<string, Fixture> = {};
const notGranted = { status: 404, details: { reason: MODULE_NOT_GRANTED } };

async function ctxOf(tenantId: string, userId: string = owner[tenantId]): Promise<RequestContext> {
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

/** Who sells and who reviews finance in each workspace holding CRM. */
const sellerOf = (tenantId: string) => (tenantId === ALONE ? user.seller : owner[tenantId]);
const financeOf = (tenantId: string) => (tenantId === ALONE ? user.manager : owner[tenantId]);

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

/** One request to a real route handler, as an API client sends it. */
async function call(
    handler: unknown,
    method: string,
    path: string,
    params: Record<string, string>,
    opts: { key?: string; body?: unknown } = {},
): Promise<Response> {
    const headers = new Headers();
    if (opts.key) headers.set('authorization', `Bearer ${opts.key}`);
    let body: BodyInit | undefined;
    if (opts.body !== undefined) {
        headers.set('content-type', 'application/json');
        body = JSON.stringify(opts.body);
    }
    const req = new NextRequest(`http://localhost${path}`, { method, headers, body });
    return (handler as Handler)(req, { params: Promise.resolve(params) });
}

const command = () => `cmd-${randomUUID()}`;
let labels = 0;
const nextLabel = () => `Book ${SUITE} ${++labels}`;
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

function decide(ctx: RequestContext, revisionId: string, action: 'SUBMIT' | 'PRESENT' | 'ACCEPT', hash: string) {
    return decideCrmQuoteRevision(ctx, revisionId, {
        action,
        expectedHash: hash,
        commandId: randomUUID(),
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

/** A quote approved by its own submission, not yet accepted: pending the customer. */
async function approvedQuote(ctx: RequestContext, productId: string) {
    const { detail } = await createCrmQuote(ctx, { dealId: fixture[ctx.tenantId].dealId, lines: [{ productId, quantity: '1' }] });
    const q = { quoteId: detail.quote.id, revisionId: detail.current.id, hash: detail.current.contentHash };
    expect((await decide(ctx, q.revisionId, 'SUBMIT', q.hash)).revision.status).toBe('APPROVED');
    return q;
}

async function acceptedQuote(ctx: RequestContext, productId: string) {
    const q = await approvedQuote(ctx, productId);
    await decide(ctx, q.revisionId, 'PRESENT', q.hash);
    expect((await decide(ctx, q.revisionId, 'ACCEPT', q.hash)).revision.status).toBe('ACCEPTED');
    return q;
}

/** A queued finance entry for a fresh accepted quote. */
async function queued(tenantId = ALONE, product: keyof Pick<Fixture, 'kitchenId' | 'officeId' | 'fittingId'> = 'kitchenId'): Promise<CrmInvoiceIntentView> {
    const seller = await ctxOf(tenantId, sellerOf(tenantId));
    const q = await acceptedQuote(seller, fixture[tenantId][product]);
    const { rows } = await offerCrmInvoiceIntents(seller, { revisionIds: [q.revisionId] });
    expect(rows[0].outcome).toBe('CREATED');
    return rows[0].intent!;
}

/** A synthetic connection, checked, issuing turned on, and the deal's account linked to its first customer. */
async function issuingConnection(finance: RequestContext) {
    const created = await createCrmAccountingConnection(finance, { provider: 'FIXTURE', connectionLabel: nextLabel() });
    const checked = await checkCrmAccountingConnection(finance, created.id, { expectedVersion: created.version });
    const on = await updateCrmAccountingConnection(finance, created.id, { expectedVersion: checked.version, writesEnabled: true });
    expect(on.writesEnabled).toBe(true);
    const customer = fixtureCompany(created.id).customers[0];
    await setCrmAccountingLink(finance, created.id, {
        kind: 'CUSTOMER',
        localId: fixture[finance.tenantId].accountId,
        externalId: String(customer.id),
        expectedLinkId: null,
        commandId: command(),
    });
    return on;
}

/** The synthetic book of one connection, oldest first. */
const bookOf = (connectionId: string) =>
    prisma.crmAccountingFixtureInvoice.findMany({ where: { connectionId }, orderBy: { bookNumber: 'asc' } });

const issue = (finance: RequestContext, intent: { id: string; version: number }, connectionId: string, commandId = command()) =>
    issueCrmInvoiceIntent(finance, intent.id, { connectionId, expectedVersion: intent.version, commandId });

/** Link an unknown attempt to its own tagged invoice in the book: reconciliation by the provider's reference. */
async function linkByProviderReference(finance: RequestContext, intentId: string, attempt: { id: string; version: number }) {
    const { candidates, search } = await listCrmInvoiceAttemptCandidates(finance, intentId, attempt.id);
    expect(search.complete).toBe(true);
    const tagged = candidates.filter((c) => c.tagged);
    expect(tagged).toHaveLength(1);
    const linked = await reconcileCrmInvoiceAttempt(finance, intentId, {
        attemptId: attempt.id,
        expectedVersion: attempt.version,
        resolution: 'LINK',
        externalReference: tagged[0].externalId,
        sourceTimestamp: minutesAgo(1),
        commandId: command(),
    });
    expect(linked).toMatchObject({ outcome: 'LINKED', attempt: { state: 'RESOLVED_LINKED', resolutionReasonCode: 'TAGGED_IN_BOOK' } });
    return { linked, tagged: tagged[0] };
}

/** A queued entry handed to the manual route and linked by the reference finance typed. */
async function manuallyLinked(finance: RequestContext, intent: CrmInvoiceIntentView) {
    await previewAndCommitHandoff(finance, { intentIds: [intent.id], commandId: command() });
    const handed = (await getCrmInvoiceIntent(finance, intent.id)).intent;
    expect(handed).toMatchObject({ status: 'HANDED_OFF', issuer: 'MANUAL' });
    const linked = await recordCrmInvoiceReference(finance, intent.id, {
        externalIssuer: 'Manual books',
        externalReference: `MAN-${SUITE}-${randomUUID().slice(0, 6)}`,
        sourceTimestamp: minutesAgo(1),
        expectedVersion: handed.version,
        commandId: command(),
    });
    expect(linked.outcome).toBe('LINKED');
    return linked.intent as CrmInvoiceIntentView;
}

/** What the synthetic book's closing operations answer next, for a €4,800 invoice. */
function closingAnswer(invoiceId: string, unpaid: string, operations: number): FixtureFaults {
    return {
        body: {
            closing: {
                data: {
                    invoice_id: invoiceId,
                    currency_code: 'EUR',
                    amount: '4800.00',
                    unpaid_amount: unpaid,
                    closing_operations: Array.from({ length: operations }, (_, i) => ({ id: i + 1 })),
                },
            },
        },
    };
}

/** Run raw SQL as the application role, inside one tenant, so the triggers and RLS both apply. */
async function asAppUser<T>(tenantId: string, fn: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<T>): Promise<T> {
    return prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL ROLE app_user`);
        await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', $1, true)`, tenantId);
        await tx.$executeRawUnsafe(`SELECT set_config('app.held_modules', 'CRM', true)`);
        return fn(tx);
    });
}

async function setRole(tenantId: string, userId: string, role: Role): Promise<void> {
    await prisma.tenantMembership.updateMany({ where: { tenantId, userId }, data: { role } });
}

beforeEach(() => {
    mockFaults.current = {};
    mockPolicy.writesActive = true;
    mockPolicy.graceMs = 120_000;
});

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    process.env.MODULE_PREVIEW_ERP_TENANTS = TENANTS.join(',');
    orgId[ORG_X] = (await prisma.organization.create({ data: { name: ORG_X, slug: ORG_X, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_L] = (await prisma.organization.create({ data: { name: ORG_L, slug: ORG_L } })).id;
    orgId[ORG_B] = (await prisma.organization.create({ data: { name: ORG_B, slug: ORG_B } })).id;
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_X], module: 'CRM' },
            { organizationId: orgId[ORG_B], module: 'CRM' },
            { organizationId: orgId[ORG_B], module: 'ERP' },
        ],
    });
    const orgOf: Record<string, string> = { [ALONE]: ORG_X, [SWITCHED]: ORG_X, [LEGACY]: ORG_L, [BOTH]: ORG_B };
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `cirev-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CIREV ${k}` } })).id;
    }
    for (const t of TENANTS) {
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId[orgOf[t]] } });
        if (t === ALONE) owner[t] = user.owner;
        else {
            const email = `${t}-owner@example.test`;
            owner[t] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Owner ${t}` } })).id;
        }
        await prisma.tenantMembership.create({ data: { tenantId: t, userId: owner[t], role: Role.OWNER } });
        const { plaintext, keyHash, keyPrefix } = generateApiKey();
        await prisma.tenantApiKey.create({ data: { tenantId: t, name: `cirev-${SUITE}`, keyPrefix, keyHash, scopes: ['*'], createdById: owner[t] } });
        key[t] = plaintext;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: ALONE, userId: user.manager, role: Role.ADMIN },
            { tenantId: ALONE, userId: user.seller, role: Role.EDITOR },
            { tenantId: ALONE, userId: user.lateFinance, role: Role.ADMIN },
        ],
    });

    // A seller by role: CRM's selling keys, and no key of any other product.
    const none = getPermissionsForRole('READER');
    const sellerKeys = Object.fromEntries(
        Object.entries(none).map(([domain, keys]) => [
            domain,
            Object.fromEntries(Object.keys(keys).map((k) => [k, domain === 'crm' && ['view', 'leads_manage', 'accounts_manage', 'deals_manage'].includes(k)])),
        ]),
    );
    const sellerRole = await prisma.tenantCustomRole.create({
        data: { tenantId: BOTH, name: `Seller ${SUITE}`, baseRole: Role.READER, permissionsJson: sellerKeys as unknown as Prisma.InputJsonValue },
    });
    await prisma.tenantMembership.create({ data: { tenantId: BOTH, userId: user.crmOnly, role: Role.READER, customRoleId: sellerRole.id } });

    for (const tenantId of [ALONE, SWITCHED, BOTH]) {
        const manager = await ctxOf(tenantId, financeOf(tenantId));
        const settings = await getCrmQuoteSettings(manager);
        await updateCrmQuoteSettings(manager, {
            expectedVersion: settings.version,
            seller: { legalName: 'Синтетичен Продавач ЕООД', address: 'ул. Примерна 1, София', vatNumber: 'BG000000000' },
        });
        const product = async (productName: string, unitPrice: string) =>
            (await createCrmProduct(manager, { productName, unitLabel: 'бр.', unitPrice, taxRatePercent: '20' })).id;
        const kitchenId = await product('Кухня по поръчка', '6583.33');
        const officeId = await product('Офис обзавеждане', '10500');
        const fittingId = await product('Монтаж', '4000');
        const seller = await ctxOf(tenantId, sellerOf(tenantId));
        const account = await createCrmAccount(seller, { name: 'Пример Трейд ООД' });
        const { deal } = await createCrmDeal(seller, { accountId: account.id, title: 'Fit-out', amount: '20500' });
        fixture[tenantId] = { kitchenId, officeId, fittingId, accountId: account.id, dealId: deal.id };
    }
});

afterAll(async () => {
    for (const [name, value] of [
        ['MODULE_PREVIEW_CRM_TENANTS', saved.crm],
        ['MODULE_PREVIEW_ERP_TENANTS', saved.erp],
    ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.crmInvoiceIntentEvent.deleteMany(inTenants);
    await prisma.crmInvoiceBalanceObservation.deleteMany(inTenants);
    await prisma.crmInvoiceStatusFact.deleteMany(inTenants);
    await prisma.crmInvoiceLink.deleteMany(inTenants);
    await prisma.crmInvoiceAttempt.deleteMany(inTenants);
    await prisma.crmAccountingFixtureInvoice.deleteMany(inTenants);
    await prisma.crmInvoiceHandoffRow.deleteMany(inTenants);
    await prisma.crmInvoiceHandoffBatch.deleteMany(inTenants);
    await prisma.crmInvoiceIntent.deleteMany(inTenants);
    await prisma.crmAccountingCustomerLink.deleteMany(inTenants);
    await prisma.crmAccountingItemLink.deleteMany(inTenants);
    await prisma.crmAccountingConnection.deleteMany(inTenants);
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
    await prisma.crmAccountPerson.deleteMany(inTenants);
    await prisma.crmIdentifier.deleteMany(inTenants);
    await prisma.crmPerson.deleteMany(inTenants);
    await prisma.crmAccount.deleteMany(inTenants);
    await prisma.tenantApiKey.deleteMany(inTenants);
    await prisma.tenantModuleOptOut.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.tenantCustomRole.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await deleteOrgAuditRowsForOrganizations(prisma, Object.values(orgId));
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = [...new Set([...Object.values(user), ...Object.values(owner)])];
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('the challenge: the issuer accepts, drops its reply, then a manual export and a route switch are tried', () => {
    it('keeps both alternate paths blocked, resolves by the provider’s reference, and leaves one invoice, one decision and the attempt history', async () => {
        const finance = await ctxOf(ALONE, user.manager);
        const seller = await ctxOf(ALONE, user.seller);
        // GRC, Audit and ERP are off here: the workspace holds CRM alone.
        expect(finance.heldModules).toEqual(['CRM']);
        const conn = await issuingConnection(finance);
        const other = await issuingConnection(finance);
        const intent = await queued();

        // The first attempt: the book stores the invoice, then the reply is lost.
        mockFaults.current = { afterIssue: 'DROP_REPLY' };
        const click = command();
        const first = await issue(finance, intent, conn.id, click);
        mockFaults.current = {};
        expect(first.replayed).toBe(false);
        expect(first.attempt).toMatchObject({ attemptNumber: 1, state: 'UNKNOWN', outcomeCode: 'TIMEOUT', providerInvoiceId: null });
        expect(first.intent).toMatchObject({ status: 'ISSUING', issuer: 'CONNECTION', issuerConnectionId: conn.id });
        expect(first.link).toBeNull();
        expect(await bookOf(conn.id)).toHaveLength(1);

        // The retry: the same click replays the first attempt and sends nothing; a new click is refused.
        const retry = await issue(finance, intent, conn.id, click);
        expect(retry).toMatchObject({ replayed: true, attempt: { id: first.attempt.id, state: 'UNKNOWN' } });
        await expect(issue(finance, first.intent, conn.id)).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_INVOICE_ATTEMPT_OPEN', attemptId: first.attempt.id, state: 'UNKNOWN' },
        });
        // The same accepted revision offered again is the one entry.
        const reoffer = await offerCrmInvoiceIntents(seller, { revisionIds: [intent.revisionId] });
        expect(reoffer.rows[0]).toMatchObject({ outcome: 'EXISTING', intent: { id: intent.id, status: 'ISSUING' } });

        // A manual export: the preview leaves it out, a handoff of it alone is refused,
        // and a handoff beside a clean entry takes the clean one only; its CSV does not name it.
        const preview = await previewCrmInvoiceHandoff(finance, { intentIds: [intent.id] });
        expect(preview.rows[0]).toMatchObject({ outcome: 'EXCLUDED', exclusion: { code: 'ISSUING' } });
        expect(preview.instructionCount).toBe(0);
        await expect(previewAndCommitHandoff(finance, { intentIds: [intent.id], commandId: command() })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_INVOICE_HANDOFF_EMPTY', rows: [{ requestedId: intent.id, exclusion: 'ISSUING' }] },
        });
        const clean = await queued();
        const batch = await previewAndCommitHandoff(finance, { intentIds: [intent.id, clean.id], commandId: command() });
        expect(batch.rows.map((r) => [r.requestedId, r.outcome, r.exclusionCode])).toEqual([
            [intent.id, 'EXCLUDED', 'ISSUING'],
            [clean.id, 'INCLUDED', null],
        ]);
        const exported = await downloadCrmInvoiceHandoff(finance, batch.batch.id, { locale: 'en' });
        expect(exported.csv).toContain(clean.quoteReference);
        expect(exported.csv).not.toContain(intent.quoteReference);
        // A typed invoice number is refused: the entry is the connection's.
        await expect(recordCrmInvoiceReference(finance, intent.id, {
            externalIssuer: 'Manual books',
            externalReference: '0000000999',
            sourceTimestamp: minutesAgo(1),
            expectedVersion: first.intent.version,
            commandId: command(),
        })).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_ISSUER_CONNECTION' } });
        // A hold, which a release would turn back into a queued entry, is refused too.
        await expect(holdCrmInvoiceIntent(finance, intent.id, {
            reasonCode: 'PRICE_ERROR',
            expectedVersion: first.intent.version,
            commandId: command(),
        })).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_INTENT_STATE' } });

        // A route switch: another connection is refused, and stays refused after the grace
        // period, with issuing paused and with the first connection's issuing switched off.
        await expect(issue(finance, first.intent, other.id)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_ISSUER_LOCKED' } });
        mockPolicy.graceMs = 0;
        mockPolicy.writesActive = false;
        const read = await getCrmAccountingConnection(finance, conn.id);
        const off = await updateCrmAccountingConnection(finance, conn.id, { expectedVersion: read.version, writesEnabled: false });
        expect(off.writesEnabled).toBe(false);
        await expect(issue(finance, first.intent, other.id)).rejects.toMatchObject({ status: 409 });
        await expect(previewCrmInvoiceHandoff(finance, { intentIds: [intent.id] })).resolves.toMatchObject({ instructionCount: 0 });
        expect(await bookOf(other.id)).toHaveLength(0);

        // The uncertain result stays visible, and blocked.
        const issuing = await listCrmInvoiceIntents(finance, { status: 'ISSUING' });
        expect(issuing.items.map((i) => i.id)).toContain(intent.id);
        const blocked = await getCrmInvoiceIntent(finance, intent.id);
        expect(blocked.attempts.map((a) => [a.id, a.state, a.effectiveState])).toEqual([[first.attempt.id, 'UNKNOWN', 'UNKNOWN']]);
        expect(blocked.can).toMatchObject({ issue: false, reconcile: true, recordReference: false });

        // Recovery: finance resolves it by the provider's reference, with issuing still stopped.
        const { linked, tagged } = await linkByProviderReference(finance, intent.id, first.attempt);
        expect(linked.attempt).toMatchObject({ id: first.attempt.id, providerInvoiceId: tagged.externalId, resolvedByUserId: user.manager });
        expect(linked.intent).toMatchObject({ status: 'LINKED', issuer: 'CONNECTION', issuerConnectionId: conn.id });
        expect(linked.link).toMatchObject({ linkSource: 'PROVIDER', providerInvoiceId: tagged.externalId, state: 'EFFECTIVE' });

        // The proof: one invoice in the book, one link, one acceptance decision, one
        // resolution, and the attempt history kept.
        expect(await bookOf(conn.id)).toHaveLength(1);
        expect(await bookOf(other.id)).toHaveLength(0);
        expect(await prisma.crmInvoiceLink.count({ where: { tenantId: ALONE, intentId: intent.id } })).toBe(1);
        expect(await prisma.crmQuoteDecision.count({ where: { tenantId: ALONE, revisionId: intent.revisionId, action: 'ACCEPT' } })).toBe(1);
        expect(await prisma.crmInvoiceIntent.count({ where: { tenantId: ALONE, revisionId: intent.revisionId } })).toBe(1);
        const after = await getCrmInvoiceIntent(finance, intent.id);
        expect(after.attempts.map((a) => [a.attemptNumber, a.state, a.resolvedByUserId])).toEqual([[1, 'RESOLVED_LINKED', user.manager]]);
        expect(after.events.map((e) => e.kind)).toEqual(expect.arrayContaining(['OFFERED', 'ISSUE_STARTED', 'LINKED']));
        const audit = await prisma.auditLog.findMany({ where: { tenantId: ALONE, entityId: intent.id }, select: { action: true } });
        expect(audit.filter((a) => a.action === 'CRM_INVOICE_ATTEMPT_RECONCILED')).toHaveLength(1);
        expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['CRM_INVOICE_ISSUE_STARTED', 'CRM_INVOICE_ISSUE_ATTEMPT_SETTLED']));

        // Both alternate paths stay closed after the recovery, with issuing back on.
        mockPolicy.writesActive = true;
        const again = await getCrmAccountingConnection(finance, conn.id);
        await updateCrmAccountingConnection(finance, conn.id, { expectedVersion: again.version, writesEnabled: true });
        await expect(issue(finance, linked.intent, conn.id)).rejects.toMatchObject({ status: 409 });
        await expect(issue(finance, linked.intent, other.id)).rejects.toMatchObject({ status: 409 });
        const later = await previewCrmInvoiceHandoff(finance, { intentIds: [intent.id] });
        expect(later.rows[0]).toMatchObject({ outcome: 'EXCLUDED', exclusion: { code: 'LINKED' } });
        expect(await bookOf(conn.id)).toHaveLength(1);
        // Nothing was sent to anybody and no background work was queued.
        expect(await prisma.notificationOutbox.count({ where: { tenantId: ALONE } })).toBe(0);
        expect(await prisma.notification.count({ where: { tenantId: ALONE } })).toBe(0);
        expect(await prisma.moduleOutboxEvent.count({ where: { tenantId: ALONE } })).toBe(0);
    });
});

describe('the gate', () => {
    it('turns accepted €7,900 and €12,600 quotes into exactly two instructions totalling €20,500, excludes the pending third, and adds nothing on replay', async () => {
        const finance = await ctxOf(ALONE, user.manager);
        const ownerCtx = await ctxOf(ALONE, user.owner);
        const seller = await ctxOf(ALONE, user.seller);
        const kitchen = await acceptedQuote(seller, fixture[ALONE].kitchenId);
        const office = await acceptedQuote(seller, fixture[ALONE].officeId);
        const pending = await approvedQuote(seller, fixture[ALONE].kitchenId);
        const ids = [kitchen.revisionId, office.revisionId, pending.revisionId];

        const offer = await offerCrmInvoiceIntents(seller, { revisionIds: ids });
        expect(offer.rows.map((r) => [r.outcome, r.exclusion?.code ?? null])).toEqual([
            ['CREATED', null],
            ['CREATED', null],
            ['EXCLUDED', 'NOT_ACCEPTED'],
        ]);
        // A replay, by another person, finds the same two.
        const replay = await offerCrmInvoiceIntents(ownerCtx, { revisionIds: ids });
        expect(replay.rows.map((r) => [r.outcome, r.intent?.id ?? null])).toEqual([
            ['EXISTING', offer.rows[0].intent!.id],
            ['EXISTING', offer.rows[1].intent!.id],
            ['EXCLUDED', null],
        ]);
        const stored = await prisma.crmInvoiceIntent.findMany({ where: { tenantId: ALONE, revisionId: { in: ids } }, select: { grossMinor: true } });
        expect(stored.map((s) => s.grossMinor).sort((a, b) => a - b)).toEqual([790000, 1260000]);
        expect(stored.reduce((sum, s) => sum + s.grossMinor, 0)).toBe(2_050_000);

        const [a, b] = [offer.rows[0].intent!, offer.rows[1].intent!];
        const preview = await previewCrmInvoiceHandoff(finance, { intentIds: [a.id, b.id] });
        expect(preview.totals).toEqual([{ currency: 'EUR', count: 2, netMinor: 1708333, taxMinor: 341667, grossMinor: 2050000 }]);

        // Issued through one connection: two invoices, €20,500; the same commands again add none.
        const conn = await issuingConnection(finance);
        const [cmdA, cmdB] = [command(), command()];
        const issuedA = await issue(finance, a, conn.id, cmdA);
        const issuedB = await issue(finance, b, conn.id, cmdB);
        expect([issuedA.intent.status, issuedB.intent.status]).toEqual(['LINKED', 'LINKED']);
        expect((await issue(finance, a, conn.id, cmdA)).replayed).toBe(true);
        expect((await issue(finance, b, conn.id, cmdB)).replayed).toBe(true);
        const book = await bookOf(conn.id);
        expect(book.map((i) => i.grossMinor)).toEqual([790000, 1260000]);
        expect(await prisma.crmInvoiceAttempt.count({ where: { tenantId: ALONE, intentId: { in: [a.id, b.id] } } })).toBe(2);
        expect((await previewCrmInvoiceHandoff(finance, { intentIds: [a.id, b.id] })).instructionCount).toBe(0);
        expect(await prisma.crmInvoiceIntent.count({ where: { tenantId: ALONE, revisionId: pending.revisionId } })).toBe(0);

        // Native ERP is not an issuer today: the database refuses any route but MANUAL and CONNECTION.
        const c = await queued();
        await expect(asAppUser(ALONE, (tx) => tx.$executeRawUnsafe(
            `UPDATE "CrmInvoiceIntent" SET "issuer" = 'ERP', "issuerLockedAt" = now(), "status" = 'HANDED_OFF', "version" = "version" + 1 WHERE "id" = $1`,
            c.id,
        ))).rejects.toThrow(/check constraint|CRM_INVOICE_/);
    });
});

describe('the drills', () => {
    it('makes one attempt and one invoice for a duplicate click, and replays it after', async () => {
        const finance = await ctxOf(ALONE, user.manager);
        const conn = await issuingConnection(finance);
        const intent = await queued();
        const click = command();
        const clicks = await Promise.allSettled([issue(finance, intent, conn.id, click), issue(finance, intent, conn.id, click)]);
        const done = clicks.filter((c): c is PromiseFulfilledResult<Awaited<ReturnType<typeof issue>>> => c.status === 'fulfilled');
        const refused = clicks.filter((c): c is PromiseRejectedResult => c.status === 'rejected');
        expect(done.length).toBeGreaterThanOrEqual(1);
        expect(new Set(done.map((d) => d.value.attempt.id)).size).toBe(1);
        for (const r of refused) expect(r.reason).toMatchObject({ status: 409 });
        expect(await prisma.crmInvoiceAttempt.count({ where: { tenantId: ALONE, intentId: intent.id } })).toBe(1);
        expect(await bookOf(conn.id)).toHaveLength(1);
        const replay = await issue(finance, intent, conn.id, click);
        expect(replay).toMatchObject({ replayed: true, attempt: { id: done[0].value.attempt.id, state: 'ACCEPTED' } });
        expect(await bookOf(conn.id)).toHaveLength(1);
    });

    it('holds a crash after the book accepted as being sent, then unknown, and reconciles it without reissuing', async () => {
        const finance = await ctxOf(ALONE, user.manager);
        const conn = await issuingConnection(finance);
        const intent = await queued();
        const click = command();
        mockFaults.current = { afterIssue: 'CRASH' };
        await expect(issue(finance, intent, conn.id, click)).rejects.toBeInstanceOf(FixtureCrash);
        mockFaults.current = {};
        const [attempt] = await prisma.crmInvoiceAttempt.findMany({ where: { tenantId: ALONE, intentId: intent.id } });
        expect(attempt).toMatchObject({ attemptNumber: 1, state: 'DISPATCHING', answeredAt: null });
        expect(await bookOf(conn.id)).toHaveLength(1);
        // The same click after the crash names the attempt and sends nothing; a new one is refused.
        const retry = await issue(finance, intent, conn.id, click);
        expect(retry).toMatchObject({ replayed: true, attempt: { id: attempt.id, state: 'DISPATCHING' } });
        await expect(issue(finance, retry.intent, conn.id)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_ATTEMPT_OPEN' } });
        expect(await bookOf(conn.id)).toHaveLength(1);

        mockPolicy.graceMs = 0;
        expect((await getCrmInvoiceIntent(finance, intent.id)).attempts[0]).toMatchObject({ state: 'DISPATCHING', effectiveState: 'UNKNOWN' });
        await linkByProviderReference(finance, intent.id, attempt);
        expect(await bookOf(conn.id)).toHaveLength(1);
        expect(await prisma.crmInvoiceAttempt.count({ where: { tenantId: ALONE, intentId: intent.id } })).toBe(1);
    });

    it('hands off only the entries that can go in a partial batch, and the rest wait where they are', async () => {
        const finance = await ctxOf(ALONE, user.manager);
        const seller = await ctxOf(ALONE, user.seller);
        const conn = await issuingConnection(finance);
        const timedOut = await queued();
        mockFaults.current = { afterIssue: 'DROP_REPLY' };
        const lost = await issue(finance, timedOut, conn.id);
        mockFaults.current = {};
        const held = await queued();
        const holding = await holdCrmInvoiceIntent(seller, held.id, {
            reasonCode: 'PRICE_ERROR',
            note: 'Delivery was quoted twice.',
            expectedVersion: held.version,
            commandId: command(),
        });
        const ready = await queued(ALONE, 'officeId');

        const batch = await previewAndCommitHandoff(finance, { intentIds: [timedOut.id, held.id, ready.id], commandId: command() });
        expect(batch.rows.map((r) => [r.requestedId, r.outcome, r.exclusionCode])).toEqual([
            [timedOut.id, 'EXCLUDED', 'ISSUING'],
            [held.id, 'EXCLUDED', 'HELD'],
            [ready.id, 'INCLUDED', null],
        ]);
        expect(batch.batch).toMatchObject({ instructionCount: 1, totals: [{ currency: 'EUR', count: 1, grossMinor: 1260000 }] });
        // The same batch again holds nothing new.
        await expect(previewAndCommitHandoff(finance, { intentIds: [timedOut.id, held.id, ready.id], commandId: command() }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_HANDOFF_EMPTY' } });
        // Each left-out entry is where it was: the timed-out one unknown and blocked, the held one held.
        const waiting = await getCrmInvoiceIntent(finance, timedOut.id);
        expect(waiting.intent.status).toBe('ISSUING');
        expect(waiting.attempts.map((a) => [a.id, a.state])).toEqual([[lost.attempt.id, 'UNKNOWN']]);
        expect((await getCrmInvoiceIntent(finance, held.id)).intent).toMatchObject({ status: 'HELD', version: holding.intent.version });
        // Released, the held one goes in the next batch.
        const released = await releaseCrmInvoiceIntent(finance, held.id, { expectedVersion: holding.intent.version, commandId: command() });
        const next = await previewAndCommitHandoff(finance, { intentIds: [held.id], commandId: command() });
        expect(next.batch.instructionCount).toBe(1);
        expect(released.intent.status).toBe('QUEUED');
        expect(await bookOf(conn.id)).toHaveLength(1);
    });

    it('follows one €4,800 invoice through €1,800 and €3,000 settled, a reversal and an outage, issuing nothing again', async () => {
        const finance = await ctxOf(ALONE, user.manager);
        const conn = await issuingConnection(finance);
        const done = await issue(finance, await queued(ALONE, 'fittingId'), conn.id);
        const intentId = done.intent.id;
        const invoiceId = done.link!.providerInvoiceId!;
        const refresh = () => refreshCrmInvoiceBalance(finance, intentId, { commandId: command() });

        const steps: [FixtureFaults, string, number, number][] = [
            [{}, 'UNPAID', 480_000, 0],
            [closingAnswer(invoiceId, '3000.00', 1), 'PARTIAL', 300_000, 180_000],
            [closingAnswer(invoiceId, '0.00', 2), 'PAID', 0, 480_000],
            // The €3,000 payment is reversed in the book.
            [closingAnswer(invoiceId, '3000.00', 3), 'PARTIAL', 300_000, 180_000],
        ];
        for (const [faults, state, unpaidMinor, settledMinor] of steps) {
            mockFaults.current = faults;
            const read = await refresh();
            expect(read.outcome).toBe('RECORDED');
            expect(read.status.dimensions.payment).toMatchObject({ state, unpaidMinor, settledMinor, stale: false });
        }
        // The book cannot be read: nothing recorded, the last reading stands.
        mockFaults.current = { transport: { closing: 'TIMEOUT' } };
        const outage = await refresh();
        expect([outage.outcome, outage.observation]).toEqual(['UNREADABLE', null]);
        expect(outage.status.dimensions.payment).toMatchObject({ state: 'PARTIAL', unpaidMinor: 300_000 });
        mockFaults.current = {};
        const history = (await getCrmInvoiceIntent(finance, intentId)).status.history!;
        expect(history.observations.map((o) => o.unpaidMinor)).toEqual([300_000, 0, 300_000, 480_000]);
        expect(await bookOf(conn.id)).toHaveLength(1);
        expect(await prisma.crmInvoiceAttempt.count({ where: { tenantId: ALONE, intentId } })).toBe(1);
        expect(await prisma.crmInvoiceLink.count({ where: { tenantId: ALONE, intentId } })).toBe(1);
    });

    it('shows a stale balance as stale with its figures, never as zero', async () => {
        const finance = await ctxOf(ALONE, user.manager);
        const manual = await manuallyLinked(finance, await queued());
        const old = new Date(Date.now() - CRM_INVOICE_BALANCE_STALE_MS - 3_600_000).toISOString();
        const checked = await recordCrmInvoiceBalanceCheck(finance, manual.id, { unpaid: '4900', sourceTimestamp: old, commandId: command() });
        expect(checked.status.dimensions.payment).toMatchObject({ state: 'PARTIAL', unpaidMinor: 490_000, stale: true, source: 'FINANCE_CHECK' });
        // An invoice recorded by hand is never read from a book.
        await expect(refreshCrmInvoiceBalance(finance, manual.id, { commandId: command() }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_BALANCE_NOT_CONNECTED' } });
        const fresh = await recordCrmInvoiceBalanceCheck(finance, manual.id, { unpaid: '0', sourceTimestamp: minutesAgo(1), commandId: command() });
        expect(fresh.status.dimensions.payment).toMatchObject({ state: 'PAID', unpaidMinor: 0, stale: false });
    });

    it('never links an ambiguous match, and reissues nothing', async () => {
        const finance = await ctxOf(ALONE, user.manager);
        const conn = await issuingConnection(finance);
        const a = await issue(finance, await queued(), conn.id);
        const b = await queued();
        // The book stores B's invoice and answers with no id: two invoices with the same figures.
        mockFaults.current = { afterIssue: 'NO_ID' };
        const lost = await issue(finance, b, conn.id);
        mockFaults.current = {};
        expect(lost.attempt).toMatchObject({ state: 'UNKNOWN', outcomeCode: 'NO_INVOICE_ID' });
        const { candidates } = await listCrmInvoiceAttemptCandidates(finance, b.id, lost.attempt.id);
        const theirs = candidates.find((c) => !c.tagged)!;
        expect(theirs).toMatchObject({ matchesFigures: true, linkedIntentId: a.intent.id });
        const base = { attemptId: lost.attempt.id, expectedVersion: lost.attempt.version };
        await expect(reconcileCrmInvoiceAttempt(finance, b.id, {
            ...base,
            resolution: 'LINK',
            externalReference: theirs.externalId,
            sourceTimestamp: minutesAgo(1),
            note: 'Same figures, same day.',
            commandId: command(),
        })).resolves.toMatchObject({ outcome: 'UNRESOLVED', reason: 'INVOICE_ON_ANOTHER_INTENT' });
        await expect(reconcileCrmInvoiceAttempt(finance, b.id, {
            ...base,
            resolution: 'NOT_ISSUED',
            reasonCode: 'NOT_IN_BOOK',
            commandId: command(),
        })).resolves.toMatchObject({ outcome: 'UNRESOLVED', reason: 'TAGGED_INVOICE_FOUND' });
        await expect(issue(finance, lost.intent, conn.id)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_ATTEMPT_OPEN' } });
        expect(await bookOf(conn.id)).toHaveLength(2);
        await linkByProviderReference(finance, b.id, lost.attempt);
        expect(await bookOf(conn.id)).toHaveLength(2);
    });
});

describe('the recovery rehearsal: switched to manual review', () => {
    it('stops provider writes, keeps and reconciles the pending attempt, hands the rest to the manual route, deletes nothing and reissues nothing', async () => {
        const finance = await ctxOf(ALONE, user.manager);
        const conn = await issuingConnection(finance);
        const pending = await queued();
        mockFaults.current = { afterIssue: 'DROP_REPLY' };
        const lost = await issue(finance, pending, conn.id);
        mockFaults.current = {};
        const untouched = await queued();

        // Manual review: the brake on, the connection's issuing off.
        mockPolicy.writesActive = false;
        const read = await getCrmAccountingConnection(finance, conn.id);
        await updateCrmAccountingConnection(finance, conn.id, { expectedVersion: read.version, writesEnabled: false });
        await expect(issue(finance, untouched, conn.id)).rejects.toMatchObject({ status: 409 });
        await expect(issue(finance, lost.intent, conn.id)).rejects.toMatchObject({ status: 409 });
        // The pending attempt is kept, visible, and reconciled by the book's reference.
        expect((await getCrmInvoiceIntent(finance, pending.id)).attempts.map((a) => a.state)).toEqual(['UNKNOWN']);
        const { linked } = await linkByProviderReference(finance, pending.id, lost.attempt);
        // The entry never sent goes to the manual route and names its external document.
        const manual = await manuallyLinked(finance, untouched);
        expect(manual).toMatchObject({ status: 'LINKED', issuer: 'MANUAL' });
        for (const id of [pending.id, untouched.id]) {
            const detail = await getCrmInvoiceIntent(finance, id);
            expect(detail.links.filter((l) => l.state === 'EFFECTIVE')).toHaveLength(1);
            expect(detail.reconciliation.state).toBe('RECONCILED');
        }

        // Nothing is deleted: not an attempt, a link or the book's invoice.
        await expect(asAppUser(ALONE, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmInvoiceAttempt" WHERE "id" = $1`, lost.attempt.id)))
            .rejects.toThrow(/permission denied/);
        await expect(asAppUser(ALONE, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmInvoiceLink" WHERE "id" = $1`, linked.link!.id)))
            .rejects.toThrow(/permission denied/);
        const [invoice] = await bookOf(conn.id);
        await expect(asAppUser(ALONE, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmAccountingFixtureInvoice" WHERE "id" = $1`, invoice.id)))
            .rejects.toThrow(/permission denied/);

        // Issuing back on: nothing is reissued, by itself or on request.
        mockPolicy.writesActive = true;
        const again = await getCrmAccountingConnection(finance, conn.id);
        await updateCrmAccountingConnection(finance, conn.id, { expectedVersion: again.version, writesEnabled: true });
        for (const id of [pending.id, untouched.id]) {
            const detail = await getCrmInvoiceIntent(finance, id);
            expect(detail.intent.status).toBe('LINKED');
            expect(detail.can.issue).toBe(false);
            await expect(issue(finance, detail.intent, conn.id)).rejects.toMatchObject({ status: 409 });
        }
        expect(await bookOf(conn.id)).toHaveLength(1);
        expect(await prisma.crmInvoiceAttempt.count({ where: { tenantId: ALONE, intentId: { in: [pending.id, untouched.id] } } })).toBe(1);
    });
});

describe('stale permissions', () => {
    it('refuses a finance reviewer demoted between reading and acting, at the next request, and a seller always', async () => {
        const finance = await ctxOf(ALONE, user.manager);
        const conn = await issuingConnection(finance);
        const intent = await queued();
        const late = await ctxOf(ALONE, user.lateFinance);
        const seen = (await getCrmInvoiceIntent(late, intent.id)).intent;

        await setRole(ALONE, user.lateFinance, Role.EDITOR);
        try {
            const stale = await ctxOf(ALONE, user.lateFinance);
            expect(stale.appPermissions.crm.finance_review).toBe(false);
            await expect(issue(stale, seen, conn.id)).rejects.toMatchObject({ status: 403 });
            await expect(previewCrmInvoiceHandoff(stale, { intentIds: [intent.id] })).rejects.toMatchObject({ status: 403 });
            await expect(listCrmInvoiceIntents(stale)).rejects.toMatchObject({ status: 403 });
            await expect(listCrmAccountingConnections(stale)).rejects.toMatchObject({ status: 403 });
        } finally {
            await setRole(ALONE, user.lateFinance, Role.ADMIN);
        }
        const seller = await ctxOf(ALONE, user.seller);
        await expect(issue(seller, seen, conn.id)).rejects.toMatchObject({ status: 403 });
        await expect(refreshCrmInvoiceBalance(seller, intent.id, { commandId: command() })).rejects.toMatchObject({ status: 403 });
        expect(await prisma.crmInvoiceAttempt.count({ where: { tenantId: ALONE, intentId: intent.id } })).toBe(0);
        // Restored, the reviewer issues once.
        const restored = await ctxOf(ALONE, user.lateFinance);
        expect((await issue(restored, seen, conn.id)).intent.status).toBe('LINKED');
    });
});

/** Every P07 route, with ids that exist in `tenantId` (or a well-formed stranger's). */
function p07Routes(ids: { connectionId: string; batchId: string; intentId: string; attemptId: string }) {
    const { connectionId, batchId, intentId, attemptId } = ids;
    const i = `crm/finance/intents/${intentId}`;
    return [
        [connectionsRoute.GET, 'GET', 'admin/crm/accounting-connections', {}],
        [connectionsRoute.POST, 'POST', 'admin/crm/accounting-connections', {}, { provider: 'FIXTURE', connectionLabel: 'x' }],
        [connectionRoute.GET, 'GET', `admin/crm/accounting-connections/${connectionId}`, { connectionId }],
        [connectionRoute.PATCH, 'PATCH', `admin/crm/accounting-connections/${connectionId}`, { connectionId }, { expectedVersion: 1, writesEnabled: true }],
        [capabilityCheckRoute.POST, 'POST', `admin/crm/accounting-connections/${connectionId}/capability-check`, { connectionId }, { expectedVersion: 1 }],
        [accountingRoute.GET, 'GET', 'crm/finance/accounting', {}],
        [linksRoute.GET, 'GET', `crm/finance/accounting/${connectionId}/links?kind=CUSTOMER`, { connectionId }],
        [linksRoute.POST, 'POST', `crm/finance/accounting/${connectionId}/links`, { connectionId }, { kind: 'CUSTOMER', localId: 'x', externalId: '1', expectedLinkId: null, commandId: 'c1' }],
        [providerRecordsRoute.GET, 'GET', `crm/finance/accounting/${connectionId}/provider-records?kind=CUSTOMER`, { connectionId }],
        [handoffsRoute.GET, 'GET', 'crm/finance/handoffs', {}],
        [handoffsRoute.POST, 'POST', 'crm/finance/handoffs', {}, { intentIds: [intentId], commandId: 'c2', expectedContentHash: '0'.repeat(64) }],
        [handoffPreviewRoute.POST, 'POST', 'crm/finance/handoffs/preview', {}, { intentIds: [intentId] }],
        [handoffRoute.GET, 'GET', `crm/finance/handoffs/${batchId}`, { batchId }],
        [handoffDownloadRoute.GET, 'GET', `crm/finance/handoffs/${batchId}/download`, { batchId }],
        [evidenceChainRoute.GET, 'GET', 'crm/finance/evidence-chain', {}],
        [candidatesRoute.GET, 'GET', `${i}/attempts/${attemptId}/candidates`, { intentId, attemptId }],
        [balanceChecksRoute.POST, 'POST', `${i}/balance/checks`, { intentId }, { unpaid: '0', sourceTimestamp: minutesAgo(1), commandId: 'c3' }],
        [balanceRefreshRoute.POST, 'POST', `${i}/balance/refresh`, { intentId }, { commandId: 'c4' }],
        [factsRoute.POST, 'POST', `${i}/facts`, { intentId }, { kind: 'DELIVERED', code: 'EMAIL', occurredAt: minutesAgo(1), commandId: 'c5' }],
        [issueRoute.POST, 'POST', `${i}/issue`, { intentId }, { connectionId, expectedVersion: 1, commandId: 'c6' }],
        [reconcileRoute.POST, 'POST', `${i}/reconcile`, { intentId }, { attemptId, expectedVersion: 1, resolution: 'NOT_ISSUED', reasonCode: 'NOT_IN_BOOK', commandId: 'c7' }],
        [referencesRoute.POST, 'POST', `${i}/references`, { intentId }, { externalIssuer: 'x', externalReference: '1', sourceTimestamp: minutesAgo(1), expectedVersion: 1, commandId: 'c8' }],
        [reviewRoute.POST, 'POST', `${i}/review`, { intentId }, { linkId: 'x', decision: 'CONFIRM', reasonCode: 'OTHER', expectedVersion: 1, commandId: 'c9' }],
    ] as [unknown, string, string, Record<string, string>, unknown?][];
}

/** An issued entry with an unknown attempt beside it, and a handoff batch, in a workspace holding CRM. */
async function finished(tenantId: string) {
    const finance = await ctxOf(tenantId, financeOf(tenantId));
    const conn = await issuingConnection(finance);
    const issued = await issue(finance, await queued(tenantId, 'fittingId'), conn.id);
    const reading = await refreshCrmInvoiceBalance(finance, issued.intent.id, { commandId: command() });
    const handed = await queued(tenantId);
    const batch = await previewAndCommitHandoff(finance, { intentIds: [handed.id], commandId: command() });
    const csv = (await downloadCrmInvoiceHandoff(finance, batch.batch.id, { locale: 'en' })).csv;
    return { finance, conn, issued, reading, batch, csv };
}

describe('CRM held alone: the real routes', () => {
    it('refuses every P07 route to a workspace key, finance being a person’s; GRC answers 404; search carries no invoice', async () => {
        const { conn, issued, batch } = await finished(ALONE);
        const routes = p07Routes({ connectionId: conn.id, batchId: batch.batch.id, intentId: issued.intent.id, attemptId: issued.attempt.id });
        expect(routes).toHaveLength(23);
        for (const [handler, method, path, params, body] of routes) {
            const res = await call(handler, method, `/api/t/${ALONE}/${path}`, { tenantSlug: ALONE, ...params }, { key: key[ALONE], body });
            expect({ path, method, status: res.status }).toEqual({ path, method, status: 403 });
        }
        expect((await call(controlsRoute.GET, 'GET', `/api/t/${ALONE}/controls`, { tenantSlug: ALONE }, { key: key[ALONE] })).status).toBe(404);
        const found = await searchCrm(await ctxOf(ALONE, user.manager), issued.link!.externalReference);
        expect(Object.keys(found).sort()).toEqual(['accounts', 'deals', 'leads', 'people', 'query', 'truncated']);
        expect([found.accounts, found.people, found.leads, found.deals]).toEqual([[], [], [], []]);
    });
});

describe('CRM not held', () => {
    it('a workspace without CRM: every P07 route answers 404, and every P07 usecase refuses, a forged context included', async () => {
        const id = 'cmissingmissingmissing00';
        for (const [handler, method, path, params, body] of p07Routes({ connectionId: id, batchId: id, intentId: id, attemptId: id })) {
            const res = await call(handler, method, `/api/t/${LEGACY}/${path}`, { tenantSlug: LEGACY, ...params }, { key: key[LEGACY], body });
            expect({ path, method, status: res.status }).toEqual({ path, method, status: 404 });
        }
        const ctx = await ctxOf(LEGACY);
        expect(ctx.heldModules).toEqual([]);
        const forged = {
            ...ctx,
            heldModules: ['CRM'],
            appPermissions: { ...ctx.appPermissions, crm: Object.fromEntries(Object.keys(ctx.appPermissions.crm).map((x) => [x, true])) },
        } as unknown as RequestContext;
        for (const c of [ctx, forged]) {
            await refusesEveryP07Usecase(c, { connectionId: id, batchId: id, intentId: id, attemptId: id });
        }
        for (const table of ['crmAccountingConnection', 'crmInvoiceAttempt', 'crmInvoiceHandoffBatch', 'crmInvoiceBalanceObservation', 'crmAccountingFixtureInvoice'] as const) {
            expect(await (prisma[table] as unknown as { count: (a: unknown) => Promise<number> }).count({ where: { tenantId: LEGACY } })).toBe(0);
        }
        expect(await readModuleJobAdmission('CRM', { tenantId: LEGACY })).toEqual({ admitted: false, reason: 'MODULE_NOT_HELD' });
    });

    it('a workspace that switches CRM off refuses every route, usecase, export, search and job at the next request, and finds it all unchanged on its return', async () => {
        const { finance: before, conn, issued, reading, batch, csv } = await finished(SWITCHED);
        const later = new Date(Date.now() + 30 * 24 * 3_600_000);
        const chain = await getCrmInvoiceEvidenceChain(before, { now: later });
        expect(chain).toMatchObject({ status: 'COMPLETE', gaps: [{ code: 'HANDED_OFF_NO_LINK' }] });
        const ids = { connectionId: conn.id, batchId: batch.batch.id, intentId: issued.intent.id, attemptId: issued.attempt.id };

        await prisma.tenantModuleOptOut.create({ data: { tenantId: SWITCHED, module: 'CRM' } });
        try {
            // The context built while CRM was held is refused too: every usecase reads the workspace again.
            await refusesEveryP07Usecase(before, ids);
            for (const [handler, method, path, params, body] of p07Routes(ids)) {
                const res = await call(handler, method, `/api/t/${SWITCHED}/${path}`, { tenantSlug: SWITCHED, ...params }, { key: key[SWITCHED], body });
                expect({ path, method, status: res.status }).toEqual({ path, method, status: 404 });
            }
            expect(await readModuleJobAdmission('CRM', { tenantId: SWITCHED })).toEqual({ admitted: false, reason: 'MODULE_NOT_HELD' });
        } finally {
            await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: SWITCHED, module: 'CRM' } });
        }

        // Back: the invoice, its reading, the attempt and the export are as they were.
        const back = await ctxOf(SWITCHED);
        const detail = await getCrmInvoiceIntent(back, issued.intent.id);
        expect(detail.intent).toMatchObject({ status: 'LINKED', version: issued.intent.version });
        expect(detail.attempts.map((a) => [a.id, a.state])).toEqual([[issued.attempt.id, 'ACCEPTED']]);
        expect(detail.status.dimensions.payment).toMatchObject({ observationId: reading.observation!.id, unpaidMinor: 480_000 });
        expect(await getCrmInvoiceEvidenceChain(back, { now: later })).toEqual(chain);
        expect((await downloadCrmInvoiceHandoff(back, batch.batch.id, { locale: 'en' })).csv).toBe(csv);
        expect(await bookOf(conn.id)).toHaveLength(1);
        expect(await readModuleJobAdmission('CRM', { tenantId: SWITCHED })).toMatchObject({ admitted: true });
    });
});

describe('CRM beside ERP, GRC and Audit', () => {
    const grant = (module: 'CRM' | 'ERP', granted: boolean) => setOrganizationModuleGrantAsPlatform({ organizationSlug: ORG_B, module, granted });

    it('keeps an unknown request unknown, blocked and listed while ERP and then CRM are withdrawn, and after CRM is back', async () => {
        const finance = await ctxOf(BOTH);
        expect([...(finance.heldModules ?? [])].sort()).toEqual(['CRM', 'ERP']);
        const conn = await issuingConnection(finance);
        const entry = await queued(BOTH);
        mockFaults.current = { afterIssue: 'DROP_REPLY' };
        const lost = await issue(finance, entry, conn.id);
        mockFaults.current = {};
        expect(lost.attempt).toMatchObject({ state: 'UNKNOWN' });
        const row = () => prisma.crmInvoiceAttempt.findUniqueOrThrow({ where: { id: lost.attempt.id } });
        const before = await row();

        /** Unknown in the entry, refused a second request, and the first line of the chain. */
        const stillOpen = async () => {
            const now = await ctxOf(BOTH);
            const { intent, attempts } = await getCrmInvoiceIntent(now, entry.id);
            expect(intent).toMatchObject({ status: 'ISSUING', issuerConnectionId: conn.id });
            expect(attempts.map((a) => [a.id, a.effectiveState])).toEqual([[lost.attempt.id, 'UNKNOWN']]);
            await expect(issue(now, intent, conn.id)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_ATTEMPT_OPEN' } });
            await expect(previewAndCommitHandoff(now, { intentIds: [entry.id], commandId: command() }))
                .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_HANDOFF_EMPTY' } });
            const chain = await getCrmInvoiceEvidenceChain(now);
            expect(chain).toMatchObject({ status: 'COMPLETE', gaps: [{ intentId: entry.id, code: 'ATTEMPT_UNRESOLVED' }] });
            return now;
        };
        await stillOpen();
        try {
            await grant('ERP', false);
            expect((await stillOpen()).heldModules).toEqual(['CRM']);

            await grant('CRM', false);
            for (const c of [finance, await ctxOf(BOTH)]) {
                await expect(getCrmInvoiceEvidenceChain(c)).rejects.toMatchObject(notGranted);
                await expect(issue(c, lost.intent, conn.id)).rejects.toMatchObject(notGranted);
            }
            expect(await row()).toEqual(before);

            await grant('CRM', true);
            expect((await stillOpen()).heldModules).toEqual(['CRM']);
        } finally {
            await grant('CRM', true);
            await grant('ERP', true);
        }
        // Never sent twice, and the untouched attempt is still the one finance reconciles.
        expect(await row()).toEqual(before);
        expect(await bookOf(conn.id)).toHaveLength(1);
        await linkByProviderReference(await ctxOf(BOTH), entry.id, lost.attempt);
    });

    it('shows a seller no ledger, pay, compliance evidence, audit workpaper or evidence chain, though the workspace holds them all', async () => {
        const seller = await ctxOf(BOTH, user.crmOnly);
        expect([...(seller.heldModules ?? [])].sort()).toEqual(['CRM', 'ERP']);
        // They do sell here.
        await expect(createCrmAccount(seller, { name: `Клиент ${SUITE}` })).resolves.toMatchObject({ id: expect.any(String) });
        const boss = await ctxOf(BOTH);
        const surfaces: [string, (c: RequestContext) => Promise<unknown>][] = [
            ['ledger', (c) => getErpTrialBalance(c, 'cmissingmissingmissing00')],
            ['pay', (c) => readPay(c, 'cmissingmissingmissing00')],
            ['compliance evidence', (c) => listEvidence(c)],
            ['audit workpapers', (c) => listAuditWorkpaperPage(c)],
            ['evidence chain', (c) => getCrmInvoiceEvidenceChain(c)],
        ];
        const statusOf = (work: Promise<unknown>) => work.then(() => 200, (err: { status?: number }) => err.status ?? 0);
        const answers: Record<string, [number, number]> = {};
        for (const [name, read] of surfaces) answers[name] = [await statusOf(read(seller)), await statusOf(read(boss))];
        expect(answers).toEqual({
            ledger: [403, 404],
            // No role holds pay: it is a person's own grant, the owner's too.
            pay: [403, 403],
            'compliance evidence': [403, 200],
            'audit workpapers': [403, 200],
            'evidence chain': [403, 200],
        });
    });
});

/** Every P07 usecase, refused with the module gate's 404 for this context. */
async function refusesEveryP07Usecase(c: RequestContext, ids: { connectionId: string; batchId: string; intentId: string; attemptId: string }) {
    const { connectionId, batchId, intentId, attemptId } = ids;
    const refusals: [string, () => Promise<unknown>][] = [
        ['listConnections', () => listCrmAccountingConnections(c)],
        ['getConnection', () => getCrmAccountingConnection(c, connectionId)],
        ['createConnection', () => createCrmAccountingConnection(c, { provider: 'FIXTURE', connectionLabel: 'x' })],
        ['updateConnection', () => updateCrmAccountingConnection(c, connectionId, { expectedVersion: 1, writesEnabled: true })],
        ['checkConnection', () => checkCrmAccountingConnection(c, connectionId, { expectedVersion: 1 })],
        ['listLinks', () => listCrmAccountingLinks(c, connectionId, { kind: 'CUSTOMER' })],
        ['setLink', () => setCrmAccountingLink(c, connectionId, { kind: 'CUSTOMER', localId: 'x', externalId: '1', expectedLinkId: null, commandId: command() })],
        ['providerRecords', () => listCrmAccountingProviderRecords(c, connectionId, { kind: 'CUSTOMER' })],
        ['listIntents', () => listCrmInvoiceIntents(c)],
        ['evidenceChain', () => getCrmInvoiceEvidenceChain(c)],
        ['getIntent', () => getCrmInvoiceIntent(c, intentId)],
        ['preview', () => previewCrmInvoiceHandoff(c, { intentIds: [intentId] })],
        ['commit', () => commitCrmInvoiceHandoff(c, { intentIds: [intentId], commandId: command(), expectedContentHash: '0'.repeat(64) })],
        ['listHandoffs', () => listCrmInvoiceHandoffs(c)],
        ['getHandoff', () => getCrmInvoiceHandoff(c, batchId)],
        ['download', () => downloadCrmInvoiceHandoff(c, batchId, { locale: 'en' })],
        ['reference', () => recordCrmInvoiceReference(c, intentId, { externalIssuer: 'x', externalReference: '1', sourceTimestamp: minutesAgo(1), expectedVersion: 1, commandId: command() })],
        ['review', () => decideCrmInvoiceReview(c, intentId, { linkId: 'x', decision: 'CONFIRM', reasonCode: 'OTHER', expectedVersion: 1, commandId: command() })],
        ['issue', () => issueCrmInvoiceIntent(c, intentId, { connectionId, expectedVersion: 1, commandId: command() })],
        ['candidates', () => listCrmInvoiceAttemptCandidates(c, intentId, attemptId)],
        ['reconcile', () => reconcileCrmInvoiceAttempt(c, intentId, { attemptId, expectedVersion: 1, resolution: 'NOT_ISSUED', reasonCode: 'NOT_IN_BOOK', commandId: command() })],
        ['refresh', () => refreshCrmInvoiceBalance(c, intentId, { commandId: command() })],
        ['balanceCheck', () => recordCrmInvoiceBalanceCheck(c, intentId, { unpaid: '0', sourceTimestamp: minutesAgo(1), commandId: command() })],
        ['fact', () => recordCrmInvoiceFact(c, intentId, { kind: 'DELIVERED', code: 'EMAIL', occurredAt: minutesAgo(1), commandId: command() })],
        ['search', () => searchCrm(c, 'Пример')],
    ];
    for (const [name, run] of refusals) {
        const outcome = await run().then(
            () => ({ name, refused: null }),
            (e: { status?: number; details?: { reason?: string } }) => ({ name, refused: { status: e.status, reason: e.details?.reason } }),
        );
        expect(outcome).toEqual({ name, refused: { status: 404, reason: MODULE_NOT_GRANTED } });
    }
}
