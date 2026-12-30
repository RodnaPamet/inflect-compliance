/**
 * P10.1a — CRM SALES ORDERS AND THE ORDER POLICY (Inflect Business), against
 * the real database with row-level security live.
 *
 * The rules this part carries: an accepted revision opens ONE live sales
 * order, a draft that copies the revision's figures and lines (a second open,
 * by anybody, answers the same order; an opening key replays); a revision that
 * is not accepted, at a private account, on a lost deal, on somebody else's
 * deal or out of sight is refused with its reason (out of sight as not found);
 * a confirmation and a cancellation name the version read, replay under their
 * command id, and one of two at the same version wins; the two finance paths
 * on one revision resolve to ONE invoice intent, a draft order holds the
 * revision back and a cancelled one stops it, and an order is not cancelled
 * once finance has its revision; a sales manager in person changes the policy
 * after reviewing the open orders, and under ORDER_REQUIRED finance takes only
 * a confirmed order (the database refuses the rest whatever writes it); and
 * the database freezes an order's terms, moves it one step at a time and never
 * deletes it, while a workspace without CRM, or another workspace, sees nothing.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { CRM_ASSISTANT_PAGE, findCrmOrders, readCrmOrder } from '@/app-layer/usecases/crm/assistant-reads';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { moveCrmDeal } from '@/app-layer/usecases/crm/deal-moves';
import { listCrmPipelines } from '@/app-layer/usecases/crm/pipelines';
import { createCrmProduct } from '@/app-layer/usecases/crm/products';
import { getCrmQuoteSettings, updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import { createCrmQuote, getCrmQuote } from '@/app-layer/usecases/crm/quotes';
import { decideCrmQuoteRevision } from '@/app-layer/usecases/crm/quote-decisions';
import { getCrmInvoiceIntent, offerCrmInvoiceIntents } from '@/app-layer/usecases/crm/invoice-intents';
import {
    cancelCrmSalesOrder,
    confirmCrmSalesOrder,
    createCrmSalesOrder,
    getCrmOrderSettings,
    getCrmSalesOrder,
    listCrmSalesOrders,
    updateCrmOrderSettings,
    type CrmSalesOrderDetail,
} from '@/app-layer/usecases/crm/orders';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `cqord-a-${SUITE}`;
const ORG_B = `cqord-b-${SUITE}`;
const ORG_C = `cqord-c-${SUITE}`;
/** CRM alone (EXPLICIT policy, CRM granted). */
const T1 = `cqord-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cqord-t2-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cqord-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'manager' | 'seller' | 'seller2' | 'reader' | 'owner2' | 'owner3', string> = {
    owner: '',
    manager: '',
    seller: '',
    seller2: '',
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
    productId: '',
    foreignProductId: '',
    /** The seller's deal at a team account. */
    dealId: '',
    /** The second seller's deal at the same team account. */
    otherSellerDealId: '',
    /** The second seller's deal at a PRIVATE account. */
    privateDealId: '',
    /** A deal in another workspace that holds CRM. */
    foreignDealId: '',
    lostStageId: '',
};

function decide(ctx: RequestContext, revisionId: string, action: 'SUBMIT' | 'PRESENT' | 'ACCEPT', hash: string) {
    return decideCrmQuoteRevision(ctx, revisionId, {
        action,
        expectedHash: hash,
        commandId: randomUUID(),
        ...(action === 'ACCEPT'
            ? { acceptance: { method: 'SIGNED_DOCUMENT' as const, customerAcceptedAt: new Date().toISOString(), signatoryName: 'Maria Customerova', reference: 'PO-2026-0042' } }
            : {}),
    });
}

/** A quote approved by its own submission (two packages at €2,000, 20% tax). */
async function approvedQuote(ctx: RequestContext, dealId = fixture.dealId) {
    const productId = ctx.tenantId === T3 ? fixture.foreignProductId : fixture.productId;
    const { detail } = await createCrmQuote(ctx, { dealId, lines: [{ productId, quantity: '2' }] });
    const q = { quoteId: detail.quote.id, revisionId: detail.current.id, hash: detail.current.contentHash };
    const { revision } = await decide(ctx, q.revisionId, 'SUBMIT', q.hash);
    expect(revision.status).toBe('APPROVED');
    return q;
}

async function acceptedQuote(ctx: RequestContext, dealId = fixture.dealId) {
    const q = await approvedQuote(ctx, dealId);
    await decide(ctx, q.revisionId, 'PRESENT', q.hash);
    const { revision } = await decide(ctx, q.revisionId, 'ACCEPT', q.hash);
    expect(revision.status).toBe('ACCEPTED');
    return q;
}

async function opened(ctx: RequestContext, revisionId: string, extra: { customerReference?: string } = {}): Promise<CrmSalesOrderDetail> {
    const r = await createCrmSalesOrder(ctx, { revisionId, ...extra });
    expect(r.outcome).toBe('CREATED');
    return r.order!;
}

function confirm(ctx: RequestContext, order: CrmSalesOrderDetail, extra: { commandId?: string; confirmedAt?: string; channel?: string } = {}) {
    return confirmCrmSalesOrder(ctx, order.order.id, {
        channel: extra.channel ?? 'EMAIL',
        confirmedAt: extra.confirmedAt ?? new Date().toISOString(),
        expectedVersion: order.order.version,
        commandId: extra.commandId ?? randomUUID(),
    });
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

/** An intent for this revision written straight to the table, as any path would. */
async function insertIntent(revisionId: string) {
    const rev = await prisma.crmQuoteRevision.findUniqueOrThrow({
        where: { id: revisionId },
        select: {
            tenantId: true, quoteId: true, revisionNumber: true, currency: true, netMinor: true, taxMinor: true, grossMinor: true, contentHash: true,
            quote: { select: { quoteNumber: true, deal: { select: { id: true, accountId: true } } } },
        },
    });
    const decision = await prisma.crmQuoteDecision.findFirstOrThrow({ where: { revisionId, action: 'ACCEPT' }, select: { id: true } });
    return asAppUser(rev.tenantId, (tx) =>
        tx.$executeRawUnsafe(
            `INSERT INTO "CrmInvoiceIntent" ("id", "tenantId", "quoteId", "revisionId", "dealId", "accountId", "contractVersion",
                "quoteNumber", "revisionNumber", "currency", "netMinor", "taxMinor", "grossMinor", "contentHash",
                "acceptanceDecisionId", "documentsJson", "offeredByUserId", "updatedAt")
             VALUES ($1, $2, $3, $4, $5, $6, 'crm-invoice-intent/1', $7, $8, $9, $10, $11, $12, $13, $14, '[]'::jsonb, $15, now())`,
            randomUUID(), rev.tenantId, rev.quoteId, revisionId, rev.quote.deal.id, rev.quote.deal.accountId, rev.quote.quoteNumber,
            rev.revisionNumber, rev.currency, rev.netMinor, rev.taxMinor, rev.grossMinor, rev.contentHash, decision.id, user.seller,
        ),
    );
}

async function setPolicy(policy: 'DIRECT' | 'ORDER_REQUIRED') {
    const manager = await ctxOf(T1, user.manager);
    const now = await getCrmOrderSettings(manager);
    return updateCrmOrderSettings(manager, { orderPolicy: policy, expectedVersion: now.version, reviewedOpenOrders: now.openOrders });
}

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
        const email = `cqord-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQORD ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.manager, role: Role.ADMIN },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T1, userId: user.seller2, role: Role.EDITOR },
            { tenantId: T1, userId: user.reader, role: Role.READER },
            { tenantId: T2, userId: user.owner2, role: Role.OWNER },
            { tenantId: T3, userId: user.owner3, role: Role.OWNER },
        ],
    });

    const seller = await ctxOf(T1, user.seller);
    const seller2 = await ctxOf(T1, user.seller2);
    for (const [tenantId, who] of [[T1, user.manager], [T3, user.owner3]] as const) {
        const manager = await ctxOf(tenantId, who);
        const settings = await getCrmQuoteSettings(manager);
        await updateCrmQuoteSettings(manager, {
            expectedVersion: settings.version,
            seller: { legalName: 'Синтетичен Продавач ЕООД', address: 'ул. Примерна 1, София', vatNumber: 'BG000000000' },
        });
        const productId = (await createCrmProduct(manager, { productName: 'Пакет обзавеждане', unitLabel: 'бр.', unitPrice: '2000', taxRatePercent: '20' })).id;
        if (tenantId === T1) fixture.productId = productId;
        else fixture.foreignProductId = productId;
    }

    const account = await createCrmAccount(seller, { name: 'Пример Трейд ООД' });
    const pipeline = (await listCrmPipelines(seller))[0];
    fixture.lostStageId = pipeline.stages.find((s) => s.kind === 'LOST')!.id;
    fixture.dealId = (await createCrmDeal(seller, { accountId: account.id, title: 'Fit-out', amount: '4800' })).deal.id;
    fixture.otherSellerDealId = (await createCrmDeal(seller2, { accountId: account.id, title: 'Second site', amount: '4800' })).deal.id;
    const hidden = await createCrmAccount(seller2, { name: 'Hidden Holdings', visibility: 'PRIVATE' });
    fixture.privateDealId = (await createCrmDeal(seller2, { accountId: hidden.id, title: 'Hidden deal', amount: '4800' })).deal.id;

    const foreign = await ctxOf(T3, user.owner3);
    const foreignAccount = await createCrmAccount(foreign, { name: 'Foreign Buyer Ltd' });
    fixture.foreignDealId = (await createCrmDeal(foreign, { accountId: foreignAccount.id, title: 'Foreign deal', amount: '4800' })).deal.id;
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.crmInvoiceIntentEvent.deleteMany(inTenants);
    await prisma.crmInvoiceIntent.deleteMany(inTenants);
    await prisma.crmSalesOrderEvent.deleteMany(inTenants);
    await prisma.crmSalesOrderLine.deleteMany(inTenants);
    await prisma.crmSalesOrder.deleteMany(inTenants);
    await prisma.crmOrderSettings.deleteMany(inTenants);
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
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    await prisma.user.deleteMany({ where: { id: { in: Object.values(user) } } });
});

