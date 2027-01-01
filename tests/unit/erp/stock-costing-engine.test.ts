/**
 * What stock is worth, as arithmetic: average and FIFO, the spreading of an
 * order's price over its deliveries, late costs, undoing, and the day a change
 * may be booked on (P26.1).
 */
import {
    applyChange, changeMethod, emptyPool, firstDayThatCovers, issue, presentWorth, proportion, receive, revalue, shareByWeight, shareStillHeld, slice, undo,
    type CostPool, type NewLayer,
} from '@/lib/erp/costing/engine';

const u = (units: number) => BigInt(Math.round(units * 1_000_000));
const goods = (id: string, units: number, valueMinor: number, line: string | null = null): NewLayer => ({
    id, purchaseOrderLineId: line, acquiredDay: '2026-07-01', quantity: u(units), valueMinor,
});
const FRESH = { id: 'fresh', acquiredDay: '2026-07-09' };

function pool(method: CostPool['method'], ...arrivals: NewLayer[]): CostPool {
    return arrivals.reduce((p, g) => applyChange(p, receive(p, [g])), emptyPool(method));
}
const worth = (p: CostPool) => [p.quantity, p.valueMinor];

describe('rounding', () => {
    it('rounds half away from zero and keeps large amounts exact', () => {
        expect(proportion(5, BigInt(1), BigInt(2))).toBe(3);
        expect(proportion(-5, BigInt(1), BigInt(2))).toBe(-3);
        expect(proportion(2_000_000_000, u(999_999), u(1_000_000))).toBe(1_999_998_000);
        expect(() => proportion(1, BigInt(1), BigInt(0))).toThrow();
    });

    it('spreads an order over its deliveries without losing a cent', () => {
        const parts = [0, 1, 2].map((n) => slice(1_000, u(n), u(n + 1), u(3)));
        expect(parts).toEqual([333, 334, 333]);
        expect(slice(1_000, u(3), u(0), u(3))).toBe(-1_000);
    });

    it('shares a cost by weight, largest remainders first', () => {
        expect(shareByWeight(100, [BigInt(1), BigInt(1), BigInt(1)])).toEqual([34, 33, 33]);
        expect(shareByWeight(-100, [BigInt(1), BigInt(2)])).toEqual([-33, -67]);
        expect(shareByWeight(7, [BigInt(0), BigInt(5)])).toEqual([0, 7]);
        expect(() => shareByWeight(7, [BigInt(0)])).toThrow();
        expect(() => shareByWeight(7, [BigInt(2), BigInt(-1)])).toThrow();
    });
});

describe('the release gate', () => {
    it.each(['WEIGHTED_AVERAGE', 'FIFO'] as const)('ten at 60.00, four sent: 240.00 of cost, six worth 360.00 (%s)', (method) => {
        const before = pool(method, goods('a', 10, 60_000));
        const out = issue(before, u(4));
        expect(out.valueDeltaMinor).toBe(-24_000);
        expect(worth(applyChange(before, out))).toEqual([u(6), 36_000]);
    });
});

describe('average and FIFO', () => {
    const arrivals = [goods('a', 10, 50_000), goods('b', 10, 70_000)];

    it('value the same movements differently, and both end at nothing', () => {
        const average = pool('WEIGHTED_AVERAGE', ...arrivals);
        const fifo = pool('FIFO', ...arrivals);
        expect(issue(average, u(15)).valueDeltaMinor).toBe(-90_000);
        const taken = issue(fifo, u(15));
        expect(taken.valueDeltaMinor).toBe(-85_000);
        expect(taken.moves).toEqual([
            { layerId: 'a', quantityDelta: -u(10), valueDeltaMinor: -50_000 },
            { layerId: 'b', quantityDelta: -u(5), valueDeltaMinor: -35_000 },
        ]);
        for (const start of [average, fifo]) {
            const left = applyChange(start, issue(start, u(15)));
            expect(worth(applyChange(left, issue(left, u(5))))).toEqual([u(0), 0]);
        }
    });

    it('sends a supplier its own goods back first', () => {
        const fifo = pool('FIFO', goods('a', 10, 50_000, 'line-1'), goods('b', 10, 70_000, 'line-2'));
        expect(issue(fifo, u(2), { purchaseOrderLineId: 'line-2' }).moves).toEqual([{ layerId: 'b', quantityDelta: -u(2), valueDeltaMinor: -14_000 }]);
    });

    it('refuses more than there is', () => {
        for (const method of ['WEIGHTED_AVERAGE', 'FIFO'] as const) {
            expect(() => issue(pool(method, goods('a', 1, 100)), u(2))).toThrow();
        }
        expect(() => receive(emptyPool('FIFO'), [])).toThrow();
    });

    it('releases a write-down with the goods it was made on', () => {
        const start = pool('WEIGHTED_AVERAGE', goods('a', 10, 60_000));
        const lowered: CostPool = { ...start, valueMinor: 50_000, writtenDownMinor: 10_000 };
        const out = issue(lowered, u(4));
        expect([out.valueDeltaMinor, out.writtenDownDelta]).toEqual([-20_000, -4_000]);
        expect(applyChange(lowered, issue(lowered, u(10))).writtenDownMinor).toBe(0);
    });

    it('values found goods at the present average, and nothing where there is none', () => {
        expect(presentWorth(pool('FIFO', ...arrivals), u(1))).toBe(6_000);
        expect(presentWorth(emptyPool('FIFO'), u(1))).toBeNull();
    });
});

