/**
 * `search_knowledge`'s row rule, applied the way the MCP funnel applies it: a
 * policy passage is kept for a holder of `policies.view`, an evidence-file
 * passage or a vault note only for a holder of `evidence.download`, a control or a saved
 * questionnaire answer only for a holder of `controls.view`, and a passage from
 * any other source (or a row that is not an object) is dropped for everybody.
 */
import type { McpInvocation } from '@/lib/mcp/authorize';
import { applyRowRedaction } from '@/lib/mcp/authorize';
import { searchKnowledgeTool } from '@/lib/mcp/tools/knowledge-tools';

function invocationHolding(perms: { policiesView: boolean; evidenceDownload: boolean; controlsView: boolean }): McpInvocation {
    return {
        ctx: {
            appPermissions: {
                policies: { view: perms.policiesView },
                evidence: { download: perms.evidenceDownload },
                controls: { view: perms.controlsView },
            },
        },
    } as unknown as McpInvocation;
}

const RESULT = {
    hits: [
        { sourceModel: 'PolicyVersion', sourceId: 'pv-1' },
        { sourceModel: 'FileRecord', sourceId: 'file-1' },
        { sourceModel: 'Control', sourceId: 'c-1' },
        { sourceModel: 'QuestionnaireAnswerLibrary', sourceId: 'a-1' },
        { sourceModel: 'KnowledgeNote', sourceId: 'n-1' },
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
    it('keeps every known source for a caller who holds all three keys', () => {
        expect(visibleIds(invocationHolding({ policiesView: true, evidenceDownload: true, controlsView: true }))).toEqual({
            ids: ['pv-1', 'file-1', 'c-1', 'a-1', 'n-1'],
            truncated: false,
        });
    });

    it('keeps only policy passages for a caller who holds policies.view alone', () => {
        expect(visibleIds(invocationHolding({ policiesView: true, evidenceDownload: false, controlsView: false }))).toEqual({
            ids: ['pv-1'],
            truncated: false,
        });
    });

    it('keeps only evidence-file passages and notes for a caller who holds evidence.download alone', () => {
        expect(visibleIds(invocationHolding({ policiesView: false, evidenceDownload: true, controlsView: false }))).toEqual({
            ids: ['file-1', 'n-1'],
            truncated: false,
        });
    });

    it('keeps only controls and saved answers for a caller who holds controls.view alone', () => {
        expect(visibleIds(invocationHolding({ policiesView: false, evidenceDownload: false, controlsView: true }))).toEqual({
            ids: ['c-1', 'a-1'],
            truncated: false,
        });
    });

    it('names the key each source is held by, and no key for an unknown source', () => {
        const rule = searchKnowledgeTool.redactRows?.[0];
        expect(rule?.path).toBe('hits');
        expect(rule?.keyOf({ sourceModel: 'PolicyVersion' })).toBe('policies.view');
        expect(rule?.keyOf({ sourceModel: 'FileRecord' })).toBe('evidence.download');
        expect(rule?.keyOf({ sourceModel: 'Control' })).toBe('controls.view');
        expect(rule?.keyOf({ sourceModel: 'QuestionnaireAnswerLibrary' })).toBe('controls.view');
        expect(rule?.keyOf({ sourceModel: 'KnowledgeNote' })).toBe('evidence.download');
        expect(rule?.keyOf({ sourceModel: 'Risk' })).toEqual([]);
        expect(rule?.keyOf(undefined)).toEqual([]);
    });
});
