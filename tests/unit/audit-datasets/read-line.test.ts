/**
 * One line of a client's file as the auditor said it is written (Infleqt Audit
 * 6b): the canonical cells, everything wrong with it, or that it is left out.
 */
import { workspaceTranslator } from '@/lib/i18n/workspace-text';
import type { TabularRow } from '@/lib/tabular/types';
import { DATASET_KIND_SPECS, type DatasetKind } from '@/lib/audit-datasets/kinds';
import { lineReader } from '@/lib/audit-datasets/read-line';
import { declarationProblem, presentColumnsOf, type DatasetDeclaration, type DatasetMapping, type DatasetReading } from '@/lib/audit-datasets/reading';
import { placeOf, ROW_REFUSAL_CODES, splitPlace, withPlace } from '@/lib/audit-datasets/refusals';

const CSV = { encoding: 'utf-8', delimiter: ';', bomLength: 0, separatorLine: false } as const;
const READING: DatasetReading = { csv: CSV, headerLine: 1, firstDataLine: null, lastDataLine: null, decimalStyles: {}, dayFormat: 'dd.mm.yyyy', daysConfirmed: false, flow: null, returnAmounts: 'SIGNED', leaveOutOtherPeriods: false, totalsAreItems: false };
const mapped = (...fields: (keyof DatasetMapping)[]): DatasetMapping => Object.fromEntries(fields.map((field, i) => [field, { column: i + 1, header: field }]));

function declare(kind: DatasetKind, mapping: DatasetMapping, over: Partial<Omit<DatasetDeclaration, 'reading'>> & { reading?: Partial<DatasetReading> } = {}): DatasetDeclaration {
    const { reading, ...rest } = over;
    return { kind, mapping, currency: 'EUR', vatBasis: kind === 'SALES_LINES' ? 'EXCLUDED' : null, period: { start: '2025-01-01', end: '2025-12-31' }, ...rest, reading: { ...READING, ...reading } };
}
const row = (cells: string[], over: Partial<TabularRow> = {}): TabularRow => ({ line: 2, cells, ...over });
/** The cells that hold something, by name. */
function cellsOf(declaration: DatasetDeclaration, read: ReturnType<ReturnType<typeof lineReader>>) {
    if (!('values' in read)) return read;
    return Object.fromEntries(DATASET_KIND_SPECS[declaration.kind].columns.flatMap((column, i) => (read.values[i] === null ? [] : [[column, read.values[i]]])));
}
const reads = (declaration: DatasetDeclaration, ...rows: string[][]) => rows.map((cells) => cellsOf(declaration, lineReader(declaration)(row(cells))));
const codes = (declaration: DatasetDeclaration, given: TabularRow) => {
    const read = lineReader(declaration)(given);
    return 'refusals' in read ? read.refusals.map(({ columnNo, fieldKey, code }) => [columnNo, fieldKey, code]) : read;
};

const SALES = declare('SALES_LINES', mapped('itemCode', 'onDate', 'quantity', 'amount'));

