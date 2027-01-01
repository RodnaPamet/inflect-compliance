/**
 * What supplier bills do to the stock accounts (Inflect Business P26.1): the
 * difference between what the bills say now and what was booked for them.
 */
import { planOrderLineBills, type BilledOrderLine, type BilledPart } from '@/lib/erp/costing/bills';
import { quantityOf } from '@/lib/erp/quantity';

const ZERO = BigInt(0);
/** Ten at 60.00, all received and valued since the warehouse was in the books. */
const order = (over: Partial<BilledOrderLine> = {}): BilledOrderLine => ({
    currency: 'EUR', netMinor: 60000, baseQuantity: quantityOf('10'), openingDay: '2026-03-01', receivedBefore: ZERO, receivedSince: quantityOf('10'), valuedQuantity: quantityOf('10'), valuedMinor: 60000,
    lastReceivedOn: '2026-03-05', varianceMinor: 0, ...over,
});
const part = (id: string, quantity: string, netMinor: number, over: Partial<BilledPart> = {}): BilledPart => ({
    matchLineId: id, quantity: quantityOf(quantity), netMinor, day: '2026-03-10', reversedOn: null, expenseAccount: '602', cleared: null, ...over,
});

describe('a bill for goods that have arrived', () => {
    it('clears what the bill says and puts the difference on the goods', () => {
        expect(planOrderLineBills(order(), [part('a', '10', 65000)])).toEqual({
            clear: [{ matchLineId: 'a', amountMinor: 65000, day: '2026-03-10', expenseAccount: '602' }], undo: [], variance: { matchLineId: 'a', amountMinor: 5000, day: '2026-03-10' }, waits: false,
        });
    });

    it('has nothing left to book once that is booked', () => {
        const plan = planOrderLineBills(order({ varianceMinor: 5000 }), [part('a', '10', 65000, { cleared: { entryId: 'e', amountMinor: 65000, undone: false } })]);
        expect(plan).toEqual({ clear: [], undo: [], variance: null, waits: false });
    });

    it('compares a part billed with that part of the order, and the rest with the rest', () => {
        const first = planOrderLineBills(order(), [part('a', '4', 24000)]);
        expect(first.variance).toBeNull();
        const second = planOrderLineBills(order(), [part('a', '4', 24000, { cleared: { entryId: 'e', amountMinor: 24000, undone: false } }), part('b', '6', 35000)]);
        expect([second.clear.map((x) => x.matchLineId), second.variance?.amountMinor]).toEqual([['b'], -1000]);
    });

    it('splits an amount that does not divide without losing a cent', () => {
        const thirds = order({ netMinor: 1000, baseQuantity: quantityOf('3'), receivedSince: quantityOf('3'), valuedQuantity: quantityOf('3'), valuedMinor: 1000 });
        const parts = [part('a', '1', 333), part('b', '1', 333), part('c', '1', 334)];
        expect(planOrderLineBills(thirds, parts).variance).toBeNull();
    });
});

describe('a bill that comes before its goods', () => {
    it('clears at once and leaves the difference until they are here', () => {
        const early = planOrderLineBills(order({ receivedSince: quantityOf('4'), valuedQuantity: quantityOf('4'), valuedMinor: 24000 }), [part('a', '10', 65000)]);
        expect([early.clear.length, early.variance, early.waits]).toEqual([1, null, true]);
    });

    it('waits too while what arrived has no value yet', () => {
        expect(planOrderLineBills(order({ valuedQuantity: ZERO, valuedMinor: 0 }), [part('a', '10', 65000)])).toMatchObject({ variance: null, waits: true });
    });

    it('dates the difference on the day the last goods came, when that is later', () => {
        expect(planOrderLineBills(order({ lastReceivedOn: '2026-03-20' }), [part('a', '10', 65000)]).variance?.day).toBe('2026-03-20');
    });
});

describe('a bill taken back', () => {
    it('puts back what it cleared and the price difference with it', () => {
        const plan = planOrderLineBills(order({ varianceMinor: 5000 }), [part('a', '10', 65000, { reversedOn: '2026-03-15', cleared: { entryId: 'e', amountMinor: 65000, undone: false } })]);
        expect(plan.undo).toEqual([{ matchLineId: 'a', entryId: 'e', amountMinor: 65000, day: '2026-03-15', expenseAccount: '602' }]);
        expect(plan.variance).toEqual({ matchLineId: 'a', amountMinor: -5000, day: '2026-03-15' });
    });

    it('leaves alone a bill reversed before it cleared anything, and one put back already', () => {
        expect(planOrderLineBills(order(), [part('a', '10', 65000, { reversedOn: '2026-03-15' })])).toEqual({ clear: [], undo: [], variance: null, waits: false });
        expect(planOrderLineBills(order(), [part('a', '10', 65000, { reversedOn: '2026-03-15', cleared: { entryId: 'e', amountMinor: 65000, undone: true } })]).undo).toEqual([]);
    });
});

describe('goods from before stock was valued here', () => {
    it('leaves a bill for them to the opening value', () => {
        const before = order({ receivedBefore: quantityOf('10'), receivedSince: ZERO, valuedQuantity: ZERO, valuedMinor: 0 });
        expect(planOrderLineBills(before, [part('a', '10', 65000, { day: '2026-02-10' })])).toEqual({ clear: [], undo: [], variance: null, waits: false });
    });

    it('clears only the part that came after', () => {
        const mixed = order({ receivedBefore: quantityOf('4'), receivedSince: quantityOf('6'), valuedQuantity: quantityOf('6'), valuedMinor: 36000 });
        const plan = planOrderLineBills(mixed, [part('a', '10', 60000, { day: '2026-02-10' })]);
        expect([plan.clear[0].amountMinor, plan.variance]).toEqual([36000, null]);
    });

    const opened = order({ receivedBefore: quantityOf('10'), receivedSince: ZERO, valuedQuantity: ZERO, valuedMinor: 0 });
    const settled = { clear: [], undo: [], variance: null, waits: false };

    it('gives the place of a bill reversed before then to the one that replaced it', () => {
        expect(planOrderLineBills(opened, [part('a', '10', 60000, { day: '2026-02-10', reversedOn: '2026-02-12' }), part('b', '10', 60000, { day: '2026-02-13' })])).toEqual(settled);
    });

    it('gives the place of a bill reversed since to the next one, whatever its day', () => {
        const wrong = part('a', '10', 60000, { day: '2026-02-10', reversedOn: '2026-03-12' });
        expect(planOrderLineBills(opened, [wrong])).toEqual(settled);
        expect(planOrderLineBills(opened, [wrong, part('b', '10', 65000, { day: '2026-03-13' })])).toEqual(settled);
        // Only as many units as were taken back: the rest is billed as usual.
        const mixed = order({ receivedBefore: quantityOf('4'), receivedSince: quantityOf('6'), valuedQuantity: quantityOf('6'), valuedMinor: 36000 });
        const plan = planOrderLineBills(mixed, [part('a', '4', 24000, { day: '2026-02-10', reversedOn: '2026-03-12' }), part('b', '10', 60000, { day: '2026-03-13' })]);
        expect([plan.clear.map((c) => [c.matchLineId, c.amountMinor]), plan.variance, plan.waits]).toEqual([[['b', 36000]], null, false]);
    });
});

describe('an order in another currency', () => {
    it('compares the bill with the cost the goods were given', () => {
        const usd = order({ currency: 'USD', netMinor: 70000, valuedMinor: 61000 });
        expect(planOrderLineBills(usd, [part('a', '10', 62000)]).variance?.amountMinor).toBe(1000);
    });
});
