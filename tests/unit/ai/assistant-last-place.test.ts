/**
 * The assistant's last place goes to one question (launch gate H7).
 *
 * A turn takes up to minutes. While it was counted when it ended, every question
 * asked in those minutes found the last free place, and each was a paid call. So
 * the place is taken before the call, in the step that compares.
 *
 * WHAT IS REAL: the limiter with both of its stores, and the usecase. WHAT IS
 * MOCKED: the Redis client, the guard, the tenant's settings, the tool set, and
 * the model, which answers only once every question has been let in or refused.
 */
import { fakeRedis } from '../../helpers/fake-counter-redis';

let mockRedis: ReturnType<typeof fakeRedis> | null = null;
jest.mock('@/lib/redis', () => ({ getRedis: () => mockRedis }));
jest.mock('@/app-layer/ai/assistant/agents-stopped', () => ({ assistantStopped: async () => false }));
jest.mock('@/app-layer/ai/risk-assessment/feature-gate', () => ({ enforceFeatureGate: jest.fn() }));
jest.mock('@/app-layer/ai/guard', () => ({
    guardUntrustedInput: jest.fn().mockResolvedValue({ blocked: false, reviewRequired: false }),
    guardEgress: jest.fn().mockResolvedValue({ blocked: false, reviewRequired: false }),
    assertGuardAllowed: jest.fn(),
    assertNoReviewRequired: jest.fn(),
}));
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: async (_c: unknown, fn: (db: unknown) => unknown) =>
        fn({ tenantSecuritySettings: { findUnique: async () => null } }),
}));
jest.mock('@/app-layer/ai/decision-log', () => ({ logAiDecision: jest.fn(async () => 'row-1') }));
jest.mock('@/app-layer/usecases/assistant-profile', () => ({
    ...jest.requireActual('@/app-layer/usecases/assistant-profile'),
    readAssistantStanding: async () => ({ settings: {}, instructions: null, savesChats: false, memory: null }),
}));
// The workspace's module policy is a read; this one has the compliance product.
jest.mock('@/lib/server/module-policy-surface.server', () => ({
    ...jest.requireActual('@/lib/server/module-policy-surface.server'),
    readPolicyOf: async () => 'LEGACY',
}));
jest.mock('@/lib/mcp/auth', () => ({ resolveMcpInvocation: jest.fn(async () => ({ ctx: { tenantId: 't1' } })) }));
jest.mock('@/lib/agentic/flue/model-selection', () => ({
    ...jest.requireActual('@/lib/agentic/flue/model-selection'),
    RESIDENCY_SELECT: { aiResidency: true },
    residencyTermsFrom: () => ({}),
    resolveFlueModel: () => ({ ok: true, specifier: 'inflect-external/claude-haiku-4-5' }),
}));
jest.mock('@/app-layer/ai/assistant/turn-provider', () => ({
    ...jest.requireActual('@/app-layer/ai/assistant/turn-provider'),
    assistantProviderFor: jest.fn(),
}));
jest.mock('@/app-layer/ai/assistant/tools', () => ({
    ...jest.requireActual('@/app-layer/ai/assistant/tools'),
    assistantTools: () => ({
        tools: [],
        reviewRequired: () => false,
        omitted: [],
        externalConnections: [],
        proposals: () => [],
        quotedPaths: () => new Set<string>(),
        moduleReads: () => [],
        results: () => [],
    }),
}));

import { assistantProviderFor } from '@/app-layer/ai/assistant/turn-provider';
import { _resetForTesting, getUsageInfo, LIMITS, recordGeneration } from '@/app-layer/ai/risk-assessment/rate-limiter';
import { askAssistant, streamAssistant } from '@/app-layer/usecases/assistant';
import { resolveMcpInvocation } from '@/lib/mcp/auth';
import { makeRequestContext } from '../../helpers/make-context';

const AT_ONCE = 20;
const as = (userId: string) => makeRequestContext('ADMIN', { tenantId: 't1', userId });

