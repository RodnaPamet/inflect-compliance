/**
 * `search_knowledge`'s row rule, applied the way the MCP funnel applies it: a
 * policy passage is kept for a holder of `policies.view`, an evidence-file
 * passage only for a holder of `evidence.download`, and a passage from any
 * other source (or a row that is not an object) is dropped for everybody.
 */
import type { McpInvocation } from '@/lib/mcp/authorize';
import { applyRowRedaction } from '@/lib/mcp/authorize';
import { searchKnowledgeTool } from '@/lib/mcp/tools/knowledge-tools';

function invocationHolding(perms: { policiesView: boolean; evidenceDownload: boolean }): McpInvocation {
    return {
        ctx: {
            appPermissions: {
                policies: { view: perms.policiesView },
                evidence: { download: perms.evidenceDownload },
            },
        },
    } as unknown as McpInvocation;
}

const RESULT = {
    hits: [
        { sourceModel: 'PolicyVersion', sourceId: 'pv-1' },
        { sourceModel: 'FileRecord', sourceId: 'file-1' },
        { sourceModel: 'Vendor', sourceId: 'v-1' },
        null,
    ],
    truncated: false,
};

function visibleIds(inv: McpInvocation): unknown {
    const out = applyRowRedaction(inv, searchKnowledgeTool.redactRows, RESULT) as { hits: Array<{ sourceId: string }>; truncated: boolean };
    return { ids: out.hits.map((h) => h.sourceId), truncated: out.truncated };
}

describe('search_knowledge row redaction', () => {
    it('keeps both known sources for a caller who may read policies and download evidence', () => {
        expect(visibleIds(invocationHolding({ policiesView: true, evidenceDownload: true }))).toEqual({
            ids: ['pv-1', 'file-1'],
            truncated: false,
        });
    });

    it('keeps only policy passages for a caller who may not download evidence', () => {
        expect(visibleIds(invocationHolding({ policiesView: true, evidenceDownload: false }))).toEqual({
            ids: ['pv-1'],
            truncated: false,
        });
    });

    it('keeps only evidence-file passages for a caller who may download but not read policies', () => {
        expect(visibleIds(invocationHolding({ policiesView: false, evidenceDownload: true }))).toEqual({
            ids: ['file-1'],
            truncated: false,
        });
    });

    it('names the key each source is held by, and no key for an unknown source', () => {
        const rule = searchKnowledgeTool.redactRows?.[0];
        expect(rule?.path).toBe('hits');
        expect(rule?.keyOf({ sourceModel: 'PolicyVersion' })).toBe('policies.view');
        expect(rule?.keyOf({ sourceModel: 'FileRecord' })).toBe('evidence.download');
        expect(rule?.keyOf({ sourceModel: 'Risk' })).toEqual([]);
        expect(rule?.keyOf(undefined)).toEqual([]);
    });
});
