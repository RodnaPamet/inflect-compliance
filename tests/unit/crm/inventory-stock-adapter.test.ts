/**
 * CRM's ERP_INVENTORY stock adapter (Inflect Business P25.3c), the pure half:
 * how ERP's stock is told in CRM's terms. The registry, the two modules, the
 * row policies and the journal are proved against the database in
 * `tests/integration/crm-erp-stock.test.ts`; this file proves:
 *
 *   • it has the contract's four reads and nothing else;
 *   • with no reader (the brake) and with a workspace that does not hold both
 *     modules, every read is refused by the same name, never an empty answer,
 *     and a read that throws is a failure, never "nothing there";
 *   • a dispatch is a delivery, a return a return, and an undone movement the
 *     opposite one under its own number, keyed `erp-mv:<number>`;
 *   • a frozen figure, a warehouse another system keeps and an item ERP does
 *     not know never read as enough, nor as zero;
 *   • the shipped brake is on.
 */
import { STOCK_ADAPTER_METHODS, type StockAdapter } from '@/lib/crm/stock/contract';
import { erpDeliveryReference, erpInventoryStockAdapter } from '@/lib/crm/stock/inventory-provider';
import { CRM_ERP_STOCK_PROVIDER_ACTIVE } from '@/lib/crm/stock/inventory-provider-brake';
import { CRM_ORDER_REFERENCE_PATTERN, orderNumberOfReference, readStockMovement } from '@/lib/crm/stock/movements';
import type { BoundModuleStockReader } from '@/lib/modules/stock-read';
import type { ModuleStockAnswer, ModuleStockOrderMovement } from '@/lib/modules/stock-read-types';

const AT = new Date('2026-12-22T09:00:00Z');
const FROZEN_AT = new Date('2026-12-20T18:00:00Z');

function reader(over: Partial<BoundModuleStockReader> = {}): BoundModuleStockReader {
    return {
        listItems: async () => ({ held: true, value: { items: [{ itemId: 'i-1', sku: 'SKU-1', itemLabel: 'Стол', unitCode: 'бр.' }], nextCursor: null } }),
        readItem: async () => ({ held: true, value: null }),
        readFigures: async () => ({ held: true, value: [] }),
        listOrderMovements: async () => ({ held: true, value: { movements: [], readTo: 0, more: false } }),
        ...over,
    };
}

function movement(movementNumber: number, over: Partial<ModuleStockOrderMovement> = {}): ModuleStockOrderMovement {
    return {
        movementNumber, direction: 'OUT', undoes: null, orderReference: 'SO-0001', documentRef: 'WB-17', warehouseCode: 'SOF/2', occurredAt: AT,
        lines: [{ itemId: 'i-1', unitCode: 'бр.', quantity: '4', lotCode: null }], ...over,
    };
}

const everyRead = (a: StockAdapter) => [a.listItems({ take: 10 }), a.readItem('i-1'), a.readAvailability(['i-1']), a.listMovements(null, 10)];

