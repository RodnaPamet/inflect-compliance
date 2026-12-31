/**
 * ERP's records from the command palette (#6957), against the real database
 * with row-level security live: what each kind of record is found by, that a
 * person gets the groups of the desks they read and nothing else, that no
 * other workspace's record appears, that a cut is said, and that no figure is
 * ever in the answer.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, type StockWarehouse } from '../helpers/erp-stock-fixture';
import { stockReviewWorld, type StockReviewWorld } from '../helpers/erp-stock-review-fixture';
import type { RequestContext } from '@/app-layer/types';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { createErpCustomer, createErpItem, createErpSupplier } from '@/app-layer/usecases/erp/master-records';
import { createErpPurchaseOrder } from '@/app-layer/usecases/erp/purchase-orders';
import { createErpSalesOrder } from '@/app-layer/usecases/erp/sales-orders';
import { quickSearchErp } from '@/app-layer/usecases/erp/search';
import { addErpItemBarcode } from '@/app-layer/usecases/erp/stock-items';
import { withHeldModules } from '@/lib/permissions';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const world = ledgerWorld(prisma, 'erpsr');
const { T1, T2, T3 } = world;
let r: StockReviewWorld;
let warehouse: StockWarehouse;
const id: Record<string, string> = {};
const today = new Date().toISOString().slice(0, 10);

/** The same person with only the named desks' keys. */
const reading = (ctx: RequestContext, desks: { stockroom: boolean; books: boolean }): RequestContext => ({
    ...ctx,
    appPermissions: {
        ...ctx.appPermissions,
        erp_inventory: { ...ctx.appPermissions.erp_inventory, view: desks.stockroom },
        erp_accounting: { ...ctx.appPermissions.erp_accounting, view: desks.books },
    },
});
const found = async (ctx: RequestContext, q: string) => (await quickSearchErp(ctx, q)).hits.map((h) => [h.type, h.title, h.subtitle]);
const idsOf = async (ctx: RequestContext, q: string, type: string) => (await quickSearchErp(ctx, q)).hits.filter((h) => h.type === type).map((h) => h.id);

async function salesOrder(ctx: RequestContext, customerId: string, itemId: string, customerOrderRef?: string): Promise<string> {
    return (await createErpSalesOrder(ctx, { customerId, warehouseId: warehouse.id, orderedDay: today, customerOrderRef, lines: [{ itemId, quantity: '3', unitPrice: '777.77' }], commandId: stockCommand() })).order.id;
}

