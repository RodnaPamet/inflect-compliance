/**
 * P25.3b — how a supplier's bill is compared with its order and deliveries,
 * pure: the three questions, their tolerances, and what each is rounded to.
 */
import {
    billMatchDecisionAllowed, ERP_BILL_MATCH_STATES, planBillMatch, type BillMatchAsk, type BillMatchOrderLine, type BillMatchTolerances,
} from '@/lib/erp/bill-match';

const NONE: BillMatchTolerances = { quantityToleranceBp: 0, priceToleranceBp: 0, amountToleranceMinor: 0 };
const line = (over: Partial<BillMatchOrderLine> = {}): BillMatchOrderLine => ({
    id: 'l1', lineNo: 1, unitCode: 'PCS', quantityText: '10', unitPrice: '2.50', baseQuantity: '10', receivedQuantity: '10', returnedQuantity: '0',
    alreadyBilledQuantity: '0', ...over,
});
const ask = (quantity: string, netMinor: number, purchaseOrderLineId = 'l1'): BillMatchAsk => ({ purchaseOrderLineId, quantity, netMinor });

interface Told { bill?: number; asked?: BillMatchAsk[]; lines?: BillMatchOrderLine[]; within?: Partial<BillMatchTolerances>; disputed?: boolean }
function plan({ bill, asked = [ask('10', 2500)], lines = [line()], within = {}, disputed = false }: Told = {}) {
    const answer = planBillMatch({ netMinor: bill ?? asked.reduce((s, a) => s + a.netMinor, 0) }, asked, lines, { ...NONE, ...within }, disputed);
    if ('refusal' in answer) throw new Error(answer.refusal.code);
    return answer.match;
}
const said = (told: Told) => { const m = plan(told); return [m.state, ...m.flags]; };
const refused = (told: Told) => { try { plan(told); return null; } catch (e) { return (e as Error).message; } };

test('a bill for exactly what was ordered and came in matches', () => {
    expect(plan()).toEqual({
        state: 'MATCHED', flags: [], matchedNetMinor: 2500,
        lines: [{
            purchaseOrderLineId: 'l1', lineNo: 1, unitCode: 'PCS', billedQuantityText: '10', billedQuantity: '10', billedNetMinor: 2500, expectedNetMinor: 2500,
            orderedQuantity: '10', receivedQuantity: '10', alreadyBilledQuantity: '0', flags: [],
        }],
    });
    // Less than what came is still a match: the rest is billed later.
    expect(said({ asked: [ask('4', 1000)] })).toEqual(['MATCHED']);
});

describe('quantity', () => {
    test('is held against what was received and kept, never against what was ordered', () => {
        expect(said({ lines: [line({ receivedQuantity: '6' })] })).toEqual(['BLOCKED', 'QUANTITY']);
        expect(said({ lines: [line({ returnedQuantity: '1' })] })).toEqual(['BLOCKED', 'QUANTITY']);
        expect(said({ lines: [line({ receivedQuantity: '0' })], within: { quantityToleranceBp: 10_000 } })).toEqual(['BLOCKED', 'QUANTITY']);
    });

    test('counts what other bills already ask for, so one delivery is billed once', () => {
        expect(said({ asked: [ask('4', 1000)], lines: [line({ alreadyBilledQuantity: '6' })] })).toEqual(['MATCHED']);
        expect(said({ asked: [ask('4.000001', 1000)], lines: [line({ alreadyBilledQuantity: '6' })] })).toEqual(['BLOCKED', 'QUANTITY']);
    });

    test('is within the tolerance to its last step, rounded down', () => {
        const within = { quantityToleranceBp: 500 };
        expect(said({ asked: [ask('10.5', 2625)], within })).toEqual(['WITHIN_TOLERANCE']);
        expect(said({ asked: [ask('10.500001', 2625)], within })).toEqual(['BLOCKED', 'QUANTITY']);
        // 5% of 0.00001 is less than a step, so it gives nothing.
        expect(said({ asked: [ask('0.000011', 0)], lines: [line({ receivedQuantity: '0.00001' })], within })).toEqual(['BLOCKED', 'QUANTITY']);
    });

    test('is compared in the item’s own unit and never rounded into it', () => {
        const boxes = line({ unitCode: 'BOX', quantityText: '3', baseQuantity: '36', receivedQuantity: '24', unitPrice: '30' });
        expect(plan({ asked: [ask('2', 6000)], lines: [boxes] })).toMatchObject({ state: 'MATCHED', lines: [{ billedQuantity: '24', billedQuantityText: '2' }] });
        expect(said({ asked: [ask('3', 9000)], lines: [boxes] })).toEqual(['BLOCKED', 'QUANTITY']);
        const thirds = line({ quantityText: '3', baseQuantity: '1' });
        expect(refused({ asked: [ask('1', 250)], lines: [thirds] })).toBe('QUANTITY_TOO_FINE');
    });
});

