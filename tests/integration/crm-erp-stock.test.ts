/**
 * P25.3c — CRM READS ERP'S OWN STOCK (Inflect Business), against the real
 * database with row-level security live.
 *
 * What the part carries: a sales order filled from ERP's stock moves ERP's
 * journal ONCE, in ERP, and CRM only hears of it, however often it reads,
 * whichever connection it reads through and whatever ERP repeats or undoes;
 * a figure CRM shows is ERP's `available` with the time it is from, and a
 * frozen warehouse, a warehouse another system keeps and an item ERP does not
 * know never read as enough; the read works only while the workspace holds
 * BOTH modules, asked on every call, and never answers yesterday's figures
 * once it does not; it answers for its own workspace alone, to a seller who
 * holds no ERP key and still reads no ERP row elsewhere; it can write nothing;
 * and with the brake on, as shipped, no such connection can be made or read.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, stockTables, stockWorld, type StockItemRecord, type StockWarehouse, type StockWorld } from '../helpers/erp-stock-fixture';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { CRM_ORDER_REFERENCE_PATTERN } from '@/lib/crm/stock/movements';
import { MODULE_STOCK_READERS, moduleStockReaderFor } from '@/lib/modules/stock-read';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { createCrmProduct } from '@/app-layer/usecases/crm/products';
import { getCrmQuoteSettings, updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import { createCrmQuote } from '@/app-layer/usecases/crm/quotes';
import { decideCrmQuoteRevision } from '@/app-layer/usecases/crm/quote-decisions';
import { confirmCrmSalesOrder, createCrmSalesOrder, getCrmSalesOrder } from '@/app-layer/usecases/crm/orders';
import { createCrmStockConnection, getCrmStockConnection, listCrmStockConnections, updateCrmStockConnection } from '@/app-layer/usecases/crm/stock-connections';
import { listCrmStockProviderItems, setCrmStockLink } from '@/app-layer/usecases/crm/stock-links';
import { getCrmOrderAvailability } from '@/app-layer/usecases/crm/stock-availability';
import { refreshCrmStockMovements } from '@/app-layer/usecases/crm/stock-mirror';
import { stockDayOf } from '@/lib/erp/stock';
import { createErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { confirmErpSalesOrder, createErpSalesOrder, type ErpSalesOrderView } from '@/app-layer/usecases/erp/sales-orders';
import { dispatchErpSalesOrder, reserveErpSalesOrder, returnErpSalesOrder, returnUndeliveredErpSalesOrder } from '@/app-layer/usecases/erp/sales-order-stock';
import { recordErpDeliveryOutcome } from '@/app-layer/usecases/erp/delivery-outcomes';
import { decideStockCorrection, prepareStockReversal } from '@/app-layer/usecases/erp/stock-corrections';
import { listCustomerOrderMovements, readStockItem } from '@/app-layer/usecases/erp/stock-provider-read';
import { getErpStockAvailability } from '@/app-layer/usecases/erp/stock-reads';
import { freezeErpWarehouse } from '@/app-layer/usecases/erp/warehouse-freeze';

const mockBrakes = { provider: true };
jest.mock('@/lib/erp/stock-brake', () => ({ ERP_STOCK_WRITES_ACTIVE: true }));
jest.mock('@/lib/crm/order-brake', () => ({ CRM_ORDER_CREATION_ACTIVE: true, CRM_STOCK_REFRESH_ACTIVE: true }));
// The brake ships on (false). A getter over the actual module lets the suite turn it and turn it back.
jest.mock('@/lib/crm/stock/inventory-provider-brake', () => {
    const actual = jest.requireActual<Record<string, unknown>>('@/lib/crm/stock/inventory-provider-brake');
    return Object.defineProperty({ ...actual }, 'CRM_ERP_STOCK_PROVIDER_ACTIVE', { enumerable: true, get: () => mockBrakes.provider });
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);
const world = ledgerWorld(prisma, 'crmerp', { explicitT1: true });
const { T1, T2, T3, tenants } = world;
const savedCrm = process.env.MODULE_PREVIEW_CRM_TENANTS;
let stock: StockWorld;
let owner: RequestContext;
let controller: RequestContext;
let clerk: RequestContext;
/** Works deals in CRM and holds no ERP key at all. */
let seller: RequestContext;
let customerId = '';
let dealId = '';
let connectionId = '';

