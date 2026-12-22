/**
 * Inflect Business P15 — the general ledger's pure rules.
 */
import {
    accountOpenOn,
    convertMinor,
    ERP_MAX_MINOR,
    isRateText,
    journalTotals,
    minorAsText,
    normaliseAccountCode,
    parseAmountMinor,
    sortDimensions,
    STATEMENT_LINE,
} from '@/lib/erp/ledger';

describe('ERP ledger rules', () => {
    it('reads account codes as the chart numbers them', () => {
        expect(normaliseAccountCode(' 411.ab ')).toBe('411.AB');
        expect(normaliseAccountCode('5')).toBeNull();
        expect(normaliseAccountCode('411.01.02.03')).toBeNull();
        expect(normaliseAccountCode('4X')).toBeNull();
        expect(normaliseAccountCode(411)).toBeNull();
    });

    it('maps to a balance sheet, income statement or off-balance line only', () => {
        expect(STATEMENT_LINE.test('BS.A.II.1')).toBe(true);
        expect(STATEMENT_LINE.test('PL.1')).toBe(true);
        expect(STATEMENT_LINE.test('BS')).toBe(false);
        expect(STATEMENT_LINE.test('CF.1')).toBe(false);
    });

    it('opens an account for lines between its first and last day, inclusive', () => {
        const a = { effectiveFrom: '2026-01-01', effectiveTo: '2026-03-31' };
        expect(accountOpenOn(a, '2025-12-31')).toBe(false);
        expect(accountOpenOn(a, '2026-01-01')).toBe(true);
        expect(accountOpenOn(a, '2026-03-31')).toBe(true);
        expect(accountOpenOn(a, '2026-04-01')).toBe(false);
        expect(accountOpenOn({ effectiveFrom: '2026-01-01', effectiveTo: null }, '2099-01-01')).toBe(true);
    });

    it('keeps required dimensions unique and in order', () => {
        expect(sortDimensions(['PROJECT', 'COST_CENTER', 'PROJECT'])).toEqual(['COST_CENTER', 'PROJECT']);
    });
});

describe('journal amounts (P15.2a)', () => {
    it('reads amounts as decimal text without rounding them', () => {
        expect(parseAmountMinor('0.01')).toBe(1);
        expect(parseAmountMinor('1600')).toBe(160000);
        expect(parseAmountMinor('120.5')).toBe(12050);
        expect(parseAmountMinor('20000000.00')).toBe(ERP_MAX_MINOR);
        for (const bad of ['0', '0.00', '-1', '1.005', '1e3', '01.00', ' 1', '20000000.01', '', 1 as unknown as string]) {
            expect(parseAmountMinor(bad)).toBeNull();
        }
    });

    it('writes minor units back with two decimals and a sign', () => {
        expect(minorAsText(0)).toBe('0.00');
        expect(minorAsText(160000)).toBe('1600.00');
        expect(minorAsText(-5)).toBe('-0.05');
        expect(minorAsText(BigInt('300000000000'))).toBe('3000000000.00');
    });

    it('converts at a rate, rounding half away from zero once', () => {
        expect(isRateText('1.95583')).toBe(true);
        expect(isRateText('0')).toBe(false);
        expect(isRateText('0.0000000001')).toBe(false);
        expect(convertMinor(10000, '0.92345')).toBe(9235);
        expect(convertMinor(195583, '0.511292')).toBe(100000);
        expect(convertMinor(1, '0.5')).toBe(1);
        expect(convertMinor(1, '0.49')).toBe(0);
    });

    it('balances debits against credits, and an empty journal is not balanced', () => {
        expect(journalTotals([{ debitMinor: 100000, creditMinor: 0 }, { debitMinor: 60000, creditMinor: 0 }, { debitMinor: 0, creditMinor: 160000 }]))
            .toEqual({ debitMinor: 160000, creditMinor: 160000, balanced: true });
        expect(journalTotals([{ debitMinor: 100, creditMinor: 0 }, { debitMinor: 0, creditMinor: 99 }]).balanced).toBe(false);
        expect(journalTotals([]).balanced).toBe(false);
    });
});
