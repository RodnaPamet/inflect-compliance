/**
 * P10.2 — CRM'S FULFILMENT MIRROR FROM THE STOCK PROVIDER (Inflect Business),
 * against the real database with row-level security live.
 *
 * The rules this part carries: one stock connection is in use per workspace,
 * managed by a person holding `crm.team_manage`; a product is linked to a
 * provider item only after the provider answers for it, against the link it
 * replaces, replayed under its command; deliveries and returns are READ from
 * the provider and mirrored onto the order they name, each once by its source
 * id (a replay is counted once, a changed re-send keeps the first reading),
 * never past what was ordered, never in another unit, never twice under one
 * delivery reference, and only on a confirmed order; the order moves into and
 * between partial and full fulfilment only by those movements; availability
 * is read live per line with the provider's own time, and a stale figure, an
 * unavailable provider and an unlinked line never say there is enough; a
 * cancellation and a delivery at the same moment never both win; a failing
 * provider, an unreadable source id and an expired cursor stop the read
 * without losing a movement; the brake stops reading and keeps what was
 * read; and the database keeps every movement as read and its lines within
 * the order, while a workspace without CRM, or another workspace, sees nothing.
 */
import { randomUUID } from 'crypto';
import { Prisma, PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { createCrmProduct } from '@/app-layer/usecases/crm/products';
import { getCrmQuoteSettings, updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import { createCrmQuote } from '@/app-layer/usecases/crm/quotes';
import { decideCrmQuoteRevision } from '@/app-layer/usecases/crm/quote-decisions';
import { salesOrderReference } from '@/app-layer/usecases/crm/order-policy';
import {
    cancelCrmSalesOrder,
    confirmCrmSalesOrder,
    createCrmSalesOrder,
    getCrmSalesOrder,
    type CrmSalesOrderDetail,
} from '@/app-layer/usecases/crm/orders';
import {
    createCrmStockConnection,
    getCrmStockConnection,
    listCrmStockConnections,
    updateCrmStockConnection,
} from '@/app-layer/usecases/crm/stock-connections';
import { listCrmStockLinks, listCrmStockProviderItems, setCrmStockLink } from '@/app-layer/usecases/crm/stock-links';
import { getCrmOrderAvailability } from '@/app-layer/usecases/crm/stock-availability';
import { refreshCrmStockMovements } from '@/app-layer/usecases/crm/stock-mirror';
import { CRM_ORDER_MOVEMENTS_SHOWN } from '@/app-layer/usecases/crm/stock-fulfilment';

// The brake is a source constant; a getter lets one test hold it.
const mockBrakes = { stock: true };
jest.mock('@/lib/crm/order-brake', () => ({
    CRM_ORDER_CREATION_ACTIVE: true,
    get CRM_STOCK_REFRESH_ACTIVE() {
        return mockBrakes.stock;
    },
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `cqstk-a-${SUITE}`;
const ORG_B = `cqstk-b-${SUITE}`;
const ORG_C = `cqstk-c-${SUITE}`;
/** CRM alone (EXPLICIT policy, CRM granted). */
const T1 = `cqstk-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cqstk-t2-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cqstk-t3-${SUITE}`;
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

/** When every fixture movement happened, so a re-send of the same movement hashes alike. */
const OCCURRED = new Date('2026-12-18T09:00:00.000Z');

const fixture = {
    connectionId: '',
    foreignConnectionId: '',
    dealId: '',
    foreignDealId: '',
    /** Linked to ITEM-FRESH (12 on hand, 3 reserved, read now). */
    pFresh: '',
    /** Linked to ITEM-STALE (50 on hand, read two hours ago). */
    pStale: '',
    /** Linked to ITEM-ZERO (nothing on hand, read now). */
    pZero: '',
    /** Linked to an item the provider does not answer for. */
    pDown: '',
    /** Linked to nothing. */
    pNone: '',
    /** For the link tests. */
    pSpare: '',
    /** In the other workspace, linked to F-ITEM. */
    pForeign: '',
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

/** A draft order on an accepted quote with these lines. */
async function draftOrder(ctx: RequestContext, dealId: string, lines: { productId: string; quantity: string }[]): Promise<CrmSalesOrderDetail> {
    const { detail } = await createCrmQuote(ctx, { dealId, lines });
    const revisionId = detail.current.id;
    const hash = detail.current.contentHash;
    for (const action of ['SUBMIT', 'PRESENT', 'ACCEPT'] as const) await decide(ctx, revisionId, action, hash);
    const opened = await createCrmSalesOrder(ctx, { revisionId });
    expect(opened.outcome).toBe('CREATED');
    return opened.order!;
}

/** A confirmed order on an accepted quote with these lines. */
async function confirmedOrder(ctx: RequestContext, dealId: string, lines: { productId: string; quantity: string }[]): Promise<CrmSalesOrderDetail> {
    const draft = await draftOrder(ctx, dealId, lines);
    const done = await confirmCrmSalesOrder(ctx, draft.order.id, {
        channel: 'EMAIL',
        confirmedAt: new Date().toISOString(),
        expectedVersion: draft.order.version,
        commandId: randomUUID(),
    });
    expect(done.order.order.status).toBe('CONFIRMED');
    return done.order;
}

/** A movement line in the provider's shape. */
function line(quantity: string, over: Record<string, unknown> = {}) {
    return { externalItemId: 'ITEM-FRESH', unitCode: 'pcs', quantity, warehouseCode: 'WH1', ...over };
}

const lastSeq: Record<string, number> = {};

/** Put a movement in the synthetic provider's feed, after the connection's last one. */
async function feed(
    tenantId: string,
    connectionId: string,
    m: { sourceId: string; kind?: string; orderNumber: number | string; deliveryReference?: string | null; lines: unknown },
): Promise<number> {
    const seq = (lastSeq[connectionId] ?? 0) + 1;
    lastSeq[connectionId] = seq;
    await prisma.crmStockFixtureMovement.create({
        data: {
            tenantId,
            connectionId,
            seq,
            sourceId: m.sourceId,
            movementKind: m.kind ?? 'DELIVERY',
            orderReference: typeof m.orderNumber === 'number' ? salesOrderReference(m.orderNumber) : m.orderNumber,
            deliveryReference: m.deliveryReference === undefined ? m.sourceId : m.deliveryReference,
            occurredAt: OCCURRED,
            linesJson: m.lines as Prisma.InputJsonValue,
        },
    });
    return seq;
}

async function balance(tenantId: string, connectionId: string, externalItemId: string, onHand: string, reserved: string, sourceTime = new Date(), unitCode = 'pcs') {
    await prisma.crmStockFixtureBalance.create({
        data: { tenantId, connectionId, externalItemId, itemLabel: `Item ${externalItemId}`, unitCode, warehouseCode: 'WH1', onHand, reserved, sourceTime },
    });
}

async function link(ctx: RequestContext, connectionId: string, productId: string, externalItemId: string) {
    const r = await setCrmStockLink(ctx, connectionId, { productId, externalItemId, expectedLinkId: null, commandId: `link-${randomUUID()}` });
    expect(r.outcome).toBe('LINKED');
    return r.link!;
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
        const email = `cqstk-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQSTK ${k}` } })).id;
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

    for (const [tenantId, who] of [[T1, user.manager], [T3, user.owner3]] as const) {
        const ctx = await ctxOf(tenantId, who);
        const settings = await getCrmQuoteSettings(ctx);
        await updateCrmQuoteSettings(ctx, {
            expectedVersion: settings.version,
            seller: { legalName: 'Синтетичен Продавач ЕООД', address: 'ул. Примерна 1, София', vatNumber: 'BG000000000' },
        });
    }
    const manager = await ctxOf(T1, user.manager);
    const product = async (ctx: RequestContext, productName: string) =>
        (await createCrmProduct(ctx, { productName, unitLabel: 'бр.', unitPrice: '100', taxRatePercent: '20' })).id;
    fixture.pFresh = await product(manager, 'Стол');
    fixture.pStale = await product(manager, 'Маса');
    fixture.pZero = await product(manager, 'Шкаф');
    fixture.pDown = await product(manager, 'Лампа');
    fixture.pNone = await product(manager, 'Монтаж');
    fixture.pSpare = await product(manager, 'Рафт');

    const connection = await createCrmStockConnection(manager, { provider: 'SYNTHETIC', connectionLabel: 'Main warehouse' });
    expect(connection).toMatchObject({ version: 1, disabledAt: null, movementsReadAt: null, linkCount: 0, can: { edit: true, link: true, resume: false } });
    fixture.connectionId = connection.id;
    await balance(T1, connection.id, 'ITEM-FRESH', '12', '3');
    await balance(T1, connection.id, 'ITEM-STALE', '50', '0', new Date(Date.now() - 2 * 60 * 60_000));
    await balance(T1, connection.id, 'ITEM-ZERO', '0', '0');
    await balance(T1, connection.id, 'ITEM-SPARE', '5', '0');
    await balance(T1, connection.id, 'ITEM-KG', '5', '0', new Date(), 'kg');
    await link(manager, connection.id, fixture.pFresh, 'ITEM-FRESH');
    await link(manager, connection.id, fixture.pStale, 'ITEM-STALE');
    await link(manager, connection.id, fixture.pZero, 'ITEM-ZERO');
    // The provider answered for this item when it was linked, and has stopped since.
    await prisma.crmStockItemLink.create({
        data: {
            tenantId: T1,
            connectionId: connection.id,
            productId: fixture.pDown,
            externalItemId: 'unavailable-1',
            providerUnitCode: 'pcs',
            unitLabel: 'бр.',
            linkedByUserId: user.manager,
            commandId: `fixture-${randomUUID()}`,
            commandFingerprint: '0'.repeat(64),
        },
    });

    const seller = await ctxOf(T1, user.seller);
    const account = await createCrmAccount(seller, { name: 'Пример Трейд ООД' });
    fixture.dealId = (await createCrmDeal(seller, { accountId: account.id, title: 'Fit-out', amount: '4800' })).deal.id;

    const foreign = await ctxOf(T3, user.owner3);
    fixture.pForeign = await product(foreign, 'Чужд стол');
    const foreignConnection = await createCrmStockConnection(foreign, { provider: 'SYNTHETIC', connectionLabel: 'Their warehouse' });
    fixture.foreignConnectionId = foreignConnection.id;
    await balance(T3, foreignConnection.id, 'F-ITEM', '40', '0');
    await link(foreign, foreignConnection.id, fixture.pForeign, 'F-ITEM');
    const foreignAccount = await createCrmAccount(foreign, { name: 'Foreign Buyer Ltd' });
    fixture.foreignDealId = (await createCrmDeal(foreign, { accountId: foreignAccount.id, title: 'Foreign deal', amount: '4800' })).deal.id;
});

afterAll(async () => {
    mockBrakes.stock = true;
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.crmInvoiceIntentEvent.deleteMany(inTenants);
    await prisma.crmInvoiceIntent.deleteMany(inTenants);
    await prisma.crmSalesOrderEvent.deleteMany(inTenants);
    await prisma.crmStockMovementLine.deleteMany(inTenants);
    await prisma.crmStockMovement.deleteMany(inTenants);
    await prisma.crmStockItemLink.deleteMany(inTenants);
    await prisma.crmStockFixtureMovement.deleteMany(inTenants);
    await prisma.crmStockFixtureBalance.deleteMany(inTenants);
    await prisma.crmStockConnection.deleteMany(inTenants);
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

describe('the stock connection and its links', () => {
    it('keeps one connection in use, managed by a person holding team_manage', async () => {
        const manager = await ctxOf(T1, user.manager);
        const seller = await ctxOf(T1, user.seller);

        await expect(createCrmStockConnection(manager, { provider: 'SYNTHETIC', connectionLabel: 'Second warehouse' }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STOCK_CONNECTION_IN_USE', connectionId: fixture.connectionId } });
        await expect(createCrmStockConnection(manager, { provider: 'ACME', connectionLabel: 'Other' }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_STOCK_PROVIDER_INVALID' } });
        await expect(listCrmStockConnections(seller)).rejects.toMatchObject({ status: 403, details: { reason: 'CRM_TEAM_MANAGE_REQUIRED' } });
        await expect(listCrmStockConnections({ ...manager, apiKeyId: 'key-1' }))
            .rejects.toMatchObject({ status: 403, details: { reason: 'CRM_STOCK_NEEDS_A_PERSON' } });
        await expect(listCrmStockConnections(await ctxOf(T2, user.owner2))).rejects.toMatchObject({ status: 404 });
        await expect(getCrmStockConnection(await ctxOf(T3, user.owner3), fixture.connectionId)).rejects.toMatchObject({ status: 404 });

        const { connections } = await listCrmStockConnections(manager);
        expect(connections).toEqual([expect.objectContaining({ id: fixture.connectionId, provider: 'SYNTHETIC', linkCount: 4 })]);
        await expect(updateCrmStockConnection(manager, fixture.connectionId, { expectedVersion: 7, connectionLabel: 'Renamed' }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STALE_VERSION' } });
        const renamed = await updateCrmStockConnection(manager, fixture.connectionId, { expectedVersion: 1, connectionLabel: 'Central warehouse' });
        expect(renamed).toMatchObject({ connectionLabel: 'Central warehouse', version: 2 });
    });

    it('links a product only to an item the provider answers for, against the link it replaces, replayed under its command', async () => {
        const manager = await ctxOf(T1, user.manager);
        const conn = fixture.connectionId;
        const set = (externalItemId: string | null, expectedLinkId: string | null, commandId = `link-${randomUUID()}`) =>
            setCrmStockLink(manager, conn, { productId: fixture.pSpare, externalItemId, expectedLinkId, commandId });

        await expect(set('NO-SUCH-ITEM', null)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STOCK_ITEM_UNKNOWN' } });
        await expect(set('timeout-1', null)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STOCK_PROVIDER_UNANSWERED', code: 'TIMEOUT' } });
        await expect(set('bad item!', null)).rejects.toMatchObject({ status: 400 });
        await expect(set('ITEM-SPARE', null, 'short')).rejects.toMatchObject({ status: 400 });
        await expect(setCrmStockLink(await ctxOf(T1, user.seller), conn, { productId: fixture.pSpare, externalItemId: 'ITEM-SPARE', expectedLinkId: null, commandId: `link-${randomUUID()}` }))
            .rejects.toMatchObject({ status: 403 });

        const commandId = `link-${randomUUID()}`;
        const first = await set('ITEM-SPARE', null, commandId);
        expect(first).toMatchObject({ outcome: 'LINKED', replayed: false, retired: null, link: { externalItemId: 'ITEM-SPARE', providerUnitCode: 'pcs', unitLabel: 'бр.', state: 'EFFECTIVE' } });
        const again = await set('ITEM-SPARE', null, commandId);
        expect(again).toMatchObject({ outcome: 'LINKED', replayed: true, link: { id: first.link!.id } });
        await expect(set('ITEM-ZERO', null, commandId)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STOCK_COMMAND_REUSED' } });

        // A link changed meanwhile, an item another product holds, the same link again.
        await expect(set('ITEM-KG', null)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STOCK_LINK_CHANGED', current: { id: first.link!.id } } });
        await expect(set('ITEM-FRESH', first.link!.id)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STOCK_ITEM_TAKEN' } });
        expect(await set('ITEM-SPARE', first.link!.id)).toMatchObject({ outcome: 'UNCHANGED', link: { id: first.link!.id } });

        // Replaced by an item in another unit: the link records the provider's unit.
        const replaced = await set('ITEM-KG', first.link!.id);
        expect(replaced).toMatchObject({ outcome: 'LINKED', link: { externalItemId: 'ITEM-KG', providerUnitCode: 'kg' }, retired: { id: first.link!.id, state: 'RETIRED', retireReasonCode: 'REPLACED' } });
        const removed = await set(null, replaced.link!.id);
        expect(removed).toMatchObject({ outcome: 'UNLINKED', link: null, retired: { id: replaced.link!.id, retireReasonCode: 'UNLINKED' } });
        expect(await set(null, null)).toMatchObject({ outcome: 'UNCHANGED', link: null });

        const { links } = await listCrmStockLinks(manager, conn);
        expect(links.map((l) => l.externalItemId).sort()).toEqual(['ITEM-FRESH', 'ITEM-STALE', 'ITEM-ZERO', 'unavailable-1']);
        // One product's link, as the link dialog reads it before naming the link it replaces.
        expect((await listCrmStockLinks(manager, conn, { productId: fixture.pFresh, limit: 1 })).links)
            .toMatchObject([{ productId: fixture.pFresh, externalItemId: 'ITEM-FRESH', state: 'EFFECTIVE' }]);
        expect((await listCrmStockLinks(manager, conn, { productId: fixture.pSpare })).links).toEqual([]);
        await expect(listCrmStockLinks(manager, conn, { productId: 'x'.repeat(65) }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_PRODUCT_ID_INVALID' } });
        const { items } = await listCrmStockProviderItems(manager, conn, { search: 'item-' });
        expect(items.find((i) => i.externalItemId === 'ITEM-FRESH')).toMatchObject({ unitCode: 'pcs', linkedProduct: { productId: fixture.pFresh } });
        expect(items.find((i) => i.externalItemId === 'ITEM-SPARE')).toMatchObject({ linkedProduct: null });

        // The database: a link is never rewritten nor deleted, and records its product's unit.
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmStockItemLink" SET "externalItemId" = 'ITEM-ZERO' WHERE "id" = $1`, first.link!.id)))
            .rejects.toThrow(/CRM_STOCK_LINK_FROZEN/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmStockItemLink" WHERE "id" = $1`, first.link!.id)))
            .rejects.toThrow(/permission denied/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `INSERT INTO "CrmStockItemLink" ("id", "tenantId", "connectionId", "productId", "externalItemId", "providerUnitCode", "unitLabel", "linkedByUserId", "commandId", "commandFingerprint")
             VALUES ($1, $2, $3, $4, 'ITEM-SPARE', 'pcs', 'kg', $5, $6, repeat('0', 64))`,
            randomUUID(), T1, conn, fixture.pSpare, user.manager, `raw-${randomUUID()}`,
        ))).rejects.toThrow(/CRM_STOCK_LINK_UNIT/);
    });
});

describe('the fulfilment mirror', () => {
    it('release gate: four of ten delivered, then six, the second replayed, one returned: ten delivered, one returned, nine net', async () => {
        const seller = await ctxOf(T1, user.seller);
        const conn = fixture.connectionId;
        const order = await confirmedOrder(seller, fixture.dealId, [{ productId: fixture.pFresh, quantity: '10' }]);
        const orderNumber = order.order.orderNumber;
        expect(order.fulfilment).toMatchObject({
            lines: [{ position: 1, unitLabel: 'бр.', ordered: '10', delivered: '0', returned: '0', net: '0' }],
            movements: [],
            truncated: false,
        });

        await feed(T1, conn, { sourceId: 'DN-1', orderNumber, lines: [line('4')] });
        const first = await refreshCrmStockMovements(seller);
        expect(first).toMatchObject({ connectionId: conn, outcome: 'CAUGHT_UP', read: 1, applied: 1, rejected: 0, replayed: 0, restarted: false });
        let now = await getCrmSalesOrder(seller, order.order.id);
        expect(now.order).toMatchObject({ status: 'PARTIALLY_FULFILLED', version: 3 });
        expect(now.fulfilment.lines[0]).toMatchObject({ delivered: '4', returned: '0', net: '4' });

        await feed(T1, conn, { sourceId: 'DN-2', orderNumber, lines: [line('6')] });
        await feed(T1, conn, { sourceId: 'DN-2', orderNumber, lines: [line('6')] });
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ outcome: 'CAUGHT_UP', read: 2, applied: 1, replayed: 1 });
        now = await getCrmSalesOrder(seller, order.order.id);
        expect(now.order).toMatchObject({ status: 'FULFILLED', version: 4 });
        expect(now.fulfilment.lines[0]).toMatchObject({ delivered: '10', net: '10' });

        // Over-delivery, another unit, a return, an over-return, a changed re-send,
        // a delivery reference used before (any case), and a kind nobody documented.
        await feed(T1, conn, { sourceId: 'DN-3', orderNumber, lines: [line('1')] });
        await feed(T1, conn, { sourceId: 'DN-4', orderNumber, lines: [line('1', { externalItemId: 'ITEM-FRESH', unitCode: 'kg' })] });
        await feed(T1, conn, { sourceId: 'RET-1', kind: 'RETURN', orderNumber, lines: [line('1')] });
        await feed(T1, conn, { sourceId: 'RET-2', kind: 'RETURN', orderNumber, lines: [line('10')] });
        await feed(T1, conn, { sourceId: 'DN-1', orderNumber, lines: [line('5')] });
        await feed(T1, conn, { sourceId: 'DN-5', orderNumber, deliveryReference: '  dn-2 ', lines: [line('1')] });
        await feed(T1, conn, { sourceId: 'X-1', kind: 'TRANSFER', orderNumber, lines: [line('1')] });
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ outcome: 'CAUGHT_UP', read: 7, applied: 1, rejected: 5, replayed: 0, sourceChanged: 1 });
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ outcome: 'CAUGHT_UP', read: 0, applied: 0 });

        now = await getCrmSalesOrder(seller, order.order.id);
        expect(now.order).toMatchObject({ status: 'PARTIALLY_FULFILLED', version: 5 });
        expect(now.fulfilment.lines).toEqual([{ position: 1, unitLabel: 'бр.', ordered: '10', delivered: '10', returned: '1', net: '9' }]);
        expect(now.fulfilment.totals).toEqual([{ unitLabel: 'бр.', ordered: '10', delivered: '10', returned: '1', net: '9' }]);
        const bySource = Object.fromEntries(now.fulfilment.movements.map((m) => [m.sourceId, m]));
        expect(Object.keys(bySource).sort()).toEqual(['DN-1', 'DN-2', 'DN-3', 'DN-4', 'DN-5', 'RET-1', 'RET-2', 'X-1']);
        expect(bySource['DN-1']).toMatchObject({ state: 'APPLIED', kind: 'DELIVERY', deliveryReference: 'DN-1', lines: [{ quantity: '4', orderLinePosition: 1 }] });
        expect(bySource['DN-2']).toMatchObject({ state: 'APPLIED', lines: [{ quantity: '6', orderLinePosition: 1 }] });
        expect(bySource['RET-1']).toMatchObject({ state: 'APPLIED', kind: 'RETURN' });
        expect(bySource['DN-3']).toMatchObject({ state: 'REJECTED', reasonCode: 'OVER_DELIVERY', lines: [{ orderLinePosition: null }] });
        expect(bySource['DN-4']).toMatchObject({ state: 'REJECTED', reasonCode: 'UNIT_MISMATCH' });
        expect(bySource['RET-2']).toMatchObject({ state: 'REJECTED', reasonCode: 'OVER_RETURN' });
        expect(bySource['DN-5']).toMatchObject({ state: 'REJECTED', reasonCode: 'DUPLICATE_DELIVERY_REFERENCE' });
        expect(bySource['X-1']).toMatchObject({ state: 'REJECTED', reasonCode: 'UNREADABLE', kind: null, lines: [] });

        // The steps were the movements', each naming its movement; the timeline says so.
        const steps = now.events.filter((e) => e.kind === 'FULFILMENT').sort((a, b) => a.toVersion - b.toVersion);
        expect(steps.map((e) => [e.fromStatus, e.toStatus, e.toVersion])).toEqual([
            ['CONFIRMED', 'PARTIALLY_FULFILLED', 3],
            ['PARTIALLY_FULFILLED', 'FULFILLED', 4],
            ['FULFILLED', 'PARTIALLY_FULFILLED', 5],
        ]);
        expect(steps.map((e) => e.movementId)).toEqual([bySource['DN-1'].id, bySource['DN-2'].id, bySource['RET-1'].id]);
        const commands = await prisma.crmSalesOrderEvent.findMany({ where: { tenantId: T1, orderId: order.order.id, kind: 'FULFILMENT' }, select: { commandId: true } });
        expect(commands.map((c) => c.commandId).sort()).toEqual([`stock:${conn}:DN-1`, `stock:${conn}:DN-2`, `stock:${conn}:RET-1`]);
        const timeline = await prisma.crmTimelineEvent.findMany({
            where: { tenantId: T1, kind: { in: ['ORDER_DELIVERED', 'ORDER_RETURNED'] } },
            select: { kind: true, dataJson: true },
        });
        const onOrder = timeline.filter((t) => (t.dataJson as { orderId?: string } | null)?.orderId === order.order.id);
        expect(onOrder.map((t) => t.kind).sort()).toEqual(['ORDER_DELIVERED', 'ORDER_DELIVERED', 'ORDER_RETURNED']);
        expect(await prisma.auditLog.count({ where: { tenantId: T1, action: 'CRM_STOCK_MOVEMENT_SOURCE_CHANGED' } })).toBe(1);

        const connection = await getCrmStockConnection(await ctxOf(T1, user.manager), conn);
        expect(connection).toMatchObject({ movementsReadOutcome: 'CAUGHT_UP', movementCounts: { applied: 3, rejected: 5 } });
        expect(CRM_ORDER_MOVEMENTS_SHOWN).toBeGreaterThanOrEqual(8);
    });

    it('refuses a delivery for an order that is not confirmed or does not exist, and counts a delivery once when two reads run at once', async () => {
        const seller = await ctxOf(T1, user.seller);
        const conn = fixture.connectionId;
        const draft = await draftOrder(seller, fixture.dealId, [{ productId: fixture.pFresh, quantity: '2' }]);
        await feed(T1, conn, { sourceId: 'DRAFT-1', orderNumber: draft.order.orderNumber, lines: [line('1')] });
        await feed(T1, conn, { sourceId: 'GHOST-1', orderNumber: 'SO-99999', lines: [line('1')] });
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ read: 2, applied: 0, rejected: 2 });
        const kept = await prisma.crmStockMovement.findMany({
            where: { tenantId: T1, sourceId: { in: ['DRAFT-1', 'GHOST-1'] } },
            select: { sourceId: true, reasonCode: true, orderId: true },
        });
        expect(Object.fromEntries(kept.map((m) => [m.sourceId, [m.reasonCode, m.orderId]]))).toEqual({
            'DRAFT-1': ['ORDER_NOT_CONFIRMED', draft.order.id],
            'GHOST-1': ['UNKNOWN_ORDER', null],
        });
        expect((await getCrmSalesOrder(seller, draft.order.id)).order.status).toBe('DRAFT');

        const order = await confirmedOrder(seller, fixture.dealId, [{ productId: fixture.pFresh, quantity: '2' }]);
        await feed(T1, conn, { sourceId: 'TWICE-1', orderNumber: order.order.orderNumber, lines: [line('1')] });
        const reads = await Promise.all([refreshCrmStockMovements(seller), refreshCrmStockMovements(seller)]);
        expect(reads[0].applied + reads[1].applied).toBe(1);
        for (const r of reads) expect(['CAUGHT_UP', 'CURSOR_MOVED']).toContain(r.outcome);
        const after = await getCrmSalesOrder(seller, order.order.id);
        expect(after.fulfilment.lines[0]).toMatchObject({ delivered: '1', net: '1' });
        expect(after.order).toMatchObject({ status: 'PARTIALLY_FULFILLED', version: 3 });
        expect(await prisma.crmStockMovement.count({ where: { tenantId: T1, sourceId: 'TWICE-1' } })).toBe(1);
    });

    it('a cancellation and a delivery at the same moment never both win', async () => {
        const seller = await ctxOf(T1, user.seller);
        const order = await confirmedOrder(seller, fixture.dealId, [{ productId: fixture.pFresh, quantity: '2' }]);
        await feed(T1, fixture.connectionId, { sourceId: 'RACE-1', orderNumber: order.order.orderNumber, lines: [line('1')] });
        const [read, cancelled] = await Promise.allSettled([
            refreshCrmStockMovements(seller),
            cancelCrmSalesOrder(seller, order.order.id, { reasonCode: 'CUSTOMER_REQUEST', expectedVersion: order.order.version, commandId: randomUUID() }),
        ]);
        expect(read.status).toBe('fulfilled');
        const after = await getCrmSalesOrder(seller, order.order.id);
        const movement = await prisma.crmStockMovement.findFirstOrThrow({ where: { tenantId: T1, sourceId: 'RACE-1' }, select: { state: true, reasonCode: true } });
        if (cancelled.status === 'fulfilled') {
            expect(after.order.status).toBe('CANCELLED');
            expect(movement).toEqual({ state: 'REJECTED', reasonCode: 'ORDER_CANCELLED' });
            expect(after.fulfilment.lines[0]).toMatchObject({ delivered: '0', net: '0' });
        } else {
            expect(cancelled.reason).toMatchObject({ status: 409 });
            expect(after.order.status).toBe('PARTIALLY_FULFILLED');
            expect(movement).toEqual({ state: 'APPLIED', reasonCode: null });
            expect(after.fulfilment.lines[0]).toMatchObject({ delivered: '1', net: '1' });
            // Once something is delivered the order is no longer cancelled.
            await expect(cancelCrmSalesOrder(seller, order.order.id, { reasonCode: 'CUSTOMER_REQUEST', expectedVersion: after.order.version, commandId: randomUUID() }))
                .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_ORDER_STATE' } });
        }
    });
});

describe('availability', () => {
    it('reads each line live with the provider’s own time: a stale, unavailable or unlinked line never says there is enough, and zero is an answer', async () => {
        const seller = await ctxOf(T1, user.seller);
        const order = await draftOrder(seller, fixture.dealId, [
            { productId: fixture.pFresh, quantity: '2' },
            { productId: fixture.pStale, quantity: '1' },
            { productId: fixture.pZero, quantity: '1' },
            { productId: fixture.pNone, quantity: '1' },
        ]);
        const read = await getCrmOrderAvailability(seller, order.order.id);
        expect(read).toMatchObject({ orderId: order.order.id, connection: { id: fixture.connectionId, provider: 'SYNTHETIC' } });
        const [fresh, stale, zero, none] = read.lines;
        expect(fresh).toMatchObject({ position: 1, state: 'FRESH', externalItemId: 'ITEM-FRESH', onHand: '12', reserved: '3', available: '9', sufficient: true, failure: null });
        expect(fresh.warehouses).toEqual([expect.objectContaining({ warehouseCode: 'WH1', available: '9' })]);
        expect(stale).toMatchObject({ position: 2, state: 'STALE', onHand: '50', available: '50', sufficient: null });
        expect(stale.sourceTime!.getTime()).toBeLessThan(Date.now() - 60 * 60_000);
        expect(zero).toMatchObject({ position: 3, state: 'FRESH', onHand: '0', available: '0', sufficient: false });
        expect(none).toMatchObject({ position: 4, state: 'NOT_LINKED', externalItemId: null, sufficient: null });

        // The order's linked items are read in ONE request: when the provider
        // does not answer it, every linked line reads UNAVAILABLE, with no
        // figure, and an unlinked line is still only not linked.
        const outage = await draftOrder(seller, fixture.dealId, [
            { productId: fixture.pFresh, quantity: '1' },
            { productId: fixture.pDown, quantity: '1' },
            { productId: fixture.pNone, quantity: '1' },
        ]);
        const down = await getCrmOrderAvailability(seller, outage.order.id);
        expect(down.lines[0]).toMatchObject({ position: 1, state: 'UNAVAILABLE', failure: 'UNAVAILABLE', onHand: null, available: null, sufficient: null });
        expect(down.lines[1]).toMatchObject({ position: 2, state: 'UNAVAILABLE', failure: 'UNAVAILABLE', onHand: null, available: null, sufficient: null });
        expect(down.lines[2]).toMatchObject({ position: 3, state: 'NOT_LINKED', sufficient: null });

        // Anybody who sees the order reads it; nobody else does.
        expect((await getCrmOrderAvailability(await ctxOf(T1, user.reader), order.order.id)).lines).toHaveLength(4);
        await expect(getCrmOrderAvailability(await ctxOf(T3, user.owner3), order.order.id)).rejects.toMatchObject({ status: 404 });
        await expect(getCrmOrderAvailability(await ctxOf(T2, user.owner2), order.order.id)).rejects.toMatchObject({ status: 404 });
        // Reading the stock system moved no order and wrote no movement.
        expect((await getCrmSalesOrder(seller, order.order.id)).order).toMatchObject({ status: 'DRAFT', version: 1 });
    });
});

describe('who reads the stock system, and the brake', () => {
    it('is read for a person who works deals, in a workspace holding CRM; the brake stops reading and keeps what was read', async () => {
        const seller = await ctxOf(T1, user.seller);
        await expect(refreshCrmStockMovements(await ctxOf(T1, user.reader))).rejects.toMatchObject({ status: 403 });
        await expect(refreshCrmStockMovements({ ...seller, apiKeyId: 'key-1' }))
            .rejects.toMatchObject({ status: 403, details: { reason: 'CRM_STOCK_NEEDS_A_PERSON' } });
        await expect(refreshCrmStockMovements(await ctxOf(T2, user.owner2))).rejects.toMatchObject({ status: 404 });

        const order = await confirmedOrder(seller, fixture.dealId, [{ productId: fixture.pFresh, quantity: '3' }]);
        // The order offers both reads while a connection is in use; reading deliveries is a person's.
        expect(order.can).toMatchObject({ checkStock: true, refreshStock: true });
        expect((await getCrmSalesOrder({ ...seller, apiKeyId: 'key-1' }, order.order.id)).can)
            .toMatchObject({ checkStock: true, refreshStock: false });
        await feed(T1, fixture.connectionId, { sourceId: 'BRAKE-1', orderNumber: order.order.orderNumber, lines: [line('1')] });
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ applied: 1 });
        await feed(T1, fixture.connectionId, { sourceId: 'BRAKE-2', orderNumber: order.order.orderNumber, lines: [line('1')] });
        mockBrakes.stock = false;
        try {
            await expect(refreshCrmStockMovements(seller)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STOCK_REFRESH_PAUSED' } });
            await expect(getCrmOrderAvailability(seller, order.order.id)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STOCK_REFRESH_PAUSED' } });
            const held = await getCrmSalesOrder(seller, order.order.id);
            expect(held.can).toMatchObject({ checkStock: false, refreshStock: false });
            expect(held.order.status).toBe('PARTIALLY_FULFILLED');
            expect(held.fulfilment.lines[0]).toMatchObject({ delivered: '1', net: '1' });
        } finally {
            mockBrakes.stock = true;
        }
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ applied: 1 });
        expect((await getCrmSalesOrder(seller, order.order.id)).fulfilment.lines[0]).toMatchObject({ delivered: '2' });
    });
});

describe('a provider that fails', () => {
    it('stops the read at a failure, an unreadable source id and an expired cursor, and loses no movement', async () => {
        const owner3 = await ctxOf(T3, user.owner3);
        const conn = fixture.foreignConnectionId;
        const order = await confirmedOrder(owner3, fixture.foreignDealId, [{ productId: fixture.pForeign, quantity: '3' }]);
        const orderNumber = order.order.orderNumber;
        const fLine = (quantity: string) => ({ externalItemId: 'F-ITEM', unitCode: 'pcs', quantity, warehouseCode: 'WH1' });
        const cursorOf = async () => (await prisma.crmStockConnection.findUniqueOrThrow({ where: { id: conn }, select: { movementCursor: true } })).movementCursor;

        await feed(T3, conn, { sourceId: 'F-1', orderNumber, lines: [fLine('1')] });
        expect(await refreshCrmStockMovements(owner3)).toMatchObject({ outcome: 'CAUGHT_UP', applied: 1 });
        const afterFirst = await cursorOf();

        // An outage: nothing is read and the cursor stays.
        const outage = await feed(T3, conn, { sourceId: 'OUT-1', kind: 'UNAVAILABLE', orderNumber, lines: [] });
        expect(await refreshCrmStockMovements(owner3)).toMatchObject({ outcome: 'PROVIDER_FAILED', failure: 'UNAVAILABLE', read: 0 });
        expect(await cursorOf()).toBe(afterFirst);
        expect(await getCrmStockConnection(owner3, conn)).toMatchObject({ movementsReadOutcome: 'PROVIDER_FAILED' });
        await prisma.crmStockFixtureMovement.deleteMany({ where: { connectionId: conn, seq: outage } });

        // A movement with no usable source id stops the read before it.
        const unreadable = await feed(T3, conn, { sourceId: 'bad id!', orderNumber, lines: [fLine('1')] });
        expect(await refreshCrmStockMovements(owner3)).toMatchObject({ outcome: 'UNREADABLE_SOURCE', read: 0, applied: 0 });
        expect(await cursorOf()).toBe(afterFirst);
        await prisma.crmStockFixtureMovement.deleteMany({ where: { connectionId: conn, seq: unreadable } });

        await feed(T3, conn, { sourceId: 'F-2', orderNumber, lines: [fLine('1')] });
        expect(await refreshCrmStockMovements(owner3)).toMatchObject({ outcome: 'CAUGHT_UP', applied: 1 });

        // The provider drops its history past the cursor and numbers it again:
        // the read starts once from the beginning and counts nothing twice.
        await prisma.crmStockFixtureMovement.deleteMany({ where: { connectionId: conn } });
        lastSeq[conn] += 5;
        await feed(T3, conn, { sourceId: 'F-2', orderNumber, lines: [fLine('1')] });
        await feed(T3, conn, { sourceId: 'F-3', orderNumber, lines: [fLine('1')] });
        expect(await refreshCrmStockMovements(owner3)).toMatchObject({ outcome: 'CAUGHT_UP', restarted: true, read: 2, applied: 1, replayed: 1 });
        const done = await getCrmSalesOrder(owner3, order.order.id);
        expect(done.order.status).toBe('FULFILLED');
        expect(done.fulfilment.lines[0]).toMatchObject({ delivered: '3', returned: '0', net: '3' });

        // The other workspace's read touched nothing here.
        expect(await prisma.crmStockMovement.count({ where: { tenantId: T1, connectionId: conn } })).toBe(0);
        expect(await prisma.crmStockMovement.count({ where: { tenantId: T3, connectionId: fixture.connectionId } })).toBe(0);
    });
});

describe('the database', () => {
    it('keeps every movement as read and its lines within the order; the fixture is not the application’s to write', async () => {
        const seller = await ctxOf(T1, user.seller);
        const conn = fixture.connectionId;
        const order = await confirmedOrder(seller, fixture.dealId, [{ productId: fixture.pFresh, quantity: '2' }]);
        await feed(T1, conn, { sourceId: 'DB-1', orderNumber: order.order.orderNumber, lines: [line('2')] });
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ applied: 1 });
        const movement = await prisma.crmStockMovement.findFirstOrThrow({ where: { tenantId: T1, sourceId: 'DB-1' }, select: { id: true } });

        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmStockMovement" SET "state" = 'REJECTED' WHERE "id" = $1`, movement.id)))
            .rejects.toThrow(/CRM_STOCK_MOVEMENT_WRITTEN_ONCE|permission denied/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmStockMovementLine" SET "quantity" = '1' WHERE "movementId" = $1`, movement.id)))
            .rejects.toThrow(/CRM_STOCK_MOVEMENT_LINE_WRITTEN_ONCE|permission denied/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmStockMovement" WHERE "id" = $1`, movement.id)))
            .rejects.toThrow(/permission denied/);

        // A line past what was ordered, whatever writes it.
        await expect(asAppUser(T1, async (tx) => {
            const id = randomUUID();
            await tx.$executeRawUnsafe(
                `INSERT INTO "CrmStockMovement" ("id", "tenantId", "connectionId", "sourceId", "sourceHash", "kind", "state", "orderReference", "orderId", "occurredAt")
                 VALUES ($1, $2, $3, $4, repeat('0', 64), 'DELIVERY', 'APPLIED', 'raw', $5, now())`,
                id, T1, conn, `raw-${randomUUID()}`, order.order.id,
            );
            await tx.$executeRawUnsafe(
                `INSERT INTO "CrmStockMovementLine" ("id", "tenantId", "movementId", "position", "externalItemId", "unitCode", "quantity", "warehouseCode", "orderLinePosition")
                 VALUES ($1, $2, $3, 1, 'ITEM-FRESH', 'pcs', '1', 'WH1', 1)`,
                randomUUID(), T1, id,
            );
        })).rejects.toThrow(/CRM_STOCK_MOVEMENT_LINE_OVER_DELIVERY/);

        // An order is fulfilled only by movements read from the provider.
        const untouched = await confirmedOrder(seller, fixture.dealId, [{ productId: fixture.pFresh, quantity: '2' }]);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `UPDATE "CrmSalesOrder" SET "status" = 'FULFILLED', "version" = "version" + 1 WHERE "id" = $1`, untouched.order.id,
        ))).rejects.toThrow(/CRM_SALES_ORDER_FULFILMENT/);

        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `INSERT INTO "CrmStockFixtureMovement" ("id", "tenantId", "connectionId", "seq", "sourceId", "movementKind", "orderReference", "occurredAt", "linesJson")
             VALUES ($1, $2, $3, 9999, 'APP-1', 'DELIVERY', 'SO-0001', now(), '[]'::jsonb)`,
            randomUUID(), T1, conn,
        ))).rejects.toThrow(/permission denied/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmStockFixtureBalance" SET "onHand" = '1000' WHERE "tenantId" = $1`, T1)))
            .rejects.toThrow(/permission denied/);

        const seen = await asAppUser(T3, (tx) => tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*)::bigint AS n FROM "CrmStockMovement" WHERE "id" = $1`, movement.id));
        expect(Number(seen[0].n)).toBe(0);
    });

    it('stops reading on a stopped connection and keeps what was read; a stopped connection takes no link', async () => {
        const manager = await ctxOf(T1, user.manager);
        const seller = await ctxOf(T1, user.seller);
        const order = await confirmedOrder(seller, fixture.dealId, [{ productId: fixture.pFresh, quantity: '2' }]);
        await feed(T1, fixture.connectionId, { sourceId: 'STOP-1', orderNumber: order.order.orderNumber, lines: [line('1')] });
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ applied: 1 });

        const before = await getCrmStockConnection(manager, fixture.connectionId);
        const stopped = await updateCrmStockConnection(manager, fixture.connectionId, { expectedVersion: before.version, disabled: true });
        expect(stopped).toMatchObject({ disabledByUserId: user.manager, version: before.version + 1, can: { resume: true, link: false } });
        await feed(T1, fixture.connectionId, { sourceId: 'STOP-2', orderNumber: order.order.orderNumber, lines: [line('1')] });
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ connectionId: null, outcome: 'NO_CONNECTION', read: 0 });
        const availability = await getCrmOrderAvailability(seller, order.order.id);
        expect(availability.connection).toBeNull();
        expect(availability.lines[0]).toMatchObject({ state: 'NOT_LINKED', sufficient: null });
        const kept = await getCrmSalesOrder(seller, order.order.id);
        expect(kept.fulfilment.lines[0]).toMatchObject({ delivered: '1', net: '1' });
        expect(kept.can).toMatchObject({ checkStock: false, refreshStock: false });
        await expect(setCrmStockLink(manager, fixture.connectionId, { productId: fixture.pSpare, externalItemId: 'ITEM-SPARE', expectedLinkId: null, commandId: `link-${randomUUID()}` }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STOCK_CONNECTION_STOPPED' } });

        const resumed = await updateCrmStockConnection(manager, fixture.connectionId, { expectedVersion: stopped.version, disabled: false });
        expect(resumed).toMatchObject({ disabledAt: null, can: { link: true } });
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ applied: 1 });
        expect((await getCrmSalesOrder(seller, order.order.id)).order.status).toBe('FULFILLED');
    });
});