const withoutErpKeys = (ctx: RequestContext): RequestContext => {
    const off = (bag: object) => Object.fromEntries(Object.keys(bag).map((k) => [k, false]));
    const p = ctx.appPermissions as unknown as Record<string, object>;
    const erp = Object.fromEntries(Object.keys(p).filter((k) => k === 'erp' || k.startsWith('erp_')).map((k) => [k, off(p[k])]));
    return { ...ctx, appPermissions: { ...ctx.appPermissions, ...erp } as RequestContext['appPermissions'] };
};

/** A CRM order, confirmed, for `quantity` of a new product. */
async function crmOrder(quantity: string, item?: StockItemRecord) {
    const productId = (await createCrmProduct(owner, { productName: `Продукт ${randomUUID().slice(0, 6)}`, unitLabel: 'бр.', unitPrice: '100', taxRatePercent: '20' })).id;
    if (item) await link(productId, item);
    const { detail } = await createCrmQuote(owner, { dealId, lines: [{ productId, quantity }] });
    const { id: revisionId, contentHash: expectedHash } = detail.current;
    for (const action of ['SUBMIT', 'PRESENT', 'ACCEPT'] as const) {
        await decideCrmQuoteRevision(owner, revisionId, {
            action, expectedHash, commandId: randomUUID(),
            ...(action === 'ACCEPT' ? { acceptance: { method: 'SIGNED_DOCUMENT' as const, customerAcceptedAt: new Date().toISOString(), signatoryName: 'Мария Примерова', reference: 'PO-42' } } : {}),
        });
    }
    const draft = (await createCrmSalesOrder(owner, { revisionId })).order!;
    await confirmCrmSalesOrder(owner, draft.order.id, { channel: 'EMAIL', confirmedAt: new Date().toISOString(), expectedVersion: draft.order.version, commandId: randomUUID() });
    return { id: draft.order.id, reference: draft.order.orderReference, productId };
}
async function link(productId: string, item: StockItemRecord, on = connectionId) {
    const r = await setCrmStockLink(owner, on, { productId, externalItemId: item.id, expectedLinkId: null, commandId: `link-${randomUUID()}` });
    expect(r.outcome).toBe('LINKED');
}

/** The same sale as ERP's warehouse sees it, everything of it held. */
async function erpOrder(w: StockWarehouse, item: StockItemRecord, quantity: string, customerOrderRef: string): Promise<ErpSalesOrderView> {
    const { order } = await createErpSalesOrder(clerk, { customerId, warehouseId: w.id, orderedDay: stockDayOf(new Date()), lines: [{ itemId: item.id, quantity }], customerOrderRef, commandId: stockCommand() });
    await confirmErpSalesOrder(clerk, order.id, { expectedVersion: order.version });
    return (await reserveErpSalesOrder(clerk, order.id, { commandId: stockCommand() })).order;
}
const send = (orderId: string, documentRef: string | null, lines?: { lineId: string; quantity: string }[]) =>
    dispatchErpSalesOrder(clerk, orderId, { commandId: stockCommand(), documentRef, lines });
/** Undo a movement as the product does: one person prepares, another approves. */
async function undo(movementId: string): Promise<void> {
    const { correction } = await prepareStockReversal(owner, { movementId, commandId: stockCommand() });
    await decideStockCorrection(controller, correction.id, { decision: 'APPROVE', contentHash: correction.contentHash });
}
async function opened(quantity: string): Promise<{ item: StockItemRecord; w: StockWarehouse }> {
    const item = await goods();
    return { item, w: await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity }]) };
}
let pieceId = '';
let serial = 0;
/** An item counted in `бр.`, as a Bulgarian warehouse counts. */
async function goods(): Promise<StockItemRecord> {
    const sku = `ART-${++serial}`;
    const row = await prisma.erpItem.create({
        data: { tenantId: T1, sku, itemLabel: `Item ${sku}`, itemLabelKey: sku.toLowerCase(), unitId: pieceId, listPrice: '10', vatRateBp: 2000 },
    });
    return { id: row.id, sku };
}

const counted = async (orderId: string) => {
    const d = await getCrmSalesOrder(seller, orderId);
    const l = d.fulfilment.lines[0];
    return { status: d.order.status, delivered: l.delivered, returned: l.returned, net: l.net };
};
const movementsOf = async (orderId: string) =>
    (await getCrmSalesOrder(seller, orderId)).fulfilment.movements.map((m) => [m.sourceId.replace(/\d+$/, 'N'), m.kind, m.state, m.reasonCode]);
