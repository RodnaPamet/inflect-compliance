/**
 * The import page's answers (Infleqt Audit 6b): what is filled in, what is still
 * missing, and what is sent.
 */
import { AuditDatasetStartSchema } from '@/app-layer/schemas/audit-dataset.schemas';
import {
    asksDecimals,
    asksTotals,
    dayFormatsOf,
    daysOfTwoKinds,
    declarationOf,
    draftFromEarlier,
    emptyDraft,
    fieldsToMap,
    headersThatDiffer,
    labelFrom,
    missingAnswer,
    onAnotherLook,
    outSigns,
    requiredFields,
    sampleLines,
    startBody,
    withAnswers,
    withColumn,
    withFlowBy,
    withKind,
    withTypes,
    type ImportDraft,
    type LookedAtFile,
} from '@/lib/audit-datasets/import-draft';
import { suggestMapping } from '@/lib/audit-datasets/header-suggestions';
import { DATASET_KINDS } from '@/lib/audit-datasets/kinds';
import { declarationProblem } from '@/lib/audit-datasets/reading';
import { columnFacts, proposeReading } from '@/lib/audit-datasets/sample-reading';
import type { TabularRow } from '@/lib/tabular/types';

/** A CSV file as a preview gives it. */
const fileOf = (headers: string[], ...lines: string[][]) => lookedAt(headers, lines.map((cells, i) => ({ line: i + 2, cells })));

function lookedAt(headers: string[], rows: TabularRow[], csv: LookedAtFile['csv'] = { encoding: 'utf-8', delimiter: ';' }): LookedAtFile {
    const columns = headers.map((header, i) => columnFacts(rows, i + 1, header));
    return {
        csv,
        headerLine: 1,
        headers,
        rows,
        columns,
        suggestions: DATASET_KINDS.map((datasetKind) => {
            const mapping = suggestMapping(datasetKind, headers);
            return { datasetKind, mapping, reading: proposeReading(datasetKind, mapping, rows, columns, null), currency: null, vatBasis: null };
        }),
    };
}

const SALES = fileOf(['Код', 'Дата', 'Количество', 'Стойност', 'Група'], ['A-1', '14.03.2025', '2', '10,50', 'Обувки'], ['A-2', '15.03.2025', '-1', '-3,00', 'Обувки']);
const YEAR = { periodStart: '2025-01-01', periodEnd: '2025-12-31' };
const answered = (file = SALES): ImportDraft => ({ ...withKind(emptyDraft('sales_2025.csv'), 'SALES_LINES', file), ...YEAR, currency: 'EUR', vatBasis: 'EXCLUDED', said: ['currency', 'vatBasis'] });
const MOVES = fileOf(
    ['Код', 'Дата', 'Количество', 'Вид движение', 'Приход', 'Разход'],
    ['A-1', '14.03.2025', '2', 'Приход', '2', ''],
    ['A-1', '15.03.2025', '1', 'Разход', '', '1'],
    ['A-1', '16.03.2025', '1', 'Специално', '1', ''],
);

it('names the data after its file', () => {
    expect([labelFrom('Продажби_2025.xlsx'), labelFrom('sales.v2.csv'), labelFrom('.csv')]).toEqual(['Продажби 2025', 'sales.v2', '']);
});

