/**
 * P27 — WHAT STOCK GIVES AWAY ASKS WHO THE WRITER IS (Inflect Business),
 * against the real database with row-level security live: the release of the
 * Audit export, and what CRM reads through the module registry. A company still
 * moving to ERP has another system answering for its stock, a rehearsal and a
 * workspace held after a restore answer nothing, and a warehouse in nobody's
 * books is no part of a cutover.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'erp-cutover-stock-'));
process.env.STORAGE_PROVIDER = 'local';
process.env.FILE_STORAGE_ROOT = root;

import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { costingWorld, sofiaToday, type CostingWorld } from '../helpers/erp-costing-fixture';
import { effectGate, refusalOf } from '../helpers/erp-cutover-guard';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { stockCommand, type StockWarehouse } from '../helpers/erp-stock-fixture';
import { placeModuleDispatchHoldInTx } from '@/app-layer/automation/module-dispatch-hold';
import { approveErpStockExport, prepareErpStockExport } from '@/app-layer/usecases/erp/costing/exports';
import { buildErpStockExport } from '@/app-layer/usecases/erp/costing/exports-build';
import { dispatchErpSalesOrder, reserveErpSalesOrder } from '@/app-layer/usecases/erp/sales-order-stock';
import { listCustomerOrderMovements, listStockItems, readStockFigures, readStockItem } from '@/app-layer/usecases/erp/stock-provider-read';
import { CRM_ORDER_REFERENCE_PATTERN } from '@/lib/crm/stock/movements';
import { runInTenantContext } from '@/lib/db-context';

jest.mock('@/lib/erp/stock-brake', () => ({ ERP_STOCK_WRITES_ACTIVE: true }));
jest.mock('@/lib/erp/posting-brake', () => ({ ERP_POSTING_ACTIVE: true }));
jest.mock('@/lib/erp/costing-brake', () => ({ ERP_STOCK_COSTING_ACTIVE: true, ERP_STOCK_EXPORT_ACTIVE: true }));
jest.mock('@/lib/storage/av-scan', () => ({ ...jest.requireActual('@/lib/storage/av-scan'), scanBuffer: async () => ({ status: 'CLEAN' as const }) }));
jest.setTimeout(240_000);

const prisma: PrismaClient = prismaTestClient();
const world = ledgerWorld(prisma, 'erpcgs', { explicitT1: true });
let c: CostingWorld;
let gate: ReturnType<typeof effectGate>;
/** One warehouse in the company's books, one in nobody's. */
let ours: StockWarehouse;
let loose: StockWarehouse;
let itemId: string;
/** What each warehouse sent for an order CRM knows. */
const sentFrom = {} as Record<'ours' | 'loose', number>;

beforeAll(async () => {
    await world.setUp();
    c = await costingWorld(prisma, world);
    await c.policy();
    gate = effectGate(prisma, { tenantId: world.T1, bookId: c.bookId, ownerUserId: world.user.owner, controllerUserId: world.user.controller });
    ours = await c.warehouse();
    loose = await c.stock.erpWarehouse();
    itemId = (await c.stock.item()).id;
    for (const [name, w, customerOrderRef] of [['ours', ours, 'SO-0001'], ['loose', loose, 'SO-0002']] as const) {
        await c.received(w, itemId, '10', '60');
        const order = await c.salesOrder(w.id, [{ itemId, quantity: '4', unitPrice: '100', vatRateBp: 2000 }], { customerOrderRef });
        await reserveErpSalesOrder(c.clerk, order.id, { commandId: stockCommand() });
        const { movement } = await dispatchErpSalesOrder(c.clerk, order.id, { commandId: stockCommand() });
        sentFrom[name] = (await prisma.erpStockMovement.findUniqueOrThrow({ where: { id: movement.id } })).movementNumber;
    }
});
afterAll(async () => {
    await prisma.moduleDispatchHold.deleteMany({ where: { tenantId: { in: world.tenants } } });
    await c?.tearDown();
    await prisma.$disconnect();
    rmSync(root, { recursive: true, force: true });
});

/** Everything CRM can ask ERP's stock, in one answer. */
const asked = () => runInTenantContext(c.owner, async (db) => {
    const scope = { tenantId: world.T1 };
    const items = await listStockItems(db, scope, { search: null, cursor: null, take: 10 });
    const item = await readStockItem(db, scope, itemId);
    const [answer] = await readStockFigures(db, scope, [itemId]);
    const page = await listCustomerOrderMovements(db, scope, { after: 0, take: 10, orderPattern: CRM_ORDER_REFERENCE_PATTERN });
    return {
        items: items.items.map((i) => i.itemId), item: item?.itemId ?? null,
        figures: answer ? Object.fromEntries(answer.figures.map((f) => [f.warehouseCode, `${f.onHand}/${f.reserved}`])) : null, whole: answer?.whole ?? null,
        movements: page?.movements.map((m) => m.movementNumber) ?? null, readTo: page?.readTo ?? null,
    };
});
const nothing = { items: [], item: null, figures: null, whole: null, movements: [], readTo: 0 };

