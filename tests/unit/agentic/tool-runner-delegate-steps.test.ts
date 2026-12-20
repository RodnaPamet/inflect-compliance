/**
 * The Tool Runner's `delegate` tool, step by step (Step 2e, #4594).
 *
 * The run-level behaviour (a child's calls on the wire, the caps, a kill
 * mid-child) is driven through the real engine in `tool-runner-driver.test.ts`.
 * This file holds the order of one delegation, which a scripted model can
 * reach only a few steps of:
 *
 *   • each refusal, in the design's order, answers with its own sentence and
 *     records ONE marker step naming its outcome, never the task or the name
 *     the model sent;
 *   • the child is built from the parent's OFFERED set and the run's own
 *     skills, and its tool calls are counted per child turn;
 *   • every way a child can end that is not an answer reaches the parent as an
 *     error it reads, and only an answer that passed the guard is returned.
 */
const mockSteps: Array<{ seq: number; kind: string; rec: Record<string, unknown> }> = [];
jest.mock('@/lib/agentic/drivers/step-recorder', () => ({
    recordStep: jest.fn(async (_ctx: unknown, _runId: string, seq: number, kind: string, rec: Record<string, unknown>) => {
        mockSteps.push({ seq, kind, rec });
    }),
}));

const mockGuardEgress = jest.fn();
jest.mock('@/app-layer/ai/guard', () => ({
    guardEgress: (...args: unknown[]) => mockGuardEgress(...args),
}));

const mockGuardDelegateAnswer = jest.fn();
jest.mock('@/lib/agentic/engine-tools', () => ({
    ...jest.requireActual('@/lib/agentic/engine-tools'),
    guardDelegateAnswer: (...args: unknown[]) => mockGuardDelegateAnswer(...args),
}));

const mockToolsFor = jest.fn();
jest.mock('@/lib/agentic/tool-runner/tools', () => ({
    ...jest.requireActual('@/lib/agentic/tool-runner/tools'),
    toolRunnerToolsFor: (...args: unknown[]) => mockToolsFor(...args),
}));

const mockLockedParams = jest.fn((input: Record<string, unknown>) => ({ model: 'claude-test', messages: [], stream: false, input }));
jest.mock('@/lib/agentic/tool-runner/params', () => ({
    ...jest.requireActual('@/lib/agentic/tool-runner/params'),
    lockedParams: (input: Record<string, unknown>) => mockLockedParams(input),
}));

import type { BetaToolRunContext } from '@anthropic-ai/sdk/lib/tools/BetaRunnableTool';

import type { RequestContext } from '@/app-layer/types';
import type { ProfileSubagent } from '@/lib/agentic/agent-profile';
import type { ReviewLatch } from '@/lib/agentic/engine-tools';
import type { MountedSkillPin } from '@/lib/agentic/flue/skills/mount-gate';
import type { ResolvedSkillDocument } from '@/lib/agentic/flue/skills/resolve';
import type { EffectiveRunCaps, RunCapHalt } from '@/lib/agentic/run-caps';
import {
    CHILD_STOP_MESSAGES,
    DELEGATE_TASK_MAX_CHARS,
    SUBAGENT_TURNS_EXHAUSTED_MESSAGE,
    childSkills,
    delegateTool,
    delegationRefusalMessage,
    type ChildLoopResult,
    type ChildLoopRunner,
    type DelegationContext,
    type DelegationRefusal,
} from '@/lib/agentic/tool-runner/delegate';
import type { RunSkills } from '@/lib/agentic/tool-runner/skills';
import { SerialQueue, TurnCallCounter, type RunStop, type ToolRunBinding } from '@/lib/agentic/tool-runner/tools';
import type { WorkflowDefinition } from '@/lib/agentic/workflow-types';
import type { McpInvocation } from '@/lib/mcp/authorize';

