/**
 * Stitching a table continued across a page break (document parsing Phase 2.5,
 * D-L4-12). The rule's arms, and the fidelity set's own split SoA put back
 * together and scored by the fidelity scorer as one table.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { continuation, joinWrappedCellText, stitchContinuedTables } from '@/lib/ai/parsing/table-stitch';
import type { ParsedTable } from '@/lib/ai/parsing/types';
import { scoreDocument } from '../../scripts/parse-fidelity/score';
import type { FixtureExpectation } from '../../scripts/parse-fidelity/fixtures';

const HEADER = ['Control', 'Title', 'Applicable'];
const row = (n: number) => [`5.${n}`, `Title ${n}`, 'Yes'];

describe('stitchContinuedTables', () => {
    it('drops a repeated header row and joins the pieces', () => {
        const a: ParsedTable = { page: 1, headerRows: 1, rows: [HEADER, row(1), row(2)] };
        const b: ParsedTable = { page: 2, headerRows: 1, rows: [HEADER, row(3)] };
        const [t, ...rest] = stitchContinuedTables([a, b]);
        expect(rest).toHaveLength(0);
        expect(t.rows).toEqual([HEADER, row(1), row(2), row(3)]);
        expect(t.page).toBe(1);
        expect(t.pageEnd).toBe(2);
    });

    it('joins a piece that starts with no header row, keeping every row', () => {
        const a: ParsedTable = { page: 1, headerRows: 1, rows: [HEADER, row(1)] };
        const b: ParsedTable = { page: 2, headerRows: 0, rows: [row(2), row(3)] };
        expect(stitchContinuedTables([a, b])[0].rows).toEqual([HEADER, row(1), row(2), row(3)]);
    });

    it('stitches three pieces, judging each against the page the last one ended on', () => {
        const pieces: ParsedTable[] = [
            { page: 1, headerRows: 1, rows: [HEADER, row(1)] },
            { page: 2, headerRows: 1, rows: [HEADER, row(2)] },
            { page: 3, headerRows: 0, rows: [row(3)] },
        ];
        const out = stitchContinuedTables(pieces);
        expect(out).toHaveLength(1);
        expect(out[0].rows).toHaveLength(4);
        expect(out[0].pageEnd).toBe(3);
    });

    it('keeps two tables apart when they are not on consecutive pages', () => {
        const a: ParsedTable = { page: 1, headerRows: 1, rows: [HEADER, row(1)] };
        const b: ParsedTable = { page: 3, headerRows: 0, rows: [row(2)] };
        expect(stitchContinuedTables([a, b])).toHaveLength(2);
    });

    it('keeps two tables apart when their column counts differ', () => {
        const a: ParsedTable = { page: 1, headerRows: 1, rows: [HEADER, row(1)] };
        const b: ParsedTable = { page: 2, headerRows: 0, rows: [['5.2', 'Two columns']] };
        expect(stitchContinuedTables([a, b])).toHaveLength(2);
    });

    it('keeps two tables apart when the second has a header of its own', () => {
        const a: ParsedTable = { page: 1, headerRows: 1, rows: [HEADER, row(1)] };
        const b: ParsedTable = { page: 2, headerRows: 1, rows: [['Risk', 'Owner', 'Score'], ['R-1', 'Ana', '12']] };
        expect(stitchContinuedTables([a, b])).toHaveLength(2);
    });

    it('stitches on a repeated header even when the backend does not say which rows are headers', () => {
        const a: ParsedTable = { page: 1, rows: [HEADER, row(1)] };
        const b: ParsedTable = { page: 2, rows: [HEADER, row(2)] };
        expect(continuation(a, b)).toEqual({ drop: 1 });
        // …but not a piece with an unknown header that does not repeat it.
        expect(continuation(a, { page: 2, rows: [row(2)] })).toBeNull();
    });

    it('never stitches tables without pages', () => {
        const a: ParsedTable = { page: null, headerRows: 1, rows: [HEADER, row(1)] };
        const b: ParsedTable = { page: null, headerRows: 0, rows: [row(2)] };
        expect(stitchContinuedTables([a, b])).toHaveLength(2);
    });
});

describe('joinWrappedCellText', () => {
    it('joins an identifier a narrow column wrapped at its hyphen', () => {
        expect(joinWrappedCellText('Required by risk R- 100')).toBe('Required by risk R-100');
        expect(joinWrappedCellText('ISO 27001- 2022 A.5')).toBe('ISO 27001-2022 A.5');
    });

    it('leaves a hyphen before a word alone, and text without one untouched', () => {
        expect(joinWrappedCellText('pre- and post-processing')).toBe('pre- and post-processing');
        expect(joinWrappedCellText('No in-house development')).toBe('No in-house development');
    });

    it('is applied to every cell by the stitch, stitched or not', () => {
        const [t] = stitchContinuedTables([{ page: 1, rows: [['Ref'], ['R- 100']] }]);
        expect(t.rows[1][0]).toBe('R-100');
    });
});

describe("the fidelity set's split Statement of Applicability", () => {
    const expected = JSON.parse(
        readFileSync(join(__dirname, '../fixtures/parse/expected/04-soa-two-page.json'), 'utf8'),
    ) as FixtureExpectation;
    const rows = expected.tables[0].rows;

    it('comes back as one table when split as Docling splits it across page breaks', () => {
        // Three pieces, as the 2026-11-27 run reported: the first page with
        // the header, the second repeating it, the third starting without one.
        const header = rows[0];
        const body = rows.slice(1);
        const pieces: ParsedTable[] = [
            { page: 1, headerRows: 1, rows: [header, ...body.slice(0, 18)] },
            { page: 2, headerRows: 1, rows: [header, ...body.slice(18, 38)] },
            { page: 3, headerRows: 0, rows: body.slice(38) },
        ];
        const scoredApart = scoreDocument(expected, { headings: [], tables: pieces });
        const stitched = stitchContinuedTables(pieces);
        expect(stitched).toHaveLength(1);
        expect(stitched[0].rows).toEqual(rows);
        const scored = scoreDocument(expected, { headings: [], tables: stitched });
        expect(scored.tablesReported).toBe(1);
        expect(scored.rowsFound).toBe(scored.rowsExpected);
        expect(scored.cellsFound).toBe(scored.cellsExpected);
        // The pieces alone score every row too (a row is whole within its
        // piece); what stitching changes is that the table is ONE table, with
        // no duplicate header row in it.
        expect(scoredApart.tablesReported).toBe(3);
    });
});
