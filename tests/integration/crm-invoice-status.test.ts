/**
 * P07.3b — CRM: AN ISSUED INVOICE'S BALANCE AND STANDING (Inflect Business),
 * against the real database with row-level security live and the synthetic
 * test company's book kept in the database. No accounting provider is
 * contacted: a real provider gets the unreachable transport, and the
 * synthetic book's closing operations are scripted per test.
 *
 * The rules this part carries: one €4,800 invoice reads unpaid, then partly
 * paid after €1,800, then paid after €3,000 more, and partly paid again when a
 * payment is reversed, each reading kept with its time and source and none of
 * it issuing anything again; a book that cannot be read or answers another
 * amount records nothing and leaves the last reading, which turns stale and
 * never reads as zero; an invoice recorded by hand is never read from a book,
 * and finance records and corrects its own checks, the corrected one kept;
 * delivery, void and dispute are facts of their own, in an order that
 * happened, retracted rather than rewritten; a replay records nothing more;
 * only finance, in a workspace holding CRM, records any of it, while a seller
 * sees the dimensions without the history; and the database keeps every row
 * written once and about the entry's effective invoice.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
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
import { createCrmQuote, getCrmQuote } from '@/app-layer/usecases/crm/quotes';
import { decideCrmQuoteRevision } from '@/app-layer/usecases/crm/quote-decisions';
import { getCrmInvoiceIntent, offerCrmInvoiceIntents, type CrmInvoiceIntentView } from '@/app-layer/usecases/crm/invoice-intents';
import { recordCrmInvoiceReference } from '@/app-layer/usecases/crm/invoice-links';
import {
    checkCrmAccountingConnection,
    createCrmAccountingConnection,
    updateCrmAccountingConnection,
} from '@/app-layer/usecases/crm/accounting-connections';
import { setCrmAccountingLink } from '@/app-layer/usecases/crm/accounting-links';
import { issueCrmInvoiceIntent } from '@/app-layer/usecases/crm/invoice-issue';
import {
    recordCrmInvoiceBalanceCheck,
    recordCrmInvoiceFact,
    refreshCrmInvoiceBalance,
} from '@/app-layer/usecases/crm/invoice-status';
import { CRM_INVOICE_BALANCE_STALE_MS } from '@/lib/crm/invoice-status';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `cqsts-a-${SUITE}`;
const ORG_B = `cqsts-b-${SUITE}`;
const ORG_C = `cqsts-c-${SUITE}`;
/** CRM alone (EXPLICIT policy, CRM granted). */
const T1 = `cqsts-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cqsts-t2-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cqsts-t3-${SUITE}`;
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

/** The synthetic book of one connection, oldest first. */
const bookOf = (connectionId: string) =>
    prisma.crmAccountingFixtureInvoice.findMany({ where: { tenantId: T1, connectionId }, orderBy: { bookNumber: 'asc' } });

const issue = (finance: RequestContext, intent: { id: string; version: number }, connectionId: string, commandId = command()) =>
    issueCrmInvoiceIntent(finance, intent.id, { connectionId, expectedVersion: intent.version, commandId });

/** Run raw SQL as the application role, inside one tenant, so the triggers and RLS both apply. */
async function asAppUser<T>(tenantId: string, fn: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<T>): Promise<T> {
    return prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL ROLE app_user`);
        await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', $1, true)`, tenantId);
        await tx.$executeRawUnsafe(`SELECT set_config('app.held_modules', 'CRM', true)`);
        return fn(tx);
    });
}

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
        const email = `cqsts-${k}-${SUITE}@example.test`;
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

/** An accepted €4,800 quote issued through a fresh synthetic connection: the entry LINKED to the book's invoice. */
async function issuedFitting() {
    const finance = await ctxOf(T1, user.manager);
    const conn = await issuingConnection(finance);
    const intent = await queued(fixture.fittingId);
    const done = await issue(finance, intent, conn.id);
    expect(done.intent.status).toBe('LINKED');
    return { finance, conn, intent: done.intent, link: done.link!, invoiceId: done.link!.providerInvoiceId! };
}

