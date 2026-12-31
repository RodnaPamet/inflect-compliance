/** Amounts and days read out of cells: exactly, or refused by name. */
import { dayCell, decimalCell, parseDay, parseDecimal, type DayFormat, type DecimalOptions } from '@/lib/tabular/values';

import { plainDecimal } from '@/lib/tabular/xlsx';

import { holds } from '../../helpers/pm-seeded-random';

const valueOf = (text: string, options?: DecimalOptions) => {
    const read = parseDecimal(text, options);
    return read.ok ? read.value : read.reason;
};

describe('parseDecimal', () => {
    it.each([
        // Bulgarian
        ['1 234,56', '1234.56'], ['1\u00a0234\u00a0567,8', '1234567.8'], ['1.234,56', '1234.56'], ['0,5', '0.5'], ['1234,567', '1234.567'],
        // English
        ['1,234.56', '1234.56'], ['1,234,567', '1234567'], ['1,234,567.89', '1234567.89'], ['0.123', '0.123'], ['1\u2019234.50', '1234.5'],
        // Either
        ['1234', '1234'], ['1 234', '1234'], ['12,5', '12.5'], ['.5', '0.5'], [',5', '0.5'], ['007', '7'], ['1 234,567', '1234.567'], ['0', '0'],
        // Negative
        ['-5', '-5'], ['- 5', '-5'], ['\u22125', '-5'], ['5-', '-5'], ['1 234,56-', '-1234.56'], ['(1 234,56)', '-1234.56'], ['+5', '5'], ['-0,00', '0'], ['(0)', '0'],
        // With marks that show nothing, and with other blanks between the thousands
        ['\u200e1', '1'], ['-\u200b5\u200f', '-5'], ['\ufeff1\u00ad2,5\ufe0f', '12.5'], ['1\u2007234\u2007567', '1234567'], ['1\u2009234,5', '1234.5'], ['1\u3000234', '1234'],
        // Exact where a floating point number is not
        ['0,1', '0.1'], ['999999999999999,999999', '999999999999999.999999'], ['12,3400000000', '12.34'],
    ])('reads %j as %s', (text, value) => {
        expect(valueOf(text)).toBe(value);
    });

    it.each([
        ['1,234', 'AMBIGUOUS_GROUPING'], ['1.234', 'AMBIGUOUS_GROUPING'], ['-12.345', 'AMBIGUOUS_GROUPING'], ['(123,456)', 'AMBIGUOUS_GROUPING'],
        ['12,34,567', 'BAD_GROUPING'], ['1,2,3.4', 'BAD_GROUPING'], ['1,234.567,8', 'BAD_GROUPING'], ['1 23', 'BAD_GROUPING'], ["1 234'567", 'BAD_GROUPING'], ['1.234.56', 'BAD_GROUPING'],
        ['', 'EMPTY'], [' \u00a0 ', 'EMPTY'], ['\u200b', 'EMPTY'],
        // They show 321 and 456 123.
        ['\u202e123', 'NOT_A_NUMBER'], ['\u202b123 456\u202c', 'NOT_A_NUMBER'], ['\u2067123 456\u2069', 'NOT_A_NUMBER'],
        ['1,23E+05', 'SCIENTIFIC_NOTATION'], ['1e5', 'SCIENTIFIC_NOTATION'],
        ['12.3456789', 'TOO_MANY_DECIMALS'], ['1234567890123456', 'TOO_LARGE'], ['1234567890123456.1234567', 'TOO_LARGE'],
        ['=1+1', 'NOT_A_NUMBER'], ['-', 'NOT_A_NUMBER'], ['--5', 'NOT_A_NUMBER'], ['-5-', 'NOT_A_NUMBER'], ['(-5)', 'NOT_A_NUMBER'], ['()', 'NOT_A_NUMBER'], ['5,', 'NOT_A_NUMBER'],
        ['12 лв.', 'NOT_A_NUMBER'], ['12%', 'NOT_A_NUMBER'], ['#REF!', 'NOT_A_NUMBER'], ['Infinity', 'NOT_A_NUMBER'], ['0x10', 'NOT_A_NUMBER'], ['٣', 'NOT_A_NUMBER'], ['1\n2', 'NOT_A_NUMBER'],
    ])('refuses %j: %s', (text, reason) => {
        expect(valueOf(text)).toBe(reason);
    });

    it('reads an ambiguous amount in the stated convention, and refuses one that is not in it', () => {
        expect(valueOf('1.234', { style: 'comma' })).toBe('1234');
        expect(valueOf('1.234', { style: 'point' })).toBe('1.234');
        expect(valueOf('1,234', { style: 'comma' })).toBe('1.234');
        expect(valueOf('1,234', { style: 'point' })).toBe('1234');
        expect(valueOf('1.5', { style: 'comma' })).toBe('BAD_GROUPING');
        expect(valueOf('1,234.56', { style: 'comma' })).toBe('BAD_GROUPING');
    });

    it('says which convention the text showed', () => {
        const styleOf = (text: string) => { const r = parseDecimal(text); return r.ok ? r.style : r.reason; };
        expect([styleOf('1 234,5'), styleOf('1,234.5'), styleOf('1,234,567'), styleOf('1234')]).toEqual(['comma', 'point', 'point', null]);
    });

    it('rounds extra decimals only when asked, half away from zero, and says so', () => {
        const round = { extraDecimals: 'round', maxDecimals: 2 } as const;
        expect(parseDecimal('-0,995', round)).toEqual({ ok: true, value: '-1', style: 'comma', rounded: true });
        expect(parseDecimal('1.0049', round)).toEqual({ ok: true, value: '1', style: 'point', rounded: true });
        expect(parseDecimal('9.995', { ...round, style: 'point' })).toEqual({ ok: true, value: '10', style: null, rounded: true });
        expect(parseDecimal('-0.001', { ...round })).toEqual({ ok: true, value: '0', style: 'point', rounded: true });
        expect(parseDecimal('1.50', round)).toEqual({ ok: true, value: '1.5', style: 'point' });
        expect(parseDecimal('999.995', { ...round, style: 'point', maxWholeDigits: 3 })).toEqual({ ok: false, reason: 'TOO_LARGE' });
        expect(parseDecimal('2.5', { extraDecimals: 'round', maxDecimals: 0 })).toEqual({ ok: true, value: '3', style: 'point', rounded: true });
    });

    it('reads back any amount written in either convention', () => {
        holds(2_000, (d) => {
            const whole = String(d.int(0, 1) ? d.int(0, 999) : d.int(1_000, 2_000_000_000));
            const decimals = d.chance(0.7) ? String(d.int(1, 9)).padStart(d.int(1, 6), '0') : '';
            const comma = d.chance(0.5);
            const group = d.pick(['', comma ? '.' : ',', ' ', '\u202f']);
            const written = whole.replace(/\B(?=(\d{3})+$)/g, group) + (decimals ? (comma ? ',' : '.') + decimals : '');
            expect(valueOf(written, { style: comma ? 'comma' : 'point' })).toBe(decimals ? `${whole}.${decimals}` : whole);
            // Unstated, it is the same amount or a refusal: never another amount.
            const unstated = parseDecimal(written);
            if (unstated.ok) expect(unstated.value).toBe(decimals ? `${whole}.${decimals}` : whole);
            else expect(unstated.reason).toBe('AMBIGUOUS_GROUPING');
        });
    });
});

