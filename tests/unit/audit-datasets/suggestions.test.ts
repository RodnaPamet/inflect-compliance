/**
 * What is proposed for a client's file (Infleqt Audit 6b): the columns from
 * their headers, and the way of writing numbers, days and movements from the
 * first lines. A thing that could be two things proposes nothing.
 */
import type { TabularRow } from '@/lib/tabular/types';
import { DATASET_KINDS, type DatasetKind } from '@/lib/audit-datasets/kinds';
import { HEADER_DICTIONARY, carryOver, fillIn, headerKeyText, headersAgainst, moneyHints, normaliseHeader, suggestMapping } from '@/lib/audit-datasets/header-suggestions';
import { mappableFields } from '@/lib/audit-datasets/reading';
import { columnFacts, proposeReading, suggestFlow, type EarlierReading } from '@/lib/audit-datasets/sample-reading';

const proposed = (kind: DatasetKind, headers: string[]) => Object.fromEntries(Object.entries(suggestMapping(kind, headers)).map(([field, { column }]) => [field, column]));

describe('columns by their headers', () => {
    it('reads a Bulgarian and an English export', () => {
        expect(proposed('SALES_LINES', ['Дата', 'Фактура №', 'Код', 'Наименование', 'К-во', 'Ед. цена', 'Стойност, лв.', 'Клиент'])).toEqual({ onDate: 1, docNo: 2, itemCode: 3, itemName: 4, quantity: 5, unitPrice: 6, amount: 7 });
        expect(proposed('SALES_LINES', ['Posting Date', 'Invoice No.', 'SKU', 'Description', 'Qty', 'Net amount (EUR)', 'COGS'])).toEqual({ onDate: 1, docNo: 2, itemCode: 3, itemName: 4, quantity: 5, amount: 6, costAmount: 7 });
        expect(proposed('STOCK_MOVEMENTS', ['Код на артикул', 'Дата', 'Приход', 'Разход', 'Вид движение', 'Склад'])).toEqual({ itemCode: 1, onDate: 2, quantityIn: 3, quantityOut: 4, movementType: 5, warehouse: 6 });
    });

    it('takes a price for what it is in each kind', () => {
        const headers = ['Код', 'Ед. цена'];
        expect(proposed('PRICE_LIST', headers)).toEqual({ itemCode: 1, unitPrice: 2 });
        expect(proposed('STOCK_LIST', headers)).toEqual({ itemCode: 1, unitCost: 2 });
    });

    it('prefers the whole header, then one that begins with the words, and proposes nothing for two', () => {
        expect(proposed('STOCK_LIST', ['Код', 'Количество', 'Количество резервирано'])).toMatchObject({ quantity: 2 });
        expect(proposed('STOCK_LIST', ['Код', 'Количество 31.12.2025'])).toMatchObject({ quantity: 2 });
        expect(proposed('STOCK_LIST', ['Код', 'Количество A', 'Количество B'])).toEqual({ itemCode: 1 });
        expect(proposed('STOCK_LIST', ['Код', 'Стойност', 'Стойност'])).toEqual({ itemCode: 1 });
    });

    it('holds only fields its kind has, and no word twice', () => {
        for (const kind of DATASET_KINDS) {
            const fields = Object.keys(HEADER_DICTIONARY[kind]);
            expect(fields.filter((field) => !(mappableFields(kind) as string[]).includes(field))).toEqual([]);
            const words = Object.values(HEADER_DICTIONARY[kind]).flatMap((list) => list!.map(normaliseHeader));
            expect(words.filter((word, i) => word === '' || words.indexOf(word) !== i)).toEqual([]);
        }
    });

    it.each(DATASET_KINDS)('knows each word of %s, as it is and in capitals', (kind) => {
        const wrong = Object.entries(HEADER_DICTIONARY[kind]).flatMap(([field, words]) =>
            words!.flatMap((word) => [word, word.toUpperCase()].filter((header) => proposed(kind, [header])[field] !== 1).map((header) => [field, header])),
        );
        expect(wrong).toEqual([]);
    });

    it('knows the same headers again, whatever the case and the currency at their end', () => {
        expect(headerKeyText(['Код', 'Стойност (лв.)'])).toBe(headerKeyText([' КОД ', 'стойност, EUR']));
        expect(headerKeyText(['Код', 'Цена'])).not.toBe(headerKeyText(['Цена', 'Код']));
    });

    it('carries an earlier choice to where its header is now, and fills the rest', () => {
        const last = { itemCode: { column: 1, header: 'Шифър' }, quantity: { column: 2, header: 'Бр.' } };
        const headers = ['Бр.', 'Дата', 'Шифър', 'Код'];
        const carried = carryOver(last, headers);
        expect(carried).toEqual({ itemCode: { column: 3, header: 'Шифър' }, quantity: { column: 1, header: 'Бр.' } });
        expect(fillIn(carried, suggestMapping('SALES_LINES', headers))).toEqual({ ...carried, onDate: { column: 2, header: 'Дата' } });
    });

    it('reads the currency and VAT only where the money headers agree', () => {
        const hints = (...headers: string[]) => moneyHints({ amount: { column: 1, header: headers[0]! }, ...(headers[1] ? { unitPrice: { column: 2, header: headers[1] } } : {}) });
        expect(hints('Стойност без ДДС, лв.')).toEqual({ currency: 'BGN', vatBasis: 'EXCLUDED' });
        expect(hints('Total incl. VAT (EUR)')).toEqual({ currency: 'EUR', vatBasis: 'INCLUDED' });
        expect(hints('Сума с ДДС, лв.', 'Цена без ДДС, €')).toEqual({ currency: null, vatBasis: null });
        // The Albanian lek and the Turkish lira are codes too, but these are words.
        expect(hints('Total all', 'Try price')).toEqual({ currency: null, vatBasis: null });
    });

    it('names the columns that say something else than was chosen', () => {
        const mapping = { unitPrice: { column: 1, header: 'Цена, лв. с ДДС' }, amount: { column: 2, header: 'Сума' }, costAmount: { column: 3, header: 'Себестойност EUR без ДДС' } };
        expect(headersAgainst(mapping, { currency: 'EUR', vatBasis: 'EXCLUDED' })).toEqual({ currency: ['unitPrice'], vatBasis: ['unitPrice'] });
        expect(headersAgainst(mapping, { currency: null, vatBasis: null })).toEqual({ currency: [], vatBasis: [] });
    });
});

