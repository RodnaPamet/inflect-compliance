/**
 * Inflect Business P25.1c — reorder rules, pure: when an item is running low,
 * and how much of it to buy, exact in both units and never below the rule or
 * the supplier's minimum.
 */
import { quantityOf, toBaseQuantity } from '@/lib/erp/quantity';
import { reorderNeeded, reorderProposalLabel, reorderQuantityFor, type ReorderPurchaseUnit } from '@/lib/erp/reorder';

const unit = (over: Partial<ReorderPurchaseUnit> = {}): ReorderPurchaseUnit => ({
    ratio: { numerator: 1, denominator: 1 }, unitDecimals: 0, baseDecimals: 0, minQuantity: '1', ...over,
});
const box = (over: Partial<ReorderPurchaseUnit> = {}) => unit({ ratio: { numerator: 12, denominator: 1 }, ...over });

describe('running low', () => {
    const rule = { reorderPoint: '10', reorderQuantity: '30' };
    test.each([
        ['0', '0', true],
        ['10', '0', true],
        ['10.000001', '0', false],
        ['4', '6', true],
        ['4', '6.5', false],
        ['0', '11', false],
    ])('%s free and %s on order: %s', (available, inbound, needed) => {
        expect(reorderNeeded(rule, { available, inbound })).toBe(needed);
    });

    test('a point of zero asks only when nothing is there or on its way', () => {
        const zero = { reorderPoint: '0', reorderQuantity: '1' };
        expect(reorderNeeded(zero, { available: '0', inbound: '0' })).toBe(true);
        expect(reorderNeeded(zero, { available: '0.000001', inbound: '0' })).toBe(false);
    });
});

describe('how much to buy', () => {
    test.each<[string, string, ReorderPurchaseUnit, string, string]>([
        ['the rule’s quantity in the item’s own unit', '30', unit(), '30', '30'],
        ['rounded up to whole boxes', '30', box(), '3', '36'],
        ['exactly three boxes stays three', '36', box(), '3', '36'],
        ['one piece over is a fourth', '37', box(), '4', '48'],
        ['the supplier’s minimum when it is more', '30', box({ minQuantity: '10' }), '10', '120'],
        ['half boxes where the unit has them', '30', box({ unitDecimals: 1 }), '2.5', '30'],
        ['a tenth of a box is not whole pieces, so it is not ordered', '31', box({ unitDecimals: 1 }), '3', '36'],
        ['a minimum between two orderable quantities is rounded up', '1', box({ unitDecimals: 1, minQuantity: '0.7' }), '1', '12'],
        ['kilograms of a litre item, exact in both', '1', unit({ ratio: { numerator: 4, denominator: 5 }, unitDecimals: 2, baseDecimals: 3 }), '1.25', '1'],
        ['a third of a base unit only in threes', '1', unit({ ratio: { numerator: 1, denominator: 3 }, minQuantity: '4' }), '6', '2'],
        ['the finest quantities', '0.000001', unit({ unitDecimals: 6, baseDecimals: 6, minQuantity: '0.000001' }), '0.000001', '0.000001'],
    ])('%s', (_what, ruleQuantity, purchaseUnit, orderQuantity, baseQuantity) => {
        expect(reorderQuantityFor(ruleQuantity, purchaseUnit)).toEqual({ orderQuantity, baseQuantity });
    });

    test('what is ordered always converts exactly, and is the least that satisfies both', () => {
        for (const [n, d] of [[1, 1], [12, 1], [5, 2], [1, 7], [250, 3], [1000, 9]]) {
            for (const [unitDecimals, baseDecimals] of [[0, 0], [2, 0], [0, 3], [3, 1]]) {
                const ratio = { numerator: n, denominator: d };
                const found = reorderQuantityFor('17', { ratio, unitDecimals, baseDecimals, minQuantity: '2' });
                const order = quantityOf(found?.orderQuantity ?? '');
                expect(toBaseQuantity(order, ratio, baseDecimals)).toMatchObject({ ok: true, text: found?.baseQuantity });
                expect(order).toBeGreaterThanOrEqual(quantityOf('2'));
                expect(quantityOf(found?.baseQuantity ?? '')).toBeGreaterThanOrEqual(quantityOf('17'));
                // Every smaller orderable quantity breaks the rule, the minimum or exactness.
                const step = BigInt(10) ** BigInt(6 - unitDecimals);
                for (let less = order - step; less > BigInt(0) && less > order - step * BigInt(400); less -= step) {
                    const base = toBaseQuantity(less, ratio, baseDecimals);
                    expect(base.ok && base.micro >= quantityOf('17') && less >= quantityOf('2')).toBe(false);
                }
            }
        }
    });

    test('a quantity the database cannot keep is no suggestion', () => {
        expect(reorderQuantityFor('99999999999999', unit({ ratio: { numerator: 1, denominator: 1_000_000 } }))).toBeNull();
        expect(reorderQuantityFor('99999999999999', box())).toBeNull();
    });
});

test('a proposal is shown by its number', () => {
    expect(reorderProposalLabel(7)).toBe('RP-0007');
    expect(reorderProposalLabel(12345)).toBe('RP-12345');
});