describe('the ERP inventory adapter', () => {
    it('has the four reads of the contract and no other verb', () => {
        expect(Object.keys(erpInventoryStockAdapter(reader())).sort()).toEqual([...STOCK_ADAPTER_METHODS].sort());
    });

    it('is refused by name on every read with the brake on, and where the workspace does not hold both modules', async () => {
        const notHeld = async () => ({ held: false as const });
        const lost = reader({ listItems: notHeld, readItem: notHeld, readFigures: notHeld, listOrderMovements: notHeld });
        for (const adapter of [erpInventoryStockAdapter(null), erpInventoryStockAdapter(lost)]) {
            expect(await Promise.all(everyRead(adapter))).toEqual(Array.from({ length: 4 }, () => ({ ok: false, failure: 'NOT_OFFERED' })));
        }
        expect(CRM_ERP_STOCK_PROVIDER_ACTIVE).toBe(false);
    });

    it('tells a read that failed as a failure, never as nothing there', async () => {
        const throws = async () => { throw new Error('connection reset'); };
        const adapter = erpInventoryStockAdapter(reader({ listItems: throws, readItem: throws, readFigures: throws, listOrderMovements: throws }));
        expect(await Promise.all(everyRead(adapter))).toEqual(Array.from({ length: 4 }, () => ({ ok: false, failure: 'UNAVAILABLE' })));
    });

    it('names an item by its SKU and name, and answers NOT_FOUND for one ERP does not keep', async () => {
        const adapter = erpInventoryStockAdapter(reader());
        expect(await adapter.listItems({ take: 10 })).toEqual({
            ok: true, value: { items: [{ externalItemId: 'i-1', itemLabel: 'SKU-1 · Стол', unitCode: 'бр.' }], nextCursor: null },
        });
        expect(await adapter.readItem('i-9')).toEqual({ ok: false, failure: 'NOT_FOUND' });
        expect(await adapter.readItem('not an id')).toEqual({ ok: false, failure: 'NOT_FOUND' });
    });

    it('carries when each figure is from, and says what it does not know', async () => {
        const figures: ModuleStockAnswer[] = [{
            itemId: 'i-1', unitCode: 'бр.', answeredAt: AT, whole: false,
            figures: [
                { warehouseCode: 'SOF', onHand: '10', reserved: '4', asOf: AT, promised: true },
                { warehouseCode: 'VAR', onHand: '3', reserved: '0', asOf: FROZEN_AT, promised: false },
            ],
        }];
        const adapter = erpInventoryStockAdapter(reader({ readFigures: async () => ({ held: true, value: figures }) }));
        const answer = await adapter.readAvailability(['i-1', 'i-9', 'i-1']);
        expect(answer).toMatchObject({
            ok: true,
            value: [
                {
                    externalItemId: 'i-1', incomplete: true,
                    balances: [
                        { warehouseCode: 'SOF', onHand: '10', reserved: '4', sourceTime: AT, notPromised: false },
                        { warehouseCode: 'VAR', onHand: '3', reserved: '0', sourceTime: FROZEN_AT, notPromised: true },
                    ],
                },
                { externalItemId: 'i-9', incomplete: true, balances: [] },
            ],
        });
    });

    it('tells the journal in CRM’s terms, an undone dispatch as a return under its own number', async () => {
        const page = { movements: [movement(41), movement(44, { direction: 'IN', undoes: 41 }), movement(45, { documentRef: null })], readTo: 45, more: true };
        const asked: unknown[] = [];
        const adapter = erpInventoryStockAdapter(reader({ listOrderMovements: async (input) => { asked.push(input); return { held: true, value: page }; } }));
        const answer = await adapter.listMovements('40', 3);
        expect(asked).toEqual([{ after: 40, take: 3, orderPattern: CRM_ORDER_REFERENCE_PATTERN }]);
        expect(answer).toMatchObject({ ok: true, value: { nextCursor: '45', more: true } });
        if (!answer.ok) return;
        expect(answer.value.movements).toMatchObject([
            { sourceId: 'erp-mv:41', kind: 'DELIVERY', deliveryReference: 'WB-17 #41' },
            { sourceId: 'erp-mv:44', kind: 'RETURN', deliveryReference: 'WB-17 #44' },
            { sourceId: 'erp-mv:45', kind: 'DELIVERY', deliveryReference: null },
        ]);
        // What the adapter tells is what CRM's own strict reader takes.
        expect(answer.value.movements.map((m) => readStockMovement(m).ok)).toEqual([true, true, true]);
    });

    it('reads from the journal’s start again when its cursor is not the journal’s, and refuses one that is no cursor', async () => {
        const gone = erpInventoryStockAdapter(reader({ listOrderMovements: async () => ({ held: true, value: null }) }));
        expect(await gone.listMovements('900', 10)).toEqual({ ok: false, failure: 'CURSOR_EXPIRED' });
        for (const cursor of ['syn-stock.4', '-1', '04', '']) {
            expect(await erpInventoryStockAdapter(reader()).listMovements(cursor, 10)).toEqual({ ok: false, failure: 'UNEXPECTED_SHAPE' });
        }
    });

    it('tells a movement of more lots than CRM keeps lines per item, with nothing lost', async () => {
        const lots = Array.from({ length: 150 }, (_, i) => ({ itemId: i % 2 ? 'i-1' : 'i-2', unitCode: 'pcs', quantity: '0.1', lotCode: `L-${i}` }));
        const adapter = erpInventoryStockAdapter(reader({
            listOrderMovements: async () => ({ held: true, value: { movements: [movement(1, { lines: lots })], readTo: 1, more: false } }),
        }));
        const answer = await adapter.listMovements(null, 10);
        expect(answer.ok && answer.value.movements[0].lines).toMatchObject([
            { externalItemId: 'i-2', quantity: '7.5', lotCode: null },
            { externalItemId: 'i-1', quantity: '7.5', lotCode: null },
        ]);
    });

    it('keeps a delivery reference to one line CRM can store', () => {
        const long = erpDeliveryReference(`WB\n${'9'.repeat(200)}`, 2147483647)!;
        expect(long.length).toBeLessThanOrEqual(100);
        expect(long).toMatch(/^WB 9+ #2147483647$/);
        expect(erpDeliveryReference('  ', 1)).toBeNull();
    });

    it('asks ERP for the references CRM reads as an order, and for no other', () => {
        // The POSIX pattern in JavaScript's spelling: the same characters mean the same here.
        const asked = new RegExp(CRM_ORDER_REFERENCE_PATTERN, 'i');
        for (const reference of ['SO-0001', 'so-12', ' SO-7 ', 'SO-1234567890', 'Web 1001', 'PSO-1', 'SO-1/2', '']) {
            expect(asked.test(reference)).toBe(orderNumberOfReference(reference) !== null);
        }
    });
});