const ANALYST: ProfileSubagent = {
    name: 'analyst',
    instructions: 'Read the risks and summarise them.',
    toolNames: ['list_risks'],
    skillRefs: [],
    maxTurns: 3,
};

const CLEAN = { verdict: 'CLEAN', ruleIds: [] };

function runnable(name: string) {
    return { type: 'custom', name, description: name, input_schema: { type: 'object' }, parse: (c: unknown) => c, run: async () => '' };
}

function answered(over: Partial<ChildLoopResult> = {}): ChildLoopResult {
    return { calls: 1, namedStop: null, lastStopReason: 'end_turn', failure: null, lastText: 'Three risks are open.', ...over };
}

interface Harness {
    readonly dc: DelegationContext;
    readonly binding: ToolRunBinding;
    readonly halts: RunCapHalt[];
    readonly failures: () => number;
    readonly setStop: (stop: RunStop | null) => void;
    readonly reviewCheck: jest.Mock;
    readonly runLoop: jest.Mock;
}

function harness(opts: {
    subagents?: readonly ProfileSubagent[];
    stepHalt?: RunCapHalt | null;
    toolCallsPerTurn?: number;
    delegationsPerTurn?: number;
    kill?: boolean;
    breaker?: boolean;
    skills?: RunSkills;
    parentOffered?: readonly string[];
    verdict?: { verdict: string; ruleIds: string[] };
    runLoop?: ChildLoopRunner;
} = {}): Harness {
    let seq = 7;
    let stop: RunStop | null = null;
    let failures = 0;
    const halts: RunCapHalt[] = [];
    const parentTurns = new TurnCallCounter(opts.toolCallsPerTurn ?? 4);
    const binding: ToolRunBinding = {
        ctx: { tenantId: 't-1', requestId: 'r-1' } as unknown as RequestContext,
        runId: 'run-1',
        budget: { charge: () => opts.stepHalt ?? null, used: () => 5 } as unknown as ToolRunBinding['budget'],
        subagent: null,
        nextSeq: () => seq++,
        peekSeq: () => seq,
        stopped: () => stop,
        stopAtCap: (halt) => {
            halts.push(halt);
            stop = { kind: 'CAP', halt };
        },
        checkKill: async () => {
            if (opts.kill) stop = { kind: 'KILL' };
            return opts.kill === true;
        },
        checkBreaker: async () => opts.breaker === true,
        takeVerdict: () => opts.verdict as ReturnType<ToolRunBinding['takeVerdict']>,
        noteOrigin: () => undefined,
        originOf: () => undefined,
        forgetOrigin: () => undefined,
        onFailure: () => {
            failures += 1;
        },
        admitToolCall: () => parentTurns.admit('parent', 1),
        deferredTools: new Set<string>(['propose_task']),
        latchDeferral: () => undefined,
    };
    const reviewCheck = jest.fn();
    const runLoop = jest.fn(opts.runLoop ?? (async () => answered()));
    const dc: DelegationContext = {
        binding,
        invocation: { agentId: 'agent-1' } as unknown as McpInvocation,
        def: { key: 'agent-profile:p@v1', readOnly: true } as unknown as WorkflowDefinition,
        caps: {} as EffectiveRunCaps,
        skills: opts.skills ?? { documents: [], pins: [] },
        subagents: opts.subagents ?? [ANALYST],
        turnCaps: { delegationsPerTurn: opts.delegationsPerTurn ?? 2, toolCallsPerTurn: opts.toolCallsPerTurn ?? 4 },
        turnCalls: new TurnCallCounter(opts.toolCallsPerTurn ?? 4),
        parentTurn: () => 1,
        review: { check: reviewCheck } as unknown as ReviewLatch,
        observe: () => undefined,
        parentOffered: new Set(opts.parentOffered ?? ['list_risks', 'list_controls']),
        parentSignal: new AbortController().signal,
        runLoop,
    };
    return {
        dc,
        binding,
        halts,
        failures: () => failures,
        setStop: (s) => {
            stop = s;
        },
        reviewCheck,
        runLoop,
    };
}

