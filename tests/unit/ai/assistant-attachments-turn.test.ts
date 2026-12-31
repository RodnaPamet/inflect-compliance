/**
 * A chart and a file through a whole turn of the assistant: made from what a
 * tool really returned, guarded on the way out with the answer, and gone when
 * the answer is. The rules of making one are `assistant-attachments.test.ts`'s.
 */

// No stop is in force. The switch has suites of its own: `assistant-loop-bounds`, `pm-delegate-stopped-mid-run`.
jest.mock('@/app-layer/ai/assistant/agents-stopped', () => ({ assistantStopped: async () => false }));
jest.mock('@/app-layer/ai/risk-assessment/feature-gate', () => ({
    enforceFeatureGate: jest.fn(),
}));
jest.mock('@/app-layer/ai/risk-assessment/rate-limiter', () => ({
    checkRateLimit: jest.fn(),
    takeGeneration: jest.fn(async () => async () => undefined),
}));
jest.mock('@/app-layer/ai/guard', () => ({
    guardUntrustedInput: jest.fn().mockResolvedValue({ blocked: false, reviewRequired: false }),
    guardEgress: jest.fn().mockResolvedValue({ blocked: false, reviewRequired: false }),
    assertGuardAllowed: jest.fn(),
    assertNoReviewRequired: jest.fn(),
    sanitizePlainText: (s: string) => s,
}));
jest.mock('@/app-layer/ai/decision-log', () => ({
    logAiDecision: jest.fn(),
    AGENTIC_SUMMARY_MAX: 4000,
    summaryCapFor: () => 4000,
}));
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_c: unknown, fn: (db: unknown) => unknown) =>
        fn({ tenantSecuritySettings: { findUnique: async () => null } }),
    ),
}));
// The workspace's module policy is a read; this one has the compliance product.
jest.mock('@/lib/server/module-policy-surface.server', () => ({
    ...jest.requireActual('@/lib/server/module-policy-surface.server'),
    readPolicyOf: async () => 'LEGACY',
}));
jest.mock('@/app-layer/usecases/dashboard', () => ({
    getDashboardData: jest.fn().mockResolvedValue({ stats: {}, recentActivity: [] }),
}));
jest.mock('@/lib/mcp/auth', () => ({
    resolveMcpInvocation: jest.fn(async () => ({ ctx: { tenantId: 't1' } })),
}));
jest.mock('@/lib/agentic/flue/model-selection', () => ({
    // The real module underneath (`providerIdOf`, `FLUE_PROVIDER_IDS`): the
    // external-AI transfer gate reads both since the owner's 2026-11-16 decision.
    ...jest.requireActual('@/lib/agentic/flue/model-selection'),
    RESIDENCY_SELECT: { aiResidency: true },
    residencyTermsFrom: () => ({}),
    resolveFlueModel: () => ({ ok: true, specifier: 'inflect-external/claude-haiku-4-5' }),
}));
jest.mock('@/app-layer/ai/assistant/turn-provider', () => ({
    assistantProviderFor: jest.fn(),
}));
jest.mock('@/app-layer/ai/assistant/tools', () => {
    const actual = jest.requireActual('@/app-layer/ai/assistant/tools');
    return { ...actual, assistantTools: jest.fn() };
});

import { streamAssistant, askAssistant } from '@/app-layer/usecases/assistant';
import { guardEgress, assertGuardAllowed } from '@/app-layer/ai/guard';
import { assistantProviderFor } from '@/app-layer/ai/assistant/turn-provider';
import { assistantTools } from '@/app-layer/ai/assistant/tools';
import { turnResults } from '@/app-layer/ai/assistant/tool-result-data';
import type { AssistantStreamEvent } from '@/app-layer/ai/assistant/stream-events';
import { makeRequestContext } from '../../helpers/make-context';

const ctx = makeRequestContext('ADMIN', { tenantId: 't1', userId: 'u1' });

const RISKS = [{ title: 'A', status: 'OPEN' }, { title: 'B', status: 'OPEN' }, { title: 'C', status: 'CLOSED' }];
const TOOL = { name: 'list_risks', description: 'Lists risks (default 50).', inputSchema: { type: 'object', properties: { limit: {} } } };

/** One read tool, wired as `assistantTools` wires it. */
function toolSet() {
    const results = turnResults();
    const run = async (args: unknown) => {
        const raw = JSON.stringify(RISKS);
        results.note(TOOL, args, raw);
        return raw;
    };
    return {
        tools: [{ name: TOOL.name, description: TOOL.description, jsonSchema: TOOL.inputSchema, run }],
        reviewRequired: () => false,
        omitted: [],
        externalConnections: [],
        proposals: () => [],
        quotedPaths: () => new Set<string>(),
        moduleReads: () => [],
        results: results.all,
    };
}

