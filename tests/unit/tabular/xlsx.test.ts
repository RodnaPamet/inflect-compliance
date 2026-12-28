/** Reading an .xlsx: files real programs wrote, then what a cell can be, one at a time. */
import { openTabular } from '@/lib/tabular';
import { daySerialToIso, isDayFormat, plainDecimal, SharedStrings } from '@/lib/tabular/xlsx';

import { readAll, readRows, realWorkbook, sheetXml, streamOf, textRow, workbook } from '../../helpers/xlsx-parts';

/** Date styles: 0 plain, 1 a built-in day, 2 dd.mm.yyyy, 3 a time. */
const STYLES =
    '<numFmts count="1"><numFmt numFmtId="164" formatCode="dd\\.mm\\.yyyy"/></numFmts><cellStyleXfs><xf numFmtId="14"/></cellStyleXfs>' +
    '<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="20"/></cellXfs>';

/** The first data row of a sheet under a five-column header. */
async function cellsOf(cells: string, more: Parameters<typeof workbook>[0] = {}) {
    const { rows } = await readRows(workbook({ sheets: [{ name: 'S', data: `${textRow(1, 'a', 'b', 'c', 'd', 'e')}<row r="2">${cells}</row>` }], styles: STYLES, ...more }));
    return rows[1]!;
}

describe('files real programs wrote', () => {
    const HEADER = ['Код', 'Наименование', 'Количество', 'Ед. цена', 'Дата', 'Активен', 'Стойност', 'Бележка', 'Час'];

    it('reads one saved by LibreOffice, with its formulas calculated', async () => {
        const { file, rows, stats } = await readRows(realWorkbook('libreoffice.xlsx'), { headerLine: 3 });
        expect(file.sheets).toEqual([{ index: 0, name: 'Корица', hidden: true }, { index: 1, name: 'Наличности', hidden: false }]);
        expect(rows).toEqual([
            { line: 3, cells: HEADER, types: HEADER.map(() => 'text') },
            {
                line: 4,
                cells: ['А-001', 'Гайка М8 <цинк> & "к-т"', '12.5', '1.1', '2025-12-31', 'TRUE', '13.75', '=не е формула', '0.5'],
                types: ['text', 'text', 'number', 'number', 'day', 'boolean', 'number', 'text', 'number'],
            },
            {
                line: 5,
                cells: ['0007', ' водещ интервал', '-3', '1234567.891', '2024-02-29', 'FALSE', '-3703703.673', 'два\nреда', ''],
                types: ['text', 'text', 'number', 'number', 'day', 'boolean', 'number', 'text', 'empty'],
            },
            {
                line: 6,
                cells: ['Б-2', 'скрит ред', '0.0000001', '100000000000000000000', '1900-03-01', 'TRUE', '#DIV/0!', '', ''],
                types: ['text', 'text', 'number', 'number', 'day', 'boolean', 'error', 'empty', 'empty'],
                hidden: true,
                issues: [{ code: 'CELL_ERROR', column: 7 }],
            },
        ]);
        expect(stats).toEqual({ rows: 3, hiddenRows: 1, rowsWithIssues: 1 });
    });

    it('reports every formula of one openpyxl wrote, which calculates none', async () => {
        const { rows, stats } = await readRows(realWorkbook('openpyxl.xlsx'), { headerLine: 3 });
        expect(rows.slice(1).map((r) => [r.cells[6], r.types![6], r.issues])).toEqual(Array(3).fill(['', 'empty', [{ code: 'FORMULA_NOT_CALCULATED', column: 7 }]]));
        expect(stats.rowsWithIssues).toBe(3);
        // Everything but the formulas is what LibreOffice read out of it.
        const saved = await readRows(realWorkbook('libreoffice.xlsx'), { headerLine: 3 });
        const others = (cells: string[]) => cells.filter((_, i) => i !== 6);
        expect(rows.map((r) => others(r.cells))).toEqual(saved.rows.map((r) => others(r.cells)));
    });

    it('reports every formula of one XlsxWriter wrote, which stores 0 for each', async () => {
        const { rows } = await readRows(realWorkbook('xlsxwriter.xlsx'));
        const issues = [{ code: 'FORMULA_NOT_CALCULATED', column: 4 }];
        expect(rows.slice(1)).toEqual([
            { line: 2, cells: ['А-1', '12.5', '1.1', ''], types: ['text', 'number', 'number', 'empty'], issues },
            { line: 3, cells: ['А-2', '3', '250', ''], types: ['text', 'number', 'number', 'empty'], issues },
        ]);
    });

    it.each([
        ['old-format.xls', 'TABULAR_XLS_NOT_SUPPORTED'],
        ['password.xlsx', 'TABULAR_PASSWORD_PROTECTED'],
    ] as const)('refuses %s by name', async (name, code) => {
        expect(await readAll(realWorkbook(name))).toBe(code);
    });
});

