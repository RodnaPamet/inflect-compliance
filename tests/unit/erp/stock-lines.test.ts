/**
 * What a stock request asks for, before anything is written (Inflect Business
 * P25.2a): how goods are counted, and who may decide prepared stock lines.
 */
import {
    allocatedLines, arrivingUnits, enteredQuantity, openReservationQuantity, type StockItem,
} from '@/app-layer/usecases/erp/stock-lines';
import {
    assertStockDecider, plannedLinesOf, stockDecisionReplayed,
} from '@/app-layer/usecases/erp/stock-decisions';
import { parseQuantity, quantityOf } from '@/lib/erp/quantity';
import { makeRequestContext } from '../../helpers/make-context';

jest.mock('@/app-layer/usecases/erp/policy', () => ({
    ...jest.requireActual('@/app-layer/usecases/erp/policy'),
    recordErpDenial: jest.fn().mockResolvedValue(undefined),
}));
import { recordErpDenial } from '@/app-layer/usecases/erp/policy';

function item(over: Partial<StockItem> = {}): StockItem {
    return {
        id: 'item-1', sku: 'SKU-1', active: true, tracking: 'NONE', expiryTracked: false, baseUnitId: 'pcs', unitCode: 'pcs', decimals: 0,
        units: new Map([
            ['pcs', { unitCode: 'pcs', decimals: 0, ratio: { numerator: 1, denominator: 1 } }],
            ['box', { unitCode: 'box', decimals: 1, ratio: { numerator: 12, denominator: 1 } }],
        ]),
        ...over,
    };
}
const items = (i: StockItem) => new Map([[i.id, i]]);
const micro = (text: string) => {
    const parsed = parseQuantity(text, { decimals: 6 });
    if (!parsed.ok) throw new Error(text);
    return parsed.micro;
};
const reasonOf = (act: () => unknown): Record<string, unknown> => {
    try {
        act();
    } catch (error) {
        return (error as { details?: Record<string, unknown> }).details ?? {};
    }
    throw new Error('nothing was refused');
};
const line = { itemId: 'item-1', binId: 'bin-1' };

describe('a quantity as entered', () => {
    it('is kept in base units and as it was written', () => {
        expect(enteredQuantity(item(), '2.5', 'box')).toEqual({ base: micro('30'), text: '2.5', unitCode: 'box' });
    });

    it('is refused where it does not come out in whole base units, or in a unit the item does not have', () => {
        expect(reasonOf(() => enteredQuantity(item(), '0.1', 'box')).field).toBe('quantity');
        expect(reasonOf(() => enteredQuantity(item(), '1', 'pallet')).reason).toBe('ERP_ITEM_UNIT_UNKNOWN');
    });
});

describe('what arrives', () => {
    it('is one entry per serial number, each one unit, and no number twice', () => {
        const serial = items(item({ tracking: 'SERIAL' }));
        const units = arrivingUnits(serial, [{ ...line, serialCodes: ['A1', 'A2'] }]);
        expect(units.map((u) => [u.serialCode, u.quantity.base])).toEqual([['A1', micro('1')], ['A2', micro('1')]]);
        expect(reasonOf(() => arrivingUnits(serial, [{ ...line, serialCodes: ['A1'] }, { ...line, serialCodes: ['A1'] }])).field).toBe('serialCodes');
        expect(reasonOf(() => arrivingUnits(serial, [{ ...line, quantity: '3', serialCodes: ['A1'] }])).field).toBe('quantity');
    });

    it('names a lot, and its expiry exactly where the item tracks one', () => {
        const dated = items(item({ tracking: 'LOT', expiryTracked: true }));
        const undated = items(item({ tracking: 'LOT' }));
        expect(reasonOf(() => arrivingUnits(dated, [{ ...line, quantity: '1' }])).field).toBe('lotCode');
        expect(reasonOf(() => arrivingUnits(dated, [{ ...line, quantity: '1', lotCode: 'L1' }])).field).toBe('expiryDay');
        expect(reasonOf(() => arrivingUnits(undated, [{ ...line, quantity: '1', lotCode: 'L1', expiryDay: '2027-01-31' }])).field).toBe('expiryDay');
        expect(reasonOf(() => arrivingUnits(items(item()), [{ ...line, quantity: '1', lotCode: 'L1' }])).field).toBe('lotCode');
        expect(arrivingUnits(dated, [{ ...line, quantity: '1', lotCode: 'L1', expiryDay: '2027-01-31' }])).toHaveLength(1);
    });
});