beforeAll(async () => {
    await world.setUp();
    r = await stockReviewWorld(prisma, world);
    warehouse = await r.stock.erpWarehouse();
    const item = (sku: string, itemLabel: string, itemKind: 'GOODS' | 'SERVICE' = 'GOODS') =>
        createErpItem(r.owner, { sku, itemLabel, itemKind, unitId: r.stock.unitId, listPrice: '555.55', vatRateBp: 2000 } as Parameters<typeof createErpItem>[1]);
    id.drill = (await item('BOR-100', 'Бормашина ударна')).id;
    id.cafe = (await item('CAF-1', 'Café grinder')).id;
    id.exact = (await item('100', 'Винт')).id;
    id.underscore = (await item('AB_7', 'Дюбел 50% по-дълъг')).id;
    await item('ABX7', 'Дюбел обикновен');
    await item('SRV-1', 'Бормашина — ремонт', 'SERVICE');
    await addErpItemBarcode(r.owner, id.drill, { barcode: '4006381333931', unitId: r.stock.unitId });

    id.customer = (await createErpCustomer(r.owner, { legalName: 'Петров и синове ООД', countryCode: 'BG' })).id;
    id.supplier = (await createErpSupplier(r.owner, { legalName: 'Müller Werkzeuge GmbH', countryCode: 'DE' })).id;
    id.sales1 = await salesOrder(r.clerk, r.customerId, id.drill, 'SO-0042');
    id.sales2 = await salesOrder(r.clerk, id.customer, id.drill);
    id.purchase1 = (await createErpPurchaseOrder(r.clerk, {
        supplierId: id.supplier, warehouseId: warehouse.id, expectedDay: today, lines: [{ itemId: id.drill, quantity: '4', unitPrice: '888.88' }], commandId: stockCommand(),
    })).order.id;

    id.book = (await createErpBook(r.clerk, { code: 'MAIN', entityLabel: 'Synthetic Ltd', taxpayerId: '123456781', openingPeriod: '2026-01' })).id;
    const account = async (code: string, label: string) =>
        (await createErpAccount(r.clerk, id.book, { code, label, nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01' })).id;
    id.cash = await account('501', 'Каса в евро');
    id.cashSub = await account('501.01', 'Каса магазин');
    await account('602', 'Разходи за външни услуги');
    const classId = (await prisma.erpAssetClass.create({
        data: {
            tenantId: T1, bookId: id.book, code: 'VAN', label: 'Vans', costAccount: '204', accumulatedAccount: '2414', expenseAccount: '603', impairmentAccount: '608',
            gainAccount: '709', lossAccount: '609', usefulLifeMonths: 60, taxCategory: 'V', createdByUserId: world.user.clerk,
        },
    })).id;
    id.asset = (await prisma.fixedAsset.create({
        data: {
            tenantId: T1, bookId: id.book, assetNumber: 12, label: 'Микробус Форд', classId, currency: 'EUR', sourceKind: 'OPENING', sourceReference: 'OPEN-1',
            acquiredOn: new Date('2026-01-05'), inServiceOn: new Date('2026-01-05'), costMinor: 9_999_999, accountsJson: {}, contentHash: 'x', preparedByUserId: world.user.clerk,
            commandId: stockCommand(), commandHash: 'x',
        },
    })).id;

    // The same words in another organization's workspace.
    const other = await world.ctxOf(T2, 'owner2');
    const unit = await prisma.erpUnit.create({ data: { tenantId: T2, unitCode: 'PCS', unitLabel: 'Piece' } });
    await createErpItem(other, { sku: 'BOR-100', itemLabel: 'Бормашина чужда', itemKind: 'GOODS', unitId: unit.id, listPrice: '1', vatRateBp: 2000 } as Parameters<typeof createErpItem>[1]);
    await createErpBook(other, { code: 'OTHER', entityLabel: 'Other Ltd', taxpayerId: '123456782', openingPeriod: '2026-01' });
});

afterAll(async () => {
    const q = { where: { tenantId: { in: world.tenants } } };
    await prisma.fixedAsset.deleteMany(q);
    await prisma.erpAssetClass.deleteMany(q);
    await r.tearDown();
    await prisma.$disconnect();
});

describe('what a record is found by', () => {
    it('an item: its name in any case, its code, or a whole barcode; never a service', async () => {
        for (const q of ['бормашина', ' БОРМАШИНА ', 'bor-1', '4006381333931']) expect(await found(r.clerk, q)).toEqual([['item', 'Бормашина ударна', 'BOR-100']]);
        expect(await idsOf(r.clerk, 'cafe', 'item')).toEqual([id.cafe]);
        // Part of a barcode, or one with a wrong check digit, names nothing.
        expect(await found(r.clerk, '400638133393')).toEqual([]);
        expect(await found(r.clerk, '4006381333932')).toEqual([]);
    });

    it('puts the code typed whole before the ones that hold it', async () => {
        expect(await idsOf(r.clerk, '100', 'item')).toEqual([id.exact, id.drill]);
    });

    it('a sales order: its number, the buyer’s whole reference, or the customer’s name', async () => {
        expect(await found(r.clerk, 'ES-0002')).toEqual([['salesOrder', 'ES-0002', 'Петров и синове ООД']]);
        expect(await idsOf(r.clerk, 'es2', 'salesOrder')).toEqual([id.sales2]);
        expect(await idsOf(r.clerk, '0001', 'salesOrder')).toEqual([id.sales1]);
        for (const q of ['SO-0042', 'so-0042']) expect(await idsOf(r.clerk, q, 'salesOrder')).toEqual([id.sales1]);
        expect(await idsOf(r.clerk, 'SO-00', 'salesOrder')).toEqual([]);
        expect(await idsOf(r.clerk, 'ПЕТРОВ', 'salesOrder')).toEqual([id.sales2]);
    });

    it('a purchase order: its number or the supplier’s name, accents or not', async () => {
        expect(await found(r.clerk, 'po-1')).toEqual([['purchaseOrder', 'PO-0001', 'Müller Werkzeuge GmbH']]);
        for (const q of ['muller', 'Müller']) expect(await idsOf(r.clerk, q, 'purchaseOrder')).toEqual([id.purchase1]);
        // A number of the other kind of order is not this one.
        expect(await idsOf(r.clerk, 'ES-0001', 'purchaseOrder')).toEqual([]);
    });

    it('a ledger account: the start of its number, or its name', async () => {
        expect(await found(r.clerk, '501')).toEqual([['account', '501 Каса в евро', 'MAIN'], ['account', '501.01 Каса магазин', 'MAIN']]);
        expect(await idsOf(r.clerk, 'магазин', 'account')).toEqual([id.cashSub]);
        // `01` is inside 501.01, not at its start.
        expect(await idsOf(r.clerk, '01', 'account')).toEqual([]);
    });

    it('a fixed asset: its number as the screen or the SAF-T file writes it, or its name', async () => {
        for (const q of ['A-12', 'a12', 'FA-0012', 'микробус']) expect(await found(r.clerk, q)).toEqual([['asset', 'A-12 Микробус Форд', 'MAIN']]);
    });

    it('takes the text as text: a wildcard, a quote and a NUL match nothing by themselves', async () => {
        for (const q of ['%%', '__', 'a_x7', "'; --", '\u0000\u0000', '  ', 'б', '99999999999999999999']) expect(await quickSearchErp(r.clerk, q)).toEqual({ hits: [], meta: {} });
        // `_` and `%` are letters of a code or a name, not wildcards.
        for (const q of ['ab_7', 'b_7', '50%']) expect(await idsOf(r.clerk, q, 'item')).toEqual([id.underscore]);
    });
});

describe('the links', () => {
    it('open each record on its own page', async () => {
        const href = async (q: string) => (await quickSearchErp(r.clerk, q)).hits[0]?.href.replace(`/t/${T1}/erp/`, '');
        expect(await href('бормашина')).toBe(`inventory?open=${id.drill}`);
        expect(await href('ES-0001')).toBe(`sales-orders?order=${id.sales1}`);
        expect(await href('PO-0001')).toBe(`purchasing?order=${id.purchase1}`);
        expect(await href('501.01')).toBe(`ledger/accounts/${id.cashSub}`);
        expect(await href('A-12')).toBe(`assets/${id.asset}?book=${id.book}`);
    });
});

describe('who finds what', () => {
    it('each desk gives its own groups, and a reader of both gets both', async () => {
        // `12` is inside nothing of the stockroom’s; `01` numbers two orders and starts no account.
        const kinds = async (ctx: RequestContext, q: string) => [...new Set((await quickSearchErp(ctx, q)).hits.map((h) => h.type))];
        const reader = await world.ctxOf(T1, 'reader');
        const all = async (ctx: RequestContext) => [...(await kinds(ctx, 'бормашина')), ...(await kinds(ctx, '01')), ...(await kinds(ctx, 'каса')), ...(await kinds(ctx, 'A-12'))];
        expect(await all(reader)).toEqual(['item', 'salesOrder', 'purchaseOrder', 'account', 'asset']);
        expect(await all(reading(reader, { stockroom: true, books: false }))).toEqual(['item', 'salesOrder', 'purchaseOrder']);
        expect(await all(reading(reader, { stockroom: false, books: true }))).toEqual(['account', 'asset']);
        expect(await reasonOf(quickSearchErp(reading(reader, { stockroom: false, books: false }), 'каса'))).toBe('ERP_VIEW_REQUIRED');
    });

    it('never finds another workspace’s records', async () => {
        const other = await world.ctxOf(T2, 'owner2');
        expect(await found(other, 'бормашина')).toEqual([['item', 'Бормашина чужда', 'BOR-100']]);
        for (const q of ['ES-0001', 'PO-0001', '501', 'A-12', 'петров']) expect(await found(other, q)).toEqual([]);
    });

    it('still finds everything while ERP is read-only', async () => {
        const lapsed = { ...r.clerk, readOnlyModules: ['ERP' as const], appPermissions: withHeldModules(r.clerk.appPermissions, ['ERP'], ['ERP']) };
        for (const q of ['бормашина', 'ES-0001', 'PO-0001', '501', 'A-12']) expect(await found(lapsed, q)).toEqual(await found(r.clerk, q));
    });

    it('answers nothing where the workspace does not hold ERP', async () => {
        await expect(quickSearchErp(await world.ctxOf(T3, 'owner3'), 'бормашина')).rejects.toMatchObject({ status: 404 });
    });
});

describe('the answer', () => {
    it('carries no price, amount or quantity, to anybody', async () => {
        for (const q of ['бормашина', 'ES-0001', 'PO-0001', '501', 'A-12']) {
            const answer = await quickSearchErp(r.owner, q);
            expect(answer.hits.length).toBeGreaterThan(0);
            for (const h of answer.hits) expect(Object.keys(h).sort()).toEqual(['href', 'id', 'matchedIn', 'snippet', 'subtitle', 'title', 'type']);
            expect(JSON.stringify(answer)).not.toMatch(/555|777|888|99999|EUR/);
        }
    });

    // Last: it adds orders and items the counts above would see.
    it('holds five of a kind, the newest orders first, and says that more match', async () => {
        const six = await createErpCustomer(r.owner, { legalName: 'Шест поръчки ООД', countryCode: 'BG' });
        const made: string[] = [];
        for (let i = 0; i < 5; i++) made.push(await salesOrder(r.clerk, six.id, id.drill));
        const whole = await quickSearchErp(r.clerk, 'шест поръчки');
        expect(whole.hits.map((h) => h.id)).toEqual([...made].reverse());
        expect(whole.meta).toEqual({});
        made.push(await salesOrder(r.clerk, six.id, id.drill));
        const cut = await quickSearchErp(r.clerk, 'шест поръчки');
        expect(cut.hits.map((h) => h.id)).toEqual([...made].reverse().slice(0, 5));
        expect(cut.meta).toEqual({ cut: true });
    });
});
