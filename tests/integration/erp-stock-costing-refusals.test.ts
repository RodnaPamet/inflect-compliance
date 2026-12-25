/**
 * What stock costing refuses, and by what name (Inflect Business P26.1): the
 * setup of a book, its cost classes and policies, and the costs a person
 * states. A refusal changes nothing, and a command sent twice answers once.
 */
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { COST_ACCOUNTS, costingWorld, type CostingWorld } from '../helpers/erp-costing-fixture';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, type StockItemRecord, type StockWarehouse } from '../helpers/erp-stock-fixture';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import { approveErpCostAdjustment, rejectErpCostAdjustment, type ErpCostAdjustmentInput } from '@/app-layer/usecases/erp/costing/adjustments';
import {
    approveErpCostPolicy, assignErpItemCostClass, assignErpWarehouseBook, createErpCostClass, getErpCostingSetup, prepareErpCostPolicy, rejectErpCostPolicy, updateErpCostClass,
    type ErpCostPolicyInput,
} from '@/app-layer/usecases/erp/costing/setup';

jest.mock('@/lib/erp/stock-brake', () => ({ ERP_STOCK_WRITES_ACTIVE: true }));
jest.mock('@/lib/erp/posting-brake', () => ({ ERP_POSTING_ACTIVE: true }));
jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { __esModule: true, ...actual, scanBuffer: async () => ({ status: 'CLEAN' as const }) };
});
jest.setTimeout(180_000);

const prisma: PrismaClient = prismaTestClient();
const world = ledgerWorld(prisma, 'erpcostrefuse', { explicitT1: true });
const NOBODY = randomUUID();
const TOO_LONG = 'x'.repeat(65);
let c: CostingWorld;
let w: StockWarehouse;
let otherBook: string;

beforeAll(async () => {
    await world.setUp();
    c = await costingWorld(prisma, world);
    otherBook = (await createErpBook(c.clerk, { code: 'SECOND', entityLabel: 'Second Ltd', taxpayerId: '123456782', openingPeriod: c.month })).id;
    await c.policy();
    w = await c.warehouse();
});
afterAll(async () => {
    await c?.tearDown();
    await prisma.$disconnect();
});

const policyInput = (over: Partial<ErpCostPolicyInput> = {}): ErpCostPolicyInput =>
    ({ ...COST_ACCOUNTS, commandId: stockCommand(), effectiveFrom: `${c.month}-01`, costMethod: 'WEIGHTED_AVERAGE', ...over });
const preparePolicy = (over: Partial<ErpCostPolicyInput> = {}) => prepareErpCostPolicy(c.owner, c.bookId, policyInput(over));
const seen = (p: { version: number; contentHash: string }) => ({ expectedVersion: p.version, contentHash: p.contentHash });

describe('a warehouse in a company\'s books', () => {
    it('is put there once and stays there', async () => {
        for (const id of [TOO_LONG, NOBODY]) expect(await reasonOf(assignErpWarehouseBook(c.owner, c.bookId, { warehouseId: id }))).toBe('status-404');
        expect(await assignErpWarehouseBook(c.owner, c.bookId, { warehouseId: w.id })).toMatchObject({ replayed: true, bookId: c.bookId });
        expect(await reasonOf(assignErpWarehouseBook(c.owner, otherBook, { warehouseId: w.id }))).toBe('ERP_COST_WAREHOUSE_TAKEN');
        expect(await prisma.erpWarehouseBook.count({ where: { warehouseId: w.id } })).toBe(1);
    });
});

