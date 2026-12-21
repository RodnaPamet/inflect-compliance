/**
 * The Tool Runner's tools, one call at a time (Step 2b of
 * `docs/claude-tool-runner-design.md`).
 *
 * The run-level behaviour (the caps, a kill mid-call, a deferred call parking
 * the run) is driven through the real engine in `tool-runner-driver.test.ts`
 * and the deferral integration suites. This file holds the order inside ONE
 * call, which a scripted model reaches only part of:
 *
 *   • a call the runner starts after the run stopped never reaches the funnel,
 *     whatever stopped it, and reads that stop's own sentence;
 *   • each allowance is charged before the funnel, and a refused charge latches
 *     the halt and asks nothing more;
 *   • a call that names no tool-use id, a guard that recorded no verdict and a
 *     failure that is not an `Error` are still recorded faithfully;
 *   • a deferred call waits only on a PENDING proposal;
 *   • a resumed segment's withdrawn tool refuses, also when its stored
 *     definition carries no name.
 */
const mockSteps: Array<{ seq: number; kind: string; rec: Record<string, unknown> }> = [];
jest.mock('@/lib/agentic/drivers/step-recorder', () => ({
    recordStep: jest.fn(async (_ctx: unknown, _runId: string, seq: number, kind: string, rec: Record<string, unknown>) => {
        mockSteps.push({ seq, kind, rec });
    }),
}));

const mockDecisions: Array<Record<string, unknown>> = [];
jest.mock('@/lib/agentic/flue/tool-decision', () => ({
    recordExternalToolDecision: jest.fn(async (_ctx: unknown, rec: Record<string, unknown>) => {
        mockDecisions.push(rec);
    }),
}));

const mockReadCallProposals = jest.fn();
jest.mock('@/lib/agentic/drivers/deferral-store', () => ({
    readCallProposals: (...args: unknown[]) => mockReadCallProposals(...args),
}));

// The engine-neutral core is driven by the real engine elsewhere; here the
// builder it is handed is what is under test, so the stub only hands it the
// offered tools and keeps what it was asked.
const mockOfferCalls: Array<{ inv: unknown; opts: Record<string, unknown> }> = [];
let mockOffered: unknown[] = [];
jest.mock('@/lib/agentic/engine-tools', () => ({
    ...jest.requireActual('@/lib/agentic/engine-tools'),
    offerToolSet: (inv: unknown, build: (o: unknown) => unknown, opts: Record<string, unknown>) => {
        mockOfferCalls.push({ inv, opts });
        const tools: unknown[] = [];
        const omitted: Array<{ name: string; reason: string }> = [];
        for (const offered of mockOffered) {
            const built = build(offered);
            const name = (offered as { tool: { name: string } }).tool.name;
            if (built === null) omitted.push({ name, reason: 'UNCONVERTIBLE_SCHEMA' });
            else tools.push(built);
        }
        return { tools, omitted, externalConnections: [] };
    },
}));

import type { BetaRunnableTool, BetaToolRunContext } from '@anthropic-ai/sdk/lib/tools/BetaRunnableTool';
import type { BetaToolUnion } from '@anthropic-ai/sdk/resources/beta/messages/messages';

import type { RequestContext } from '@/app-layer/types';
import type { OfferedTool, ReviewLatch, StepGuardObservation } from '@/lib/agentic/engine-tools';
import type { RunCapHalt, RunCapKind } from '@/lib/agentic/run-caps';
import { HELD_BEHIND_DEFERRAL_MESSAGE } from '@/lib/agentic/tool-runner/transcript';
import {
    SerialQueue,
    TOOL_RUNNER_GUARD_SOURCE,
    TOOL_WITHDRAWN_DURING_WAIT,
    TOOL_WITHDRAWN_DURING_WAIT_MESSAGE,
    TurnCallCounter,
    resumedToolsFor,
    stoppedMessage,
    toolRunnerToolsFor,
    type LatchedDeferral,
    type RunStop,
    type ToolRunBinding,
} from '@/lib/agentic/tool-runner/tools';
import type { McpInvocation } from '@/lib/mcp/authorize';

const INV = { agentId: 'agent-1' } as unknown as McpInvocation;

function halt(kind: RunCapKind): RunCapHalt {
    return { kind, limit: 3, source: 'ENGINE', used: 3, refused: 1, message: `The run stopped at its ${kind} cap.` };
}