it('says how many digits a number is shown with, where its format is only zeros', async () => {
    const styles = '<numFmts count="2"><numFmt numFmtId="165" formatCode="00000"/><numFmt numFmtId="166" formatCode="0.00"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="165"/><xf numFmtId="166"/></cellXfs>';
    const row = await cellsOf('<c s="1"><v>123</v></c><c s="2"><v>123</v></c><c><v>123</v></c>', { styles });
    // The number itself is as it was: only a code is read as it is shown.
    expect(row).toMatchObject({ cells: ['123', '123', '123', '', ''], zeroFilled: { 0: 5 } });
});

it('says of an empty sheet that the sheet is empty', async () => {
    expect(await readAll(workbook({ sheets: [{ name: 'S', data: '' }] }))).toBe('TABULAR_SHEET_EMPTY');
});

describe('sheets', () => {
    const sheets = [
        { name: 'Скрит', data: textRow(1, 'x') + textRow(2, '1'), state: 'veryHidden' },
        { name: 'Първи', data: textRow(1, 'x') + textRow(2, '2') },
        { name: 'Втори', data: textRow(1, 'x') + textRow(2, '3') },
    ];
    const second = async (options: { sheet?: string | number }) => (await readRows(workbook({ sheets }), options)).rows[1]!.cells[0];

    it('takes the first that is not hidden, one by name, or one by index', async () => {
        expect([await second({}), await second({ sheet: 'Втори' }), await second({ sheet: 0 })]).toEqual(['2', '3', '1']);
        expect(await readAll(workbook({ sheets }), { sheet: 'Липсва' })).toBe('TABULAR_SHEET_NOT_FOUND');
        expect(await readAll(new TextEncoder().encode('a\n1\n'), { sheet: 'x' })).toBe('TABULAR_SHEET_NOT_FOUND');
    });

    it('reads one open workbook more than once, two sheets at a time', async () => {
        const file = await openTabular(streamOf(workbook({ sheets })));
        const [a, b] = [file.rows({ sheet: 1 })[Symbol.asyncIterator](), file.rows({ sheet: 2 })[Symbol.asyncIterator]()];
        await a.next();
        await b.next();
        expect([(await a.next()).value.cells, (await b.next()).value.cells]).toEqual([['2'], ['3']]);
        await a.return!();
        await b.return!();
        await file.close();
    });

    it('leaves out a chart sheet, and reads a workbook in the strict form with prefixed names', async () => {
        const main = 'http://purl.oclc.org/ooxml/spreadsheetml/main';
        const rel = 'http://purl.oclc.org/ooxml/officeDocument/relationships';
        const bytes = workbook({
            parts: [
                { name: '_rels/.rels', text: `<Relationships><Relationship Id="a" Type="${rel}/officeDocument" Target="/book/wb.xml"/></Relationships>` },
                { name: 'book/wb.xml', text: `<x:workbook xmlns:x="${main}" xmlns:q="${rel}"><x:sheets><x:sheet name="Chart" sheetId="1" q:id="c"/><x:sheet name="Data" sheetId="2" q:id="d"/></x:sheets></x:workbook>` },
                { name: 'book/_rels/wb.xml.rels', text: `<Relationships><Relationship Id="c" Type="${rel}/chartsheet" Target="chart.xml"/><Relationship Id="d" Type="${rel}/worksheet" Target="../book/./Data.xml"/></Relationships>` },
                { name: 'book/data.xml', text: `<x:worksheet xmlns:x="${main}"><x:sheetData><x:row><x:c t="inlineStr"><x:is><x:t>a</x:t></x:is></x:c></x:row><x:row><x:c><x:v>5</x:v></x:c></x:row></x:sheetData></x:worksheet>` },
            ],
        });
        const { file, rows } = await readRows(bytes);
        expect(file.sheets).toEqual([{ index: 0, name: 'Data', hidden: false }]);
        expect(rows.map((r) => [r.line, r.cells[0]])).toEqual([[1, 'a'], [2, '5']]);
    });
});