/** Everything ERP's journal and figures hold, as one text: what CRM must never move. */
async function erpState(): Promise<string> {
    const rows = await prisma.$queryRawUnsafe<{ state: string }[]>(
        `SELECT concat_ws('|',
            (SELECT string_agg(m::text, ';' ORDER BY m."movementNumber") FROM "ErpStockMovement" m WHERE m."tenantId" = $1),
            (SELECT string_agg(b::text, ';' ORDER BY b."id") FROM "ErpStockBalance" b WHERE b."tenantId" = $1),
            (SELECT string_agg(r::text, ';' ORDER BY r."id") FROM "ErpStockReservation" r WHERE r."tenantId" = $1),
            (SELECT string_agg(o::text, ';' ORDER BY o."id") FROM "ErpSalesOrder" o WHERE o."tenantId" = $1)) AS "state"`, T1);
    return rows[0].state;
}
const dispatchesOf = (reference: string) => prisma.erpStockMovement.count({ where: { tenantId: T1, orderReference: reference, kind: 'DISPATCH' } });
const lineOf = async (orderId: string, ctx = seller) => (await getCrmOrderAvailability(ctx, orderId)).lines[0];

beforeAll(async () => {
    await world.setUp();
    process.env.MODULE_PREVIEW_CRM_TENANTS = tenants.join(',');
    const orgs = await prisma.tenant.findMany({ where: { id: { in: tenants } }, select: { organizationId: true }, take: 3 });
    await prisma.organizationModuleGrant.createMany({ data: orgs.map((o) => ({ organizationId: o.organizationId!, module: 'CRM' as const })) });
    stock = await stockWorld(prisma, world);
    pieceId = (await prisma.erpUnit.create({ data: { tenantId: T1, unitCode: 'бр.', unitLabel: 'Брой', quantityDecimals: 0 } })).id;
    [owner, controller, clerk] = await Promise.all((['owner', 'controller', 'clerk'] as const).map((p) => world.ctxOf(T1, p)));
    seller = withoutErpKeys(clerk);
    customerId = (await createErpCustomer(owner, { legalName: 'Синтетичен Купувач ЕООД', countryCode: 'BG' })).id;
    const settings = await getCrmQuoteSettings(owner);
    await updateCrmQuoteSettings(owner, { expectedVersion: settings.version, seller: { legalName: 'Синтетичен Продавач ЕООД', address: 'ул. Примерна 1, София', vatNumber: 'BG000000000' } });
    const account = await createCrmAccount(owner, { name: 'Синтетичен Купувач ЕООД' });
    dealId = (await createCrmDeal(owner, { accountId: account.id, title: 'Оборудване', amount: '9000' })).deal.id;
    connectionId = (await createCrmStockConnection(owner, { provider: 'ERP_INVENTORY', connectionLabel: 'Нашият склад' })).id;
});

afterEach(() => {
    mockBrakes.provider = true;
});

