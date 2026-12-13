/**
 * CRM money (Inflect Business P04): decimal text in, integer minor units out,
 * and back. No case may round, and no total may pass through a float.
 */
import {
    CRM_AMOUNT_MINOR_MAX,
    formatMinorAsDecimal,
    minorUnitDigits,
    normaliseCurrency,
    parseAmountToMinor,
} from '@/lib/crm/money';

describe('normaliseCurrency', () => {
    it('upper-cases a three-letter code and refuses anything else', () => {
        expect(normaliseCurrency(' eur ')).toBe('EUR');
        expect(normaliseCurrency('BGN')).toBe('BGN');
        expect(normaliseCurrency('EURO')).toBeNull();
        expect(normaliseCurrency('E1R')).toBeNull();
        expect(normaliseCurrency('')).toBeNull();
        expect(normaliseCurrency(null)).toBeNull();
    });
});

describe('minorUnitDigits', () => {
    it('knows the currencies whose minor unit is not a hundredth', () => {
        expect(minorUnitDigits('EUR')).toBe(2);
        expect(minorUnitDigits('JPY')).toBe(0);
        expect(minorUnitDigits('KWD')).toBe(3);
    });
});

describe('parseAmountToMinor', () => {
    it('reads whole and decimal euro amounts exactly', () => {
        expect(parseAmountToMinor('1250', 'EUR')).toEqual({ ok: true, minor: 125000 });
        expect(parseAmountToMinor('1250.5', 'EUR')).toEqual({ ok: true, minor: 125050 });
        expect(parseAmountToMinor('1250.50', 'EUR')).toEqual({ ok: true, minor: 125050 });
        expect(parseAmountToMinor('0.10', 'EUR')).toEqual({ ok: true, minor: 10 });
        expect(parseAmountToMinor('0', 'EUR')).toEqual({ ok: true, minor: 0 });
        expect(parseAmountToMinor(' 700.50 ', 'EUR')).toEqual({ ok: true, minor: 70050 });
    });

    it('does not round a value a float would (0.1 + 0.2)', () => {
        const a = parseAmountToMinor('0.1', 'EUR');
        const b = parseAmountToMinor('0.2', 'EUR');
        expect(a.ok && b.ok && a.minor + b.minor).toBe(30);
    });

    it('refuses more decimals than the currency has, never rounding', () => {
        expect(parseAmountToMinor('1.001', 'EUR')).toEqual({ ok: false, reason: 'PRECISION' });
        expect(parseAmountToMinor('10.5', 'JPY')).toEqual({ ok: false, reason: 'PRECISION' });
        expect(parseAmountToMinor('1.0001', 'KWD')).toEqual({ ok: false, reason: 'PRECISION' });
        expect(parseAmountToMinor('1.234', 'KWD')).toEqual({ ok: true, minor: 1234 });
        expect(parseAmountToMinor('1500', 'JPY')).toEqual({ ok: true, minor: 1500 });
    });

    it('refuses signs, exponents, separators and empty text', () => {
        for (const text of ['-5', '+5', '1e3', '1,250', '1 250', '.5', '5.', '', 'abc', '0x10']) {
            expect(parseAmountToMinor(text, 'EUR')).toEqual({ ok: false, reason: 'FORMAT' });
        }
    });

    it('refuses a value over the column cap, and keeps the cap exact', () => {
        expect(parseAmountToMinor('20000000.00', 'EUR')).toEqual({ ok: true, minor: CRM_AMOUNT_MINOR_MAX });
        expect(parseAmountToMinor('20000000.01', 'EUR')).toEqual({ ok: false, reason: 'RANGE' });
        expect(parseAmountToMinor('9999999999999.99', 'EUR')).toEqual({ ok: false, reason: 'RANGE' });
        expect(parseAmountToMinor('2000000001', 'JPY')).toEqual({ ok: false, reason: 'RANGE' });
    });

    it('ignores leading zeros', () => {
        expect(parseAmountToMinor('000012.30', 'EUR')).toEqual({ ok: true, minor: 1230 });
    });
});

describe('formatMinorAsDecimal', () => {
    it('writes minor units in major units with the currency\'s decimals', () => {
        expect(formatMinorAsDecimal(125000, 'EUR')).toBe('1250.00');
        expect(formatMinorAsDecimal(5, 'EUR')).toBe('0.05');
        expect(formatMinorAsDecimal(0, 'EUR')).toBe('0.00');
        expect(formatMinorAsDecimal(1500, 'JPY')).toBe('1500');
        expect(formatMinorAsDecimal(1234, 'KWD')).toBe('1.234');
        expect(formatMinorAsDecimal(-70050, 'EUR')).toBe('-700.50');
    });

    it('writes a total past 2^53 exactly', () => {
        const total = BigInt(CRM_AMOUNT_MINOR_MAX) * BigInt(10_000_000) + BigInt(1);
        expect(formatMinorAsDecimal(total, 'EUR')).toBe('200000000000000.01');
    });

    it('round-trips every parse', () => {
        for (const [text, currency] of [['1250.00', 'EUR'], ['0.07', 'EUR'], ['42', 'JPY'], ['3.141', 'KWD']] as const) {
            const parsed = parseAmountToMinor(text, currency);
            expect(parsed.ok && formatMinorAsDecimal(parsed.minor, currency)).toBe(text);
        }
    });
});