type Call = { name: string; args: unknown };
let sent: { tools: { name: string }[]; system: string; history: unknown[] }[];

/** The model calls these one after another, then answers. */
function model(calls: Call[], text = 'Here it is.') {
    let i = 0;
    (assistantProviderFor as jest.Mock).mockReturnValue({
        complete: async (request: (typeof sent)[number]) => {
            sent.push({ ...request, history: [...request.history] });
            const call = calls[i++];
            return call
                ? { text: null, toolCalls: [{ id: `c${i}`, ...call }], stopReason: 'tool_use' }
                : { text, toolCalls: [], stopReason: 'end' };
        },
    });
}

const READ: Call = { name: 'list_risks', args: {} };
const CHART: Call = { name: 'show_chart', args: { title: 'Risks by status', from: 'list_risks', kind: 'bar', groupBy: 'status' } };
const FILE: Call = { name: 'offer_file', args: { title: 'Risks', from: 'list_risks', columns: [{ field: 'title', header: 'Risk' }] } };

beforeEach(() => {
    jest.clearAllMocks();
    sent = [];
    (assistantTools as jest.Mock).mockImplementation(toolSet);
});

it('the answer comes with the chart and the file, counted from the read, and both pass the guard on the way out', async () => {
    model([READ, CHART, FILE]);
    const { attachments } = await askAssistant(ctx, { question: 'chart our risks' });
    expect(attachments).toEqual([
        expect.objectContaining({ type: 'chart', points: [{ label: 'Open', value: 2 }, { label: 'Closed', value: 1 }], partial: false }),
        expect.objectContaining({ type: 'file', columns: ['Risk'], rows: [['A'], ['B'], ['C']] }),
    ]);
    expect(guardEgress).toHaveBeenCalledWith(ctx, expect.objectContaining({ attachments }), { source: 'assistant:outbound' });
});

it('the model is offered both and told the rule, and reads back the figures that are shown', async () => {
    model([READ, CHART]);
    await askAssistant(ctx, { question: 'chart our risks' });
    expect(sent[0].tools.map((t) => t.name)).toEqual(['list_risks', 'show_chart', 'offer_file']);
    expect(sent[0].system).toContain('call show_chart');
    expect(JSON.stringify(sent[2].history)).toContain('shown');
});

it('is offered neither where it can read nothing', async () => {
    (assistantTools as jest.Mock).mockImplementation(() => ({ ...toolSet(), tools: [] }));
    model([]);
    await askAssistant(ctx, { question: 'chart our risks' });
    expect(sent[0].tools).toEqual([]);
    expect(sent[0].system).not.toContain('show_chart');
});

it('a chart asked for before anything was read is an error the model reads, and no chart', async () => {
    model([CHART]);
    const answer = await askAssistant(ctx, { question: 'chart our risks' });
    expect(answer.attachments).toBeUndefined();
    expect(JSON.stringify(sent[1].history)).toContain('nothing was read in this turn yet');
});

it('an answer the product replaces, for a page it cannot vouch for, keeps no chart either', async () => {
    model([READ, CHART], 'Open /made-up-page to see the chart.');
    const answer = await askAssistant(ctx, { question: 'chart our risks' });
    expect(answer.sentence).toEqual({ code: 'SCREEN_NOT_VERIFIED' });
    expect(answer.attachments).toBeUndefined();
});

it('the stream sends them after the answer, and none when the guard refuses', async () => {
    const events: AssistantStreamEvent[] = [];
    model([READ, CHART]);
    await streamAssistant(ctx, { question: 'chart our risks' }, { emit: (e) => events.push(e) });
    expect(events.map((e) => e.type)).toEqual(['thinking', 'tool_call', 'tool_result', 'tool_call', 'tool_result', 'answer', 'attachments', 'done']);

    events.length = 0;
    model([READ, CHART]);
    (assertGuardAllowed as jest.Mock).mockImplementationOnce(() => {
        throw new Error('ai_guard_blocked: secret');
    });
    await streamAssistant(ctx, { question: 'chart our risks' }, { emit: (e) => events.push(e) });
    expect(events.map((e) => e.type)).not.toContain('attachments');
    expect(events.map((e) => e.type)).toContain('refusal');
});