it('takes no longer over a cell of thousands of zeros', () => {
    // As a cell may hold it. The regular expression this replaced took half a second for one.
    const zeros = '0'.repeat(32_700);
    const from = performance.now();
    for (let i = 0; i < 20; i++) {
        expect(valueOf(`0.${zeros}1`)).toBe('TOO_MANY_DECIMALS');
        expect(valueOf(`1${zeros}1`)).toBe('TOO_LARGE');
        expect(valueOf(`0,${zeros}1`, { extraDecimals: 'round' })).toBe('0');
        expect(valueOf(`9${zeros},${zeros}1`, { extraDecimals: 'round' })).toBe('TOO_LARGE');
        expect(plainDecimal(`0.${zeros}1`)).toBe(`0.${zeros}1`);
        expect(plainDecimal(`1${zeros}.${zeros}1`)).toBe(`1${zeros}`);
    }
    expect(performance.now() - from).toBeLessThan(2_000);
});

describe('parseDay', () => {
    it.each<[string, DayFormat, string]>([
        ['01.03.2026', 'dd.mm.yyyy', '2026-03-01'], ['1.3.2026 г.', 'dd.mm.yyyy', '2026-03-01'], ['29.02.2024', 'dd.mm.yyyy', '2024-02-29'],
        ['2026-03-01', 'yyyy-mm-dd', '2026-03-01'], ['03/04/2026', 'dd/mm/yyyy', '2026-04-03'], ['03/04/2026', 'mm/dd/yyyy', '2026-03-04'],
        ['01.03.2026 14:35', 'dd.mm.yyyy', '2026-03-01'], ['2026-03-01T23:59:59.999', 'yyyy-mm-dd', '2026-03-01'],
        ['\u200e14.03.2025', 'dd.mm.yyyy', '2025-03-14'], ['2025-\u200b03-14\u200f', 'yyyy-mm-dd', '2025-03-14'],
    ])('reads %j in %s', (text, format, value) => {
        expect(parseDay(text, format)).toEqual({ ok: true, value });
    });

    it.each<[string, DayFormat, string]>([
        ['31.02.2026', 'dd.mm.yyyy', 'IMPOSSIBLE_DAY'], ['29.02.2025', 'dd.mm.yyyy', 'IMPOSSIBLE_DAY'], ['00.01.2026', 'dd.mm.yyyy', 'IMPOSSIBLE_DAY'], ['13/13/2026', 'mm/dd/yyyy', 'IMPOSSIBLE_DAY'],
        ['31/12/2026', 'mm/dd/yyyy', 'IMPOSSIBLE_DAY'], ['01.01.0000', 'dd.mm.yyyy', 'IMPOSSIBLE_DAY'],
        ['01.03.26', 'dd.mm.yyyy', 'NOT_A_DAY'], ['2026-03-01', 'dd.mm.yyyy', 'NOT_A_DAY'], ['01/03/2026', 'dd.mm.yyyy', 'NOT_A_DAY'], ['46022', 'dd.mm.yyyy', 'NOT_A_DAY'],
        ['2026-03-01T23:30:00Z', 'yyyy-mm-dd', 'NOT_A_DAY'], ['2026-03-01 25:00', 'yyyy-mm-dd', 'NOT_A_DAY'], ['', 'yyyy-mm-dd', 'EMPTY'], ['\u200e', 'yyyy-mm-dd', 'EMPTY'],
        ['\u202e14.03.2025', 'dd.mm.yyyy', 'NOT_A_DAY'],
    ])('refuses %j in %s: %s', (text, format, reason) => {
        expect(parseDay(text, format)).toEqual({ ok: false, reason });
    });
});

