/**
 * The Tool Runner's `checkpoint` tool, one call at a time: a call after the run
 * stopped, over a cap, or over the turn's tool-call cap never latches a
 * deferral; a call past the last checkpoint is refused by name; a reached
 * checkpoint records its step and latches the stop with the model's call id.
 */
const mockSteps: Array<{ seq: number; kind: string; rec: Record<string, unknown> }> = [];
jest.mock('@/lib/agentic/drivers/step-recorder', () => ({
    recordStep: jest.fn(async (_ctx: unknown, _runId: string, seq: number, kind: string, rec: Record<string, unknown>) => {
        mockSteps.push({ seq, kind, rec });
    }),
}));

import type { BetaToolRunContext } from '@anthropic-ai/sdk/lib/tools/BetaRunnableTool';

import type { RequestContext } from '@/app-layer/types';
import { FLOW_CHECKPOINT_TOOL_NAME } from '@/lib/agentic/agent-flow';
import type { RunCapHalt, RunCapKind } from '@/lib/agentic/run-caps';
import {
    checkpointApprovedResult,
    checkpointTool,
    NO_CHECKPOINT_REMAINS,
    NO_CHECKPOINT_REMAINS_MESSAGE,
    type RunCheckpoints,
} from '@/lib/agentic/tool-runner/checkpoint';
import { SerialQueue, type LatchedDeferral, type RunStop, type ToolRunBinding } from '@/lib/agentic/tool-runner/tools';

function capHalt(kind: RunCapKind): RunCapHalt {
    return { kind, limit: 2, source: 'ENGINE', used: 2, refused: 1, message: `The run stopped at its ${kind} cap.` };
}

interface Harness {
    readonly binding: ToolRunBinding;
    readonly latched: LatchedDeferral[];
    readonly halts: RunCapHalt[];
    readonly failures: () => number;
}

function harness(opts: { stop?: RunStop; haltSteps?: boolean; turnAllowed?: boolean; subagent?: string } = {}): Harness {
    let seq = 7;
    let failures = 0;
    const latched: LatchedDeferral[] = [];
    const halts: RunCapHalt[] = [];
    const binding = {
        ctx: { tenantId: 't-1', requestId: 'r-1' } as unknown as RequestContext,
        runId: 'run-1',
        budget: {
            charge: (kind: RunCapKind) => (opts.haltSteps && kind === 'STEPS' ? capHalt(kind) : null),
        } as unknown as ToolRunBinding['budget'],
        subagent: opts.subagent ?? null,
        nextSeq: () => seq++,
        peekSeq: () => seq,
        stopped: () => opts.stop ?? null,
        stopAtCap: (h: RunCapHalt) => {
            halts.push(h);
        },
        onFailure: () => {
            failures += 1;
        },
        admitToolCall: () => ({ allowed: opts.turnAllowed ?? true, cap: 3, madeThisTurn: 3 }),
        latchDeferral: (d: LatchedDeferral) => {
            latched.push(d);
        },
    } as unknown as ToolRunBinding;
    return { binding, latched, halts, failures: () => failures };
}

const TWO: RunCheckpoints = { keys: ['cp-review', 'cp-sign'], approved: 0 };

function callContext(id: string): BetaToolRunContext {
    return { toolUse: { id } } as unknown as BetaToolRunContext;
}

beforeEach(() => {
    mockSteps.length = 0;
});

describe('checkpointApprovedResult', () => {
    it('names the tools a resumed segment opened', () => {
        expect(checkpointApprovedResult(['read_risks', 'propose_task'])).toEqual({
            content:
                'A person approved this checkpoint. Continue with the steps after it. '
                + 'The tools of the steps after it are now offered: read_risks, propose_task.',
            isError: false,
        });
    });

    it('says only the approval when no tool opened', () => {
        expect(checkpointApprovedResult([])).toEqual({
            content: 'A person approved this checkpoint. Continue with the steps after it.',
            isError: false,
        });
    });
});

