/**
 * P27.1 — COUNTED STOCK BROUGHT INTO ERP (Inflect Business), against the real
 * database: what a warehouse held comes over once a second person approves it,
 * and its value enters the books exactly once, whether the opening carried it
 * or not.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { COST_ACCOUNTS, sofiaToday } from '../helpers/erp-costing-fixture';
import { clearErpTables, ledgerOf, loadKind, migrationCommand, openMigrationBook, openMigrationWarehouse, partOf, postOpening, signPack, sourceRows, stagePack, type SourceBooks } from '../helpers/erp-migration-fixture';
import type { RequestContext } from '@/app-layer/types';
import { approveErpCostAdjustment, rejectErpCostAdjustment } from '@/app-layer/usecases/erp/costing/adjustments';
import { runErpStockCosting } from '@/app-layer/usecases/erp/costing/run';
import { approveErpCostPolicy, assignErpWarehouseBook, prepareErpCostPolicy } from '@/app-layer/usecases/erp/costing/setup';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { decideStockActivation } from '@/app-layer/usecases/erp/stock-activations';
import { acceptErpMigrationPack, readErpMigrationReading } from '@/app-layer/usecases/erp/cutover/migration-accept';
import { prepareErpMigrationStockCosts } from '@/app-layer/usecases/erp/cutover/migration-load';
import { listErpMigrationRows, previewErpMigrationManifest, withdrawErpMigrationPack } from '@/app-layer/usecases/erp/cutover/migration-packs';

jest.setTimeout(300_000);

const prisma: PrismaClient = prismaTestClient();
const w = ledgerWorld(prisma, 'erpmigstock', { explicitT1: true });
let owner: RequestContext;
let controller: RequestContext;
let no = 0;

const bal = (accountCode: string, side: 'DEBIT' | 'CREDIT', amount: string) => ({ accountCode, side, amount });

/** A company of its own, with a warehouse and two items nobody else has. */
async function company(over: { warehouse?: boolean } = {}) {
    const n = ++no;
    const bookId = await openMigrationBook(owner, `S${n}`, { untilToday: true });
    for (const [code, nature] of [['7041', 'DEBIT'], ['4019', 'CREDIT'], ['6081', 'DEBIT']] as const) {
        await createErpAccount(owner, bookId, { code, label: `Account ${code}`, nature, kind: 'POSTING', effectiveFrom: '2026-01-01' });
    }
    const store = `W${n}`;
    const warehouseId = over.warehouse === false ? '' : await openMigrationWarehouse(prisma, w.T1, store);
    const item = (sku: string, quantityDecimals: number) => ({ sku: `${sku}-${n}`, itemLabel: sku, unitCode: 'PCS', unitLabel: 'Piece', quantityDecimals: 0, listPrice: '2.00', vatRateBp: 2000, ...(quantityDecimals ? { unitCode: 'M', unitLabel: 'Metre', quantityDecimals } : {}) });
    const layer = (itemSourceId: string, quantity: string, layerValue: string, more: Record<string, unknown> = {}) => ({ warehouseCode: store, binCode: 'A1', itemSourceId, quantity, layerValue, accountCode: '304', ...more });
    const books = (stockInOpening: string | null, layers = [layer('I1', '60', '180.06'), layer('I1', '40', '120.04'), layer('I2', '57.25', '199.90')]): SourceBooks => ({
        ITEMS: sourceRows('I', item('BOLT', 0), item('CABLE', 2)),
        OPENING_BALANCES: stockInOpening === null
            ? sourceRows('B', bal('123', 'DEBIT', '100.00'), bal('101', 'CREDIT', '100.00'))
            : sourceRows('B', bal('304', 'DEBIT', stockInOpening), bal('101', 'CREDIT', stockInOpening)),
        STOCK_LAYERS: sourceRows('L', ...layers),
    });
    return { bookId, store, warehouseId, layer, books };
}
async function decide(warehouseId: string, decision: 'APPROVE' | 'REJECT') {
    const a = await prisma.erpStockActivation.findFirstOrThrow({ where: { tenantId: w.T1, warehouseId, status: 'PREPARED' }, select: { id: true, contentHash: true } });
    await decideStockActivation(controller, a.id, { decision, contentHash: a.contentHash });
}
const waitingCosts = (bookId: string) => prisma.erpCostAdjustment.findMany({ where: { bookId, adjustmentStatus: 'PREPARED' }, include: { lines: true } });
async function approveCosts(bookId: string) {
    for (const a of await waitingCosts(bookId)) await approveErpCostAdjustment(controller, a.id, { expectedVersion: a.version, contentHash: a.contentHash });
}
/** Every kind of the pack loaded, the opening posted and the warehouse approved. */
async function bringOver(c: { bookId: string; warehouseId: string }, books: SourceBooks, settings: Parameters<typeof signPack>[2] = {}) {
    const packId = await stagePack(owner, c.bookId, books);
    await signPack(owner, packId, settings);
    for (const kind of ['ITEMS', 'OPENING_BALANCES', 'STOCK_LAYERS'] as const) await loadKind(owner, packId, kind);
    return packId;
}
const codes = async (packId: string) => (await listErpMigrationRows(owner, packId, { rowKind: 'STOCK_LAYERS' })).rows.map((r) => r.outcomeCode ?? r.rowStatus);
/** Value the stock as an accountant would the next morning. */
async function valueStock(bookId: string) {
    const p = await prepareErpCostPolicy(owner, bookId, { ...COST_ACCOUNTS, commandId: migrationCommand(), effectiveFrom: `${sofiaToday().slice(0, 7)}-01`, costMethod: 'WEIGHTED_AVERAGE' });
    await approveErpCostPolicy(controller, p.id, { expectedVersion: p.version, contentHash: p.contentHash });
    await runErpStockCosting(owner, bookId);
}
const pools = async (warehouseId: string) => (await prisma.erpValuePool.findMany({ where: { warehouseId } })).map((p) => `${p.quantity}/${p.valueMinor}`).sort();

