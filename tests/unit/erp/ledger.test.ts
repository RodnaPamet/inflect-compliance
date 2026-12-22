/**
 * Inflect Business P15 — the general ledger's pure rules.
 */
import { accountOpenOn, normaliseAccountCode, sortDimensions, STATEMENT_LINE } from '@/lib/erp/ledger';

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
