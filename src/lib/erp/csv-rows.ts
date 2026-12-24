/**
 * The rows of a CSV file, each with the line it starts on (Inflect Business).
 * Pure and free of Node, so a screen reads a file with it as a usecase does.
 */
export const CSV_DELIMITERS = [',', ';', '\t'] as const;

/** A heading as it is compared: its spaces and letter case do not matter. */
export function foldHeader(text: string): string {
    return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

export interface CsvRow {
    readonly line: number;
    readonly cells: string[];
    readonly text: string;
}

/** Splits text into rows, each with the line it starts on; null when a quote never closes. */
export function splitRows(text: string, delimiter: string): CsvRow[] | null {
    const rows: CsvRow[] = [];
    let cells: string[] = [];
    let cell = '';
    let quoted = false;
    let line = 1;
    let startLine = 1;
    let start = 0;
    const endRow = (end: number) => {
        cells.push(cell);
        rows.push({ line: startLine, cells, text: text.slice(start, end).replace(/\r$/, '') });
        cells = [];
        cell = '';
    };
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (quoted) {
            if (ch === '"' && text[i + 1] === '"') {
                cell += '"';
                i++;
            } else if (ch === '"') quoted = false;
            else {
                if (ch === '\n') line++;
                cell += ch;
            }
        } else if (ch === '"' && cell.trim() === '') {
            quoted = true;
            cell = '';
        } else if (ch === delimiter) {
            cells.push(cell);
            cell = '';
        } else if (ch === '\n') {
            endRow(i);
            line++;
            startLine = line;
            start = i + 1;
        } else if (ch !== '\r') cell += ch;
    }
    if (quoted) return null;
    if (start < text.length) endRow(text.length);
    return rows;
}
