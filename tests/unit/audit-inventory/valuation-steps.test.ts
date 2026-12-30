/**
 * How one figure of a valuation was worked out, step by step (Infleqt Audit 7c). That the
 * steps end where the calculation does is held on random data in
 * `tests/integration/audit-inventory-valuation.test.ts`; here it is what they say.
 */
import { purchaseSteps, sellingSteps, type WorkingStep } from '@/lib/audit-inventory/valuation-steps';

const said = (steps: WorkingStep[] | null) => steps?.map(({ kind, by, result, rounded, currency }) => [kind, by && `${by.sign} ${by.number}`, `${rounded ? '≈ ' : ''}${result} ${currency}`]);
const nothing = { sellingCost: '0', completionCost: '0', vatRate: null };
const row = { quantity: '100', value: '1200', priceInFile: '13.2', laterPriceInFile: null, quantitySold: null, realisable: '1045' };
const inEuro = { file: 'EUR', list: 'EUR' };

it('from a price list: less VAT, the discount and the costs, times the quantity', () => {
    const steps = sellingSteps({ ...row, realisable: '940.5' }, { from: 'PRICE_LIST', sellingCost: '3', completionCost: '2', vatRate: '20', discount: '10', later: { used: true } }, inEuro);
    expect(said(steps)).toEqual([
        ['IN_FILE', null, '13.2 EUR'],
        ['WITHOUT_VAT', '÷ 1.2', '11 EUR'],
        ['LESS_DISCOUNT', '× 0.9', '9.9 EUR'],
        ['LESS_COSTS', '× 0.95', '9.405 EUR'],
        ['TIMES_QUANTITY', '× 100', '940.5 EUR'],
        ['DIFFERENCE', null, '259.5 EUR'],
    ]);
    expect(steps!.at(-1)!.of).toEqual(['1200', '940.5']);
    expect(steps![3]!.of).toEqual(['3', '2']);
});

it('says nothing about what was not taken off', () => {
    expect(said(sellingSteps(row, { from: 'PRICE_LIST', ...nothing, vatRate: '0', discount: '0', later: { used: false } }, inEuro))!.map(([kind]) => kind)).toEqual(['IN_FILE', 'TIMES_QUANTITY', 'DIFFERENCE']);
});

it('from sales: what so many pieces came to, for one, carried on with all its digits', () => {
    const steps = sellingSteps({ ...row, priceInFile: '10', quantitySold: '3' }, { from: 'SALES', ...nothing }, inEuro);
    expect(said(steps)).toEqual([['FOR_ONE', null, '≈ 3.333333 EUR'], ['TIMES_QUANTITY', '× 100', '≈ 333.333333 EUR'], ['DIFFERENCE', null, '866.666667 EUR']]);
    expect(steps![0]!.of).toEqual(['10', '3']);
});

it('between lev and euro at the fixed rate, either way', () => {
    const plain = { from: 'PRICE_LIST' as const, ...nothing, discount: '0', later: { used: false } };
    expect(said(sellingSteps({ ...row, priceInFile: '11.5' }, plain, { file: 'EUR', list: 'BGN' }))!.slice(0, 3)).toEqual([['IN_FILE', null, '11.5 EUR'], ['IN_CURRENCY', '× 1.95583', '22.492045 BGN'], ['TIMES_QUANTITY', '× 100', '2249.2045 BGN']]);
    expect(said(sellingSteps({ ...row, priceInFile: '22.492045' }, plain, { file: 'BGN', list: 'EUR' }))![1]).toEqual(['IN_CURRENCY', '÷ 1.95583', '11.5 EUR']);
    expect(sellingSteps(row, plain, { file: 'USD', list: 'EUR' })).toBeNull();
});

it('a later lower price is worked with only when it was chosen', () => {
    const later = (used: boolean) => said(sellingSteps({ ...row, laterPriceInFile: '9' }, { from: 'PRICE_LIST', ...nothing, discount: '0', later: { used } }, inEuro))![0];
    expect([later(true), later(false)]).toEqual([['IN_FILE_LATER', null, '9 EUR'], ['IN_FILE', null, '13.2 EUR']]);
});

it('the last purchase, for one piece or for several', () => {
    const bought = { quantity: '100', value: '1200', costInFile: '13.68', costPieces: '1' };
    expect(said(purchaseSteps(bought, '20', inEuro))).toEqual([['IN_FILE', null, '13.68 EUR'], ['WITHOUT_VAT', '÷ 1.2', '11.4 EUR'], ['TIMES_QUANTITY', '× 100', '1140 EUR'], ['DIFFERENCE', null, '60 EUR']]);
    expect(said(purchaseSteps({ ...bought, costInFile: '10', costPieces: '3' }, null, inEuro))![0]).toEqual(['FOR_ONE', null, '≈ 3.333333 EUR']);
});

it('what was not worked out has no steps', () => {
    const plain = { from: 'PRICE_LIST' as const, ...nothing, discount: '0', later: { used: false } };
    for (const missing of [{ quantity: null }, { value: null }, { priceInFile: null }, { realisable: null }]) expect(sellingSteps({ ...row, ...missing }, plain, inEuro)).toBeNull();
    expect(purchaseSteps({ quantity: '1', value: '1', costInFile: null, costPieces: null }, null, inEuro)).toBeNull();
});
