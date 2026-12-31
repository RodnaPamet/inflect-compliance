/** The shared CSV reader: encoding, delimiter, records and what it reports, over streams. */
import { openTabular, type TabularRefusal } from '@/lib/tabular';
import { CSV_DELIMITERS, CsvRowReader, detectDelimiter, EncodingSniffer, parseDelimited } from '@/lib/tabular/csv-text';

import { readDelimitedPlainly } from '../../helpers/delimited-oracle';
import { holds, type Draw } from '../../helpers/pm-seeded-random';
import { readAll, readRows, streamOf } from '../../helpers/xlsx-parts';

const utf8 = (text: string) => new TextEncoder().encode(text);

/** Cyrillic А..я are 0xC0..0xFF in windows-1251; ASCII is itself. */
const win1251 = (text: string) => Uint8Array.from(text, (ch) => (ch >= 'А' && ch <= 'я' ? ch.charCodeAt(0) - 0x410 + 0xc0 : ch.charCodeAt(0)));

function utf16(text: string, order: 'le' | 'be'): Uint8Array {
    const bytes = Buffer.from(`\ufeff${text}`, 'utf16le');
    return order === 'le' ? bytes : bytes.swap16();
}

const cellsOf = (rows: Array<{ cells: string[] }>) => rows.map((r) => r.cells);

describe('encoding', () => {
    const text = 'Код;Име\nА1;Гайка\n';
    it.each([
        ['UTF-8', utf8(text), 'utf-8', true],
        ['UTF-8 with a mark', utf8(`\ufeff${text}`), 'utf-8', true],
        ['UTF-16 LE', utf16(text, 'le'), 'utf-16le', true],
        ['UTF-16 BE', utf16(text, 'be'), 'utf-16be', true],
        ['windows-1251', win1251(text), 'windows-1251', false],
    ])('reads %s', async (_name, bytes, encoding, encodingCertain) => {
        const { file, rows } = await readRows(bytes as Uint8Array);
        expect(file.csv).toMatchObject({ encoding, encodingCertain, delimiter: ';' });
        expect(cellsOf(rows)).toEqual([['Код', 'Име'], ['А1', 'Гайка']]);
    });

    it('reads windows-1252 as a guess', async () => {
        const { file, rows } = await readRows(Uint8Array.from(Buffer.from('id;name\n1;Müller\n', 'latin1')));
        expect(file.csv).toMatchObject({ encoding: 'windows-1252', encodingCertain: false });
        expect(rows[1]!.cells).toEqual(['1', 'Müller']);
    });

    it('tells windows-1251 from the only Cyrillic word, on the last line', async () => {
        const { file, rows } = await readRows(win1251(`id;name\n${'1;x\n'.repeat(40_000)}2;Гайка\n`));
        expect(file.csv!.encoding).toBe('windows-1251');
        expect(rows.at(-1)!.cells).toEqual(['2', 'Гайка']);
    });

    it('takes a named encoding, and refuses bytes that are not it', async () => {
        expect((await readRows(win1251(text), {}, { encoding: 'windows-1251' })).file.csv).toMatchObject({ encodingCertain: true });
        expect(await readAll(win1251(text), {}, { encoding: 'utf-8' })).toBe('TABULAR_ENCODING_MISMATCH');
    });

    it('refuses UTF-16 that ends in the middle of a character', async () => {
        expect(await readAll(utf16(text, 'le').subarray(0, -1))).toBe('TABULAR_ENCODING_MISMATCH');
    });
});

