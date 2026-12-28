/**
 * The specification of imported client data (Infleqt Audit 6a): which columns
 * make a kind, what a canonical line is, and what a line is worth when the file
 * gives a price instead of an amount. `tests/integration/audit-datasets.test.ts`
 * holds the values equal to Postgres's.
 */
import { DATASET_KINDS, DATASET_KIND_SPECS, canonicalText, columnsFitKind, fromMillionths, isGivenRight, lineProblems, lineValue, toMillionths, type DatasetKind } from '@/lib/audit-datasets/kinds';
import { datasetHashHeader, hashedLine } from '@/lib/audit-datasets/hash-header';
import { arrayLiteral } from '@/app-layer/repositories/AuditDatasetRepository';

const line = (kind: DatasetKind, cells: Record<string, string>) => DATASET_KIND_SPECS[kind].columns.map((c) => cells[c] ?? null);
const YEAR = { start: '2025-01-01', end: '2025-12-31' };
const problems = (kind: DatasetKind, values: (string | null)[]) => lineProblems(kind, values, YEAR);
const SALE = { itemCode: 'A-1', onDate: '2025-03-14', quantity: '2', amount: '10' };

describe('the columns of a kind', () => {
    it('needs the required ones and a whole set of the either-or, in order', () => {
        expect(columnsFitKind('SALES_LINES', ['itemCode', 'onDate', 'quantity', 'amount'])).toBe(true);
        expect(columnsFitKind('SALES_LINES', ['itemCode', 'onDate', 'quantity', 'unitPrice'])).toBe(true);
        expect(columnsFitKind('SALES_LINES', ['itemCode', 'onDate', 'quantity', 'unitCost'])).toBe(false);
        expect(columnsFitKind('SALES_LINES', ['itemCode', 'onDate', 'amount'])).toBe(false);
        expect(columnsFitKind('SALES_LINES', ['onDate', 'itemCode', 'quantity', 'amount'])).toBe(false);
        expect(columnsFitKind('PRICE_LIST', ['itemCode', 'unitPrice', 'quantity'])).toBe(false);
        expect(columnsFitKind('PURCHASE_COSTS', ['itemCode', 'onDate', 'unitCost'])).toBe(true);
        expect(columnsFitKind('PURCHASE_COSTS', ['itemCode', 'onDate', 'quantity', 'amount'])).toBe(true);
        expect(columnsFitKind('PURCHASE_COSTS', ['itemCode', 'onDate', 'amount'])).toBe(false);
    });

    it('never imports a customer or a supplier', () => {
        const every = DATASET_KINDS.flatMap((kind) => DATASET_KIND_SPECS[kind].columns).join();
        expect(every).not.toMatch(/customer|supplier|buyer|client/i);
    });
});

describe('a canonical line', () => {
    it('is accepted when every cell is canonical', () => {
        expect(problems('SALES_LINES', line('SALES_LINES', SALE))).toEqual([]);
        expect(problems('SALES_LINES', line('SALES_LINES', { ...SALE, quantity: '-0.000001', amount: '-999999999999999.999999' }))).toEqual([]);
    });

    it.each([
        ['quantity', undefined, 'VALUE_MISSING'],
        ['quantity', '1,5', 'NOT_A_NUMBER'],
        ['quantity', '1.50', 'NOT_A_NUMBER'],
        ['quantity', '-0', 'NOT_A_NUMBER'],
        ['quantity', '01', 'NOT_A_NUMBER'],
        ['quantity', '1000000000000000', 'NOT_A_NUMBER'],
        ['quantity', '0.0000001', 'NOT_A_NUMBER'],
        ['onDate', '2025-02-30', 'NOT_A_DATE'],
        ['onDate', '2025-3-4', 'NOT_A_DATE'],
        ['onDate', '14.03.2025', 'NOT_A_DATE'],
        ['itemCode', '', 'VALUE_MISSING'],
        ['itemCode', 'x'.repeat(101), 'TEXT_TOO_LONG'],
        ['itemName', 'a\u001fb', 'TEXT_HAS_CONTROL_CHARACTERS'],
        ['itemName', 'a\nb', 'TEXT_HAS_CONTROL_CHARACTERS'],
    ])('refuses %s = %j as %s', (column, value, code) => {
        const cells: Record<string, string> = { ...SALE };
        if (value === undefined) delete cells[column];
        else cells[column] = value;
        expect(problems('SALES_LINES', line('SALES_LINES', cells))).toEqual([{ column, code }]);
    });

    it('asks for an amount or a price, a known flow, and a value that fits', () => {
        const { amount: _amount, ...bare } = SALE;
        expect(problems('SALES_LINES', line('SALES_LINES', bare))).toEqual([{ column: 'amount', code: 'VALUE_MISSING' }]);
        // A barcode read as a quantity.
        expect(problems('SALES_LINES', line('SALES_LINES', { ...bare, quantity: '3800123456789', unitPrice: '12345' }))).toEqual([{ column: 'unitPrice', code: 'NUMBER_TOO_LARGE' }]);
        const move = { itemCode: 'A', onDate: '2025-01-01', quantity: '1' };
        expect(problems('STOCK_MOVEMENTS', line('STOCK_MOVEMENTS', { ...move, flow: 'RECEIPT' }))).toEqual([{ column: 'flow', code: 'MOVEMENT_TYPE_UNKNOWN' }]);
        expect(problems('STOCK_MOVEMENTS', line('STOCK_MOVEMENTS', { ...move, flow: 'OPENING' }))).toEqual([]);
    });
});

