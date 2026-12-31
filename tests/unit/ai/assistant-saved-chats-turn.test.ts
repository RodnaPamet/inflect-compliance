/**
 * A streamed turn and its saved chat: what is saved is what the person was
 * shown, only where both switches are on, and never at the cost of the answer.
 */

let mockAllowed = true;
let mockProfile: { personalInstructions: null; savesChats: boolean } | null = null;
const mockAddTurn = jest.fn();
let mockEarlier: { chatId: string }[] = [];
jest.mock('@/app-layer/repositories/AssistantChatRepository', () => ({
    ASSISTANT_SEARCH_BATCH: 100,
    AssistantChatRepository: {
        addTurn: (...args: unknown[]) => mockAddTurn(...args),
        wordsBefore: async () => mockEarlier.map((t) => ({ id: t.chatId, createdAt: new Date(0), chatQuestion: 'Which deals are open?', chatAnswer: 'Northwind.', ...t })),
        byIds: async () => mockEarlier.map((t) => ({ id: t.chatId, chatTitle: 't', coversCompliance: true, coversKeys: ['crm.view'], turnCount: 1, lastTurnAt: new Date(0) })),
    },
}));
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
        fn({
            tenantSecuritySettings: { findUnique: async () => ({ assistantChatsEnabled: mockAllowed }) },
            assistantProfile: { findUnique: async () => mockProfile },
            $queryRaw: async () => [{ id: 'membership' }],
        }),
    ),
}));
// The workspace's module policy is a read; this one has the compliance product.
jest.mock('@/lib/server/module-policy-surface.server', () => ({
    ...jest.requireActual('@/lib/server/module-policy-surface.server'),
    readPolicyOf: async () => 'LEGACY',
}));
jest.mock('@/app-layer/usecases/task-reminders', () => ({ ownReminderTimeZone: async () => 'Europe/Sofia' }));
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

import { askAssistant, streamAssistant } from '@/app-layer/usecases/assistant';
import { logAiDecision } from '@/app-layer/ai/decision-log';
import { assertGuardAllowed } from '@/app-layer/ai/guard';
import { assistantProviderFor } from '@/app-layer/ai/assistant/turn-provider';
import { assistantTools } from '@/app-layer/ai/assistant/tools';
import type { AssistantStreamEvent } from '@/app-layer/ai/assistant/stream-events';
import { makeRequestContext } from '../../helpers/make-context';

const ctx = makeRequestContext('ADMIN', { tenantId: 't1', userId: 'u1' });

const events: AssistantStreamEvent[] = [];
const turn = (over: object = {}, as: object = {}, opts: object = {}) =>
    streamAssistant({ ...ctx, ...as }, { question: 'Which risks are open?', chat: { id: null }, ...over }, { emit: (e) => events.push(e), ...opts });
const saved = () => events.filter((e) => e.type === 'saved');

beforeEach(() => {
    jest.clearAllMocks();
    events.length = 0;
    mockAllowed = true;
    mockProfile = null;
    mockEarlier = [];
    mockAddTurn.mockResolvedValue('chat-1');
    const run = async () => '[]';
    (assistantTools as jest.Mock).mockImplementation(() => ({
        tools: [{ name: 'list_risks', description: 'Lists risks.', jsonSchema: { type: 'object', properties: {} }, run }],
        reviewRequired: () => false,
        omitted: [],
        externalConnections: [],
        proposals: () => [],
        quotedPaths: () => new Set<string>(),
        moduleReads: () => [],
        results: () => [],
    }));
    let calls = 0;
    (assistantProviderFor as jest.Mock).mockReturnValue({
        complete: async () =>
            calls++ === 0
                ? { text: null, toolCalls: [{ id: 'c1', name: 'list_risks', args: {} }], stopReason: 'tool_use' }
                : { text: 'Two are.', toolCalls: [], stopReason: 'end' },
    });
});

it('saves what was shown, and tells the window which chat it is in before the turn ends', async () => {
    await turn({ chat: { id: 'chat-0' } });
    expect(events.map((e) => e.type)).toEqual(['thinking', 'tool_call', 'tool_result', 'answer', 'saved', 'done']);
    expect(saved()).toEqual([{ type: 'saved', chatId: 'chat-1', keepDays: 90 }]);
    const [, , chatId, written, chat] = mockAddTurn.mock.calls[0];
    expect(chatId).toBe('chat-0');
    expect(written).toMatchObject({ question: 'Which risks are open?', answer: 'Two are.', agent: null });
    expect(JSON.parse(written.replay).map((e: { type: string }) => e.type)).toEqual(['tool_call', 'tool_result', 'answer']);
    expect(chat).toMatchObject({ title: 'Which risks are open?', cover: { compliance: true, keys: expect.arrayContaining(['risks.view', 'role:canAudit']) } });
    expect(chat.cover.keys.filter((key: string) => key.startsWith('crm'))).toEqual([]);
});

it('a save that fails leaves the answer, and says that it was not saved', async () => {
    mockAddTurn.mockRejectedValue(new Error('disk full'));
    await turn();
    expect(events.map((e) => e.type)).toEqual(['thinking', 'tool_call', 'tool_result', 'answer', 'saved', 'done']);
    expect(saved()).toEqual([{ type: 'saved', chatId: null, keepDays: 90 }]);
});

it.each([
    ['the owner has not turned it on', () => void (mockAllowed = false), {}, {}, {}],
    ['the person has turned it off', () => void (mockProfile = { personalInstructions: null, savesChats: false }), {}, {}, {}],
    ['a window that knows no saved chats asks', () => undefined, { chat: undefined }, {}, {}],
    ['a key asks', () => undefined, {}, { apiKeyId: 'key-1' }, {}],
    ['the person stopped it', () => undefined, {}, {}, { signal: AbortSignal.abort() }],
])('saves nothing, and says nothing of it, where %s', async (_when, set, over, as, opts) => {
    set();
    await turn(over, as, opts);
    expect(mockAddTurn).not.toHaveBeenCalled();
    expect(saved()).toEqual([]);
    expect(events.at(-1)?.type).toBe('done');
});

it('saves no question that was refused, and none asked outside the window', async () => {
    (assertGuardAllowed as jest.Mock).mockImplementationOnce(() => {
        throw new Error('ai_guard_blocked: secret');
    });
    await turn();
    expect(events.map((e) => e.type)).toContain('refusal');
    await askAssistant(ctx, { question: 'Which risks are open?', chat: { id: null } });
    expect(mockAddTurn).not.toHaveBeenCalled();
});

it.each([[[{ chatId: 'chat-7' }], true, ['crm.view']], [[], false, []]])(
    'given an earlier chat, the chat is held to what that one was, and the log shows the answer to its asker alone: %j',
    async (earlier, withheld, keys) => {
        mockEarlier = earlier;
        let calls = 0;
        (assistantProviderFor as jest.Mock).mockReturnValue({
            complete: async () =>
                calls++ === 0
                    ? { text: null, toolCalls: [{ id: 'c1', name: 'search_my_chats', args: { words: ['deals'] } }], stopReason: 'tool_use' }
                    : { text: 'Northwind was.', toolCalls: [], stopReason: 'end' },
        });
        await turn({}, { heldModules: ['CRM'], appPermissions: { ...ctx.appPermissions, crm: { ...ctx.appPermissions.crm, view: true } } });
        expect(mockAddTurn.mock.calls[0][4]).toMatchObject({ cover: { compliance: true, keys } });
        expect(logAiDecision).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ readPersonalData: withheld }));
    },
);
