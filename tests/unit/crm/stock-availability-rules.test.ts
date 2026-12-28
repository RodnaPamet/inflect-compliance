/**
 * One order line's availability from what the stock system answered
 * (Inflect Business P10.2, P25.3c): the pure rule. A line with no usable
 * answer carries no figure, an old or partial answer keeps its figures and
 * never says there is enough, and units that differ are never converted.
 */
import type { StockItemAvailability, StockResult } from '@/lib/crm/stock/contract';
import { CRM_STOCK_FRESH_MS, isFreshStockFigure, lineAvailability } from '@/lib/crm/stock/availability';

const NOW = new Date('2026-12-25T08:00:00Z');
const at = (msAgo: number): Date => new Date(NOW.getTime() - msAgo);
const LINE = { position: 1, unitLabel: 'pcs', quantity: '5' };
const LINK = { externalItemId: 'i-1', providerUnitCode: 'PCS', unitLabel: 'pcs' };
type Balance = StockItemAvailability['balances'][number];
const balance = (over: Partial<Balance> = {}): Balance => ({
    warehouseCode: 'MAIN', lotCode: null, unitCode: 'PCS', onHand: '8', reserved: '2', sourceTime: at(60_000), ...over,
});
const answer = (balances: Balance[], over: Partial<StockItemAvailability> = {}): StockResult<StockItemAvailability> => ({
    ok: true, value: { externalItemId: 'i-1', answeredAt: at(0), balances, ...over },
});
const read = (a: StockResult<StockItemAvailability> | null) => lineAvailability(LINE, LINK, a, NOW);

describe('a line with no figure', () => {
    const none = { onHand: null, reserved: null, available: null, sufficient: null, sourceTime: null, warehouses: [] };

    it('says it is not linked, or that the units differ', () => {
        expect(lineAvailability(LINE, null, null, NOW)).toMatchObject({ ...none, state: 'NOT_LINKED', externalItemId: null, unitCode: null, failure: null });
        expect(lineAvailability({ ...LINE, unitLabel: 'box' }, LINK, answer([balance()]), NOW)).toMatchObject({ ...none, state: 'UNIT_MISMATCH' });
        expect(read(answer([balance(), balance({ unitCode: 'BOX' })]))).toMatchObject({ ...none, state: 'UNIT_MISMATCH', externalItemId: 'i-1' });
    });

    it('keeps the reason a read failed, and never shows zero for it', () => {
        expect(read({ ok: false, failure: 'TIMEOUT' })).toMatchObject({ ...none, state: 'UNAVAILABLE', failure: 'TIMEOUT' });
        expect(read(null)).toMatchObject({ ...none, state: 'UNAVAILABLE', failure: 'UNEXPECTED_SHAPE' });
        expect(read(answer([], { incomplete: true }))).toMatchObject({ ...none, state: 'UNAVAILABLE', failure: 'UNAVAILABLE' });
        expect(read(answer([balance({ onHand: 'many' })]))).toMatchObject({ ...none, state: 'UNAVAILABLE', failure: 'UNEXPECTED_SHAPE' });
        expect(read(answer([balance({ reserved: 'some' })]))).toMatchObject({ ...none, state: 'UNAVAILABLE', failure: 'UNEXPECTED_SHAPE' });
    });
});

describe('a line with figures', () => {
    it('adds the warehouses up, names them in order, and says whether there is enough', () => {
        const got = read(answer([
            balance({ warehouseCode: 'WEST', onHand: '1', reserved: '0' }),
            balance({ lotCode: 'L2', onHand: '2', reserved: '0', sourceTime: at(120_000) }),
            balance({ lotCode: 'L1', onHand: '3', reserved: '1' }),
            balance({ lotCode: null, onHand: '0', reserved: '0' }),
        ]));
        expect(got).toMatchObject({ state: 'FRESH', onHand: '6', reserved: '1', available: '5', sufficient: true, sourceTime: at(120_000), failure: null });
        expect(got.warehouses.map((w) => `${w.warehouseCode}/${w.lotCode ?? ''}`)).toEqual(['MAIN/', 'MAIN/L1', 'MAIN/L2', 'WEST/']);
        expect(read(answer([balance({ onHand: '6', reserved: '2' })])).sufficient).toBe(false);
    });

    it('reads no balance at all as a fresh zero', () => {
        expect(read(answer([]))).toMatchObject({ state: 'FRESH', onHand: '0', available: '0', sufficient: false, sourceTime: at(0) });
    });

    it.each([
        ['one figure is too old', answer([balance(), balance({ warehouseCode: 'WEST', sourceTime: at(CRM_STOCK_FRESH_MS + 1) })])],
        ['a warehouse is being counted', answer([balance({ notPromised: true })])],
        ['a warehouse did not answer', answer([balance()], { incomplete: true })],
        ['the empty answer is old', answer([], { answeredAt: at(CRM_STOCK_FRESH_MS + 1) })],
    ])('promises nothing when %s', (_why, a) => {
        const got = read(a);
        expect(got).toMatchObject({ state: 'STALE', sufficient: null });
        expect(got.onHand).not.toBeNull();
    });

    it('says nothing of enough for an ordered quantity that does not read', () => {
        expect(lineAvailability({ ...LINE, quantity: '?' }, LINK, answer([balance()]), NOW)).toMatchObject({ state: 'FRESH', sufficient: null });
    });

    it('takes a clock a little ahead, never one far ahead', () => {
        expect(isFreshStockFigure(at(-60_000), NOW)).toBe(true);
        expect(isFreshStockFigure(at(-3_600_000), NOW)).toBe(false);
    });
});