beforeAll(async () => {
    await w.setUp();
    [owner, controller] = await Promise.all([w.ctxOf(w.T1, 'owner'), w.ctxOf(w.T1, 'controller')]);
});
afterAll(async () => {
    await clearErpTables(prisma, w.tenants);
    await w.tearDown([]);
    await prisma.$disconnect();
});

it('leaves the stock account as the opening put it, once the stock is valued', async () => {
    const c = await company();
    const packId = await bringOver(c, c.books('500.00'));
    expect(await reasonOf(prepareErpMigrationStockCosts(owner, packId))).toBe('ERP_MIGRATION_STOCK_WAITS');
    await decide(c.warehouseId, 'APPROVE');
    expect(await reasonOf(prepareErpMigrationStockCosts(owner, packId))).toBe('ERP_MIGRATION_OPENING_NOT_POSTED');
    await postOpening(prisma, controller, c.bookId);
    expect((await prepareErpMigrationStockCosts(owner, packId)).prepared).toBe(1);
    // Two layers of one item in one place are one counted line and one cost.
    const [cost] = await waitingCosts(c.bookId);
    expect(cost.lines.map((l) => l.amountMinor).sort()).toEqual([19_990, 30_010]);
    await approveCosts(c.bookId);
    await valueStock(c.bookId);
    expect(await pools(c.warehouseId)).toEqual(['100/30010', '57.25/19990']);
    expect(await ledgerOf(prisma, w.T1, c.bookId)).toMatchObject({ '304': 50_000, '101': -50_000 });
    const v = await partOf(controller, packId, 'STOCK_LAYERS');
    expect(v.partStatus).toBe('APPROVED');
    const reading = await readErpMigrationReading(controller, packId);
    expect(reading.accepts).toBe(true);
    expect((await acceptErpMigrationPack(controller, packId, { expectedVersion: reading.version })).packStatus).toBe('ACCEPTED');
});