describe('a line of sales', () => {
    it('is written one way, whatever way the file writes it', () => {
        expect(reads(SALES, ['0012', '14.03.2025', '1 200,5', '12.345.678,90'])).toEqual([{ itemCode: '0012', onDate: '2025-03-14', quantity: '1200.5', amount: '12345678.9' }]);
    });

    it('is read past marks nobody sees, in every cell', () => {
        expect(reads(SALES, ['\u200eA\u200b1\ufe0f', '\u200e14.03.2025', '\u200e1', '\u200f1\u2009200,5\u200b'])).toEqual([{ itemCode: 'A1', onDate: '2025-03-14', quantity: '1', amount: '1200.5' }]);
        expect(codes(SALES, row(['A', '\u200b', '\u200b', '1']))).toEqual([[2, 'onDate', 'VALUE_MISSING'], [3, 'quantity', 'VALUE_MISSING']]);
        const own = declare('SALES_LINES', SALES.mapping, { reading: { dayFormat: null } });
        expect(codes(own, row(['A', '\u200b', '1', '1']))).toEqual([[2, 'onDate', 'VALUE_MISSING']]);
    });

    it('names everything that is wrong, with its column in the file', () => {
        expect(codes(SALES, row(['', '31.02.2025', '1,234', 'n/a']))).toEqual([
            [2, 'onDate', 'NO_SUCH_DATE'],
            [3, 'quantity', 'NUMBER_AMBIGUOUS'],
            [4, 'amount', 'NOT_A_NUMBER'],
            [1, 'itemCode', 'VALUE_MISSING'],
        ]);
    });

    it('reads 1,234 only as the auditor said', () => {
        const comma = declare('SALES_LINES', SALES.mapping, { reading: { decimalStyles: { quantity: 'comma', amount: 'point' } } });
        const point = declare('SALES_LINES', SALES.mapping, { reading: { decimalStyles: { quantity: 'point', amount: 'comma' } } });
        // Each column its own way: pieces to a thousandth beside amounts in thousands.
        expect(reads(comma, ['A', '14.03.2025', '1,234', '5,678'])[0]).toMatchObject({ quantity: '1.234', amount: '5678' });
        expect(reads(point, ['A', '14.03.2025', '1,234', '5,678'])[0]).toMatchObject({ quantity: '1234', amount: '5.678' });
    });

    it('rounds a seventh decimal and says which column', () => {
        expect(lineReader(SALES)(row(['A', '14.03.2025', '1', '0,12345678']))).toMatchObject({ rounded: ['amount'] });
    });

    it('reads a workbook’s own day, and refuses a code that Excel turned into one', () => {
        const book = declare('SALES_LINES', SALES.mapping, { reading: { csv: null, dayFormat: null } });
        const types = ['text', 'day', 'number', 'number'] as const;
        const good = lineReader(book)(row(['A', '2025-03-14', '1.5', '3'], { types: [...types] }));
        expect(cellsOf(book, good)).toEqual({ itemCode: 'A', onDate: '2025-03-14', quantity: '1.5', amount: '3' });
        expect(codes(book, row(['2025-03-14', '2025-03-14', '1', '3'], { types: ['day', 'day', 'number', 'number'] }))).toEqual([[1, 'itemCode', 'CODE_IS_A_DATE']]);
        // A day written as text, and no way of writing one was stated.
        expect(codes(book, row(['A', '14.03.2025', '1', '3'], { types: ['text', 'text', 'number', 'number'] }))).toEqual([[2, 'onDate', 'NOT_A_DATE']]);
    });

    it('is refused as a whole when its cells may have moved, and keeps none of them', () => {
        const read = lineReader(SALES)(row(['A', 'x'], { issues: [{ code: 'ROW_TOO_SHORT' }] }));
        expect(read).toEqual({ refusals: [{ columnNo: null, fieldKey: null, code: 'ROW_TOO_SHORT', cellText: null }] });
    });

    it('judges only the mapped columns', () => {
        const issues = [{ code: 'CELL_ERROR' as const, column: 5 }];
        expect(lineReader(SALES)(row(['A', '14.03.2025', '1', '1', '#REF!'], { issues }))).toHaveProperty('values');
        expect(codes(SALES, row(['A', '14.03.2025', '#REF!', '1'], { issues: [{ code: 'CELL_ERROR', column: 3 }] }))).toEqual([[3, 'quantity', 'CELL_ERROR']]);
    });
});

describe('a totals row', () => {
    const LIST = declare('STOCK_LIST', mapped('itemCode', 'itemName', 'quantity'), { currency: null, period: { start: null, end: '2025-12-31' } });
    it.each([['ОБЩО', ''], ['Общо:', 'за склада'], ['', 'Всичко'], ['Total', ''], ['', 'Grand total'], ['Крайна сума', '']])('is no item: “%s” “%s”', (code, name) => {
        expect(codes(LIST, row([code, name, '10']))).toEqual([[code ? 1 : 2, code ? 'itemCode' : 'itemName', 'LOOKS_LIKE_A_TOTAL']]);
    });

    it.each([['TOTAL-5W30', 'Масло'], ['A-1', 'Total Quartz 9000 5W-40'], ['A-2', 'Общоукрепващ чай'], ['A-3', 'Билков сбор']])('is not what an item is called: “%s” “%s”', (code, name) => {
        expect(lineReader(LIST)(row([code, name, '10']))).toHaveProperty('values');
    });

    it('is an item when the auditor says so, and in a price list, which nobody adds up', () => {
        const said = { ...LIST, reading: { ...LIST.reading, totalsAreItems: true } };
        expect(lineReader(said)(row(['Общо', '', '10']))).toHaveProperty('values');
        expect(lineReader(declare('PRICE_LIST', mapped('itemCode', 'unitPrice'), { vatBasis: 'INCLUDED' }))(row(['Общо', '10']))).toHaveProperty('values');
    });
});