const OBJECT_SCHEMA = { type: 'object', properties: {} };
/** Stands for an offered tool that declares no input schema at all. */
const NO_SCHEMA = Symbol('no input schema');

function offered(
    name: string,
    run: (data: unknown, toolCallId: string) => Promise<string> = async () => `${name} answered`,
    inputSchema: unknown = OBJECT_SCHEMA,
): OfferedTool {
    return {
        tool: { name, description: `The ${name} tool.`, inputSchema: inputSchema === NO_SCHEMA ? undefined : inputSchema },
        capability: 'read',
        run: jest.fn(run),
    } as unknown as OfferedTool;
}

interface Harness {
    readonly binding: ToolRunBinding;
    readonly charges: Array<{ kind: string; units: number }>;
    readonly halts: RunCapHalt[];
    readonly latched: LatchedDeferral[];
    readonly failures: () => number;
    readonly kills: () => number;
    readonly origins: Map<string, number>;
}

function harness(opts: {
    stop?: RunStop | null;
    haltOn?: RunCapKind;
    verdict?: StepGuardObservation;
    deferred?: readonly string[];
} = {}): Harness {
    let seq = 4;
    let stop: RunStop | null = opts.stop ?? null;
    let failures = 0;
    let kills = 0;
    const charges: Array<{ kind: string; units: number }> = [];
    const halts: RunCapHalt[] = [];
    const latched: LatchedDeferral[] = [];
    const origins = new Map<string, number>();
    const turns = new TurnCallCounter(5);
    const binding: ToolRunBinding = {
        ctx: { tenantId: 't-1', requestId: 'r-1' } as unknown as RequestContext,
        runId: 'run-1',
        budget: {
            charge: (kind: RunCapKind, units: number) => {
                charges.push({ kind, units });
                return kind === opts.haltOn ? halt(kind) : null;
            },
        } as unknown as ToolRunBinding['budget'],
        subagent: null,
        nextSeq: () => seq++,
        peekSeq: () => seq,
        stopped: () => stop,
        stopAtCap: (h) => {
            halts.push(h);
            stop = { kind: 'CAP', halt: h };
        },
        checkKill: async () => {
            kills += 1;
            return false;
        },
        checkBreaker: async () => false,
        takeVerdict: () => opts.verdict,
        noteOrigin: (id, s) => {
            origins.set(id, s);
        },
        originOf: (id) => origins.get(id),
        forgetOrigin: (id) => {
            origins.delete(id);
        },
        onFailure: () => {
            failures += 1;
        },
        admitToolCall: () => turns.admit('parent', 1),
        deferredTools: new Set(opts.deferred ?? []),
        latchDeferral: (d) => {
            latched.push(d);
        },
    };
    return { binding, charges, halts, latched, failures: () => failures, kills: () => kills, origins };
}

function contextFor(id: string): BetaToolRunContext {
    return { toolUse: { id } } as unknown as BetaToolRunContext;
}

function toolsFor(h: Harness, tools: readonly OfferedTool[], extra: { queue?: SerialQueue } = {}) {
    mockOffered = [...tools];
    return toolRunnerToolsFor(INV, h.binding, { readOnly: false, observe: () => undefined, ...extra });
}

beforeEach(() => {
    mockSteps.length = 0;
    mockDecisions.length = 0;
    mockOfferCalls.length = 0;
    mockOffered = [];
    mockReadCallProposals.mockReset();
});

describe('the sentence a call reads when the run has already stopped', () => {
    it.each<[RunStop, string]>([
        [{ kind: 'CAP', halt: halt('STEPS') }, 'The run stopped at its STEPS cap.'],
        [{ kind: 'KILL' }, 'This run was stopped by a kill switch.'],
        [{ kind: 'OPERATOR_ABORT' }, 'This run was aborted by an operator.'],
        [{ kind: 'BREAKER' }, 'This agent is stopped: its circuit breaker is latched open.'],
        [{ kind: 'GUARD' }, 'This run is stopped for review by the AI guard.'],
        [
            { kind: 'SKILL_PIN_MISMATCH' },
            'This run is stopped: a skill it activated no longer matches the version it was pinned to.',
        ],
        [{ kind: 'DEFER' }, HELD_BEHIND_DEFERRAL_MESSAGE],
    ])('for a %j stop', (stop, sentence) => {
        expect(stoppedMessage(stop)).toBe(sentence);
    });
});