/** A model that says nothing until `open`, and how many calls reached it. */
function slowModel(answer: () => unknown = () => ({ text: 'Done.', toolCalls: [], stopReason: 'end' })) {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    const complete = jest.fn(async () => {
        await gate;
        return answer();
    });
    (assistantProviderFor as jest.Mock).mockReturnValue({ complete });
    return { complete, open };
}

/** All at once, with the model let go only when nobody else is on the way to it. */
async function allAtOnce(asks: Array<() => Promise<unknown>>, model: ReturnType<typeof slowModel>) {
    const going = Promise.allSettled(asks.map((ask) => ask()));
    await new Promise((resolve) => setTimeout(resolve, 100));
    model.open();
    const settled = await going;
    return {
        answered: settled.filter((s) => s.status === 'fulfilled').length,
        refusedAs: [...new Set(settled.flatMap((s) => (s.status === 'rejected' ? [(s.reason as { details?: { reason?: string } }).details?.reason] : [])))].sort(),
    };
}

/** The same question on the stream, whose refusal is an event and not an error. */
async function streamed(ctx: ReturnType<typeof as>) {
    const refused: string[] = [];
    await streamAssistant(ctx, { question: 'how many risks?' }, {
        emit: (event) => { if (event.type === 'refusal') refused.push(event.sentence?.code ?? 'none'); },
    });
    if (refused.length > 0) throw Object.assign(new Error('refused'), { details: { reason: refused[0] } });
}

beforeEach(() => {
    jest.clearAllMocks();
    _resetForTesting();
});

describe.each([['the memory of the process', () => null], ['Redis', fakeRedis]])('counted in %s', (_store, make) => {
    beforeEach(() => { mockRedis = make(); });

    it(`${AT_ONCE} people at once, one place left in the day: one call`, async () => {
        for (let i = 1; i < LIMITS.TENANT_DAILY_QUOTA; i++) await recordGeneration('t1', `earlier-${i}`);
        const model = slowModel();
        const asks = Array.from({ length: AT_ONCE }, (_, i) => () => askAssistant(as(`u${i}`), { question: 'how many risks?' }));
        expect(await allAtOnce(asks, model)).toEqual({ answered: 1, refusedAs: ['AI_DAILY_LIMIT_REACHED'] });
        expect(model.complete).toHaveBeenCalledTimes(1);
        // The refused gave back what they took.
        expect((await getUsageInfo('t1')).used).toBe(LIMITS.TENANT_DAILY_QUOTA);
    });

    it(`${AT_ONCE} questions of one person at once, one place left in the minute: one call, streamed or not`, async () => {
        for (let i = 1; i < LIMITS.USER_PER_MINUTE_LIMIT; i++) await recordGeneration('t1', 'u1');
        const model = slowModel();
        const asks = Array.from({ length: AT_ONCE }, (_, i) => () => (i % 2 === 0
            ? askAssistant(as('u1'), { question: 'how many risks?' })
            : streamed(as('u1'))));
        expect(await allAtOnce(asks, model)).toEqual({ answered: 1, refusedAs: ['AI_TOO_MANY_REQUESTS', 'MINUTE_LIMIT'] });
        expect(model.complete).toHaveBeenCalledTimes(1);
        expect((await getUsageInfo('t1')).used).toBe(LIMITS.USER_PER_MINUTE_LIMIT);
    });

    it('what is counted stays as it was: a turn whose provider failed is, one that failed altogether is not', async () => {
        const ask = () => askAssistant(as('u1'), { question: 'how many risks?' });
        const model = slowModel(() => { throw new Error('overloaded'); });
        expect((await allAtOnce([ask], model)).answered).toBe(1);
        expect((await getUsageInfo('t1')).used).toBe(1);

        (resolveMcpInvocation as jest.Mock).mockRejectedValueOnce(new Error('unreachable'));
        await expect(ask()).rejects.toThrow('unreachable');
        expect((await getUsageInfo('t1')).used).toBe(1);
    });
});