describe('a change of value with no goods moving', () => {
    it('goes on the layers of its order line, then never takes one below nothing', () => {
        const fifo = pool('FIFO', goods('a', 10, 50_000, 'line-1'), goods('b', 10, 100, 'line-2'));
        expect(revalue(fifo, 600, { purchaseOrderLineId: 'line-2' }).moves).toEqual([{ layerId: 'b', quantityDelta: u(0), valueDeltaMinor: 600 }]);
        const fall = revalue(fifo, -5_010, { purchaseOrderLineId: 'line-2' });
        expect(fall.moves.map((m) => m.valueDeltaMinor)).toEqual([-5_000, -10]);
        expect(applyChange(fifo, fall).valueMinor).toBe(45_090);
        expect(revalue(fifo, 0).moves).toEqual([]);
        expect(() => revalue(fifo, -50_101)).toThrow();
        expect(revalue(pool('WEIGHTED_AVERAGE', goods('a', 1, 100)), -40).valueDeltaMinor).toBe(-40);
    });

    it('splits a late freight between what is here, what moved on and what was sold', () => {
        expect(shareStillHeld(1_000, u(10), u(6), [])).toEqual({ hereMinor: 600, elsewhereMinor: [], soldMinor: 400 });
        expect(shareStillHeld(1_000, u(10), u(3), [u(2)])).toEqual({ hereMinor: 300, elsewhereMinor: [200], soldMinor: 500 });
        // More is here than was received: the whole cost belongs to what is here.
        expect(shareStillHeld(1_000, u(10), u(25), [u(9)])).toEqual({ hereMinor: 1_000, elsewhereMinor: [0], soldMinor: 0 });
        // None of what was received stayed: the receipt was undone, so none of it is here.
        expect(shareStillHeld(-5_000, u(0), u(1), [u(2)])).toEqual({ hereMinor: 0, elsewhereMinor: [0], soldMinor: -5_000 });
    });
});

describe('undoing', () => {
    it.each(['WEIGHTED_AVERAGE', 'FIFO'] as const)('puts goods back at what they left at (%s)', (method) => {
        const start = pool(method, goods('a', 10, 50_000), goods('b', 10, 70_000));
        const out = issue(start, u(15));
        const later = applyChange(start, out);
        const { change, shortMinor } = undo(later, out, FRESH);
        expect(shortMinor).toBe(0);
        expect(worth(applyChange(later, change))).toEqual([u(20), 120_000]);
    });

    it('gives goods a layer of their own when they left before there were layers', () => {
        const start = pool('WEIGHTED_AVERAGE', goods('a', 10, 50_000));
        const out = issue(start, u(4));
        const left = applyChange(start, out);
        const fifo = { ...applyChange({ ...left, method: 'FIFO' as const, quantity: u(0), valueMinor: 0 }, receive({ ...left, method: 'FIFO' }, [goods('one', 6, 30_000)])) };
        const { change } = undo(fifo, out, FRESH);
        expect(change.created).toEqual([{ id: 'fresh', layerNo: 2, purchaseOrderLineId: null, acquiredDay: '2026-07-09' }]);
        expect(worth(applyChange(fifo, change))).toEqual([u(10), 50_000]);
    });

    it('takes an arrival back at its own value, and says what the pool could not give', () => {
        const first = goods('a', 10, 60_000);
        const average = pool('WEIGHTED_AVERAGE', first, goods('b', 1, 100));
        const done = receive(emptyPool('WEIGHTED_AVERAGE'), [first]);
        expect(undo(average, done, FRESH)).toMatchObject({ change: { valueDeltaMinor: -60_000 }, shortMinor: 0 });
        // Nine of the eleven were sold; ten can no longer be taken.
        expect(() => undo(applyChange(average, issue(average, u(9))), done, FRESH)).toThrow();
        // Exactly ten are left, at the average: everything goes, and the rest is a cost.
        const ten = applyChange(average, issue(average, u(1)));
        const emptied = undo(ten, done, FRESH);
        expect(emptied.change.valueDeltaMinor).toBe(-ten.valueMinor);
        expect(emptied.shortMinor).toBe(60_000 - ten.valueMinor);

        const fifo = pool('FIFO', first, goods('b', 5, 10_000));
        const sold = applyChange(fifo, issue(fifo, u(3)));
        const arrival = receive(emptyPool('FIFO'), [first]);
        const back = undo(sold, arrival, FRESH);
        expect(back.change.moves.map((m) => [m.layerId, m.valueDeltaMinor])).toEqual([['a', -42_000], ['b', -6_000]]);
        expect(back.shortMinor).toBe(12_000);
    });
});

