/**
 * What the agent memory, tenant purge and signed request counters add: a
 * lower-cased code for a reason, `none` for no reason, never a zero, and each
 * counter built once however often it is used.
 */
const adds: Array<{ name: string; value: number; attrs?: Record<string, unknown> }> = [];
const built: string[] = [];
jest.mock('@opentelemetry/api', () => ({
    metrics: {
        getMeter: () => ({
            createCounter: (name: string) => {
                built.push(name);
                return {
                    add: (value: number, attrs?: Record<string, unknown>) => {
                        adds.push({ name, value, attrs });
                    },
                };
            },
        }),
    },
}));

import {
    recordAgentMemoryEmbed,
    recordAgentMemoryPurge,
    recordAgentMemoryRecall,
    recordAgentMemoryRemember,
    recordInboundSignature,
    recordTenantPurgeFailure,
} from '@/lib/observability/integration-metrics';

beforeEach(() => {
    adds.length = 0;
    built.length = 0;
});

it('counts an embedding call by input type, outcome and reason', () => {
    recordAgentMemoryEmbed({ inputType: 'passage', outcome: 'OK' });
    recordAgentMemoryEmbed({ inputType: 'query', outcome: 'EMBED_FAILED', reason: 'TIMEOUT' });
    expect(adds).toEqual([
        { name: 'agent_memory.embed', value: 1, attrs: { input_type: 'passage', outcome: 'ok', reason: 'none' } },
        { name: 'agent_memory.embed', value: 1, attrs: { input_type: 'query', outcome: 'embed_failed', reason: 'timeout' } },
    ]);
    expect(built).toEqual(['agent_memory.embed']);
});

it('counts a recall and a remember pass with a code, or none', () => {
    recordAgentMemoryRecall({ outcome: 'recalled' });
    recordAgentMemoryRecall({ outcome: 'refused', reason: 'MEMORY_OFF' });
    recordAgentMemoryRemember({ outcome: 'written' });
    recordAgentMemoryRemember({ outcome: 'skipped', reason: 'PERSONAL_SOURCE' });
    expect(adds.map((a) => [a.name, a.attrs])).toEqual([
        ['agent_memory.recall', { outcome: 'recalled', reason: 'none' }],
        ['agent_memory.recall', { outcome: 'refused', reason: 'memory_off' }],
        ['agent_memory.remember', { outcome: 'written', reason: 'none' }],
        ['agent_memory.remember', { outcome: 'skipped', reason: 'personal_source' }],
    ]);
    expect(built).toEqual(['agent_memory.recall', 'agent_memory.remember']);
});

it('adds the number of memories deleted, and nothing when none were', () => {
    recordAgentMemoryPurge({ basis: 'expired', count: 0 });
    expect(built).toEqual([]);
    recordAgentMemoryPurge({ basis: 'expired', count: 4 });
    recordAgentMemoryPurge({ basis: 'erased', count: 2 });
    expect(adds).toEqual([
        { name: 'agent_memory.purge', value: 4, attrs: { basis: 'expired' } },
        { name: 'agent_memory.purge', value: 2, attrs: { basis: 'erased' } },
    ]);
    expect(built).toEqual(['agent_memory.purge']);
});

it('counts a failed purge with no label, and a signed request by surface, outcome and reason alone', () => {
    recordTenantPurgeFailure();
    recordTenantPurgeFailure();
    const claim = { surface: 'trust_center_page', outcome: 'invalid', reason: 'expired' } as const;
    recordInboundSignature(claim);
    recordInboundSignature(claim);
    expect(adds).toEqual([
        { name: 'tenant_purge.failures', value: 1, attrs: undefined },
        { name: 'tenant_purge.failures', value: 1, attrs: undefined },
        { name: 'web_bot_auth.inbound', value: 1, attrs: claim },
        { name: 'web_bot_auth.inbound', value: 1, attrs: claim },
    ]);
    expect(built).toEqual(['tenant_purge.failures', 'web_bot_auth.inbound']);
});