describe('damage in a UTF-8 file', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `А${i};Гайка номер ${i}\n`);
    const whole = Buffer.from(`Код;Име\n${lines.join('')}`);
    /** `whole` with the bytes at the start of data row `row` replaced. */
    const damaged = (row: number, bytes: number[]) => {
        const at = Buffer.byteLength(`Код;Име\n${lines.slice(0, row).join('')}`);
        return Buffer.concat([whole.subarray(0, at), Buffer.from(bytes), whole.subarray(at + 1)]);
    };
    const refusalOf = async (bytes: Uint8Array, options = {}) =>
        openTabular(streamOf(bytes, 7), options).then((file) => file.csv!.encoding, (err: { code: string; detail: object }) => [err.code, err.detail]);

    it.each([
        ['a byte UTF-8 does not have', damaged(20, [0xff]), 22],
        ['a character cut in half', damaged(3, []), 5],
        ['a character cut in half at the end', Buffer.concat([whole, Buffer.from([0xd0])]), 32],
    ])('is refused by name with its line, not read as another encoding: %s', async (_name, bytes, line) => {
        expect(await refusalOf(bytes)).toEqual(['TABULAR_ENCODING_MISMATCH', { line }]);
        // Named, or marked, it is the same file.
        expect(await refusalOf(bytes, { encoding: 'utf-8' })).toEqual(['TABULAR_ENCODING_MISMATCH', { line }]);
        expect(await refusalOf(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes]))).toEqual(['TABULAR_ENCODING_MISMATCH', { line }]);
    });

    it('says the line when the shape was given and nothing inspected the file', async () => {
        const refused = async (bytes: Uint8Array, pieces?: number) => {
            const csvShape = { encoding: 'utf-8' as const, encodingCertain: true, bomLength: 0, delimiter: ';' as const, delimiterCertain: true, separatorLine: false, bytes: bytes.length };
            let opened = 0;
            const file = await openTabular(() => (opened++, streamOf(bytes, pieces)()), { csvShape });
            try {
                for await (const _ of file.rows());
            } catch (err) {
                return { code: (err as TabularRefusal).code, line: (err as TabularRefusal).detail.line, opened };
            }
            return null;
        };
        // Once to tell what it is, once for its rows.
        const at = (line: number) => ({ code: 'TABULAR_ENCODING_MISMATCH', line, opened: 2 });
        // However the pieces fall: a character may start in one and break in the next.
        for (const pieces of [1, 2, 3, 7, 64, undefined]) {
            expect(await refused(damaged(3, [0xff]), pieces)).toEqual(at(5));
            expect(await refused(damaged(3, []), pieces)).toEqual(at(5));
            expect(await refused(Buffer.concat([whole, Buffer.from([0xd0])]), pieces)).toEqual(at(32));
        }
        // Far into a large file, past many pieces.
        const long = Buffer.concat([Buffer.from('Код;Име\r\n'), Buffer.from('А1;Гайка\r\n'.repeat(40_000)), Buffer.from([0x41, 0xc3, 0x3b, 0x0d, 0x0a]), Buffer.from('А1;Гайка\r\n'.repeat(9_000))]);
        expect(await refused(long)).toEqual(at(40_002));
    });

    it('counts the lines of an old Mac file too', async () => {
        const bytes = Buffer.from(damaged(3, []).map((b) => (b === 10 ? 13 : b)));
        expect(await refusalOf(bytes)).toEqual(['TABULAR_ENCODING_MISMATCH', { line: 5 }]);
    });

    it('leaves a real code page to be guessed, a few pairs that could be UTF-8 included', async () => {
        // `Б»` in windows-1251 is also a UTF-8 character.
        const quoted = Uint8Array.from(Buffer.concat([win1251('Код;Име\nА1;Фирма '), Buffer.from([0xab, 0xc0, 0xc1, 0xbb]), win1251('\nА2;Гайка\n')]));
        expect(await refusalOf(quoted)).toBe('windows-1251');
        expect(await refusalOf(Buffer.from('id;name\n1;Müller\n2;Café\n', 'latin1'))).toBe('windows-1252');
    });

    it('knows UTF-8 exactly as the platform does, however the bytes are cut', () => {
        const isUtf8 = (bytes: Uint8Array) => {
            try {
                new TextDecoder('utf-8', { fatal: true }).decode(bytes);
                return true;
            } catch {
                return false;
            }
        };
        const edges = [0x0a, 0x41, 0x7f, 0x80, 0x8f, 0x90, 0x9f, 0xa0, 0xbf, 0xc0, 0xc1, 0xc2, 0xdf, 0xe0, 0xe1, 0xed, 0xee, 0xef, 0xf0, 0xf1, 0xf4, 0xf5, 0xff];
        let valid = 0;
        holds(20_000, (d) => {
            const bytes = Uint8Array.from({ length: d.int(1, 5) }, () => d.pick(edges));
            const sniffer = new EncodingSniffer();
            const cut = d.int(0, bytes.length);
            sniffer.push(bytes.subarray(0, cut));
            sniffer.push(bytes.subarray(cut));
            const { encoding, bomLength } = sniffer.result();
            if (isUtf8(bytes)) valid++;
            expect(sniffer.utf8Damage() === null).toBe(isUtf8(bytes));
            if (bomLength === 0) expect(encoding === 'utf-8').toBe(isUtf8(bytes));
        });
        expect(valid).toBeGreaterThan(500);
    });
});

