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
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { ForbiddenError } from '@/lib/errors/types';
import { prismaTestClient } from '../helpers/db';
import { previewAndCommitHandoff } from '../helpers/crm-invoice-handoff';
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
async function approvedQuote(ctx: RequestContext, productId = fixture.kitchenId) {
    const { detail } = await createCrmQuote(ctx, { dealId: fixture.dealId, lines: [{ productId, quantity: '1' }] });
    const q = { quoteId: detail.quote.id, revisionId: detail.current.id, hash: detail.current.contentHash };
    const { revision } = await decide(ctx, q.revisionId, 'SUBMIT', q.hash);
    expect(revision.status).toBe('APPROVED');
    return q;
}

async function acceptedQuote(ctx: RequestContext, productId = fixture.kitchenId) {
    const q = await approvedQuote(ctx, productId);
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

const DAY_MS = DAY;
interface ExpectedGap { intentId: string; code: string; since: string }

/**
 * The oracle: every gap, worked out from each entry's own detail at `now`,
 * independently of the evidence chain's reads and of its pure core.
 */
async function expectedGaps(finance: RequestContext, now: Date): Promise<{ assessed: number; gaps: ExpectedGap[] }> {
    const rows = await prisma.crmInvoiceIntent.findMany({ where: { tenantId: T1 }, select: { id: true } });
    const gaps: ExpectedGap[] = [];
    let assessed = 0;
    for (const { id } of rows) {
        const d = await getCrmInvoiceIntent(finance, id);
        const status = d.intent.status;
        if (status === 'QUEUED' || status === 'HELD') continue;
        assessed += 1;
        const oldest = (dates: Date[]) => dates.sort((a, b) => a.getTime() - b.getTime())[0];
        const open = d.attempts.filter((a) => a.state === 'UNKNOWN' || (a.state === 'DISPATCHING' && now.getTime() - a.dispatchedAt.getTime() >= 120_000));
        if (open.length) gaps.push({ intentId: id, code: 'ATTEMPT_UNRESOLVED', since: oldest(open.map((a) => a.dispatchedAt)).toISOString() });
        const openNow = d.attempts.some((a) => a.state === 'UNKNOWN' || a.state === 'DISPATCHING');
        if (status === 'ISSUING' && !openNow) {
            const last = [...d.attempts].sort((a, b) => b.attemptNumber - a.attemptNumber)[0];
            const settled = (last.resolvedAt ?? last.answeredAt)!;
            if (now.getTime() - settled.getTime() >= 14 * DAY_MS) gaps.push({ intentId: id, code: 'ISSUING_NO_INVOICE', since: settled.toISOString() });
        }
        const review = d.links.filter((l) => l.state === 'IN_REVIEW');
        if (review.length) gaps.push({ intentId: id, code: 'IN_REVIEW_OPEN', since: oldest(review.map((l) => l.recordedAt)).toISOString() });
        const effective = d.links.filter((l) => l.state === 'EFFECTIVE');
        if (status === 'HANDED_OFF' && effective.length === 0) {
            const handed = d.events.find((e) => e.kind === 'HANDED_OFF')!.createdAt;
            if (now.getTime() - handed.getTime() >= 14 * DAY_MS) gaps.push({ intentId: id, code: 'HANDED_OFF_NO_LINK', since: handed.toISOString() });
        }
        if (status === 'LINKED') {
            const link = effective[0];
            const dims = d.status.dimensions;
            const nothingRecorded = dims.payment.state === 'NOT_OBSERVED'
                && dims.delivery.state === 'NOT_RECORDED' && dims.void.state === 'NOT_VOID' && dims.dispute.state === 'NONE';
            if (link && now.getTime() - link.recordedAt.getTime() >= 7 * DAY_MS && nothingRecorded) {
                gaps.push({ intentId: id, code: 'LINKED_NO_RECORD', since: link.recordedAt.toISOString() });
            }
        }
        // In flight only: a LINKED entry is settled and never re-priced, whatever its reconciliation reads.
        if ((status === 'HANDED_OFF' || status === 'ISSUING' || status === 'IN_REVIEW') && d.reconciliation.state === 'NEEDS_REVIEW') {
            gaps.push({ intentId: id, code: 'REVISION_NOT_RECONCILED', since: now.toISOString() });
        }
    }
    return { assessed, gaps };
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

const key = (g: { intentId: string; code: string; since: string }) => `${g.intentId}|${g.code}|${g.since}`;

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
                const oracle = await expectedGaps(finance, now);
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
        expect(after.gaps.filter((g) => settled.includes(g.intentId))).toEqual([]);
        expect(after.gaps.map(key).sort()).toEqual(before.gaps.map(key).sort());
        // And the oracle still agrees at these caps.
        const oracle = await expectedGaps(finance, LATER());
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
