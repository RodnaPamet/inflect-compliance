/**
 * Agent memory, Step 6: the remember pass after a Tool Runner run
 * (`src/lib/agentic/tool-runner/remember.ts`; owner decision D-MEM-8).
 *
 * The pass is driven with a fake runtime and a fake client; every I/O
 * neighbour is mocked so each rule is observed by what it calls and records.
 */
jest.mock('@/env', () => ({ env: {} }));
jest.mock('@/lib/agentic/memory/remember-brake', () => ({ AGENT_MEMORY_REMEMBER_ACTIVE: true }));
jest.mock('@/app-layer/usecases/agent-memory', () => ({
    readRememberNeighbours: jest.fn(),
    writeExtractedMemories: jest.fn(),
}));
jest.mock('@/app-layer/usecases/agent-oversight-settings', () => ({
    readAgentOversightSettings: jest.fn(async () => ({ agentMemoryEnabled: true })),
}));
const guardMode = { value: 'BALANCED' };
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, fn: (db: unknown) => unknown) =>
        fn({ tenantSecuritySettings: { findUnique: async () => ({ aiGuardMode: guardMode.value }) } }),
    ),
}));
jest.mock('@/app-layer/ai/guard', () => ({
    guardUntrustedInput: jest.fn(async () => ({ blocked: false, reviewRequired: false, ruleIds: [] })),
    guardEgress: jest.fn(async () => ({ blocked: false, reviewRequired: false, ruleIds: [] })),
    resolveGuardMode: (s: { aiGuardMode?: string } | null) => (s?.aiGuardMode ?? 'BALANCED').toLowerCase(),
}));
jest.mock('@/app-layer/services/agent-memory-people', () => ({
    membersByEmail: jest.fn(async () => new Map()),
}));
const personalRuns = { value: new Set<string>() };
jest.mock('@/app-layer/services/personal-run-text', () => ({
    runsWithPersonalData: jest.fn(async () => personalRuns.value),
}));
jest.mock('@/lib/agentic/drivers/step-recorder', () => ({ recordStep: jest.fn(async () => undefined) }));
jest.mock('@/lib/agentic/tool-runner/model-decision', () => ({ recordToolRunnerDecision: jest.fn(async () => undefined) }));
jest.mock('@/lib/agentic/tool-runner/client', () => ({ lastRequestShape: () => null }));
jest.mock('@/lib/agentic/tool-runner/tools', () => ({ TOOL_RUNNER_GUARD_SOURCE: 'tool-runner' }));
jest.mock('@/lib/agentic/engine-tools', () => ({
    stepVerdictOf: (o: { blocked: boolean; reviewRequired: boolean }) =>
        o.blocked ? 'QUARANTINED' : o.reviewRequired ? 'FLAGGED' : 'CLEAN',
}));
jest.mock('@/app-layer/ai/decision-log', () => ({ computeInputDigest: () => 'sha256:digest' }));
jest.mock('@/lib/observability/integration-metrics', () => ({ recordAgentMemoryRemember: jest.fn() }));
jest.mock('@/lib/observability/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn() } }));

import { rememberAfterRun, type RememberRuntime } from '@/lib/agentic/tool-runner/remember';
import { readRememberNeighbours, writeExtractedMemories } from '@/app-layer/usecases/agent-memory';
import { readAgentOversightSettings } from '@/app-layer/usecases/agent-oversight-settings';
import { guardUntrustedInput } from '@/app-layer/ai/guard';
import { membersByEmail } from '@/app-layer/services/agent-memory-people';
import { recordStep } from '@/lib/agentic/drivers/step-recorder';
import { recordToolRunnerDecision } from '@/lib/agentic/tool-runner/model-decision';
import { recordAgentMemoryRemember } from '@/lib/observability/integration-metrics';
import { logger } from '@/lib/observability/logger';
import { ConflictError } from '@/lib/errors/types';
import type { WorkflowDefinition } from '@/lib/agentic/workflow-types';
import { makeRequestContext } from '../../helpers/make-context';

const neighbours = readRememberNeighbours as jest.MockedFunction<typeof readRememberNeighbours>;
const write = writeExtractedMemories as jest.MockedFunction<typeof writeExtractedMemories>;
const steps = recordStep as jest.MockedFunction<typeof recordStep>;

const FACT_A = 'Evidence for access reviews goes to the GRC folder.';
const FACT_B = 'ana@example.com approves vendor reviews.';

function def(opts: { key?: string; mode?: 'RECALL' | 'RECALL_AND_REMEMBER'; categories?: string[] } = {}): WorkflowDefinition {
    return {
        key: opts.key ?? 'agent-profile:p1@v3',
        profile: {
            version: 3,
            memory: {
                mode: opts.mode ?? 'RECALL_AND_REMEMBER',
                retentionDays: 90,
                categories: opts.categories ?? ['FACT', 'PREFERENCE'],
            },
        },
    } as unknown as WorkflowDefinition;
}

function reply(text: string, stop = 'end_turn') {
    return { model: 'claude-test', stop_reason: stop, content: [{ type: 'text', text }], usage: { input_tokens: 100, output_tokens: 50 } };
}

function runtime(
    replies: unknown[],
    over: Partial<RememberRuntime> & { ctxOver?: Record<string, unknown>; definition?: WorkflowDefinition } = {},
) {
    const create = jest.fn();
    for (const r of replies) create.mockResolvedValueOnce(r);
    let total = 0;
    let seq = 10;
    const rt: RememberRuntime = {
        ctx: makeRequestContext('ADMIN', { agentId: 'agent-1', ...(over.ctxOver ?? {}) }),
        runId: 'run-1',
        def: over.definition ?? def(),
        client: { beta: { messages: { create } } } as unknown as RememberRuntime['client'],
        // The Tool Runner's own binding, as `execute.ts` lends it.
        guardSource: 'tool-runner',
        recordDecision: (request, usage, model, latencyMs) =>
            recordToolRunnerDecision(
                makeRequestContext('ADMIN'),
                'run-1',
                over.definition ?? def(),
                request,
                null,
                usage,
                model,
                latencyMs,
            ),
        budget: { remaining: () => 1_000_000, charge: jest.fn(() => null), used: () => 0 } as unknown as RememberRuntime['budget'],
        runner: { model: 'claude-test' },
        policyCardVersion: 4,
        signal: new AbortController().signal,
        beforeModelCall: jest.fn(async () => false),
        checkKill: jest.fn(async () => false),
        stopped: () => false,
        stopAtCap: jest.fn(),
        addTokens: (n) => (total += n),
        nextSeq: () => seq++,
        sinceActivity: () => 5,
        markActivity: () => undefined,
        ...over,
    };
    return { rt, create };
}

const CONVERSATION = {
    messages: [
        { role: 'user', content: 'Review last quarter’s access reviews.' },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'review rows…' }] },
    ],
    finalText: 'All reviews closed.',
};

