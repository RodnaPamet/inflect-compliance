/**
 * What the stock screens share (Inflect Business P25.2c): the path a view
 * reads, how a typed quantity becomes the API's text, what a form line still
 * needs before it is sent, and which refusals the screens word themselves.
 */
import {
    blankStockLine, deviceInstant, inventoryPath, inventoryQueryOf, inventoryViewOf, isReversibleMovement, stockLineBody, stockRefusalKey,
    STOCK_REFUSALS, typedQuantity, type StockFormItem, type StockFormLine, type StockTracking,
} from '@/lib/erp/inventory-ui';
import en from '../../../messages/en.json';
import bg from '../../../messages/bg.json';

const reader = (values: Record<string, string>) => (key: string) => values[key] ?? null;

describe('the view and its filters, out of the URL', () => {
    it('reads an unknown view as the stock list', () => {
        expect(inventoryViewOf('transfers')).toBe('transfers');
        expect(inventoryViewOf('prices')).toBe('stock');
        expect(inventoryViewOf(null)).toBe('stock');
    });

    it('keeps only the filters the view has and the values it knows', () => {
        const url = reader({ warehouse: 'w1', status: 'COMPLETED', kind: 'NOT_A_KIND', state: 'OPEN', q: ' bolt ' });
        expect(inventoryQueryOf('stock', url)).toEqual({ warehouse: 'w1', q: 'bolt' });
        expect(inventoryQueryOf('transfers', url)).toEqual({ warehouse: 'w1', status: 'COMPLETED' });
        expect(inventoryQueryOf('corrections', url)).toEqual({ warehouse: 'w1' });
        expect(inventoryQueryOf('exceptions', url)).toEqual({ warehouse: 'w1', state: 'OPEN' });
        expect(inventoryQueryOf('movements', url)).toEqual({ warehouse: 'w1' });
        expect(inventoryQueryOf('stock', reader({ warehouse: '../w1' }))).toEqual({});
    });

    it('names the API path the server page and the browser both read', () => {
        expect(inventoryPath('stock', { warehouse: 'w1', q: 'a b' })).toBe('/erp/inventory/stock?warehouseId=w1&q=a+b&limit=50');
        expect(inventoryPath('items', {}, 'c2')).toBe('/erp/inventory/items?cursor=c2&limit=50');
    });
});

describe('a typed quantity', () => {
    it.each([['2', '2'], [' 2.50 ', '2.5'], ['2,5', '2.5'], ['0,25', '0.25']])('reads %j as %s', (typed, text) => {
        expect(typedQuantity(typed)).toBe(text);
    });
    // "1,250" is a thousand to one reader and one and a quarter to another.
    it.each(['1,250', '1,2,5', '', '0', '-1', 'two', '1e3'])('refuses %j', (typed) => {
        expect(typedQuantity(typed)).toBeNull();
    });
    it('holds the unit to its decimals, and takes a zero only where one means something', () => {
        expect(typedQuantity('1.5', 0)).toBeNull();
        expect(typedQuantity('0', 0, true)).toBe('0');
    });
});

const item = (tracking: StockTracking, expiryTracked = false): StockFormItem => ({
    id: 'i1', sku: 'BOLT', itemLabel: 'Bolt', unit: { id: 'u1', unitCode: 'PCS', quantityDecimals: 0 }, stockRule: { tracking, expiryTracked },
});
const line = (over: Partial<StockFormLine>): StockFormLine => ({ ...blankStockLine('l1'), item: item('NONE'), binId: 'b1', quantity: '3', ...over });

describe('a form line as the API takes it', () => {
    it('says the first thing that is missing, in the order it is asked', () => {
        const missing = (l: StockFormLine, form: 'OPENING' | 'CORRECTION' = 'CORRECTION') => {
            const read = stockLineBody(l, form);
            return read.ok ? null : read.missing;
        };
        expect(missing(blankStockLine('l1'))).toBe('item');
        expect(missing(line({ binId: '' }))).toBe('bin');
        expect(missing(line({ quantity: '1.5' }))).toBe('quantity');
        expect(missing(line({ item: item('SERIAL') }))).toBe('serial');
        expect(missing(line({ item: item('LOT') }))).toBe('lot');
        expect(missing(line({ item: item('LOT', true), lotCode: 'L1', direction: 'IN' }))).toBe('expiry');
        expect(missing(line({ externalReserved: 'some' }), 'OPENING')).toBe('reserved');
    });

    it('asks no expiry day of a lot that leaves, and no quantity of a serial number', () => {
        expect(stockLineBody(line({ item: item('LOT', true), lotCode: ' L1 ' }), 'CORRECTION')).toEqual({
            ok: true, body: { itemId: 'i1', binId: 'b1', direction: 'OUT', quantity: '3', lotCode: 'L1' },
        });
        expect(stockLineBody(line({ item: item('SERIAL'), quantity: '9', serialCode: 'S1' }), 'CORRECTION')).toEqual({
            ok: true, body: { itemId: 'i1', binId: 'b1', direction: 'OUT', serialCode: 'S1' },
        });
    });

    it('gives an opening line no direction, and its reserved part only when there is one', () => {
        expect(stockLineBody(line({ externalReserved: '0' }), 'OPENING')).toEqual({ ok: true, body: { itemId: 'i1', binId: 'b1', quantity: '3' } });
        expect(stockLineBody(line({ externalReserved: '2' }), 'OPENING')).toEqual({ ok: true, body: { itemId: 'i1', binId: 'b1', quantity: '3', externalReserved: '2' } });
    });
});

it('offers a reversal only of a movement that has none and is none', () => {
    const received = { kind: 'RECEIPT', sourceKind: 'PURCHASE_ORDER', reversesMovementId: null, reversedByMovementId: null };
    const reversible = isReversibleMovement(received);
    expect(isReversibleMovement({ ...received, reversedByMovementId: 'm2' })).toBe(false);
    expect(isReversibleMovement({ ...received, reversesMovementId: 'm0' })).toBe(false);
    expect(isReversibleMovement({ ...received, kind: 'OPENING' })).toBe(false);
    expect(reversible).toBe(true);
});

it('reads a day and a time on the device’s clock, and refuses half of one', () => {
    expect(deviceInstant('2026-12-22', '09:30')).toBe(new Date('2026-12-22T09:30:00').toISOString());
    expect(deviceInstant('2026-12-22', '')).toBeNull();
    expect(deviceInstant('2026-13-40', '09:30')).toBeNull();
});

it('words every refusal it claims to word, in both languages', () => {
    for (const reason of STOCK_REFUSALS) {
        expect(stockRefusalKey(reason)).toBe(`erp.stockRefusal.${reason}`);
        for (const messages of [en, bg]) expect((messages.modules.erp.stockRefusal as Record<string, string>)[reason]).toMatch(/\.$/);
    }
    expect(stockRefusalKey('SOMETHING_ELSE')).toBeNull();
    expect(stockRefusalKey(null)).toBeNull();
});