it('asks for one thing at a time, and then sends what the start takes', () => {
    let draft = emptyDraft('sales.csv');
    const said: string[] = [];
    const next = (change: (now: ImportDraft) => ImportDraft) => {
        said.push(missingAnswer(draft, SALES)!.code);
        draft = change(draft);
    };
    next((d) => withKind(d, 'SALES_LINES', SALES));
    next((d) => ({ ...d, ...YEAR }));
    next((d) => ({ ...d, currency: 'BGN' }));
    next((d) => ({ ...d, vatBasis: 'INCLUDED' }));
    expect(said).toEqual(['KIND_NEEDED', 'PERIOD_NEEDED', 'CURRENCY_NEEDED', 'VAT_BASIS_NEEDED']);
    expect(missingAnswer(draft, SALES)).toBeNull();
    expect(declarationProblem(declarationOf(draft, SALES)!)).toBeNull();
    const body = startBody(draft, SALES, { itemId: 'item-1', sheet: null });
    expect(AuditDatasetStartSchema.parse(body)).toMatchObject({ datasetKind: 'SALES_LINES', label: 'sales', currency: 'BGN', reading: { dayFormat: 'dd.mm.yyyy', decimalStyles: { amount: 'comma' }, returnAmounts: 'SIGNED', totalsAreItems: false, encoding: 'utf-8', delimiter: ';' } });
});

it('shows the first rows only once the answers make an import, and through the job’s own reader', () => {
    expect(sampleLines({ ...answered(), currency: null }, SALES, 10)).toEqual([]);
    const [first] = sampleLines(answered(), SALES, 1);
    expect(first).toMatchObject({ line: 2, read: { values: expect.arrayContaining(['A-1', '2025-03-14', '2', '10.5']) } });
    const [outside] = sampleLines({ ...answered(), periodStart: '2025-03-15' }, SALES, 1);
    expect(outside!.read).toEqual({ refusals: [expect.objectContaining({ code: 'DATE_OUTSIDE_PERIOD', fieldKey: 'onDate' })] });
});

it('takes a column from the field that had it, except between a code and a name', () => {
    const draft = withColumn(answered(), 'costAmount', 4, SALES);
    expect(draft.mapping.costAmount?.column).toBe(4);
    expect(draft.mapping.amount).toBeUndefined();
    expect(missingAnswer(draft, SALES)).toEqual({ code: 'FIELD_NOT_MAPPED', field: 'amount' });
    const named = withColumn(answered(), 'itemName', 1, SALES);
    expect([named.mapping.itemCode?.column, named.mapping.itemName?.column]).toEqual([1, 1]);
    expect(withColumn(draft, 'costAmount', null, SALES).mapping.costAmount).toBeUndefined();
});

it('reads the currency and the VAT off a header nobody has answered for', () => {
    const file = fileOf(['Код', 'Дата', 'Количество', 'Всичко с ДДС, лв.'], ['A-1', '14.03.2025', '2', '10,50']);
    const draft = withColumn(withKind(emptyDraft('x.csv'), 'SALES_LINES', file), 'amount', 4, file);
    expect([draft.currency, draft.vatBasis]).toEqual(['BGN', 'INCLUDED']);
    expect(withColumn(withAnswers(draft, { currency: 'EUR' }, file), 'amount', 4, file).currency).toBe('EUR');
});

describe('a guessed currency or VAT', () => {
    const file = fileOf(['Код', 'Дата', 'Количество', 'Сума с ДДС, лв.', 'Сума без ДДС, EUR'], ['A-1', '14.03.2025', '2', '10,50', '4,47']);
    const guessed = () => withColumn(withKind(emptyDraft('x.csv'), 'SALES_LINES', file), 'amount', 4, file);

    it('goes with the column it was read off', () => {
        expect(withColumn(guessed(), 'amount', 5, file)).toMatchObject({ currency: 'EUR', vatBasis: 'EXCLUDED' });
        expect(withColumn(guessed(), 'amount', null, file)).toMatchObject({ currency: null, vatBasis: null });
    });

    it('stays once the person has said it, and the header that disagrees is named', () => {
        const said = withAnswers(guessed(), { currency: 'BGN', vatBasis: 'INCLUDED' }, file);
        const moved = withColumn(said, 'amount', 5, file);
        expect(moved).toMatchObject({ currency: 'BGN', vatBasis: 'INCLUDED' });
        expect(headersThatDiffer(moved)).toEqual({ currency: ['amount'], vatBasis: ['amount'] });
        expect(withKind(moved, 'PRICE_LIST', file).currency).toBe('BGN');
    });
});