afterAll(async () => {
    if (savedCrm === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = savedCrm;
    await world.tearDown([
        (q) => prisma.moduleOutboxEvent.deleteMany(q),
        (q) => prisma.crmSalesOrderEvent.deleteMany(q),
        (q) => prisma.crmStockMovementLine.deleteMany(q),
        (q) => prisma.crmStockMovement.deleteMany(q),
        (q) => prisma.crmStockItemLink.deleteMany(q),
        (q) => prisma.crmStockConnection.deleteMany(q),
        (q) => prisma.crmSalesOrderLine.deleteMany(q),
        (q) => prisma.crmSalesOrder.deleteMany(q),
        (q) => prisma.crmOrderSettings.deleteMany(q),
        (q) => prisma.crmQuotePresentation.deleteMany(q),
        (q) => prisma.crmQuoteDecision.deleteMany(q),
        (q) => prisma.crmQuoteLine.deleteMany(q),
        (q) => prisma.crmQuoteRevision.deleteMany(q),
        (q) => prisma.crmQuote.deleteMany(q),
        (q) => prisma.crmProduct.deleteMany(q),
        (q) => prisma.crmQuoteSettings.deleteMany(q),
        (q) => prisma.crmStageChange.deleteMany(q),
        (q) => prisma.crmDeal.deleteMany(q),
        (q) => prisma.crmStage.deleteMany(q),
        (q) => prisma.crmPipeline.deleteMany(q),
        (q) => prisma.crmTimelineEvent.deleteMany(q),
        (q) => prisma.crmAccount.deleteMany(q),
        ...stockTables(prisma),
        (q) => prisma.erpCustomer.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

describe('one sale, one movement of stock', () => {
    it('is taken off ERP’s shelf once, and counted in CRM once, however often anybody says it', async () => {
        const { item, w } = await opened('10');
        const order = await crmOrder('4', item);
        const filled = await erpOrder(w, item, '4', order.reference);
        const dispatch = { commandId: stockCommand(), documentRef: 'ТН-17' };
        await dispatchErpSalesOrder(clerk, filled.id, dispatch);
        expect(await stock.balance(w.id, item.id)).toBe('6/0');

        const before = await erpState();
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ outcome: 'CAUGHT_UP', failure: null, read: 1, applied: 1, rejected: 0 });
        expect(await counted(order.id)).toEqual({ status: 'FULFILLED', delivered: '4', returned: '0', net: '4' });
        // Read again, from where it was and from the beginning.
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ outcome: 'CAUGHT_UP', read: 0 });
        await prisma.crmStockConnection.update({ where: { id: connectionId }, data: { movementCursor: null } });
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ outcome: 'CAUGHT_UP', read: 1, applied: 0, replayed: 1 });
        // Nothing CRM did, its order's delivery included, moved ERP's stock.
        expect(await erpState()).toBe(before);

        // ERP repeats the dispatch (a lost answer): the same movement, not a second.
        expect(await dispatchErpSalesOrder(clerk, filled.id, dispatch)).toMatchObject({ replayed: true });
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ read: 0 });
        expect(await dispatchesOf(order.reference)).toBe(1);
        expect(await stock.balance(w.id, item.id)).toBe('6/0');
        expect(await counted(order.id)).toMatchObject({ delivered: '4', net: '4' });
    });

    it('is not counted again through another connection to the same stock', async () => {
        const { item, w } = await opened('5');
        const order = await crmOrder('5', item);
        const filled = await erpOrder(w, item, '2', order.reference);
        // With a waybill and without one: each is known for what it is.
        const lineId = filled.lines[0].id;
        await send(filled.id, 'ТН-20', [{ lineId, quantity: '1' }]);
        await send(filled.id, null, [{ lineId, quantity: '1' }]);
        await refreshCrmStockMovements(seller);
        expect(await counted(order.id)).toMatchObject({ status: 'PARTIALLY_FULFILLED', delivered: '2' });

        const first = await getCrmStockConnection(owner, connectionId);
        await updateCrmStockConnection(owner, connectionId, { expectedVersion: first.version, disabled: true });
        const second = await createCrmStockConnection(owner, { provider: 'ERP_INVENTORY', connectionLabel: 'Нашият склад, пак' });
        await link(order.productId, item, second.id);
        const again = await refreshCrmStockMovements(seller);
        expect(again).toMatchObject({ connectionId: second.id, outcome: 'CAUGHT_UP', applied: 0 });
        expect(await counted(order.id)).toMatchObject({ status: 'PARTIALLY_FULFILLED', delivered: '2', net: '2' });
        expect((await movementsOf(order.id)).sort()).toEqual([
            ['erp-mv:N', 'DELIVERY', 'APPLIED', null],
            ['erp-mv:N', 'DELIVERY', 'APPLIED', null],
            ['erp-mv:N', 'DELIVERY', 'REJECTED', 'DUPLICATE_DELIVERY_REFERENCE'],
            ['erp-mv:N', 'DELIVERY', 'REJECTED', 'DUPLICATE_SOURCE_ID'],
        ]);
        expect(await dispatchesOf(order.reference)).toBe(2);
        expect(await stock.balance(w.id, item.id)).toBe('3/0');

        // Back on the first: it goes on from where it was.
        await updateCrmStockConnection(owner, second.id, { expectedVersion: second.version, disabled: true });
        const stopped = await getCrmStockConnection(owner, connectionId);
        await updateCrmStockConnection(owner, connectionId, { expectedVersion: stopped.version, disabled: false });
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ connectionId, read: 0 });
    });

    it('that ERP undoes is undone in CRM, whether CRM had read it yet or not, and may be sent again', async () => {
        for (const readBetween of [true, false]) {
            const { item, w } = await opened('6');
            const order = await crmOrder('6', item);
            const filled = await erpOrder(w, item, '6', order.reference);
            const out = await send(filled.id, 'ТН-30');
            if (readBetween) {
                await refreshCrmStockMovements(seller);
                expect(await counted(order.id)).toMatchObject({ status: 'FULFILLED', net: '6' });
            }
            await undo(out.movement.id);
            expect(await stock.balance(w.id, item.id)).toMatch(/^6\//);
            expect(await refreshCrmStockMovements(seller)).toMatchObject({ outcome: 'CAUGHT_UP', rejected: 0 });
            // CRM's own rule for goods that all came back: its status never returns to CONFIRMED.
            expect(await counted(order.id)).toEqual({ status: 'PARTIALLY_FULFILLED', delivered: '6', returned: '6', net: '0' });

            // The same goods leave again under the same waybill: a delivery of its own.
            await reserveErpSalesOrder(clerk, filled.id, { commandId: stockCommand() }).catch(() => undefined);
            await send(filled.id, 'ТН-30');
            expect(await refreshCrmStockMovements(seller)).toMatchObject({ applied: 1, rejected: 0 });
            expect(await counted(order.id)).toMatchObject({ status: 'FULFILLED', net: '6' });
            expect(await stock.balance(w.id, item.id)).toBe('0/0');
        }
    });

    it('comes back once: a customer’s return and an undelivered parcel are returns', async () => {
        const { item, w } = await opened('9');
        const order = await crmOrder('9', item);
        const filled = await erpOrder(w, item, '9', order.reference);
        const lineId = filled.lines[0].id;
        const delivered = await send(filled.id, 'ТН-40', [{ lineId, quantity: '6' }]);
        await recordErpDeliveryOutcome(clerk, filled.id, { movementId: delivered.movement.id, outcome: 'DELIVERED', commandId: stockCommand() });
        await send(filled.id, 'ТН-41', [{ lineId, quantity: '3' }]);
        await returnErpSalesOrder(clerk, filled.id, { lines: [{ lineId, binId: w.quarantine, quantity: '1' }], commandId: stockCommand() });
        await returnUndeliveredErpSalesOrder(clerk, filled.id, { lines: [{ lineId, binId: w.a1, quantity: '2' }], commandId: stockCommand() });
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ read: 4, applied: 4 });
        expect(await counted(order.id)).toEqual({ status: 'PARTIALLY_FULFILLED', delivered: '9', returned: '3', net: '6' });
    });

    it('that names no CRM order, or one CRM does not hold, is not CRM’s', async () => {
        const { item, w } = await opened('4');
        await crmOrder('4', item);
        const web = await erpOrder(w, item, '1', 'Web 1001');
        await send(web.id, 'ТН-50');
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ read: 0 });
        const unknown = await erpOrder(w, item, '1', 'SO-999999');
        await send(unknown.id, 'ТН-51');
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ read: 1, applied: 0, rejected: 1 });
    });
});