it('stock set aside moves only what is reserved, stock leaving only what is on hand', () => {
    const part = {
        itemId: 'item-1', binId: 'bin-1', lotId: null, serialId: null, sourceLineId: null,
        quantity: { base: micro('4'), text: '4', unitCode: 'pcs' },
    };
    const zero = BigInt(0);
    expect(allocatedLines([part], 'RESERVED')[0]).toMatchObject({ onHandDelta: zero, reservedDelta: micro('4') });
    expect(allocatedLines([part], 'OUT')[0]).toMatchObject({ onHandDelta: -micro('4'), reservedDelta: zero });
});

it('a reservation holds what was neither taken nor released', () => {
    type Row = Parameters<typeof openReservationQuantity>[0];
    const row = { quantity: '10', consumed: '3', released: '2.5' } as unknown as Row;
    expect(openReservationQuantity(row)).toBe(quantityOf('4.5' as unknown as Row['quantity']));
});

describe('deciding prepared lines', () => {
    const ctx = makeRequestContext('ADMIN', { userId: 'user-1' });
    const row = { id: 'row-1', preparedByUserId: 'user-1' };

    it('approving takes somebody else; the preparer may withdraw their own', async () => {
        await expect(assertStockDecider(ctx, 'ErpStockCorrection', row, 'APPROVE')).rejects.toMatchObject({ details: { reason: 'ERP_STOCK_SECOND_PERSON' } });
        expect(recordErpDenial).toHaveBeenCalledTimes(1);
        await expect(assertStockDecider(ctx, 'ErpStockCorrection', row, 'REJECT')).resolves.toBeUndefined();
        await expect(assertStockDecider(ctx, 'ErpStockCorrection', { ...row, preparedByUserId: 'user-2' }, 'APPROVE')).resolves.toBeUndefined();
    });

    it('answers the same decision again, and refuses other content or another decision', () => {
        const decided = { status: 'APPROVED', decidedByUserId: 'user-1', contentHash: 'h1' };
        expect(stockDecisionReplayed(ctx, { status: 'PREPARED', decidedByUserId: null, contentHash: 'h1' }, { decision: 'APPROVE', contentHash: 'h1' })).toBe(false);
        expect(stockDecisionReplayed(ctx, decided, { decision: 'APPROVE', contentHash: 'h1' })).toBe(true);
        expect(reasonOf(() => stockDecisionReplayed(ctx, decided, { decision: 'APPROVE', contentHash: 'h2' })).reason).toBe('ERP_STOCK_CONTENT_DIFFERS');
        expect(reasonOf(() => stockDecisionReplayed(ctx, decided, { decision: 'REJECT', contentHash: 'h1' })).reason).toBe('ERP_STOCK_ALREADY_DECIDED');
        expect(reasonOf(() => stockDecisionReplayed(ctx, { ...decided, decidedByUserId: 'user-2' }, { decision: 'APPROVE', contentHash: 'h1' })).reason)
            .toBe('ERP_STOCK_ALREADY_DECIDED');
    });

    it('stored lines that are not lines are refused, not read as none', () => {
        expect(() => plannedLinesOf([{ itemId: 'item-1' }])).toThrow();
        expect(plannedLinesOf([])).toEqual([]);
    });
});