it('keeps the answers when the file is looked at another way, and starts over when its columns are others', () => {
    const moved = fileOf(['Група', 'Код', 'Дата', 'Количество', 'Стойност'], ['Обувки', 'A-1', '14.03.2025', '2', '10,50']);
    const kept = onAnotherLook({ ...answered(), firstDataLine: 3 }, moved);
    expect(kept.mapping).toMatchObject({ itemCode: { column: 2 }, amount: { column: 5 } });
    expect([kept.currency, kept.firstDataLine]).toEqual(['EUR', null]);
    const other = fileOf(['SKU', 'Date', 'Qty', 'Amount'], ['A-1', '2025-03-14', '2', '10.50']);
    expect(onAnotherLook(answered(), other)).toMatchObject({ mapping: { itemCode: { column: 1 }, amount: { column: 4 } }, dayFormat: 'yyyy-mm-dd', currency: 'EUR', ...YEAR });
});

describe('the days', () => {
    it('are asked for when the sample fits two ways, and offered all when it fits none', () => {
        const two = fileOf(['Код', 'Дата', 'Количество', 'Стойност'], ['A-1', '03/04/2025', '2', '10,50']);
        const draft = answered(two);
        expect(dayFormatsOf(draft, two)).toEqual(['dd/mm/yyyy', 'mm/dd/yyyy']);
        expect(missingAnswer(draft, two)).toEqual({ code: 'DAY_FORMAT_NEEDED' });
        expect(missingAnswer({ ...draft, dayFormat: 'dd/mm/yyyy' }, two)).toBeNull();
        const none = fileOf(['Код', 'Дата', 'Количество', 'Стойност'], ['A-1', 'март', '2', '10,50']);
        expect(dayFormatsOf(answered(none), none)).toHaveLength(4);
        expect(dayFormatsOf(answered(), SALES)).toEqual(['dd.mm.yyyy']);
    });

    it('of a workbook that has them as days are not asked for', () => {
        const book = lookedAt(['Код', 'Дата', 'Количество', 'Стойност'], [{ line: 2, cells: ['A-1', '2025-03-14', '2', '10.5'], types: ['text', 'day', 'number', 'number'] }], null);
        const draft = { ...answered(), dayFormat: null };
        expect(dayFormatsOf(draft, book)).toEqual([]);
        expect(missingAnswer(draft, book)).toBeNull();
        expect(declarationOf({ ...draft, dayFormat: 'dd.mm.yyyy' }, book)!.reading.dayFormat).toBeNull();
    });
});

describe('a number that can be read in two ways', () => {
    const file = fileOf(['Код', 'Дата', 'Количество', 'Стойност'], ['A-1', '14.03.2025', '2', '1,234']);
    it('is asked about until somebody says', () => {
        expect(asksDecimals(answered(file), file)).toEqual([{ field: 'amount', example: '1,234' }]);
        expect(missingAnswer(answered(file), file)).toEqual({ code: 'DECIMAL_STYLE_NEEDED', field: 'amount' });
        expect(missingAnswer({ ...answered(file), decimalStyles: { amount: 'point' } }, file)).toBeNull();
    });

    it('is asked about in its own column, whatever another one shows', () => {
        const mixed = fileOf(['Код', 'Дата', 'Количество', 'Стойност'], ['A-1', '14.03.2025', '1.250', '10,50'], ['A-2', '14.03.2025', '2.500', '11,20']);
        const draft = answered(mixed);
        expect(draft.decimalStyles).toEqual({ amount: 'comma' });
        expect(missingAnswer(draft, mixed)).toEqual({ code: 'DECIMAL_STYLE_NEEDED', field: 'quantity' });
        const said = withAnswers(draft, { decimalStyles: { ...draft.decimalStyles, quantity: 'point' } }, mixed);
        expect(sampleLines(said, mixed, 1)[0]!.read).toMatchObject({ values: expect.arrayContaining(['1.25', '10.5']) });
        // Another column: what was said of the first is not said of it.
        expect(withColumn(said, 'quantity', null, mixed).decimalStyles).toEqual({ amount: 'comma' });
    });
});

