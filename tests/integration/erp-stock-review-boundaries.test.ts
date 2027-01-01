/**
 * Who may touch stock and purchasing (Inflect Business P25.H): every route the
 * phase added, read off the disk, called through its real handler against the
 * real database.
 *
 * - Nobody without the route's own key changes anything: readers, auditors, the
 *   agent administrator, the confined roles, a custom role that only reads,
 *   API keys of other scopes and an agent's key. Each refusal is recorded.
 * - Another workspace's records are not found on any route.
 * - A workspace that does not hold ERP reaches none of it, a legacy one included.
 *
 * Every route that writes has a request here that its proper caller completes
 * (the last test), so no refusal above is a request that could never have worked.
 */
import * as path from 'node:path';
import * as fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import type { Prisma, PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { repoRelativeFiles } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';
import { ledgerWorld, reasonOf, type LedgerPerson } from '../helpers/erp-ledger-fixture';
import { stockCommand, type StockWarehouse } from '../helpers/erp-stock-fixture';
import { stockReviewWorld, type StockReviewWorld } from '../helpers/erp-stock-review-fixture';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { hashForLookup } from '@/lib/security/encryption';
import { getPermissionsForRole } from '@/lib/permissions';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { ERP_MANIFEST } from '@/lib/modules/erp/manifest';
import { tenantSlugMayReadModule } from '@/lib/server/module-grants.server';
import { stockAdapterFor } from '@/lib/crm/stock/resolve';
import { prepareStockActivation } from '@/app-layer/usecases/erp/stock-activations';
import { prepareStockCorrection } from '@/app-layer/usecases/erp/stock-corrections';
import { dispatchErpStockTransfer } from '@/app-layer/usecases/erp/stock-transfers';
import { reportMissingStock } from '@/app-layer/usecases/erp/stock-exceptions';
import { receiveErpStock, reserveErpStock } from '@/app-layer/usecases/erp/stock-movements';
import { createErpReorderRule } from '@/app-layer/usecases/erp/reorder-rules';
import { requestErpReorderProposals } from '@/app-layer/usecases/erp/reorder-proposals';
import { createErpPurchaseOrder, submitErpPurchaseOrder } from '@/app-layer/usecases/erp/purchase-orders';
import { createErpSalesOrder } from '@/app-layer/usecases/erp/sales-orders';
import { dispatchErpSalesOrder, reserveErpSalesOrder } from '@/app-layer/usecases/erp/sales-order-stock';
import { recordErpDeliveryOutcome } from '@/app-layer/usecases/erp/delivery-outcomes';
import { createErpOutlet } from '@/app-layer/usecases/erp/outlets';
import { freezeErpWarehouse, unfreezeErpWarehouse } from '@/app-layer/usecases/erp/warehouse-freeze';

jest.mock('@/lib/erp/stock-brake', () => ({ ERP_STOCK_WRITES_ACTIVE: true }));
jest.mock('@/lib/erp/posting-brake', () => ({ ERP_POSTING_ACTIVE: true }));
jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { __esModule: true, ...actual, scanBuffer: async () => ({ status: 'CLEAN' as const }) };
});
const mockSession = jest.fn();
jest.mock('@/lib/auth', () => {
    const actual = jest.requireActual('@/lib/auth');
    return { __esModule: true, ...actual, getSessionOrThrow: (...a: unknown[]) => mockSession(...a) };
});

const prisma: PrismaClient = prismaTestClient();
const world = ledgerWorld(prisma, 'erpsbd', { explicitT1: true });
const { T1, T2, T3 } = world;
const LEGACY = `erpsbd-legacy-${randomUUID().slice(0, 8)}`;
jest.setTimeout(600_000);
let r: StockReviewWorld;

// ─── The routes, from the disk ────────────────────────────────────────────