describe('cells', () => {
    it('reads shared, rich, inline and formula text as written', async () => {
        const row = await cellsOf(
            '<c r="A2" t="s"><v>0</v></c><c r="B2" t="s"><v>1</v></c><c r="C2" t="inlineStr"><is><r><t>on</t></r><r><t>e</t></r></is></c><c r="D2" t="str"><f>A1</f><v>a&amp;b&#x416;_x000D_</v></c><c r="E2" t="str"><f>""</f><v></v></c>',
            { strings: '<si><t xml:space="preserve"> =1+1 </t></si><si><r><rPr><b/></rPr><t>two </t></r><r><t><![CDATA[<runs>]]></t></r><rPh sb="0" eb="1"><t>reading aid</t></rPh></si>' },
        );
        expect(row.cells).toEqual([' =1+1 ', 'two <runs>', 'one', 'a&bЖ\r', '']);
        expect(row.types).toEqual(['text', 'text', 'text', 'text', 'text']);
        expect(row.issues).toBeUndefined();
    });

    it('puts a cell in its column and leaves the gaps empty, whatever their formatting', async () => {
        const row = await cellsOf('<c r="B2" s="1"/><c r="C2"><v>7</v></c><c r="ZZ2" s="1"/>');
        expect(row).toEqual({ line: 2, cells: ['', '', '7', '', ''], types: ['empty', 'empty', 'number', 'empty', 'empty'] });
    });

    it('reports an error cell, a formula with no stored value and a number that is none, each by its cell', async () => {
        const row = await cellsOf('<c r="A2" t="e"><f>1/0</f><v>#DIV/0!</v></c><c r="B2"><f>A1</f></c><c r="C2"><f>A1</f><v>3</v></c><c r="D2"><v>1.2.3</v></c>');
        expect(row.cells).toEqual(['#DIV/0!', '', '3', '1.2.3', '']);
        expect(row.issues).toEqual([{ code: 'CELL_ERROR', column: 1 }, { code: 'FORMULA_NOT_CALCULATED', column: 2 }, { code: 'CELL_NOT_A_NUMBER', column: 4 }]);
    });

    it('takes no formula result from a workbook that says to work them out again, and every other cell as it is', async () => {
        const cells = '<c r="A2"><f>B2*2</f><v>0</v></c><c r="B2"><v>0</v></c><c r="C2"><f>B2+7</f><v>7</v></c><c r="D2" t="str"><f>""</f><v></v></c>';
        const row = await cellsOf(cells, { calcPr: 'calcId="1" fullCalcOnLoad="1"' });
        expect(row.cells).toEqual(['', '0', '', '', '']);
        expect(row.issues).toEqual([1, 3, 4].map((column) => ({ code: 'FORMULA_NOT_CALCULATED', column })));
        // A zero somebody calculated is a zero.
        const saved = await cellsOf(cells, { calcPr: 'calcId="191029" fullCalcOnLoad="0"' });
        expect([saved.cells, saved.issues]).toEqual([['0', '0', '7', '', ''], undefined]);
    });

    it('reads inline text whether its type or its place says so, and loses neither', async () => {
        const row = await cellsOf('<c r="A2" t="inlineStr"><v>in v</v></c><c r="B2"><is><t>no type</t></is></c><c r="C2" t="inlineStr"><is><t>as it should</t><rPh sb="0" eb="1"><t>aid</t></rPh></is></c><c r="D2"><v>4</v></c>');
        expect(row).toEqual({ line: 2, cells: ['in v', 'no type', 'as it should', '4', ''], types: ['text', 'text', 'text', 'number', 'empty'] });
    });

    it('reads days by style in the 1900 and the 1904 system, and a time as a number', async () => {
        const cells = '<c r="A2" s="1"><v>46022</v></c><c r="B2" s="2"><v>46022.75</v></c><c r="C2" s="3"><v>0.75</v></c><c r="D2" t="d" s="1"><v>2026-03-01T10:00:00</v></c><c r="E2" s="1"><v>-1</v></c>';
        const row = await cellsOf(cells);
        expect(row.cells).toEqual(['2025-12-31', '2025-12-31', '0.75', '2026-03-01', '-1']);
        expect(row.types).toEqual(['day', 'day', 'number', 'day', 'number']);
        expect(row.issues).toEqual([{ code: 'DATE_OUT_OF_RANGE', column: 5 }]);
        expect((await cellsOf(cells, { workbookPr: 'date1904="1"' })).cells[0]).toBe('2030-01-01');
    });

    it('takes a merged cell where it was written', async () => {
        const data = `${textRow(1, 'a', 'b')}<row r="2"><c r="A2"><v>1</v></c><c r="B2"/></row><row r="3"><c r="B3"><v>2</v></c></row>`;
        const bytes = workbook({ parts: [{ name: 'xl/worksheets/sheet1.xml', text: sheetXml(data).replace('</worksheet>', '<mergeCells count="1"><mergeCell ref="A2:A3"/></mergeCells></worksheet>') }] });
        expect((await readRows(bytes)).rows.map((r) => r.cells)).toEqual([['a', 'b'], ['1', ''], ['', '2']]);
    });

    it('cuts and reports text and rows over their limits', async () => {
        const data = textRow(1, 'a', 'b', 'c') + textRow(2, '123456', '2', '3') + `<row r="3"><c r="A3" t="s"><v>0</v></c></row>` + textRow(4, '1234', '1234', '1234') + textRow(5, '1', '2', '3', '4', '5');
        const { rows } = await readRows(workbook({ sheets: [{ name: 'S', data }], strings: '<si><t>1234567</t></si>' }), {}, { limits: { maxCellChars: 5, maxRowChars: 10, maxColumns: 3 } });
        expect(rows.slice(1).map((r) => [r.cells, r.issues])).toEqual([
            [['12345', '2', '3'], [{ code: 'CELL_TOO_LONG', column: 1 }]],
            [['12345', '', ''], [{ code: 'CELL_TOO_LONG', column: 1 }]],
            [['1234', '1234', ''], [{ code: 'ROW_TOO_LARGE' }]],
            [['1', '2', '3'], [{ code: 'ROW_TOO_LONG', column: 4 }]],
        ]);
    });

    it('stops at the row limit for a workbook', async () => {
        const bytes = workbook({ sheets: [{ name: 'S', data: textRow(1, 'a') + textRow(2, '1') + textRow(3, '2') }] });
        expect(await readAll(bytes, {}, { limits: { maxRows: { csv: 9, xlsx: 1 } } })).toBe('TABULAR_TOO_MANY_ROWS');
        expect((await readRows(bytes, {}, { limits: { maxRows: { csv: 0, xlsx: 2 } } })).stats.rows).toBe(2);
    });
});

