/**
 * How a run replay reads a step's recorded input: the feed row is cut to the
 * three members the replay reads (checkpoint, skill name, delegated agent),
 * a delegation names its agent from the step or from the input, and a stored
 * flow whose edges name unknown keys or form a cycle is still read safely.
 */
import type { AgentFlow } from '@/lib/agentic/agent-flow';
import {
    replayOnFlow,
    replayOnTools,
    replayableStepOf,
    type ReplayableStep,
} from '@/lib/processes/agent-view/agent-run-replay';

function step(seq: number, extra: Partial<ReplayableStep> = {}): ReplayableStep {
    return { seq, kind: 'TOOL_CALL', status: 'DONE', tool: 'list_controls', subagent: null, delegation: null, inputJson: null, ...extra };
}

describe('replayableStepOf', () => {
    it('keeps only the checkpoint, name and agent members of a tool call input', () => {
        const out = replayableStepOf(
            step(3, {
                tool: 'checkpoint',
                inputJson: JSON.stringify({ checkpoint: 'cp', name: 'skill-a', agent: 'analyst', secret: 'x', position: 1 }),
            }),
        );
        expect(out).toEqual({
            seq: 3,
            kind: 'TOOL_CALL',
            status: 'DONE',
            tool: 'checkpoint',
            subagent: null,
            delegation: null,
            inputJson: JSON.stringify({ checkpoint: 'cp', name: 'skill-a', agent: 'analyst' }),
        });
    });

    it('drops empty and non-string members, and keeps no input when none survives', () => {
        const out = replayableStepOf(step(1, { inputJson: JSON.stringify({ checkpoint: '', name: 7, query: 'q' }) }));
        expect(out.inputJson).toBeNull();
    });

    it('keeps no input when the recorded input is an array, not an object', () => {
        expect(replayableStepOf(step(1, { inputJson: JSON.stringify(['checkpoint']) })).inputJson).toBeNull();
    });

    it('keeps no input when the recorded input is not JSON', () => {
        expect(replayableStepOf(step(1, { inputJson: '{not json' })).inputJson).toBeNull();
    });

    it('keeps no input for a step that is not a tool call', () => {
        const out = replayableStepOf(step(2, { kind: 'MODEL_CALL', tool: null, inputJson: JSON.stringify({ name: 'n' }) }));
        expect(out.kind).toBe('MODEL_CALL');
        expect(out.inputJson).toBeNull();
    });

    it('copies the delegation as its agent alone', () => {
        const row = step(4, {
            tool: 'delegate',
            subagent: null,
            delegation: { agent: 'analyst', task: 'long task text' } as unknown as { agent: string },
        });
        const out = replayableStepOf(row);
        expect(out.delegation).toEqual({ agent: 'analyst' });
        expect(out.delegation).not.toBe(row.delegation);
    });
});

const DELEGATING: AgentFlow = {
    nodes: [
        { key: 'r', kind: 'read', label: 'Read', tool: 'list_controls' },
        { key: 'sa', kind: 'subagent', label: 'Analyst', subagent: 'analyst' },
    ],
    edges: [{ from: 'r', to: 'sa' }],
};

describe('a delegation on a drawn flow', () => {
    it('lights the subagent step named by the delegation', () => {
        const replay = replayOnFlow(DELEGATING, [step(1), step(2, { tool: 'delegate', delegation: { agent: 'analyst' } })]);
        expect(replay.calls.map((c) => c.nodeId)).toEqual(['r', 'sa']);
    });

    it('falls back to the agent the input names when the step carries no delegation', () => {
        const replay = replayOnFlow(DELEGATING, [step(1, { tool: 'delegate', inputJson: JSON.stringify({ agent: 'analyst' }) })]);
        expect(replay.calls[0]).toMatchObject({ nodeId: 'sa', unplaced: null });
    });

    it('lists a delegation naming no agent as not drawn', () => {
        const replay = replayOnFlow(DELEGATING, [step(1, { tool: 'delegate' })]);
        expect(replay.calls[0]).toMatchObject({ nodeId: null, unplaced: 'NOT_DRAWN', deviation: false });
        expect(replay.notDrawn).toBe(1);
    });
});

describe('a stored flow read defensively', () => {
    it('replays in stored node order when an edge names a key the flow does not hold', () => {
        const flow: AgentFlow = {
            nodes: [
                { key: 'a', kind: 'read', label: 'A', tool: 'tool_a' },
                { key: 'b', kind: 'read', label: 'B', tool: 'tool_b' },
            ],
            edges: [
                { from: 'ghost', to: 'b' },
                { from: 'a', to: 'nowhere' },
            ],
        };
        const replay = replayOnFlow(flow, [step(1, { tool: 'tool_b' }), step(2, { tool: 'tool_a' })]);
        expect(replay.calls.map((c) => [c.nodeId, c.deviation])).toEqual([
            ['b', false],
            ['a', false],
        ]);
        expect(replay.deviations).toBe(0);
    });

    it('reads a cyclic flow without looping, each step an ancestor of the other', () => {
        const flow: AgentFlow = {
            nodes: [
                { key: 'a', kind: 'read', label: 'A', tool: 'tool_a' },
                { key: 'b', kind: 'read', label: 'B', tool: 'tool_b' },
            ],
            edges: [
                { from: 'a', to: 'b' },
                { from: 'b', to: 'a' },
            ],
        };
        const replay = replayOnFlow(flow, [step(1, { tool: 'tool_a' }), step(2, { tool: 'tool_b' })]);
        expect(replay.calls.map((c) => c.nodeId)).toEqual(['a', 'b']);
        // b is drawn before a through the cycle, so reaching b after a goes back.
        expect(replay.calls.map((c) => c.deviation)).toEqual([false, true]);
    });
});

describe('a skill activation on the hub-and-spoke view', () => {
    const ids = ['tool:list_controls', 'skill:repo:evidence-review'];

    it('lights the skill node whose name ends the id', () => {
        const replay = replayOnTools(ids, [step(1, { tool: 'activate_skill', inputJson: JSON.stringify({ name: 'evidence-review' }) })]);
        expect(replay.calls[0]).toMatchObject({ nodeId: 'skill:repo:evidence-review', unplaced: null });
        expect(replay.nodes['skill:repo:evidence-review'].calls).toBe(1);
    });

    it('lists an activation naming no skill, or an undrawn one, as not drawn', () => {
        const replay = replayOnTools(ids, [
            step(1, { tool: 'activate_skill' }),
            step(2, { tool: 'activate_skill', inputJson: JSON.stringify({ name: 'other-skill' }) }),
        ]);
        expect(replay.calls.map((c) => c.unplaced)).toEqual(['NOT_DRAWN', 'NOT_DRAWN']);
        expect(replay.notDrawn).toBe(2);
    });
});