describe('what a program did to a code', () => {
    it('is said when it lost digits, and undone when only zeros in front are missing', () => {
        const docs = declare('SALES_LINES', mapped('itemCode', 'onDate', 'quantity', 'amount', 'docNo'));
        expect(codes(docs, row(['3,80012E+12', '14.03.2025', '1', '1', '1.2E+10']))).toEqual([[5, 'docNo', 'NUMBER_WAS_SHORTENED'], [1, 'itemCode', 'NUMBER_WAS_SHORTENED']].sort((a, b) => Number(a[0]) - Number(b[0])));
        const read = lineReader(declare('SALES_LINES', SALES.mapping, { reading: { csv: null } }))(row(['42', '14.03.2025', '1', '1'], { types: ['number', 'text', 'number', 'number'], zeroFilled: { 0: 5 } }));
        expect('values' in read && read.values[0]).toBe('00042');
    });
});

it('gives the amount of a return its minus where the file leaves it out', () => {
    const cost = declare('SALES_LINES', mapped('itemCode', 'onDate', 'quantity', 'amount', 'costAmount'), { reading: { returnAmounts: 'POSITIVE' } });
    // A minus on the sale and none on its cost: the one that has it keeps it.
    expect(reads(cost, ['A', '14.03.2025', '-1', '-10', '6'])).toEqual([expect.objectContaining({ amount: '-10', costAmount: '-6' })]);
    expect(reads(cost, ['A', '14.03.2025', '-1', '10', '6'], ['A', '14.03.2025', '1', '10', '6'])).toEqual([expect.objectContaining({ amount: '-10', costAmount: '-6' }), expect.objectContaining({ amount: '10', costAmount: '6' })]);
});

describe('the currency column', () => {
    const mixed = declare('SALES_LINES', mapped('itemCode', 'onDate', 'quantity', 'amount', 'currency'));

    it('stops a line in another currency, or in none', () => {
        const sale = ['A', '14.03.2025', '1', '1'];
        expect(reads(mixed, [...sale, 'евро'], [...sale, 'EUR'], [...sale, '€'], [...sale, '\u200eEUR\u200b'])).toEqual(Array(4).fill({ itemCode: 'A', onDate: '2025-03-14', quantity: '1', amount: '1' }));
        expect(codes(mixed, row([...sale, 'лв.']))).toEqual([[5, 'currency', 'CURRENCY_DIFFERS']]);
        for (const blank of [' ', '\u200b']) expect(codes(mixed, row([...sale, blank]))).toEqual([[5, 'currency', 'VALUE_MISSING']]);
    });
});

describe('what is left out', () => {
    it('is what stands before the first line and after the last one', () => {
        const read = lineReader(declare('SALES_LINES', SALES.mapping, { reading: { firstDataLine: 3, lastDataLine: 9 } }));
        const total = ['Общо', '', '', '1'];
        expect(read(row(total, { line: 2 }))).toEqual({ leftOut: 'ABOVE' });
        expect(read(row(total, { line: 10 }))).toEqual({ leftOut: 'BELOW' });
        expect(read(row(total, { line: 9 }))).toHaveProperty('refusals');
    });

    it('is a line of another period only when the auditor said so', () => {
        const older = ['A', '31.12.2024', '1', '1'];
        // Also of a row with another mistake, so that one round of corrections is enough.
        expect(codes(SALES, row(['', '31.12.2024', '1', '1']))).toEqual(expect.arrayContaining([[1, 'itemCode', 'VALUE_MISSING'], [2, 'onDate', 'DATE_OUTSIDE_PERIOD']]));
        expect(codes(SALES, row(older))).toEqual([[2, 'onDate', 'DATE_OUTSIDE_PERIOD']]);
        const leaving = declare('SALES_LINES', SALES.mapping, { reading: { leaveOutOtherPeriods: true } });
        expect(reads(leaving, older)).toEqual([{ leftOut: 'PERIOD' }]);
        // A day that cannot be read is of no known period.
        expect(codes(leaving, row(['A', '?', '1', '1']))).toEqual([[2, 'onDate', 'NOT_A_DATE']]);
    });
});

