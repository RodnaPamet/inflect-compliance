/**
 * P03.3 — reading a CRM import file, mapping its columns and reading a row
 * (Inflect Business). Pure code: no database.
 */
import { detectEncoding, parseDelimited, readImportFile, CRM_IMPORT_LIMITS } from '@/lib/crm/import-file';
import { checkImportMapping, isConsentLikeHeader, suggestImportMapping } from '@/lib/crm/import-fields';
import { readImportRow } from '@/lib/crm/import-rows';

/** windows-1251 bytes of a string of ASCII and the Bulgarian alphabet (А..я map to 0xC0..0xFF). */
function cp1251(text: string): Uint8Array {
    return Uint8Array.from(Array.from(text).map((ch) => {
        const code = ch.codePointAt(0)!;
        if (code < 0x80) return code;
        if (code >= 0x410 && code <= 0x44f) return code - 0x410 + 0xc0;
        throw new Error(`no cp1251 byte for ${ch}`);
    }));
}

const utf8 = (text: string) => new TextEncoder().encode(text);

describe('reading the file', () => {
    it('reads UTF-8 with and without a byte-order mark, and says it is certain', () => {
        const plain = readImportFile(utf8('name,email\nАна,ana@example.test\n'));
        const bom = readImportFile(Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8('name,email\nАна,ana@example.test\n')]));
        for (const r of [plain, bom]) {
            expect(r.ok).toBe(true);
            if (!r.ok) continue;
            expect(r.file.encoding).toBe('utf-8');
            expect(r.file.encodingCertain).toBe(true);
            expect(r.file.headers).toEqual(['name', 'email']);
            expect(r.file.rows).toEqual([{ line: 2, cells: ['Ана', 'ana@example.test'] }]);
        }
    });

    it('reads UTF-16 by its byte-order mark', () => {
        const text = 'name;phone\r\nПетър;0888123456\r\n';
        const le = new Uint8Array(2 + text.length * 2);
        le[0] = 0xff;
        le[1] = 0xfe;
        for (let i = 0; i < text.length; i++) {
            const c = text.charCodeAt(i);
            le[2 + i * 2] = c & 0xff;
            le[3 + i * 2] = c >> 8;
        }
        const r = readImportFile(le);
        expect(r.ok && r.file.encoding).toBe('utf-16le');
        expect(r.ok && r.file.delimiter).toBe(';');
        expect(r.ok && r.file.rows[0].cells).toEqual(['Петър', '0888123456']);
    });

    it('detects windows-1251 for Bulgarian text that is not UTF-8, and says it guessed', () => {
        const bytes = cp1251('име;имейл\nГеорги Иванов;georgi@example.test\nМария Петрова;maria@example.test\n');
        expect(detectEncoding(bytes)).toEqual({ encoding: 'windows-1251', bomLength: 0, certain: false });
        const r = readImportFile(bytes);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.file.headers).toEqual(['име', 'имейл']);
        expect(r.file.rows[0].cells).toEqual(['Георги Иванов', 'georgi@example.test']);
    });

    it('still detects windows-1251 when most of the file is ASCII, as a spreadsheet export is', () => {
        const rows = Array.from({ length: 20 }, (_, i) => `ACC-${1000 + i},contact${i}@example.test,+359 2 123 45${i}`);
        const bytes = cp1251(['external_id,email,phone,name', ...rows.map((r) => `${r},Иван`)].join('\n') + '\n');
        expect(detectEncoding(bytes).encoding).toBe('windows-1251');
        const western = Uint8Array.from([...utf8('name,city\nCaf'), 0xe9, ...utf8(' M'), 0xfc, ...utf8('ller,Z'), 0xfc, ...utf8('rich\n')]);
        expect(detectEncoding(western).encoding).toBe('windows-1252');
    });

    it('takes windows-1252 for Western text with an accented letter', () => {
        const bytes = Uint8Array.from([...utf8('name,city\nJos'), 0xe9, ...utf8(',Paris\n')]);
        const r = readImportFile(bytes);
        expect(r.ok && r.file.encoding).toBe('windows-1252');
        expect(r.ok && r.file.rows[0].cells[0]).toBe('José');
    });

    it('refuses an encoding the bytes cannot be, rather than reading replacement characters', () => {
        const r = readImportFile(cp1251('име\nГеорги\n'), { encoding: 'utf-8' });
        expect(r).toEqual({ ok: false, reason: 'CRM_IMPORT_ENCODING_MISMATCH' });
    });

    it('keeps a quoted cell with a delimiter, a quote and a line break, and numbers rows by the line they start on', () => {
        const r = readImportFile(utf8('name,note\n"Smith, Jane","She said ""hi""\nand left"\nBob,ok\n'));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.file.rows).toEqual([
            { line: 2, cells: ['Smith, Jane', 'She said "hi"\nand left'] },
            { line: 4, cells: ['Bob', 'ok'] },
        ]);
    });

    it('drops blank lines, and detects a tab delimiter', () => {
        const rows = parseDelimited('a\tb\n\n  \nc\td\n', '\t');
        expect(rows).toEqual([
            { line: 1, cells: ['a', 'b'] },
            { line: 4, cells: ['c', 'd'] },
        ]);
        const r = readImportFile(utf8('name\temail\nAna\tana@example.test\n'));
        expect(r.ok && r.file.delimiter).toBe('\t');
    });

    it('refuses what is not a readable table, each with its own code', () => {
        expect(readImportFile(new Uint8Array())).toEqual({ ok: false, reason: 'CRM_IMPORT_FILE_EMPTY' });
        expect(readImportFile(new Uint8Array(CRM_IMPORT_LIMITS.maxBytes + 1).fill(0x41))).toEqual({
            ok: false,
            reason: 'CRM_IMPORT_FILE_TOO_LARGE',
        });
        expect(readImportFile(utf8('name\nA\u0000B\n'))).toEqual({ ok: false, reason: 'CRM_IMPORT_FILE_NOT_TEXT' });
        expect(readImportFile(utf8('name,note\nA,"never closed\n'))).toEqual({ ok: false, reason: 'CRM_IMPORT_UNTERMINATED_QUOTE' });
        expect(readImportFile(utf8('name,,email\nA,,a@example.com\n'))).toEqual({ ok: false, reason: 'CRM_IMPORT_HEADER_EMPTY' });
        expect(readImportFile(utf8('name,email\n'))).toEqual({ ok: false, reason: 'CRM_IMPORT_NO_ROWS' });
        const wide = Array.from({ length: CRM_IMPORT_LIMITS.maxColumns + 1 }, (_, i) => `c${i}`).join(',');
        expect(readImportFile(utf8(`${wide}\n1\n`))).toEqual({ ok: false, reason: 'CRM_IMPORT_TOO_MANY_COLUMNS' });
        const many = ['name', ...Array.from({ length: CRM_IMPORT_LIMITS.maxRows + 1 }, (_, i) => `n${i}`)].join('\n');
        expect(readImportFile(utf8(many))).toEqual({ ok: false, reason: 'CRM_IMPORT_TOO_MANY_ROWS' });
    });
});