describe('UTF-16 without a byte-order mark', () => {
    const text = 'Код;Име\nА1;Гайка\n';
    it.each(['le', 'be'] as const)('is read when it is named (%s), again by its kept shape, and refused when it is not', async (order) => {
        const bytes = utf16(text, order).subarray(2);
        const encoding = `utf-16${order}` as const;
        const { file, rows } = await readRows(bytes, {}, { encoding });
        expect(cellsOf(rows)).toEqual([['Код', 'Име'], ['А1', 'Гайка']]);
        expect(cellsOf((await readRows(bytes, {}, { csvShape: file.csv! })).rows)).toEqual(cellsOf(rows));
        expect(await readAll(bytes)).toBe('TABULAR_NOT_A_TABLE');
        expect(await readAll(utf8('%PDF-1.7\n1;2\n'), {}, { encoding })).toBe('TABULAR_NOT_A_TABLE');
    });
});

describe('delimiter', () => {
    it.each([',', ';', '\t', '|'])('finds %j', async (d) => {
        const { file, rows } = await readRows(utf8(['Code,Name,Qty', 'A1,Nut,5', 'A2,Bolt,6'].join('\n').replaceAll(',', d)));
        expect(file.csv).toMatchObject({ delimiter: d, delimiterCertain: true });
        expect(rows[2]!.cells).toEqual(['A2', 'Bolt', '6']);
    });

    it('is not misled by the comma in every amount, and says when both would do', () => {
        // Two columns whichever way the rows are split.
        expect(detectDelimiter('Цена, лв;Код\n1,50;А1\n2,75;А2\n', true)).toEqual({ delimiter: ';', certain: false, separatorLine: false });
        expect(detectDelimiter('Цена;Код\n1,50;А1\n2,75;А2\n', true)).toEqual({ delimiter: ';', certain: true, separatorLine: false });
    });

    it('is not misled by a title over the table', () => {
        expect(detectDelimiter('Справка за наличности\n\nКод;Име;Бр\nА;б;1\nВ;г;2\n', true)).toMatchObject({ delimiter: ';', certain: true });
    });

    it('is found when the sample ends inside a quoted cell', async () => {
        const text = `Код;Име;Бележка\n${'А1;"Гайка; М8";"дълга бележка"\n'.repeat(5_000)}`;
        expect(detectDelimiter(text.slice(0, 8_190), false)).toMatchObject({ delimiter: ';', certain: true });
        expect((await readRows(utf8(text))).stats).toEqual({ rows: 5_000, hiddenRows: 0, rowsWithIssues: 0 });
    });

    it('takes `sep=` at its word and does not count it as a row', async () => {
        const { file, rows } = await readRows(utf8('sep=|\r\na|b,c\r\n1|2,3\r\n'));
        expect(file.csv).toMatchObject({ delimiter: '|', delimiterCertain: true, separatorLine: true });
        expect(rows).toEqual([{ line: 2, cells: ['a', 'b,c'] }, { line: 3, cells: ['1', '2,3'] }]);
    });

    it('says it does not know for a single column', () => {
        expect(detectDelimiter('Код\nА1\nА2\n', true)).toEqual({ delimiter: ',', certain: false, separatorLine: false });
    });
});