function toolOf(dc: DelegationContext) {
    const tool = delegateTool(dc, new SerialQueue());
    if (!tool) throw new Error('expected a delegate tool');
    return tool;
}

const CONTEXT = { toolUse: { id: 'toolu_1' } } as unknown as BetaToolRunContext;

async function delegateWith(h: Harness, args: Record<string, unknown>, context: BetaToolRunContext | 'none' = CONTEXT) {
    try {
        return { text: await toolOf(h.dc).run(args, context === 'none' ? undefined : context), error: null as Error | null };
    } catch (err) {
        return { text: null, error: err as Error };
    }
}

function marker() {
    const markers = mockSteps.filter((s) => s.rec.toolCalled === 'delegate');
    expect(markers).toHaveLength(1);
    return markers[0]!.rec as {
        status: string;
        label: string;
        guardVerdict?: string;
        guardRuleIds?: string[];
        input: Record<string, unknown>;
        output: { outcome: string; modelCalls: number; toolCalls: number };
    };
}

beforeEach(() => {
    mockSteps.length = 0;
    mockGuardEgress.mockReset().mockResolvedValue(CLEAN);
    mockGuardDelegateAnswer.mockReset().mockResolvedValue(undefined);
    mockToolsFor.mockReset().mockReturnValue({ tools: [runnable('list_risks')], omitted: [] });
    mockLockedParams.mockClear();
});

describe('the tool itself', () => {
    it('is offered only to a version that defines sub-agents, and lists their names and nothing else', () => {
        expect(delegateTool(harness({ subagents: [] }).dc, new SerialQueue())).toBeNull();

        const tool = toolOf(harness({ subagents: [ANALYST, { ...ANALYST, name: 'reviewer' }] }).dc);
        // The runnable type is a union of every client tool shape; only the
        // custom shape carries a description and an input schema.
        if (!('input_schema' in tool)) throw new Error('expected a custom tool');
        expect(tool.type).toBe('custom');
        expect(tool.name).toBe('delegate');
        expect(tool.description).toContain('The sub-agents are: analyst, reviewer.');
        expect(tool.description).not.toContain(ANALYST.instructions);
        expect(tool.input_schema).toMatchObject({
            properties: {
                subagent: { enum: ['analyst', 'reviewer'] },
                task: { minLength: 1, maxLength: DELEGATE_TASK_MAX_CHARS },
            },
            required: ['subagent', 'task'],
            additionalProperties: false,
        });
    });
});

describe('refused before a step is spent', () => {
    it('a stop already latched refuses the call and records nothing', async () => {
        const h = harness();
        h.setStop({ kind: 'OPERATOR_ABORT' });
        const r = await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        expect(r.error?.message).toBe('This run was aborted by an operator.');
        expect(mockSteps).toHaveLength(0);
        expect(h.runLoop).not.toHaveBeenCalled();
    });

    it('a STEPS cap reached latches the halt and refuses with its message', async () => {
        const halt = { kind: 'STEPS', limit: 5, source: 'PROFILE', used: 5, message: 'run_cap_reached: steps' } as unknown as RunCapHalt;
        const h = harness({ stepHalt: halt });
        const r = await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        expect(r.error?.message).toBe('run_cap_reached: steps');
        expect(h.halts).toEqual([halt]);
        expect(mockSteps).toHaveLength(0);
    });

    it('a turn past its tool-call cap records one refused step and never reads the arguments', async () => {
        const h = harness({ toolCallsPerTurn: 1 });
        await delegateWith(h, { subagent: 'analyst', task: 'First.' });
        mockSteps.length = 0;
        const r = await delegateWith(h, { subagent: 'analyst', task: 'Second.' });
        expect(r.error?.message).toMatch(/^tool_calls_per_turn_exceeded: this turn has already made 1 tool call,/);
        expect(mockSteps).toHaveLength(1);
        expect(mockSteps[0]!.rec).toMatchObject({ status: 'FAILED', output: { refused: 'TOOL_CALLS_PER_TURN_EXCEEDED', cap: 1 } });
        expect(h.runLoop).toHaveBeenCalledTimes(1);
    });
});