describe('the delegation count of a turn', () => {
    it('counts each admitted delegation, refuses past the cap, and starts afresh the next turn', () => {
        const counter = new TurnCallCounter(5);
        expect(counter.admitDelegation('parent', 1, 2)).toEqual(expect.objectContaining({ allowed: true, delegatedThisTurn: 0 }));
        expect(counter.admitDelegation('parent', 1, 2)).toEqual(expect.objectContaining({ allowed: true, delegatedThisTurn: 1 }));
        expect(counter.admitDelegation('parent', 1, 2)).toEqual(expect.objectContaining({ allowed: false, delegatedThisTurn: 2 }));
        // A refused delegation does not count: the turn still reads two.
        expect(counter.admitDelegation('parent', 1, 2)).toEqual(expect.objectContaining({ allowed: false, delegatedThisTurn: 2 }));
        expect(counter.admitDelegation('parent', 2, 2)).toEqual(expect.objectContaining({ allowed: true, delegatedThisTurn: 0 }));
    });
});

describe('the run\'s tool set', () => {
    it('hands the core the engine\'s own guard source, the profile\'s tools and the run\'s latch', () => {
        const h = harness();
        const review = { check: jest.fn() } as unknown as ReviewLatch;
        mockOffered = [];
        toolRunnerToolsFor(INV, h.binding, {
            readOnly: true,
            profileTools: ['list_risks'],
            review,
            observe: () => undefined,
        });
        expect(mockOfferCalls).toHaveLength(1);
        expect(mockOfferCalls[0].inv).toBe(INV);
        expect(mockOfferCalls[0].opts).toEqual(
            expect.objectContaining({
                sourcePrefix: TOOL_RUNNER_GUARD_SOURCE,
                readOnly: true,
                profileTools: ['list_risks'],
                review,
            }),
        );
    });

    it('builds no runnable for a tool whose input schema is not an object', () => {
        const set = toolsFor(harness(), [
            offered('list_risks'),
            offered('odd_tool', undefined, { type: 'string' }),
            offered('bare_tool', undefined, NO_SCHEMA),
        ]);
        expect(set.tools.map((t) => t.name)).toEqual(['list_risks']);
        expect(set.omitted).toEqual([
            { name: 'odd_tool', reason: 'UNCONVERTIBLE_SCHEMA' },
            { name: 'bare_tool', reason: 'UNCONVERTIBLE_SCHEMA' },
        ]);
    });

    it('tells the core which step a call belongs to only while that call runs', async () => {
        const h = harness();
        let during: unknown = 'unread';
        const set = toolsFor(h, [
            offered('propose_risks', async (_d, id) => {
                const originFor = mockOfferCalls[0].opts.originFor as (id: string) => unknown;
                during = originFor(id);
                return 'queued';
            }),
        ]);
        const originFor = mockOfferCalls[0].opts.originFor as (id: string) => unknown;
        expect(originFor('toolu_1')).toBeUndefined();

        await set.tools[0].run({ items: [{ title: 'A' }] }, contextFor('toolu_1'));

        expect(during).toEqual({ runId: 'run-1', stepSeq: 4 });
        expect(originFor('toolu_1')).toBeUndefined();
    });

    it('runs its calls one at a time on a queue of its own when none is given', async () => {
        const h = harness();
        const order: string[] = [];
        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const set = toolsFor(h, [
            offered('list_risks', async () => {
                order.push('first:start');
                await gate;
                order.push('first:end');
                return 'risks';
            }),
            offered('list_controls', async () => {
                order.push('second:start');
                return 'controls';
            }),
        ]);

        const first = set.tools[0].run({}, contextFor('toolu_1'));
        const second = set.tools[1].run({}, contextFor('toolu_2'));
        await new Promise((resolve) => setImmediate(resolve));
        expect(order).toEqual(['first:start']);
        release();

        await expect(Promise.all([first, second])).resolves.toEqual(['risks', 'controls']);
        expect(order).toEqual(['first:start', 'first:end', 'second:start']);
    });
});