describe('records', () => {
    const text = (d: Draw) => Array.from({ length: d.int(0, 60) }, () => d.pick(['a', 'б', ' ', ',', ';', '|', '\t', '"', '"', '\r', '\n', 'xyz'])).join('');

    it('agrees with the plainest reader, however the text is cut', () => {
        holds(2_000, (d) => {
            const whole = text(d);
            const delimiter = d.pick(CSV_DELIMITERS);
            const expected = readDelimitedPlainly(whole, delimiter);
            expect(parseDelimited(whole, delimiter)).toEqual(expected);
            const reader = new CsvRowReader(delimiter);
            const rows = [];
            for (let at = 0; at < whole.length; ) {
                const to = at + d.int(1, 7);
                rows.push(...reader.push(whole.slice(at, to)));
                at = to;
            }
            const last = reader.end();
            expect(last === null ? null : [...rows, ...last]).toEqual(expected);
        });
    });

    it('numbers a row by the line it starts on, past blank lines and breaks inside a cell', async () => {
        const { rows } = await readRows(utf8('a;b\r\n\r\n"x\r\ny";1\r\nz;2\r\n'));
        expect(rows.map((r) => [r.line, ...r.cells])).toEqual([[1, 'a', 'b'], [3, 'x\r\ny', '1'], [5, 'z', '2']]);
    });

    it('leaves formula-like text as text', async () => {
        const { rows } = await readRows(utf8('a;b\n=1+1;"=HYPERLINK(""http://x"")"\n+7;-3\n'));
        expect(cellsOf(rows).slice(1)).toEqual([['=1+1', '=HYPERLINK("http://x")'], ['+7', '-3']]);
    });

    it('reports a short and a long row by line, and not the padding of empty cells', async () => {
        const { rows, stats } = await readRows(utf8('a;b;c;;\n1;2\n1;2;3;4\n1;2;3;; \n1;2;3\n'));
        expect(rows).toEqual([
            { line: 1, cells: ['a', 'b', 'c'] },
            { line: 2, cells: ['1', '2'], issues: [{ code: 'ROW_TOO_SHORT', column: 2 }] },
            { line: 3, cells: ['1', '2', '3', '4'], issues: [{ code: 'ROW_TOO_LONG', column: 4 }] },
            { line: 4, cells: ['1', '2', '3'] },
            { line: 5, cells: ['1', '2', '3'] },
        ]);
        expect(stats).toEqual({ rows: 4, hiddenRows: 0, rowsWithIssues: 2 });
    });

    it('reports a row a separator inside a name made longer, also when its last cell is empty', async () => {
        // `Тръба 1/2; 3` is one name: without this, 10 pieces became 3.
        const moved = await readRows(utf8('код;име;к-во;цена;бележка\nA;Винт;5;1,00;\nB;Тръба 1/2; 3;10;2,00;\n'));
        expect(moved.rows.map((r) => r.issues)).toEqual([undefined, undefined, [{ code: 'ROW_TOO_LONG', column: 6 }]]);
        // The header's own spare separators do not make room for one.
        const spare = await readRows(utf8('a;b;c;;\n1;2;3\n1;x;y;3\n1;x;y;;\n'));
        expect(spare.rows.map((r) => r.issues?.[0]?.code)).toEqual([undefined, undefined, 'ROW_TOO_LONG', 'ROW_TOO_LONG']);
    });

    it('takes a separator at the end of every row, and not of some', async () => {
        const every = await readRows(utf8('a;b\n1;2;\n3;4;\n'));
        expect(every.rows).toEqual([{ line: 1, cells: ['a', 'b'] }, { line: 2, cells: ['1', '2'] }, { line: 3, cells: ['3', '4'] }]);
        const some = await readRows(utf8('a;b\n1;2;\n3;4\n5;6;;\n'));
        expect(some.rows.map((r) => r.issues?.[0]?.code)).toEqual([undefined, undefined, 'ROW_TOO_SHORT', 'ROW_TOO_LONG']);
    });

    it('names a quote that never closes, and the line it is on, in a file larger than a cell may be', async () => {
        const file = await openTabular(streamOf(utf8(`a;b\n1;2\n3;"open\n${'4;5\n'.repeat(100_000)}`)));
        const read = async () => {
            for await (const _ of file.rows());
        };
        await expect(read()).rejects.toMatchObject({ code: 'TABULAR_UNTERMINATED_QUOTE', detail: { line: 3 } });
    });

    it('reports two rows a stray quote ran together', async () => {
        const { rows } = await readRows(utf8('a;b\n"Роза;1\n"Мак" ;2\n"ok" ;3\n'));
        expect(rows[1]).toEqual({ line: 2, cells: ['Роза;1\nМак" ', '2'], issues: [{ code: 'TEXT_AFTER_QUOTE', column: 1 }] });
        expect(rows[2]).toEqual({ line: 4, cells: ['ok ', '3'] });
    });

    it('cuts and reports a cell, a row and a width over their limits, and reads on', async () => {
        const limits = { maxCellChars: 5, maxRowChars: 12, maxColumns: 4 };
        const { rows } = await readRows(utf8('a;b;c;d\n123456;2;3;4\n12345;12345;12345;1\n1;2;3;4;5;6\n"1234567""";2;3;4\n1;2;3;4\n'), {}, { limits });
        expect(rows.slice(1)).toEqual([
            { line: 2, cells: ['12345', '2', '3', '4'], issues: [{ code: 'CELL_TOO_LONG', column: 1 }] },
            { line: 3, cells: ['12345', '12345', '', ''], issues: [{ code: 'ROW_TOO_LARGE' }] },
            { line: 4, cells: ['1', '2', '3', '4'], issues: [{ code: 'ROW_TOO_LONG', column: 5 }] },
            { line: 5, cells: ['12345', '2', '3', '4'], issues: [{ code: 'CELL_TOO_LONG', column: 1 }] },
            { line: 6, cells: ['1', '2', '3', '4'] },
        ]);
    });
});

