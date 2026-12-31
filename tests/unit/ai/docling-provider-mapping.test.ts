/**
 * The Docling backend's reading of an answer, edge by edge: how a
 * DoclingDocument becomes sections, tables and a page count, where a document
 * over the limits is refused rather than trimmed, and how the client words an
 * answer that is short of the contract.
 *
 * The transport is replaced at the in-deployment seam, so no socket opens; the
 * egress rules themselves are `document-parser-seam.test.ts`'s.
 */
const mockInDeploymentRequest = jest.fn();
jest.mock('@/lib/ai/in-deployment-service', () => ({
    inDeploymentRequest: (...args: unknown[]) => mockInDeploymentRequest(...args),
}));

import { createDoclingParser, mapDoclingDocument } from '@/lib/ai/parsing/docling-provider';
import { DEFAULT_PARSER_LIMITS, type ParserLimits } from '@/lib/ai/parsing/types';
import { logger } from '@/lib/observability/logger';

type Doc = Parameters<typeof mapDoclingDocument>[0];

const limits = (over: Partial<ParserLimits> = {}): ParserLimits => ({ ...DEFAULT_PARSER_LIMITS, ...over });

const para = (text: string, page?: number) => ({ label: 'text', text, ...(page === undefined ? {} : { prov: [{ page_no: page }] }) });

const PDF = { bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]), mime: 'application/pdf' };

function answer(body: unknown, over: Record<string, unknown> = {}) {
    return { ok: true, status: 200, contentType: 'application/json', text: JSON.stringify(body), ...over };
}

/** A whole conversion of a one-page PDF; docling-serve lists the pages it converted in every one. */
function success(doc: Doc | null) {
    return answer({ status: 'success', document: { json_content: doc && { pages: { '1': {} }, ...doc } } });
}