describe('a change of costing', () => {
    it('keeps quantity and value, and makes or empties layers', () => {
        const average = pool('WEIGHTED_AVERAGE', goods('a', 10, 50_000));
        const layer = { id: 'whole', acquiredDay: '2026-08-01' };
        const toFifo = changeMethod(average, 'FIFO', layer);
        expect([toFifo.quantityDelta, toFifo.valueDeltaMinor]).toEqual([u(0), 0]);
        const fifo = applyChange({ ...average, method: 'FIFO' }, toFifo);
        expect(fifo.layers).toEqual([{ ...layer, layerNo: 1, purchaseOrderLineId: null, quantity: u(10), valueMinor: 50_000 }]);
        const back = applyChange(fifo, changeMethod(fifo, 'WEIGHTED_AVERAGE', layer));
        expect(back.layers[0]).toMatchObject({ quantity: u(0), valueMinor: 0 });
        expect(changeMethod(average, 'WEIGHTED_AVERAGE', layer).moves).toEqual([]);
        expect(changeMethod(emptyPool('WEIGHTED_AVERAGE'), 'FIFO', layer).created).toEqual([]);
    });

    it('refuses a change that is not of the pool', () => {
        const fifo = pool('FIFO', goods('a', 1, 100));
        const nothing = { quantityDelta: u(0), valueDeltaMinor: 0, writtenDownDelta: 0, created: [], moves: [] };
        expect(() => applyChange(fifo, { ...nothing, moves: [{ layerId: 'x', quantityDelta: u(1), valueDeltaMinor: 1 }] })).toThrow();
        expect(() => applyChange(fifo, { ...nothing, moves: [{ layerId: 'a', quantityDelta: -u(2), valueDeltaMinor: 0 }] })).toThrow();
        expect(() => applyChange(fifo, { ...nothing, created: [{ id: 'z', layerNo: 9, purchaseOrderLineId: null, acquiredDay: '2026-07-01' }] })).toThrow();
        expect(() => applyChange(fifo, { ...nothing, valueDeltaMinor: -101 })).toThrow();
    });
});

describe('the day a change is booked', () => {
    const tail = [
        { day: '2026-07-05', quantityDelta: u(10), valueDeltaMinor: 60_000 },
        { day: '2026-07-20', quantityDelta: -u(4), valueDeltaMinor: -24_000 },
    ];
    const now = { quantity: u(6), valueMinor: 36_000 };

    it('waits for the day that had the goods', () => {
        const out = { quantityDelta: -u(2), valueDeltaMinor: -12_000 };
        expect(firstDayThatCovers(now, tail, '2026-07-02', out)).toBe('2026-07-05');
        expect(firstDayThatCovers(now, tail, '2026-07-10', out)).toBe('2026-07-10');
        expect(firstDayThatCovers(now, tail, '2026-08-01', out)).toBe('2026-08-01');
        expect(firstDayThatCovers(now, tail, '2026-07-02', { quantityDelta: u(1), valueDeltaMinor: 5 })).toBe('2026-07-02');
        expect(firstDayThatCovers(now, tail, '2026-07-02', { quantityDelta: -u(7), valueDeltaMinor: 0 })).toBeNull();
    });
});