it('releases a stock export only where ERP keeps the stock', async () => {
    await c.run();
    const asking = await prepareErpStockExport(c.owner, c.bookId, {
        commandId: stockCommand(), startsOn: sofiaToday(), endsOn: sofiaToday(), warehouseIds: [ours.id], auditRef: 'AUDIT-DEMO', clientRef: 'CLIENT-7', requestRef: 'REQ-11',
    });
    const built = await buildErpStockExport(c.owner, asking.id);
    const approval = { expectedVersion: built.version, manifestSha256: built.manifestSha256 as string };
    const release = () => approveErpStockExport(c.controller, asking.id, approval);
    expect(await gate.refusesUntilNative('STOCK', 'SEND', release)).toMatchObject({ exportStatus: 'APPROVED' });
});

describe('what CRM reads', () => {
    const whole = () => ({
        items: [itemId], item: itemId, figures: { [ours.code]: '6/0', [loose.code]: '6/0' }, whole: true, movements: [sentFrom.ours, sentFrom.loose], readTo: expect.any(Number),
    });

    it('is everything ERP keeps once the stock is its own', async () => {
        expect(await asked()).toEqual(whole());
    });

    it('is nothing in a rehearsal, and starts again where it stopped', async () => {
        await gate.rehearsal(true);
        try {
            expect(await asked()).toEqual(nothing);
        } finally {
            await gate.rehearsal(false);
        }
        expect(await asked()).toEqual(whole());
    });

    it('is nothing while the workspace is held after a restore', async () => {
        const now = new Date();
        const hold = await prisma.$transaction((tx) => placeModuleDispatchHoldInTx(tx, { tenantId: world.T1, module: 'ERP', reason: 'RESTORE', restoredFromAt: new Date(now.getTime() - 1000), manifest: {}, now }));
        expect(await asked()).toEqual(nothing);
        await prisma.moduleDispatchHold.delete({ where: { id: hold.id } });
        expect(await asked()).toEqual(whole());
    });

    it('leaves out a company whose stock another system keeps, and never says the rest is all', async () => {
        const without = { ...whole(), figures: { [loose.code]: '6/0' }, whole: false, movements: [sentFrom.loose] };
        await gate.returned('STOCK');
        expect(await asked()).toEqual(without);
        await gate.frozen('STOCK');
        expect(await asked()).toEqual(without);
        await gate.native('STOCK');
        expect(await asked()).toEqual(whole());
    });

    it('tells no movement the company made before its stock became ERP’s', async () => {
        const live = { tenantId: world.T1, bookId: c.bookId, domain: 'STOCK' as const, domainState: 'NATIVE' as const };
        const from = async (day: string) => prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
            await tx.erpCutoverDomain.updateMany({ where: live, data: { nativeFrom: new Date(`${day}T00:00:00.000Z`) } });
            await tx.$executeRawUnsafe(`UPDATE "ErpStockMovement" SET "occurredAt" = "occurredAt" - interval '${day === '2020-01-01' ? '-2 days' : '2 days'}' WHERE "tenantId" = $1 AND "movementNumber" = $2`, world.T1, sentFrom.ours);
        });
        await from(sofiaToday());
        // Its figure is of today, so it stands; the dispatch of two days ago was the former system's to tell.
        expect(await asked()).toEqual({ ...whole(), movements: [sentFrom.loose] });
        await from('2020-01-01');
        expect(await asked()).toEqual(whole());
    });
});

it('moves goods whoever keeps the stock, and none under a restore hold', async () => {
    await gate.returned('STOCK');
    await c.received(ours, itemId, '1', '60');
    expect((await asked()).whole).toBe(false);
    await gate.frozen('STOCK');
    await gate.native('STOCK');
    const now = new Date();
    const hold = await prisma.$transaction((tx) => placeModuleDispatchHoldInTx(tx, { tenantId: world.T1, module: 'ERP', reason: 'RESTORE', restoredFromAt: new Date(now.getTime() - 1000), manifest: {}, now }));
    expect(await refusalOf(c.received(ours, itemId, '1', '60'))).toEqual({ status: 409, reason: 'MODULE_DISPATCH_HELD' });
    await prisma.moduleDispatchHold.delete({ where: { id: hold.id } });
});