describe('movements', () => {
    const base = (): ImportDraft => ({ ...withKind(emptyDraft('m.csv'), 'STOCK_MOVEMENTS', MOVES), ...YEAR });

    it('ask only for the columns their way of saying in and out needs', () => {
        expect(base().flowBy).toBe('COLUMNS');
        expect(fieldsToMap({ kind: 'STOCK_MOVEMENTS', flowBy: 'COLUMNS' })).not.toContain('quantity');
        expect(requiredFields({ kind: 'STOCK_MOVEMENTS', flowBy: 'TYPE' })).toEqual(expect.arrayContaining(['itemCode', 'onDate', 'quantity', 'movementType']));
        const byType = withFlowBy(base(), 'TYPE', MOVES);
        expect(byType.mapping.quantityIn).toBeUndefined();
        expect(withFlowBy(byType, 'COLUMNS', MOVES).mapping.quantityOut?.column).toBe(6);
    });

    it('need every type of the sample answered', () => {
        const draft = withColumn(withFlowBy(base(), 'TYPE', MOVES), 'quantity', 3, MOVES);
        expect(draft.types).toEqual([{ type: 'Приход', flow: 'IN' }, { type: 'Разход', flow: 'OUT' }, { type: 'Специално', flow: null }]);
        expect(missingAnswer(draft, MOVES)).toEqual({ code: 'TYPES_NEEDED' });
        const done = { ...draft, types: withTypes([{ type: 'специално', flow: 'IN' }], draft.types) };
        expect(missingAnswer(done, MOVES)).toBeNull();
        expect(sampleLines(done, MOVES, 2).map(({ read }) => 'values' in read && read.values.slice(2, 4))).toEqual([['IN', '2'], ['OUT', '-1']]);
    });

    it('wait for the person where what goes out has both signs, and follow the types until then', () => {
        const both = fileOf(['Код', 'Дата', 'Количество', 'Вид движение'], ['A-1', '14.03.2025', '5', 'Продажба'], ['A-1', '15.03.2025', '-1', 'Продажба'], ['A-1', '16.03.2025', '-3', 'Липса']);
        const draft = { ...withKind(emptyDraft('m.csv'), 'STOCK_MOVEMENTS', both), ...YEAR };
        const typed = withAnswers(draft, { types: withTypes([{ type: 'Липса', flow: 'OUT' }], draft.types) }, both);
        expect(missingAnswer(typed, both)).toEqual({ code: 'OUT_WRITTEN_NEEDED' });
        expect(outSigns(typed, both)).toEqual({ negative: 2, positive: 1 });
        expect(missingAnswer(withAnswers(typed, { outWritten: 'NEGATIVE' }, both), both)).toBeNull();

        const only = withAnswers(draft, { types: [{ type: 'Продажба', flow: 'IN' }, { type: 'Липса', flow: 'OUT' }] }, both);
        expect(only.outWritten).toBe('NEGATIVE');
        // Once said, it no longer follows them.
        expect(withAnswers(withAnswers(only, { outWritten: 'POSITIVE' }, both), { types: only.types }, both).outWritten).toBe('POSITIVE');
        // Nothing goes out: there is nothing to ask.
        const none = withAnswers(draft, { types: [{ type: 'Продажба', flow: 'IN' }, { type: 'Липса', flow: 'IN' }] }, both);
        expect(missingAnswer(none, both)).toBeNull();
    });

    it('forget the types of another column', () => {
        const draft = withFlowBy(base(), 'TYPE', MOVES);
        expect(withColumn(draft, 'movementType', 1, MOVES).types.map(({ type }) => type)).toEqual(['A-1']);
    });
});

