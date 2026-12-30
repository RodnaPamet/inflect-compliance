/** What is typed into the form of a valuation, and beside which answer a refusal is said (Infleqt Audit 7c). */
import { answersOf, readDays, readPercent, readSmallest } from '@/lib/audit-inventory/valuation-form';

it('reads a percent as a person writes it, and refuses what the server refuses', () => {
    expect(['5', '7,5', '20 %', ' 0 ', '99.99', '0,25'].map(readPercent)).toEqual(['5', '7.5', '20', '0', '99.99', '0.25']);
    for (const typed of ['', '100', '-1', '7.555', 'five', '1e1', '%']) expect([typed, readPercent(typed)]).toEqual([typed, null]);
});

it('reads the smallest difference and the days', () => {
    expect(['10', '0', '1 000,50'].map(readSmallest)).toEqual(['10', '0', '1000.5']);
    for (const typed of ['', '-1', '1.555', 'ten']) expect([typed, readSmallest(typed)]).toEqual([typed, null]);
    expect([readDays('60', 366), readDays(' 366 ', 366), readDays('367', 366), readDays('0', 366), readDays('1.5', 366), readDays('', 366)]).toEqual([60, 366, null, null, null, null]);
});

it('says a refusal beside the answer it is about', () => {
    expect(answersOf({ reason: 'CURRENCIES_DIFFER', side: 'SELLING' })).toEqual(['sellingData']);
    expect(answersOf({ reason: 'DATASET_NOT_COMPLETE', side: 'PURCHASES' })).toEqual(['purchaseData']);
    expect(answersOf({ reason: 'STOCK_VALUE_MISSING', side: 'LIST' })).toEqual(['list']);
    expect(answersOf({ reason: 'NO_ITEM_IN_COMMON', sides: ['SELLING', 'PURCHASES'] })).toEqual(['sellingData', 'purchaseData']);
    expect(answersOf({ reason: 'VAT_RATE_NEEDED', side: 'PURCHASES' })).toEqual(['purchaseVat']);
    expect(answersOf({ reason: 'VAT_RATE_NOT_NEEDED', side: 'SELLING' })).toEqual(['sellingVat']);
    expect(answersOf({ reason: 'SALES_DAYS_NOT_COVERED' })).toEqual(['days']);
    // About nothing the form asks.
    for (const reason of ['RUNS_MAX', 'AUDIT_CLOSED', 'CALCULATION_TOO_LONG', 'SOMETHING_NEW']) expect(answersOf({ reason })).toEqual([]);
});