it('brings the value in once from the named account when the opening carried none', async () => {
    const c = await company();
    const unnamed = await stagePack(owner, c.bookId, c.books(null));
    expect((await previewErpMigrationManifest(owner, unnamed, {})).findings.map((f) => f.code)).toEqual(['ERP_MIGRATION_STOCK_COUNTER_ACCOUNT']);
    expect(await reasonOf(signPack(owner, unnamed))).toBe('ERP_MIGRATION_NOT_PROVEN');
    const { version } = await previewErpMigrationManifest(owner, unnamed, {});
    await withdrawErpMigrationPack(owner, unnamed, { expectedVersion: version, withdrawnCode: 'STARTED_BY_MISTAKE' });
    const packId = await bringOver(c, c.books(null), { stockCounterAccountCode: '123' });
    await postOpening(prisma, controller, c.bookId);
    await decide(c.warehouseId, 'APPROVE');
    await prepareErpMigrationStockCosts(owner, packId);
    await approveCosts(c.bookId);
    await valueStock(c.bookId);
    expect(await ledgerOf(prisma, w.T1, c.bookId)).toMatchObject({ '304': 50_000, '101': -10_000, '123': 10_000 - 50_000 });
    expect((await readErpMigrationReading(controller, packId)).accepts).toBe(true);
});

it('brings lev stock and history after the opening that is posted already, to the cent it holds', async () => {
    const c = await company();
    const third = '100.01';
    const lev = { sourceCurrency: 'BGN' as const };
    const credits = (['101', '123', '709'] as const).map((code) => bal(code, 'CREDIT', third));
    const first = await stagePack(owner, c.bookId, { ITEMS: c.books(null).ITEMS, OPENING_BALANCES: sourceRows('B', bal('304', 'DEBIT', '300.03'), ...credits) }, lev);
    await signPack(owner, first, { roundingAccountCode: '609' });
    for (const kind of ['ITEMS', 'OPENING_BALANCES'] as const) await loadKind(owner, first, kind);
    await postOpening(prisma, controller, c.bookId);
    expect(await ledgerOf(prisma, w.T1, c.bookId)).toMatchObject({ '304': 15_340, '609': -1 });

    // Each layer is 51.13 in euro by itself, 153.39 together, where the ledger holds 153.40.
    const history = [bal('304', 'DEBIT', '300.03'), ...credits].map((b) => ({ lineKind: 'BALANCE', entryRef: 'START', entryDay: '2025-01-01', ...b }));
    const later = await stagePack(owner, c.bookId, { STOCK_LAYERS: sourceRows('L', c.layer('I1', '60', third), c.layer('I1', '40', third), c.layer('I2', '57.25', third)), JOURNAL_LINES: sourceRows('J', ...history) }, lev);
    const proof = await previewErpMigrationManifest(owner, later, {});
    expect(proof.findings).toEqual([]);
    expect(proof.manifest.standingCents).toEqual({ 304: '0.01' });
    await signPack(owner, later);
    for (const kind of ['STOCK_LAYERS', 'JOURNAL_LINES'] as const) await loadKind(owner, later, kind);
    await decide(c.warehouseId, 'APPROVE');
    expect((await prepareErpMigrationStockCosts(owner, later)).prepared).toBe(1);
    expect((await waitingCosts(c.bookId))[0].lines.map((l) => l.amountMinor).sort()).toEqual([10_227, 5_113]);
    await approveCosts(c.bookId);
    const reading = await readErpMigrationReading(controller, later);
    expect(reading.parts.flatMap((p) => p.differences)).toEqual([]);
    expect(reading.accepts).toBe(true);
});

it('refuses to sign an opening that holds another stock value than the layers', async () => {
    const c = await company();
    const packId = await stagePack(owner, c.bookId, c.books('500.01'));
    expect((await previewErpMigrationManifest(owner, packId, {})).findings.map((f) => f.code)).toEqual(['ERP_MIGRATION_STOCK_VALUE_DIFFERS']);
    // Naming another account does not make the difference good.
    expect((await previewErpMigrationManifest(owner, packId, { stockCounterAccountCode: '123' })).findings.map((f) => f.code)).toEqual(['ERP_MIGRATION_STOCK_VALUE_DIFFERS']);
    expect(await reasonOf(signPack(owner, packId))).toBe('ERP_MIGRATION_NOT_PROVEN');
});