it('starts from an earlier try, and keeps what it said although the first rows show less', () => {
    const file = fileOf(['Код', 'Дата', 'Количество', 'Стойност'], ['A-1', '14.03.2025', '2', '10']);
    const earlier = {
        datasetKind: 'SALES_LINES',
        label: 'Продажби',
        currency: 'BGN',
        vatBasis: 'EXCLUDED' as const,
        period: { start: '2025-01-01', end: '2025-06-30' },
        mapping: { itemCode: { column: 1, header: 'Код' }, onDate: { column: 2, header: 'Дата' }, quantity: { column: 3, header: 'Количество' }, amount: { column: 4, header: 'Стойност' } },
        reading: { csv: null, headerLine: 1, firstDataLine: null, lastDataLine: 90, decimalStyles: { amount: 'comma' as const }, dayFormat: 'dd.mm.yyyy' as const, daysConfirmed: false, flow: null, returnAmounts: 'POSITIVE' as const, leaveOutOtherPeriods: true, totalsAreItems: false },
        failureCode: 'ROWS_REFUSED',
    };
    const draft = draftFromEarlier(earlier, 'SALES_LINES', file);
    expect(draft).toMatchObject({ label: 'Продажби', currency: 'BGN', decimalStyles: { amount: 'comma' }, signedAmounts: 'POSITIVE', leaveOutOtherPeriods: true, lastDataLine: 90, periodEnd: '2025-06-30' });
    expect(missingAnswer(draft, file)).toBeNull();

    // What only the whole file showed is asked now, though the first rows do not show it.
    const found = draftFromEarlier({ ...earlier, reading: { ...earlier.reading, decimalStyles: {} } }, 'SALES_LINES', file, { numbers: { quantity: '1,234' }, totals: true });
    expect(asksDecimals(found, file)).toEqual([{ field: 'quantity', example: '1,234' }]);
    expect(asksTotals(found, file)).toBe(true);
    expect(missingAnswer(found, file)).toEqual({ code: 'DECIMAL_STYLE_NEEDED', field: 'quantity' });
    const days = draftFromEarlier({ ...earlier, failureCode: 'DAYS_MAY_BE_SWAPPED' }, 'SALES_LINES', file);
    expect(missingAnswer(days, file)).toEqual({ code: 'DAYS_TO_CONFIRM' });
    expect(declarationOf({ ...days, daysConfirmed: true }, file)!.reading.daysConfirmed).toBe(true);
});

it('asks to compare the days of a workbook that holds them as days and as text', () => {
    const headers = ['Код', 'Дата', 'Количество', 'Стойност'];
    const bookOf = (...days: [string, 'day' | 'text'][]) => {
        const rows = days.map(([day, type], i) => ({ line: i + 2, cells: ['A-1', day, '2', '10.5'], types: ['text' as const, type, 'number' as const, 'number' as const] }));
        return lookedAt(headers, rows, null);
    };
    const doubtful = bookOf(['2025-04-03', 'day'], ['13/04/2025', 'text']);
    const draft = answered(doubtful);
    expect(draft.dayFormat).toBe('dd/mm/yyyy');
    expect(daysOfTwoKinds(draft, doubtful)).toEqual([{ field: 'onDate', header: 'Дата', ownDays: 1, texts: 1, mayBeSwapped: true }]);
    expect(missingAnswer(draft, doubtful)).toEqual({ code: 'DAYS_TO_CONFIRM' });
    expect(missingAnswer(withAnswers(draft, { daysConfirmed: true }, doubtful), doubtful)).toBeNull();
    // A real day after the 12th: Excel read them the right way.
    const sound = bookOf(['2025-04-23', 'day'], ['13/04/2025', 'text']);
    expect(missingAnswer(answered(sound), sound)).toBeNull();
});