describe('each refusal inside the delegation records one marker naming its outcome', () => {
    it.each<[string, unknown]>([
        ['a name no sub-agent has', 'auditor'],
        ['a name that is not a string', 42],
        ['no name at all', undefined],
    ])('%s is SUBAGENT_NOT_DEFINED, and the name is never echoed', async (_label, subagent) => {
        const h = harness();
        const r = await delegateWith(h, { subagent, task: 'Summarise.' });
        expect(r.error?.message).toBe(delegationRefusalMessage('SUBAGENT_NOT_DEFINED', null));
        expect(r.error?.message).not.toContain('auditor');
        const m = marker();
        expect(m).toMatchObject({ status: 'FAILED', label: 'delegate', output: { outcome: 'SUBAGENT_NOT_DEFINED', modelCalls: 0 } });
        expect(m.input).not.toHaveProperty('agent');
        expect(h.failures()).toBe(1);
        expect(mockGuardEgress).not.toHaveBeenCalled();
    });

    it.each<[string, unknown]>([
        ['an empty task', ''],
        ['a task of only spaces', '   \n '],
        ['a task one character too long', 'x'.repeat(DELEGATE_TASK_MAX_CHARS + 1)],
        ['a task that is not a string', { text: 'Summarise.' }],
    ])('%s is SUBAGENT_TASK_INVALID, labelled with the sub-agent', async (_label, task) => {
        const h = harness();
        const r = await delegateWith(h, { subagent: 'analyst', task });
        expect(r.error?.message).toBe(`subagent_task_invalid: a delegation carries a task of 1 to ${DELEGATE_TASK_MAX_CHARS} characters.`);
        const m = marker();
        expect(m).toMatchObject({ status: 'FAILED', label: 'analyst', input: { agent: 'analyst', taskChars: null } });
        expect(m.output.outcome).toBe('SUBAGENT_TASK_INVALID');
    });

    it('a task of exactly the longest length is accepted', async () => {
        const h = harness();
        const r = await delegateWith(h, { subagent: 'analyst', task: 'x'.repeat(DELEGATE_TASK_MAX_CHARS) });
        expect(r.error).toBeNull();
        expect(marker().input.taskChars).toBe(DELEGATE_TASK_MAX_CHARS);
    });

    it('a workspace that permits no delegation says so, and nothing is scanned or run', async () => {
        const h = harness({ delegationsPerTurn: 0 });
        const r = await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        expect(r.error?.message).toMatch(/^delegation_disabled: /);
        expect(marker().output.outcome).toBe('DELEGATIONS_PER_TURN_EXCEEDED');
        expect(mockGuardEgress).not.toHaveBeenCalled();
        expect(h.runLoop).not.toHaveBeenCalled();
    });

    it('the second delegation of a turn past a cap of one is refused, and the first ran', async () => {
        const h = harness({ delegationsPerTurn: 1 });
        expect((await delegateWith(h, { subagent: 'analyst', task: 'First.' })).error).toBeNull();
        mockSteps.length = 0;
        const r = await delegateWith(h, { subagent: 'analyst', task: 'Second.' });
        expect(r.error?.message).not.toMatch(/^delegation_disabled/);
        expect(marker().output.outcome).toBe('DELEGATIONS_PER_TURN_EXCEEDED');
        expect(h.runLoop).toHaveBeenCalledTimes(1);
    });

    it('scans the task under its own source, and a flagged task stops at the guard', async () => {
        const h = harness();
        h.reviewCheck.mockImplementation(() => {
            throw new Error('ai_guard_review_required: task');
        });
        const r = await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        expect(mockGuardEgress).toHaveBeenCalledWith(h.binding.ctx, 'Summarise.', {
            source: 'tool-runner-delegate-args:analyst:toolu_1',
        });
        expect(h.reviewCheck).toHaveBeenCalledWith(CLEAN, 'delegate', 'args', 'toolu_1');
        expect(r.error?.message).toBe('ai_guard_review_required: task');
        expect(marker().output.outcome).toBe('GUARD');
        expect(h.runLoop).not.toHaveBeenCalled();
    });

    it('a guard that throws something other than an Error is still a guard stop, worded from what it threw', async () => {
        const h = harness();
        h.reviewCheck.mockImplementation(() => {
            throw 'blocked';
        });
        const r = await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        expect(r.error?.message).toBe('blocked');
        expect(marker().output.outcome).toBe('GUARD');
    });

    it('a kill switch read before the child stops the run with the kill sentence', async () => {
        const h = harness({ kill: true });
        const r = await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        expect(r.error?.message).toBe('This run was stopped by a kill switch.');
        expect(marker().output.outcome).toBe('RUN_STOPPED_KILL');
        expect(h.runLoop).not.toHaveBeenCalled();
    });

    it('a kill read that latched no stop of its own is still a kill', async () => {
        const h = harness();
        h.binding.checkKill = async () => true;
        const r = await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        expect(r.error?.message).toBe('This run was stopped.');
        expect(marker().output.outcome).toBe('RUN_STOPPED_KILL');
    });

    it('a breaker read open refuses the delegation', async () => {
        const h = harness({ breaker: true });
        const r = await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        expect(r.error?.message).toBe(delegationRefusalMessage('SUBAGENT_BREAKER_OPEN', 'analyst'));
        expect(marker().output.outcome).toBe('SUBAGENT_BREAKER_OPEN');
        expect(h.runLoop).not.toHaveBeenCalled();
    });

    it('a child that can reach none of its tools is refused, naming what each tool was lost to', async () => {
        mockToolsFor.mockReturnValue({
            tools: [runnable('list_vendors')],
            omitted: [{ name: 'list_risks', reason: 'PROFILE_TOOL_NOT_GRANTED' }],
        });
        const h = harness();
        const r = await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        expect(r.error?.message).toBe('subagent_has_no_tools: sub-agent analyst can reach none of its tools in this run, so nothing was sent.');
        const m = marker();
        expect(m.output.outcome).toBe('SUBAGENT_HAS_NO_TOOLS');
        expect(m.input.toolsLost).toEqual([
            { name: 'list_risks', reason: 'PROFILE_TOOL_NOT_GRANTED' },
            { name: 'list_vendors', reason: 'NOT_IN_PARENT_SET' },
        ]);
        expect(h.runLoop).not.toHaveBeenCalled();
    });

    it("builds the child's tools over the parent's invocation, its read-only flag and the sub-agent's names", async () => {
        const h = harness();
        await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        const [invocation, childBinding, options] = mockToolsFor.mock.calls[0] as [unknown, ToolRunBinding, Record<string, unknown>];
        expect(invocation).toBe(h.dc.invocation);
        expect(childBinding.subagent).toBe('analyst');
        expect([...childBinding.deferredTools]).toEqual([]);
        expect(options).toMatchObject({ readOnly: true, profileTools: ['list_risks'], sourcePrefix: 'tool-runner-subagent.analyst' });
    });

    it("a child whose skills are over the per-run catalogue is refused before it runs", async () => {
        const big: ResolvedSkillDocument = { name: 'big-skill', description: 'd'.repeat(2_100), instructions: 'Do it.' };
        const h = harness({
            subagents: [{ ...ANALYST, skillRefs: [{ origin: 'repository', name: 'big-skill' }] }],
            skills: { documents: [big], pins: [{ name: 'big-skill', version: '1', contentHash: 'sha256:x' }] },
        });
        const r = await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        expect(r.error?.message).toBe("subagent_catalogue_over_budget: sub-agent analyst's skills are over the per-run catalogue budget, so nothing was sent.");
        expect(marker().output.outcome).toBe('SUBAGENT_CATALOGUE_OVER_BUDGET');
        expect(h.runLoop).not.toHaveBeenCalled();
    });
});

