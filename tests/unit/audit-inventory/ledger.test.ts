/** The stock list against the accounts: the pure rules (Infleqt Audit 7a). */
import { balanceOf, differenceOf, readBalance, sumOf, whyNotOneBalance } from '@/lib/audit-inventory/ledger';

const NBSP = '\u00a0';

describe('a balance as a person types it', () => {
    it.each([
        ['2512000', '2512000'],
        ['2 512 000,50', '2512000.5'],
        [`2${NBSP}512${NBSP}000,00`, '2512000'],
        ['2.512.000,00', '2512000'],
        ['2,512,000.00', '2512000'],
        ['-12,5', '-12.5'],
        // Money has no third decimal, so this is a thousand and not one.
        ['1,234', '1234'],
        ['1.234', '1234'],
        ['0', '0'],
    ])('%p is %p', (typed, value) => {
        expect(readBalance(typed)).toEqual({ ok: true, value });
    });
    it.each(['', 'abc', '1,2345', '12.345.6', '1e5', '2 512 000,00 EUR'])('%p is no amount', (typed) => {
        expect(readBalance(typed).ok).toBe(false);
    });
});

describe('the difference', () => {
    it('is the lists less the accounts, whole, with its sign', () => {
        expect(differenceOf(['1500000', '1000000'], '2512000')).toBe('-12000');
        expect(differenceOf(['100.000001'], '100')).toBe('0.000001');
        expect(differenceOf(['100'], '100.00')).toBe('0');
        expect(sumOf(['500', '-500'])).toBe('0');
    });
    it('is only of lists of one day and one currency that have a total', () => {
        const list = { day: '2025-12-31', currency: 'EUR', total: '1' };
        expect(whyNotOneBalance([list, { ...list, total: '0' }])).toBeNull();
        expect(whyNotOneBalance([list, { ...list, day: '2025-12-30' }])).toBe('LISTS_DIFFER');
        expect(whyNotOneBalance([list, { ...list, currency: 'BGN' }])).toBe('LISTS_DIFFER');
        expect(whyNotOneBalance([list, { ...list, total: null }])).toBe('STOCK_VALUE_MISSING');
        expect(whyNotOneBalance([{ ...list, currency: null }])).toBe('STOCK_VALUE_MISSING');
    });
    it('is by the newest record that names the list', () => {
        const [newest, older] = [{ n: 2, lists: [{ contentHash: 'b' }] }, { n: 1, lists: [{ contentHash: 'a' }, { contentHash: 'b' }] }];
        expect([balanceOf({ contentHash: 'b' }, [newest, older])?.n, balanceOf({ contentHash: 'a' }, [newest, older])?.n, balanceOf({ contentHash: 'c' }, [newest, older])]).toEqual([2, 1, null]);
        expect(balanceOf({ contentHash: null }, [newest, older])).toBeNull();
    });
});
