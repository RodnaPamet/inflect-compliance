/**
 * STITCH A TABLE CONTINUED ACROSS A PAGE BREAK (document parsing Phase 2.5,
 * `docs/ai-architecture/ragflow.md`; owner decision D-L4-12, 2026-11-27).
 *
 * Docling reports one table per page it finds a table on, so a Statement of
 * Applicability that runs over three pages comes back as three tables. A chunk
 * cut from each piece would cite a third of a table, and the second and third
 * would carry no header row to say what their columns are. This puts the pieces
 * back together BEFORE anything is chunked.
 *
 * ── The rule, exactly as D-L4-12 states it ──────────────────────────────
 *
 * Table `b` continues table `a` when, in the order the parser reported them:
 *
 *   1. they are consecutive (nothing is stitched across another table),
 *   2. `b` starts on the page after the one `a` ends on,
 *   3. both are rectangular with the same column count, and
 *   4. `b` EITHER repeats `a`'s header row as its first row — that row is
 *      dropped when stitched — OR starts with no header row at all.
 *
 * A table whose header rows are not known (`headerRows` absent: a backend that
 * does not say) is stitched only on the repeated-header arm, which needs no
 * knowledge of headers: a first row identical to the table before it is
 * evidence by itself. Two tables that merely share a column count on adjacent
 * pages, each with a header of its own, are two tables.
 *
 * A stitched table keeps the first piece's `page` and `headerRows` and carries
 * the last piece's page as `pageEnd`, so a stitch of three pieces is judged
 * against the page its LAST piece was on.
 *
 * Before stitching, each cell's text has a line wrapped at a hyphen joined back
 * (`joinWrappedCellText`): a stitched SoA whose identifiers read `R- 100` is
 * still not the table the document holds.
 *
 * Pure: no logging, no clock. Header rows are compared after trimming and
 * collapsing whitespace, nothing fuzzier — an OCR difference is a different row.
 *
 * @module lib/ai/parsing/table-stitch
 */
import type { ParsedTable } from './types';

/** The revision of this rule. It is part of the chunker revision the mount gate keys on. */
export const TABLE_STITCH_REVISION = 'stitch@1';

function columnCount(t: ParsedTable): number | null {
    if (t.rows.length === 0) return null;
    const n = t.rows[0].length;
    return n > 0 && t.rows.every((r) => r.length === n) ? n : null;
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

function sameRow(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && a.every((c, i) => norm(c) === norm(b[i]));
}

function lastPage(t: ParsedTable): number | null {
    return t.pageEnd ?? t.page;
}

/**
 * A cell's text with a line wrapped after a hyphen joined back up. A narrow
 * table column wraps an identifier at its hyphen (`R-` / `100`), and the
 * parser joins the cell's lines with a space, so `R-100` comes back as
 * `R- 100`: a different string, which no search for `R-100` finds and no row
 * comparison matches. Only a hyphen between a letter or digit and a DIGIT is
 * joined — an identifier's shape. A hyphen before a word (`pre- and post-`) is
 * left alone, because there the space may be the author's.
 */
export function joinWrappedCellText(text: string): string {
    return text.replace(/([\p{L}\p{N}])-\s+(?=\p{N})/gu, '$1-');
}

/** How `b` continues `a`, or null when it does not. */
export function continuation(a: ParsedTable, b: ParsedTable): { drop: number } | null {
    const end = lastPage(a);
    if (end === null || b.page === null || b.page !== end + 1) return null;
    const cols = columnCount(a);
    if (cols === null || columnCount(b) !== cols) return null;
    // The header the table before it opened with: its first row.
    const header = a.rows[0];
    if (b.rows.length > 1 && sameRow(header, b.rows[0])) {
        // A repeat of the header: drop as many rows as the piece says are header
        // rows, at least the one that matched.
        return { drop: Math.max(1, b.headerRows ?? 1) };
    }
    if (b.headerRows === 0) return { drop: 0 };
    return null;
}

/**
 * Stitch every run of continued tables into one, after joining each cell's
 * hyphen-wrapped lines (`joinWrappedCellText`). Tables that continue nothing
 * pass through with only that repair.
 */
export function stitchContinuedTables(tables: readonly ParsedTable[]): ParsedTable[] {
    const out: ParsedTable[] = [];
    for (const raw of tables) {
        const t: ParsedTable = { ...raw, rows: raw.rows.map((r) => r.map(joinWrappedCellText)) };
        const prev = out[out.length - 1];
        const cont = prev ? continuation(prev, t) : null;
        if (prev && cont) {
            out[out.length - 1] = {
                ...prev,
                rows: [...prev.rows, ...t.rows.slice(cont.drop)],
                pageEnd: lastPage(t),
            };
        } else {
            out.push(t);
        }
    }
    return out;
}