describe('the child runs on the parent\'s run, and only an answer that passed the guard comes back', () => {
    it('returns the answer fenced with the name, and the marker counts the child\'s calls', async () => {
        const h = harness({
            verdict: { verdict: 'CLEAN', ruleIds: [] },
            runLoop: async (input) => {
                // Two child steps recorded inside the span: a model call and a tool call.
                input.binding.nextSeq();
                input.binding.nextSeq();
                return answered({ calls: 1 });
            },
        });
        const r = await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        expect(r.text).toBe('<subagent_answer name="analyst">\nThree risks are open.\n</subagent_answer>');
        expect(mockGuardDelegateAnswer).toHaveBeenCalledWith(h.binding.ctx, 'Three risks are open.', 'toolu_1', h.dc.review, 'tool-runner', 'delegate');
        const m = marker();
        expect(m).toMatchObject({
            status: 'DONE',
            label: 'analyst',
            guardVerdict: 'CLEAN',
            input: { agent: 'analyst', taskId: 'toolu_1', fromSeq: 6, taskChars: 10, toolsLost: [] },
            output: { outcome: 'answered', modelCalls: 1, toolCalls: 1 },
        });
        expect(h.failures()).toBe(0);
    });

    it('hands the child a signal of its own, aborted once it has ended, and the names it may and may not call', async () => {
        let seen: Parameters<ChildLoopRunner>[0] | null = null;
        const h = harness({
            runLoop: async (input) => {
                seen = input;
                expect(input.signal.aborted).toBe(false);
                return answered();
            },
        });
        await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        const input = seen as unknown as Parameters<ChildLoopRunner>[0];
        expect(input.subagent).toBe('analyst');
        expect(input.signal.aborted).toBe(true);
        expect([...input.offeredNames]).toEqual(['list_risks']);
        expect([...input.knownNames].sort()).toEqual(['activate_skill', 'delegate', 'list_controls', 'list_risks']);
        expect(mockLockedParams).toHaveBeenCalledWith(expect.objectContaining({
            fromSeq: 5,
            skillCatalogue: null,
            toolCallsPerTurn: 4,
            subagent: { name: 'analyst', instructions: ANALYST.instructions, maxTurns: 3, task: 'Summarise.' },
        }));
    });

    it("counts the child's tool calls per CHILD turn, apart from the parent's", async () => {
        const verdicts: boolean[] = [];
        const h = harness({
            toolCallsPerTurn: 1,
            runLoop: async (input) => {
                input.onTurn(1);
                verdicts.push(input.binding.admitToolCall().allowed, input.binding.admitToolCall().allowed);
                input.onTurn(2);
                verdicts.push(input.binding.admitToolCall().allowed);
                return answered();
            },
        });
        await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        expect(verdicts).toEqual([true, false, true]);
    });

    it("offers the child its own skills and the activation tool, and nothing else of the run's", async () => {
        const docs: ResolvedSkillDocument[] = [
            { name: 'triage', description: 'Triage risks.', instructions: 'A' },
            { name: 'other', description: 'Another skill.', instructions: 'B' },
        ];
        const pins: MountedSkillPin[] = [
            { name: 'triage', version: '1', contentHash: 'sha256:a', origin: 'tenant', versionId: 'v-1' },
            { name: 'other', version: '1', contentHash: 'sha256:b' },
        ];
        let seen: Parameters<ChildLoopRunner>[0] | null = null;
        const h = harness({
            subagents: [{ ...ANALYST, skillRefs: [{ origin: 'tenant', name: 'triage' }] }],
            skills: { documents: docs, pins },
            runLoop: async (input) => {
                seen = input;
                return answered();
            },
        });
        await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        const input = seen as unknown as Parameters<ChildLoopRunner>[0];
        expect([...input.offeredNames]).toEqual(['list_risks', 'activate_skill']);
        expect(input.skills.documents.map((d) => d.name)).toEqual(['triage']);
        expect(mockLockedParams.mock.calls[0]![0]!.skillCatalogue).toContain('triage: Triage risks.');
        expect(mockLockedParams.mock.calls[0]![0]!.skillCatalogue).not.toContain('Another skill.');
    });

    it('a stop the run reached during the child is the run\'s, not an answer', async () => {
        const h = harness({
            runLoop: async () => {
                h.setStop({ kind: 'BREAKER' });
                return answered();
            },
        });
        const r = await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        expect(r.error?.message).toBe('This agent is stopped: its circuit breaker is latched open.');
        expect(marker().output.outcome).toBe('RUN_STOPPED_BREAKER');
        expect(mockGuardDelegateAnswer).not.toHaveBeenCalled();
    });

    it.each(Object.keys(CHILD_STOP_MESSAGES))('a child that ended on %s reaches the parent as its own sentence', async (namedStop) => {
        const h = harness({ runLoop: async () => answered({ namedStop }) });
        const r = await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        expect(r.error?.message).toBe(CHILD_STOP_MESSAGES[namedStop]);
        expect(marker()).toMatchObject({ status: 'FAILED', output: { outcome: namedStop } });
    });

    it('a named stop with no sentence of its own is still reported by name', async () => {
        const h = harness({ runLoop: async () => answered({ namedStop: 'sensitive' }) });
        const r = await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        expect(r.error?.message).toBe('subagent_stopped: sensitive');
        expect(marker().output.outcome).toBe('sensitive');
    });

    it('a child that failed reaches the parent as SUBAGENT_FAILED', async () => {
        const h = harness({ runLoop: async () => answered({ failure: 'provider_refused' }) });
        const r = await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        expect(r.error?.message).toBe('subagent_failed: provider_refused');
        expect(marker().output.outcome).toBe('SUBAGENT_FAILED');
    });

    it.each<[string, Partial<ChildLoopResult>]>([
        ['made no model call', { calls: 0 }],
        ['ended still calling tools', { lastStopReason: 'tool_use' }],
        ['ended on a paused turn', { lastStopReason: 'pause_turn' }],
    ])('a child that %s gave no answer', async (_label, over) => {
        const h = harness({ runLoop: async () => answered(over) });
        const r = await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        expect(r.error?.message).toBe(SUBAGENT_TURNS_EXHAUSTED_MESSAGE);
        expect(marker().output.outcome).toBe('SUBAGENT_TURNS_EXHAUSTED');
    });

    it('an answer the guard flags is not returned', async () => {
        mockGuardDelegateAnswer.mockRejectedValue(new Error('ai_guard_review_required: answer'));
        const h = harness();
        const r = await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        expect(r.text).toBeNull();
        expect(r.error?.message).toBe('ai_guard_review_required: answer');
        expect(marker().output.outcome).toBe('GUARD');
    });

    it('an answer guard that throws something other than an Error is worded from what it threw', async () => {
        mockGuardDelegateAnswer.mockImplementation(() => Promise.reject('flagged'));
        const h = harness();
        const r = await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        expect(r.error?.message).toBe('flagged');
        expect(marker().output.outcome).toBe('GUARD');
    });

    it('a child loop that throws is recorded as an ERROR, and its signal is still aborted', async () => {
        let signal: AbortSignal | null = null;
        const h = harness({
            runLoop: async (input) => {
                signal = input.signal;
                throw new Error('socket hang up');
            },
        });
        const r = await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' });
        expect(r.error?.message).toBe('socket hang up');
        expect((signal as unknown as AbortSignal).aborted).toBe(true);
        expect(marker()).toMatchObject({ status: 'FAILED', output: { outcome: 'ERROR', modelCalls: 0 } });
        expect(h.failures()).toBe(1);
    });

    it('a call the runner gave no id is recorded under a fixed one', async () => {
        const h = harness();
        await delegateWith(h, { subagent: 'analyst', task: 'Summarise.' }, 'none');
        expect(marker().input.taskId).toBe('delegate:unidentified');
        expect(mockGuardEgress.mock.calls[0]![2]).toEqual({ source: 'tool-runner-delegate-args:analyst:delegate:unidentified' });
    });
});