const API_ROOT = 'src/app/api/t/[tenantSlug]/';
interface Route { name: string; method: string; template: string; key: string; file: string }
/** Every method of every route the phase added, with the key its own file asks. */
const ROUTES: Route[] = repoRelativeFiles()
    .filter((f) => f.startsWith(`${API_ROOT}erp/`) && f.endsWith('/route.ts') && /^erp\/(inventory|outlets|purchasing|sales-orders)\//.test(f.slice(API_ROOT.length)))
    .flatMap((file) => {
        const text = fs.readFileSync(path.join(process.cwd(), file), 'utf8');
        const template = file.slice(API_ROOT.length, -'/route.ts'.length);
        const methods = [...text.matchAll(/^export const (GET|POST|PUT|PATCH|DELETE)\b/gm)].map((m) => m[1]);
        const asked = [...text.matchAll(/^export const (\w+) = withApiErrorHandling\(\s*requirePermission(?:<[^(]*>)?\(\s*'([a-z_]+\.[a-z_]+)'/gm)];
        if (methods.length === 0 || asked.length !== methods.length) throw new Error(`${file}: a method does not ask one literal key`);
        return asked.map((m) => ({ name: `${m[1]} ${template}`, method: m[1], template, key: m[2], file }));
    });
const WRITES = ROUTES.filter((x) => x.method !== 'GET');
const READS = ROUTES.filter((x) => x.method === 'GET');

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Caller = { userId: string } | { apiKey: string };
interface Request { path?: Record<string, string>; body?: unknown; query?: string }

async function call(route: Route, tenant: string, caller: Caller, ask: Request) {
    const loaded = (await import(path.join(process.cwd(), route.file))) as Record<string, Handler>;
    const headers = new Headers({ 'content-type': 'application/json' });
    if ('apiKey' in caller) headers.set('authorization', `Bearer ${caller.apiKey}`);
    mockSession.mockResolvedValue({ userId: 'userId' in caller ? caller.userId : '', user: {} });
    const names = [...route.template.matchAll(/\[(\w+)\]/g)].map((m) => m[1]);
    const params = Object.fromEntries(names.map((n) => [n, ask.path?.[n] ?? 'no-such-record']));
    const url = `http://localhost/api/t/${tenant}/${route.template.replace(/\[(\w+)\]/g, (_m, n: string) => params[n])}${ask.query ?? ''}`;
    const req = new NextRequest(url, { method: route.method, headers, ...(route.method === 'GET' ? {} : { body: JSON.stringify(ask.body ?? {}) }) });
    const res = await loaded[route.method](req, { params: Promise.resolve({ tenantSlug: tenant, ...params }) });
    const text = await res.text();
    const parsed = (() => {
        try {
            return JSON.parse(text) as { error?: { details?: { reason?: string }; message?: string } };
        } catch {
            return null;
        }
    })();
    return { status: res.status, text, reason: parsed?.error?.details?.reason ?? parsed?.error?.message ?? null };
}

// ─── A request each writing route accepts ─────────────────────────────────

/** Who the request is right for: `controller` decides what `owner` prepared. */
interface Ready extends Request { by?: LedgerPerson }
/** The day in the workspace's own zone: between 22:00 and 24:00 UTC the UTC day is already yesterday there. */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date());
const cmd = stockCommand;
let labels = 0;
const label = () => `R${++labels}`;

/** One item with ten in A1 of a new warehouse. */
async function ten(): Promise<{ itemId: string; w: StockWarehouse }> {
    const item = await r.stock.item();
    return { itemId: item.id, w: await r.stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '10' }]) };
}
async function supplied() {
    const { itemId, w } = await ten();
    const term = await prisma.erpSupplierItemTerm.create({ data: { tenantId: T1, supplierId: r.supplierId, itemId, purchaseUnitId: r.stock.unitId, minQuantity: '1', unitPrice: '2.5', leadTimeDays: 3 } });
    return { itemId, w, termId: term.id };
}
async function ruled() {
    const s = await supplied();
    const rule = await createErpReorderRule(r.clerk, { warehouseId: s.w.id, itemId: s.itemId, supplierId: r.supplierId, reorderPoint: '20', reorderQuantity: '30' });
    return { ...s, ruleId: rule.id };
}
async function proposed() {
    const s = await ruled();
    const { proposals } = await requestErpReorderProposals(r.clerk, { warehouseId: s.w.id });
    return proposals[0];
}
async function draftPurchase() {
    const { itemId, w } = await ten();
    const content = { supplierId: r.supplierId, warehouseId: w.id, expectedDay: '2027-02-15', lines: [{ itemId, quantity: '10', unitPrice: '2.50' }] };
    const { order } = await createErpPurchaseOrder(r.clerk, { ...content, commandId: cmd() });
    return { order, content, w };
}
async function sentPurchase() {
    const { order, w } = await draftPurchase();
    return { order: await submitErpPurchaseOrder(r.clerk, order.id, { expectedVersion: order.version, approverUserId: world.user.owner }), w };
}
async function openPurchase(received = '') {
    const { itemId, w } = await ten();
    const order = await r.purchase(w.id, [{ itemId, quantity: '10' }]);
    if (received) await r.receive(order, w.a1, received);
    const { version } = await prisma.erpPurchaseOrder.findUniqueOrThrow({ where: { id: order.id }, select: { version: true } });
    return { order: { ...order, version }, w };
}
async function draftSale() {
    const { itemId, w } = await ten();
    const content = { customerId: r.customerId, warehouseId: w.id, orderedDay: today(), lines: [{ itemId, quantity: '4' }] };
    const { order } = await createErpSalesOrder(r.owner, { ...content, commandId: cmd() });
    return { order, content, w };
}
async function sale(state: 'open' | 'held' | 'sent') {
    const { itemId, w } = await ten();
    const order = await r.salesOrder(w.id, [{ itemId, quantity: '4' }]);
    if (state !== 'open') await reserveErpSalesOrder(r.clerk, order.id, { commandId: cmd() });
    const movementId = state === 'sent' ? (await dispatchErpSalesOrder(r.clerk, order.id, { commandId: cmd() })).movement.id : '';
    return { order, w, movementId, path: { orderId: order.id }, lines: [{ lineId: order.lines[0].id, binId: w.a1, quantity: '1' }] };
}
async function onTheWay() {
    const { itemId, w } = await ten();
    const to = await r.stock.erpWarehouse();
    const { transfer } = await dispatchErpStockTransfer(r.clerk, { fromWarehouseId: w.id, toWarehouseId: to.id, lines: [{ itemId, quantity: '4' }], commandId: cmd() });
    return { transfer, to, lineId: transfer.lines[0].id };
}
async function missing() {
    const t = await onTheWay();
    const { exception } = await reportMissingStock(r.clerk, { transferId: t.transfer.id, transferLineId: t.lineId, quantity: '1', commandId: cmd() });
    return { ...t, exceptionId: exception.id };
}
async function pendingActivation() {
    const w = await r.stock.externalWarehouse();
    const { activation } = await prepareStockActivation(r.owner, { warehouseId: w.id, cutoverAt: new Date(Date.now() - 3_600_000).toISOString(), lines: [], emptyOpening: true, commandId: cmd() });
    return activation;
}
async function pendingCorrection() {
    const { itemId, w } = await ten();
    const { correction } = await prepareStockCorrection(r.owner, {
        warehouseId: w.id, reasonCode: 'COUNT_DIFFERENCE', lines: [{ itemId, binId: w.a1, direction: 'IN', quantity: '1' }], commandId: cmd(),
    });
    return correction;
}
const versionOfWarehouse = async (id: string) => (await prisma.erpWarehouse.findUniqueOrThrow({ where: { id }, select: { version: true } })).version;
async function heldBill() {
    const { order } = await openPurchase('6');
    const { id } = await r.bill(2500);
    return r.matchBill(id, order, 10);
}

