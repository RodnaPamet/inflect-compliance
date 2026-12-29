/** The pure rules of ERP stock (Inflect Business P25.2a). */
import {
    allocateFefo, availableOf, balanceKeyOf, ERP_STOCK_KIND_SOURCES, ERP_STOCK_MOVEMENT_KINDS, inverseOf, isLotExpired, outgoingFirst,
    stockCodeOf, stockDayOf, stockLineSignsFit, stockLockKeys, sumAvailability, type FefoCandidate,
} from '@/lib/erp/stock';

const n = (value: number): bigint => BigInt(value);
const candidate = (over: Partial<FefoCandidate>): FefoCandidate => ({
    balanceKey: 'k', binCode: 'A1', binUse: 'STORAGE', lotCode: null, serialCode: null, expiryDay: null, onHand: n(10), reserved: n(0), ...over,
});

describe('what may leave', () => {
    it('is what is on hand, not held, not quarantined and not past its day', () => {
        expect(availableOf(candidate({ reserved: n(4) }), '2026-12-22')).toBe(n(6));
        expect(availableOf(candidate({ binUse: 'QUARANTINE' }), '2026-12-22')).toBe(n(0));
        expect(availableOf(candidate({ expiryDay: '2026-12-22' }), '2026-12-22')).toBe(n(10));
        expect(availableOf(candidate({ expiryDay: '2026-12-21' }), '2026-12-22')).toBe(n(0));
        expect(isLotExpired(null, '2026-12-22')).toBe(false);
    });

    it('adds up, each reason counted once', () => {
        const figures = sumAvailability([
            candidate({ reserved: n(3) }), candidate({ binUse: 'QUARANTINE', expiryDay: '2020-01-01', onHand: n(2) }), candidate({ expiryDay: '2020-01-01', onHand: n(5) }),
        ], '2026-12-22');
        expect(figures).toEqual({ onHand: n(17), reserved: n(3), quarantined: n(2), expired: n(5), available: n(7) });
        expect(figures.onHand - figures.reserved - figures.quarantined - figures.expired).toBe(figures.available);
    });

    it('is taken soonest expiry first, and says what is missing', () => {
        const lots = [
            candidate({ balanceKey: 'none' }), candidate({ balanceKey: 'late', expiryDay: '2027-06-01', lotCode: 'B' }),
            candidate({ balanceKey: 'gone', expiryDay: '2026-01-01', lotCode: 'X' }), candidate({ balanceKey: 'soon', expiryDay: '2027-01-01', lotCode: 'C', reserved: n(7) }),
        ];
        const some = allocateFefo(lots, n(12), '2026-12-22');
        expect(some.taken.map((t) => [t.candidate.balanceKey, Number(t.quantity)])).toEqual([['soon', 3], ['late', 9]]);
        expect(some.missing).toBe(n(0));
        expect(allocateFefo(lots, n(30), '2026-12-22').missing).toBe(n(7));
        expect(allocateFefo([], n(1), '2026-12-22')).toEqual({ taken: [], missing: n(1) });
    });

    it('is judged on the day it is in Sofia', () => {
        expect(stockDayOf(new Date('2026-12-21T22:30:00Z'))).toBe('2026-12-22');
        expect(stockDayOf(new Date('2026-07-01T20:59:00Z'))).toBe('2026-07-01');
    });
});

describe('what a line may carry', () => {
    const fits = (kind: (typeof ERP_STOCK_MOVEMENT_KINDS)[number], onHand: number, reserved: number) => stockLineSignsFit(kind, n(onHand), n(reserved));

    it('follows its kind, and no kind takes a line that moves nothing', () => {
        for (const kind of ERP_STOCK_MOVEMENT_KINDS) {
            expect(fits(kind, 0, 0)).toBe(false);
            expect(ERP_STOCK_KIND_SOURCES[kind].length).toBeGreaterThan(0);
        }
        expect([fits('RESERVATION', 0, 1), fits('RESERVATION', 1, 1), fits('RESERVATION', 0, -1)]).toEqual([true, false, false]);
        expect([fits('RELEASE', 0, -1), fits('RELEASE', -1, -1)]).toEqual([true, false]);
        expect([fits('RECEIPT', 1, 0), fits('RECEIPT', -1, 0), fits('RECEIPT', 1, 1)]).toEqual([true, false, false]);
        // A dispatch uses at most what leaves of what was held.
        expect([fits('DISPATCH', -2, 0), fits('DISPATCH', -2, -2), fits('DISPATCH', -1, -2), fits('DISPATCH', -1, 1)]).toEqual([true, true, false, false]);
        expect([fits('CORRECTION', -1, 0), fits('CORRECTION', 1, 0), fits('CORRECTION', 1, 1)]).toEqual([true, true, false]);
    });

    it('is undone by its inverse, what leaves first', () => {
        const lines = [{ id: 'out', onHandDelta: n(-3) }, { id: 'in', onHandDelta: n(3) }];
        expect(inverseOf(lines).map((l) => [l.reversesLineId, Number(l.onHandDelta)])).toEqual([['in', -3], ['out', 3]]);
        expect(outgoingFirst([lines[1], lines[0]]).map((l) => l.id)).toEqual(['out', 'in']);
    });
});

describe('names and keys', () => {
    it('keeps a lot or serial code one way', () => {
        expect(stockCodeOf('  lot-1/a ')).toBe('LOT-1/A');
        expect(stockCodeOf('Партида7')).toBe('ПАРТИДА7');
        for (const bad of ['', ' ', 'a b', 'x'.repeat(65), '<b>', '=1', 7, null]) expect(stockCodeOf(bad)).toBeNull();
    });

    it('a balance has one key, and lots and serials are told apart', () => {
        const place = { warehouseId: 'w', binId: 'b', itemId: 'i', lotId: null, serialId: null };
        expect(balanceKeyOf(place)).toBe('w:b:i:-:-');
        expect(balanceKeyOf({ ...place, lotId: 'x' })).not.toBe(balanceKeyOf({ ...place, serialId: 'x' }));
    });

    it('locks each item once, in one order whoever asks', () => {
        expect(stockLockKeys('t', ['b', 'a', 'b'])).toEqual(['erp-stock:t:a', 'erp-stock:t:b']);
        expect(stockLockKeys('t', ['a', 'b'])).toEqual(stockLockKeys('t', ['b', 'a']));
        expect(stockLockKeys('u', ['a'])).not.toEqual(stockLockKeys('t', ['a']));
    });
});