let warn: jest.SpyInstance;
beforeEach(() => {
    mockInDeploymentRequest.mockReset();
    warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => warn.mockRestore());

describe('mapDoclingDocument', () => {
    it('reads an empty provenance list as no page, and leaves the count unknown with nothing to count', () => {
        const mapped = mapDoclingDocument({ texts: [{ label: 'text', text: 'Body', prov: [] }] }, limits());
        expect(mapped).toEqual({
            ok: true,
            sections: [{ heading: null, level: 0, page: null, paragraphs: ['Body'] }],
            tables: [],
            pages: null,
        });
    });

    it('skips a text item that is only whitespace', () => {
        const mapped = mapDoclingDocument({ texts: [para('   \n\t'), para('Kept', 2)] }, limits());
        expect(mapped).toMatchObject({ ok: true, sections: [{ heading: null, page: 2, paragraphs: ['Kept'] }] });
    });

    it('takes the page of the first paragraph that has one for a section that opened without', () => {
        const mapped = mapDoclingDocument({ texts: [para('No page'), para('On page three', 3)] }, limits());
        expect(mapped).toMatchObject({ ok: true, sections: [{ page: 3, paragraphs: ['No page', 'On page three'] }] });
    });

    it('counts pages from the highest page an item names when the document declares none', () => {
        const mapped = mapDoclingDocument({ texts: [para('One', 1), para('Seven', 7), para('Four', 4)] }, limits());
        expect(mapped).toMatchObject({ ok: true, pages: 7 });
    });

    it('refuses a heading that would open one section past the limit, rather than trimming', () => {
        const doc: Doc = {
            texts: [
                { label: 'section_header', text: 'First', level: 1 },
                para('A'),
                { label: 'section_header', text: 'Second', level: 1 },
                para('B'),
            ],
        };
        expect(mapDoclingDocument(doc, limits({ maxSections: 1 }))).toEqual({ ok: false, reason: 'RESPONSE_OVER_LIMITS' });
    });

    it('refuses the closing section when it is the one past the limit', () => {
        expect(mapDoclingDocument({ texts: [para('Untitled text')] }, limits({ maxSections: 0 }))).toEqual({
            ok: false,
            reason: 'RESPONSE_OVER_LIMITS',
        });
    });

    it('reads a document whose only text is a heading as text', () => {
        const mapped = mapDoclingDocument({ texts: [{ label: 'title', text: 'Policy', prov: [{ page_no: 1 }] }] }, limits());
        expect(mapped).toEqual({
            ok: true,
            sections: [{ heading: 'Policy', level: 0, page: 1, paragraphs: [] }],
            tables: [],
            pages: 1,
        });
    });

    it('refuses a table with more cells than the limit', () => {
        const doc: Doc = {
            texts: [para('Body')],
            tables: [{ data: { grid: [[{ text: 'a' }, { text: 'b' }], [{ text: 'c' }]] } }],
        };
        expect(mapDoclingDocument(doc, limits({ maxCellsPerTable: 2 }))).toEqual({ ok: false, reason: 'RESPONSE_OVER_LIMITS' });
    });

    it('drops a table with no cells, and lets a table set the page count', () => {
        const doc: Doc = {
            texts: [para('Body', 1)],
            tables: [
                { data: { grid: [] } },
                { prov: [{ page_no: 5 }], data: { grid: [[{ text: 'Only cell' }]] } },
            ],
        };
        const mapped = mapDoclingDocument(doc, limits());
        expect(mapped).toMatchObject({ ok: true, pages: 5, tables: [{ page: 5, rows: [['Only cell']] }] });
        if (mapped.ok) expect(mapped.tables).toHaveLength(1);
    });

    it('keeps a table on an earlier page from lowering the count a paragraph set', () => {
        const doc: Doc = {
            texts: [para('Late', 9)],
            tables: [{ prov: [{ page_no: 2 }], data: { grid: [[{ text: 'x' }]] } }],
        };
        expect(mapDoclingDocument(doc, limits())).toMatchObject({ ok: true, pages: 9 });
    });

    it('counts the leading rows every cell of which is marked a column header', () => {
        const doc: Doc = {
            texts: [],
            tables: [
                {
                    data: {
                        grid: [
                            [{ text: 'Name', column_header: true }, { text: 'Owner', column_header: true }],
                            [{ text: 'Group', column_header: true }, { text: 'Team', column_header: true }],
                            [{ text: 'Risk A', column_header: false }, { text: 'Ana', column_header: false }],
                            [{ text: 'Late', column_header: true }, { text: 'header', column_header: true }],
                        ],
                    },
                },
            ],
        };
        expect(mapDoclingDocument(doc, limits())).toMatchObject({ ok: true, tables: [{ headerRows: 2 }] });
    });

    it('stops counting header rows at an empty row', () => {
        const doc: Doc = {
            texts: [],
            tables: [{ data: { grid: [[], [{ text: 'Name', column_header: true }]] } }],
        };
        expect(mapDoclingDocument(doc, limits())).toMatchObject({ ok: true, tables: [{ headerRows: 0 }] });
    });

    it('leaves the header rows unknown when the service never sends the flag', () => {
        const doc: Doc = { texts: [], tables: [{ data: { grid: [[{ text: 'a' }]] } }] };
        const mapped = mapDoclingDocument(doc, limits());
        expect(mapped.ok && mapped.tables[0].headerRows).toBeUndefined();
    });
});

describe('the Docling client', () => {
    const parser = (over: Partial<ParserLimits> = {}) => createDoclingParser({ baseUrl: 'http://docling:5001/', limits: over });

    it('refuses a status the dial reported with no status code as a refusal by the service', async () => {
        mockInDeploymentRequest.mockResolvedValue({ ok: false, reason: 'HTTP_STATUS' });
        await expect(parser().parse(PDF)).resolves.toEqual({ ok: false, backend: 'docling', reason: 'UPSTREAM_REFUSED' });
        expect(warn).toHaveBeenCalledWith('document-parser: docling refused', expect.objectContaining({ reason: 'UPSTREAM_REFUSED', status: undefined }));
    });

    it('refuses an answer that names no content type as outside the contract', async () => {
        mockInDeploymentRequest.mockResolvedValue({ ...success({ texts: [para('Body')] }), contentType: null });
        await expect(parser().parse(PDF)).resolves.toEqual({ ok: false, backend: 'docling', reason: 'CONTRACT_VIOLATION' });
    });

    it('refuses a successful conversion that carries no document', async () => {
        mockInDeploymentRequest.mockResolvedValue(success(null));
        await expect(parser().parse(PDF)).resolves.toEqual({ ok: false, backend: 'docling', reason: 'CONTRACT_VIOLATION' });
        expect(warn).toHaveBeenCalledWith('document-parser: docling refused', expect.objectContaining({ reason: 'CONTRACT_VIOLATION', status: 200 }));
    });

    it('refuses a document whose text runs past the limit, rather than cutting it', async () => {
        mockInDeploymentRequest.mockResolvedValue(success({ texts: [para('x'.repeat(40))] }));
        await expect(parser({ maxTextChars: 10 }).parse(PDF)).resolves.toEqual({
            ok: false,
            backend: 'docling',
            reason: 'RESPONSE_OVER_LIMITS',
        });
    });

    it('passes a mapping refusal on under its own reason', async () => {
        mockInDeploymentRequest.mockResolvedValue(success({ texts: [] }));
        await expect(parser().parse(PDF)).resolves.toEqual({ ok: false, backend: 'docling', reason: 'EMPTY_DOCUMENT' });
    });

    it('returns the mapped document, untrusted, with the page count the document declares', async () => {
        mockInDeploymentRequest.mockResolvedValue(
            success({ texts: [{ label: 'title', text: 'Policy' }, para('Body', 1)], pages: { '1': {}, '2': {} } }),
        );
        const result = await parser().parse(PDF);
        expect(result).toMatchObject({
            ok: true,
            document: { trust: 'UNTRUSTED', backend: 'docling', pages: 2, tables: [] },
        });
        expect(mockInDeploymentRequest).toHaveBeenCalledWith(
            'doc-parser',
            'http://docling:5001/v1/convert/source',
            expect.objectContaining({ method: 'POST' }),
            expect.objectContaining({ maxResponseBytes: DEFAULT_PARSER_LIMITS.maxResponseBytes }),
        );
    });
});