describe('what CRM says is there', () => {
    it('is what ERP says may be promised, as of the read, to a seller with no ERP key', async () => {
        const { item, w } = await opened('10');
        const order = await crmOrder('4', item);
        const asked = Date.now();
        expect(await lineOf(order.id)).toMatchObject({ state: 'FRESH', unitCode: 'бр.', onHand: '10', reserved: '0', available: '10', sufficient: true, failure: null });
        await erpOrder(w, item, '7', 'Web 2001');
        const line = await lineOf(order.id);
        expect(line).toMatchObject({ state: 'FRESH', onHand: '10', reserved: '7', available: '3', sufficient: false });
        expect(line.sourceTime!.getTime()).toBeGreaterThanOrEqual(asked);
        expect(await getErpStockAvailability(clerk, { itemId: item.id, warehouseId: w.id })).toMatchObject({ warehouses: [{ figures: { available: '3' } }] });
        // The seller is told the answer and still reads no ERP row.
        expect(await reasonOf(getErpStockAvailability(seller, { itemId: item.id }))).not.toBe('resolved');
        expect(await runInTenantContext(seller, (db) => db.erpItem.count({ where: { tenantId: T1 } }))).toBe(0);
        const items = await listCrmStockProviderItems(owner, connectionId, { search: item.sku });
        expect(items.items).toEqual([expect.objectContaining({ externalItemId: item.id, unitCode: 'бр.' })]);
    });

    it('is out of date from a frozen warehouse, and never complete while another system keeps one', async () => {
        const { item, w } = await opened('10');
        const order = await crmOrder('4', item);
        const elsewhere = await goods();
        const nothingHere = await crmOrder('1', elsewhere);
        // Kept here, none of it: a fresh zero.
        expect(await lineOf(nothingHere.id)).toMatchObject({ state: 'FRESH', available: '0', sufficient: false });

        const external = await stock.externalWarehouse();
        expect(await lineOf(order.id)).toMatchObject({ state: 'STALE', available: '10', sufficient: null });
        expect(await lineOf(nothingHere.id)).toMatchObject({ state: 'UNAVAILABLE', available: null, sufficient: null });
        await prisma.erpWarehouse.update({ where: { id: external.id }, data: { status: 'ARCHIVED', version: { increment: 1 } } });
        expect(await lineOf(order.id)).toMatchObject({ state: 'FRESH', sufficient: true });

        const { version } = await prisma.erpWarehouse.findUniqueOrThrow({ where: { id: w.id }, select: { version: true } });
        await freezeErpWarehouse(owner, w.id, { expectedVersion: version, freezeCode: 'STOCK_COUNT' });
        const { frozenAt } = await prisma.erpWarehouse.findUniqueOrThrow({ where: { id: w.id }, select: { frozenAt: true } });
        expect(await lineOf(order.id)).toMatchObject({ state: 'STALE', available: '10', sufficient: null, sourceTime: frozenAt });
    });
});