describe('plainDecimal', () => {
    it.each([
        // As typed: the last digits are how a binary number prints.
        ['1.1000000000000001', '1.1'], ['0.30000000000000004', '0.3'], ['2.9999999999999996', '3'], ['1234567.8899999999', '1234567.89'], ['99999999999999.996', '100000000000000'],
        ['1E-3', '0.001'], ['1.5E+3', '1500'], ['-2.50', '-2.5'], ['0.0', '0'], ['-0', '0'], ['.5', '0.5'], ['+7', '7'],
        ['0.7999999999999999', '0.8'], ['434.9999999999999', '435'], ['9.999999999999999', '10'], ['1234567890123.4567', '1234567890123.46'],
        // Sixteen digits that are no print: rounding them would lose one.
        ['1234567890.123456', '1234567890.123456'], ['12345678901.23456', '12345678901.23456'], ['1234567890123.4500', '1234567890123.45'],
        // A whole number is somebody's number, however it is written: a barcode, a document.
        ['12345678901234567', '12345678901234567'], ['1234567890123456.0', '1234567890123456'], ['1.234567890123456E15', '1234567890123456'], ['1.2345678901234567E+20', '123456789012345670000'],
    ])('reads %s as %s', (stored, text) => {
        expect(plainDecimal(stored)).toBe(text);
    });

    it.each(['', '.', 'abc', '1,5', '1e', '1E+999', '0x1', 'NaN', '1 2'])('refuses %j', (stored) => {
        expect(plainDecimal(stored)).toBeNull();
    });
});