const READY: Record<string, () => Promise<Ready>> = {
    'POST erp/inventory/activations': async () => {
        const w = await r.stock.externalWarehouse();
        return { body: { warehouseId: w.id, cutoverAt: new Date(Date.now() - 3_600_000).toISOString(), lines: [], emptyOpening: true, commandId: cmd() } };
    },
    'POST erp/inventory/activations/[activationId]/decision': async () => {
        const a = await pendingActivation();
        return { by: 'controller', path: { activationId: a.id }, body: { decision: 'APPROVE', contentHash: a.contentHash } };
    },
    'PATCH erp/inventory/bins/[binId]': async () => {
        const w = await r.stock.erpWarehouse();
        const bin = await prisma.erpBin.findUniqueOrThrow({ where: { id: w.b1 }, select: { version: true } });
        return { path: { binId: w.b1 }, body: { expectedVersion: bin.version, active: false } };
    },
    'POST erp/inventory/conversions/[conversionId]/retire': async () => {
        const item = await r.stock.item();
        const c = await prisma.erpItemUnitConversion.create({ data: { tenantId: T1, itemId: item.id, unitId: r.stock.boxId, numerator: 12, denominator: 1 } });
        return { path: { conversionId: c.id } };
    },
    'POST erp/inventory/corrections': async () => {
        const { itemId, w } = await ten();
        return { body: { warehouseId: w.id, reasonCode: 'COUNT_DIFFERENCE', lines: [{ itemId, binId: w.a1, direction: 'OUT', quantity: '1' }], commandId: cmd() } };
    },
    'POST erp/inventory/corrections/[correctionId]/decision': async () => {
        const c = await pendingCorrection();
        return { by: 'controller', path: { correctionId: c.id }, body: { decision: 'APPROVE', contentHash: c.contentHash } };
    },
    'POST erp/inventory/dispatches': async () => {
        const { itemId, w } = await ten();
        return { body: { warehouseId: w.id, lines: [{ itemId, quantity: '1' }], commandId: cmd() } };
    },
    'POST erp/inventory/receipts': async () => {
        const { itemId, w } = await ten();
        return { body: { warehouseId: w.id, lines: [{ itemId, binId: w.a1, quantity: '1' }], commandId: cmd() } };
    },
    'POST erp/inventory/relocations': async () => {
        const { itemId, w } = await ten();
        return { body: { warehouseId: w.id, lines: [{ itemId, fromBinId: w.a1, toBinId: w.b1, quantity: '1' }], commandId: cmd() } };
    },
    'POST erp/inventory/reservations': async () => {
        const { itemId, w } = await ten();
        return { body: { warehouseId: w.id, lines: [{ itemId, quantity: '1' }], commandId: cmd() } };
    },
    'POST erp/inventory/reservations/release': async () => {
        const { itemId, w } = await ten();
        const { movement } = await reserveErpStock(r.clerk, { warehouseId: w.id, lines: [{ itemId, quantity: '2' }], commandId: cmd() });
        const held = await prisma.erpStockReservation.findFirstOrThrow({ where: { tenantId: T1, warehouseId: w.id, itemId }, select: { id: true } });
        expect(movement.lines).toHaveLength(1);
        return { body: { warehouseId: w.id, reservations: [{ reservationId: held.id }], commandId: cmd() } };
    },
    'POST erp/inventory/exceptions': async () => {
        const t = await onTheWay();
        return { body: { transferId: t.transfer.id, transferLineId: t.lineId, quantity: '1', commandId: cmd() } };
    },
    'POST erp/inventory/exceptions/[exceptionId]/resolution': async () => {
        const m = await missing();
        return { path: { exceptionId: m.exceptionId }, body: { outcome: 'FOUND', binId: m.to.a1, commandId: cmd() } };
    },
    'POST erp/inventory/item-barcodes/[barcodeId]/retire': async () => {
        const item = await r.stock.item();
        const b = await prisma.erpItemBarcode.create({ data: { tenantId: T1, itemId: item.id, unitId: r.stock.unitId, barcode: `RV-${label()}` } });
        return { path: { barcodeId: b.id } };
    },
    'POST erp/inventory/items/[itemId]/barcodes': async () => ({ path: { itemId: (await r.stock.item()).id }, body: { barcode: `RV-${label()}` } }),
    'POST erp/inventory/items/[itemId]/conversions': async () => ({ path: { itemId: (await r.stock.item()).id }, body: { unitId: r.stock.boxId, numerator: 6 } }),
    'PUT erp/inventory/items/[itemId]/stock-rule': async () => ({ path: { itemId: (await r.stock.item()).id }, body: { expectedVersion: 0, tracking: 'LOT' } }),
    'POST erp/inventory/movements/[movementId]/reversal': async () => {
        const { itemId, w } = await ten();
        const { movement } = await receiveErpStock(r.clerk, { warehouseId: w.id, lines: [{ itemId, binId: w.a1, quantity: '1' }], commandId: cmd() });
        return { path: { movementId: movement.id }, body: { commandId: cmd() } };
    },
    'POST erp/inventory/transfers': async () => {
        const { itemId, w } = await ten();
        return { body: { fromWarehouseId: w.id, toWarehouseId: (await r.stock.erpWarehouse()).id, lines: [{ itemId, quantity: '1' }], commandId: cmd() } };
    },
    'POST erp/inventory/transfers/[transferId]/receipts': async () => {
        const t = await onTheWay();
        return { path: { transferId: t.transfer.id }, body: { lines: [{ transferLineId: t.lineId, binId: t.to.a1, quantity: '1' }], commandId: cmd() } };
    },
    'POST erp/inventory/warehouses': async () => ({ body: { warehouseCode: label(), warehouseLabel: 'Review' } }),
    'PATCH erp/inventory/warehouses/[warehouseId]': async () => {
        const w = await r.stock.erpWarehouse();
        return { path: { warehouseId: w.id }, body: { expectedVersion: await versionOfWarehouse(w.id), warehouseLabel: 'Relabelled' } };
    },
    'POST erp/inventory/warehouses/[warehouseId]/bins': async () => ({ path: { warehouseId: (await r.stock.erpWarehouse()).id }, body: { binCode: 'C9' } }),
    'POST erp/inventory/warehouses/[warehouseId]/freeze': async () => {
        const w = await r.stock.erpWarehouse();
        return { path: { warehouseId: w.id }, body: { expectedVersion: await versionOfWarehouse(w.id), freezeCode: 'STOCK_COUNT' } };
    },
    'POST erp/inventory/warehouses/[warehouseId]/unfreeze': async () => {
        const w = await r.stock.erpWarehouse();
        await freezeErpWarehouse(r.owner, w.id, { expectedVersion: await versionOfWarehouse(w.id), freezeCode: 'STOCK_COUNT' });
        return { by: 'controller', path: { warehouseId: w.id }, body: { expectedVersion: await versionOfWarehouse(w.id) } };
    },
    'POST erp/inventory/warehouses/[warehouseId]/hand-back': async () => {
        const w = await r.stock.erpWarehouse();
        const open = await prisma.erpStockAuthority.findFirstOrThrow({ where: { tenantId: T1, warehouseId: w.id, writer: 'ERP', validTo: null }, select: { id: true } });
        return { by: 'controller', path: { warehouseId: w.id }, body: { authorityId: open.id, externalSystem: 'Old system' } };
    },
    'POST erp/outlets': async () => ({ body: { outletRef: label(), outletLabel: 'Review shop' } }),
    'PATCH erp/outlets/[outletId]': async () => {
        const o = await createErpOutlet(r.owner, { outletRef: label(), outletLabel: 'Review shop' });
        return { path: { outletId: o.id }, body: { expectedVersion: o.version, outletLabel: 'Relabelled' } };
    },
    'POST erp/purchasing/bill-matches': async () => {
        const { order } = await openPurchase('10');
        const { id } = await r.bill(2500);
        return { body: { billId: id, purchaseOrderId: order.id, expectedRevision: 0, lines: [{ purchaseOrderLineId: order.lines[0].id, quantity: '10', net: '25.00' }], commandId: cmd() } };
    },
    'POST erp/purchasing/bill-matches/[matchId]/decision': async () => {
        const m = await heldBill();
        return { by: 'controller', path: { matchId: m.id }, body: { decision: 'ACCEPT', expectedVersion: m.version, reviewCode: 'QUANTITY_AGREED' } };
    },
    'POST erp/purchasing/orders': async () => {
        const { itemId, w } = await ten();
        return { body: { commandId: cmd(), supplierId: r.supplierId, warehouseId: w.id, expectedDay: '2027-02-15', lines: [{ itemId, quantity: '1', unitPrice: '2.50' }] } };
    },
    'PUT erp/purchasing/orders/[orderId]': async () => {
        const { order, content } = await draftPurchase();
        return { path: { orderId: order.id }, body: { ...content, expectedVersion: order.version } };
    },
    'POST erp/purchasing/orders/[orderId]/submit': async () => {
        const { order } = await draftPurchase();
        return { path: { orderId: order.id }, body: { expectedVersion: order.version, approverUserId: world.user.controller } };
    },
    'POST erp/purchasing/orders/[orderId]/approve': async () => {
        const { order } = await sentPurchase();
        return { path: { orderId: order.id }, body: { expectedVersion: order.version, expectedContentHash: order.contentHash! } };
    },
    'POST erp/purchasing/orders/[orderId]/return': async () => {
        const { order } = await sentPurchase();
        return { path: { orderId: order.id }, body: { expectedVersion: order.version, decisionCode: 'WRONG_PRICE' } };
    },
    'POST erp/purchasing/orders/[orderId]/cancel': async () => {
        const { order } = await draftPurchase();
        return { path: { orderId: order.id }, body: { expectedVersion: order.version, cancelCode: 'NOT_NEEDED' } };
    },
    'POST erp/purchasing/orders/[orderId]/close': async () => {
        const { order } = await openPurchase('6');
        return { path: { orderId: order.id }, body: { expectedVersion: order.version, closeCode: 'SUPPLIER_SHORT' } };
    },
    'POST erp/purchasing/orders/[orderId]/receipts': async () => {
        const { order, w } = await openPurchase();
        return { path: { orderId: order.id }, body: { lines: [{ orderLineId: order.lines[0].id, binId: w.a1, quantity: '1' }], commandId: cmd() } };
    },
    'POST erp/purchasing/orders/[orderId]/supplier-returns': async () => {
        const { order, w } = await openPurchase('6');
        return { path: { orderId: order.id }, body: { lines: [{ orderLineId: order.lines[0].id, binId: w.a1, quantity: '1' }], commandId: cmd() } };
    },
    'PUT erp/purchasing/policy': async () => {
        const now = await prisma.erpPurchasingPolicy.findFirst({ where: { tenantId: T1 }, select: { version: true } });
        return { body: { expectedVersion: now?.version ?? 0, quantityToleranceBp: 0, priceToleranceBp: 0, amountToleranceMinor: 0 } };
    },
    'POST erp/purchasing/reorder-proposals': async () => ({ body: { warehouseId: (await ruled()).w.id } }),
    'POST erp/purchasing/reorder-proposals/[proposalId]/dismiss': async () => {
        const p = await proposed();
        return { path: { proposalId: p.id }, body: { expectedVersion: p.version, dismissCode: 'NOT_NEEDED' } };
    },
    'POST erp/purchasing/reorder-proposals/[proposalId]/order': async () => {
        const p = await proposed();
        return { path: { proposalId: p.id }, body: { expectedVersion: p.version } };
    },
    'POST erp/purchasing/reorder-rules': async () => {
        const s = await supplied();
        return { body: { warehouseId: s.w.id, itemId: s.itemId, supplierId: r.supplierId, reorderPoint: '5', reorderQuantity: '10' } };
    },
    'PATCH erp/purchasing/reorder-rules/[ruleId]': async () => ({ path: { ruleId: (await ruled()).ruleId }, body: { expectedVersion: 1, reorderPoint: '6' } }),
    'POST erp/purchasing/supplier-terms': async () => ({ body: { supplierId: r.supplierId, itemId: (await r.stock.item()).id, unitPrice: '3.10' } }),
    'PATCH erp/purchasing/supplier-terms/[termId]': async () => ({ path: { termId: (await supplied()).termId }, body: { expectedVersion: 1, unitPrice: '3.20' } }),
    'POST erp/sales-orders': async () => {
        const { itemId, w } = await ten();
        return { body: { commandId: cmd(), customerId: r.customerId, warehouseId: w.id, orderedDay: today(), lines: [{ itemId, quantity: '1' }] } };
    },
    'PUT erp/sales-orders/[orderId]': async () => {
        const { order, content } = await draftSale();
        return { path: { orderId: order.id }, body: { ...content, expectedVersion: order.version } };
    },
    'POST erp/sales-orders/[orderId]/confirm': async () => {
        const { order } = await draftSale();
        return { path: { orderId: order.id }, body: { expectedVersion: order.version } };
    },
    'POST erp/sales-orders/[orderId]/cancel': async () => {
        const { order } = await draftSale();
        return { path: { orderId: order.id }, body: { expectedVersion: order.version, cancelCode: 'DUPLICATE' } };
    },
    'POST erp/sales-orders/[orderId]/close': async () => {
        const { order } = await sale('open');
        return { path: { orderId: order.id }, body: { expectedVersion: order.version, closeCode: 'NOT_WANTED', commandId: cmd() } };
    },
    'POST erp/sales-orders/[orderId]/reservations': async () => ({ path: (await sale('open')).path, body: { commandId: cmd() } }),
    'POST erp/sales-orders/[orderId]/releases': async () => ({ path: (await sale('held')).path, body: { commandId: cmd() } }),
    'POST erp/sales-orders/[orderId]/dispatches': async () => ({ path: (await sale('held')).path, body: { commandId: cmd() } }),
    'POST erp/sales-orders/[orderId]/outcomes': async () => {
        const s = await sale('sent');
        return { path: s.path, body: { commandId: cmd(), movementId: s.movementId, outcome: 'DELIVERED', outcomeDay: today() } };
    },
    'POST erp/sales-orders/[orderId]/returns': async () => {
        const s = await sale('sent');
        await recordErpDeliveryOutcome(r.clerk, s.order.id, { movementId: s.movementId, outcome: 'DELIVERED', outcomeDay: today(), commandId: cmd() });
        return { path: s.path, body: { commandId: cmd(), lines: s.lines } };
    },
    'POST erp/sales-orders/[orderId]/undelivered-returns': async () => {
        const s = await sale('sent');
        return { path: s.path, body: { commandId: cmd(), lines: s.lines } };
    },
};
const ready = new Map<string, Ready>();