/** What the synthetic book's closing operations answer next, for invoice `invoiceId`. */
function closingAnswer(invoiceId: string, unpaid: string, operations: number, over: Record<string, unknown> = {}): FixtureFaults {
    return {
        body: {
            closing: {
                data: {
                    invoice_id: invoiceId,
                    currency_code: 'EUR',
                    amount: '4800.00',
                    unpaid_amount: unpaid,
                    closing_operations: Array.from({ length: operations }, (_, i) => ({ id: i + 1 })),
                    ...over,
                },
            },
        },
    };
}

/** A €7,900 entry handed off to manual books and linked by a typed reference. */
async function manuallyLinked(finance: RequestContext) {
    const intent = await queued(fixture.kitchenId);
    await previewAndCommitHandoff(finance, { intentIds: [intent.id], commandId: command() });
    const handed = (await getCrmInvoiceIntent(finance, intent.id)).intent;
    const linked = await recordCrmInvoiceReference(finance, intent.id, {
        externalIssuer: 'Manual books',
        externalReference: `INV-${SUITE}-${randomUUID().slice(0, 6)}`,
        sourceTimestamp: new Date(Date.now() - 60_000).toISOString(),
        expectedVersion: handed.version,
        commandId: command(),
    });
    expect(linked.outcome).toBe('LINKED');
    return linked.intent as CrmInvoiceIntentView;
}

const refresh = (ctx: RequestContext, intentId: string, commandId = command()) => refreshCrmInvoiceBalance(ctx, intentId, { commandId });

