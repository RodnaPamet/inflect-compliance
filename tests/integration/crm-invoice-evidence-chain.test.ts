/**
 * Roadmap F5, first and second gates — CRM: THE INVOICE EVIDENCE CHAIN, against the real
 * database with row-level security live. Finance entries are put into every
 * state the chain reads through the product's own usecases (handed off,
 * linked by hand with and without a balance check or a fact, issued through
 * the synthetic company's book with the reply lost, refused by it, never sent,
 * reconciled as not issued, a second reference put to review, one handed off whose stored PDF was then altered, and one left in
 * the queue), and the verdict is held to an ORACLE:
 * the gaps worked out independently from each entry's own detail
 * (`getCrmInvoiceIntent`) at the same instant, with zero mismatches. Also:
 * an entry refused twice is judged by its latest attempt,
 * another workspace sees nothing of it, a seller is refused, the read writes
 * nothing, a cut read lists nobody (the reconciliation's alone still lists the
 * other gaps), and the statements it sends do not grow
 * with the population.
 *
 * And the accepted quotes finance never received: with no order, with one
 * nobody confirmed, one confirmed, one whose stored content was altered, each
 * a gap 14 days after its acceptance was recorded and not before, under both
 * order policies; a lost deal, a private account and a quote whose only order
 * was cancelled are left out. Held to the quote page's own answer.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { ForbiddenError } from '@/lib/errors/types';
import { prismaTestClient } from '../helpers/db';
import { previewAndCommitHandoff } from '../helpers/crm-invoice-handoff';
import { expectedEntryGaps, expectedOfferGaps } from '../helpers/crm-evidence-chain-oracle';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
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

import { fixtureCompany } from '@/lib/crm/accounting/fixture';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { moveCrmDeal } from '@/app-layer/usecases/crm/deal-moves';
import {
    cancelCrmSalesOrder,
    confirmCrmSalesOrder,
    createCrmSalesOrder,
    getCrmOrderSettings,
    updateCrmOrderSettings,
} from '@/app-layer/usecases/crm/orders';
import { createCrmProduct } from '@/app-layer/usecases/crm/products';
import { getCrmQuoteSettings, updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import { createCrmQuote } from '@/app-layer/usecases/crm/quotes';
import { decideCrmQuoteRevision } from '@/app-layer/usecases/crm/quote-decisions';
import { getCrmInvoiceIntent, offerCrmInvoiceIntents, type CrmInvoiceIntentView } from '@/app-layer/usecases/crm/invoice-intents';
import { recordCrmInvoiceReference } from '@/app-layer/usecases/crm/invoice-links';
import {
    checkCrmAccountingConnection,
    createCrmAccountingConnection,
    updateCrmAccountingConnection,
} from '@/app-layer/usecases/crm/accounting-connections';
import { setCrmAccountingLink } from '@/app-layer/usecases/crm/accounting-links';
import { issueCrmInvoiceIntent, reconcileCrmInvoiceAttempt } from '@/app-layer/usecases/crm/invoice-issue';
import { recordCrmInvoiceBalanceCheck, recordCrmInvoiceFact } from '@/app-layer/usecases/crm/invoice-status';
import { getCrmInvoiceEvidenceChain, type CrmEvidenceChainView } from '@/app-layer/usecases/crm/invoice-evidence-chain';
import { logger } from '@/lib/observability/logger';
import { observeQueries } from '@/lib/prisma';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `cqevc-a-${SUITE}`;
const ORG_B = `cqevc-b-${SUITE}`;
const ORG_C = `cqevc-c-${SUITE}`;
/** CRM alone (EXPLICIT policy, CRM granted). */
const T1 = `cqevc-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cqevc-t2-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cqevc-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'manager' | 'seller' | 'reader' | 'owner2' | 'owner3', string> = {
    owner: '',
    manager: '',
    seller: '',
    reader: '',
    owner2: '',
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

const fixture = {
    /** €6,583.33 net at 20%: €7,900.00 gross. */
    kitchenId: '',
    /** €10,500 net at 20%: €12,600 gross. */
    officeId: '',
    /** €4,000 net at 20%: €4,800 gross (the continuity case). */
    fittingId: '',
    accountId: '',
    dealId: '',
};

const command = () => `cmd-${randomUUID()}`;
let labels = 0;
const nextLabel = () => `Book ${SUITE} ${++labels}`;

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
async function approvedQuote(ctx: RequestContext, productId = fixture.kitchenId, dealId = fixture.dealId) {
    const { detail } = await createCrmQuote(ctx, { dealId, lines: [{ productId, quantity: '1' }] });
    const q = { quoteId: detail.quote.id, revisionId: detail.current.id, hash: detail.current.contentHash };
    const { revision } = await decide(ctx, q.revisionId, 'SUBMIT', q.hash);
    expect(revision.status).toBe('APPROVED');
    return q;
}

async function acceptedQuote(ctx: RequestContext, productId = fixture.kitchenId, dealId = fixture.dealId) {
    const q = await approvedQuote(ctx, productId, dealId);
    await decide(ctx, q.revisionId, 'PRESENT', q.hash);
    const { revision } = await decide(ctx, q.revisionId, 'ACCEPT', q.hash);
    expect(revision.status).toBe('ACCEPTED');
    return q;
}

/** A queued finance entry for a fresh accepted quote. */
async function queued(productId = fixture.kitchenId): Promise<CrmInvoiceIntentView> {
    const seller = await ctxOf(T1, user.seller);
    const q = await acceptedQuote(seller, productId);
    const { rows } = await offerCrmInvoiceIntents(seller, { revisionIds: [q.revisionId] });
    expect(rows[0].outcome).toBe('CREATED');
    return rows[0].intent!;
}

/** A synthetic connection, checked, issuing turned on, and the deal's account linked to its first customer. */
async function issuingConnection(finance: RequestContext, options: { link?: boolean } = {}) {
    const created = await createCrmAccountingConnection(finance, { provider: 'FIXTURE', connectionLabel: nextLabel() });
    const checked = await checkCrmAccountingConnection(finance, created.id, { expectedVersion: created.version });
    const on = await updateCrmAccountingConnection(finance, created.id, { expectedVersion: checked.version, writesEnabled: true });
    expect(on.writesEnabled).toBe(true);
    if (options.link !== false) {
        const customer = fixtureCompany(created.id).customers[0];
        await setCrmAccountingLink(finance, created.id, {
            kind: 'CUSTOMER',
            localId: fixture.accountId,
            externalId: String(customer.id),
            expectedLinkId: null,
            commandId: command(),
        });
    }
    return on;
}

const issue = (finance: RequestContext, intent: { id: string; version: number }, connectionId: string, commandId = command()) =>
    issueCrmInvoiceIntent(finance, intent.id, { connectionId, expectedVersion: intent.version, commandId });

beforeEach(() => {
    mockFaults.current = {};
    mockPolicy.writesActive = true;
    mockPolicy.graceMs = 120_000;
});

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    orgId[ORG_A] = (await prisma.organization.create({ data: { name: ORG_A, slug: ORG_A, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_B] = (await prisma.organization.create({ data: { name: ORG_B, slug: ORG_B } })).id;
    orgId[ORG_C] = (await prisma.organization.create({ data: { name: ORG_C, slug: ORG_C } })).id;
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_A], module: 'CRM' },
            { organizationId: orgId[ORG_C], module: 'CRM' },
        ],
    });
    await prisma.tenant.create({ data: { id: T1, name: T1, slug: T1, organizationId: orgId[ORG_A] } });
    await prisma.tenant.create({ data: { id: T2, name: T2, slug: T2, organizationId: orgId[ORG_B] } });
    await prisma.tenant.create({ data: { id: T3, name: T3, slug: T3, organizationId: orgId[ORG_C] } });
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `cqevc-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQSTS ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.manager, role: Role.ADMIN },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T1, userId: user.reader, role: Role.READER },
            { tenantId: T2, userId: user.owner2, role: Role.OWNER },
            { tenantId: T3, userId: user.owner3, role: Role.OWNER },
        ],
    });

    const manager = await ctxOf(T1, user.manager);
    const settings = await getCrmQuoteSettings(manager);
    await updateCrmQuoteSettings(manager, {
        expectedVersion: settings.version,
        seller: { legalName: 'Синтетичен Продавач ЕООД', address: 'ул. Примерна 1, София', vatNumber: 'BG000000000' },
    });
    fixture.kitchenId = (await createCrmProduct(manager, {
        productName: 'Кухня по поръчка',
        unitLabel: 'бр.',
        unitPrice: '6583.33',
        taxRatePercent: '20',
    })).id;
    fixture.officeId = (await createCrmProduct(manager, {
        productName: 'Офис обзавеждане',
        unitLabel: 'бр.',
        unitPrice: '10500',
        taxRatePercent: '20',
    })).id;
    fixture.fittingId = (await createCrmProduct(manager, {
        productName: 'Монтаж',
        unitLabel: 'бр.',
        unitPrice: '4000',
        taxRatePercent: '20',
    })).id;
    const seller = await ctxOf(T1, user.seller);
    const account = await createCrmAccount(seller, { name: 'Пример Трейд ООД' });
    fixture.accountId = account.id;
    fixture.dealId = (await createCrmDeal(seller, { accountId: account.id, title: 'Fit-out', amount: '20500' })).deal.id;
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.crmSalesOrderEvent.deleteMany(inTenants);
    await prisma.crmSalesOrderLine.deleteMany(inTenants);
    await prisma.crmSalesOrder.deleteMany(inTenants);
    await prisma.crmOrderSettings.deleteMany(inTenants);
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
    const userIds = Object.values(user);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});


