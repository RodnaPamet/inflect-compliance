/**
 * `sections@1` at the edges of a parsed document: text before the first
 * heading carries no section path, a table that sits before every section (or
 * in a document with none) leads the chunks with no path, a table with no page
 * goes after the last section, two tables under one section keep their order,
 * and a ragged, header-only or cell-less table renders as the chunker says.
 * The common shape is pinned in section-chunker.test.ts.
 */
import { chunkSections, tableToMarkdown, type ChunkableDocument } from '@/lib/knowledge/section-chunker';
import { chunkContentHash } from '@/lib/knowledge/paragraph-chunker';

type Section = ChunkableDocument['sections'][number];
type Table = ChunkableDocument['tables'][number];

function section(heading: string | null, level: number, page: number | null, paragraphs: string[]): Section {
    return { heading, level, page, paragraphs };
}

function table(page: number | null, rows: string[][]): Table {
    return { page, rows };
}

function summary(doc: ChunkableDocument): Array<[string, string | null, number | null, string]> {
    return chunkSections(doc).map((c) => [c.kind, c.sectionPath, c.page, c.text.split('\n')[0]]);
}

describe('text before the first heading', () => {
    it('has no section path, and the next heading starts one', () => {
        expect(
            summary({
                sections: [
                    section(null, 0, 1, ['Prepared for the board.']),
                    section('Scope', 1, 1, ['All sites.']),
                ],
                tables: [],
            }),
        ).toEqual([
            ['text', null, 1, 'Prepared for the board.'],
            ['text', 'Scope', 1, 'Scope'],
        ]);
    });

    it('keeps the path of the heading above a later untitled section', () => {
        const chunks = chunkSections({
            sections: [section('Annex A', 0, 1, []), section(null, 0, 2, ['Continued from the previous page.'])],
            tables: [],
        });
        expect(chunks.map((c) => [c.sectionPath, c.text])).toEqual([
            ['Annex A', 'Annex A'],
            ['Annex A', 'Continued from the previous page.'],
        ]);
    });
});

describe('where a table goes', () => {
    it('leads the chunks, with no path, when it sits on a page before every section', () => {
        expect(
            summary({
                sections: [section('Controls', 1, 3, ['Five controls.'])],
                tables: [table(1, [['Owner', 'Area'], ['Ana', 'Access']])],
            }),
        ).toEqual([
            ['table', null, 1, '| Owner | Area |'],
            ['text', 'Controls', 3, 'Controls'],
        ]);
    });

    it('leads with no path in a document that has no sections at all', () => {
        expect(summary({ sections: [], tables: [table(null, [['Risk', 'Score'], ['Fraud', '12']])] })).toEqual([
            ['table', null, null, '| Risk | Score |'],
        ]);
    });

    it('goes after the last section when it names no page', () => {
        expect(
            summary({
                sections: [section('One', 1, 1, ['First.']), section('Two', 1, 2, ['Second.'])],
                tables: [table(null, [['Item', 'State'], ['Backup', 'Done']])],
            }),
        ).toEqual([
            ['text', 'One', 1, 'One'],
            ['text', 'Two', 2, 'Two'],
            ['table', 'Two', null, '| Item | State |'],
        ]);
    });

    it('skips a section with no page when choosing the one before it', () => {
        expect(
            summary({
                sections: [section('Paged', 1, 1, ['On page one.']), section('Unpaged', 1, null, ['Nowhere.'])],
                tables: [table(4, [['Key', 'Value'], ['A', 'B']])],
            }),
        ).toEqual([
            ['text', 'Paged', 1, 'Paged'],
            ['table', 'Paged', 4, '| Key | Value |'],
            ['text', 'Unpaged', null, 'Unpaged'],
        ]);
    });

    it('keeps two tables under one section in their document order', () => {
        const chunks = chunkSections({
            sections: [section('Assets', 1, 2, ['Two registers.'])],
            tables: [table(2, [['Laptop', 'Owner'], ['L1', 'Ana']]), table(2, [['Server', 'Owner'], ['S1', 'Petar']])],
        });
        expect(chunks.map((c) => [c.chunkIndex, c.kind, c.sectionPath, c.text.split('\n')[0]])).toEqual([
            [0, 'text', 'Assets', 'Assets'],
            [1, 'table', 'Assets', '| Laptop | Owner |'],
            [2, 'table', 'Assets', '| Server | Owner |'],
        ]);
        expect(chunks.every((c) => c.contentHash === chunkContentHash(c.text))).toBe(true);
    });

    it('drops a table with no word in any cell', () => {
        expect(
            summary({ sections: [section('Blank', 1, 1, ['Nothing to see.'])], tables: [table(1, [['-', '--'], ['', '']])] }),
        ).toEqual([['text', 'Blank', 1, 'Blank']]);
    });
});

describe('tableToMarkdown', () => {
    it('pads a short row with empty cells to the widest row', () => {
        expect(tableToMarkdown([['Control', 'Title', 'Owner'], ['5.1'], ['5.2', 'Roles']])).toEqual([
            ['| Control | Title | Owner |', '| --- | --- | --- |', '| 5.1 |  |  |', '| 5.2 | Roles |  |'].join('\n'),
        ]);
    });

    it('renders a table that is only a header row as the header and its rule', () => {
        expect(tableToMarkdown([['Control', 'Title']])).toEqual(['| Control | Title |\n| --- | --- |']);
    });

    it('renders nothing for a table whose rows carry no cells', () => {
        expect(tableToMarkdown([[], []])).toEqual([]);
    });
});