describe('reading the balance from the book that issued it', () => {
    it('follows one €4,800 invoice through €1,800 and €3,000 settled, and a reversed payment, issuing nothing again', async () => {
        const { finance, conn, intent, link, invoiceId } = await issuedFitting();
        const before = await getCrmInvoiceIntent(finance, intent.id);
        expect(before.status.dimensions).toMatchObject({ issued: 'ISSUED', payment: { state: 'NOT_OBSERVED', unpaidMinor: null } });
        expect(before.can).toMatchObject({ refreshBalance: true, recordBalance: true, recordFact: true, issue: false });

        // The synthetic book's own answer: nothing settled yet.
        const first = await refresh(finance, intent.id);
        expect(first).toMatchObject({ outcome: 'RECORDED', replayed: false });
        expect(first.observation).toMatchObject({
            source: 'CONNECTION_READ', connectionId: conn.id, linkId: link.id, currency: 'EUR',
            amountMinor: 480_000, unpaidMinor: 480_000, operationCount: 0,
        });
        expect(first.status.dimensions.payment).toMatchObject({ state: 'UNPAID', settledMinor: 0, stale: false });

        mockFaults.current = closingAnswer(invoiceId, '3000.00', 1);
        const partly = await refresh(finance, intent.id);
        expect(partly.status.dimensions.payment).toMatchObject({ state: 'PARTIAL', unpaidMinor: 300_000, settledMinor: 180_000 });
        expect(partly.observation!.operationCount).toBe(1);

        mockFaults.current = closingAnswer(invoiceId, '0.00', 2);
        const paid = await refresh(finance, intent.id);
        expect(paid.status.dimensions.payment).toMatchObject({ state: 'PAID', unpaidMinor: 0, settledMinor: 480_000 });

        // The €3,000 payment is reversed in the book: partly paid again, and nothing is reissued.
        mockFaults.current = closingAnswer(invoiceId, '3000.00', 3);
        const reversed = await refresh(finance, intent.id);
        expect(reversed.status.dimensions.payment).toMatchObject({ state: 'PARTIAL', unpaidMinor: 300_000, settledMinor: 180_000 });
        expect(reversed.status.history!.observations.map((o) => o.unpaidMinor)).toEqual([300_000, 0, 300_000, 480_000]);
        expect(reversed.status.history!.observations.every((o) => o.sourceTimestamp !== null && o.source === 'CONNECTION_READ')).toBe(true);

        expect(await bookOf(conn.id)).toHaveLength(1);
        expect(await prisma.crmInvoiceAttempt.count({ where: { tenantId: T1, intentId: intent.id } })).toBe(1);
        expect(await prisma.crmInvoiceLink.count({ where: { tenantId: T1, intentId: intent.id } })).toBe(1);
        const detail = await getCrmInvoiceIntent(finance, intent.id);
        expect(detail.intent).toMatchObject({ status: 'LINKED', version: intent.version });
        expect(detail.can.issue).toBe(false);
    });

    it('records nothing when the book cannot be read or answers another amount, and keeps the last reading', async () => {
        const { finance, intent, invoiceId } = await issuedFitting();
        mockFaults.current = closingAnswer(invoiceId, '3000.00', 1);
        const kept = await refresh(finance, intent.id);
        const keptId = kept.observation!.id;

        for (const [faults, outcome, reason] of [
            [{ transport: { closing: 'TIMEOUT' } }, 'UNREADABLE', 'TIMEOUT'],
            [{ status: { closing: 503 } }, 'UNREADABLE', 'UNAVAILABLE'],
            [{ text: ['closing'] }, 'UNREADABLE', 'UNEXPECTED_SHAPE'],
            [closingAnswer(invoiceId, '4900.00', 1), 'UNREADABLE', 'UNEXPECTED_SHAPE'],
            [closingAnswer(invoiceId, '0.00', 1, { amount: '4700.00' }), 'MISMATCH', 'AMOUNT_MISMATCH'],
            [closingAnswer(invoiceId, '0.00', 1, { currency_code: 'BGN' }), 'MISMATCH', 'CURRENCY_MISMATCH'],
            [closingAnswer('999999999', '0.00', 1), 'UNREADABLE', 'UNEXPECTED_SHAPE'],
        ] as const) {
            mockFaults.current = faults as FixtureFaults;
            const result = await refresh(finance, intent.id);
            expect([result.outcome, result.reason, result.observation]).toEqual([outcome, reason, null]);
            expect(result.status.dimensions.payment).toMatchObject({ state: 'PARTIAL', observationId: keptId, unpaidMinor: 300_000 });
        }
        expect(await prisma.crmInvoiceBalanceObservation.count({ where: { tenantId: T1, intentId: intent.id } })).toBe(1);
        expect(await prisma.auditLog.count({ where: { tenantId: T1, entityId: intent.id, action: 'CRM_INVOICE_BALANCE_UNREADABLE' } })).toBe(5);
        expect(await prisma.auditLog.count({ where: { tenantId: T1, entityId: intent.id, action: 'CRM_INVOICE_BALANCE_MISMATCH' } })).toBe(2);

        // A day later the reading stands, stale, with its figures: never zero, never dropped.
        await prisma.$executeRawUnsafe(
            `ALTER TABLE "CrmInvoiceBalanceObservation" DISABLE TRIGGER crm_invoice_balance_observation_guard`,
        );
        try {
            await prisma.crmInvoiceBalanceObservation.update({
                where: { id: keptId },
                data: { sourceTimestamp: new Date(Date.now() - CRM_INVOICE_BALANCE_STALE_MS - 60_000) },
            });
        } finally {
            await prisma.$executeRawUnsafe(
                `ALTER TABLE "CrmInvoiceBalanceObservation" ENABLE TRIGGER crm_invoice_balance_observation_guard`,
            );
        }
        const later = await getCrmInvoiceIntent(finance, intent.id);
        expect(later.status.dimensions.payment).toMatchObject({ state: 'PARTIAL', stale: true, unpaidMinor: 300_000 });
    });

    it('replays a refresh by its command and refuses the command for another step', async () => {
        const { finance, intent, invoiceId } = await issuedFitting();
        const cmd = command();
        const first = await refresh(finance, intent.id, cmd);
        mockFaults.current = closingAnswer(invoiceId, '0.00', 2);
        const again = await refresh(finance, intent.id, cmd);
        expect(again).toMatchObject({ replayed: true, observation: { id: first.observation!.id, unpaidMinor: 480_000 } });
        await expect(refresh(await ctxOf(T1, user.owner), intent.id, cmd)).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_INVOICE_BALANCE_COMMAND_REUSED' },
        });
        await expect(recordCrmInvoiceBalanceCheck(finance, intent.id, {
            unpaid: '0', sourceTimestamp: new Date().toISOString(), commandId: cmd,
        })).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_BALANCE_COMMAND_REUSED' } });
        expect(await prisma.crmInvoiceBalanceObservation.count({ where: { tenantId: T1, intentId: intent.id } })).toBe(1);
    });

    it('never reads an invoice recorded by hand from a book, nor an entry with no invoice', async () => {
        const finance = await ctxOf(T1, user.manager);
        const manual = await manuallyLinked(finance);
        const detail = await getCrmInvoiceIntent(finance, manual.id);
        expect(detail.can).toMatchObject({ refreshBalance: false, recordBalance: true, recordFact: true });
        await expect(refresh(finance, manual.id)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_BALANCE_NOT_CONNECTED' } });
        const waiting = await queued();
        expect((await getCrmInvoiceIntent(finance, waiting.id)).status.dimensions).toMatchObject({
            issued: 'NOT_ISSUED',
            payment: { state: 'NOT_OBSERVED' },
        });
        await expect(refresh(finance, waiting.id)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_NOT_LINKED' } });
        await expect(recordCrmInvoiceFact(finance, waiting.id, {
            kind: 'DELIVERED', code: 'EMAIL', occurredAt: new Date().toISOString(), commandId: command(),
        })).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_NOT_LINKED' } });
    });
});