describe('a cost class', () => {
    it('has one code and one label, and is changed only by who read it last', async () => {
        for (const code of ['', 'two words', 9 as unknown as string]) expect(await reasonOf(createErpCostClass(c.owner, { code, label: 'Parts' }))).toBe('ERP_FIELD_INVALID');
        const made = await createErpCostClass(c.owner, { code: ' parts ', label: 'Parts' });
        expect(made).toMatchObject({ code: 'PARTS', replayed: false });
        expect(await createErpCostClass(c.owner, { code: 'PARTS', label: 'Parts' })).toMatchObject({ id: made.id, replayed: true });
        expect(await reasonOf(createErpCostClass(c.owner, { code: 'PARTS', label: 'Other' }))).toBe('ERP_COST_CLASS_TAKEN');

        for (const id of [TOO_LONG, NOBODY]) expect(await reasonOf(updateErpCostClass(c.owner, id, { expectedVersion: 1, label: 'X' }))).toBe('status-404');
        const named = await updateErpCostClass(c.owner, made.id, { expectedVersion: made.version, label: 'Spare parts' });
        expect(named).toMatchObject({ label: 'Spare parts', active: true, version: made.version + 1 });
        expect(await updateErpCostClass(c.owner, made.id, { expectedVersion: made.version, label: 'Spare parts' })).toMatchObject({ replayed: true, version: named.version });
        expect(await reasonOf(updateErpCostClass(c.owner, made.id, { expectedVersion: made.version, label: 'Late' }))).toBe('ERP_STALE_VERSION');
        const off = await updateErpCostClass(c.owner, made.id, { expectedVersion: named.version, active: false });
        expect(off).toMatchObject({ label: 'Spare parts', active: false });

        const item = await c.stock.item();
        expect(await reasonOf(assignErpItemCostClass(c.owner, made.id, { itemIds: [item.id] }))).toBe('ERP_COST_CLASS_INACTIVE');
    });

    it('takes goods it knows, and moves one that has no value yet', async () => {
        const [a, b] = [await createErpCostClass(c.owner, { code: 'CLASS-A', label: 'A' }), await createErpCostClass(c.owner, { code: 'CLASS-B', label: 'B' })];
        const item = await c.stock.item();
        const service = await prisma.erpItem.create({
            data: { tenantId: world.T1, sku: 'FITTING', itemLabel: 'Fitting', itemLabelKey: 'fitting', itemKind: 'SERVICE', unitId: c.stock.unitId, listPrice: '50', vatRateBp: 2000 },
        });
        expect(await reasonOf(assignErpItemCostClass(c.owner, TOO_LONG, { itemIds: [item.id] }))).toBe('status-404');
        for (const itemIds of [[], Array.from({ length: 501 }, () => randomUUID()), [TOO_LONG]]) {
            expect(await reasonOf(assignErpItemCostClass(c.owner, a.id, { itemIds }))).toBe('ERP_FIELD_INVALID');
        }
        expect(await reasonOf(assignErpItemCostClass(c.owner, a.id, { itemIds: [NOBODY] }))).toBe('status-404');
        expect(await reasonOf(assignErpItemCostClass(c.owner, a.id, { itemIds: [service.id] }))).toBe('ERP_ITEM_NOT_GOODS');

        const inClass = async () => (await prisma.erpItemCostClass.findMany({ where: { itemId: item.id } })).map((r) => r.costClassId);
        await assignErpItemCostClass(c.owner, a.id, { itemIds: [item.id] });
        await assignErpItemCostClass(c.owner, a.id, { itemIds: [item.id] });
        expect(await inClass()).toEqual([a.id]);
        await assignErpItemCostClass(c.owner, b.id, { itemIds: [item.id] });
        expect(await inClass()).toEqual([b.id]);

        const { classes } = await getErpCostingSetup(c.owner, c.bookId);
        expect(classes.filter((k) => k.id === a.id || k.id === b.id).map((k) => `${k.code} ${k.itemCount}`)).toEqual(['CLASS-A 0', 'CLASS-B 1']);
    });
});