describe('price and amount', () => {
    test('a price differs either way, and the tolerance is of what the quantity should cost', () => {
        expect(said({ asked: [ask('10', 2501)] })).toEqual(['BLOCKED', 'PRICE']);
        expect(said({ asked: [ask('10', 2499)] })).toEqual(['BLOCKED', 'PRICE']);
        const within = { priceToleranceBp: 200 };
        expect(said({ asked: [ask('10', 2550)], within })).toEqual(['WITHIN_TOLERANCE']);
        expect(said({ asked: [ask('10', 2551)], within })).toEqual(['BLOCKED', 'PRICE']);
        expect(said({ asked: [ask('10', 2450)], within })).toEqual(['WITHIN_TOLERANCE']);
        expect(said({ asked: [ask('10', 2449)], within })).toEqual(['BLOCKED', 'PRICE']);
        // What was agreed for nothing is billed for nothing.
        expect(said({ asked: [ask('10', 1)], lines: [line({ unitPrice: '0' })], within: { priceToleranceBp: 10_000 } })).toEqual(['BLOCKED', 'PRICE']);
    });

    test('what the bill asks for beside its lines is an amount of its own', () => {
        expect(said({ bill: 3000 })).toEqual(['BLOCKED', 'AMOUNT']);
        expect(said({ bill: 3000, within: { amountToleranceMinor: 500 } })).toEqual(['WITHIN_TOLERANCE']);
        expect(said({ bill: 3001, within: { amountToleranceMinor: 500 } })).toEqual(['BLOCKED', 'AMOUNT']);
        expect(said({ bill: 2000 })).toEqual(['BLOCKED', 'AMOUNT']);
    });

    test('one tolerance never covers for another', () => {
        const wide = { quantityToleranceBp: 10_000, priceToleranceBp: 10_000 };
        expect(said({ bill: 2501, within: wide })).toEqual(['BLOCKED', 'AMOUNT']);
        expect(said({ asked: [ask('11', 2751)], bill: 9999 })).toEqual(['BLOCKED', 'QUANTITY', 'PRICE', 'AMOUNT']);
    });
});

test('each line keeps its own flags, in the order’s order', () => {
    const lines = [line(), line({ id: 'l2', lineNo: 2, receivedQuantity: '1' })];
    const match = plan({ asked: [ask('10', 2500, 'l2'), ask('10', 2400)], lines });
    expect(match.flags).toEqual(['QUANTITY', 'PRICE']);
    expect(match.lines.map((l) => [l.lineNo, l.flags])).toEqual([[1, ['PRICE']], [2, ['QUANTITY']]]);
});

test('a dispute nobody has settled holds figures that agree', () => {
    expect(said({ disputed: true })).toEqual(['BLOCKED', 'PRIOR_DISPUTE']);
});

test('lines that cannot be compared are refused', () => {
    expect(refused({ asked: [] })).toBe('NO_LINES');
    expect(refused({ asked: [ask('1', 250, 'elsewhere')] })).toBe('LINE_UNKNOWN');
    expect(refused({ asked: [ask('1', 250), ask('1', 250)] })).toBe('LINE_REPEATED');
    for (const quantity of ['0', '-1', '1e3', '', '1.0000001']) expect(refused({ asked: [ask(quantity, 250)] })).toBe('QUANTITY_INVALID');
    for (const net of [-1, 1.5, 2_000_000_001]) expect(refused({ asked: [ask('1', net)] })).toBe('AMOUNT_INVALID');
});

test('only a held match is accepted; any other than a disputed one is disputed', () => {
    expect(ERP_BILL_MATCH_STATES.filter((s) => billMatchDecisionAllowed('ACCEPT', s))).toEqual(['BLOCKED', 'DISPUTED']);
    expect(ERP_BILL_MATCH_STATES.filter((s) => billMatchDecisionAllowed('DISPUTE', s))).toEqual(['MATCHED', 'WITHIN_TOLERANCE', 'BLOCKED', 'ACCEPTED']);
});