describe('who may read it', () => {
    it('only a workspace holding both modules, asked at every read: no figure of before is answered', async () => {
        const { item, w } = await opened('10');
        const order = await crmOrder('4', item);
        expect(await lineOf(order.id)).toMatchObject({ state: 'FRESH' });
        const filled = await erpOrder(w, item, '4', order.reference);
        await send(filled.id, 'ТН-60');

        const off = await prisma.tenantModuleOptOut.create({ data: { tenantId: T1, module: 'ERP' } });
        try {
            expect(await lineOf(order.id)).toMatchObject({ state: 'UNAVAILABLE', failure: 'NOT_OFFERED', available: null, sufficient: null });
            expect(await refreshCrmStockMovements(seller)).toMatchObject({ outcome: 'PROVIDER_FAILED', failure: 'NOT_OFFERED', read: 0 });
            expect((await listCrmStockConnections(owner)).offeredProviders).toEqual(['SYNTHETIC']);
            expect(await getCrmStockConnection(owner, connectionId)).toMatchObject({ providerOffered: false });
        } finally {
            await prisma.tenantModuleOptOut.delete({ where: { id: off.id } });
        }
        // Held again: the delivery made meanwhile is read then, once.
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ outcome: 'CAUGHT_UP', applied: 1 });
        expect(await counted(order.id)).toMatchObject({ status: 'FULFILLED', delivered: '4' });
    });

    it('a workspace without ERP is not offered it, and one with ERP reads its own stock alone', async () => {
        const crmOnly = await world.ctxOf(T3, 'owner3');
        expect((await listCrmStockConnections(crmOnly)).offeredProviders).toEqual(['SYNTHETIC']);
        expect(await reasonOf(createCrmStockConnection(crmOnly, { provider: 'ERP_INVENTORY', connectionLabel: 'ERP' }))).toBe('CRM_STOCK_PROVIDER_NOT_OFFERED');

        const { item } = await opened('10');
        const theirs = await stock.item('NONE', { tenantId: T2 });
        const other = await world.ctxOf(T2, 'owner2');
        const theirConnection = await createCrmStockConnection(other, { provider: 'ERP_INVENTORY', connectionLabel: 'Theirs' });
        expect((await listCrmStockProviderItems(other, theirConnection.id, {})).items.map((i) => i.externalItemId)).toEqual([theirs.id]);
        const productId = (await createCrmProduct(other, { productName: 'Theirs', unitLabel: 'pcs', unitPrice: '1', taxRatePercent: '20' })).id;
        expect(await reasonOf(setCrmStockLink(other, theirConnection.id, { productId, externalItemId: item.id, expectedLinkId: null, commandId: `link-${randomUUID()}` })))
            .toBe('CRM_STOCK_ITEM_UNKNOWN');
        const reader = moduleStockReaderFor(other, 'CRM', 'ERP');
        expect(await reader.readFigures([item.id])).toEqual({ held: true, value: [] });
        expect(await reader.listOrderMovements({ after: 0, take: 50, orderPattern: '.' })).toEqual({ held: true, value: { movements: [], readTo: 0, more: false } });
    });

    it('nobody through it to write: the database refuses in its transaction', async () => {
        const { item } = await opened('1');
        const write = jest.spyOn(MODULE_STOCK_READERS.ERP!, 'readItem').mockImplementation(async (db) => {
            await db.erpItem.updateMany({ where: { tenantId: T1, id: item.id }, data: { itemLabel: 'Changed by CRM' } });
            return null;
        });
        try {
            await expect(moduleStockReaderFor(owner, 'CRM', 'ERP').readItem(item.id)).rejects.toThrow(/read-only transaction/);
        } finally {
            write.mockRestore();
        }
        expect((await prisma.erpItem.findUniqueOrThrow({ where: { id: item.id }, select: { itemLabel: true } })).itemLabel).toBe(`Item ${item.sku}`);
    });

    it('page by page without a gap, and no row to a context the row policies do not admit', async () => {
        const { item, w } = await opened('9');
        const first = await erpOrder(w, item, '1', 'SO-7001');
        await send(first.id, null);
        const other = await erpOrder(w, item, '1', 'their own number');
        await send(other.id, null);
        const last = await erpOrder(w, item, '1', 'so-7002');
        await send(last.id, null);
        const start = (await prisma.erpStockMovement.findFirstOrThrow({ where: { tenantId: T1, orderReference: 'SO-7001' }, select: { movementNumber: true } })).movementNumber - 1;
        const page = (ctx: RequestContext, after: number, take: number) =>
            runInTenantContext(ctx, (db) => listCustomerOrderMovements(db, { tenantId: T1 }, { after, take, orderPattern: CRM_ORDER_REFERENCE_PATTERN }));

        const one = (await page(clerk, start, 1))!;
        expect(one).toMatchObject({ more: true, movements: [{ orderReference: 'SO-7001', direction: 'OUT', undoes: null, lines: [{ itemId: item.id, quantity: '1' }] }] });
        const two = (await page(clerk, one.readTo, 1))!;
        expect(two).toMatchObject({ more: false, movements: [{ orderReference: 'so-7002' }] });
        expect(await page(clerk, two.readTo, 1)).toEqual({ movements: [], readTo: two.readTo, more: false });
        expect(await page(clerk, two.readTo + 1, 1)).toBeNull();

        const itemFor = (ctx: RequestContext) => runInTenantContext(ctx, (db) => readStockItem(db, { tenantId: T1 }, item.id));
        expect(await itemFor(clerk)).toMatchObject({ sku: item.sku });
        expect(await itemFor(seller)).toBeNull();
    });

    it('nobody at all while the brake is on', async () => {
        const { item } = await opened('3');
        const order = await crmOrder('3', item);
        mockBrakes.provider = false;
        expect((await listCrmStockConnections(owner)).offeredProviders).toEqual(['SYNTHETIC']);
        expect(await lineOf(order.id)).toMatchObject({ state: 'UNAVAILABLE', failure: 'NOT_OFFERED' });
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ outcome: 'PROVIDER_FAILED', failure: 'NOT_OFFERED' });
        expect(await reasonOf(listCrmStockProviderItems(owner, connectionId, {}))).not.toBe('resolved');
        // It can be stopped, and not used again.
        const { version } = await getCrmStockConnection(owner, connectionId);
        const stopped = await updateCrmStockConnection(owner, connectionId, { expectedVersion: version, disabled: true });
        expect(stopped).toMatchObject({ providerOffered: false, can: { resume: false } });
        expect(await reasonOf(updateCrmStockConnection(owner, connectionId, { expectedVersion: stopped.version, disabled: false }))).toBe('CRM_STOCK_PROVIDER_NOT_OFFERED');
        expect(await reasonOf(createCrmStockConnection(owner, { provider: 'ERP_INVENTORY', connectionLabel: 'Друга' }))).toBe('CRM_STOCK_PROVIDER_NOT_OFFERED');
    });
});