describe('a costing policy', () => {
    it('is refused for what is wrong with it, before anybody reads it', async () => {
        expect(await reasonOf(preparePolicy({ effectiveFrom: '2025-12-31' }))).toBe('ERP_COST_BEFORE_EURO');
        expect(await reasonOf(preparePolicy({ receivedAccount: COST_ACCOUNTS.lossAccount }))).toBe('ERP_COST_ACCOUNTS_MIXED');
        expect(await reasonOf(preparePolicy({ inventoryAccount: '101' }))).toBe('ERP_COST_ACCOUNT_REFUSED');
        for (const costClassId of [TOO_LONG, NOBODY]) expect(await reasonOf(preparePolicy({ costClassId }))).toBe('status-404');
    });

    it('answers a command sent twice once, and refuses its id for something else', async () => {
        const input = policyInput();
        const first = await prepareErpCostPolicy(c.owner, c.bookId, input);
        expect(await prepareErpCostPolicy(c.owner, c.bookId, input)).toMatchObject({ id: first.id, replayed: true });
        expect(await reasonOf(prepareErpCostPolicy(c.owner, c.bookId, { ...input, costMethod: 'FIFO' }))).toBe('ERP_COMMAND_REUSED');
        await rejectErpCostPolicy(c.owner, first.id, { expectedVersion: first.version, closedCode: 'NO_LONGER_NEEDED' });
    });

    it('is decided once, by somebody else, on the content they read', async () => {
        const p = await preparePolicy();
        for (const id of [TOO_LONG, NOBODY]) expect(await reasonOf(approveErpCostPolicy(c.controller, id, seen(p)))).toBe('status-404');
        expect(await reasonOf(approveErpCostPolicy(c.controller, p.id, { ...seen(p), contentHash: '0'.repeat(64) }))).toBe('ERP_CONTENT_CHANGED');
        expect(await reasonOf(approveErpCostPolicy(c.owner, p.id, seen(p)))).toBe('ERP_COST_SELF_APPROVAL');
        expect(await reasonOf(approveErpCostPolicy(c.controller, p.id, { ...seen(p), expectedVersion: p.version + 5 }))).toBe('ERP_STALE_VERSION');

        const closed = await rejectErpCostPolicy(c.controller, p.id, { expectedVersion: p.version, closedCode: 'WRONG_METHOD' });
        expect(closed).toMatchObject({ policyStatus: 'REJECTED', closedCode: 'WRONG_METHOD', replayed: false });
        expect(await rejectErpCostPolicy(c.controller, p.id, { expectedVersion: p.version, closedCode: 'WRONG_METHOD' })).toMatchObject({ replayed: true });
        expect(await reasonOf(approveErpCostPolicy(c.controller, p.id, { ...seen(p), expectedVersion: closed.version }))).toBe('ERP_COST_DECIDED');
    });

    it('does not come in behind a later one, or move the accounts of valued stock', async () => {
        const cls = await createErpCostClass(c.owner, { code: 'ORDERED', label: 'Ordered' });
        const [older, newer] = [await preparePolicy({ costClassId: cls.id }), await preparePolicy({ costClassId: cls.id, costMethod: 'FIFO' })];
        await approveErpCostPolicy(c.controller, newer.id, seen(newer));
        expect(await reasonOf(approveErpCostPolicy(c.controller, older.id, seen(older)))).toBe('ERP_COST_POLICY_SUPERSEDED');

        const item = await c.stock.item();
        await c.received(w, item.id, '2', '5');
        await c.run();
        await c.account('4018', 'CREDIT');
        const nextYear = `${Number(c.month.slice(0, 4)) + 1}-12-01`;
        const moving = await preparePolicy({ receivedAccount: '4018', effectiveFrom: nextYear });
        expect(await reasonOf(approveErpCostPolicy(c.controller, moving.id, seen(moving)))).toBe('ERP_COST_POLICY_ACCOUNT_KEPT');
    });
});

