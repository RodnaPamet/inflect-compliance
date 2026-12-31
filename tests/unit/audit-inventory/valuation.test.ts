/** What a valuation is chosen with and said in (Infleqt Audit 7c). The calculation is held by `tests/integration/audit-inventory-valuation.test.ts`. */
import en from '../../../messages/en.json';
import bg from '../../../messages/bg.json';
import { RUN_SET_ASIDE_CODES, VALUATION_DECISION_CODES } from '@/lib/audit-inventory/runs';
import { LEV_FOR_ONE_EURO, PURCHASE_WHY_NOT, SELLING_WHY_NOT, VALUATION_OUTCOMES, VALUATION_SIGNS, VALUATION_WARNINGS, eachOf, percentOf, proposedDays, rateBetween } from '@/lib/audit-inventory/valuation';

it('compares the lev with the euro at the fixed rate, and no other two currencies', () => {
    expect(LEV_FOR_ONE_EURO).toBe('1.95583');
    expect(rateBetween('EUR', 'BGN')).toEqual({ up: '1.95583', down: '1' });
    expect(rateBetween('BGN', 'EUR')).toEqual({ up: '1', down: '1.95583' });
    expect(rateBetween('USD', 'USD')).toEqual({ up: '1', down: '1' });
    for (const [from, to] of [['USD', 'EUR'], ['BGN', 'USD'], ['GBP', 'USD']] as const) expect(rateBetween(from, to)).toBeNull();
});

it('proposes the sales after the list’s day, else the last 90 days there are', () => {
    expect(proposedDays('2025-12-31', { periodStart: '2025-01-01', periodEnd: '2026-02-15' })).toEqual({ firstDay: '2026-01-01', lastDay: '2026-02-15' });
    expect(proposedDays('2025-12-31', { periodStart: '2026-01-10', periodEnd: '2026-02-15' })).toEqual({ firstDay: '2026-01-10', lastDay: '2026-02-15' });
    expect(proposedDays('2025-12-31', { periodStart: '2025-01-01', periodEnd: '2025-12-31' })).toEqual({ firstDay: '2025-10-03', lastDay: '2025-12-31' });
    expect(proposedDays('2025-12-31', { periodStart: '2025-12-01', periodEnd: '2025-12-31' })).toEqual({ firstDay: '2025-12-01', lastDay: '2025-12-31' });
    expect(proposedDays('2025-12-31', { periodStart: null, periodEnd: '2025-12-31' })).toEqual({ firstDay: '2025-10-03', lastDay: '2025-12-31' });
});

it('says a part in whole percents, never 100 for less than all nor 0 for something', () => {
    expect([['1600', '2500'], ['999.999999', '1000'], ['0.000001', '1000'], ['0', '10'], ['10', '10'], ['5', '0'], ['5', '-1'], ['12.5', '100'], ['15', '10']].map(([part, whole]) => percentOf(part!, whole!))).toEqual([64, 99, 1, 0, 100, null, null, 13, 150]);
});

it('says an amount for one piece, half away from zero', () => {
    expect([['1200', '100'], ['10', '3'], ['20', '3'], ['-20', '3'], ['0.000001', '2'], ['-0.000001', '2'], ['999999999999999.999999', '3']].map(([amount, quantity]) => eachOf(amount!, quantity!))).toEqual(['12', '3.333333', '6.666667', '-6.666667', '0.000001', '-0.000001', '333333333333333.333333']);
    for (const [amount, quantity] of [[null, '1'], ['1', null], ['1', '0'], ['1', '-2']] as const) expect(eachOf(amount, quantity)).toBeNull();
});

it('has a word for everything it can say, in both languages', () => {
    for (const messages of [en, bg]) {
        const words = messages.auditInventoryValuation;
        expect(Object.keys(words.outcome).sort()).toEqual([...VALUATION_OUTCOMES].sort());
        expect(Object.keys(words.why).sort()).toEqual([...new Set([...SELLING_WHY_NOT, ...PURCHASE_WHY_NOT])].sort());
        expect(Object.keys(words.sign).sort()).toEqual([...VALUATION_SIGNS].sort());
        expect(Object.keys(words.warning).sort()).toEqual([...VALUATION_WARNINGS].sort());
        expect(Object.keys(words.decision).sort()).toEqual([...VALUATION_DECISION_CODES].sort());
        expect(Object.keys(words.aside.code).sort()).toEqual([...RUN_SET_ASIDE_CODES].sort());
    }
});
