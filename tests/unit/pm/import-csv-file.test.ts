/**
 * The CSV import file's reader (Islestone module A39a; Islestone's
 * `tests/unit/import/csv-file.test.ts`, sub-phase 5.5a, same licensor; its owner
 * decision 739). Examples here; the properties are in `import-csv-fuzz.test.ts`.
 */
import {
    CsvRowReader,
    detectDelimiter,
    detectEncoding,
    headerOf,
    IMPORT_CSV_LIMITS,
    parseDelimited,
    readImportFile,
    rowShapeRefusal,
} from '@/lib/pm/import/csv-file';

const utf8 = (s: string) => new TextEncoder().encode(s);

function win1251(text: string): Uint8Array {
    // Cyrillic А..я are 0xC0..0xFF in windows-1251; ASCII is itself.
    return Uint8Array.from([...text].map((ch) => {
        const c = ch.codePointAt(0)!;
        if (c < 0x80) return c;
        if (c >= 0x410 && c <= 0x44f) return c - 0x410 + 0xc0;
        throw new Error(`no windows-1251 byte for ${ch}`);
    }));
}

describe('detectEncoding', () => {
    it('reads a byte-order mark first', () => {
        expect(detectEncoding(Uint8Array.from([0xef, 0xbb, 0xbf, 0x61]))).toEqual({ encoding: 'utf-8', bomLength: 3, certain: true });
        expect(detectEncoding(Uint8Array.from([0xff, 0xfe, 0x61, 0]))).toEqual({ encoding: 'utf-16le', bomLength: 2, certain: true });
        expect(detectEncoding(Uint8Array.from([0xfe, 0xff, 0, 0x61]))).toEqual({ encoding: 'utf-16be', bomLength: 2, certain: true });
    });

    it('takes strict UTF-8 without a mark as certain', () => {
        expect(detectEncoding(utf8('Заглавие,Статус\nПърва,Готово\n'))).toEqual({ encoding: 'utf-8', bomLength: 0, certain: true });
    });

    it('guesses windows-1251 when high bytes sit in runs, and says it guessed', () => {
        expect(detectEncoding(win1251('Заглавие;Статус\nПърва задача;Готово\n'))).toEqual({ encoding: 'windows-1251', bomLength: 0, certain: false });
    });

    it('guesses windows-1252 when high bytes sit alone between ASCII letters', () => {
        const bytes = Uint8Array.from([...'Title\nCaf', 0xe9, ...' M', 0xfc, ...'ller\n'].map((x) => (typeof x === 'string' ? x.charCodeAt(0) : x)));
        expect(detectEncoding(bytes)).toEqual({ encoding: 'windows-1252', bomLength: 0, certain: false });
    });
});

describe('parseDelimited', () => {
    it('reads RFC 4180 quotes: the delimiter, a doubled quote and line breaks inside a cell', () => {
        expect(parseDelimited('a,b\n"x, y","he said ""hi""\nthen left"\n', ',')).toEqual([
            { line: 1, cells: ['a', 'b'] },
            { line: 2, cells: ['x, y', 'he said "hi"\nthen left'] },
        ]);
    });

    it('numbers each row by the line it starts on, CRLF and blank lines included', () => {
        const rows = parseDelimited('h1;h2\r\n\r\n"a\r\nb";c\r\nd;e', ';')!;
        expect(rows.map((r) => r.line)).toEqual([1, 3, 5]);
        expect(rows[1]!.cells).toEqual(['a\r\nb', 'c']);
    });

    it('refuses an unterminated quote', () => {
        expect(parseDelimited('a,b\n"open,1\n2,3\n', ',')).toBeNull();
    });

    it('drops a line of empty cells', () => {
        expect(parseDelimited('a,b\n , \n1,2', ',')!.map((r) => r.cells)).toEqual([['a', 'b'], ['1', '2']]);
    });
});

describe('CsvRowReader', () => {
    it('keeps a doubled quote and a CRLF split across pieces', () => {
        const reader = new CsvRowReader(',');
        const rows = [...reader.push('a,"x"'), ...reader.push('"y"\r'), ...reader.push('\nb,c'), ...(reader.end() ?? [])];
        expect(rows).toEqual(parseDelimited('a,"x""y"\r\nb,c', ','));
    });

    it('answers null for an unterminated quote at the end', () => {
        const reader = new CsvRowReader(',');
        reader.push('a,"b');
        expect(reader.end()).toBeNull();
    });
});

describe('detectDelimiter', () => {
    it('takes the delimiter that splits the first lines most consistently', () => {
        expect(detectDelimiter('Заглавие;Статус;Срок\nа;б;в\nг;д;е\n')).toBe(';');
        expect(detectDelimiter('a\tb\tc\n1\t2\t3\n')).toBe('\t');
        expect(detectDelimiter('a,b\n"1;2",3\n')).toBe(',');
    });

    it('falls back to a comma for a single column', () => {
        expect(detectDelimiter('title\none\ntwo\n')).toBe(',');
    });
});