describe('one call, charged, guarded, funnelled and recorded', () => {
    it('names a call the runner gives no tool-use id after its tool, and still records it', async () => {
        const h = harness();
        const tool = offered('list_risks');
        const set = toolsFor(h, [tool]);

        await expect(set.tools[0].run({ status: 'OPEN' })).resolves.toBe('list_risks answered');

        expect(tool.run).toHaveBeenCalledWith({ status: 'OPEN' }, 'list_risks:unidentified');
        expect(mockSteps).toEqual([
            {
                seq: 4,
                kind: 'TOOL_CALL',
                rec: expect.objectContaining({ toolCalled: 'list_risks', status: 'DONE', input: { status: 'OPEN' } }),
            },
        ]);
    });

    it('refuses a call made after a guard verdict stopped the run, before any charge or funnel call', async () => {
        const h = harness({ stop: { kind: 'GUARD' } });
        const tool = offered('list_risks');
        const set = toolsFor(h, [tool]);

        await expect(set.tools[0].run({}, contextFor('toolu_1'))).rejects.toThrow(
            'This run is stopped for review by the AI guard.',
        );
        expect(h.charges).toEqual([]);
        expect(tool.run).not.toHaveBeenCalled();
        expect(mockSteps).toEqual([]);
    });

    it('latches a STEPS halt and asks nothing more', async () => {
        const h = harness({ haltOn: 'STEPS' });
        const tool = offered('list_risks');
        const set = toolsFor(h, [tool]);

        await expect(set.tools[0].run({}, contextFor('toolu_1'))).rejects.toThrow('The run stopped at its STEPS cap.');
        expect(h.halts.map((x) => x.kind)).toEqual(['STEPS']);
        expect(h.charges).toEqual([{ kind: 'STEPS', units: 1 }]);
        expect(tool.run).not.toHaveBeenCalled();
        expect(mockSteps).toEqual([]);
    });

    it('latches the wall clock once the steps and the tool call are charged', async () => {
        const h = harness({ haltOn: 'RUNTIME_MS' });
        const tool = offered('list_risks');
        const set = toolsFor(h, [tool]);

        await expect(set.tools[0].run({}, contextFor('toolu_1'))).rejects.toThrow('The run stopped at its RUNTIME_MS cap.');
        expect(h.charges).toEqual([
            { kind: 'STEPS', units: 1 },
            { kind: 'TOOL_CALLS', units: 1 },
            { kind: 'RUNTIME_MS', units: 0 },
        ]);
        expect(h.halts.map((x) => x.kind)).toEqual(['RUNTIME_MS']);
        expect(tool.run).not.toHaveBeenCalled();
        expect(mockSteps).toEqual([]);
    });

    it('charges a propose call one PROPOSALS per item, and latches the halt when they do not fit', async () => {
        const h = harness({ haltOn: 'PROPOSALS' });
        const tool = offered('propose_risks');
        const set = toolsFor(h, [tool]);

        await expect(
            set.tools[0].run({ items: [{ title: 'A' }, { title: 'B' }, { title: 'C' }] }, contextFor('toolu_1')),
        ).rejects.toThrow('The run stopped at its PROPOSALS cap.');
        expect(h.charges[h.charges.length - 1]).toEqual({ kind: 'PROPOSALS', units: 3 });
        expect(h.halts.map((x) => x.kind)).toEqual(['PROPOSALS']);
        expect(tool.run).not.toHaveBeenCalled();
    });

    it('charges a read call no PROPOSALS at all', async () => {
        const h = harness();
        const set = toolsFor(h, [offered('list_risks')]);

        await set.tools[0].run({ items: [1, 2] }, contextFor('toolu_1'));

        expect(h.charges.map((c) => c.kind)).toEqual(['STEPS', 'TOOL_CALLS', 'RUNTIME_MS']);
    });

    it('records a call the guard left no verdict on without one', async () => {
        const h = harness({ verdict: undefined });
        const set = toolsFor(h, [offered('list_risks')]);

        await set.tools[0].run({}, contextFor('toolu_1'));

        const rec = mockSteps[0].rec;
        expect(rec.status).toBe('DONE');
        expect(rec.guardVerdict).toBeUndefined();
        expect(rec.guardRuleIds).toBeUndefined();
        expect(mockDecisions).toEqual([expect.objectContaining({ runId: 'run-1', toolName: 'list_risks', status: 'DONE' })]);
    });

    it('records a failure that is not an Error by its text, and passes the same value on', async () => {
        const h = harness({ verdict: undefined });
        const set = toolsFor(h, [
            offered('list_risks', async () => {
                // A funnel refusal surfaced by a library that throws a string.
                throw 'the connection refused the read';
            }),
        ]);

        await expect(set.tools[0].run({}, contextFor('toolu_1'))).rejects.toBe('the connection refused the read');

        expect(mockSteps).toEqual([
            {
                seq: 4,
                kind: 'TOOL_CALL',
                rec: expect.objectContaining({
                    status: 'FAILED',
                    output: { error: 'the connection refused the read' },
                }),
            },
        ]);
        expect(mockSteps[0].rec.guardVerdict).toBeUndefined();
        expect(h.failures()).toBe(1);
        expect(mockDecisions).toEqual([expect.objectContaining({ toolName: 'list_risks', status: 'FAILED' })]);
        // The kill switch is still read after a failed call.
        expect(h.kills()).toBe(1);
        expect(h.origins.size).toBe(0);
    });

    it.each([
        ['quarantined by the proposal guard', [{ id: 'prop-1', status: 'QUARANTINED', expiresAt: null }]],
        ['never queued', []],
    ])('does not wait on a deferred call whose proposal was %s', async (_why, queued) => {
        const h = harness({ deferred: ['propose_risks'] });
        mockReadCallProposals.mockResolvedValue(queued);
        const set = toolsFor(h, [offered('propose_risks')]);

        await expect(set.tools[0].run({ items: [{ title: 'A' }] }, contextFor('toolu_1'))).resolves.toBe(
            'propose_risks answered',
        );

        expect(mockReadCallProposals).toHaveBeenCalledWith(h.binding.ctx, 'run-1', 4);
        expect(h.latched).toEqual([]);
        expect(mockSteps[0].rec.status).toBe('DONE');
        expect(mockSteps[0].rec).not.toHaveProperty('output');
    });
});