describe('a line of another period', () => {
    const move = (onDate: string, flow: string) => problems('STOCK_MOVEMENTS', line('STOCK_MOVEMENTS', { itemCode: 'A', onDate, quantity: '1', flow }));

    it('is refused, except an opening balance of the day before the first', () => {
        expect(problems('SALES_LINES', line('SALES_LINES', { ...SALE, onDate: '2024-12-31' }))).toEqual([{ column: 'onDate', code: 'DATE_OUTSIDE_PERIOD' }]);
        expect(move('2024-12-31', 'OPENING')).toEqual([]);
        expect(move('2024-12-30', 'OPENING')).toEqual([{ column: 'onDate', code: 'DATE_OUTSIDE_PERIOD' }]);
        expect(move('2024-12-31', 'IN')).toEqual([{ column: 'onDate', code: 'DATE_OUTSIDE_PERIOD' }]);
        expect(move('2026-01-01', 'OUT')).toEqual([{ column: 'onDate', code: 'DATE_OUTSIDE_PERIOD' }]);
    });

    it('is not asked of a price list or a stock list, which name one day', () => {
        const older = line('PRICE_LIST', { itemCode: 'A', unitPrice: '1', validFrom: '2019-01-01' });
        expect(lineProblems('PRICE_LIST', older, { start: null, end: '2025-12-31' })).toEqual([]);
    });

    it('names everything wrong at once', () => {
        const found = problems('SALES_LINES', line('SALES_LINES', { onDate: '14.03.2025', quantity: 'x', amount: '1' }));
        expect(found.map(({ column }) => column)).toEqual(['itemCode', 'onDate', 'quantity']);
    });
});