describe('headerOf', () => {
    it('drops trailing empty names and refuses an empty one between named ones', () => {
        expect(headerOf({ line: 1, cells: [' Title ', 'Status', '', ' '] })).toEqual({ ok: true, headers: ['Title', 'Status'] });
        expect(headerOf({ line: 1, cells: ['Title', '', 'Status'] })).toEqual({ ok: false, reason: 'IMPORT_CSV_HEADER_EMPTY' });
        expect(headerOf(undefined)).toEqual({ ok: false, reason: 'IMPORT_CSV_FILE_EMPTY' });
    });

    it('refuses a header wider than the limit', () => {
        const cells = Array.from({ length: IMPORT_CSV_LIMITS.maxColumns + 1 }, (_, i) => `c${i}`);
        expect(headerOf({ line: 1, cells })).toEqual({ ok: false, reason: 'IMPORT_CSV_TOO_MANY_COLUMNS' });
        expect(headerOf({ line: 1, cells: cells.slice(1) }).ok).toBe(true);
    });
});

describe('readImportFile', () => {
    it('reads a windows-1251 file with semicolons, saying the encoding was guessed', () => {
        const result = readImportFile(win1251('Заглавие;Статус\nПърва задача;Готово\n'));
        expect(result).toEqual({
            ok: true,
            file: { encoding: 'windows-1251', encodingCertain: false, delimiter: ';', headers: ['Заглавие', 'Статус'], rows: [{ line: 2, cells: ['Първа задача', 'Готово'] }] },
        });
    });

    it('drops a UTF-8 byte-order mark from the first header', () => {
        const result = readImportFile(Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8('Title,Status\nA,B\n')]));
        expect(result.ok && result.file.headers).toEqual(['Title', 'Status']);
    });

    it('refuses an encoding the bytes cannot be, rather than reading replacement characters', () => {
        expect(readImportFile(win1251('Заглавие;Статус\nа;б\n'), { encoding: 'utf-8' })).toEqual({ ok: false, reason: 'IMPORT_CSV_ENCODING_MISMATCH' });
    });

    it('honours a named encoding and delimiter', () => {
        const result = readImportFile(win1251('a,b;c\nd,e;f\n'), { encoding: 'windows-1251', delimiter: ';' });
        expect(result.ok && result.file).toMatchObject({ encoding: 'windows-1251', encodingCertain: true, delimiter: ';', headers: ['a,b', 'c'] });
    });

    it.each([
        ['an empty file', new Uint8Array(), 'IMPORT_CSV_FILE_EMPTY'],
        ['binary content', Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]), 'IMPORT_CSV_FILE_NOT_TEXT'],
        ['an unterminated quote', utf8('a,b\n"x,1\n'), 'IMPORT_CSV_UNTERMINATED_QUOTE'],
        ['a header and no rows', utf8('Title,Status\n'), 'IMPORT_CSV_NO_ROWS'],
        ['a file of blank lines', utf8('\n\n , \n'), 'IMPORT_CSV_FILE_EMPTY'],
    ])('refuses %s', (_name, bytes, reason) => {
        expect(readImportFile(bytes)).toEqual({ ok: false, reason });
    });

    it('refuses more rows than the limit', () => {
        const text = `Title\n${'x\n'.repeat(IMPORT_CSV_LIMITS.maxRows + 1)}`;
        expect(readImportFile(utf8(text))).toEqual({ ok: false, reason: 'IMPORT_CSV_TOO_MANY_ROWS' });
        const fits = `Title\n${'x\n'.repeat(IMPORT_CSV_LIMITS.maxRows)}`;
        expect(readImportFile(utf8(fits)).ok).toBe(true);
    });
});

describe('rowShapeRefusal', () => {
    it('refuses a row wider than the header, but not a spreadsheet padding empty cells', () => {
        expect(rowShapeRefusal({ line: 2, cells: ['a', 'b', 'c'] }, 2)).toBe('IMPORT_CSV_ROW_TOO_WIDE');
        expect(rowShapeRefusal({ line: 2, cells: ['a', 'b', '', ' '] }, 2)).toBeNull();
        expect(rowShapeRefusal({ line: 2, cells: ['a'] }, 2)).toBeNull();
    });

    it('refuses a cell over the limit', () => {
        expect(rowShapeRefusal({ line: 2, cells: ['x'.repeat(IMPORT_CSV_LIMITS.maxCellChars + 1)] }, 1)).toBe('IMPORT_CSV_CELL_TOO_LONG');
        expect(rowShapeRefusal({ line: 2, cells: ['x'.repeat(IMPORT_CSV_LIMITS.maxCellChars)] }, 1)).toBeNull();
    });
});