describe('a resumed segment\'s tools', () => {
    const queue = () => new SerialQueue();

    it('refuses a withdrawn tool whose stored definition carries no name, under a label of its own', async () => {
        const h = harness();
        const stored = [{ type: 'custom', description: 'A tool stored without its name.', input_schema: { type: 'object' } }];

        const [tool] = resumedToolsFor(stored as unknown as BetaToolUnion[], [], h.binding, queue());

        await expect(tool.run({}, contextFor('toolu_1'))).rejects.toThrow(TOOL_WITHDRAWN_DURING_WAIT_MESSAGE);
        expect(mockSteps).toEqual([
            {
                seq: 4,
                kind: 'TOOL_CALL',
                rec: expect.objectContaining({
                    toolCalled: 'unnamed-tool',
                    label: 'unnamed-tool',
                    status: 'FAILED',
                    output: { refused: TOOL_WITHDRAWN_DURING_WAIT },
                }),
            },
        ]);
        expect(h.failures()).toBe(1);
    });

    it('refuses a withdrawn tool called with no tool-use id', async () => {
        const h = harness();
        const stored = [{ type: 'custom', name: 'list_vendors', input_schema: { type: 'object' } }];

        const [tool] = resumedToolsFor(stored as unknown as BetaToolUnion[], [], h.binding, queue());

        await expect(tool.run({})).rejects.toThrow(TOOL_WITHDRAWN_DURING_WAIT_MESSAGE);
        expect(mockSteps[0].rec).toEqual(expect.objectContaining({ toolCalled: 'list_vendors' }));
    });

    it('latches a STEPS halt before recording a withdrawn tool\'s refusal', async () => {
        const h = harness({ haltOn: 'STEPS' });
        const stored = [{ type: 'custom', name: 'list_vendors', input_schema: { type: 'object' } }];

        const [tool] = resumedToolsFor(stored as unknown as BetaToolUnion[], [], h.binding, queue());

        await expect(tool.run({}, contextFor('toolu_1'))).rejects.toThrow('The run stopped at its STEPS cap.');
        expect(h.halts.map((x) => x.kind)).toEqual(['STEPS']);
        expect(h.failures()).toBe(0);
        expect(mockSteps).toEqual([]);
    });

    it('keeps a held tool\'s stored definition and takes its runnable from the new offer', async () => {
        const h = harness();
        const run = jest.fn(async () => 'risks');
        const live = { type: 'custom', name: 'list_risks', parse: (c: unknown) => c, run } as unknown as BetaRunnableTool;
        const stored = [{ type: 'custom', name: 'list_risks', description: 'Stored words.', input_schema: { type: 'object' } }];

        const [tool] = resumedToolsFor(stored as unknown as BetaToolUnion[], [live], h.binding, queue());

        expect(JSON.stringify(tool)).toBe(JSON.stringify(stored[0]));
        await expect(tool.run({}, contextFor('toolu_1'))).resolves.toBe('risks');
        expect(run).toHaveBeenCalledTimes(1);
    });
});