describe('which way a movement goes', () => {
    const signed = (amounts: 'SIGNED' | 'POSITIVE') => declare('STOCK_MOVEMENTS', mapped('itemCode', 'onDate', 'quantity', 'amount'), { reading: { flow: { by: 'SIGN', amounts } } });
    const move = (quantity: string, amount: string) => ['A', '01.02.2025', quantity, amount];

    it('is the sign of one quantity, given to amounts that carry none', () => {
        expect(reads(signed('SIGNED'), move('5', '10'), move('-5', '-10'))).toEqual([
            expect.objectContaining({ quantity: '5', amount: '10', flow: 'IN' }),
            expect.objectContaining({ quantity: '-5', amount: '-10', flow: 'OUT' }),
        ]);
        expect(reads(signed('POSITIVE'), move('-5', '10'), move('5', '10'))).toEqual([
            expect.objectContaining({ quantity: '-5', amount: '-10', flow: 'OUT' }),
            expect.objectContaining({ quantity: '5', amount: '10', flow: 'IN' }),
        ]);
    });

    it('is the column that is filled, of a pair', () => {
        const pair = declare('STOCK_MOVEMENTS', mapped('itemCode', 'onDate', 'quantityIn', 'quantityOut', 'amount'), { reading: { flow: { by: 'COLUMNS' } } });
        expect(reads(pair, ['A', '01.02.2025', '5', '', '10'], ['A', '01.02.2025', '0', '3', '6'], ['A', '01.02.2025', '0', '0', ''])).toEqual([
            expect.objectContaining({ quantity: '5', amount: '10', flow: 'IN' }),
            expect.objectContaining({ quantity: '-3', amount: '-6', flow: 'OUT' }),
            expect.objectContaining({ quantity: '0', flow: 'IN' }),
        ]);
        expect(codes(pair, row(['A', '01.02.2025', '5', '3', '1']))).toEqual([[4, 'quantityOut', 'IN_AND_OUT_BOTH']]);
        expect(codes(pair, row(['A', '01.02.2025', '', '', '1']))).toEqual([[3, 'quantity', 'VALUE_MISSING']]);
    });

    const typed = (outWritten: 'POSITIVE' | 'NEGATIVE', leaveOutOtherPeriods = false) =>
        declare('STOCK_MOVEMENTS', mapped('itemCode', 'onDate', 'quantity', 'movementType'), {
            currency: null,
            reading: {
                leaveOutOtherPeriods,
                flow: { by: 'TYPE', outWritten, types: [{ type: 'Продажба', flow: 'OUT' }, { type: 'Доставка', flow: 'IN' }, { type: 'Начално салдо', flow: 'OPENING' }] },
            },
        });

    it('is what the auditor said of its type, whatever case it is in', () => {
        expect(reads(typed('POSITIVE'), ['A', '01.02.2025', '2', 'ПРОДАЖБА'], ['A', '01.02.2025', '2', ' доставка '])).toEqual([
            expect.objectContaining({ quantity: '-2', flow: 'OUT', movementType: 'ПРОДАЖБА' }),
            expect.objectContaining({ quantity: '2', flow: 'IN', movementType: 'доставка' }),
        ]);
        expect(reads(typed('NEGATIVE'), ['A', '01.02.2025', '-2', 'Продажба'])).toEqual([expect.objectContaining({ quantity: '-2', flow: 'OUT' })]);
        expect(codes(typed('POSITIVE'), row(['A', '01.02.2025', '2', 'Ревизия']))).toEqual([[4, 'movementType', 'MOVEMENT_TYPE_UNKNOWN']]);
        expect(codes(typed('POSITIVE'), row(['A', '01.02.2025', '2', '']))).toEqual([[4, 'movementType', 'VALUE_MISSING']]);
    });

    it('lets only an opening balance stand on the day before the period', () => {
        const read = typed('POSITIVE', true);
        expect(reads(read, ['A', '31.12.2024', '2', 'Начално салдо'], ['A', '31.12.2024', '2', 'Доставка'], ['A', '30.12.2024', '2', 'Начално салдо'])).toEqual([
            expect.objectContaining({ onDate: '2024-12-31', flow: 'OPENING' }),
            { leftOut: 'PERIOD' },
            { leftOut: 'PERIOD' },
        ]);
    });
});