describe('finance’s own checks', () => {
    it('records a check from finance’s books and corrects it, keeping the corrected one', async () => {
        const finance = await ctxOf(T1, user.manager);
        const manual = await manuallyLinked(finance);
        const when = new Date(Date.now() - 3_600_000).toISOString();
        const check = await recordCrmInvoiceBalanceCheck(finance, manual.id, { unpaid: '4900', sourceTimestamp: when, commandId: command() });
        expect(check.observation).toMatchObject({ source: 'FINANCE_CHECK', connectionId: null, amountMinor: 790_000, unpaidMinor: 490_000 });
        expect(check.status.dimensions.payment).toMatchObject({ state: 'PARTIAL', source: 'FINANCE_CHECK', settledMinor: 300_000 });

        await expect(recordCrmInvoiceBalanceCheck(finance, manual.id, { unpaid: '7900.01', sourceTimestamp: when, commandId: command() }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_INVOICE_BALANCE_UNPAID' } });
        await expect(recordCrmInvoiceBalanceCheck(finance, manual.id, { unpaid: '1.001', sourceTimestamp: when, commandId: command() }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_INVOICE_BALANCE_UNPAID' } });

        const fixed = await recordCrmInvoiceBalanceCheck(finance, manual.id, {
            unpaid: '3900',
            sourceTimestamp: when,
            correctsObservationId: check.observation!.id,
            correctionCode: 'WRONG_AMOUNT',
            commandId: command(),
        });
        expect(fixed.status.dimensions.payment).toMatchObject({ state: 'PARTIAL', unpaidMinor: 390_000, observationId: fixed.observation!.id });
        expect(fixed.status.history!.observations.find((o) => o.id === check.observation!.id)).toMatchObject({ correctedById: fixed.observation!.id });
        // A check is corrected once; a corrected one is not corrected again.
        await expect(recordCrmInvoiceBalanceCheck(finance, manual.id, {
            unpaid: '0', sourceTimestamp: when, correctsObservationId: check.observation!.id, correctionCode: 'WRONG_DATE', commandId: command(),
        })).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_BALANCE_NOT_CORRECTABLE' } });

        const withdrawn = await recordCrmInvoiceBalanceCheck(finance, manual.id, {
            correctsObservationId: fixed.observation!.id,
            correctionCode: 'ENTERED_IN_ERROR',
            note: 'Read from the wrong customer’s ledger.',
            commandId: command(),
        });
        expect(withdrawn.observation).toMatchObject({ amountMinor: null, unpaidMinor: null, sourceTimestamp: null, note: 'Read from the wrong customer’s ledger.' });
        expect(withdrawn.status.dimensions.payment.state).toBe('NOT_OBSERVED');
        expect(withdrawn.status.history!.observations).toHaveLength(3);
        // A withdrawal cannot itself be corrected, and a connection read never is.
        await expect(recordCrmInvoiceBalanceCheck(finance, manual.id, {
            unpaid: '0', sourceTimestamp: when, correctsObservationId: withdrawn.observation!.id, correctionCode: 'OTHER', note: 'x', commandId: command(),
        })).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_BALANCE_NOT_CORRECTABLE' } });
        const { intent: issued, finance: f2 } = await issuedFitting();
        const read = await refresh(f2, issued.id);
        await expect(recordCrmInvoiceBalanceCheck(f2, issued.id, {
            unpaid: '0', sourceTimestamp: when, correctsObservationId: read.observation!.id, correctionCode: 'WRONG_AMOUNT', commandId: command(),
        })).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_BALANCE_NOT_CORRECTABLE' } });
        await expect(recordCrmInvoiceBalanceCheck(f2, issued.id, {
            unpaid: '0', sourceTimestamp: when, correctsObservationId: check.observation!.id, correctionCode: 'WRONG_AMOUNT', commandId: command(),
        })).rejects.toMatchObject({ status: 404, details: { reason: 'CRM_INVOICE_BALANCE_NOT_FOUND' } });
        // The note is encrypted at rest and in no audit row.
        const stored = await prisma.$queryRawUnsafe<{ observationNote: string }[]>(
            `SELECT "observationNote" FROM "CrmInvoiceBalanceObservation" WHERE "id" = $1`,
            withdrawn.observation!.id,
        );
        expect(stored[0].observationNote).toMatch(/^v[12]:/);
        const audit = await prisma.auditLog.findMany({ where: { tenantId: T1, entityId: manual.id }, select: { detailsJson: true } });
        expect(JSON.stringify(audit)).not.toContain('wrong customer');
    });
});

describe('delivery, void and dispute', () => {
    it('records each as its own fact, in an order that happened, and retracts rather than rewrites', async () => {
        const { finance, intent } = await issuedFitting();
        const now = () => new Date(Date.now() - 60_000).toISOString();
        const fact = (kind: string, code: string, extra: Record<string, unknown> = {}) =>
            recordCrmInvoiceFact(finance, intent.id, { kind, code, occurredAt: now(), commandId: command(), ...extra });

        const delivered = await fact('DELIVERED', 'EMAIL');
        expect(delivered.status.dimensions).toMatchObject({ delivery: { state: 'DELIVERED', code: 'EMAIL' }, dispute: { state: 'NONE' } });
        const opened = await fact('DISPUTE_OPENED', 'QUANTITY');
        await expect(fact('DISPUTE_OPENED', 'PRICE')).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_DISPUTE_OPEN' } });
        const closed = await fact('DISPUTE_CLOSED', 'CREDIT_NOTE');
        expect(closed.status.dimensions.dispute).toMatchObject({ state: 'CLOSED', factId: closed.fact.id });
        await expect(fact('DISPUTE_CLOSED', 'SETTLED')).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_NO_OPEN_DISPUTE' } });
        // Only the last dispute fact may be taken back.
        await expect(fact('RETRACTED', 'ENTERED_IN_ERROR', { occurredAt: undefined, retractsFactId: opened.fact.id }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_FACT_NOT_RETRACTABLE' } });
        const reopened = await fact('RETRACTED', 'ENTERED_IN_ERROR', { occurredAt: undefined, retractsFactId: closed.fact.id });
        expect(reopened.status.dimensions.dispute.state).toBe('OPEN');

        const voided = await fact('VOIDED', 'CREDIT_NOTE', { externalReference: 'КИ-0000000042' });
        expect(voided.fact).toMatchObject({ kind: 'VOIDED', externalReference: 'КИ-0000000042' });
        expect(voided.status.dimensions).toMatchObject({
            issued: 'ISSUED', void: { state: 'VOID' }, dispute: { state: 'OPEN' }, delivery: { state: 'DELIVERED' },
        });
        await expect(fact('VOIDED', 'OTHER', { note: 'twice' })).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_ALREADY_VOID' } });
        await expect(fact('VOIDED', 'OTHER')).rejects.toMatchObject({ status: 400, details: { reason: 'CRM_INVOICE_NOTE_REQUIRED' } });

        const history = (await getCrmInvoiceIntent(finance, intent.id)).status.history!;
        expect(history.facts.map((f) => f.kind)).toEqual(['VOIDED', 'RETRACTED', 'DISPUTE_CLOSED', 'DISPUTE_OPENED', 'DELIVERED']);
        expect(history.facts.find((f) => f.id === closed.fact.id)).toMatchObject({ retractedById: reopened.fact.id });
        // A void is a fact about the book's invoice: nothing was sent, nothing reissued, the entry unchanged.
        expect(await prisma.crmAccountingFixtureInvoice.count({ where: { tenantId: T1 } })).toBeGreaterThan(0);
        expect((await getCrmInvoiceIntent(finance, intent.id)).intent.status).toBe('LINKED');

        const cmd = command();
        const once = await recordCrmInvoiceFact(finance, intent.id, { kind: 'DISPUTE_CLOSED', code: 'SETTLED', occurredAt: now(), commandId: cmd });
        const twice = await recordCrmInvoiceFact(finance, intent.id, { kind: 'DISPUTE_CLOSED', code: 'SETTLED', occurredAt: once.fact.occurredAt!.toISOString(), commandId: cmd });
        expect(twice).toMatchObject({ replayed: true, fact: { id: once.fact.id } });
        await expect(recordCrmInvoiceFact(finance, intent.id, { kind: 'DELIVERED', code: 'POST', occurredAt: now(), commandId: cmd }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_FACT_COMMAND_REUSED' } });
    });
});

describe('the roles and the database', () => {
    it('shows no invoice on the quote before one is issued, and a voided one as voided', async () => {
        const waiting = await queued();
        const seller = await ctxOf(T1, user.seller);
        expect((await getCrmQuote(seller, waiting.quoteId)).finance).toMatchObject({ intent: { status: 'QUEUED' }, invoice: null });
        const { finance, intent } = await issuedFitting();
        expect((await getCrmQuote(seller, intent.quoteId)).finance.invoice).toStrictEqual({ payment: 'NOT_OBSERVED', asOf: null, stale: false, voided: false });
        await recordCrmInvoiceFact(finance, intent.id, { kind: 'VOIDED', code: 'CANCELLED_IN_BOOK', occurredAt: new Date().toISOString(), commandId: command() });
        expect((await getCrmQuote(seller, intent.quoteId)).finance.invoice).toMatchObject({ voided: true });
    });

    it('is finance’s alone to record; a seller sees the state without an amount or the history; another workspace reaches nothing', async () => {
        const { finance, intent } = await issuedFitting();
        await refresh(finance, intent.id);
        await recordCrmInvoiceFact(finance, intent.id, { kind: 'DELIVERED', code: 'EMAIL', occurredAt: new Date().toISOString(), commandId: command() });
        const seller = await ctxOf(T1, user.seller);
        const seen = await getCrmInvoiceIntent(seller, intent.id);
        expect(seen.status.dimensions).toMatchObject({ issued: 'ISSUED', payment: { state: 'UNPAID' }, delivery: { state: 'DELIVERED' } });
        expect(seen.status).toMatchObject({
            amounts: 'FINANCE_ONLY',
            history: null,
            dimensions: { payment: { amountMinor: null, unpaidMinor: null, settledMinor: null, stale: false, source: 'CONNECTION_READ' } },
        });
        expect(seen.status.dimensions.payment.asOf).toBeInstanceOf(Date);
        expect((await getCrmInvoiceIntent(finance, intent.id)).status).toMatchObject({
            amounts: 'SHOWN', dimensions: { payment: { state: 'UNPAID', amountMinor: 480_000, unpaidMinor: 480_000, settledMinor: 0 } },
        });

        // The quote's own page says it to whoever sees the quote, finance included, and never an amount but the quote's own total.
        for (const who of [seller, finance]) {
            const { finance: card } = await getCrmQuote(who, intent.quoteId);
            expect(card.invoice).toStrictEqual({ payment: 'UNPAID', asOf: seen.status.dimensions.payment.asOf, stale: false, voided: false });
        }
        expect(seen.can).toMatchObject({ refreshBalance: false, recordBalance: false, recordFact: false });

        const check = { unpaid: '0', sourceTimestamp: new Date().toISOString(), commandId: command() };
        const delivered = { kind: 'DELIVERED', code: 'EMAIL', occurredAt: new Date().toISOString(), commandId: command() };
        for (const who of [user.seller, user.reader]) {
            const ctx = await ctxOf(T1, who);
            await expect(refresh(ctx, intent.id)).rejects.toMatchObject({ status: 403 });
            await expect(recordCrmInvoiceBalanceCheck(ctx, intent.id, check)).rejects.toMatchObject({ status: 403 });
            await expect(recordCrmInvoiceFact(ctx, intent.id, delivered)).rejects.toMatchObject({ status: 403 });
        }
        for (const [tenantId, who] of [[T2, user.owner2], [T3, user.owner3]] as const) {
            const ctx = await ctxOf(tenantId, who);
            await expect(refresh(ctx, intent.id)).rejects.toMatchObject({ status: 404 });
            await expect(recordCrmInvoiceBalanceCheck(ctx, intent.id, check)).rejects.toMatchObject({ status: 404 });
            await expect(recordCrmInvoiceFact(ctx, intent.id, delivered)).rejects.toMatchObject({ status: 404 });
        }
        expect(await prisma.crmInvoiceBalanceObservation.count({ where: { tenantId: { in: [T2, T3] } } })).toBe(0);
        expect(await prisma.crmInvoiceStatusFact.count({ where: { tenantId: { in: [T2, T3] } } })).toBe(0);
        const rows = await asAppUser(T3, (tx) => tx.$queryRawUnsafe<{ n: bigint }[]>(
            `SELECT (SELECT count(*) FROM "CrmInvoiceBalanceObservation") + (SELECT count(*) FROM "CrmInvoiceStatusFact") AS n`,
        ));
        expect(Number(rows[0].n)).toBe(0);
    });

    it('keeps every row written once and about the entry’s effective invoice', async () => {
        const { finance, intent, link, conn } = await issuedFitting();
        const read = await refresh(finance, intent.id);
        const delivered = await recordCrmInvoiceFact(finance, intent.id, {
            kind: 'DELIVERED', code: 'EMAIL', occurredAt: new Date().toISOString(), commandId: command(),
        });
        const obsId = read.observation!.id;
        const factId = delivered.fact.id;
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `UPDATE "CrmInvoiceBalanceObservation" SET "unpaidMinor" = 0 WHERE "id" = $1`, obsId,
        ))).rejects.toThrow(/CRM_INVOICE_BALANCE_WRITTEN_ONCE/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmInvoiceBalanceObservation" WHERE "id" = $1`, obsId)))
            .rejects.toThrow(/permission denied/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `UPDATE "CrmInvoiceStatusFact" SET "factCode" = 'POST' WHERE "id" = $1`, factId,
        ))).rejects.toThrow(/CRM_INVOICE_FACT_WRITTEN_ONCE/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmInvoiceStatusFact" WHERE "id" = $1`, factId)))
            .rejects.toThrow(/permission denied/);

        const insertObservation = (over: Record<string, string | number | null>) => {
            const row: Record<string, string | number | null> = {
                id: `obs-${randomUUID()}`, tenantId: T1, intentId: intent.id, linkId: link.id, observationSource: 'CONNECTION_READ',
                connectionId: conn.id, currency: 'EUR', amountMinor: 480_000, unpaidMinor: 0, recordedByUserId: user.manager,
                commandId: command(), commandFingerprint: 'a'.repeat(64), ...over,
            };
            const cols = Object.keys(row);
            return asAppUser(T1, (tx) => tx.$executeRawUnsafe(
                `INSERT INTO "CrmInvoiceBalanceObservation" (${cols.map((c) => `"${c}"`).join(', ')}, "sourceTimestamp")
                 VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, now())`,
                ...cols.map((c) => row[c]),
            ));
        };
        // Another amount, more unpaid than the amount, a book read with no connection, a figure-less row that withdraws nothing.
        await expect(insertObservation({ amountMinor: 470_000 })).rejects.toThrow(/CRM_INVOICE_BALANCE_INTENT/);
        await expect(insertObservation({ unpaidMinor: 480_001 })).rejects.toThrow(/CrmInvoiceBalanceObservation_shape/);
        // The trigger runs before the CHECK, and refuses a book read naming no connection itself.
        await expect(insertObservation({ connectionId: null })).rejects.toThrow(/CRM_INVOICE_BALANCE_LINK/);
        await expect(insertObservation({ currency: 'BGN' })).rejects.toThrow(/CRM_INVOICE_BALANCE_INTENT/);
        // A finance check on another entry's invoice.
        const other = await issuedFitting();
        await expect(insertObservation({ linkId: other.link.id, observationSource: 'FINANCE_CHECK', connectionId: null }))
            .rejects.toThrow(/CRM_INVOICE_BALANCE_LINK/);
        // A fact on an entry that is not linked.
        const waiting = await queued();
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `INSERT INTO "CrmInvoiceStatusFact" ("id", "tenantId", "intentId", "linkId", "factKind", "factCode", "occurredAt", "recordedByUserId", "commandId", "commandFingerprint")
             VALUES ($1, $2, $3, $4, 'DELIVERED', 'EMAIL', now(), $5, $6, repeat('a', 64))`,
            `fact-${randomUUID()}`, T1, waiting.id, link.id, user.manager, command(),
        ))).rejects.toThrow(/CRM_INVOICE_FACT_(INTENT|LINK)/);
        // A void code on a delivery.
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `INSERT INTO "CrmInvoiceStatusFact" ("id", "tenantId", "intentId", "linkId", "factKind", "factCode", "occurredAt", "recordedByUserId", "commandId", "commandFingerprint")
             VALUES ($1, $2, $3, $4, 'DELIVERED', 'CREDIT_NOTE', now(), $5, $6, repeat('a', 64))`,
            `fact-${randomUUID()}`, T1, intent.id, link.id, user.manager, command(),
        ))).rejects.toThrow(/CrmInvoiceStatusFact_shape/);
    });
});