describe("a run_code step records what the program printed (code execution, Step 5)", () => {
    const OUTPUT = {
        exitCode: 0,
        signal: null,
        stdout: '42\n',
        stdoutTruncated: false,
        stderr: '',
        stderrTruncated: false,
        runnerRefused: false,
        files: [],
        filesTruncated: false,
        filesRefusedCount: 0,
    };

    function codeInvocation(released: (id: string) => unknown): McpInvocation {
        return {
            agentId: 'agent-1',
            codeExecution: { tool: {}, aroundCall: async (_s: unknown, call: () => Promise<string>) => call(), takeReleasedResult: released },
        } as unknown as McpInvocation;
    }

    it('records the released result as the step output, and only for run_code', async () => {
        const h = harness();
        const taken: string[] = [];
        mockOffered = [offered('run_code'), offered('list_risks')];
        const tools = toolRunnerToolsFor(
            codeInvocation((id) => {
                taken.push(id);
                return OUTPUT;
            }),
            h.binding,
            { readOnly: false, observe: () => undefined },
        ).tools as unknown as Array<BetaRunnableTool<Record<string, unknown>>>;
        const run = (name: string, id: string) =>
            (tools.find((t) => (t as unknown as { name: string }).name === name) as BetaRunnableTool<Record<string, unknown>>).run(
                { language: 'python', code: 'print(42)' },
                contextFor(id),
            );
        await run('run_code', 'tu-code');
        await run('list_risks', 'tu-read');

        const code = mockSteps.find((s) => s.rec.toolCalled === 'run_code');
        expect(code?.rec.output).toEqual({ codeResult: OUTPUT });
        expect(code?.rec.input).toEqual({ language: 'python', code: 'print(42)' });
        const read = mockSteps.find((s) => s.rec.toolCalled === 'list_risks');
        expect(read?.rec).not.toHaveProperty('output');
        // Only the run_code call asked for a released result.
        expect(taken).toEqual(['tu-code']);
    });

    it('a run_code call with nothing released records no output', async () => {
        const h = harness();
        mockOffered = [offered('run_code')];
        const [tool] = toolRunnerToolsFor(codeInvocation(() => undefined), h.binding, {
            readOnly: false,
            observe: () => undefined,
        }).tools as unknown as Array<BetaRunnableTool<Record<string, unknown>>>;
        await tool.run({ language: 'python', code: 'x' }, contextFor('tu-1'));
        expect(mockSteps.find((s) => s.rec.toolCalled === 'run_code')?.rec).not.toHaveProperty('output');
    });
});

describe('a recall_memory step records the ids it gave the model, never the text (agent memory, Step 5)', () => {
    function memoryInvocation(taken: (id: string) => unknown): McpInvocation {
        return {
            agentId: 'agent-1',
            memoryRecall: {
                tool: { name: 'recall_memory' },
                aroundCall: async (_s: unknown, call: () => Promise<string>) => call(),
                takeRecalled: taken,
            },
        } as unknown as McpInvocation;
    }

    it('records the released ids as the step output, and only for recall_memory', async () => {
        const h = harness();
        const taken: string[] = [];
        mockOffered = [offered('recall_memory'), offered('list_risks')];
        const tools = toolRunnerToolsFor(
            memoryInvocation((id) => {
                taken.push(id);
                return { recalledMemoryIds: ['m-1', 'm-2'] };
            }),
            h.binding,
            { readOnly: false, observe: () => undefined },
        ).tools as unknown as Array<BetaRunnableTool<Record<string, unknown>>>;
        const run = (name: string, id: string) =>
            (tools.find((t) => (t as unknown as { name: string }).name === name) as BetaRunnableTool<Record<string, unknown>>).run(
                { query: 'backups' },
                contextFor(id),
            );
        await run('recall_memory', 'tu-recall');
        await run('list_risks', 'tu-read');

        const recall = mockSteps.find((s) => s.rec.toolCalled === 'recall_memory');
        expect(recall?.rec.output).toEqual({ recalledMemoryIds: ['m-1', 'm-2'] });
        expect(mockSteps.find((s) => s.rec.toolCalled === 'list_risks')?.rec).not.toHaveProperty('output');
        expect(taken).toEqual(['tu-recall']);
    });
});