const DAY = 86_400_000;
/** An instant past both thresholds for everything made in this run. */
const LATER = () => new Date(Date.now() + 15 * DAY);

/** A €7,900 entry handed off to manual books. */
async function handedOff(finance: RequestContext) {
    const intent = await queued(fixture.kitchenId);
    await previewAndCommitHandoff(finance, { intentIds: [intent.id], commandId: command() });
    return (await getCrmInvoiceIntent(finance, intent.id)).intent;
}

/** A €7,900 entry handed off and linked by a typed reference. */
async function manuallyLinked(finance: RequestContext) {
    const handed = await handedOff(finance);
    const linked = await recordCrmInvoiceReference(finance, handed.id, {
        externalIssuer: 'Manual books',
        externalReference: `INV-${SUITE}-${randomUUID().slice(0, 6)}`,
        sourceTimestamp: new Date(Date.now() - 60_000).toISOString(),
        expectedVersion: handed.version,
        commandId: command(),
    });
    expect(linked.outcome).toBe('LINKED');
    return linked.intent as CrmInvoiceIntentView;
}

/**
 * Run `fn` while each entry's first stored PDF reads as altered (its file
 * record's hash changed), as the handoff and intent suites do; restored after.
 */
async function withAlteredDocuments<T>(intents: CrmInvoiceIntentView[], fn: () => Promise<T>): Promise<T> {
    const saved: { fileRecordId: string; sha256: string }[] = [];
    for (const intent of intents) {
        const doc = await prisma.crmQuoteDocument.findUniqueOrThrow({ where: { id: intent.documents[0].documentId }, select: { fileRecordId: true } });
        const file = await prisma.fileRecord.findUniqueOrThrow({ where: { id: doc.fileRecordId }, select: { sha256: true } });
        saved.push({ fileRecordId: doc.fileRecordId, sha256: file.sha256 });
        await prisma.fileRecord.update({ where: { id: doc.fileRecordId }, data: { sha256: 'f'.repeat(64) } });
    }
    try {
        return await fn();
    } finally {
        for (const f of saved) await prisma.fileRecord.update({ where: { id: f.fileRecordId }, data: { sha256: f.sha256 } });
    }
}