describe('header and limits', () => {
    const text = 'Справка\nот 2025\n\nКод;Име\nА1;Гайка\nА2;Болт\n';

    it('starts at the line the header is on', async () => {
        const { rows, stats } = await readRows(utf8(text), { headerLine: 4 });
        expect(cellsOf(rows)).toEqual([['Код', 'Име'], ['А1', 'Гайка'], ['А2', 'Болт']]);
        expect(stats).toEqual({ rows: 2, hiddenRows: 0, rowsWithIssues: 0 });
    });

    it('refuses a line that is blank or past the end', async () => {
        expect(await readAll(utf8(text), { headerLine: 3 })).toBe('TABULAR_HEADER_NOT_FOUND');
        expect(await readAll(utf8(text), { headerLine: 40 })).toBe('TABULAR_HEADER_NOT_FOUND');
    });

    it('reads every row as it is for a preview', async () => {
        const { rows, stats } = await readRows(utf8(text), { headerLine: null });
        expect(rows.map((r) => r.line)).toEqual([1, 2, 4, 5, 6]);
        expect(rows.every((r) => r.issues === undefined)).toBe(true);
        expect(stats.rows).toBe(5);
    });

    it('counts data rows against the limit, not the header', async () => {
        const limits = { maxRows: { csv: 2, xlsx: 0 } };
        expect((await readRows(utf8('a\n1\n2\n'), {}, { limits })).stats.rows).toBe(2);
        expect(await readAll(utf8('a\n1\n2\n3\n'), {}, { limits })).toBe('TABULAR_TOO_MANY_ROWS');
    });

    it.each([
        ['nothing', '', 'TABULAR_FILE_EMPTY'],
        ['blank lines', '\n , \n\n', 'TABULAR_FILE_EMPTY'],
        ['a header and nothing under it', 'a;b\n\n;\n', 'TABULAR_NO_ROWS'],
    ])('never reads %s as a clean result', async (_name, content, code) => {
        expect(await readAll(utf8(content))).toBe(code);
    });
});

describe('the file behind the stream', () => {
    it('refuses a file over the size limit, and one that is not the size it was said to have', async () => {
        const bytes = utf8('a;b\n1;2\n');
        expect(await readAll(bytes, {}, { limits: { maxBytes: { csv: 7, xlsx: 0 } } })).toBe('TABULAR_FILE_TOO_LARGE');
        expect(await readAll(bytes, {}, { bytes: 9 })).toBe('TABULAR_FILE_INCOMPLETE');
        expect(await readAll(bytes, {}, { bytes: 8 })).not.toBe('TABULAR_FILE_INCOMPLETE');
    });

    it('refuses rows when the file is not the one that was inspected', async () => {
        const { file } = await readRows(utf8('a;b\n1;2\n'));
        // Shorter by a whole row, which would otherwise read as a smaller table.
        expect(await readAll(utf8('a;b\n1;2\n3;4\n'), {}, { csvShape: file.csv! })).toBe('TABULAR_FILE_INCOMPLETE');
        expect(await readAll(utf8('a;b\n'), {}, { csvShape: file.csv! })).toBe('TABULAR_FILE_INCOMPLETE');
    });

    it('reads by a kept shape without inspecting again, once per rows()', async () => {
        const bytes = win1251('Код;Име\nА1;Гайка\n');
        const { file } = await readRows(bytes);
        let opened = 0;
        const again = await openTabular(() => (opened++, streamOf(bytes)()), { csvShape: file.csv! });
        for (let i = 0; i < 2; i++) for await (const row of again.rows()) expect(row.cells).toHaveLength(2);
        expect(opened).toBe(3);
        const rows = again.rows();
        for await (const _ of rows);
        await expect((async () => { for await (const _ of rows); })()).rejects.toThrow('read already');
    });

    it('passes on a stream that breaks', async () => {
        const broken = async function* () {
            yield utf8('a;b\n1;2\n');
            throw new Error('connection reset');
        };
        await expect(openTabular(broken)).rejects.toThrow('connection reset');
    });

    it('gives the event loop back while it reads what is already in memory', async () => {
        // One buffer: every wait inside the reader is a microtask unless it asks for more.
        const bytes = utf8(`a;b;c\n${'1;"some text";3\n'.repeat(400_000)}`);
        let turns = 0;
        let running = true;
        const tick = () => {
            turns++;
            if (running) setImmediate(tick);
        };
        setImmediate(tick);
        const file = await openTabular(async function* () { yield bytes; });
        const opened = turns;
        for await (const _ of file.rows());
        running = false;
        expect(opened).toBeGreaterThan(0);
        expect(turns - opened).toBeGreaterThan(3);
    });
});
