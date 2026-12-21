/**
 * The normal forms drift is judged in (#4165, #5854): what an agent's
 * `system` and `tools`, and an environment's configuration, reduce to before
 * they are hashed. Anthropic returns shapes Inflect never wrote (absent
 * members, `null` entries, a member it added), and each must hash the way the
 * module says: absence is the empty value, a shape it does not know keeps its
 * shape, and a member that holds something moves the hash.
 */
jest.mock('@/env', () => ({ env: { NODE_ENV: 'test' } }));

import {
    MANAGED_AGENTS_PREAMBLE,
    environmentHashOf,
    environmentNormalForm,
    sessionSystemFor,
    systemHashOf,
    toolsHashOf,
} from '@/lib/agentic/managed-agents/definition';
import type { WorkflowDefinition } from '@/lib/agentic/workflow-types';

describe('an agent\'s system and tools', () => {
    it('hashes an absent system as null, and differently from an empty one', () => {
        expect(systemHashOf(undefined)).toBe(systemHashOf(null));
        expect(systemHashOf(undefined)).not.toBe(systemHashOf(''));
    });

    it('hashes absent tools as no tools', () => {
        expect(toolsHashOf(undefined)).toBe(toolsHashOf([]));
        expect(toolsHashOf(null)).toBe(toolsHashOf([]));
    });

    it('reads a null tool as a tool with every field null, so it still moves the hash', () => {
        expect(toolsHashOf([null])).toBe(toolsHashOf([{ type: null, name: null, description: null, input_schema: null }]));
        expect(toolsHashOf([null])).not.toBe(toolsHashOf([]));
    });

    it('reads a tool with no type as type null, not as a custom tool', () => {
        const named = { name: 'list_risks', description: 'List risks.', input_schema: { type: 'object' } };
        expect(toolsHashOf([named])).not.toBe(toolsHashOf([{ type: 'custom', ...named }]));
    });

    it('hashes two tools of one name the same whichever is listed first', () => {
        const a = { type: 'custom', name: 'same', description: 'D', input_schema: { type: 'object' } };
        const b = { type: 'custom', name: 'same', description: 'D', input_schema: { type: 'object' } };
        expect(toolsHashOf([a, b])).toBe(toolsHashOf([b, a]));
        expect(toolsHashOf([a, b])).not.toBe(toolsHashOf([a]));
    });
});

describe('an environment\'s normal form', () => {
    it('reads no configuration as one with every member null or empty', () => {
        const form = environmentNormalForm(null);
        expect(form.type).toBeNull();
        expect(form.networking).toBeNull();
        expect(form.beyond).toEqual({});
        expect(environmentHashOf(undefined)).toBe(environmentHashOf({}));
    });

    it('keeps networking that is not an object as it came, and absent networking as null', () => {
        expect(environmentNormalForm({ type: 'cloud', networking: 'unrestricted' }).networking).toBe('unrestricted');
        expect(environmentNormalForm({ type: 'cloud' }).networking).toBeNull();
        expect(environmentHashOf({ type: 'cloud', networking: 'unrestricted' })).not.toBe(environmentHashOf({ type: 'cloud' }));
    });

    it('reads networking with no type as type null', () => {
        const form = environmentNormalForm({ type: 'cloud', networking: { allowed_hosts: [] } });
        expect(form.networking).toMatchObject({ type: null, allowed_hosts: [], allow_mcp_servers: false });
    });

    it('keeps a host list that is not a list in its own shape, so it never hashes as the list', () => {
        const asText = environmentNormalForm({ type: 'cloud', networking: { type: 'limited', allowed_hosts: 'example.com' } });
        expect(asText.networking).toMatchObject({ allowed_hosts: 'example.com' });
        expect(environmentHashOf({ type: 'cloud', networking: { type: 'limited', allowed_hosts: 'example.com' } })).not.toBe(
            environmentHashOf({ type: 'cloud', networking: { type: 'limited', allowed_hosts: ['example.com'] } }),
        );
    });

    it('sorts a host list holding objects by their canonical text', () => {
        const one = { type: 'limited', allowed_hosts: [{ host: 'b.example' }, { host: 'a.example' }] };
        const other = { type: 'limited', allowed_hosts: [{ host: 'a.example' }, { host: 'b.example' }] };
        expect(environmentHashOf({ type: 'cloud', networking: one })).toBe(environmentHashOf({ type: 'cloud', networking: other }));
        expect(environmentNormalForm({ type: 'cloud', networking: one }).networking).toMatchObject({
            allowed_hosts: ['{"host":"a.example"}', '{"host":"b.example"}'],
        });
    });

    it('counts a member Anthropic adds only when it holds something', () => {
        const base = { type: 'cloud', networking: { type: 'limited' } };
        expect(environmentHashOf({ ...base, sandbox: {} })).toBe(environmentHashOf(base));
        expect(environmentHashOf({ ...base, sandbox: { gpu: true } })).not.toBe(environmentHashOf(base));
        expect(environmentNormalForm({ ...base, region: 'eu' }).beyond).toEqual({ region: 'eu' });
        expect(environmentNormalForm({ ...base, quota: 0 }).beyond).toEqual({ quota: 0 });
    });
});

describe('the session override without a profile', () => {
    it('is the preamble and the catalogue, with no operator block', () => {
        const def = {} as unknown as WorkflowDefinition;
        expect(sessionSystemFor(def, null)).toBe(MANAGED_AGENTS_PREAMBLE);
        const withCatalogue = sessionSystemFor(def, '<skill_catalogue>x</skill_catalogue>');
        expect(withCatalogue).toBe(`${MANAGED_AGENTS_PREAMBLE}\n\n<skill_catalogue>x</skill_catalogue>`);
        expect(withCatalogue).not.toContain('operator_instructions');
    });
});