describe("childSkills — the run's documents and pins, filtered to the sub-agent's refs", () => {
    const documents: ResolvedSkillDocument[] = [
        { name: 'triage', description: 'T', instructions: 'A' },
        { name: 'scoring', description: 'S', instructions: 'B' },
        { name: 'unused', description: 'U', instructions: 'C' },
    ];
    const pins: MountedSkillPin[] = [
        { name: 'triage', version: '2', contentHash: 'sha256:a', origin: 'tenant', versionId: 'v-2' },
        { name: 'scoring', version: '1', contentHash: 'sha256:b' },
        { name: 'unused', version: '1', contentHash: 'sha256:c' },
    ];

    it('keeps a tenant pin for a tenant ref and a repository pin for a repository ref', () => {
        const sub = { ...ANALYST, skillRefs: [{ origin: 'tenant' as const, name: 'triage' }, { origin: 'repository' as const, name: 'scoring' }] };
        const out = childSkills({ documents, pins }, sub);
        expect(out.pins.map((p) => p.name)).toEqual(['triage', 'scoring']);
        expect(out.documents.map((d) => d.name)).toEqual(['triage', 'scoring']);
    });

    it('never matches a ref of the other origin, even under the same name', () => {
        const sub = { ...ANALYST, skillRefs: [{ origin: 'repository' as const, name: 'triage' }, { origin: 'tenant' as const, name: 'scoring' }] };
        expect(childSkills({ documents, pins }, sub)).toEqual({ documents: [], pins: [] });
    });

    it('a sub-agent with no refs gets no skills', () => {
        expect(childSkills({ documents, pins }, ANALYST)).toEqual({ documents: [], pins: [] });
    });
});

