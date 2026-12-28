/**
 * A CSV file of any size, read as a stream: at most one piece of the file and
 * one row are held at a time.
 */
import { eventLoopTurns, inPieces } from './bytes';
import { CsvRowReader, detectDelimiter, EncodingSniffer, linesBeforeDamage, type CsvDelimiter, type CsvEncoding } from './csv-text';
import { RowGate, rowsOf, TabularRefusal, type TabularLimits, type TabularRow, type TabularRows, type TabularRowsOptions } from './types';

/** How a CSV file is read. Keep it to read the same file again without inspecting it. */
export interface CsvShape {
    encoding: CsvEncoding;
    /** False for a guess between code pages: show it to a person. */
    encodingCertain: boolean;
    bomLength: number;
    delimiter: CsvDelimiter;
    /** False when the first rows split evenly in more than one way, or hardly at all. */
    delimiterCertain: boolean;
    /** The first line is `sep=;` and no row. */
    separatorLine: boolean;
    bytes: number;
}

/** Enough of the start of a file to tell its delimiter. */
const HEAD_BYTES = 64 * 1024;

/**
 * Read a whole CSV file once, for its encoding, its delimiter and its size. A
 * named encoding or delimiter is taken as it is. A UTF-8 file with a damaged
 * character is refused here, with its line; bytes that cannot be another named
 * encoding are refused when the rows are read.
 */
export async function inspectCsv(
    chunks: AsyncIterable<Uint8Array>,
    maxBytes: number,
    named: { encoding?: CsvEncoding; delimiter?: CsvDelimiter } = {},
): Promise<CsvShape> {
    const sniffer = new EncodingSniffer();
    const head: Uint8Array[] = [];
    let headBytes = 0;
    let bytes = 0;
    const turn = eventLoopTurns();
    for await (const piece of inPieces(chunks)) {
        bytes += piece.length;
        if (bytes > maxBytes) throw new TabularRefusal('TABULAR_FILE_TOO_LARGE', { limit: maxBytes });
        sniffer.push(piece);
        if (headBytes < HEAD_BYTES) {
            const part = piece.subarray(0, HEAD_BYTES - headBytes);
            head.push(part);
            headBytes += part.length;
        }
        await turn();
    }
    if (bytes === 0) throw new TabularRefusal('TABULAR_FILE_EMPTY');

    const found = sniffer.result();
    const damage = sniffer.utf8Damage();
    const encoding = named.encoding ?? (damage?.mostly && found.bomLength === 0 ? 'utf-8' : found.encoding);
    if (encoding === 'utf-8' && damage) throw new TabularRefusal('TABULAR_ENCODING_MISMATCH', { line: damage.line });
    const bomLength = encoding === found.encoding ? found.bomLength : 0;
    const start = Buffer.concat(head).subarray(bomLength);
    // `stream` leaves out a character the cut went through.
    const text = new TextDecoder(encoding).decode(start, { stream: true });
    const guess = detectDelimiter(text, bytes <= HEAD_BYTES);
    return {
        encoding,
        encodingCertain: named.encoding ? true : found.certain,
        bomLength,
        delimiter: named.delimiter ?? guess.delimiter,
        delimiterCertain: named.delimiter ? true : guess.certain,
        separatorLine: guess.separatorLine,
        bytes,
    };
}

/** The rows of a CSV file whose shape is known. */
export function csvRows(open: () => Promise<AsyncIterable<Uint8Array>>, shape: CsvShape, options: TabularRowsOptions, limits: TabularLimits): TabularRows {
    const gate = new RowGate(options.headerLine, limits.maxRows.csv, false);
    return rowsOf(gate.stats, async function* () {
        const decoder = new TextDecoder(shape.encoding, { fatal: true });
        const reader = new CsvRowReader(shape.delimiter, {
            maxCellChars: limits.maxCellChars,
            maxColumns: limits.maxColumns,
            maxRowChars: limits.maxRowChars,
            reportTextAfterQuote: true,
        });
        const read = (text: string): TabularRow[] => {
            // Binary content that got past the look at its first bytes.
            if (text.includes('\u0000')) throw new TabularRefusal('TABULAR_NOT_A_TABLE');
            return reader.push(text);
        };
        /** The last bytes of the piece before: a character may start in them. */
        let before: Uint8Array = new Uint8Array();
        const decode = (piece?: Uint8Array): string => {
            try {
                const text = piece ? decoder.decode(piece, { stream: true }) : decoder.decode();
                if (piece) before = piece.length < 3 ? Uint8Array.from([...before, ...piece]).slice(-3) : piece.slice(-3);
                return text;
            } catch {
                // Whoever gave the shape did not inspect this file, so the line is
                // found here. In UTF-16 it is where the piece starts.
                const further = shape.encoding === 'utf-8' ? linesBeforeDamage(before, piece ?? new Uint8Array()) : null;
                throw new TabularRefusal('TABULAR_ENCODING_MISMATCH', { line: reader.currentLine + (further ?? 0) });
            }
        };
        const pass = (row: TabularRow) => (shape.separatorLine && row.line === 1 ? null : gate.pass(row));
        let bytes = 0;
        let skip = shape.bomLength;
        const turn = eventLoopTurns();
        for await (let piece of inPieces(await open())) {
            bytes += piece.length;
            if (bytes > shape.bytes) break;
            if (skip > 0) {
                const cut = Math.min(skip, piece.length);
                piece = piece.subarray(cut);
                skip -= cut;
            }
            for (const row of read(decode(piece))) {
                const passed = pass(row);
                if (passed) yield passed;
            }
            await turn();
        }
        // Not the file that was inspected, or not all of it.
        if (bytes !== shape.bytes) throw new TabularRefusal('TABULAR_FILE_INCOMPLETE');
        const rest = read(decode());
        const last = reader.end();
        if (last === null) throw new TabularRefusal('TABULAR_UNTERMINATED_QUOTE', { line: reader.openQuoteLine });
        for (const row of [...rest, ...last]) {
            const passed = pass(row);
            if (passed) yield passed;
        }
        gate.finish();
    });
}
