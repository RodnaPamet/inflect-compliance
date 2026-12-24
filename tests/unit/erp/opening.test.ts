import { openingMismatches, parseSignedMinor } from '@/lib/erp/ledger';

describe('opening reconciliation (P15.1b)', () => {
    it('reads signed decimal text', () => {
        expect(parseSignedMinor('240.00')).toBe(24000);
        expect(parseSignedMinor('-90.5')).toBe(-9050);
        expect(parseSignedMinor('0')).toBe(0);
        expect(parseSignedMinor('1.005')).toBeNull();
        expect(parseSignedMinor(12)).toBeNull();
    });

    it('compares receivable and payable control lines with the declared balances, nothing else', () => {
        const lines = [
            { accountCode: '411', controlKind: 'RECEIVABLE', debitMinor: 24000, creditMinor: 0 },
            { accountCode: '401', controlKind: 'PAYABLE', debitMinor: 0, creditMinor: 9000 },
            { accountCode: '304', controlKind: 'INVENTORY', debitMinor: 60000, creditMinor: 0 },
            { accountCode: '101', controlKind: 'NONE', debitMinor: 0, creditMinor: 75000 },
        ];
        expect(openingMismatches(lines, { '411': 24000, '401': -9000 })).toEqual([]);
        expect(openingMismatches(lines, { '411': 24001, '401': -9000 })).toEqual([{ accountCode: '411', declared: '240.01', lines: '240.00' }]);
        expect(openingMismatches(lines, { '411': 24000 })).toEqual([{ accountCode: '401', declared: null, lines: '-90.00' }]);
        expect(openingMismatches(lines, { '411': 24000, '401': -9000, '412': 100 })).toEqual([{ accountCode: '412', declared: '1.00', lines: '0.00' }]);
    });
});