// ─── What is stored ───────────────────────────────────────────────────────

/** Every table of stock and purchasing, from the live catalogue. */
let TABLES: string[] = [];
async function fingerprint(tenantId = T1): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const t of TABLES) {
        const [row] = await prisma.$queryRawUnsafe<Array<{ h: string }>>(
            `SELECT md5(COALESCE(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM "${t}" x WHERE "tenantId" = $1`, tenantId);
        out[t] = row.h;
    }
    return out;
}
const denials = () => prisma.auditLog.count({ where: { tenantId: T1, action: 'AUTHZ_DENIED' } });

const who: Record<string, Caller> = {};
async function apiKey(name: string, scopes: string[], agentId?: string, tenantId = T1): Promise<void> {
    const { plaintext, keyHash, keyPrefix } = generateApiKey();
    const createdById = tenantId === T1 ? world.user.owner : tenantId === T2 ? world.user.owner2 : world.user.owner3;
    await prisma.tenantApiKey.create({ data: { tenantId, name: `review ${name}`, keyPrefix, keyHash, scopes, createdById, ...(agentId ? { agentId } : {}) } });
    who[name] = { apiKey: plaintext };
}
const extraUsers: string[] = [];
async function person(name: string, role: Role, over: Partial<Prisma.TenantMembershipUncheckedCreateInput> = {}, tenantId = T1): Promise<string> {
    const email = `review-${name}-${randomUUID().slice(0, 8)}@example.test`;
    const { id } = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Review ${name}` } });
    extraUsers.push(id);
    await prisma.tenantMembership.create({ data: { tenantId, userId: id, role, ...over } });
    who[name] = { userId: id };
    return id;
}
/** An EDITOR whose role holds only these keys of the stockroom and nothing of the books. */
async function customRole(name: string, keys: string[]): Promise<string> {
    const base = getPermissionsForRole('EDITOR');
    const role = await prisma.tenantCustomRole.create({
        data: {
            tenantId: T1, name, baseRole: 'EDITOR',
            permissionsJson: {
                ...base,
                erp_accounting: Object.fromEntries(Object.keys(base.erp_accounting).map((k) => [k, false])),
                erp_inventory: Object.fromEntries(Object.keys(base.erp_inventory).map((k) => [k, keys.includes(k)])),
            } as unknown as Prisma.InputJsonValue,
        },
    });
    return role.id;
}

beforeAll(async () => {
    await world.setUp();
    r = await stockReviewWorld(prisma, world);
    TABLES = (await prisma.$queryRaw<Array<{ t: string }>>`
        SELECT table_name AS t FROM information_schema.columns
         WHERE table_schema = 'public' AND column_name = 'tenantId'
           AND (table_name ~ '^Erp(Stock|Purchas|SalesOrder|BillMatch|Warehouse|Bin$|Item|SupplierItem|Reorder|Outlet|Delivery|CostEvent)')
         ORDER BY 1`).map((x) => x.t);

    who.reader = { userId: world.user.reader };
    who.auditor = { userId: world.user.auditor };
    await person('aiAdmin', 'AI_ADMIN');
    await person('externalAuditor', 'EXTERNAL_AUDITOR');
    await person('client', 'CLIENT', { clientLevel: 'MANAGER' });
    await person('stockReader', 'EDITOR', { customRoleId: await customRole('Stock reader', ['view']) });
    await person('warehouseOnly', 'EDITOR', { customRoleId: await customRole('Warehouse', ['view', 'warehouse']) });
    await apiKey('keyStockRead', ['erp_inventory:read']);
    await apiKey('keyBooks', ['erp_accounting:read', 'erp_accounting:write']);
    await apiKey('keyAudit', ['audits:read', 'audits:write', 'controls:write', 'evidence:write', 'crm:read', 'crm:write', 'crm:admin']);
    await apiKey('keyMcp', ['mcp:read', 'mcp:propose', 'admin:external_tools']);
    await apiKey('keyAll', ['*']);
    await apiKey('keyAllOff', ['*'], undefined, T3);
    const system = await prisma.aiSystem.create({ data: { tenantId: T1, name: 'review agent' } });
    const agent = await prisma.registeredAgent.create({
        data: {
            tenantId: T1, aiSystemId: system.id, name: 'Review agent', autonomyLevel: 1, dataAccessScope: 'READ_TENANT_DATA',
            reversibility: 'REVERSIBLE', provenance: 'FIRST_PARTY', ownerUserId: world.user.owner, status: 'ACTIVE',
        },
    });
    await apiKey('agentKey', ['mcp:read', 'mcp:propose', 'erp_inventory:read'], agent.id);
    await apiKey('agentKeyAll', ['*'], agent.id);

    // A workspace of the product as it was before the modules: no organization, no ERP.
    await prisma.tenant.create({ data: { id: LEGACY, name: LEGACY, slug: LEGACY } });
    await person('legacyOwner', 'OWNER', {}, LEGACY);

    for (const route of WRITES) {
        const make = READY[route.name];
        if (make) ready.set(route.name, await make());
    }
});

afterAll(async () => {
    await prisma.tenantApiKey.deleteMany({ where: { tenantId: { in: world.tenants } } });
    await prisma.registeredAgent.deleteMany({ where: { tenantId: T1 } });
    await prisma.aiSystem.deleteMany({ where: { tenantId: T1 } });
    await prisma.tenantMembership.deleteMany({ where: { userId: { in: extraUsers }, tenantId: { not: LEGACY } } });
    await prisma.tenantCustomRole.deleteMany({ where: { tenantId: T1 } });
    await prisma.tenant.updateMany({ where: { id: LEGACY }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId: LEGACY } });
    await r.tearDown();
    await prisma.$disconnect();
});

/** Every writing route once, as this caller, with a request that would work for the right one. */
const tryAll = async (caller: string, routes = WRITES) => {
    const out: Array<{ name: string; status: number; reason: string | null }> = [];
    for (const route of routes) {
        const { status, reason } = await call(route, T1, who[caller], ready.get(route.name) ?? {});
        out.push({ name: route.name, status, reason });
    }
    return out;
};

test('every route is known here: the manifest lists it, and each that writes has a request that works', () => {
    const templates = [...new Set(ROUTES.map((x) => x.template))].sort();
    expect(templates).toEqual(ERP_MANIFEST.apis.filter((a) => /^erp\/(inventory|outlets|purchasing|sales-orders)(\/|$)/.test(a)).sort());
    expect(WRITES.map((x) => x.name).sort()).toEqual(Object.keys(READY).sort());
    expect(new Set(ROUTES.map((x) => x.key.split('.')[0]))).toEqual(new Set(['erp_inventory']));
    expect(READS.filter((x) => !/\.(view|purchasing)$/.test(x.key))).toEqual([]);
});

describe('nobody without the key changes stock or an order', () => {
    // The confined roles are turned away before the key is read: by who they are, with no row of the key.
    const CALLERS: Array<[string, boolean]> = [
        ['reader', true], ['auditor', true], ['aiAdmin', true], ['stockReader', true], ['keyStockRead', true], ['keyBooks', true], ['keyAudit', true],
        ['keyMcp', true], ['agentKey', true], ['externalAuditor', false], ['client', false],
    ];
    test.each(CALLERS)('%s is refused on every route that writes, each refusal on record: %s', async (caller, recorded) => {
        const before = await fingerprint();
        const rows = await denials();
        const answers = await tryAll(caller);
        expect(answers.filter((a) => a.status !== 403)).toEqual([]);
        expect(await denials()).toBe(rows + (recorded ? WRITES.length : 0));
        if (!recorded) expect(new Set(answers.map((a) => a.reason)).size).toBe(1);
        expect(await fingerprint()).toEqual(before);
    });

    test('a warehouse worker moves stock and neither buys, corrects, approves nor sets up', async () => {
        const others = WRITES.filter((x) => x.key !== 'erp_inventory.warehouse');
        const before = await fingerprint();
        expect((await tryAll('warehouseOnly', others)).filter((a) => a.status !== 403)).toEqual([]);
        expect(await fingerprint()).toEqual(before);
    });

    test('a key that may do everything, an agent’s included, approves nothing: a person does', async () => {
        const approvals = WRITES.filter((x) => x.key.endsWith('.approve'));
        expect(approvals.length).toBeGreaterThan(5);
        const before = await fingerprint();
        for (const caller of ['keyAll', 'agentKeyAll']) {
            const rows = await denials();
            expect((await tryAll(caller, approvals)).filter((a) => a.status !== 403)).toEqual([]);
            expect(await denials()).toBe(rows + approvals.length);
        }
        expect(await fingerprint()).toEqual(before);
    });

    test('no background work moves stock: no job, rule or agent tool reaches it, and a job’s own context approves nothing', async () => {
        const reaching = repoRelativeFiles()
            .filter((f) => /^(?:src\/app-layer\/(?:jobs|automation|ai)|src\/lib\/(?:mcp|agentic|modules)|scripts)\/.*\.tsx?$/.test(f))
            .filter((f) => /from '[^']*usecases\/erp\/(?:stock|warehouse|purchase|sales-order|reorder|bill-match|delivery|outlets|supplier-terms)[^']*'/.test(codeOf(fs.readFileSync(path.join(process.cwd(), f), 'utf8'))));
        expect(reaching).toEqual([]);
        // One answers CRM's invoice requests, P27's two watchers read and open a task; none is about stock.
        expect(ERP_MANIFEST.jobs).toEqual(['erp-crm-request-answer', 'erp-unconfirmed-effect-watch', 'erp-authority-check']);

        const job = await buildTenantSystemJobContext({ tenantId: T1, tenantSlug: T1, job: 'stock-review' });
        const { itemId, w } = await ten();
        const before = await fingerprint();
        expect(await reasonOf(prepareStockCorrection(job, { warehouseId: w.id, reasonCode: 'COUNT_DIFFERENCE', lines: [{ itemId, binId: w.a1, direction: 'IN', quantity: '1' }], commandId: cmd() }))).toBe('ERP_PERSON_REQUIRED');
        expect(await reasonOf(unfreezeErpWarehouse(job, w.id, { expectedVersion: 1 }))).toBe('ERP_PERSON_REQUIRED');
        expect(await fingerprint()).toEqual(before);
    });

    test('a member moved to another role stops at the next request', async () => {
        const route = WRITES.find((x) => x.name === 'POST erp/inventory/receipts')!;
        const userId = await person('moved', 'EDITOR');
        const { itemId, w } = await ten();
        const ask = () => ({ body: { warehouseId: w.id, lines: [{ itemId, binId: w.a1, quantity: '1' }], commandId: cmd() } });
        expect((await call(route, T1, who.moved, ask())).status).toBe(201);
        await prisma.tenantMembership.updateMany({ where: { tenantId: T1, userId }, data: { role: 'READER' } });
        expect((await call(route, T1, who.moved, ask())).status).toBe(403);
        await prisma.tenantMembership.updateMany({ where: { tenantId: T1, userId }, data: { status: 'DEACTIVATED' } });
        expect((await call(route, T1, who.moved, ask())).status).toBe(403);
        expect(await r.stock.balance(w.id, itemId)).toBe('11/0');
    });
});

describe('another workspace', () => {
    test('its records are not found on any route that writes, and nothing of them is said', async () => {
        const before = await fingerprint();
        // What is named by the workspace's own ids alone has nothing foreign to name.
        const OWN = ['POST erp/inventory/warehouses', 'POST erp/outlets', 'PUT erp/purchasing/policy'];
        const answers = [];
        for (const route of WRITES.filter((x) => !OWN.includes(x.name))) {
            const { status, reason, text } = await call(route, T2, { userId: world.user.owner2 }, ready.get(route.name)!);
            answers.push({ name: route.name, status, reason, leak: text.includes(T1) || text.includes('Synthetic') || text.includes('SKU-') });
        }
        expect(answers.filter((a) => a.leak)).toEqual([]);
        // Two name the other workspace's customer, supplier or warehouse only in the body, as a field that is not valid here.
        const byField = ['POST erp/purchasing/orders', 'POST erp/sales-orders'];
        expect(answers.filter((a) => a.status !== 404 && !(byField.includes(a.name) && a.status === 400 && a.reason === 'ERP_FIELD_INVALID'))).toEqual([]);
        // Word for word what an id nobody holds is told, so the answer never says that it exists elsewhere.
        for (const name of byField) {
            const { body } = ready.get(name)!;
            const invented = JSON.parse(JSON.stringify(body).replace(/"(\w+Id)":"[^"]+"/g, (_m, k: string) => `"${k}":"cm${randomUUID().replace(/-/g, '').slice(0, 23)}"`)) as Record<string, unknown>;
            const route = WRITES.find((x) => x.name === name)!;
            const [foreign, unknown] = [await call(route, T2, { userId: world.user.owner2 }, ready.get(name)!), await call(route, T2, { userId: world.user.owner2 }, { body: invented })];
            const said = (t: string) => t.replace(/"requestId":"[^"]*"/, '');
            expect(said(unknown.text)).toBe(said(foreign.text));
        }
        expect(await fingerprint()).toEqual(before);
        expect(Object.values(await fingerprint(T2)).every((h) => h === 'd41d8cd98f00b204e9800998ecf8427e')).toBe(true);
    });

    test('nor on any route that reads one record, and its lists are empty', async () => {
        const named: Record<string, string> = Object.assign({}, ...[...ready.values()].map((x) => x.path ?? {}));
        for (const route of READS) {
            const query = route.template.endsWith('/deliveries') ? '?month=2026-12' : '';
            const { status, text } = await call(route, T2, { userId: world.user.owner2 }, { path: { ...named, code: 'RV-R1' }, query });
            if (route.template.includes('[')) expect({ name: route.name, status }).toEqual({ name: route.name, status: 404 });
            expect({ name: route.name, leak: text.includes('SKU-') || text.includes('Warehouse W') }).toEqual({ name: route.name, leak: false });
        }
    });

    test('a member of one workspace, or its key, opens nothing under another’s address', async () => {
        const route = READS.find((x) => x.template === 'erp/inventory/balances')!;
        for (const caller of [{ userId: world.user.clerk }, who.keyAll]) expect([403, 404]).toContain((await call(route, T2, caller, {})).status);
    });
});

describe('ERP off', () => {
    test('every route answers not found to an owner and to a key that may do everything, a legacy workspace included', async () => {
        const answers = [];
        for (const route of ROUTES) {
            const ask = ready.get(route.name) ?? {};
            for (const [where, tenant, caller] of [['off', T3, { userId: world.user.owner3 }], ['key', T3, who.keyAllOff], ['legacy', LEGACY, who.legacyOwner]] as const) {
                answers.push({ name: route.name, where, status: (await call(route, tenant, caller, ask)).status });
            }
        }
        expect(answers).toHaveLength(ROUTES.length * 3);
        expect(answers.filter((a) => a.status !== 404)).toEqual([]);
    });

    test('no page opens there, no job and no search serves it, and the usecases refuse a context that still holds the keys', async () => {
        for (const slug of [T3, LEGACY]) expect(await tenantSlugMayReadModule(slug, 'ERP')).toBe(false);
        expect(await tenantSlugMayReadModule(T1, 'ERP')).toBe(true);
        const pages = repoRelativeFiles().filter((f) => /\(app\)\/erp\/(inventory|warehouse|purchasing|sales-orders)\/.*page\.tsx$/.test(f));
        const listed = ERP_MANIFEST.pages.filter((p) => /^erp\/(inventory|warehouse|purchasing|sales-orders)/.test(p));
        expect(pages.map((f) => f.slice(f.indexOf('/erp/') + 1, -'/page.tsx'.length)).sort()).toEqual([...listed].sort());
        const stale = { ...r.owner, tenantId: T3, tenantSlug: T3, userId: world.user.owner3 };
        const { itemId, w } = await ten();
        expect(await reasonOf(receiveErpStock(stale, { warehouseId: w.id, lines: [{ itemId, binId: w.a1, quantity: '1' }], commandId: cmd() }))).toBe('MODULE_NOT_GRANTED');
        expect(await prisma.erpStockMovement.count({ where: { tenantId: { in: [T3, LEGACY] } } })).toBe(0);
        // The usecase asks for the key itself, whatever route it is reached by.
        const keyless = { ...r.clerk, appPermissions: { ...r.clerk.appPermissions, erp_inventory: { ...r.clerk.appPermissions.erp_inventory, warehouse: false } } };
        const rows = await denials();
        expect(await reasonOf(receiveErpStock(keyless, { warehouseId: w.id, lines: [{ itemId, binId: w.a1, quantity: '1' }], commandId: cmd() }))).toBe('ERP_INVENTORY_WAREHOUSE_REQUIRED');
        expect(await denials()).toBe(rows + 1);
    });
});

// ─── Who reads a price ────────────────────────────────────────────────────

/** Every value anywhere in an answer whose name says money. What a price may differ by is a rule, not a price. */
function moneyIn(value: unknown, at = ''): Array<[at: string, value: unknown]> {
    if (Array.isArray(value)) return value.flatMap((v, i) => moneyIn(v, `${at}[${i}]`));
    if (value === null || typeof value !== 'object') return [];
    return Object.entries(value).flatMap(([key, v]): Array<[string, unknown]> => {
        const named = /price|minor|cost|amount|byRate/i.test(key) && !['pricesShown', 'priceToleranceBp', 'amountToleranceMinor'].includes(key);
        return [...(named ? [[`${at}.${key}`, v] as [string, unknown]] : []), ...moneyIn(v, `${at}.${key}`)];
    });
}
const shown = (text: string) => moneyIn(JSON.parse(text)).filter(([, v]) => v !== null);

describe('a price is read by whoever buys, sells, approves or reads the books', () => {
    const PURCHASE = /^erp\/purchasing\//;
    let reads: Array<{ route: Route; ask: Request }> = [];
    beforeAll(async () => {
        await person('buyer', 'EDITOR', { customRoleId: await customRole('Buyer', ['view', 'purchasing']) });
        await person('seller', 'EDITOR', { customRoleId: await customRole('Seller', ['view', 'sales']) });
        await person('approver', 'EDITOR', { customRoleId: await customRole('Approver', ['view', 'warehouse', 'approve']) });
        await person('setUp', 'EDITOR', { customRoleId: await customRole('Set-up', ['view', 'warehouse', 'manage']) });
        // One of everything that carries a price: a shop's delivered order, a held bill, a bill waiting for its order.
        const { itemId, w } = await ten();
        const outlet = await createErpOutlet(r.owner, { outletRef: label(), outletLabel: 'Priced shop', shopId: String(Date.now()).slice(-9), alternativeRegimeFrom: '2026-01-01' });
        const sold = await r.salesOrder(w.id, [{ itemId, quantity: '2', unitPrice: '7.35' }], { outletId: outlet.id });
        await reserveErpSalesOrder(r.clerk, sold.id, { commandId: cmd() });
        const { movement } = await dispatchErpSalesOrder(r.clerk, sold.id, { commandId: cmd() });
        await recordErpDeliveryOutcome(r.clerk, sold.id, { movementId: movement.id, outcome: 'DELIVERED', outcomeDay: today(), commandId: cmd() });
        const match = await heldBill();
        await r.bill(4100);
        const named = { ...Object.assign({}, ...[...ready.values()].map((x) => x.path ?? {})), orderId: '', matchId: match.id, outletId: outlet.id, code: 'RV-R1' } as Record<string, string>;
        reads = READS.map((route) => ({
            route,
            ask: {
                path: { ...named, orderId: PURCHASE.test(route.template) ? match.purchaseOrderId : sold.id },
                query: route.template.endsWith('/deliveries') ? `?month=${today().slice(0, 7)}` : route.template.endsWith('/availability') ? `?itemId=${itemId}` : '',
            },
        }));
    });
    /** Which reads show this caller a price, on each side, and whether any answered it with a zero or without the flag. */
    async function readsAs(caller: Caller) {
        const priced: string[] = [];
        const withheld: string[] = [];
        for (const { route, ask } of reads) {
            const { status, text } = await call(route, T1, caller, ask);
            // A read this caller may not open is refused; anything else would hide a price from this test.
            expect({ route: route.template, status }).toEqual({ route: route.template, status: status === 403 ? 403 : 200 });
            if (status !== 200) continue;
            if (shown(text).length > 0) priced.push(route.template);
            if (text.includes('"pricesShown":false')) withheld.push(route.template);
        }
        return { priced: priced.sort(), withheld: withheld.sort() };
    }
    const BOUGHT = ['erp/purchasing/bill-matches', 'erp/purchasing/bill-matches/[matchId]', 'erp/purchasing/bills-waiting', 'erp/purchasing/orders', 'erp/purchasing/orders/[orderId]', 'erp/purchasing/supplier-terms'];
    const TO_MATCH = 'erp/purchasing/bills-to-match';
    const SOLD = ['erp/outlets/[outletId]/deliveries', 'erp/sales-orders', 'erp/sales-orders/[orderId]'];

    test('owners, editors, readers, auditors and a role that only reads see what they saw', async () => {
        const all = [...BOUGHT, ...SOLD].sort();
        for (const [name, caller, buys] of [
            ['owner', { userId: world.user.owner }, true], ['clerk', { userId: world.user.clerk }, true], ['reader', who.reader, false], ['auditor', who.auditor, false],
            ['aiAdmin', who.aiAdmin, false], ['stockReader', who.stockReader, false], ['keyAll', who.keyAll, false],
            ['approver', who.approver, false], ['setUp', who.setUp, false],
        ] as const) {
            expect({ name, ...(await readsAs(caller)) }).toEqual({ name, priced: buys ? [...all, TO_MATCH].sort() : all, withheld: [] });
        }
        // A key that names the stock scope reads what a person who only reads stock does; one for the books opens none of it.
        expect(await readsAs(who.keyStockRead)).toEqual({ priced: all, withheld: [] });
        expect(await readsAs(who.keyBooks)).toEqual({ priced: [], withheld: [] });
    });

    test('a warehouse worker reads every order and no price of either side: null and said, never zero', async () => {
        expect(await readsAs(who.warehouseOnly)).toEqual({ priced: [], withheld: [...BOUGHT, ...SOLD].sort() });
        const order = reads.find((x) => x.route.template === 'erp/purchasing/orders/[orderId]')!;
        const seen = JSON.parse((await call(order.route, T1, who.warehouseOnly, order.ask)).text) as Record<string, unknown>;
        // The hash is of the prices too, so it would let somebody try prices against it.
        expect(seen).toMatchObject({ pricesShown: false, netMinor: null, vatMinor: null, grossMinor: null, byRate: null, contentHash: null, lines: [{ unitPrice: null, netMinor: null, quantityText: '10' }] });
    });

    test('who sells reads what customers pay and not what suppliers charge; who buys the other way round', async () => {
        expect(await readsAs(who.seller)).toEqual({ priced: SOLD, withheld: BOUGHT });
        expect(await readsAs(who.buyer)).toEqual({ priced: [...BOUGHT, TO_MATCH].sort(), withheld: SOLD });
    });

    test('nor does the answer to what a warehouse worker does say one', async () => {
        const acts = WRITES.filter((x) => x.key === 'erp_inventory.warehouse' && /^erp\/(purchasing|sales-orders)\//.test(x.template));
        const answers = [];
        for (const route of acts) {
            const { status, text } = await call(route, T1, who.warehouseOnly, await READY[route.name]());
            answers.push({ name: route.name, done: status === 200 || status === 201, money: shown(text) });
        }
        expect(answers).toEqual(acts.map((x) => ({ name: x.name, done: true, money: [] })));
        expect(acts.length).toBeGreaterThan(5);
        // The same acts by somebody who reads prices say them, so the names above are the right ones to look for.
        const own = WRITES.find((x) => x.name === 'POST erp/sales-orders/[orderId]/reservations')!;
        expect(shown((await call(own, T1, { userId: world.user.clerk }, await READY[own.name]())).text)).not.toEqual([]);
    });
});

test('the stock reads and what is given to CRM say no price and no cost', async () => {
    // The stock reads themselves say no price: no field is named for one. The names are asked and not the text, in which
    // the random letters of an id spell "cost" now and then.
    for (const route of READS.filter((x) => x.template.startsWith('erp/inventory/') && !x.template.includes('['))) {
        const { status, text } = await call(route, T1, who.warehouseOnly, {});
        expect({ name: route.name, status, money: moneyIn(JSON.parse(text)) }).toEqual({ name: route.name, status, money: [] });
    }
    const provider = codeOf(fs.readFileSync(path.join(process.cwd(), 'src/app-layer/usecases/erp/stock-provider-read.ts'), 'utf8'));
    expect(provider.length).toBeGreaterThan(500);
    expect(provider.split('\n').filter((line) => /price|cost|supplier/i.test(line))).toEqual([]);
    // And its brake is on: CRM is given no reader at all.
    const adapter = stockAdapterFor(r.owner, { provider: 'ERP_INVENTORY' }, {} as never);
    await expect(adapter.listItems({ cursor: null, limit: 10 } as never)).resolves.toMatchObject({ ok: false });
});

test('the right person completes every one of those requests', async () => {
    const answers = [];
    for (const route of WRITES) {
        const ask = ready.get(route.name)!;
        const { status, reason } = await call(route, T1, { userId: world.user[ask.by ?? 'owner'] }, ask);
        answers.push({ name: route.name, status, reason });
    }
    expect(answers.filter((a) => a.status !== 200 && a.status !== 201)).toEqual([]);
});