describe('the way it is written', () => {
    const HEADERS = ['Код', 'Дата', 'Количество', 'Стойност', 'Вид движение'];
    const read = (kind: DatasetKind, lines: string[][], earlier: EarlierReading = null, types?: TabularRow['types']) => {
        const rows = lines.map((cells, i): TabularRow => ({ line: i + 2, cells, ...(types ? { types } : {}) }));
        const headers = HEADERS.slice(0, lines[0]!.length);
        const facts = headers.map((header, i) => columnFacts(rows, i + 1, header));
        return { ...proposeReading(kind, suggestMapping(kind, headers), rows, facts, earlier), facts };
    };

    it('is proposed only where the lines prove it', () => {
        expect(read('SALES_LINES', [['A', '14.03.2025', '1', '1 234,50']])).toMatchObject({ decimalStyles: { amount: 'comma' }, askDecimals: [], dayFormat: 'dd.mm.yyyy' });
        expect(read('SALES_LINES', [['A', '03/04/2025', '1,234', '5']])).toMatchObject({ decimalStyles: {}, askDecimals: ['quantity'], dayFormat: null, dayFormats: expect.arrayContaining(['dd/mm/yyyy', 'mm/dd/yyyy']) });
        expect(read('SALES_LINES', [['A', '03/04/2025', '1,234', '5'], ['A', '30/04/2025', '1', '2.5']])).toMatchObject({ decimalStyles: { amount: 'point' }, askDecimals: ['quantity'], dayFormat: 'dd/mm/yyyy' });
    });

    it('is what it was last time, unless the lines show something else', () => {
        const earlier = { decimalStyles: { quantity: 'comma', amount: 'comma' }, dayFormat: 'mm/dd/yyyy', flow: null, returnAmounts: 'POSITIVE' } as const;
        expect(read('SALES_LINES', [['A', '03/04/2025', '1,234', '5']], earlier)).toMatchObject({ decimalStyles: { quantity: 'comma' }, dayFormat: 'mm/dd/yyyy', returnAmounts: 'POSITIVE' });
        expect(read('SALES_LINES', [['A', '30/04/2025', '-1', '-5.25']], earlier)).toMatchObject({ decimalStyles: { amount: 'point' }, dayFormat: 'dd/mm/yyyy', returnAmounts: 'SIGNED' });
    });

    it('asks nothing of a workbook’s own days and numbers', () => {
        // One date that does not exist hides neither the format nor itself: the check refuses its row.
        expect(read('SALES_LINES', [['A', '31.02.2025', '1', '5'], ['A', '14.03.2025', '1', '5'], ['A', '15.03.2025', '1', '5']])).toMatchObject({ dayFormat: 'dd.mm.yyyy', dayFormats: [] });
        // Half of them one way and half another: nobody knows.
        expect(read('SALES_LINES', [['A', '14.03.2025', '1', '5'], ['A', '2025-03-15', '1', '5']])).toMatchObject({ dayFormat: null, dayFormats: [] });
        expect(read('SALES_LINES', [['A', '2025-03-14', '1.234', '5']], null, ['text', 'day', 'number', 'number'])).toMatchObject({ dayFormat: null, dayFormats: [], askDecimals: [] });
    });

    it('proposes how movements go', () => {
        expect(read('STOCK_MOVEMENTS', [['A', '14.03.2025', '-5', '10'], ['A', '14.03.2025', '5', '10']])).toMatchObject({ flow: { by: 'SIGN', amounts: 'POSITIVE' } });
        expect(read('STOCK_MOVEMENTS', [['A', '14.03.2025', '-5', '-10']])).toMatchObject({ flow: { by: 'SIGN', amounts: 'SIGNED' } });
        const typed = read('STOCK_MOVEMENTS', [['A', '14.03.2025', '-5', '-10', 'Продажба'], ['A', '14.03.2025', '5', '10', 'Ревизия']]);
        expect(typed).toMatchObject({ flow: { by: 'TYPE', types: [{ type: 'Продажба', flow: 'OUT' }], outWritten: 'NEGATIVE' }, movementTypes: [{ type: 'Продажба', flow: 'OUT' }, { type: 'Ревизия', flow: null }] });
        const again = read('STOCK_MOVEMENTS', [['A', '14.03.2025', '5', '10', 'Ревизия']], { decimalStyles: {}, dayFormat: null, returnAmounts: null, flow: { by: 'TYPE', outWritten: 'POSITIVE', types: [{ type: 'РЕВИЗИЯ', flow: 'IN' }, { type: 'Брак', flow: 'OUT' }] } });
        expect(again.flow).toEqual({ by: 'TYPE', outWritten: 'POSITIVE', types: [{ type: 'Ревизия', flow: 'IN' }, { type: 'Брак', flow: 'OUT' }] });
    });

    it('leaves the auditor to say what signs both ways mean', () => {
        const out = (quantity: string) => ['A', '14.03.2025', quantity, '10', 'Продажба'];
        expect(read('STOCK_MOVEMENTS', [out('5'), out('-1'), out('7')]).flow).toMatchObject({ outWritten: null });
        expect(read('STOCK_MOVEMENTS', [out('0')]).flow).toMatchObject({ outWritten: null });
        expect(read('SALES_LINES', [['A', '14.03.2025', '-1', '-5'], ['A', '14.03.2025', '-1', '5']])).toMatchObject({ returnAmounts: null });
        expect(read('SALES_LINES', [['A', '14.03.2025', '-1', '5']])).toMatchObject({ returnAmounts: 'POSITIVE' });
    });

    it('counts a workbook’s own days beside those typed as text', () => {
        const rows: TabularRow[] = [
            { line: 2, cells: ['2025-04-03'], types: ['day'] },
            { line: 3, cells: ['13/04/2025'], types: ['text'] },
            { line: 4, cells: [''], types: ['text'] },
        ];
        expect(columnFacts(rows, 1, 'Дата')).toMatchObject({ ownDays: 1, texts: 1, dayAbove12: false, dayFormats: ['dd/mm/yyyy'] });
    });

    it('keeps what the last file settled where this one’s first lines do not show it', () => {
        const last = (flow: NonNullable<EarlierReading>['flow']) => ({ decimalStyles: {}, dayFormat: null, returnAmounts: null, flow });
        const lines = [['A', '14.03.2025', '5', '10', 'Доставка']];
        expect(read('STOCK_MOVEMENTS', lines, last({ by: 'SIGN', amounts: 'POSITIVE' })).flow).toEqual({ by: 'SIGN', amounts: 'POSITIVE' });
        expect(read('STOCK_MOVEMENTS', lines, last({ by: 'TYPE', types: [], outWritten: 'NEGATIVE' })).flow).toMatchObject({ outWritten: 'NEGATIVE' });
        const shows = [['A', '14.03.2025', '5', '10', 'Продажба']];
        expect(read('STOCK_MOVEMENTS', shows, last({ by: 'TYPE', types: [], outWritten: 'NEGATIVE' })).flow).toMatchObject({ outWritten: 'POSITIVE' });
    });

    it('shows three values of a column and counts its blanks', () => {
        const { facts } = read('SALES_LINES', [['A', '14.03.2025', '1', ''], ['A', '14.03.2025', '2', ''], ['B', '14.03.2025', '3', '7'], ['C', '14.03.2025', '4', '8'], ['D', '14.03.2025', '5', '9']]);
        expect(facts[0]).toMatchObject({ samples: ['A', 'B', 'C'], filled: 5, blank: 0 });
        expect(facts[3]).toMatchObject({ samples: ['7', '8', '9'], filled: 3, blank: 2 });
    });

    it('knows the common movement types and guesses at no other', () => {
        expect(['Приход от доставка', 'Разход', 'Вътрешен трансфер', 'Начално салдо', 'Goods issue', 'Ревизия', 'Сторно', 'Отчет'].map(suggestFlow)).toEqual(['IN', 'OUT', 'TRANSFER', 'OPENING', 'OUT', null, null, null]);
    });
});
