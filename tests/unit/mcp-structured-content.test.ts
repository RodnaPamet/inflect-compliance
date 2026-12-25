/**
 * Structured tool results (#6116): every tool of ours declares an
 * `outputSchema`, and a result is sent as `structuredContent` only when it
 * conforms to it.
 */
import { READ_TOOLS } from '@/lib/mcp/tools/registry';
import {
    conformsToOutputSchema,
    PROPOSE_OR_MAKE_OUTPUT_SCHEMA,
    PROPOSE_OUTPUT_SCHEMA,
    READ_TOOL_OUTPUT_SCHEMAS,
    structuredResultOf,
} from '@/lib/mcp/tool-output-schemas';
import { PROPOSE_MADE_FIELDS, PROPOSE_RESULT_FIELDS } from '@/lib/mcp/tools/propose-tools';

describe('every read tool of ours declares an outputSchema', () => {
    const toolNames = READ_TOOLS.map((t) => t.name).sort();

    it('one for each tool, and none for a tool that is gone', () => {
        expect(toolNames.length).toBeGreaterThan(10);
        expect(Object.keys(READ_TOOL_OUTPUT_SCHEMAS).sort()).toEqual(toolNames);
    });

    it('requires only keys it also describes', () => {
        for (const [name, schema] of Object.entries(READ_TOOL_OUTPUT_SCHEMAS)) {
            for (const key of schema.required ?? []) {
                expect({ tool: name, key, described: key in schema.properties }).toEqual({ tool: name, key, described: true });
            }
        }
    });

    it('the propose schema names exactly the fields a propose call answers', () => {
        expect(Object.keys(PROPOSE_OUTPUT_SCHEMA.properties).sort()).toEqual([...PROPOSE_RESULT_FIELDS].sort());
        expect([...(PROPOSE_OUTPUT_SCHEMA.required ?? [])].sort()).toEqual([...PROPOSE_RESULT_FIELDS].sort());
    });

    it('and a tool that may make an item at once describes the two more, and requires neither', () => {
        expect(Object.keys(PROPOSE_OR_MAKE_OUTPUT_SCHEMA.properties).sort()).toEqual([...PROPOSE_RESULT_FIELDS, ...PROPOSE_MADE_FIELDS].sort());
        expect(PROPOSE_OR_MAKE_OUTPUT_SCHEMA.required).toEqual(PROPOSE_OUTPUT_SCHEMA.required);
        const waits = { proposed: 1, quarantined: 0, kind: 'MODULE', proposalIds: ['p1'], quarantinedProposalIds: [], message: 'm' };
        expect(conformsToOutputSchema(waits, PROPOSE_OR_MAKE_OUTPUT_SCHEMA)).toBe(true);
        expect(conformsToOutputSchema({ ...waits, made: 1, madeProposalIds: ['p2'] }, PROPOSE_OR_MAKE_OUTPUT_SCHEMA)).toBe(true);
    });
});

describe('the structured result is the text result', () => {
    it('sends a list as { items }', () => {
        expect(structuredResultOf([{ id: 'r1' }])).toEqual({ items: [{ id: 'r1' }] });
    });

    it('serialises exactly as the text does, a Date included', () => {
        const value = { at: new Date('2026-12-05T10:00:00.000Z'), n: 1 };
        expect(structuredResultOf(value)).toEqual(JSON.parse(JSON.stringify(value)));
        expect(structuredResultOf(value)!.at).toBe('2026-12-05T10:00:00.000Z');
    });

    it('has none for a result that is not an object or a list', () => {
        expect(structuredResultOf('text')).toBeNull();
        expect(structuredResultOf(undefined)).toBeNull();
    });
});

describe('conformance', () => {
    const posture = READ_TOOL_OUTPUT_SCHEMAS.get_compliance_posture;

    it('a posture with a section redacted away still conforms', () => {
        const redacted = { stats: {}, controlCoverage: {}, computedAt: '2026-12-05T10:00:00.000Z' };
        expect(conformsToOutputSchema(redacted, posture)).toBe(true);
    });

    it('a missing required key does not', () => {
        expect(conformsToOutputSchema({ stats: {} }, posture)).toBe(false);
    });

    it('a key of the wrong type does not', () => {
        expect(conformsToOutputSchema({ computedAt: 7 }, posture)).toBe(false);
    });

    it('a list item of the wrong type does not', () => {
        expect(conformsToOutputSchema({ items: ['r1'] }, READ_TOOL_OUTPUT_SCHEMAS.list_risks)).toBe(false);
        expect(conformsToOutputSchema({ items: [{ id: 'r1' }] }, READ_TOOL_OUTPUT_SCHEMAS.list_risks)).toBe(true);
    });

    it('an integer field refuses a fraction, a number field takes either', () => {
        const evidence = READ_TOOL_OUTPUT_SCHEMAS.get_agent_recertification_evidence;
        const base = { accessReviewId: 'a', page: 1, pageSize: 20, total: 3, subjects: [] };
        expect(conformsToOutputSchema(base, evidence)).toBe(true);
        expect(conformsToOutputSchema({ ...base, page: 1.5 }, evidence)).toBe(false);
    });

    it('a nullable field takes null', () => {
        const agent = { discoveredAgentId: 'd', discoveredId: 'x', registeredAgentId: null };
        expect(conformsToOutputSchema(agent, READ_TOOL_OUTPUT_SCHEMAS.get_discovered_agent)).toBe(true);
    });

    it('both shapes of search_knowledge conform', () => {
        const schema = READ_TOOL_OUTPUT_SCHEMAS.search_knowledge;
        expect(conformsToOutputSchema({ available: true, embeddingModel: 'm', hits: [], droppedStale: 0 }, schema)).toBe(true);
        expect(conformsToOutputSchema({ available: false, reason: 'VECTOR_STORE_DISABLED' }, schema)).toBe(true);
    });
});