const extraction = (facts: { text: string; category: string; namesPerson: boolean }[]) => reply(JSON.stringify({ facts }));

beforeEach(() => {
    jest.clearAllMocks();
    guardMode.value = 'BALANCED';
    personalRuns.value = new Set();
    neighbours.mockResolvedValue({ ok: true, neighbours: [[], []] });
    write.mockResolvedValue({ results: [], written: 2, duplicates: 0 });
});

/**
 * Every value a sink received, as one string, to assert no fact text reached it.
 * The decision row's REQUEST argument is left out: `logAiDecision` stores only
 * its digest. Its output summary (argument 5) is in, and must be null.
 */
function sinks(): string {
    return JSON.stringify([
        steps.mock.calls,
        (recordToolRunnerDecision as jest.Mock).mock.calls.map((c: unknown[]) => [c[1], c[4], c[5], c[6]]),
        (recordAgentMemoryRemember as jest.Mock).mock.calls,
        (logger.info as jest.Mock).mock.calls,
        (logger.warn as jest.Mock).mock.calls,
    ]);
}

describe('remember after a Tool Runner run', () => {
    it('a version that does not remember reads nothing and records nothing', async () => {
        const { rt, create } = runtime([], { definition: def({ mode: 'RECALL' }) });
        const out = await rememberAfterRun(rt, CONVERSATION);
        expect(out).toMatchObject({ outcome: 'skipped', reason: 'NOT_REMEMBERING' });
        expect(readAgentOversightSettings).not.toHaveBeenCalled();
        expect(create).not.toHaveBeenCalled();
        expect(recordAgentMemoryRemember).not.toHaveBeenCalled();
        expect(steps).not.toHaveBeenCalled();
    });

    it('extracts, links the one member an address names, and writes through the one writer', async () => {
        (membersByEmail as jest.Mock).mockResolvedValue(new Map([['ana@example.com', 'user-ana']]));
        const { rt, create } = runtime([
            extraction([
                { text: FACT_A, category: 'PREFERENCE', namesPerson: false },
                { text: FACT_B, category: 'FACT', namesPerson: true },
            ]),
        ]);
        const out = await rememberAfterRun(rt, CONVERSATION);

        expect(out).toMatchObject({ outcome: 'written', extracted: 2, written: 2 });
        // No fact resembled a memory: the decision call is not made.
        expect(create).toHaveBeenCalledTimes(1);
        const [request] = create.mock.calls[0];
        expect(request).not.toHaveProperty('tools');
        expect(request).not.toHaveProperty('thread');
        expect(request.model).toBe('claude-test');
        expect(request.messages[0].content).toContain('<run_material source="tools">');

        expect(write).toHaveBeenCalledWith(
            rt.ctx,
            {
                agentId: 'agent-1',
                sourceRunId: 'run-1',
                policyCardVersion: 4,
                profileVersion: 3,
                retentionDays: 90,
                items: [
                    { text: FACT_A, category: 'PREFERENCE', guardVerdict: 'CLEAN', subjectUserId: null, supersedesId: null },
                    { text: FACT_B, category: 'FACT', guardVerdict: 'CLEAN', subjectUserId: 'user-ana', supersedesId: null },
                ],
            },
            expect.anything(),
        );
        // One MODEL_CALL step, its purpose and the pass's counts; the decision row carries no answer.
        expect(steps).toHaveBeenCalledTimes(1);
        const [, , , kind, step] = steps.mock.calls[0];
        expect(kind).toBe('MODEL_CALL');
        expect(step).toMatchObject({
            status: 'DONE',
            input: { modelCalls: 1, purpose: 'memory-extraction' },
            output: { remembered: { outcome: 'written', written: 2, extracted: 2 } },
        });
        expect((recordToolRunnerDecision as jest.Mock).mock.calls[0][4]).toBeNull();
        expect(recordAgentMemoryRemember).toHaveBeenCalledWith({ outcome: 'written', reason: undefined });
        expect(sinks()).not.toContain('GRC folder');
        expect(sinks()).not.toContain('ana@example.com');
    });

    it('asks the decision call only for facts with neighbours, and supersedes only a memory it was shown', async () => {
        neighbours.mockResolvedValue({
            ok: true,
            neighbours: [[{ id: 'm1', text: 'Evidence goes to SharePoint.', category: 'PREFERENCE', score: 0.9 }]],
        });
        const { rt, create } = runtime([
            extraction([{ text: FACT_A, category: 'PREFERENCE', namesPerson: false }]),
            reply(JSON.stringify({ decisions: [{ fact: 0, action: 'SUPERSEDE', memoryId: 'm1' }] })),
        ]);
        const out = await rememberAfterRun(rt, CONVERSATION);
        expect(out.outcome).toBe('written');
        expect(create).toHaveBeenCalledTimes(2);
        expect(write.mock.calls[0][1].items).toEqual([
            { text: FACT_A, category: 'PREFERENCE', guardVerdict: 'CLEAN', subjectUserId: null, supersedesId: 'm1' },
        ]);
        expect(steps.mock.calls.map((c) => (c[4] as { input: { purpose: string } }).input.purpose)).toEqual([
            'memory-extraction',
            'memory-decision',
        ]);
        expect(sinks()).not.toContain('SharePoint');
    });

    it('a NONE decision writes nothing', async () => {
        neighbours.mockResolvedValue({ ok: true, neighbours: [[{ id: 'm1', text: 'x', category: 'FACT', score: 0.95 }]] });
        const { rt } = runtime([
            extraction([{ text: FACT_A, category: 'FACT', namesPerson: false }]),
            reply(JSON.stringify({ decisions: [{ fact: 0, action: 'NONE' }] })),
        ]);
        expect(await rememberAfterRun(rt, CONVERSATION)).toMatchObject({ outcome: 'nothing', none: 1 });
        expect(write).not.toHaveBeenCalled();
    });

    it('drops a fact of a kind the version does not keep, a flagged fact and a person it cannot link', async () => {
        (guardUntrustedInput as jest.Mock).mockImplementation(async (_ctx: unknown, text: string) => ({
            // A marker only this stub flags: an order to the agent is now
            // dropped before the guard (Step 10), so the guard's own drop is
            // shown on a fact the directive rule leaves alone.
            blocked: text.includes('payload-7f'),
            reviewRequired: text.includes('payload-7f'),
            ruleIds: [],
        }));
        const { rt } = runtime([
            extraction([
                { text: 'The run concluded fine.', category: 'OUTCOME', namesPerson: false },
                { text: 'The export carries payload-7f in every row.', category: 'FACT', namesPerson: false },
                { text: 'bob@elsewhere.com signs off.', category: 'FACT', namesPerson: true },
                { text: 'Ana signs off.', category: 'FACT', namesPerson: true },
            ]),
        ]);
        const out = await rememberAfterRun(rt, CONVERSATION);
        expect(out).toMatchObject({ outcome: 'nothing', extracted: 4, dropped: { category: 1, directive: 0, guard: 1, person: 2 } });
        expect(write).not.toHaveBeenCalled();
    });

    it.each([
        ['a Test run', { definition: def({ key: 'agent-profile:p1@v3:test-run' }) }, 'TEST_RUN'],
        ['a run an A2A peer started', { ctxOver: { a2aInbound: { peerId: 'peer-1' } } }, 'A2A_STARTED'],
    ])('%s never remembers', async (_label, over, reason) => {
        const { rt, create } = runtime([], over as Parameters<typeof runtime>[1]);
        expect(await rememberAfterRun(rt, CONVERSATION)).toMatchObject({ outcome: 'skipped', reason });
        expect(create).not.toHaveBeenCalled();
    });

    it('a run that read a person’s own data sends nothing, writes nothing, and records why', async () => {
        personalRuns.value = new Set(['run-1']);
        const { rt, create } = runtime([]);
        expect(await rememberAfterRun(rt, CONVERSATION)).toMatchObject({ outcome: 'skipped', reason: 'PERSONAL_SOURCE' });
        expect(create).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();
        expect(recordAgentMemoryRemember).toHaveBeenCalledWith(expect.objectContaining({ reason: 'PERSONAL_SOURCE' }));
    });

    it('skips with the workspace switch off, the guard in audit mode, or the budget spent', async () => {
        (readAgentOversightSettings as jest.Mock).mockResolvedValueOnce({ agentMemoryEnabled: false });
        const off = runtime([]);
        expect(await rememberAfterRun(off.rt, CONVERSATION)).toMatchObject({ reason: 'NOT_REMEMBERING' });

        guardMode.value = 'AUDIT';
        const audit = runtime([]);
        expect(await rememberAfterRun(audit.rt, CONVERSATION)).toMatchObject({ reason: 'GUARD_AUDIT_MODE' });
        guardMode.value = 'BALANCED';

        const spent = runtime([]);
        spent.rt = { ...spent.rt, budget: { ...spent.rt.budget, remaining: () => 10 } as RememberRuntime['budget'] };
        expect(await rememberAfterRun(spent.rt, CONVERSATION)).toMatchObject({ reason: 'BUDGET_SPENT' });
        for (const r of [off, audit, spent]) expect(r.create).not.toHaveBeenCalled();
    });

    it('a stop before the call sends nothing; a kill read after it writes nothing', async () => {
        const before = runtime([], { beforeModelCall: jest.fn(async () => true) });
        expect(await rememberAfterRun(before.rt, CONVERSATION)).toMatchObject({ reason: 'RUN_STOPPED' });
        expect(before.create).not.toHaveBeenCalled();

        const after = runtime([extraction([{ text: FACT_A, category: 'FACT', namesPerson: false }])], {
            checkKill: jest.fn(async () => true),
        });
        expect(await rememberAfterRun(after.rt, CONVERSATION)).toMatchObject({ reason: 'RUN_STOPPED' });
        expect(write).not.toHaveBeenCalled();
        // The call was made, so it is on the ledger.
        expect(steps).toHaveBeenCalledTimes(1);
    });

    it('an answer that will not read writes nothing, and a writer refusal leaves the run alone', async () => {
        const prose = runtime([reply('I learned a lot today.')]);
        expect(await rememberAfterRun(prose.rt, CONVERSATION)).toMatchObject({ outcome: 'failed', reason: 'EXTRACTION_UNREADABLE' });
        expect(write).not.toHaveBeenCalled();

        write.mockRejectedValueOnce(new ConflictError('This agent’s memory is full.', { reason: 'AGENT_MEMORY_FULL' }));
        const full = runtime([extraction([{ text: FACT_A, category: 'FACT', namesPerson: false }])]);
        expect(await rememberAfterRun(full.rt, CONVERSATION)).toMatchObject({ outcome: 'failed', reason: 'AGENT_MEMORY_FULL' });
    });

    it('never throws: an unexpected error is metered and logged by its name only', async () => {
        neighbours.mockRejectedValueOnce(new TypeError(`boom ${FACT_A}`));
        const { rt } = runtime([extraction([{ text: FACT_A, category: 'FACT', namesPerson: false }])]);
        await expect(rememberAfterRun(rt, CONVERSATION)).resolves.toMatchObject({ outcome: 'error', reason: 'ERROR' });
        expect(recordAgentMemoryRemember).toHaveBeenCalledWith({ outcome: 'error', reason: 'ERROR' });
        expect(sinks()).not.toContain('GRC folder');
    });
});
