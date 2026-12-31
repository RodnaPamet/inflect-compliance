/** What a valuation says in sentences, on its page and in its Excel file alike (Infleqt Audit 7c). */
import { createTranslator } from 'next-intl';
import en from '../../../messages/en.json';
import bg from '../../../messages/bg.json';
import { warningSaid, warningsToSay } from '@/lib/audit-datasets/warning-words';
import { carriedSaid, foundSaid, roundingSaid, salesDaysSaid, sizeSaid, valuationSaid, type ValuationTexts } from '@/lib/audit-inventory/valuation-words';

const catalogue = { en, bg } as const;
type Say = (key: string, values?: Record<string, string | number>) => string;
const texts = (locale: 'en' | 'bg', namespace: string) =>
    createTranslator({ locale, messages: catalogue[locale] as Record<string, unknown>, namespace, onError: (err) => { throw err; } }) as unknown as Say;
const wordsOf = (locale: 'en' | 'bg' = 'en'): ValuationTexts => {
    const money = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return { t: texts(locale, 'auditInventoryValuation'), number: (n) => new Intl.NumberFormat(locale).format(n), decimal: (n) => n, cents: (n) => `${money.format(Number(n))} EUR` };
};
const side = (items: number, value: string) => ({ items, value });
const NONE = { items: 0, amount: '0' };
const NOTHING = { ABOVE_SELLING_PRICE: NONE, ABOVE_LAST_PURCHASE: NONE, DOES_NOT_MULTIPLY: NONE };
const all = { items: 4, value: '1000' };

it('never says that nothing was found of what was not looked at', () => {
    const say = (tested: Parameters<typeof foundSaid>[1]) => foundSaid('ABOVE_SELLING_PRICE', tested, NONE, wordsOf());
    expect(say({ all, selling: null, purchases: null, ownRows: null })).toBe('Not compared with a selling price.');
    expect(say({ all, selling: side(0, '0'), purchases: null, ownRows: null })).toBe('Nothing could be tested against a selling price.');
    expect(say({ all, selling: side(1, '5'), purchases: null, ownRows: null })).toMatch(/^1 item was tested, and it is not/);
    expect(say({ all, selling: side(3, '5'), purchases: null, ownRows: null })).toMatch(/^3 items were tested, and none/);
});

it('says beside each comparison how much could be looked at', () => {
    const tested = { all, selling: side(2, '600'), purchases: side(1, '400'), ownRows: 4 };
    const found = { ABOVE_SELLING_PRICE: { items: 1, amount: '-155' }, ABOVE_LAST_PURCHASE: NONE, DOES_NOT_MULTIPLY: { items: 2, amount: '7.5' } };
    expect(valuationSaid(tested, found, { items: 2, value: '400', unknown: 1 }, wordsOf())).toEqual([
        'Carried above what it can be sold for: 1 item, 155.00 EUR.',
        expect.stringMatching(/^1 item was compared, and it is not/),
        'Quantity by unit cost is not the amount: 2 items, 7.50 EUR.',
        'Tested against a selling price: 2 of 4 items, 600.00 EUR of 1,000.00 EUR.',
        'Not tested: 2 items, at least 400.00 EUR.',
    ]);
    // The list's own arithmetic is said when something is off in it, or when there was nothing else.
    expect(valuationSaid(tested, NOTHING, { items: 0, value: '0', unknown: 0 }, wordsOf()).join()).not.toMatch(/arithmetic|rows were tested/);
    expect(valuationSaid({ all, selling: null, purchases: null, ownRows: 4 }, NOTHING, { items: 0, value: '0', unknown: 0 }, wordsOf()).join()).toMatch(/4 rows were tested, and no item/);
});

it.each(['en', 'bg'] as const)('never says 0.00 for something, nor for what is not known (%s)', (locale) => {
    const words = wordsOf(locale);
    expect(sizeSaid('-0.004999', words)).toBe(words.t('lessThan', { amount: words.cents('0.01') }));
    expect([sizeSaid('0.005', words), sizeSaid('0', words), sizeSaid('-12.5', words)]).toEqual(['0.005', '0', '12.5'].map(words.cents));
    expect(carriedSaid({ value: '0', unknown: 2 }, words)).toBe(words.t('value.unknown'));
    expect(carriedSaid({ value: '5', unknown: 1 }, words)).toBe(words.t('value.atLeast', { value: words.cents('5') }));
    expect(carriedSaid({ value: '5', unknown: 0 }, words)).toBe(words.cents('5'));
});

it('says how much is only rounding, of each number that has some', () => {
    const figures = (decimals: number, amountDecimals: number, own: number | null) =>
        ({ purchases: { decimals, amountDecimals }, arithmetic: own === null ? null : { decimals: own } }) as unknown as Parameters<typeof roundingSaid>[0];
    expect(roundingSaid(figures(2, 6, 0), wordsOf()).map((one) => /up to ([\d.]+)|Up to ([\d.]+)|, ([\d.]+) for each/.exec(one)?.slice(1).find(Boolean))).toEqual(['0.005', '0.5']);
    expect(roundingSaid(figures(6, 6, null), wordsOf())).toEqual([]);
});

it('tells sales that show these goods sold from sales that show only a price', () => {
    const from = (firstDay: string, lastDay: string) => salesDaysSaid({ from: 'SALES', firstDay, lastDay } as Parameters<typeof salesDaysSaid>[0], '2025-12-31');
    expect([from('2026-01-01', '2026-02-01'), from('2025-12-31', '2026-02-01'), from('2025-10-01', '2025-12-31'), salesDaysSaid(null, '2025-12-31')]).toEqual(['AFTER', 'SOME_BEFORE', 'BEFORE', null]);
});

it('says everything an import noticed, but what stands in figures already', () => {
    const t = texts('en', 'auditDatasets');
    const said = warningsToSay({ warnings: ['AMOUNTS_WORKED_OUT', 'VALUES_ROUNDED', 'ZERO_COLUMN:amount'], roundedCells: { amount: 2, quantity: 3 } });
    expect(said).toEqual(['VALUES_ROUNDED:5', 'ZERO_COLUMN:amount']);
    expect(warningSaid(said[0]!, { t, field: (name) => name })).toMatch(/\b5\b/);
    expect(warningSaid(said[1]!, { t, field: (name) => `<${name}>` })).toContain('<amount>');
    // One that a newer program wrote is still said to be there.
    expect(warningSaid('SOMETHING_NEW:4', { t, field: (name) => name })).toBe(t('warning.OTHER'));
    expect(warningSaid('toString', { t, field: (name) => name })).toBe(t('warning.OTHER'));
});
