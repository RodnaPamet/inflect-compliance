/**
 * `sections@1` (document parsing Phase 2.1/2.2): sections bound the chunks, a
 * table is one Markdown chunk with its cells, and every chunk carries its page
 * and section path.
 */
import {
    chunkSections,
    fileChunkerRevision,
    knowledgeIndexChunkerRevision,
    MAX_TABLE_CHUNK_CHARS,
    tableToMarkdown,
} from '@/lib/knowledge/section-chunker';
import { chunkContentHash } from '@/lib/knowledge/paragraph-chunker';

const doc = {
    sections: [
        { heading: 'Statement of Applicability', level: 0, page: 1, paragraphs: [] },
        { heading: 'Annex A controls', level: 1, page: 1, paragraphs: ['Controls 5.1 to 5.3.'] },
        { heading: 'Review', level: 1, page: 2, paragraphs: ['Reviewed yearly.'] },
    ],
    tables: [
        {
            page: 1,
            rows: [
                ['Control', 'Title', 'Applicable'],
                ['5.1', 'Information security policies', 'Yes'],
                ['5.2', 'Roles | responsibilities', 'Yes'],
            ],
        },
    ],
};

describe('chunkSections', () => {
    const chunks = chunkSections(doc);

    it('turns a table into ONE table chunk holding every cell, as Markdown', () => {
        const tables = chunks.filter((c) => c.kind === 'table');
        expect(tables).toHaveLength(1);
        const [t] = tables;
        for (const cell of ['Control', 'Title', 'Applicable', '5.1', 'Information security policies', '5.2', 'Yes']) {
            expect(t.text).toContain(cell);
        }
        expect(t.text.split('\n')[0]).toBe('| Control | Title | Applicable |');
        expect(t.text.split('\n')[1]).toBe('| --- | --- | --- |');
        // A `|` inside a cell is escaped, so the row keeps its three columns.
        expect(t.text).toContain('Roles \\| responsibilities');
        expect(t.page).toBe(1);
    });

    it('places the table after the section it sits under, with that section path', () => {
        const kinds = chunks.map((c) => `${c.kind}:${c.sectionPath}`);
        expect(kinds).toEqual([
            'text:Statement of Applicability',
            'text:Statement of Applicability > Annex A controls',
            'table:Statement of Applicability > Annex A controls',
            'text:Statement of Applicability > Review',
        ]);
    });

    it('never lets a chunk cross a section boundary, and numbers chunks from 0 with content hashes', () => {
        expect(chunks.map((c) => c.chunkIndex)).toEqual([0, 1, 2, 3]);
        for (const c of chunks) expect(c.contentHash).toBe(chunkContentHash(c.text));
        expect(chunks[3].text).toBe('Review\n\nReviewed yearly.');
        expect(chunks[3].page).toBe(2);
    });

    it('is deterministic', () => {
        expect(chunkSections(doc)).toEqual(chunks);
    });
});

describe('tableToMarkdown', () => {
    it('cuts a table larger than any chunk may be into pieces that each repeat the header', () => {
        const rows = [['A', 'B'], ...Array.from({ length: 2000 }, (_, i) => [`row ${i}`, 'x'.repeat(20)])];
        const pieces = tableToMarkdown(rows);
        expect(pieces.length).toBeGreaterThan(1);
        for (const p of pieces) {
            expect(p.length).toBeLessThanOrEqual(MAX_TABLE_CHUNK_CHARS);
            expect(p.startsWith('| A | B |\n| --- | --- |')).toBe(true);
        }
        const bodyRows = pieces.flatMap((p) => p.split('\n').slice(2));
        expect(bodyRows).toHaveLength(2000);
    });

    it('renders nothing for a table with no rows', () => {
        expect(tableToMarkdown([])).toEqual([]);
    });
});

describe('the chunker revision the mount gate keys on (Phase 2.3)', () => {
    it('is exactly `paragraph@1` while no parser is configured', () => {
        expect(knowledgeIndexChunkerRevision(null)).toBe('paragraph@1');
    });

    it('names the chunk policy and the parser once one is', () => {
        const parser = 'docling-serve@1.38.2+stitch@1';
        expect(fileChunkerRevision(parser)).toBe('sections@1+docling-serve@1.38.2+stitch@1');
        expect(knowledgeIndexChunkerRevision(parser)).toBe('paragraph@1;sections@1+docling-serve@1.38.2+stitch@1');
        expect(knowledgeIndexChunkerRevision('docling-serve@1.39.0+stitch@1')).not.toBe(knowledgeIndexChunkerRevision(parser));
    });
});
