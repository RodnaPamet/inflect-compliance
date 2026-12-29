/**
 * Inflect Business P25.1a — stock quantities: exact, canonical, never a float.
 */
import {
    addQuantities,
    BASE_RATIO,
    compareQuantities,
    formatQuantity,
    fromBaseQuantity,
    negateQuantity,
    parseQuantity,
    quantityFitsDecimals,
    quantityOf,
    QUANTITY_MAX,
    reduceRatio,
    toBaseQuantity,
    tryQuantity,
} from '@/lib/erp/quantity';

const text = (r: ReturnType<typeof parseQuantity>) => (r.ok ? r.text : r.failure);

describe('reading and writing', () => {
    it.each([
        ['1', '1'],
        ['001.500', '1.5'],
        ['0.000001', '0.000001'],
        [' 12.30 ', '12.3'],
        ['99999999999999.999999', '99999999999999.999999'],
    ])('reads %s as %s', (typed, canonical) => {
        expect(text(parseQuantity(typed))).toBe(canonical);
    });

    it.each(['', '1,5', '1.', '.5', '+1', '1e3', '1.0000001', '100000000000000', 'NaN', '- 1', '0x10', '١'])('refuses %p', (typed) => {
        expect(text(parseQuantity(typed, { allow: 'ANY' }))).toBe('INVALID');
    });

    it('refuses a number, so no float ever becomes a quantity', () => {
        expect(text(parseQuantity(1.5))).toBe('INVALID');
        expect(text(parseQuantity(null))).toBe('INVALID');
    });

    it('asks for the sign the caller allows', () => {
        expect(text(parseQuantity('0'))).toBe('NOT_POSITIVE');
        expect(text(parseQuantity('-1'))).toBe('NEGATIVE');
        expect(text(parseQuantity('0', { allow: 'NOT_NEGATIVE' }))).toBe('0');
        expect(text(parseQuantity('-1', { allow: 'NOT_NEGATIVE' }))).toBe('NEGATIVE');
        expect(text(parseQuantity('-1.50', { allow: 'ANY' }))).toBe('-1.5');
    });

    it('holds a unit to its own decimals', () => {
        expect(text(parseQuantity('1.5', { decimals: 0 }))).toBe('DECIMALS');
        expect(text(parseQuantity('1.0', { decimals: 0 }))).toBe('1');
        expect(text(parseQuantity('1.125', { decimals: 3 }))).toBe('1.125');
        expect(quantityFitsDecimals(BigInt(1), 6)).toBe(true);
        expect(quantityFitsDecimals(BigInt(1), 5)).toBe(false);
        expect(quantityFitsDecimals(BigInt(0), -1)).toBe(false);
    });

    it('writes no negative zero', () => {
        expect(tryQuantity('-0.000')).toBe(BigInt(0));
        expect(formatQuantity(BigInt(0))).toBe('0');
        expect(negateQuantity('0')).toBe('0');
        expect(negateQuantity('2.5')).toBe('-2.5');
    });

    it('reads what the database returns, and throws on what is not a quantity', () => {
        expect(quantityOf({ toFixed: () => '12.300000' })).toBe(BigInt(12_300_000));
        expect(() => quantityOf('twelve')).toThrow();
    });
});

describe('adding and comparing', () => {
    it('adds without a float', () => {
        expect(addQuantities('0.1', '0.2')).toBe('0.3');
        expect(addQuantities('5', '-5')).toBe('0');
        expect(addQuantities()).toBe('0');
    });

    it('refuses a sum the column cannot hold', () => {
        const max = formatQuantity(QUANTITY_MAX);
        expect(max).toBe('99999999999999.999999');
        expect(() => addQuantities(max, '0.000001')).toThrow();
    });

    it('compares by value, not by text', () => {
        expect(compareQuantities('10', '9')).toBe(1);
        expect(compareQuantities('-1', '0')).toBe(-1);
        expect(compareQuantities('1.50', '1.5')).toBe(0);
    });
});

describe('converting', () => {
    const box = { numerator: 12, denominator: 1 };
    const third = { numerator: 1, denominator: 3 };
    const micro = (value: string) => quantityOf(value);

    it('counts boxes in pieces and back', () => {
        expect(text(toBaseQuantity(micro('2'), box, 0))).toBe('24');
        expect(text(toBaseQuantity(micro('0.5'), box, 0))).toBe('6');
        expect(text(fromBaseQuantity(micro('24'), box, 0))).toBe('2');
        expect(text(toBaseQuantity(micro('7.25'), BASE_RATIO, 2))).toBe('7.25');
    });

    it('refuses a figure it would have to round', () => {
        expect(text(toBaseQuantity(micro('1'), third, 6))).toBe('NOT_EXACT');
        expect(text(toBaseQuantity(micro('3'), third, 6))).toBe('1');
        expect(text(fromBaseQuantity(micro('25'), box, 0))).toBe('NOT_EXACT');
        // Half a piece is exact at six decimals and still no piece.
        expect(text(toBaseQuantity(micro('0.125'), box, 0))).toBe('NOT_EXACT');
        expect(text(toBaseQuantity(micro('0.125'), box, 1))).toBe('1.5');
    });

    it('converts a negative delta, and refuses one too large to keep', () => {
        expect(text(toBaseQuantity(micro('-2'), box, 0))).toBe('-24');
        expect(text(toBaseQuantity(QUANTITY_MAX, box, 6))).toBe('OUT_OF_RANGE');
    });

    it('keeps a ratio in lowest terms', () => {
        expect(reduceRatio(24, 2)).toEqual({ numerator: 12, denominator: 1 });
        expect(reduceRatio(0, 1)).toBeNull();
        expect(reduceRatio(1.5, 1)).toBeNull();
        expect(reduceRatio(1_000_001, 1)).toBeNull();
    });
});