describe('mapping the columns', () => {
    it('suggests fields from English and Bulgarian headers, accents and case ignored', () => {
        expect(suggestImportMapping('PEOPLE', ['Име', 'Имейл', 'Телефон', 'Длъжност', 'ЕИК'])).toEqual({
            fullName: 0,
            email: 1,
            phone: 2,
            role: 3,
            companyNumber: 4,
        });
        expect(suggestImportMapping('ACCOUNTS', ['Company Name', 'VAT', 'Country', 'Status'])).toEqual({
            name: 0,
            vatNumber: 1,
            jurisdiction: 2,
            status: 3,
        });
    });

    it('never suggests a consent column as the opt-out', () => {
        expect(isConsentLikeHeader('Marketing consent')).toBe(true);
        expect(isConsentLikeHeader('Съгласие за бюлетин')).toBe(true);
        expect(isConsentLikeHeader('Unsubscribed')).toBe(false);
        expect(suggestImportMapping('PEOPLE', ['Name', 'Email', 'Marketing consent']).optOut).toBeUndefined();
    });

    it('refuses a consent column mapped as the opt-out, by name', () => {
        expect(checkImportMapping('PEOPLE', ['Name', 'Email', 'Subscribed'], { fullName: 0, email: 1, optOut: 2 })).toEqual({
            ok: false,
            reason: 'CRM_IMPORT_CONSENT_COLUMN',
            field: 'optOut',
        });
        expect(checkImportMapping('PEOPLE', ['Name', 'Email', 'Opted out'], { fullName: 0, email: 1, optOut: 2 })).toEqual({
            ok: true,
            mapping: { fullName: 0, email: 1, optOut: 2 },
        });
    });

    it('refuses an unknown field, a column out of range, a column used twice and a missing name', () => {
        const headers = ['Name', 'Email'];
        expect(checkImportMapping('PEOPLE', headers, { fullName: 0, password: 1 })).toMatchObject({ reason: 'CRM_IMPORT_MAPPING_UNKNOWN_FIELD' });
        expect(checkImportMapping('PEOPLE', headers, { fullName: 0, email: 2 })).toMatchObject({ reason: 'CRM_IMPORT_MAPPING_COLUMN_RANGE' });
        expect(checkImportMapping('PEOPLE', headers, { fullName: 0, email: 0 })).toMatchObject({ reason: 'CRM_IMPORT_MAPPING_COLUMN_TWICE' });
        expect(checkImportMapping('PEOPLE', headers, { email: 1 })).toMatchObject({ reason: 'CRM_IMPORT_MAPPING_REQUIRED', field: 'fullName' });
        // An account field is not a person field.
        expect(checkImportMapping('PEOPLE', headers, { name: 0 })).toMatchObject({ reason: 'CRM_IMPORT_MAPPING_UNKNOWN_FIELD' });
    });
});