it('holds a warehouse ERP does not know, and takes it once it is there', async () => {
    const c = await company({ warehouse: false });
    const packId = await bringOver(c, c.books('500.00'));
    expect(await codes(packId)).toEqual(Array(3).fill('ERP_MIGRATION_WAREHOUSE_UNKNOWN'));
    expect((await readErpMigrationReading(controller, packId)).accepts).toBe(false);
    const warehouseId = await openMigrationWarehouse(prisma, w.T1, c.store);
    // Without being asked to try held rows again, nothing is prepared.
    await loadKind(owner, packId, 'STOCK_LAYERS');
    expect(await prisma.erpStockActivation.count({ where: { warehouseId } })).toBe(0);
    await loadKind(owner, packId, 'STOCK_LAYERS', { retryHeld: true });
    expect(await codes(packId)).toEqual(Array(3).fill('ERP_MIGRATION_WAITS_FOR_APPROVAL'));
    await decide(warehouseId, 'APPROVE');
    expect(await partOf(owner, packId, 'STOCK_LAYERS')).toMatchObject({ loaded: 3, held: 0, partStatus: 'LOADED' });
});

it('says which row stops a warehouse, and brings none of it', async () => {
    const c = await company();
    const packId = await bringOver(c, c.books('500.00', [
        c.layer('I1', '100', '300.10', { binCode: 'Z9' }), c.layer('I2', '57.25', '199.80'),
        c.layer('I1', '1', '0.05', { serialCode: 'SN-1' }), c.layer('I1', '1', '0.05', { serialCode: 'SN-1' }),
    ]));
    expect(await codes(packId)).toEqual(['ERP_MIGRATION_BIN_UNKNOWN', 'ERP_MIGRATION_WAREHOUSE_WAITS', 'ERP_MIGRATION_WAREHOUSE_WAITS', 'ERP_MIGRATION_SERIAL_TWICE']);
    expect(await prisma.erpStockActivation.count({ where: { warehouseId: c.warehouseId } })).toBe(0);
});

it('leaves out a warehouse the books value already', async () => {
    const c = await company();
    await assignErpWarehouseBook(owner, c.bookId, { warehouseId: c.warehouseId });
    const packId = await bringOver(c, c.books('500.00'));
    expect(await codes(packId)).toEqual(Array(3).fill('ERP_MIGRATION_WAREHOUSE_VALUED'));
});

it('holds a rejected warehouse and a rejected cost, and states each again', async () => {
    const c = await company();
    const packId = await bringOver(c, c.books('500.00'));
    await postOpening(prisma, controller, c.bookId);
    await decide(c.warehouseId, 'REJECT');
    await partOf(owner, packId, 'STOCK_LAYERS');
    expect(await codes(packId)).toEqual(Array(3).fill('ERP_MIGRATION_STOCK_REJECTED'));
    expect(await reasonOf(prepareErpMigrationStockCosts(owner, packId))).toBe('ERP_MIGRATION_STOCK_WAITS');
    await loadKind(owner, packId, 'STOCK_LAYERS', { retryHeld: true });
    await decide(c.warehouseId, 'APPROVE');
    expect((await prepareErpMigrationStockCosts(owner, packId)).prepared).toBe(1);
    const [cost] = await waitingCosts(c.bookId);
    expect(await reasonOf(approveErpCostAdjustment(owner, cost.id, { expectedVersion: cost.version, contentHash: cost.contentHash }))).toMatch(/SELF/);
    await rejectErpCostAdjustment(controller, cost.id, { expectedVersion: cost.version, closedCode: 'ENTERED_IN_ERROR' });
    expect((await partOf(owner, packId, 'STOCK_LAYERS')).partStatus).toBe('LOADED');
    expect((await prepareErpMigrationStockCosts(owner, packId)).prepared).toBe(1);
    expect((await prepareErpMigrationStockCosts(owner, packId)).prepared).toBe(0);
    await approveCosts(c.bookId);
    expect((await partOf(owner, packId, 'STOCK_LAYERS')).partStatus).toBe('APPROVED');
    expect(await prisma.erpCostAdjustment.count({ where: { bookId: c.bookId, adjustmentStatus: 'APPROVED' } })).toBe(1);
});