describe('what a source must give', () => {
    const present = ['itemCode', 'onDate', 'quantity', 'amount', 'itemName'];
    const given = (cells: Record<string, string>) => isGivenRight('SALES_LINES', present, line('SALES_LINES', { ...SALE, ...cells }));

    it('is the kind’s own cells, and none in a column that was not mapped', () => {
        const cells = line('SALES_LINES', SALE);
        expect(isGivenRight('SALES_LINES', present, cells)).toBe(true);
        expect(isGivenRight('SALES_LINES', present, [...cells, null])).toBe(false);
        expect(isGivenRight('SALES_LINES', present, cells.slice(0, -1))).toBe(false);
        expect(given({ docNo: '7' })).toBe(false);
    });

    it('is text in its one form, so the same data has one hash', () => {
        const [one, two] = ['Кран й', 'Кран \u0438\u0306'];
        expect(two).not.toBe(one);
        expect(canonicalText(` ${two}\u00a0`)).toBe(one);
        expect(given({ itemName: one })).toBe(true);
        for (const itemName of [two, ` ${one}`, `${one} `, '   ']) expect([itemName, given({ itemName })]).toEqual([itemName, false]);
        expect(given({ itemCode: '  ' })).toBe(false);
    });

    it.each([
        ['a right-to-left mark', 'A-1\u200f'], ['a zero-width space inside', 'A\u200b-1'], ['a direction laid over it', '\u202eA-1\u202c'], ['a byte-order mark', '\ufeffA-1'],
        ['a soft hyphen', 'A\u00ad-1'], ['an isolate', '\u2066A-1\u2069'], ['a mark before a blank at its end', 'A-1 \u200e'],
        ['a variation selector', 'A-1\ufe0f'], ['a grapheme joiner', 'A\u034f-1'], ['a Hangul filler', 'A\u3164-1'], ['a tag', 'A-1\u{e0041}'],
    ])('is the same code without %s', (_what, written) => {
        expect(canonicalText(written)).toBe('A-1');
        expect(given({ itemCode: written })).toBe(false);
    });

    it('has one blank where the file has any number of any kind, as a page shows it', () => {
        for (const blank of ['\u00a0', '\u2002', '\u2009', '\u202f', '\u3000', '\u2028', '\u2800', '  ', ' \u00a0\u200b ']) expect([blank, canonicalText(`Кран${blank}15 мм${blank}`)]).toEqual([blank, 'Кран 15 мм']);
        // Refused as a control character, not made a blank.
        expect(canonicalText('A\t1')).toBe('A\t1');
    });

    it('is another code with a letter of another alphabet that looks the same', () => {
        expect(canonicalText('А-1')).not.toBe(canonicalText('A-1'));
    });

    it('joins letters only in a name', () => {
        const joined = 'می\u200cخواهم';
        expect(canonicalText(joined)).toBe(joined);
        const codesOf = (cells: Record<string, string>) => lineProblems('SALES_LINES', line('SALES_LINES', { ...SALE, ...cells }), { start: '2025-01-01', end: '2025-12-31' });
        expect(codesOf({ itemName: joined })).toEqual([]);
        expect(codesOf({ itemCode: 'A\u200d1' })).toEqual([{ column: 'itemCode', code: 'TEXT_HAS_CONTROL_CHARACTERS' }]);
    });
});

describe('a line’s value', () => {
    const worked = (...cells: Parameters<typeof lineValue>) => {
        const value = lineValue(...cells);
        return value && [fromMillionths(value.millionths), value.derived];
    };

    it('is the amount, else quantity × price rounded half away from zero to 6 decimals', () => {
        expect(worked('7', '2', '3')).toEqual(['7', false]);
        expect(worked(null, '2', '3.5')).toEqual(['7', true]);
        expect(worked(null, '0.5', '0.000001')).toEqual(['0.000001', true]);
        expect(worked(null, '-0.5', '0.000001')).toEqual(['-0.000001', true]);
        expect(worked(null, '0.4', '0.000001')).toEqual(['0', true]);
    });

    it('is never worked out from a blank', () => {
        expect(worked(null, null, '3')).toBeNull();
        expect(worked(null, '3', null)).toBeNull();
    });

    it.each(['0', '1', '-1.5', '0.000001', '-999999999999999.999999', '100000'])('keeps %s exactly', (text) => {
        expect(fromMillionths(toMillionths(text))).toBe(text);
    });
});

describe('what is hashed and inserted', () => {
    it('names the version, the kind and what was declared', () => {
        const facts = { kind: 'PRICE_LIST' as const, columns: ['itemCode', 'unitPrice'], currency: 'EUR', vatBasis: 'EXCLUDED', periodStart: null, periodEnd: '2025-12-31' };
        // Changing this text changes every hash: it is version 2 then.
        expect(datasetHashHeader(facts)).toBe(
            '{"columns":["itemCode","unitPrice"],"currency":"EUR","kind":"PRICE_LIST","periodEnd":"2025-12-31","periodStart":null,"v":"inflect-audit-dataset/1","vatBasis":"EXCLUDED"}',
        );
    });

    it('parts cells and lines with characters no cell can hold', () => {
        expect(hashedLine(['a', null, 'b'])).toBe('a\u001f\u001fb\u001e');
    });

    it('quotes every value, so a word is never read as a blank', () => {
        expect(arrayLiteral(['a"b', 'c\\d', null, 'NULL', '{}', 'x,y'])).toBe('{"a\\"b","c\\\\d",NULL,"NULL","{}","x,y"}');
    });
});