describe('reading a row', () => {
    const people = { fullName: 0, email: 1, phone: 2, optOut: 3, externalId: 4, companyNumber: 5 } as const;

    it('keys a row by its external id when it has one, and by a stable hash of who it is otherwise', () => {
        const withId = readImportRow('PEOPLE', people, ['Ана Иванова', 'ANA@example.test', '', '', 'P-7', ''], 6, null);
        expect(withId).toMatchObject({ ok: true, rowKey: 'ext:P-7' });
        const a = readImportRow('PEOPLE', people, ['Ана Иванова', 'ANA@example.test', '', '', '', ''], 6, null);
        const b = readImportRow('PEOPLE', people, ['  Ана   Иванова ', 'ana@example.test', '', 'no', '', ''], 6, null);
        expect(a.ok && b.ok && a.rowKey).toBe(b.ok && b.rowKey);
        expect(a.ok && a.rowKey).toMatch(/^sha:[0-9a-f]{64}$/);
        const other = readImportRow('PEOPLE', people, ['Ana Ivanova', 'ana@example.test', '', '', '', ''], 6, null);
        expect(other.ok && other.rowKey).not.toBe(a.ok && a.rowKey);
    });

    it('reads an opt-out only from words that say so, and refuses one with no contact point', () => {
        const yes = readImportRow('PEOPLE', people, ['Ана', 'ana@example.test', '', 'Отписан', '', ''], 6, null);
        expect(yes.ok && yes.kind === 'PEOPLE' && yes.values.optOut).toBe(true);
        const no = readImportRow('PEOPLE', people, ['Ана', 'ana@example.test', '', 'не', '', ''], 6, null);
        expect(no.ok && no.kind === 'PEOPLE' && no.values.optOut).toBe(false);
        expect(readImportRow('PEOPLE', people, ['Ана', 'ana@example.test', '', 'maybe', '', ''], 6, null)).toEqual({
            ok: false,
            reason: 'OPT_OUT_UNREADABLE',
        });
        expect(readImportRow('PEOPLE', people, ['Ана', '', '', 'yes', '', ''], 6, null)).toEqual({
            ok: false,
            reason: 'OPT_OUT_WITHOUT_CONTACT',
        });
    });

    it('rejects each unreadable row with a code', () => {
        const r = (cells: string[], jur: string | null = null) => readImportRow('PEOPLE', people, cells, 6, jur);
        expect(r(['', 'a@example.test', '', '', '', ''])).toEqual({ ok: false, reason: 'NAME_MISSING' });
        expect(r(['Ана', 'not-an-address', '', '', '', ''])).toEqual({ ok: false, reason: 'EMAIL_INVALID' });
        expect(r(['Ана', '', '12', '', '', ''])).toEqual({ ok: false, reason: 'PHONE_INVALID' });
        expect(r(['Ана', '', '', '', '', '123456789'])).toEqual({ ok: false, reason: 'IDENTIFIER_WITHOUT_JURISDICTION' });
        expect(r(['Ана', '', '', '', '', '123456789', 'extra'])).toEqual({ ok: false, reason: 'TOO_MANY_CELLS' });
        expect(r(['Ана', '', '', '', 'x'.repeat(101), ''])).toEqual({ ok: false, reason: 'EXTERNAL_ID_TOO_LONG' });
        expect(r(['x'.repeat(CRM_IMPORT_LIMITS.maxCellChars + 1), '', '', '', '', ''])).toEqual({ ok: false, reason: 'CELL_TOO_LONG' });
        // A company number read in the file's default country.
        const ok = r(['Ана', '', '', '', '', 'BG 123 456 789'], 'BG');
        expect(ok.ok && ok.kind === 'PEOPLE' && ok.values.companyNumber).toBe('123456789');
    });

    it('reads an account status in English or Bulgarian, and refuses one it does not know', () => {
        const accounts = { name: 0, status: 1, jurisdiction: 2, companyNumber: 3 } as const;
        const read = (status: string) => readImportRow('ACCOUNTS', accounts, ['Фирма', status, 'BG', '200000001'], 4, null);
        expect(read('Клиент')).toMatchObject({ ok: true, values: { status: 'CUSTOMER' } });
        expect(read('prospect')).toMatchObject({ ok: true, values: { status: 'PROSPECT' } });
        expect(read('')).toMatchObject({ ok: true, values: { status: null } });
        expect(read('gold')).toEqual({ ok: false, reason: 'STATUS_UNKNOWN' });
        expect(readImportRow('ACCOUNTS', accounts, ['Фирма', '', 'Bulgaria', ''], 4, null)).toEqual({ ok: false, reason: 'JURISDICTION_INVALID' });
    });
});