describe('a cost somebody states', () => {
    let item: StockItemRecord;
    let lineId: string;
    let poolId: string;
    let orderLineId: string;
    beforeAll(async () => {
        item = await c.stock.item();
        const got = await c.received(w, item.id, '10', '60');
        lineId = got.lineId;
        orderLineId = got.order.lines[0].id;
        await c.run();
        poolId = (await prisma.erpValuePool.findFirstOrThrow({ where: { itemId: item.id } })).id;
    });

    type Ask = Parameters<CostingWorld['prepare']>[0];
    const late = (over: Partial<ErpCostAdjustmentInput> = {}): Ask =>
        ({ kind: 'LANDED_COST', causeCode: 'FREIGHT', shareBasis: 'VALUE', amount: '12', otherAccount: '101', lines: [{ targetId: lineId }], ...over });
    const down = (over: Partial<ErpCostAdjustmentInput> = {}): Ask => ({ kind: 'WRITE_DOWN', causeCode: 'DAMAGED', lines: [{ targetId: poolId, amount: '1' }], ...over });

    it('is written as it is meant, or refused by the field that is wrong', async () => {
        const wrong: [string, Ask, string][] = [
            ['an amount that is not text', late({ amount: 12 as unknown as string }), 'ERP_FIELD_INVALID'],
            ['an amount with three places', late({ amount: '1.234' }), 'ERP_FIELD_INVALID'],
            ['nothing at all', late({ amount: '0.00' }), 'ERP_FIELD_INVALID'],
            ['no account it comes from', late({ otherAccount: null }), 'ERP_FIELD_INVALID'],
            ['a checksum that is not one', late({ evidenceSha256: 'abc' }), 'ERP_FIELD_INVALID'],
            ['no records', late({ lines: [] }), 'ERP_FIELD_INVALID'],
            ['records that are not a list', late({ lines: 'x' as unknown as [] }), 'ERP_FIELD_INVALID'],
            ['one record twice', late({ lines: [{ targetId: lineId }, { targetId: lineId }] }), 'ERP_FIELD_INVALID'],
            ['a record id that is not one', late({ lines: [{ targetId: TOO_LONG }] }), 'status-404'],
            ['a record of nobody', late({ lines: [{ targetId: NOBODY }] }), 'status-404'],
            ['a line of nothing', down({ lines: [{ targetId: poolId, amount: '0' }] }), 'ERP_FIELD_INVALID'],
            ['a write-down below zero', down({ lines: [{ targetId: poolId, amount: '-1' }] }), 'ERP_FIELD_INVALID'],
            ['a day in lev', late({ day: '2025-12-31' }), 'ERP_COST_BEFORE_EURO'],
            ['a day to come', late({ day: '2999-01-01' }), 'ERP_COST_DAY_AHEAD'],
            ['an account the chart has not', late({ otherAccount: '999' }), 'ERP_COST_ACCOUNT_UNKNOWN'],
        ];
        for (const [what, input, reason] of wrong) expect([what, await reasonOf(c.prepare(input))]).toEqual([what, reason]);
        expect(await prisma.erpCostAdjustment.count({ where: { bookId: c.bookId } })).toBe(0);
    });

    it('never takes more from stock than is there', async () => {
        expect(await reasonOf(c.prepare(down({ lines: [{ targetId: poolId, amount: '600.01' }] })))).toBe('ERP_COST_WRITE_DOWN_TOO_MUCH');
        expect(await reasonOf(c.prepare({ kind: 'WRITE_UP', causeCode: 'PRICE_RECOVERED', lines: [{ targetId: poolId, amount: '1' }] }))).toBe('ERP_COST_WRITE_UP_TOO_MUCH');
        const settle = (amount: string): Ask => ({ kind: 'SETTLEMENT', causeCode: 'NEVER_BILLED', otherAccount: '709', lines: [{ targetId: orderLineId, amount }] });
        for (const amount of ['600.01', '-1']) expect(await reasonOf(c.prepare(settle(amount)))).toBe('ERP_COST_SETTLE_TOO_MUCH');
    });

    it('may lower a cost, keeps the evidence\'s checksum, and is decided once by somebody else', async () => {
        const input = { ...late({ amount: '-6', evidenceSha256: 'A'.repeat(64) }), commandId: stockCommand() };
        const p = await c.prepare(input);
        expect(p).toMatchObject({ amountMinor: -600, evidenceSha256: 'a'.repeat(64) });
        expect(await c.prepare(input)).toMatchObject({ id: p.id, replayed: true });
        expect(await reasonOf(c.prepare({ ...input, amount: '-7' }))).toBe('ERP_COMMAND_REUSED');

        for (const id of [TOO_LONG, NOBODY]) expect(await reasonOf(approveErpCostAdjustment(c.controller, id, seen(p)))).toBe('status-404');
        expect(await reasonOf(approveErpCostAdjustment(c.controller, p.id, { ...seen(p), contentHash: '0'.repeat(64) }))).toBe('ERP_CONTENT_CHANGED');
        expect(await reasonOf(approveErpCostAdjustment(c.owner, p.id, seen(p)))).toBe('ERP_COST_SELF_APPROVAL');
        expect(await reasonOf(approveErpCostAdjustment(c.controller, p.id, { ...seen(p), expectedVersion: p.version + 5 }))).toBe('ERP_STALE_VERSION');
        const done = await approveErpCostAdjustment(c.controller, p.id, seen(p));
        expect(await approveErpCostAdjustment(c.controller, p.id, seen(p))).toMatchObject({ id: p.id, replayed: true });
        expect(await reasonOf(rejectErpCostAdjustment(c.owner, p.id, { expectedVersion: done.version, closedCode: 'WRONG_AMOUNT' }))).toBe('ERP_COST_DECIDED');
        expect(await c.worth(w, item.id)).toBe('10/59400');
    });

    it('shares by quantity where the receipts are worth nothing', async () => {
        const free = await c.stock.item();
        const got = await c.received(w, free.id, '4', '0');
        await c.run();
        expect(await reasonOf(c.prepare(late({ lines: [{ targetId: got.lineId }] })))).toBe('ERP_COST_NO_WEIGHT');
        await c.adjust(late({ shareBasis: 'QUANTITY', lines: [{ targetId: got.lineId }] }));
        expect(await c.worth(w, free.id)).toBe('4/1200');
    });
});
