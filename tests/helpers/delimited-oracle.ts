/**
 * The plainest reader of delimited text there is, one character at a time over
 * text held whole: how the PM module's importer read before its reader became
 * the shared one. The shared reader skips ahead by runs and works in pieces;
 * this is what it has to agree with.
 */
export function readDelimitedPlainly(text: string, delimiter: string): Array<{ line: number; cells: string[] }> | null {
    const rows: Array<{ line: number; cells: string[] }> = [];
    let cells: string[] = [];
    let cell = '';
    let inQuotes = false;
    let line = 1;
    let rowLine = 1;
    let cellStarted = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i]!;
        if (inQuotes) {
            if (ch === '"') {
                if (text[i + 1] === '"') {
                    cell += '"';
                    i++;
                } else {
                    inQuotes = false;
                }
            } else {
                if (ch === '\n') line++;
                cell += ch;
            }
            continue;
        }
        if (ch === '"' && !cellStarted) {
            inQuotes = true;
            cellStarted = true;
        } else if (ch === delimiter) {
            cells.push(cell);
            cell = '';
            cellStarted = false;
        } else if (ch === '\r' || ch === '\n') {
            if (ch === '\r' && text[i + 1] === '\n') i++;
            cells.push(cell);
            rows.push({ line: rowLine, cells });
            cells = [];
            cell = '';
            cellStarted = false;
            line++;
            rowLine = line;
        } else {
            cell += ch;
            cellStarted = true;
        }
    }
    if (inQuotes) return null;
    if (cellStarted || cells.length > 0 || cell.length > 0) {
        cells.push(cell);
        rows.push({ line: rowLine, cells });
    }
    return rows.filter((r) => r.cells.some((c) => c.trim().length > 0));
}