describe('delegationRefusalMessage — one sentence per refusal', () => {
    const reasons: DelegationRefusal[] = [
        'SUBAGENT_NOT_DEFINED',
        'SUBAGENT_TASK_INVALID',
        'DELEGATIONS_PER_TURN_EXCEEDED',
        'SUBAGENT_BREAKER_OPEN',
        'SUBAGENT_HAS_NO_TOOLS',
        'SUBAGENT_CATALOGUE_OVER_BUDGET',
    ];

    it('gives each refusal a sentence of its own', () => {
        const sentences = reasons.map((r) => delegationRefusalMessage(r, 'analyst'));
        expect(new Set(sentences).size).toBe(reasons.length);
        expect(sentences.map((s) => s.split(':')[0])).toEqual([
            'subagent_not_defined',
            'subagent_task_invalid',
            'delegation_limit_reached',
            'subagent_breaker_open',
            'subagent_has_no_tools',
            'subagent_catalogue_over_budget',
        ]);
    });

    it('names the sub-agent only where the sentence is about it, and names nobody when there is none', () => {
        expect(delegationRefusalMessage('SUBAGENT_NOT_DEFINED', 'analyst')).not.toContain('analyst');
        expect(delegationRefusalMessage('SUBAGENT_HAS_NO_TOOLS', null)).toBe(
            'subagent_has_no_tools: sub-agent  can reach none of its tools in this run, so nothing was sent.',
        );
        expect(delegationRefusalMessage('SUBAGENT_CATALOGUE_OVER_BUDGET', null)).toBe(
            "subagent_catalogue_over_budget: sub-agent 's skills are over the per-run catalogue budget, so nothing was sent.",
        );
    });
});