describe('daySerialToIso', () => {
    it.each([['1', '1900-01-01'], ['59', '1900-02-28'], ['60', null], ['61', '1900-03-01'], ['0', null], ['0.5', null], ['45351.6041', '2024-02-29'], ['2958465', '9999-12-31'], ['2958466', null], ['-3', null]])(
        'reads %s in the 1900 system as %s',
        (serial, day) => {
            expect(daySerialToIso(serial, false)).toBe(day);
        },
    );

    it('reads the 1904 system from its own first day', () => {
        expect([daySerialToIso('0', true), daySerialToIso('60', true), daySerialToIso('2957003', true), daySerialToIso('2957004', true)]).toEqual(['1904-01-01', '1904-03-01', '9999-12-31', null]);
    });
});

describe('isDayFormat', () => {
    it.each<[string, boolean]>([
        ['dd.mm.yyyy', true], ['d/m/yy h:mm', true], ['mmm', true], ['[$-402]d mmmm yyyy "г.";@', true], ['yyyy\\-mm\\-dd', true],
        ['h:mm:ss', false], ['mm:ss.0', false], ['[h]:mm', false], ['General', false], ['#,##0.00', false], ['#,##0.00 "дни"', false], ['0 "days"', false], ['[Red]-0.00', false], ['#,##0.00 USD', false], ['@', false], ['0.00E+00', false],
    ])('%s: %s', (code, day) => {
        expect(isDayFormat(164, code)).toBe(day);
    });

    it('knows the built-in ones, and lets a file spell one out again', () => {
        expect([0, 4, 14, 17, 18, 22, 45, 49].map((id) => isDayFormat(id, undefined))).toEqual([false, false, true, true, false, true, false, false]);
        expect(isDayFormat(14, '0.00')).toBe(false);
    });
});

describe('SharedStrings', () => {
    it('keeps more text than one segment, in order', () => {
        const strings = new SharedStrings(64 * 1024 * 1024);
        const text = (i: number) => `${i}-Ж`.padEnd(100, 'я');
        for (let i = 0; i < 70_000; i++) strings.add(text(i), i % 2 === 1);
        for (const i of [0, 1, 20_000, 65_535, 65_536, 69_999]) expect(strings.get(i)).toEqual({ text: text(i), cut: i % 2 === 1 });
        expect([strings.get(70_000), strings.get(-1)]).toEqual([undefined, undefined]);
    });

    it('takes the memory of the text it holds, and keeps it as that grows', () => {
        const strings = new SharedStrings(64 * 1024 * 1024);
        const outsideTheHeap = () => process.memoryUsage().arrayBuffers;
        const before = outsideTheHeap();
        strings.add('name', false);
        // A whole segment and a whole index are over four megabytes, and most workbooks hold a few names.
        expect(outsideTheHeap() - before).toBeLessThan(64 * 1024);

        // One that is larger than the first segment, then more than the first index counts.
        const long = 'д'.repeat(200_000);
        strings.add(long, true);
        for (let i = 0; i < 1_000; i++) strings.add(`n${i}`, false);
        expect([0, 1, 2, 255, 256, 1_001].map((i) => strings.get(i)!.text)).toEqual(['name', long, 'n0', 'n253', 'n254', 'n999']);
    });
});
