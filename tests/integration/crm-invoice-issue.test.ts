/**
 * P07.3a — CRM: ISSUING THROUGH AN ACCOUNTING CONNECTION (Inflect Business),
 * against the real database with row-level security live and the synthetic
 * test company's book kept in the database. No accounting provider is
 * contacted: a real provider gets the unreachable transport.
 *
 * The rules this part carries: two accepted quotes worth €7,900 and €12,600
 * become exactly two invoices totalling €20,500 and a third, pending quote is
 * never issued; a duplicate click and a replay make no second invoice; the
 * attempt is saved before the request is sent, so a crash after the book
 * accepted it leaves an attempt that blocks every other path, first as being
 * sent and then as unknown; a timeout after the book accepted leaves the
 * attempt unknown, and while it is, issuing again, another connection, the
 * manual handoff and a typed invoice number are all refused, until finance
 * reconciles it by the book's own id, leaving one invoice and the attempt
 * history; an ambiguous match is never linked on figures alone, an invoice
 * linked to another entry is never linked twice, a book that cannot be read
 * proves nothing, and nothing is ever reissued; a refused or unsent request
 * may be tried again on the same connection only; the brake stops issuing and
 * keeps reading and reconciling; the database keeps attempts forward-only and
 * the synthetic book written once; and only finance, in a workspace holding
 * CRM, reaches any of it.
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

import { FixtureCrash, fixtureCompany, fixtureInvoiceNumber } from '@/lib/crm/accounting/fixture';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { createCrmProduct } from '@/app-layer/usecases/crm/products';
import { getCrmQuoteSettings, updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import { createCrmQuote } from '@/app-layer/usecases/crm/quotes';
import { decideCrmQuoteRevision } from '@/app-layer/usecases/crm/quote-decisions';
import { getCrmInvoiceIntent, offerCrmInvoiceIntents, type CrmInvoiceIntentView } from '@/app-layer/usecases/crm/invoice-intents';
import { previewCrmInvoiceHandoff } from '@/app-layer/usecases/crm/invoice-handoffs';
import { recordCrmInvoiceReference } from '@/app-layer/usecases/crm/invoice-links';
import {
    checkCrmAccountingConnection,
    createCrmAccountingConnection,
    updateCrmAccountingConnection,
} from '@/app-layer/usecases/crm/accounting-connections';
import { setCrmAccountingLink } from '@/app-layer/usecases/crm/accounting-links';
import {
    issueCrmInvoiceIntent,
    listCrmInvoiceAttemptCandidates,
    reconcileCrmInvoiceAttempt,
} from '@/app-layer/usecases/crm/invoice-issue';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `cqiss-a-${SUITE}`;
const ORG_B = `cqiss-b-${SUITE}`;
const ORG_C = `cqiss-c-${SUITE}`;
/** CRM alone (EXPLICIT policy, CRM granted). */
const T1 = `cqiss-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cqiss-t2-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cqiss-t3-${SUITE}`;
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
        const email = `cqiss-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQISS ${k}` } })).id;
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

