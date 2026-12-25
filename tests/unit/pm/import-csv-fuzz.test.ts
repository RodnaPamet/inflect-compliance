/**
 * Properties of the CSV import file's reader and of the value readers
 * (Islestone module A39a; Islestone's `tests/unit/import/fuzz/csv-file.test.ts`,
 * sub-phase 5.5a, same licensor; its owner decision 739):
 *
 *   - the chunked reader equals the whole-text reader over any text cut into
 *     any pieces, and the streaming encoding guess the whole-file one;
 *   - a table written by an RFC 4180 writer reads back cell for cell;
 *   - no bytes and no cell make a reader throw;
 *   - reading takes time linear in the text.
 */
import { readComment, readDateOnly, readInstant, readLabels, readSourceKey } from '@/lib/pm/import/csv-mapping';
import { CsvRowReader, detectEncoding, EncodingSniffer, IMPORT_CSV_DELIMITERS, parseDelimited, readImportFile, type ImportCsvDelimiter } from '@/lib/pm/import/csv-file';

import { bestTimeMs, listOf, pieces } from '../../helpers/pm-email-fuzz';
import { holds, type Draw } from '../../helpers/pm-seeded-random';

const RUNS = 200;
/** Text dense in the characters the reader treats specially. */
const csvText = (d: Draw) => pieces(d, ['a', 'б', ' ', ',', ';', '\t', '"', '\r', '\n', 'x'], 0, 120);

/** `[0, length)` cut at up to eight places. */
function cuts(d: Draw, length: number): Array<[number, number]> {
    const at = [0, ...new Set(listOf(d, 0, 8, () => d.int(0, length))), length].sort((a, b) => a - b);
    return at.slice(1).map((to, i) => [at[i]!, to]);
}

function readInPieces(d: Draw, text: string, delimiter: ImportCsvDelimiter) {
    const reader = new CsvRowReader(delimiter);
    const rows = cuts(d, text.length).flatMap(([a, b]) => reader.push(text.slice(a, b)));
    const last = reader.end();
    return last === null ? null : [...rows, ...last];
}

describe('the CSV import file, over drawn inputs', () => {
    it('reads text cut into any pieces exactly as it reads the whole text', () => {
        holds(RUNS, (d) => {
            const text = csvText(d);
            const delimiter = d.pick(IMPORT_CSV_DELIMITERS);
            expect(readInPieces(d, text, delimiter)).toEqual(parseDelimited(text, delimiter));
        });
    });

    it('guesses the encoding of bytes read in chunks exactly as of the whole file', () => {
        const special = [0xef, 0xbb, 0xbf, 0xff, 0xfe, 0xc0, 0xe0, 0xd0, 0x80];
        holds(RUNS, (d) => {
            const mark = d.pick([[], [0xef, 0xbb, 0xbf], [0xff, 0xfe], [0xfe, 0xff]]);
            const bytes = Uint8Array.from([...mark, ...listOf(d, 0, 96, () => (d.chance(0.4) ? d.pick(special) : d.int(0, 255)))]);
            const sniffer = new EncodingSniffer();
            for (const [a, b] of cuts(d, bytes.length)) sniffer.push(bytes.subarray(a, b));
            expect(sniffer.result()).toEqual({ ...detectEncoding(bytes), bytes: bytes.length });
        });
    });

    it('reads back a table an RFC 4180 writer wrote, cell for cell', () => {
        holds(RUNS, (d) => {
            const delimiter = d.pick(IMPORT_CSV_DELIMITERS);
            const width = d.int(1, 5);
            const table = listOf(d, 1, 6, () => Array.from({ length: width }, () => pieces(d, ['a', 'Я', ' ', ',', ';', '\t', '"', '\n', '\r\n', '1'], 1, 12)));
            const write = (cell: string) => (/["\r\n]/.test(cell) || cell.includes(delimiter) ? `"${cell.replace(/"/g, '""')}"` : cell);
            const text = table.map((r) => r.map(write).join(delimiter)).join('\r\n');
            // A row whose cells are all blank is no row; the property is about the others.
            expect(parseDelimited(text, delimiter)!.map((r) => r.cells)).toEqual(table.filter((r) => r.some((c) => c.trim().length > 0)));
        });
    });

    it('never throws on any bytes, answering a file or one named refusal', () => {
        holds(RUNS, (d) => {
            const bytes = d.chance(0.5) ? new TextEncoder().encode(csvText(d)) : Uint8Array.from(listOf(d, 0, 256, () => d.int(0, 255)));
            const result = readImportFile(bytes);
            return result.ok ? result.file.headers.length > 0 && result.file.rows.length > 0 && result.file.rows.every((r) => r.line > 1) : result.reason.startsWith('IMPORT_CSV_');
        });
    });

    it('reads any cell as a date, a comment, labels or a key without throwing, and every date it reads is a real UTC day', () => {
        holds(RUNS * 5, (d) => {
            const cell = pieces(d, ['0', '1', '2', '3', '9', '-', '/', '.', ':', 'T', 'Z', ' ', '+', 'M', 'a', 'r', 'P'], 0, 40);
            const at = readInstant(cell);
            readComment(cell);
            readLabels(cell);
            readSourceKey(cell);
            return !(at instanceof Date) || (Number.isFinite(at.getTime()) && /^\d{4}-\d{2}-\d{2}$/.test(readDateOnly(cell)!));
        });
    });

    it.each(['"', ',', ';', '\t', '\n', '\r', '""'])('reads a long run of %j in linear time', (ch) => {
        const text = `a,b\n${ch.repeat(200_000)}x`;
        const ms = bestTimeMs(() => {
            parseDelimited(text, ',');
            const reader = new CsvRowReader(',');
            for (let i = 0; i < text.length; i += 4_096) reader.push(text.slice(i, i + 4_096));
            reader.end();
        }, 1_000);
        expect(ms).toBeLessThan(1_000);
    });
});