const key = (g: { intentId: string | null; code: string; since: string }) => `${g.intentId}|${g.code}|${g.since}`;

function complete(v: CrmEvidenceChainView) {
    if (v.status !== 'COMPLETE') throw new Error(`expected COMPLETE, got ${v.status}`);
    return v;
}

async function measure<T>(read: () => Promise<T>): Promise<{ result: T; statements: number }> {
    let statements = 0;
    const stop = observeQueries(() => {
        statements += 1;
    });
    try {
        return { result: await read(), statements };
    } finally {
        stop();
    }
}

/** Every row the chain reads, and the audit trail, as counts and versions: the read must move none of them. */
async function snapshot() {
    const where = { where: { tenantId: T1 } };
    const intents = await prisma.crmInvoiceIntent.findMany({ ...where, select: { id: true, status: true, version: true }, orderBy: { id: 'asc' } });
    return {
        intents,
        events: await prisma.crmInvoiceIntentEvent.count(where),
        links: await prisma.crmInvoiceLink.count(where),
        attempts: await prisma.crmInvoiceAttempt.count(where),
        observations: await prisma.crmInvoiceBalanceObservation.count(where),
        facts: await prisma.crmInvoiceStatusFact.count(where),
        audit: await prisma.auditLog.count(where),
    };
}