describe('issuing an accepted quote', () => {
    it('turns two accepted quotes into exactly two invoices totalling €20,500 and never issues a pending one', async () => {
        const finance = await ctxOf(T1, user.manager);
        const seller = await ctxOf(T1, user.seller);
        const conn = await issuingConnection(finance);
        const kitchen = await queued(fixture.kitchenId);
        const office = await queued(fixture.officeId);
        const pending = await approvedQuote(seller);
        const offer = await offerCrmInvoiceIntents(seller, { revisionIds: [pending.revisionId] });
        expect(offer.rows[0]).toMatchObject({ outcome: 'EXCLUDED', exclusion: { code: 'NOT_ACCEPTED' } });

        const first = await issue(finance, kitchen, conn.id);
        const second = await issue(finance, office, conn.id);
        for (const result of [first, second]) {
            expect(result.replayed).toBe(false);
            expect(result.attempt).toMatchObject({ attemptNumber: 1, state: 'ACCEPTED', effectiveState: 'ACCEPTED', connectionId: conn.id });
            expect(result.intent).toMatchObject({ status: 'LINKED', issuer: 'CONNECTION', issuerConnectionId: conn.id });
            expect(result.link).toMatchObject({ linkSource: 'PROVIDER', state: 'EFFECTIVE', connectionId: conn.id, attemptId: result.attempt.id });
            expect(result.link!.providerInvoiceId).toBe(result.attempt.providerInvoiceId);
        }
        const book = await bookOf(conn.id);
        expect(book).toHaveLength(2);
        expect(book.map((i) => i.grossMinor)).toEqual([790000, 1260000]);
        expect(book.reduce((sum, i) => sum + i.grossMinor, 0)).toBe(2_050_000);
        expect(book.map((i) => i.currencyCode)).toEqual(['EUR', 'EUR']);
        expect(book[0].tagsJson).toEqual([first.attempt.attemptReference]);
        expect(book[1].tagsJson).toEqual([second.attempt.attemptReference]);
        expect(first.link!.externalReference).toBe(fixtureInvoiceNumber(1));
        // Net and VAT reach the book to the cent.
        expect([book[0].netMinor, book[0].vatMinor]).toEqual([658333, 131667]);
        expect(await prisma.crmInvoiceIntent.count({ where: { tenantId: T1, revisionId: pending.revisionId } })).toBe(0);
    });

    it('makes no second invoice for a replay, a duplicate click or a second command', async () => {
        const finance = await ctxOf(T1, user.manager);
        const owner = await ctxOf(T1, user.owner);
        const conn = await issuingConnection(finance);
        const intent = await queued();
        const cmd = command();
        const first = await issue(finance, intent, conn.id, cmd);
        const replay = await issue(finance, intent, conn.id, cmd);
        expect(replay).toMatchObject({ replayed: true, attempt: { id: first.attempt.id }, link: { id: first.link!.id } });
        await expect(issue(owner, intent, conn.id, cmd)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_ATTEMPT_COMMAND_REUSED' } });
        await expect(issue(finance, first.intent, conn.id)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_INTENT_STATE' } });

        // Two finance reviewers click at once: one attempt, one invoice; the other is told the entry moved.
        const raced = await queued();
        const settled = await Promise.allSettled([issue(finance, raced, conn.id), issue(owner, raced, conn.id)]);
        const won = settled.filter((s) => s.status === 'fulfilled');
        const lost = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected');
        expect(won).toHaveLength(1);
        expect(lost).toHaveLength(1);
        expect(lost[0].reason).toMatchObject({ status: 409 });
        expect(['CRM_STALE_VERSION', 'CRM_INVOICE_ATTEMPT_OPEN']).toContain(lost[0].reason.details.reason);
        expect(await prisma.crmInvoiceAttempt.count({ where: { tenantId: T1, intentId: raced.id } })).toBe(1);
        expect(await bookOf(conn.id)).toHaveLength(2);
    });

    it('refuses before anything is sent when issuing is off or the customer is not linked', async () => {
        const finance = await ctxOf(T1, user.manager);
        const off = await createCrmAccountingConnection(finance, { provider: 'FIXTURE', connectionLabel: nextLabel() });
        const intent = await queued();
        await expect(issue(finance, intent, off.id)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_ACCOUNTING_WRITES_OFF' } });
        const unlinked = await issuingConnection(finance, { link: false });
        await expect(issue(finance, intent, unlinked.id)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_CUSTOMER_UNLINKED' } });
        const nula = await createCrmAccountingConnection(finance, { provider: 'NULA', connectionLabel: nextLabel() });
        await expect(issue(finance, intent, nula.id)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_ACCOUNTING_WRITES_OFF' } });
        expect(await prisma.crmInvoiceAttempt.count({ where: { tenantId: T1, intentId: intent.id } })).toBe(0);
        const still = (await getCrmInvoiceIntent(finance, intent.id)).intent;
        expect(still).toMatchObject({ status: 'QUEUED', issuer: null, version: intent.version });
    });

    it('lets a refused or unsent request be tried again, on the same connection only', async () => {
        const finance = await ctxOf(T1, user.manager);
        const conn = await issuingConnection(finance);
        const other = await issuingConnection(finance);
        const intent = await queued();

        mockFaults.current = { status: { createInvoice: 422 } };
        const refused = await issue(finance, intent, conn.id);
        expect(refused.attempt).toMatchObject({ state: 'REFUSED', outcomeCode: 'INVALID_REQUEST', answerStatus: 422, providerInvoiceId: null });
        expect(refused.intent).toMatchObject({ status: 'ISSUING', issuer: 'CONNECTION', issuerConnectionId: conn.id });
        expect(refused.link).toBeNull();

        mockFaults.current = { transport: { createInvoice: 'NOT_REACHABLE' } };
        const unsent = await issue(finance, refused.intent, conn.id);
        expect(unsent.attempt).toMatchObject({ attemptNumber: 2, state: 'NOT_SENT', outcomeCode: 'NOT_REACHABLE' });
        expect((await getCrmInvoiceIntent(finance, intent.id)).can).toMatchObject({ issue: true, reconcile: false, recordReference: false });

        mockFaults.current = {};
        await expect(issue(finance, unsent.intent, other.id)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_ISSUER_LOCKED' } });
        const third = await issue(finance, unsent.intent, conn.id);
        expect(third.attempt).toMatchObject({ attemptNumber: 3, state: 'ACCEPTED' });
        expect(third.intent.status).toBe('LINKED');
        expect(await bookOf(conn.id)).toHaveLength(1);
        expect(await bookOf(other.id)).toHaveLength(0);
    });
});

describe('an outcome that is not known', () => {
    it('blocks every other path after a timeout, and is reconciled by the book’s id into one invoice', async () => {
        const finance = await ctxOf(T1, user.manager);
        const conn = await issuingConnection(finance);
        const other = await issuingConnection(finance);
        const intent = await queued();

        // The book accepts the request, then the reply is lost.
        mockFaults.current = { afterIssue: 'DROP_REPLY' };
        const lost = await issue(finance, intent, conn.id);
        mockFaults.current = {};
        expect(lost.attempt).toMatchObject({ state: 'UNKNOWN', effectiveState: 'UNKNOWN', outcomeCode: 'TIMEOUT', providerInvoiceId: null });
        expect(lost.intent).toMatchObject({ status: 'ISSUING', issuer: 'CONNECTION' });
        expect(await bookOf(conn.id)).toHaveLength(1);

        // Issuing again, another connection, the manual handoff and a typed number: all refused.
        await expect(issue(finance, lost.intent, conn.id)).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_INVOICE_ATTEMPT_OPEN', attemptId: lost.attempt.id, state: 'UNKNOWN' },
        });
        await expect(issue(finance, lost.intent, other.id)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_ISSUER_LOCKED' } });
        const preview = await previewCrmInvoiceHandoff(finance, { intentIds: [intent.id] });
        expect(preview.rows[0]).toMatchObject({ outcome: 'EXCLUDED', exclusion: { code: 'ISSUING' } });
        await expect(previewAndCommitHandoff(finance, { intentIds: [intent.id], commandId: command() })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_INVOICE_HANDOFF_EMPTY', rows: [{ requestedId: intent.id, exclusion: 'ISSUING' }] },
        });
        await expect(recordCrmInvoiceReference(finance, intent.id, {
            externalIssuer: 'Manual books',
            externalReference: '0000000999',
            sourceTimestamp: new Date(Date.now() - 60_000).toISOString(),
            expectedVersion: lost.intent.version,
            commandId: command(),
        })).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_ISSUER_CONNECTION' } });
        const blocked = await getCrmInvoiceIntent(finance, intent.id);
        expect(blocked.can).toMatchObject({ issue: false, reconcile: true, recordReference: false });
        expect(blocked.attempts.map((a) => a.id)).toEqual([lost.attempt.id]);

        // The book holds the attempt's tagged invoice: "made none" is refused.
        const { candidates, search } = await listCrmInvoiceAttemptCandidates(finance, intent.id, lost.attempt.id);
        expect(search.complete).toBe(true);
        expect(candidates.filter((c) => c.tagged)).toHaveLength(1);
        const tagged = candidates.find((c) => c.tagged)!;
        expect(tagged).toMatchObject({ matchesFigures: true, sameCustomer: true, linkedIntentId: null, grossMinor: 790000 });
        const notIssued = await reconcileCrmInvoiceAttempt(finance, intent.id, {
            attemptId: lost.attempt.id,
            expectedVersion: lost.attempt.version,
            resolution: 'NOT_ISSUED',
            reasonCode: 'NOT_IN_BOOK',
            commandId: command(),
        });
        expect(notIssued).toMatchObject({ outcome: 'UNRESOLVED', reason: 'TAGGED_INVOICE_FOUND' });
        expect(notIssued.attempt).toMatchObject({ state: 'UNKNOWN', version: lost.attempt.version });

        // Resolved by the provider's reference: one invoice, one decision, the history kept.
        const cmd = command();
        const sourceTimestamp = new Date(Date.now() - 30_000).toISOString();
        const linked = await reconcileCrmInvoiceAttempt(finance, intent.id, {
            attemptId: lost.attempt.id,
            expectedVersion: lost.attempt.version,
            resolution: 'LINK',
            externalReference: tagged.externalId,
            sourceTimestamp,
            commandId: cmd,
        });
        expect(linked).toMatchObject({ outcome: 'LINKED', replayed: false });
        expect(linked.attempt).toMatchObject({
            state: 'RESOLVED_LINKED',
            resolutionReasonCode: 'TAGGED_IN_BOOK',
            providerInvoiceId: tagged.externalId,
            resolvedByUserId: user.manager,
        });
        expect(linked.attempt.bookCheckedAt).not.toBeNull();
        expect(linked.intent).toMatchObject({ status: 'LINKED', issuer: 'CONNECTION' });
        expect(linked.link).toMatchObject({ linkSource: 'PROVIDER', providerInvoiceId: tagged.externalId, state: 'EFFECTIVE' });
        const replay = await reconcileCrmInvoiceAttempt(finance, intent.id, {
            attemptId: lost.attempt.id,
            expectedVersion: lost.attempt.version,
            resolution: 'LINK',
            externalReference: tagged.externalId,
            sourceTimestamp,
            commandId: cmd,
        });
        expect(replay).toMatchObject({ outcome: 'LINKED', replayed: true, link: { id: linked.link!.id } });
        expect(await bookOf(conn.id)).toHaveLength(1);
        expect(await prisma.crmInvoiceLink.count({ where: { tenantId: T1, intentId: intent.id } })).toBe(1);
        const after = await getCrmInvoiceIntent(finance, intent.id);
        expect(after.attempts).toHaveLength(1);
        expect(after.events.map((e) => e.kind)).toEqual(expect.arrayContaining(['ISSUE_STARTED', 'LINKED']));
        expect(after.can).toMatchObject({ issue: false, reconcile: false, recordReference: false });
        const audit = await prisma.auditLog.findMany({ where: { tenantId: T1, entityId: intent.id }, select: { action: true } });
        expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining([
            'CRM_INVOICE_ISSUE_STARTED',
            'CRM_INVOICE_ISSUE_ATTEMPT_SETTLED',
            'CRM_INVOICE_ATTEMPT_UNRESOLVED',
            'CRM_INVOICE_ATTEMPT_RECONCILED',
        ]));
    });

    it('holds a crashed attempt as being sent, then as unknown, and reconciles it without reissuing', async () => {
        const finance = await ctxOf(T1, user.manager);
        const conn = await issuingConnection(finance);
        const intent = await queued();
        mockFaults.current = { afterIssue: 'CRASH' };
        await expect(issue(finance, intent, conn.id)).rejects.toBeInstanceOf(FixtureCrash);
        mockFaults.current = {};
        const [attempt] = await prisma.crmInvoiceAttempt.findMany({ where: { tenantId: T1, intentId: intent.id } });
        expect(attempt).toMatchObject({ state: 'DISPATCHING', attemptNumber: 1, answeredAt: null });
        const issuing = (await getCrmInvoiceIntent(finance, intent.id)).intent;
        expect(issuing).toMatchObject({ status: 'ISSUING', issuer: 'CONNECTION' });

        // While it may still be answered: no new attempt, and nothing to reconcile yet.
        await expect(issue(finance, issuing, conn.id)).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_INVOICE_ATTEMPT_OPEN', state: 'DISPATCHING' },
        });
        await expect(reconcileCrmInvoiceAttempt(finance, intent.id, {
            attemptId: attempt.id,
            expectedVersion: attempt.version,
            resolution: 'NOT_ISSUED',
            reasonCode: 'NOT_IN_BOOK',
            commandId: command(),
        })).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_ATTEMPT_STATE' } });

        // After the grace period it reads unknown, and the book decides.
        mockPolicy.graceMs = 0;
        const detail = await getCrmInvoiceIntent(finance, intent.id);
        expect(detail.attempts[0]).toMatchObject({ state: 'DISPATCHING', effectiveState: 'UNKNOWN' });
        expect(detail.can).toMatchObject({ issue: false, reconcile: true });
        const [tagged] = (await listCrmInvoiceAttemptCandidates(finance, intent.id, attempt.id)).candidates.filter((c) => c.tagged);
        const linked = await reconcileCrmInvoiceAttempt(finance, intent.id, {
            attemptId: attempt.id,
            expectedVersion: attempt.version,
            resolution: 'LINK',
            externalReference: tagged.externalId,
            sourceTimestamp: new Date(Date.now() - 1_000).toISOString(),
            commandId: command(),
        });
        expect(linked).toMatchObject({ outcome: 'LINKED', attempt: { state: 'RESOLVED_LINKED', outcomeCode: 'NO_ANSWER' } });
        expect(await bookOf(conn.id)).toHaveLength(1);
    });

    it('records that no invoice was made only when the whole book shows none, then tries again', async () => {
        const finance = await ctxOf(T1, user.manager);
        const conn = await issuingConnection(finance);
        const other = await issuingConnection(finance);
        const intent = await queued();
        // The request never reached the book's store: a timeout before it.
        mockFaults.current = { transport: { createInvoice: 'TIMEOUT' } };
        const lost = await issue(finance, intent, conn.id);
        expect(lost.attempt).toMatchObject({ state: 'UNKNOWN', outcomeCode: 'TIMEOUT' });

        // A book that cannot be read proves nothing either way.
        mockFaults.current = { transport: { invoices: 'NOT_REACHABLE', closing: 'NOT_REACHABLE', invoicesByNumber: 'NOT_REACHABLE' } };
        const unreadable = await listCrmInvoiceAttemptCandidates(finance, intent.id, lost.attempt.id);
        expect(unreadable.search).toMatchObject({ complete: false, incompleteReason: 'BOOK_UNREADABLE' });
        await expect(reconcileCrmInvoiceAttempt(finance, intent.id, {
            attemptId: lost.attempt.id,
            expectedVersion: lost.attempt.version,
            resolution: 'NOT_ISSUED',
            reasonCode: 'NOT_IN_BOOK',
            commandId: command(),
        })).resolves.toMatchObject({ outcome: 'UNRESOLVED', reason: 'SEARCH_INCOMPLETE' });
        await expect(reconcileCrmInvoiceAttempt(finance, intent.id, {
            attemptId: lost.attempt.id,
            expectedVersion: lost.attempt.version,
            resolution: 'LINK',
            externalReference: '123456',
            sourceTimestamp: new Date().toISOString(),
            commandId: command(),
        })).resolves.toMatchObject({ outcome: 'UNRESOLVED', reason: 'BOOK_UNREADABLE' });
        mockFaults.current = {};

        // A number the book does not hold is not linked.
        await expect(reconcileCrmInvoiceAttempt(finance, intent.id, {
            attemptId: lost.attempt.id,
            expectedVersion: lost.attempt.version,
            resolution: 'LINK',
            externalReference: '999999999',
            sourceTimestamp: new Date().toISOString(),
            commandId: command(),
        })).resolves.toMatchObject({ outcome: 'UNRESOLVED', reason: 'NOT_IN_BOOK' });

        const none = await reconcileCrmInvoiceAttempt(finance, intent.id, {
            attemptId: lost.attempt.id,
            expectedVersion: lost.attempt.version,
            resolution: 'NOT_ISSUED',
            reasonCode: 'NOT_IN_BOOK',
            commandId: command(),
        });
        expect(none).toMatchObject({ outcome: 'NOT_ISSUED', link: null });
        expect(none.attempt).toMatchObject({ state: 'RESOLVED_NOT_ISSUED', resolutionReasonCode: 'NOT_IN_BOOK' });
        expect(none.intent).toMatchObject({ status: 'ISSUING', issuer: 'CONNECTION', issuerConnectionId: conn.id });
        expect((await getCrmInvoiceIntent(finance, intent.id)).can).toMatchObject({ issue: true, reconcile: false });

        // The issuer stays locked to its connection; a new attempt there issues once.
        await expect(issue(finance, none.intent, other.id)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_ISSUER_LOCKED' } });
        const again = await issue(finance, none.intent, conn.id);
        expect(again.attempt).toMatchObject({ attemptNumber: 2, state: 'ACCEPTED' });
        expect(await bookOf(conn.id)).toHaveLength(1);
        const attempts = (await getCrmInvoiceIntent(finance, intent.id)).attempts;
        expect(attempts.map((a) => [a.attemptNumber, a.state])).toEqual([[2, 'ACCEPTED'], [1, 'RESOLVED_NOT_ISSUED']]);
    });

    it('never links an invoice on figures alone, nor one linked to another entry, and reissues nothing', async () => {
        const finance = await ctxOf(T1, user.manager);
        const conn = await issuingConnection(finance);
        // Entry A is issued: its invoice has the same figures as B's.
        const a = await issue(finance, await queued(), conn.id);
        expect(a.attempt.state).toBe('ACCEPTED');
        // Entry B: the book stores its invoice and answers with no id.
        const b = await queued();
        mockFaults.current = { afterIssue: 'NO_ID' };
        const lost = await issue(finance, b, conn.id);
        mockFaults.current = {};
        expect(lost.attempt).toMatchObject({ state: 'UNKNOWN', outcomeCode: 'NO_INVOICE_ID', answerStatus: 200 });

        const { candidates } = await listCrmInvoiceAttemptCandidates(finance, b.id, lost.attempt.id);
        expect(candidates).toHaveLength(2);
        const mine = candidates.find((c) => c.tagged)!;
        const theirs = candidates.find((c) => !c.tagged)!;
        expect(theirs).toMatchObject({ matchesFigures: true, linkedIntentId: a.intent.id });
        expect(mine.linkedIntentId).toBeNull();

        const base = { attemptId: lost.attempt.id, expectedVersion: lost.attempt.version };
        // An untagged invoice is linked only with a note saying why.
        await expect(reconcileCrmInvoiceAttempt(finance, b.id, {
            ...base,
            resolution: 'LINK',
            externalReference: theirs.externalId,
            sourceTimestamp: new Date().toISOString(),
            commandId: command(),
        })).rejects.toMatchObject({ status: 400, details: { reason: 'CRM_INVOICE_RECONCILE_NOTE_REQUIRED' } });
        // And never when another entry holds it.
        await expect(reconcileCrmInvoiceAttempt(finance, b.id, {
            ...base,
            resolution: 'LINK',
            externalReference: theirs.externalId,
            sourceTimestamp: new Date().toISOString(),
            note: 'Same figures, issued the same day.',
            commandId: command(),
        })).resolves.toMatchObject({ outcome: 'UNRESOLVED', reason: 'INVOICE_ON_ANOTHER_INTENT', conflictingIntentId: a.intent.id });
        // "Made none, try again" is refused while its own tagged invoice is in the book.
        await expect(reconcileCrmInvoiceAttempt(finance, b.id, {
            ...base,
            resolution: 'NOT_ISSUED',
            reasonCode: 'OTHER',
            note: 'Customer says nothing arrived.',
            commandId: command(),
        })).resolves.toMatchObject({ outcome: 'UNRESOLVED', reason: 'TAGGED_INVOICE_FOUND' });
        await expect(reconcileCrmInvoiceAttempt(finance, b.id, {
            ...base,
            resolution: 'NOT_ISSUED',
            reasonCode: 'OTHER',
            commandId: command(),
        })).rejects.toMatchObject({ status: 400, details: { reason: 'CRM_INVOICE_RECONCILE_NOTE_REQUIRED' } });
        expect(await bookOf(conn.id)).toHaveLength(2);

        const linked = await reconcileCrmInvoiceAttempt(finance, b.id, {
            ...base,
            resolution: 'LINK',
            externalReference: mine.externalId,
            sourceTimestamp: new Date().toISOString(),
            commandId: command(),
        });
        expect(linked).toMatchObject({ outcome: 'LINKED', attempt: { resolutionReasonCode: 'TAGGED_IN_BOOK' } });
        // A stale version is refused with the latest attempt.
        await expect(reconcileCrmInvoiceAttempt(finance, b.id, {
            ...base,
            resolution: 'LINK',
            externalReference: mine.externalId,
            sourceTimestamp: new Date().toISOString(),
            commandId: command(),
        })).rejects.toMatchObject({ status: 409 });
        expect(await bookOf(conn.id)).toHaveLength(2);
    });
});

describe('the brake, the roles and the database', () => {
    it('pauses issuing and keeps reading and reconciling', async () => {
        const finance = await ctxOf(T1, user.manager);
        const conn = await issuingConnection(finance);
        const waiting = await queued();
        mockFaults.current = { afterIssue: 'DROP_REPLY' };
        const lost = await issue(finance, waiting, conn.id);
        mockFaults.current = {};

        mockPolicy.writesActive = false;
        const fresh = await queued();
        await expect(issue(finance, fresh, conn.id)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_ACCOUNTING_WRITES_PAUSED' } });
        expect((await getCrmInvoiceIntent(finance, fresh.id)).can.issue).toBe(false);
        const [tagged] = (await listCrmInvoiceAttemptCandidates(finance, waiting.id, lost.attempt.id)).candidates.filter((c) => c.tagged);
        await expect(reconcileCrmInvoiceAttempt(finance, waiting.id, {
            attemptId: lost.attempt.id,
            expectedVersion: lost.attempt.version,
            resolution: 'LINK',
            externalReference: tagged.externalId,
            sourceTimestamp: new Date().toISOString(),
            commandId: command(),
        })).resolves.toMatchObject({ outcome: 'LINKED' });
        expect(await prisma.crmInvoiceAttempt.count({ where: { tenantId: T1, intentId: fresh.id } })).toBe(0);
    });

    it('is finance’s alone, and a workspace without CRM or another workspace reaches nothing', async () => {
        const finance = await ctxOf(T1, user.manager);
        const conn = await issuingConnection(finance);
        const intent = await queued();
        mockFaults.current = { afterIssue: 'DROP_REPLY' };
        const lost = await issue(finance, intent, conn.id);
        mockFaults.current = {};
        const reconcileInput = {
            attemptId: lost.attempt.id,
            expectedVersion: lost.attempt.version,
            resolution: 'NOT_ISSUED',
            reasonCode: 'NOT_IN_BOOK',
            commandId: command(),
        };
        for (const who of [user.seller, user.reader]) {
            const ctx = await ctxOf(T1, who);
            await expect(issue(ctx, intent, conn.id)).rejects.toMatchObject({ status: 403 });
            await expect(reconcileCrmInvoiceAttempt(ctx, intent.id, reconcileInput)).rejects.toMatchObject({ status: 403 });
            await expect(listCrmInvoiceAttemptCandidates(ctx, intent.id, lost.attempt.id)).rejects.toMatchObject({ status: 403 });
        }
        for (const [tenantId, who] of [[T2, user.owner2], [T3, user.owner3]] as const) {
            const ctx = await ctxOf(tenantId, who);
            await expect(issue(ctx, intent, conn.id)).rejects.toMatchObject({ status: 404 });
            await expect(reconcileCrmInvoiceAttempt(ctx, intent.id, reconcileInput)).rejects.toMatchObject({ status: 404 });
            await expect(listCrmInvoiceAttemptCandidates(ctx, intent.id, lost.attempt.id)).rejects.toMatchObject({ status: 404 });
        }
        expect(await prisma.crmInvoiceAttempt.count({ where: { tenantId: { in: [T2, T3] } } })).toBe(0);
        expect(await prisma.crmAccountingFixtureInvoice.count({ where: { tenantId: { in: [T2, T3] } } })).toBe(0);
        // Another workspace's application role sees none of A's attempts or book.
        const seen = await asAppUser(T3, (tx) => tx.$queryRawUnsafe<{ n: bigint }[]>(
            `SELECT (SELECT count(*) FROM "CrmInvoiceAttempt") + (SELECT count(*) FROM "CrmAccountingFixtureInvoice") AS n`,
        ));
        expect(Number(seen[0].n)).toBe(0);
    });

    it('keeps attempts forward-only and the synthetic book written once', async () => {
        const finance = await ctxOf(T1, user.manager);
        const conn = await issuingConnection(finance);
        const intent = await queued();
        const done = await issue(finance, intent, conn.id);
        const attemptId = done.attempt.id;
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `UPDATE "CrmInvoiceAttempt" SET "state" = 'DISPATCHING', "version" = "version" + 1 WHERE "id" = $1`,
            attemptId,
        ))).rejects.toThrow(/CRM_INVOICE_ATTEMPT_(STEP|FROZEN)/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `UPDATE "CrmInvoiceAttempt" SET "requestHash" = repeat('b', 64), "version" = "version" + 1 WHERE "id" = $1`,
            attemptId,
        ))).rejects.toThrow(/CRM_INVOICE_ATTEMPT_(FROZEN|STEP)/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmInvoiceAttempt" WHERE "id" = $1`, attemptId)))
            .rejects.toThrow(/permission denied/);
        const [invoice] = await bookOf(conn.id);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmAccountingFixtureInvoice" SET "grossMinor" = 1 WHERE "id" = $1`, invoice.id)))
            .rejects.toThrow(/permission denied/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmAccountingFixtureInvoice" WHERE "id" = $1`, invoice.id)))
            .rejects.toThrow(/permission denied/);
        // A second attempt cannot be opened beside a linked one, by any writer.
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `INSERT INTO "CrmInvoiceAttempt" ("id", "tenantId", "intentId", "connectionId", "attemptNumber", "contractVersion", "requestHash", "attemptReference", "startedByUserId", "commandId", "commandFingerprint")
             VALUES ($1, $2, $3, $4, 2, 'crm-invoice-issue/1', repeat('a', 64), $5, $6, $7, repeat('a', 64))`,
            `att-${randomUUID()}`, T1, intent.id, conn.id, `inflect:${'c'.repeat(24)}`, user.manager, command(),
        ))).rejects.toThrow(/CRM_INVOICE_ATTEMPT_/);
    });
});