describe('a cell of a workbook', () => {
    const row = { line: 2, cells: ['1.234', '1.234', '2026-03-01', '01.03.2026'], types: ['number', 'text', 'day', 'text'] as const };

    it('reads a number cell with a point whatever the column says, and text in the column\'s convention', () => {
        const cells = { ...row, types: [...row.types] };
        expect(decimalCell(cells, 0)).toMatchObject({ ok: true, value: '1.234' });
        expect(decimalCell(cells, 0, { style: 'comma' })).toMatchObject({ ok: true, value: '1.234' });
        expect(decimalCell(cells, 1)).toEqual({ ok: false, reason: 'AMBIGUOUS_GROUPING' });
        expect(decimalCell(cells, 1, { style: 'comma' })).toMatchObject({ ok: true, value: '1234' });
        expect(decimalCell({ line: 1, cells: ['1'] }, 9)).toEqual({ ok: false, reason: 'EMPTY' });
    });

    it('takes a day cell as it is, and text in the stated format', () => {
        const cells = { ...row, types: [...row.types] };
        expect(dayCell(cells, 2, 'dd.mm.yyyy')).toEqual({ ok: true, value: '2026-03-01' });
        expect(dayCell(cells, 3, 'dd.mm.yyyy')).toEqual({ ok: true, value: '2026-03-01' });
    });
});