describe('opening an order', () => {
    it('release gate: an accepted revision opens one draft order that copies its figures and lines, and replays under its key', async () => {
        const seller = await ctxOf(T1, user.seller);
        const seller2 = await ctxOf(T1, user.seller2);
        const q = await acceptedQuote(seller);
        const createKey = `open-${randomUUID()}`;

        const first = await createCrmSalesOrder(seller, {
            revisionId: q.revisionId,
            customerReference: 'PO-77',
            shopReference: 'SHOP-12',
            note: 'Phoned in by the buyer',
            createKey,
        });
        expect(first).toMatchObject({ outcome: 'CREATED', replayed: false });
        const order = first.order!;
        expect(order.order).toMatchObject({
            status: 'DRAFT',
            version: 1,
            revisionId: q.revisionId,
            quoteId: q.quoteId,
            dealId: fixture.dealId,
            currency: 'EUR',
            netMinor: 400_000,
            taxMinor: 80_000,
            grossMinor: 480_000,
            contentHash: q.hash,
            lineCount: 1,
            customerReference: 'PO-77',
            shopReference: 'SHOP-12',
            confirmedAt: null,
        });
        expect(order.order.orderReference).toMatch(/^SO-\d{4}$/);
        expect(order.lines).toEqual([expect.objectContaining({ position: 1, quantity: '2', unitLabel: 'бр.', grossMinor: 480_000 })]);
        expect(order.events).toEqual([expect.objectContaining({ kind: 'CREATED', toStatus: 'DRAFT', toVersion: 1, note: 'Phoned in by the buyer' })]);
        expect(order.can).toEqual({ confirm: true, cancel: true, offer: false, checkStock: false, refreshStock: false });
        expect(order.intent).toBeNull();

        // The note is stored encrypted.
        const stored = await prisma.crmSalesOrderEvent.findFirstOrThrow({ where: { orderId: order.order.id }, select: { id: true } });
        const raw = await prisma.$queryRawUnsafe<{ orderNote: string }[]>(`SELECT "orderNote" FROM "CrmSalesOrderEvent" WHERE "id" = $1`, stored.id);
        expect(raw[0].orderNote).not.toContain('Phoned in');

        // The same key and input replays; the key with other input is refused.
        const again = await createCrmSalesOrder(seller, {
            revisionId: q.revisionId,
            customerReference: 'PO-77',
            shopReference: 'SHOP-12',
            note: 'Phoned in by the buyer',
            createKey,
        });
        expect(again).toMatchObject({ outcome: 'CREATED', replayed: true, order: { order: { id: order.order.id } } });
        await expect(createCrmSalesOrder(seller, { revisionId: q.revisionId, customerReference: 'PO-78', createKey }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_ORDER_KEY_REUSED' } });

        // Anybody opening the revision again gets its one order.
        const second = await createCrmSalesOrder(seller2, { revisionId: q.revisionId });
        expect(second).toMatchObject({ outcome: 'EXISTING', order: { order: { id: order.order.id } } });
        expect(await prisma.crmSalesOrder.count({ where: { revisionId: q.revisionId } })).toBe(1);

        // The account's timeline and the audit trail record the opening.
        expect(await prisma.crmTimelineEvent.count({ where: { tenantId: T1, kind: 'ORDER_CREATED' } })).toBeGreaterThanOrEqual(1);
        expect(await prisma.auditLog.count({ where: { tenantId: T1, action: 'CRM_SALES_ORDER_CREATED', entityId: order.order.id } })).toBe(1);
    });

    it('refuses a revision not accepted, at a private account, on a lost deal or somebody else’s deal, and names nothing out of sight', async () => {
        const seller = await ctxOf(T1, user.seller);
        const seller2 = await ctxOf(T1, user.seller2);

        const approved = await approvedQuote(seller);
        const privateQuote = await acceptedQuote(seller2, fixture.privateDealId);
        const theirs = await acceptedQuote(seller2, fixture.otherSellerDealId);
        const lostAccount = await createCrmAccount(seller, { name: 'Lost Order Ltd' });
        const lostDealId = (await createCrmDeal(seller, { accountId: lostAccount.id, title: 'Lost later', amount: '4800' })).deal.id;
        const lostQuote = await acceptedQuote(seller, lostDealId);
        const lostDeal = await prisma.crmDeal.findUniqueOrThrow({ where: { id: lostDealId }, select: { version: true } });
        await moveCrmDeal(seller, lostDealId, { toStageId: fixture.lostStageId, expectedVersion: lostDeal.version, commandId: randomUUID(), lostReason: 'PRICE' });
        const foreign = await acceptedQuote(await ctxOf(T3, user.owner3), fixture.foreignDealId);

        const codeOf = async (ctx: RequestContext, revisionId: string) => (await createCrmSalesOrder(ctx, { revisionId })).refusal?.code ?? null;
        expect(await codeOf(seller, approved.revisionId)).toBe('NOT_ACCEPTED');
        expect(await codeOf(seller2, privateQuote.revisionId)).toBe('ACCOUNT_PRIVATE');
        expect(await codeOf(seller, privateQuote.revisionId)).toBe('NOT_FOUND');
        expect(await codeOf(seller, lostQuote.revisionId)).toBe('DEAL_LOST');
        expect(await codeOf(seller, theirs.revisionId)).toBe('NOT_YOURS');
        expect(await codeOf(seller, foreign.revisionId)).toBe('NOT_FOUND');
        expect(await codeOf(seller, 'not-an-id')).toBe('NOT_FOUND');
        expect(await prisma.auditLog.count({ where: { tenantId: T1, action: 'AUTHZ_DENIED', entityId: theirs.revisionId } })).toBeGreaterThanOrEqual(1);

        // A sales manager may open an order on a team deal that is not theirs.
        const manager = await ctxOf(T1, user.manager);
        expect(await createCrmSalesOrder(manager, { revisionId: theirs.revisionId })).toMatchObject({ outcome: 'CREATED' });
        expect(await prisma.crmSalesOrder.count({ where: { revisionId: { in: [approved.revisionId, privateQuote.revisionId, lostQuote.revisionId, foreign.revisionId] } } })).toBe(0);
    });

    it('refuses a bad key, a reader and a workspace without CRM', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await acceptedQuote(seller);
        await expect(createCrmSalesOrder(seller, { revisionId: q.revisionId, createKey: 'bad key!' })).rejects.toMatchObject({ status: 400 });
        await expect(createCrmSalesOrder(seller, { revisionId: q.revisionId, customerReference: 'x'.repeat(101) })).rejects.toMatchObject({ status: 400 });
        await expect(createCrmSalesOrder(await ctxOf(T1, user.reader), { revisionId: q.revisionId })).rejects.toMatchObject({ status: 403 });
        await expect(createCrmSalesOrder(await ctxOf(T2, user.owner2), { revisionId: q.revisionId })).rejects.toMatchObject({ status: 404 });
        expect(await prisma.crmSalesOrder.count({ where: { revisionId: q.revisionId } })).toBe(0);
    });
});

describe('confirming and cancelling', () => {
    it('confirms a draft once, naming its version, and replays under the command id', async () => {
        const seller = await ctxOf(T1, user.seller);
        const seller2 = await ctxOf(T1, user.seller2);
        const q = await acceptedQuote(seller);
        const order = await opened(seller, q.revisionId);

        await expect(confirmCrmSalesOrder(seller, order.order.id, {
            channel: 'EMAIL', confirmedAt: new Date().toISOString(), expectedVersion: 2, commandId: randomUUID(),
        })).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STALE_VERSION', latest: { id: order.order.id, version: 1 } } });
        await expect(confirm(seller, order, { confirmedAt: new Date(Date.now() + 60 * 60 * 1000).toISOString() }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_ORDER_CONFIRMED_AT_FUTURE' } });
        await expect(confirm(seller, order, { confirmedAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString() }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_ORDER_CONFIRMED_AT_BEFORE_QUOTE' } });
        await expect(confirm(seller, order, { channel: 'CARRIER_PIGEON' })).rejects.toMatchObject({ status: 400, details: { reason: 'CRM_ORDER_CHANNEL' } });
        // Only somebody who may work the deal confirms it.
        await expect(confirm(seller2, order)).rejects.toMatchObject({ status: 403 });

        const commandId = randomUUID();
        const confirmedAt = new Date().toISOString();
        const done = await confirm(seller, order, { commandId, confirmedAt, channel: 'PURCHASE_ORDER' });
        expect(done.replayed).toBe(false);
        expect(done.order.order).toMatchObject({ status: 'CONFIRMED', version: 2, confirmationChannel: 'PURCHASE_ORDER' });
        expect(done.order.order.confirmedAt?.toISOString()).toBe(confirmedAt);
        expect(done.event).toMatchObject({ kind: 'CONFIRMED', fromStatus: 'DRAFT', toStatus: 'CONFIRMED', toVersion: 2, channel: 'PURCHASE_ORDER' });
        expect(done.order.can).toEqual({ confirm: false, cancel: true, offer: true, checkStock: false, refreshStock: false });

        const replay = await confirm(seller, order, { commandId, confirmedAt, channel: 'PURCHASE_ORDER' });
        expect(replay).toMatchObject({ replayed: true, event: { id: done.event.id } });
        await expect(confirm(seller, order, { commandId, confirmedAt, channel: 'EMAIL' }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_ORDER_COMMAND_REUSED' } });
        await expect(confirm(seller, done.order)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_ORDER_STATE' } });
        expect(await prisma.crmSalesOrderEvent.count({ where: { orderId: order.order.id, kind: 'CONFIRMED' } })).toBe(1);
    });

    it('cancels with a closed reason (a note for OTHER), and one of two cancellations at the same version wins', async () => {
        const seller = await ctxOf(T1, user.seller);
        const manager = await ctxOf(T1, user.manager);
        const q = await acceptedQuote(seller);
        const order = await opened(seller, q.revisionId);

        await expect(cancelCrmSalesOrder(seller, order.order.id, { reasonCode: 'OTHER', expectedVersion: 1, commandId: randomUUID() }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_ORDER_CANCEL_NOTE_REQUIRED' } });
        await expect(cancelCrmSalesOrder(seller, order.order.id, { reasonCode: 'BORED', expectedVersion: 1, commandId: randomUUID() }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_ORDER_CANCEL_REASON' } });

        const results = await Promise.allSettled([
            cancelCrmSalesOrder(seller, order.order.id, { reasonCode: 'CUSTOMER_REQUEST', expectedVersion: 1, commandId: randomUUID() }),
            cancelCrmSalesOrder(manager, order.order.id, { reasonCode: 'DUPLICATE', expectedVersion: 1, commandId: randomUUID() }),
        ]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
        expect(lost.reason).toMatchObject({ status: 409, details: { reason: 'CRM_STALE_VERSION' } });
        const after = await getCrmSalesOrder(seller, order.order.id);
        expect(after.order).toMatchObject({ status: 'CANCELLED', version: 2 });
        expect(after.can).toEqual({ confirm: false, cancel: false, offer: false, checkStock: false, refreshStock: false });
        expect(await prisma.crmSalesOrderEvent.count({ where: { orderId: order.order.id, kind: 'CANCELLED' } })).toBe(1);

        // A cancelled order no longer takes the revision: a new one may be opened.
        const fresh = await createCrmSalesOrder(seller, { revisionId: q.revisionId });
        expect(fresh.outcome).toBe('CREATED');
        expect(fresh.order!.order.id).not.toBe(order.order.id);
    });
});

describe('the two finance paths', () => {
    it('release gate: a direct offer and an order offer on the same revision resolve to one invoice instruction', async () => {
        const seller = await ctxOf(T1, user.seller);
        const manager = await ctxOf(T1, user.manager);
        const q = await acceptedQuote(seller);

        const direct = await offerCrmInvoiceIntents(seller, { revisionIds: [q.revisionId] });
        expect(direct.rows[0]).toMatchObject({ outcome: 'CREATED', orderId: null });
        const intentId = direct.rows[0].intent!.id;

        // An order opened afterwards shares the revision's intent.
        const order = await opened(seller, q.revisionId, { customerReference: 'PO-SAME' });
        expect(order.intent).toMatchObject({ id: intentId });
        expect(order.can.offer).toBe(false);
        const confirmed = (await confirm(seller, order)).order;
        expect(confirmed.can.offer).toBe(false);

        const viaOrder = await offerCrmInvoiceIntents(seller, { orderIds: [order.order.id] });
        expect(viaOrder.rows[0]).toMatchObject({ outcome: 'EXISTING', orderId: order.order.id, revisionId: q.revisionId, intent: { id: intentId } });
        expect(await prisma.crmInvoiceIntent.count({ where: { revisionId: q.revisionId } })).toBe(1);

        // Finance sees the order beside its entry, and the order is not cancelled under it.
        const seen = await getCrmInvoiceIntent(manager, intentId);
        expect(seen.order).toMatchObject({ id: order.order.id, orderReference: order.order.orderReference, status: 'CONFIRMED' });
        await expect(cancelCrmSalesOrder(seller, order.order.id, { reasonCode: 'CUSTOMER_REQUEST', expectedVersion: confirmed.order.version, commandId: randomUUID() }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_ORDER_INVOICE_INTENT_EXISTS', intentId } });
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `UPDATE "CrmSalesOrder" SET "status" = 'CANCELLED', "cancelReasonCode" = 'DUPLICATE', "version" = "version" + 1 WHERE "id" = $1`, order.order.id,
        ))).rejects.toThrow(/CRM_SALES_ORDER_INVOICE_INTENT/);
    });

    it('holds a draft order’s revision back, takes a confirmed order through, and stops a cancelled one', async () => {
        const seller = await ctxOf(T1, user.seller);

        const q = await acceptedQuote(seller);
        // The quote page offers opening an order as the usecase decides it:
        // the deal's worker may, a reader and a second seller may not.
        expect((await getCrmQuote(seller, q.quoteId)).finance.orderOpen).toEqual({ allowed: true, refusal: null });
        expect((await getCrmQuote(await ctxOf(T1, user.seller2), q.quoteId)).finance.orderOpen).toEqual({ allowed: false, refusal: 'NOT_YOURS' });
        const order = await opened(seller, q.revisionId, { customerReference: 'PO-ORDER-PATH' });
        const held = await offerCrmInvoiceIntents(seller, { revisionIds: [q.revisionId], orderIds: [order.order.id] });
        expect(held.rows.map((r) => [r.outcome, r.exclusion?.code ?? null, r.orderId])).toEqual([
            ['EXCLUDED', 'ORDER_NOT_CONFIRMED', null],
            ['EXCLUDED', 'ORDER_NOT_CONFIRMED', order.order.id],
        ]);
        await expect(insertIntent(q.revisionId)).rejects.toThrow(/CRM_INVOICE_INTENT_ORDER_NOT_CONFIRMED/);

        // The quote page says why it is held back.
        const quote = await getCrmQuote(seller, q.quoteId);
        expect(quote.finance.order).toMatchObject({ id: order.order.id, status: 'DRAFT' });
        expect(quote.finance.orderOpen).toEqual({ allowed: false, refusal: 'ORDER_EXISTS' });

        await confirm(seller, order);
        const through = await offerCrmInvoiceIntents(seller, { orderIds: [order.order.id] });
        expect(through.rows[0]).toMatchObject({ outcome: 'CREATED', orderId: order.order.id, intent: { orderReference: 'PO-ORDER-PATH' } });
        const direct = await offerCrmInvoiceIntents(seller, { revisionIds: [q.revisionId] });
        expect(direct.rows[0]).toMatchObject({ outcome: 'EXISTING', intent: { id: through.rows[0].intent!.id } });

        const stopped = await acceptedQuote(seller);
        const cancelled = await opened(seller, stopped.revisionId);
        await cancelCrmSalesOrder(seller, cancelled.order.id, { reasonCode: 'NOT_CONFIRMED', expectedVersion: 1, commandId: randomUUID() });
        expect((await getCrmQuote(seller, stopped.quoteId)).finance).toMatchObject({ order: null, orderOpen: { allowed: true, refusal: null } });
        const refused = await offerCrmInvoiceIntents(seller, { revisionIds: [stopped.revisionId], orderIds: [cancelled.order.id] });
        expect(refused.rows.map((r) => [r.outcome, r.exclusion?.code ?? null])).toEqual([
            ['EXCLUDED', 'ORDER_CANCELLED'],
            ['EXCLUDED', 'ORDER_CANCELLED'],
        ]);
        await expect(insertIntent(stopped.revisionId)).rejects.toThrow(/CRM_INVOICE_INTENT_ORDER_CANCELLED/);
        expect(await prisma.crmInvoiceIntent.count({ where: { revisionId: stopped.revisionId } })).toBe(0);
    });

    it('order required: a sales manager in person changes the policy after reviewing the open orders, and finance then takes only confirmed orders', async () => {
        const seller = await ctxOf(T1, user.seller);
        const manager = await ctxOf(T1, user.manager);
        const before = await getCrmOrderSettings(manager);
        expect(before.orderPolicy).toBe('DIRECT');
        expect(before.openOrders).toBe(await prisma.crmSalesOrder.count({ where: { tenantId: T1, status: { in: ['DRAFT', 'CONFIRMED', 'PARTIALLY_FULFILLED'] } } }));

        const change = { orderPolicy: 'ORDER_REQUIRED', expectedVersion: before.version, reviewedOpenOrders: before.openOrders };
        await expect(updateCrmOrderSettings(manager, { ...change, reviewedOpenOrders: before.openOrders + 1 }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_ORDER_POLICY_REVIEW_STALE', openOrders: before.openOrders } });
        await expect(updateCrmOrderSettings(manager, { ...change, expectedVersion: before.version + 1 }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STALE_VERSION' } });
        await expect(updateCrmOrderSettings({ ...manager, apiKeyId: 'key-1' }, change))
            .rejects.toMatchObject({ status: 403, details: { reason: 'CRM_ORDER_POLICY_NEEDS_A_PERSON' } });
        await expect(updateCrmOrderSettings(seller, change)).rejects.toMatchObject({ status: 403 });
        await expect(updateCrmOrderSettings(manager, { ...change, orderPolicy: 'SOMETIMES' })).rejects.toMatchObject({ status: 400 });

        try {
            const after = await updateCrmOrderSettings(manager, change);
            expect(after).toMatchObject({ orderPolicy: 'ORDER_REQUIRED', version: before.version + 1 });
            expect(await prisma.auditLog.count({ where: { tenantId: T1, action: 'CRM_ORDER_POLICY_CHANGED' } })).toBe(1);

            const q = await acceptedQuote(seller);
            const direct = await offerCrmInvoiceIntents(seller, { revisionIds: [q.revisionId] });
            expect(direct.rows[0]).toMatchObject({ outcome: 'EXCLUDED', exclusion: { code: 'ORDER_REQUIRED' } });
            await expect(insertIntent(q.revisionId)).rejects.toThrow(/CRM_INVOICE_INTENT_ORDER_REQUIRED/);
            expect((await getCrmQuote(seller, q.quoteId)).finance.orderPolicy).toBe('ORDER_REQUIRED');

            const order = await opened(seller, q.revisionId);
            await confirm(seller, order);
            const through = await offerCrmInvoiceIntents(seller, { orderIds: [order.order.id] });
            expect(through.rows[0]).toMatchObject({ outcome: 'CREATED', orderId: order.order.id, intent: { orderReference: order.order.orderReference } });
        } finally {
            await setPolicy('DIRECT');
        }
    });
});

describe('reading orders', () => {
    it('lists the orders a person may see, newest first, by status and deal, a page at a time', async () => {
        const seller = await ctxOf(T1, user.seller);
        const seller2 = await ctxOf(T1, user.seller2);
        const privateQuote = await acceptedQuote(seller2, fixture.privateDealId);
        const hidden = await createCrmSalesOrder(seller2, { revisionId: privateQuote.revisionId });
        expect(hidden.refusal?.code).toBe('ACCOUNT_PRIVATE');

        const a = await opened(seller, (await acceptedQuote(seller)).revisionId);
        const b = await opened(seller, (await acceptedQuote(seller)).revisionId);
        await confirm(seller, b);

        const firstPage = await listCrmSalesOrders(seller, { dealId: fixture.dealId, limit: 1 });
        expect(firstPage.items.map((o) => o.id)).toEqual([b.order.id]);
        expect(firstPage.nextCursor).not.toBeNull();
        const secondPage = await listCrmSalesOrders(seller, { dealId: fixture.dealId, limit: 1, cursor: firstPage.nextCursor });
        expect(secondPage.items.map((o) => o.id)).toEqual([a.order.id]);

        const confirmed = await listCrmSalesOrders(seller, { status: 'CONFIRMED', limit: 100 });
        expect(confirmed.items.every((o) => o.status === 'CONFIRMED')).toBe(true);
        expect(confirmed.items.map((o) => o.id)).toContain(b.order.id);
        await expect(listCrmSalesOrders(seller, { status: 'SHIPPED' })).rejects.toMatchObject({ status: 400 });

        // What the assistant is told: the same orders, by the same rule, without the references somebody typed.
        const told = await findCrmOrders(seller, { status: 'CONFIRMED' });
        expect([told.total, told.items.map((o) => o.orderId)]).toEqual([confirmed.items.length, confirmed.items.map((o) => o.id).slice(0, CRM_ASSISTANT_PAGE)]);
        const asked = await readCrmOrder(seller, b.order.orderReference);
        expect(asked).toEqual(await readCrmOrder(seller, b.order.id));
        expect(asked).toMatchObject({ orderReference: b.order.orderReference, accountName: 'Пример Трейд ООД', dealTitle: 'Fit-out', gross: '4800.00', lineCount: 1, lines: [{ unit: 'бр.', ordered: '2', delivered: '0', returned: '0' }] });
        expect(Object.keys(asked)).not.toEqual(expect.arrayContaining([expect.stringMatching(/customerReference|shopReference|createdBy|note/i)]));

        // A reader sees the orders of the deals they see, and changes none of them.
        const reader = await ctxOf(T1, user.reader);
        expect((await getCrmSalesOrder(reader, a.order.id)).can).toEqual({ confirm: false, cancel: false, offer: false, checkStock: false, refreshStock: false });
        await expect(confirm(reader, a)).rejects.toMatchObject({ status: 403 });
    });

    it('another workspace and a workspace without CRM see no order', async () => {
        const seller = await ctxOf(T1, user.seller);
        const order = await opened(seller, (await acceptedQuote(seller)).revisionId);

        const foreign = await ctxOf(T3, user.owner3);
        await expect(getCrmSalesOrder(foreign, order.order.id)).rejects.toMatchObject({ status: 404 });
        expect((await listCrmSalesOrders(foreign, { limit: 100 })).items.map((o) => o.id)).not.toContain(order.order.id);
        await expect(confirm(foreign, order)).rejects.toMatchObject({ status: 404 });
        await expect(readCrmOrder(foreign, order.order.id)).rejects.toMatchObject({ status: 404 });
        expect((await findCrmOrders(foreign)).items.map((o) => o.orderId)).not.toContain(order.order.id);
        await expect(findCrmOrders(await ctxOf(T2, user.owner2))).rejects.toMatchObject({ status: 404 });
        await expect(getCrmSalesOrder(await ctxOf(T2, user.owner2), order.order.id)).rejects.toMatchObject({ status: 404 });
        await expect(listCrmSalesOrders(await ctxOf(T2, user.owner2))).rejects.toMatchObject({ status: 404 });
        await expect(getCrmOrderSettings(await ctxOf(T2, user.owner2))).rejects.toMatchObject({ status: 404 });
    });
});

describe('the database', () => {
    it('refuses an order that is not its accepted revision’s, a changed term, a skipped step, a missing line and a delete', async () => {
        const seller = await ctxOf(T1, user.seller);
        const order = await opened(seller, (await acceptedQuote(seller)).revisionId);
        const approved = await approvedQuote(seller);
        const accepted = await acceptedQuote(seller);
        const rev = await prisma.crmQuoteRevision.findUniqueOrThrow({
            where: { id: accepted.revisionId },
            select: { quoteId: true, revisionNumber: true, currency: true, netMinor: true, taxMinor: true, grossMinor: true, contentHash: true, lineCount: true, quote: { select: { quoteNumber: true, deal: { select: { id: true, accountId: true } } } } },
        });
        const insertOrder = (revisionId: string, grossMinor = rev.grossMinor, number = 9000 + Math.floor(Math.random() * 900)) =>
            asAppUser(T1, (tx) => tx.$executeRawUnsafe(
                `INSERT INTO "CrmSalesOrder" ("id", "tenantId", "orderNumber", "quoteId", "revisionId", "dealId", "accountId", "quoteNumber",
                    "revisionNumber", "currency", "netMinor", "taxMinor", "grossMinor", "contentHash", "lineCount", "createdByUserId", "updatedAt")
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, now())`,
                randomUUID(), T1, number, rev.quoteId, revisionId, rev.quote.deal.id, rev.quote.deal.accountId, rev.quote.quoteNumber,
                rev.revisionNumber, rev.currency, rev.netMinor, grossMinor - rev.netMinor, grossMinor, rev.contentHash, rev.lineCount, user.seller,
            ));

        await expect(insertOrder(approved.revisionId)).rejects.toThrow(/CRM_SALES_ORDER_NOT_ACCEPTED/);
        await expect(insertOrder(accepted.revisionId, rev.grossMinor + 1)).rejects.toThrow(/CRM_SALES_ORDER_REVISION/);
        // An order with none of its revision's lines is refused when its transaction commits.
        await expect(insertOrder(accepted.revisionId)).rejects.toThrow(/CRM_SALES_ORDER_LINES/);

        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmSalesOrder" SET "customerReference" = 'changed' WHERE "id" = $1`, order.order.id)))
            .rejects.toThrow(/CRM_SALES_ORDER_FROZEN/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `UPDATE "CrmSalesOrder" SET "status" = 'FULFILLED', "confirmedAt" = now(), "confirmationChannel" = 'EMAIL', "version" = 2 WHERE "id" = $1`, order.order.id,
        ))).rejects.toThrow(/CRM_SALES_ORDER_GRAPH/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmSalesOrderLine" SET "quantity" = '3' WHERE "orderId" = $1`, order.order.id)))
            .rejects.toThrow(/CRM_SALES_ORDER_LINE_FROZEN/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmSalesOrderEvent" SET "toVersion" = 9 WHERE "orderId" = $1`, order.order.id)))
            .rejects.toThrow(/CRM_SALES_ORDER_EVENT_WRITTEN_ONCE/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmSalesOrder" WHERE "id" = $1`, order.order.id))).rejects.toThrow(/permission denied/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmSalesOrderEvent" WHERE "orderId" = $1`, order.order.id))).rejects.toThrow(/permission denied/);

        // Another workspace's context, and a context not holding CRM, read none of it.
        const seen = await asAppUser(T3, (tx) => tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*)::bigint AS n FROM "CrmSalesOrder" WHERE "id" = $1`, order.order.id));
        expect(Number(seen[0].n)).toBe(0);
        const noModule = await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL ROLE app_user`);
            await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', $1, true)`, T1);
            await tx.$executeRawUnsafe(`SELECT set_config('app.held_modules', '', true)`);
            return tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*)::bigint AS n FROM "CrmSalesOrderLine" WHERE "orderId" = $1`, order.order.id);
        });
        expect(Number(noModule[0].n)).toBe(0);
    });
});