describe('the evidence chain', () => {
    it('is NOT_ASSESSED while no entry has been taken by finance, and a queued entry does not change that', async () => {
        const finance = await ctxOf(T1, user.manager);
        expect(await getCrmInvoiceEvidenceChain(finance)).toMatchObject({ status: 'NOT_ASSESSED', reason: 'NO_INTENTS_IN_CHAIN' });
        await queued();
        expect(await getCrmInvoiceEvidenceChain(finance)).toMatchObject({ status: 'NOT_ASSESSED' });
    });

    it('agrees with the oracle over every state, at once and past both thresholds, and moves nothing', async () => {
        const finance = await ctxOf(T1, user.manager);
        const fresh = await handedOff(finance);
        const bare = await manuallyLinked(finance);
        const checked = await manuallyLinked(finance);
        await recordCrmInvoiceBalanceCheck(finance, checked.id, { unpaid: '7900', sourceTimestamp: new Date(Date.now() - 60_000).toISOString(), commandId: command() });
        const delivered = await manuallyLinked(finance);
        await recordCrmInvoiceFact(finance, delivered.id, { kind: 'DELIVERED', code: 'EMAIL', occurredAt: new Date(Date.now() - 60_000).toISOString(), commandId: command() });
        // (b): a record taken back leaves nothing live; a corrected one stays live.
        const withdrawn = await manuallyLinked(finance);
        const wrong = await recordCrmInvoiceBalanceCheck(finance, withdrawn.id, { unpaid: '7900', sourceTimestamp: new Date(Date.now() - 60_000).toISOString(), commandId: command() });
        const takenBack = await recordCrmInvoiceBalanceCheck(finance, withdrawn.id, {
            correctsObservationId: wrong.observation!.id,
            correctionCode: 'ENTERED_IN_ERROR',
            note: 'Read from the wrong customer’s ledger.',
            commandId: command(),
        });
        expect(takenBack.status.dimensions.payment.state).toBe('NOT_OBSERVED');
        const retracted = await manuallyLinked(finance);
        const mistaken = await recordCrmInvoiceFact(finance, retracted.id, { kind: 'DELIVERED', code: 'EMAIL', occurredAt: new Date(Date.now() - 60_000).toISOString(), commandId: command() });
        await recordCrmInvoiceFact(finance, retracted.id, { kind: 'RETRACTED', code: 'ENTERED_IN_ERROR', retractsFactId: mistaken.fact.id, commandId: command() });
        const corrected = await manuallyLinked(finance);
        const first = await recordCrmInvoiceBalanceCheck(finance, corrected.id, { unpaid: '7900', sourceTimestamp: new Date(Date.now() - 60_000).toISOString(), commandId: command() });
        await recordCrmInvoiceBalanceCheck(finance, corrected.id, {
            unpaid: '3900',
            sourceTimestamp: new Date(Date.now() - 60_000).toISOString(),
            correctsObservationId: first.observation!.id,
            correctionCode: 'WRONG_AMOUNT',
            commandId: command(),
        });
        const reviewed = await manuallyLinked(finance);
        const differs = await recordCrmInvoiceReference(finance, reviewed.id, {
            externalIssuer: 'Manual books',
            externalReference: `INV-${SUITE}-other`,
            sourceTimestamp: new Date(Date.now() - 60_000).toISOString(),
            expectedVersion: reviewed.version,
            commandId: command(),
        });
        expect(differs.outcome).toBe('IN_REVIEW');
        const conn = await issuingConnection(finance);
        const toIssue = await queued(fixture.fittingId);
        mockFaults.current = { afterIssue: 'DROP_REPLY' };
        const lost = await issue(finance, toIssue, conn.id);
        mockFaults.current = {};
        expect(lost.attempt.state).toBe('UNKNOWN');
        // (hardening): three entries whose attempt made no invoice and nobody repeated,
        // and one refused at first and then issued on the same connection.
        const refused = await queued(fixture.fittingId);
        mockFaults.current = { status: { createInvoice: 422 } };
        expect((await issue(finance, refused, conn.id)).attempt.state).toBe('REFUSED');
        const unsent = await queued(fixture.fittingId);
        mockFaults.current = { transport: { createInvoice: 'NOT_REACHABLE' } };
        expect((await issue(finance, unsent, conn.id)).attempt.state).toBe('NOT_SENT');
        // Its own figures: the lost reply above left an invoice in the book, and one like it would keep this one unresolved.
        const notInBook = await queued(fixture.kitchenId);
        mockFaults.current = { transport: { createInvoice: 'TIMEOUT' } };
        const silent = await issue(finance, notInBook, conn.id);
        const retried = await queued(fixture.fittingId);
        mockFaults.current = { status: { createInvoice: 422 } };
        const firstTry = await issue(finance, retried, conn.id);
        mockFaults.current = {};
        expect(silent.attempt.state).toBe('UNKNOWN');
        const settled = await reconcileCrmInvoiceAttempt(finance, notInBook.id, {
            attemptId: silent.attempt.id,
            expectedVersion: silent.attempt.version,
            resolution: 'NOT_ISSUED',
            reasonCode: 'NOT_IN_BOOK',
            commandId: command(),
        });
        expect(settled.attempt.state).toBe('RESOLVED_NOT_ISSUED');
        const secondTry = await issue(finance, firstTry.intent, conn.id);
        expect(secondTry.intent.status).toBe('LINKED');

        // (second gate): an in-flight entry whose stored PDF no longer matches, and a
        // LINKED one altered the same way, which is settled and never re-priced.
        const drifted = await handedOff(finance);

        const before = await snapshot();
        await withAlteredDocuments([drifted, bare], async () => {
            expect((await getCrmInvoiceIntent(finance, drifted.id)).reconciliation.state).toBe('NEEDS_REVIEW');
            expect((await getCrmInvoiceIntent(finance, bare.id)).reconciliation.state).toBe('NEEDS_REVIEW');
            for (const now of [new Date(), LATER()]) {
                const oracle = await expectedEntryGaps(prisma, finance, now);
                const verdict = complete(await getCrmInvoiceEvidenceChain(finance, { now }));
                expect(verdict.assessed).toBe(oracle.assessed);
                const got = verdict.gaps.map(key).sort();
                const want = oracle.gaps.map(key).sort();
                expect(got.filter((g) => !want.includes(g))).toEqual([]);
                expect(want.filter((g) => !got.includes(g))).toEqual([]);
                expect(verdict.gaps.every((g) => g.quoteReference === `Q-${String(g.quoteNumber).padStart(4, '0')}`)).toBe(true);
                const reconcileGaps = verdict.gaps.filter((g) => g.code === 'REVISION_NOT_RECONCILED');
                expect(reconcileGaps.map((g) => [g.intentId, g.since, g.ageDays])).toEqual([[drifted.id, now.toISOString(), 0]]);
            }
        });
        expect(await snapshot()).toEqual(before);

        // What names each row, and the last thing confirmed about its invoice.
        const rowsNow = complete(await getCrmInvoiceEvidenceChain(finance, { now: LATER() })).gaps;
        const rowOf = (id: string) => rowsNow.find((g) => g.intentId === id)!;
        const attachedNumber = async (id: string) => (await getCrmInvoiceIntent(finance, id)).links[0];
        expect(rowsNow.every((g) => g.buyerName === 'Пример Трейд ООД' && g.mayAct && !g.lastUnread)).toBe(true);
        expect(rowOf(fresh.id)).toMatchObject({ issuer: 'MANUAL', issuerConnection: null, last: null, next: 'ATTACH_INVOICE' });
        const bareLink = await attachedNumber(bare.id);
        expect(rowOf(bare.id).last).toEqual({
            kind: 'INVOICE', issuer: 'Manual books', reference: bareLink.externalReference, inReview: false, at: bareLink.recordedAt.toISOString(),
        });
        expect(rowOf(reviewed.id).last).toMatchObject({ kind: 'INVOICE', reference: `INV-${SUITE}-other`, inReview: true });
        // An outcome nobody knows confirms nothing; a refusal and a reconciliation do.
        expect(rowOf(toIssue.id)).toMatchObject({ issuer: 'CONNECTION', issuerConnection: conn.connectionLabel, last: null, next: 'RECONCILE_ATTEMPT' });
        expect(rowOf(refused.id).last).toMatchObject({ kind: 'ATTEMPT', state: 'REFUSED' });
        expect(rowOf(notInBook.id).last).toMatchObject({ kind: 'ATTEMPT', state: 'RESOLVED_NOT_ISSUED' });

        // The oracle's answer, spelled out, so a broken oracle cannot agree with a broken chain.
        const later = complete(await getCrmInvoiceEvidenceChain(finance, { now: LATER() }));
        const codesOf = (id: string) => later.gaps.filter((g) => g.intentId === id).map((g) => g.code);
        expect(codesOf(fresh.id)).toEqual(['HANDED_OFF_NO_LINK']);
        // Restored: the drifted entry reconciles again, so only its handoff gap is left.
        expect(codesOf(drifted.id)).toEqual(['HANDED_OFF_NO_LINK']);
        expect(codesOf(bare.id)).toEqual(['LINKED_NO_RECORD']);
        expect(codesOf(checked.id)).toEqual([]);
        expect(codesOf(delivered.id)).toEqual([]);
        expect(codesOf(withdrawn.id)).toEqual(['LINKED_NO_RECORD']);
        expect(codesOf(retracted.id)).toEqual(['LINKED_NO_RECORD']);
        expect(codesOf(corrected.id)).toEqual([]);
        expect(codesOf(reviewed.id)).toEqual(['IN_REVIEW_OPEN']);
        expect(codesOf(toIssue.id)).toEqual(['ATTEMPT_UNRESOLVED']);
        expect(codesOf(refused.id)).toEqual(['ISSUING_NO_INVOICE']);
        expect(codesOf(unsent.id)).toEqual(['ISSUING_NO_INVOICE']);
        expect(codesOf(notInBook.id)).toEqual(['ISSUING_NO_INVOICE']);
        expect(codesOf(retried.id)).toEqual(['LINKED_NO_RECORD']);
        const now = complete(await getCrmInvoiceEvidenceChain(finance));
        expect(now.gaps.map((g) => g.code).sort()).toEqual(['ATTEMPT_UNRESOLVED', 'IN_REVIEW_OPEN']);
    });

    it('counts the 14 days from the LATEST attempt: one refused yesterday is not left for lost because an earlier one was', async () => {
        const finance = await ctxOf(T1, user.manager);
        const conn = await issuingConnection(finance);
        const entry = await queued(fixture.officeId);
        mockFaults.current = { status: { createInvoice: 422 } };
        const firstTry = await issue(finance, entry, conn.id);
        const secondTry = await issue(finance, firstTry.intent, conn.id);
        mockFaults.current = {};
        expect(secondTry.intent.status).toBe('ISSUING');
        const attempts = (await getCrmInvoiceIntent(finance, entry.id)).attempts;
        const [first, second] = [1, 2].map((n) => attempts.find((a) => a.attemptNumber === n)!);
        expect([first.state, second.state]).toEqual(['REFUSED', 'REFUSED']);
        const due = (a: { answeredAt: Date | null }) => a.answeredAt!.getTime() + 14 * DAY;
        // One millisecond short of the second attempt's 14 days, the first's have passed.
        const between = new Date(due(second) - 1);
        expect(due(first)).toBeLessThanOrEqual(between.getTime());

        const gapsAt = async (now: Date) =>
            complete(await getCrmInvoiceEvidenceChain(finance, { now })).gaps
                .filter((g) => g.intentId === entry.id)
                .map((g) => [g.code, g.since]);
        expect(await gapsAt(between)).toEqual([]);
        expect(await gapsAt(new Date(due(second)))).toEqual([['ISSUING_NO_INVOICE', second.answeredAt!.toISOString()]]);
    });

    it('lists nobody when a read is cut, and names the read; only the reconciliation’s cut keeps the list', async () => {
        const finance = await ctxOf(T1, user.manager);
        const v = await getCrmInvoiceEvidenceChain(finance, { now: LATER(), caps: { handedOff: 0 } });
        expect(v).toMatchObject({ status: 'INCOMPLETE', cutReads: ['handedOff'], gaps: [] });
        const links = await getCrmInvoiceEvidenceChain(finance, { now: LATER(), caps: { recordLinks: 1 } });
        expect(links).toMatchObject({ status: 'INCOMPLETE', cutReads: ['recordLinks'], gaps: [] });
        const inFlight = await prisma.crmInvoiceIntent.count({ where: { tenantId: T1, status: { in: ['HANDED_OFF', 'ISSUING', 'IN_REVIEW'] } } });
        expect(inFlight).toBeGreaterThan(1);
        // One past the cap is cut; exactly at it is not.
        const at = LATER();
        const whole = complete(await getCrmInvoiceEvidenceChain(finance, { now: at, caps: { reconcile: inFlight } }));
        // The reconciliation's cut hides its own gaps only: every other one is still listed.
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
        try {
            const cut = await getCrmInvoiceEvidenceChain(finance, { now: at, caps: { reconcile: inFlight - 1 } });
            expect(cut).toMatchObject({ status: 'PARTIAL', reconcileCut: { cap: inFlight - 1 }, assessed: whole.assessed });
            expect(cut.status === 'PARTIAL' && cut.gaps).toEqual(whole.gaps);
            expect(cut).toMatchObject({ offersCut: null });
            expect(whole.gaps.map((g) => g.code)).toEqual(expect.arrayContaining(['ATTEMPT_UNRESOLVED', 'IN_REVIEW_OPEN', 'HANDED_OFF_NO_LINK', 'ISSUING_NO_INVOICE']));
            await getCrmInvoiceEvidenceChain(finance, { now: at, caps: { issuing: 0 } });
            expect(warn.mock.calls.map(([, fields]) => fields)).toEqual([
                expect.objectContaining({ tenantId: T1, status: 'PARTIAL', cutReads: ['reconcile'], caps: { reconcile: inFlight - 1 } }),
                expect.objectContaining({ tenantId: T1, status: 'INCOMPLETE', cutReads: ['issuing'], caps: { issuing: 0 } }),
            ]);
        } finally {
            warn.mockRestore();
        }
    });

    it('reads the outstanding work, not the history: settled invoices never fill a cap', async () => {
        const finance = await ctxOf(T1, user.manager);
        // What the earlier cases left outstanding at LATER: five references to judge
        // (two bare, three with a correction or retraction), four observations and two facts.
        const caps = { recordLinks: 5, observations: 4, facts: 2 };
        const before = complete(await getCrmInvoiceEvidenceChain(finance, { now: LATER(), caps }));
        // Six more invoices, each with a live record and a few refreshes: history, not work.
        const settled: string[] = [];
        for (let i = 0; i < 6; i++) {
            const linked = await manuallyLinked(finance);
            settled.push(linked.id);
            for (const unpaid of ['7900', '3900']) {
                await recordCrmInvoiceBalanceCheck(finance, linked.id, { unpaid, sourceTimestamp: new Date(Date.now() - 60_000).toISOString(), commandId: command() });
            }
            await recordCrmInvoiceFact(finance, linked.id, { kind: 'DELIVERED', code: 'EMAIL', occurredAt: new Date(Date.now() - 60_000).toISOString(), commandId: command() });
        }
        const after = complete(await getCrmInvoiceEvidenceChain(finance, { now: LATER(), caps }));
        expect(after.assessed).toBe(before.assessed + 6);
        expect(after.gaps.filter((g) => g.intentId !== null && settled.includes(g.intentId))).toEqual([]);
        expect(after.gaps.map(key).sort()).toEqual(before.gaps.map(key).sort());
        // And the oracle still agrees at these caps.
        const oracle = await expectedEntryGaps(prisma, finance, LATER());
        expect(after.gaps.map(key).sort()).toEqual(oracle.gaps.map(key).sort());
    });

    it('sends the same statements whatever the population', async () => {
        const finance = await ctxOf(T1, user.manager);
        const first = await measure(() => getCrmInvoiceEvidenceChain(finance, { now: LATER() }));
        const assessedBefore = complete(first.result).assessed;
        await manuallyLinked(finance);
        await manuallyLinked(finance);
        await handedOff(finance);
        const second = await measure(() => getCrmInvoiceEvidenceChain(finance, { now: LATER() }));
        expect(complete(second.result).assessed).toBe(assessedBefore + 3);
        expect(second.statements).toBe(first.statements);
    });

    it('shows the balance of an invoice still attached while another number is in review, and says when it could not be read', async () => {
        const finance = await ctxOf(T1, user.manager);
        const entry = await manuallyLinked(finance);
        const put = await recordCrmInvoiceReference(finance, entry.id, {
            externalIssuer: 'Manual books',
            externalReference: `INV-${SUITE}-second`,
            sourceTimestamp: new Date(Date.now() - 60_000).toISOString(),
            expectedVersion: entry.version,
            commandId: command(),
        });
        expect(put.outcome).toBe('IN_REVIEW');
        // Recorded while it was still linked, and read back in after the number went to review.
        const link = await prisma.crmInvoiceLink.findFirstOrThrow({ where: { intentId: entry.id, state: 'EFFECTIVE' }, select: { id: true } });
        const observedAt = new Date(Date.now() + 60_000);
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.crmInvoiceBalanceObservation.create({
                data: {
                    tenantId: T1, intentId: entry.id, linkId: link.id, observationSource: 'FINANCE_CHECK', currency: 'EUR',
                    amountMinor: 790_000, unpaidMinor: 0, sourceTimestamp: observedAt, observedAt, recordedByUserId: user.manager,
                    commandId: command(), commandFingerprint: 'a'.repeat(64),
                },
            });
        });
        const rowAt = async (caps = {}) => {
            const v = await getCrmInvoiceEvidenceChain(finance, { caps });
            return complete(v).gaps.find((g) => g.intentId === entry.id && g.code === 'IN_REVIEW_OPEN');
        };
        expect(await rowAt()).toMatchObject({ last: { kind: 'BALANCE', state: 'PAID', at: observedAt.toISOString() }, lastUnread: false });
        expect(await rowAt({ observations: 0 })).toMatchObject({ last: null, lastUnread: true });
    });

    it('shows another workspace nothing of it', async () => {
        const other = await ctxOf(T3, user.owner3);
        expect(await getCrmInvoiceEvidenceChain(other, { now: LATER() })).toMatchObject({ status: 'NOT_ASSESSED' });
    });

    it('is finance’s alone: a seller and a key are refused', async () => {
        const seller = await ctxOf(T1, user.seller);
        await expect(getCrmInvoiceEvidenceChain(seller)).rejects.toBeInstanceOf(ForbiddenError);
        await expect(getCrmInvoiceEvidenceChain(seller)).rejects.toMatchObject({ status: 403, details: { reason: 'CRM_FINANCE_REVIEW_REQUIRED' } });
        const finance = await ctxOf(T1, user.manager);
        await expect(getCrmInvoiceEvidenceChain({ ...finance, apiKeyId: 'key-1' })).rejects.toMatchObject({
            status: 403,
            details: { reason: 'CRM_FINANCE_NEEDS_A_PERSON' },
        });
        const owner2 = await ctxOf(T2, user.owner2);
        await expect(getCrmInvoiceEvidenceChain(owner2)).rejects.toMatchObject({ status: 404 });
    });
});