describe('what the auditor states', () => {
    const over = (change: Partial<DatasetDeclaration>, reading: Partial<DatasetReading> = {}) => declarationProblem({ ...SALES, ...change, reading: { ...SALES.reading, ...reading } })?.code ?? null;

    it('is enough for an import', () => {
        expect(declarationProblem(SALES)).toBeNull();
        expect(presentColumnsOf('SALES_LINES', SALES.mapping)).toEqual(['itemCode', 'onDate', 'quantity', 'amount']);
    });

    it.each([
        ['FIELD_NOT_MAPPED', { mapping: mapped('itemCode', 'onDate', 'quantity') }],
        ['FIELD_NOT_OF_KIND', { mapping: { ...SALES.mapping, warehouse: { column: 9, header: 'x' } } }],
        ['COLUMN_USED_TWICE', { mapping: { ...SALES.mapping, unitPrice: { column: 4, header: 'amount' } } }],
        ['CURRENCY_NEEDED', { currency: null }],
        ['CURRENCY_NEEDED', { currency: 'XXX' }],
        ['VAT_BASIS_NEEDED', { vatBasis: null }],
        ['PERIOD_NEEDED', { period: { start: null, end: '2025-12-31' } }],
        ['PERIOD_BACKWARDS', { period: { start: '2026-01-01', end: '2025-12-31' } }],
    ] as [string, Partial<DatasetDeclaration>][])('is refused: %s', (code, change) => {
        expect(over(change)).toBe(code);
    });

    it('needs a way of writing days for a CSV file, and lines in their order', () => {
        expect(over({}, { dayFormat: null })).toBe('DAY_FORMAT_NEEDED');
        expect(over({}, { dayFormat: null, csv: null })).toBeNull();
        expect(over({}, { lastDataLine: 1 })).toBe('LINES_BACKWARDS');
        expect(over({}, { firstDataLine: 5, lastDataLine: 4 })).toBe('LINES_BACKWARDS');
        expect(over({}, { flow: { by: 'COLUMNS' } })).toBe('FLOW_NOT_NEEDED');
    });

    it('may use one column as the code and the name, and no other pair', () => {
        expect(over({ mapping: { ...SALES.mapping, itemName: { column: 1, header: 'itemCode' } } })).toBeNull();
    });
});

it('keeps what the end of an import is about beside its code: a line, a limit, what is held or another dataset', () => {
    const none = { line: null, limit: null, held: null, datasetId: null };
    expect(splitPlace(withPlace('TABULAR_ENCODING_MISMATCH', 7))).toEqual({ ...none, code: 'TABULAR_ENCODING_MISMATCH', line: 7 });
    expect(splitPlace(withPlace('NO_ROWS', undefined))).toEqual({ ...none, code: 'NO_ROWS' });
    expect(splitPlace(withPlace('SAME_AS_EXISTING', 'ds-1'))).toEqual({ ...none, code: 'SAME_AS_EXISTING', datasetId: 'ds-1' });
    expect(splitPlace(withPlace('WORKSPACE_FULL', 9_000_000))).toEqual({ ...none, code: 'WORKSPACE_FULL', held: 9_000_000 });
    // Of a file with too many rows the limit is worth saying, not the line it was passed at.
    expect(splitPlace(withPlace('TABULAR_TOO_MANY_ROWS', placeOf('TABULAR_TOO_MANY_ROWS', { line: 200_002, limit: 200_000 })))).toEqual({ ...none, code: 'TABULAR_TOO_MANY_ROWS', limit: 200_000 });
});

it('counts what it warns of, in both languages', async () => {
    const said = async (locale: string) => {
        const t = await workspaceTranslator(locale, 'auditDatasets');
        return [t('warning.DAYS_OF_TWO_KINDS', { field: 'Дата', own: 3, texts: 1 }), t('warning.OUT_ABOVE_ZERO', { count: 1 }), t('new.daysMixed', { column: 'Дата', own: 1, texts: 2 }), t('new.sheetsAlike', { count: 2, names: 'Май, Юни' }), t('detail.endedComplete', { count: 1 })];
    };
    expect(await said('en')).toEqual([
        '“Дата” held 3 real Excel dates and 1 date typed as text. Compare a few with the client’s documents.',
        'Most of what went out adds to the stock (1 row). Check how going out is written in the file.',
        'In “Дата”, 1 of the first rows holds a real Excel date and 2 hold a date typed as text.',
        '2 more sheets have the same column names: Май, Юни. Only the chosen one is imported.',
        'Imported: 1 row.',
    ]);
    expect(await said('bg')).toEqual([
        'В „Дата“ имаше 3 истински дати на Excel и 1 въведена като текст. Сравнете няколко с документите на клиента.',
        'Повечето разходи увеличават наличността (1 ред). Проверете как е записан разходът във файла.',
        'В „Дата“ 1 от първите редове е с истинска дата на Excel, а 2 са с дата, въведена като текст.',
        'Още 2 листа са със същите имена на колони: Май, Юни. Импортира се само избраният.',
        'Импортирани: 1 ред.',
    ]);
});

it.each(['en', 'bg'])('has words for every reason a row is refused, in %s', async (locale) => {
    const t = await workspaceTranslator(locale, 'auditDatasets.refusals.codes');
    const words = ROW_REFUSAL_CODES.map((code) => t(code));
    expect(words.filter((text) => !text.endsWith('.') || text.includes('auditDatasets'))).toEqual([]);
    expect(new Set(words).size).toBe(ROW_REFUSAL_CODES.length);
});