describe('checkpointTool', () => {
    it('is not offered to a run whose flow draws no checkpoint', () => {
        const h = harness();
        expect(checkpointTool(h.binding, null, new SerialQueue())).toBeNull();
        expect(checkpointTool(h.binding, { keys: [], approved: 0 }, new SerialQueue())).toBeNull();
    });

    it('records the reached checkpoint and latches the stop with the model call id', async () => {
        const h = harness();
        const tool = checkpointTool(h.binding, { keys: ['cp-review', 'cp-sign'], approved: 1 }, new SerialQueue());
        await expect(tool?.run({}, callContext('toolu_9'))).resolves.toBe(
            'Stopped at the checkpoint; waiting for a person.',
        );
        expect(mockSteps).toEqual([
            {
                seq: 7,
                kind: 'TOOL_CALL',
                rec: {
                    toolCalled: FLOW_CHECKPOINT_TOOL_NAME,
                    status: 'DONE',
                    label: FLOW_CHECKPOINT_TOOL_NAME,
                    input: { checkpoint: 'cp-sign', position: 2, of: 2 },
                    output: { deferred: true },
                },
            },
        ]);
        expect(h.latched).toEqual([
            {
                target: { kind: 'CHECKPOINT', checkpointKey: 'cp-sign' },
                toolUseId: 'toolu_9',
                stepSeq: 7,
                toolCalled: FLOW_CHECKPOINT_TOOL_NAME,
            },
        ]);
    });

    it('latches an empty call id when the runner names none', async () => {
        const h = harness();
        const tool = checkpointTool(h.binding, TWO, new SerialQueue());
        await tool?.run({});
        expect(h.latched.map((d) => d.toolUseId)).toEqual(['']);
    });

    it('refuses a call made after the run stopped, with the stop sentence', async () => {
        const h = harness({ stop: { kind: 'KILL' } });
        const tool = checkpointTool(h.binding, TWO, new SerialQueue());
        await expect(tool?.run({}, callContext('toolu_1'))).rejects.toThrow('This run was stopped by a kill switch.');
        expect(mockSteps).toEqual([]);
        expect(h.latched).toEqual([]);
    });

    it('latches a STEPS cap halt and records nothing', async () => {
        const h = harness({ haltSteps: true });
        const tool = checkpointTool(h.binding, TWO, new SerialQueue());
        await expect(tool?.run({}, callContext('toolu_2'))).rejects.toThrow('The run stopped at its STEPS cap.');
        expect(h.halts.map((x) => x.kind)).toEqual(['STEPS']);
        expect(mockSteps).toEqual([]);
        expect(h.latched).toEqual([]);
    });

    it('refuses a call over the turn tool-call cap as a failed step, without latching', async () => {
        const h = harness({ turnAllowed: false });
        const tool = checkpointTool(h.binding, TWO, new SerialQueue());
        await expect(tool?.run({}, callContext('toolu_3'))).rejects.toThrow('tool_calls_per_turn_exceeded');
        expect(mockSteps).toHaveLength(1);
        expect(mockSteps[0].rec.status).toBe('FAILED');
        expect(h.failures()).toBe(1);
        expect(h.latched).toEqual([]);
    });

    it('refuses a call past the last checkpoint by name, labelled with the sub-agent', async () => {
        const h = harness({ subagent: 'reviewer' });
        const tool = checkpointTool(h.binding, { keys: ['cp-review'], approved: 1 }, new SerialQueue());
        await expect(tool?.run({}, callContext('toolu_4'))).rejects.toThrow(NO_CHECKPOINT_REMAINS_MESSAGE);
        expect(mockSteps).toEqual([
            {
                seq: 7,
                kind: 'TOOL_CALL',
                rec: {
                    toolCalled: FLOW_CHECKPOINT_TOOL_NAME,
                    status: 'FAILED',
                    label: FLOW_CHECKPOINT_TOOL_NAME,
                    output: { refused: NO_CHECKPOINT_REMAINS },
                    subagent: 'reviewer',
                },
            },
        ]);
        expect(h.failures()).toBe(1);
        expect(h.latched).toEqual([]);
    });
});