describe('accepted quotes finance never received', () => {
    interface Made { quoteId: string; revisionId: string; hash: string }
    const made: Record<'plain' | 'draft' | 'confirmed' | 'cancelled' | 'reopened' | 'altered', Made> = {} as never;
    let lost: Made;
    let priv: Made;
    let finance: RequestContext;
    let seller: RequestContext;

    const orderFor = async (q: Made) => (await createCrmSalesOrder(seller, { revisionId: q.revisionId, createKey: command() })).order!.order;
    const confirm = (order: { id: string; version: number }) =>
        confirmCrmSalesOrder(seller, order.id, { channel: 'EMAIL', confirmedAt: new Date().toISOString(), expectedVersion: order.version, commandId: command() });
    const cancel = (order: { id: string; version: number }) =>
        cancelCrmSalesOrder(seller, order.id, { reasonCode: 'CUSTOMER_REQUEST', expectedVersion: order.version, commandId: command() });

    /** Accepted-quote gaps at `now`, by quote. */
    async function offersAt(now: Date, ctx = finance) {
        const v = await getCrmInvoiceEvidenceChain(ctx, { now });
        return new Map(complete(v).gaps.filter((g) => g.code === 'ACCEPTED_NOT_OFFERED').map((g) => [g.quoteId!, g]));
    }

    async function agreesWithTheOracle(now: Date) {
        const oracle = await expectedOfferGaps(prisma, finance, now);
        const verdict = complete(await getCrmInvoiceEvidenceChain(finance, { now }));
        expect(verdict.openOffers).toBe(oracle.open);
        expect(Object.fromEntries(verdict.gaps.filter((g) => g.quoteId).map((g) => [g.quoteId, g.next]))).toEqual(oracle.out);
        return oracle;
    }

    beforeAll(async () => {
        finance = await ctxOf(T1, user.manager);
        seller = await ctxOf(T1, user.seller);
        for (const name of ['plain', 'draft', 'confirmed', 'cancelled', 'reopened', 'altered'] as const) made[name] = await acceptedQuote(seller);
        await orderFor(made.draft);
        await confirm(await orderFor(made.confirmed));
        await cancel(await orderFor(made.cancelled));
        await cancel(await orderFor(made.reopened));
        await orderFor(made.reopened);

        const lostDeal = (await createCrmDeal(seller, { accountId: fixture.accountId, title: 'Lost after all', amount: '100' })).deal;
        lost = await acceptedQuote(seller, fixture.kitchenId, lostDeal.id);
        const lostStage = await prisma.crmStage.findFirstOrThrow({ where: { tenantId: T1, pipelineId: lostDeal.pipelineId, kind: 'LOST' }, select: { id: true } });
        const version = (await prisma.crmDeal.findUniqueOrThrow({ where: { id: lostDeal.id }, select: { version: true } })).version;
        await moveCrmDeal(seller, lostDeal.id, { toStageId: lostStage.id, expectedVersion: version, commandId: randomUUID(), lostReason: 'PRICE' });

        const own = await createCrmAccount(seller, { name: 'Личен Клиент ЕООД', visibility: 'PRIVATE' });
        const ownDeal = (await createCrmDeal(seller, { accountId: own.id, title: 'Private', amount: '100' })).deal;
        priv = await acceptedQuote(seller, fixture.kitchenId, ownDeal.id);

        // The revision's stored content no longer checks out: a line altered behind the triggers.
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`UPDATE "CrmQuoteLine" SET "unitPrice" = '1999' WHERE "revisionId" = $1`, made.altered.revisionId);
        });
    });

    it('lists each after 14 days whatever stops it, names the step, and leaves out only what somebody ended or finance may not see', async () => {
        await agreesWithTheOracle(LATER());
        expect((await agreesWithTheOracle(new Date())).out).toEqual({});

        const listed = await offersAt(LATER());
        const steps = Object.fromEntries(Object.entries(made).map(([name, q]) => [name, listed.get(q.quoteId)?.next ?? null]));
        expect(steps).toEqual({
            plain: 'OFFER_TO_FINANCE',
            draft: 'CONFIRM_ORDER',
            confirmed: 'OFFER_TO_FINANCE',
            cancelled: null,
            reopened: 'CONFIRM_ORDER',
            altered: 'CHECK_QUOTE',
        });
        expect(listed.has(lost.quoteId)).toBe(false);
        expect(listed.has(priv.quoteId)).toBe(false);
        expect(listed.get(made.plain.quoteId)).toMatchObject({
            intentId: null, status: 'ACCEPTED', buyerName: 'Пример Трейд ООД', issuer: null, last: null, orderReference: null, mayAct: true,
        });
        expect(listed.get(made.draft.quoteId)!.orderReference).toMatch(/^SO-\d{4}$/);
    });

    it('counts the 14 days from when the acceptance was recorded, to the millisecond', async () => {
        const { statusChangedAt } = await prisma.crmQuoteRevision.findUniqueOrThrow({ where: { id: made.plain.revisionId }, select: { statusChangedAt: true } });
        const due = statusChangedAt.getTime() + 14 * DAY;
        expect((await offersAt(new Date(due - 1))).has(made.plain.quoteId)).toBe(false);
        expect((await offersAt(new Date(due))).get(made.plain.quoteId)).toMatchObject({ since: statusChangedAt.toISOString(), ageDays: 14 });
    });

    it('where an order is required, waits for the order to be opened or confirmed, and still lists every one', async () => {
        const settings = await getCrmOrderSettings(finance);
        const required = await updateCrmOrderSettings(finance, { orderPolicy: 'ORDER_REQUIRED', expectedVersion: settings.version, reviewedOpenOrders: settings.openOrders });
        try {
            await agreesWithTheOracle(LATER());
            const listed = await offersAt(LATER());
            expect(listed.get(made.plain.quoteId)?.next).toBe('OPEN_ORDER');
            expect(listed.get(made.draft.quoteId)?.next).toBe('CONFIRM_ORDER');
            expect(listed.get(made.confirmed.quoteId)?.next).toBe('OFFER_TO_FINANCE');
            // Ended by its cancelled order, though the finance queue itself would answer "open an order".
            expect(listed.has(made.cancelled.quoteId)).toBe(false);
        } finally {
            const now = await getCrmOrderSettings(finance);
            await updateCrmOrderSettings(finance, { orderPolicy: 'DIRECT', expectedVersion: required.version, reviewedOpenOrders: now.openOrders });
        }
    });

    it('says who takes the step when the finance reviewer may not work the deal', async () => {
        const reviewer: RequestContext = { ...finance, appPermissions: { ...finance.appPermissions, crm: { ...finance.appPermissions.crm, team_manage: false } } };
        expect((await offersAt(LATER(), reviewer)).get(made.plain.quoteId)).toMatchObject({ next: 'OFFER_TO_FINANCE', mayAct: false });
    });

    it('past its limit lists the oldest, names the cut, and hides no other gap', async () => {
        const at = LATER();
        const whole = complete(await getCrmInvoiceEvidenceChain(finance, { now: at }));
        const offers = whole.gaps.filter((g) => g.code === 'ACCEPTED_NOT_OFFERED');
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
        try {
            const cut = await getCrmInvoiceEvidenceChain(finance, { now: at, caps: { offers: 1 } });
            expect(cut).toMatchObject({ status: 'PARTIAL', reconcileCut: null, offersCut: { cap: 1 }, openOffers: whole.openOffers });
            expect(cut.status === 'PARTIAL' && cut.gaps).toEqual(whole.gaps.filter((g) => g.code !== 'ACCEPTED_NOT_OFFERED' || g === offers[0]));
            expect(warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ status: 'PARTIAL', cutReads: ['offers'], caps: { offers: 1 } }));
        } finally {
            warn.mockRestore();
        }
    });

    it('sends the same statements however many wait, and drops one once it is offered', async () => {
        const first = await measure(() => getCrmInvoiceEvidenceChain(finance, { now: LATER() }));
        await acceptedQuote(seller);
        await acceptedQuote(seller);
        const second = await measure(() => getCrmInvoiceEvidenceChain(finance, { now: LATER() }));
        expect(complete(second.result).openOffers).toBe(complete(first.result).openOffers + 2);
        expect(second.statements).toBe(first.statements);

        const { rows } = await offerCrmInvoiceIntents(seller, { revisionIds: [made.plain.revisionId] });
        expect(rows[0].outcome).toBe('CREATED');
        expect((await offersAt(LATER())).has(made.plain.quoteId)).toBe(false);
        await agreesWithTheOracle(LATER());
    });
});
