/**
 * The import page's answers (Infleqt Audit 6b): what is filled in, what is still
 * missing, and what is sent.
 */
import { AuditDatasetStartSchema } from '@/app-layer/schemas/audit-dataset.schemas';
import {
    dayFormatsOf,
    declarationOf,
    draftFromEarlier,
    emptyDraft,
    fieldsToMap,
    labelFrom,
    missingAnswer,
    onAnotherLook,
    requiredFields,
    sampleLines,
    startBody,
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

/** A CSV file as a preview gives it. */
function fileOf(headers: string[], ...lines: string[][]): LookedAtFile {
    const rows = lines.map((cells, i) => ({ line: i + 2, cells }));
    const columns = headers.map((header, i) => columnFacts(rows, i + 1, header));
    return {
        csv: { encoding: 'utf-8', delimiter: ';' },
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
const answered = (file = SALES): ImportDraft => ({ ...withKind(emptyDraft('sales_2025.csv'), 'SALES_LINES', file), ...YEAR, currency: 'EUR', vatBasis: 'EXCLUDED' });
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
    expect(AuditDatasetStartSchema.parse(body)).toMatchObject({ datasetKind: 'SALES_LINES', label: 'sales', currency: 'BGN', reading: { dayFormat: 'dd.mm.yyyy', decimalStyle: 'comma', encoding: 'utf-8', delimiter: ';' } });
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
    expect(withColumn({ ...draft, currency: 'EUR' }, 'amount', 4, file).currency).toBe('EUR');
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
        const rows = [{ line: 2, cells: ['A-1', '2025-03-14', '2', '10.5'], types: ['text', 'day', 'number', 'number'] as const }];
        const headers = ['Код', 'Дата', 'Количество', 'Стойност'];
        const book = { ...fileOf(headers), csv: null, rows: rows.map((r) => ({ ...r, types: [...r.types] })), columns: headers.map((h, i) => columnFacts(rows.map((r) => ({ ...r, types: [...r.types] })), i + 1, h)) };
        const draft = { ...answered(), dayFormat: null };
        expect(dayFormatsOf(draft, book)).toEqual([]);
        expect(missingAnswer(draft, book)).toBeNull();
        expect(declarationOf({ ...draft, dayFormat: 'dd.mm.yyyy' }, book)!.reading.dayFormat).toBeNull();
    });
});

describe('a number that can be read in two ways', () => {
    const file = fileOf(['Код', 'Дата', 'Количество', 'Стойност'], ['A-1', '14.03.2025', '2', '1,234']);
    it('is asked about until somebody says', () => {
        expect(missingAnswer(answered(file), file)).toEqual({ code: 'DECIMAL_STYLE_NEEDED' });
        expect(missingAnswer({ ...answered(file), decimalStyle: 'point' }, file)).toBeNull();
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
        reading: { csv: null, headerLine: 1, firstDataLine: null, lastDataLine: 90, decimalStyle: 'comma' as const, dayFormat: 'dd.mm.yyyy' as const, flow: null, leaveOutOtherPeriods: true },
    };
    const draft = draftFromEarlier(earlier, 'SALES_LINES', file);
    expect(draft).toMatchObject({ label: 'Продажби', currency: 'BGN', decimalStyle: 'comma', leaveOutOtherPeriods: true, lastDataLine: 90, periodEnd: '2025-06-30' });
    expect(missingAnswer(draft, file)).toBeNull();
});
