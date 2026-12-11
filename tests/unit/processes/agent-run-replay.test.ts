/**
 * A run replayed on its agent's drawing (Phase 5.4 of
 * `docs/ai-architecture/langflow.md`): each recorded call lights the node it
 * belongs to, and a call that goes BACK in the drawn order is a deviation
 * (owner decision 2026-12-11), never hidden.
 */
import type { AgentFlow } from '@/lib/agentic/agent-flow';
import { replayOnFlow, replayOnTools, type ReplayableStep } from '@/lib/processes/agent-view/agent-run-replay';

function call(seq: number, tool: string, extra: Partial<ReplayableStep> = {}): ReplayableStep {
    return { seq, kind: 'TOOL_CALL', status: 'DONE', tool, subagent: null, delegation: null, inputJson: null, ...extra };
}

function model(seq: number): ReplayableStep {
    return { seq, kind: 'MODEL_CALL', status: 'DONE', tool: null, subagent: null, delegation: null, inputJson: null };
}

/** read_a → check → propose_b, with a synthesis beside them. */
const LINEAR: AgentFlow = {
    nodes: [
        { key: 'a', kind: 'read', label: 'Read controls', tool: 'list_controls' },
        { key: 'cp', kind: 'checkpoint', label: 'Check' },
        { key: 'b', kind: 'propose', label: 'Propose finding', tool: 'propose_finding' },
        { key: 's', kind: 'synthesis', label: 'Summarise' },
    ],
    edges: [
        { from: 'a', to: 'cp' },
        { from: 'cp', to: 'b' },
        { from: 'b', to: 's' },
    ],
};

describe('a run replayed on its drawn flow', () => {
    it('lights each step a call belongs to, in the order the run reached it', () => {
        const replay = replayOnFlow(LINEAR, [
            model(0),
            call(1, 'list_controls'),
            call(2, 'checkpoint', { inputJson: JSON.stringify({ checkpoint: 'cp', position: 1, of: 1 }) }),
            model(3),
            call(4, 'propose_finding'),
        ]);
        expect(replay.drawing).toBe('FLOW');
        expect(replay.calls.map((c) => c.nodeId)).toEqual(['a', 'cp', 'b']);
        expect(replay.nodes.a.firstSeq).toBe(1);
        expect(replay.nodes.cp.firstSeq).toBe(2);
        expect(replay.nodes.b.firstSeq).toBe(4);
        expect(replay.deviations).toBe(0);
        // A synthesis records no call, so it is never lit.
        expect(replay.nodes.s).toBeUndefined();
    });

    it('marks a call that goes back in the drawn order as a deviation, and does not hide it', () => {
        const replay = replayOnFlow(LINEAR, [call(1, 'propose_finding'), call(2, 'list_controls')]);
        expect(replay.calls.map((c) => [c.nodeId, c.deviation])).toEqual([
            ['b', false],
            ['a', true],
        ]);
        expect(replay.nodes.a.deviation).toBe(true);
        expect(replay.deviations).toBe(1);
    });

    it('does not call a repeated step or a skipped step a deviation', () => {
        const replay = replayOnFlow(LINEAR, [call(1, 'list_controls'), call(2, 'list_controls'), call(3, 'propose_finding')]);
        expect(replay.deviations).toBe(0);
        expect(replay.nodes.a.calls).toBe(2);
        // The checkpoint was skipped: not reached, not a deviation.
        expect(replay.nodes.cp).toBeUndefined();
    });

    it('does not order two parallel branches against each other', () => {
        const forked: AgentFlow = {
            nodes: [
                { key: 'start', kind: 'read', label: 'Start', tool: 'list_controls' },
                { key: 'left', kind: 'read', label: 'Left', tool: 'list_risks' },
                { key: 'right', kind: 'read', label: 'Right', tool: 'list_policies' },
            ],
            edges: [
                { from: 'start', to: 'left' },
                { from: 'start', to: 'right' },
            ],
        };
        const replay = replayOnFlow(forked, [call(1, 'list_controls'), call(2, 'list_policies'), call(3, 'list_risks')]);
        expect(replay.deviations).toBe(0);
    });

    it('lights the first step naming the tool that would not be a deviation', () => {
        const twice: AgentFlow = {
            nodes: [
                { key: 'first', kind: 'read', label: 'First read', tool: 'list_controls' },
                { key: 'mid', kind: 'read', label: 'Risks', tool: 'list_risks' },
                { key: 'again', kind: 'read', label: 'Read again', tool: 'list_controls' },
            ],
            edges: [
                { from: 'first', to: 'mid' },
                { from: 'mid', to: 'again' },
            ],
        };
        const replay = replayOnFlow(twice, [call(1, 'list_controls'), call(2, 'list_risks'), call(3, 'list_controls')]);
        expect(replay.calls.map((c) => c.nodeId)).toEqual(['first', 'mid', 'again']);
        expect(replay.deviations).toBe(0);
    });

    it('lights the subagent step for a delegation and every step the sub-agent took', () => {
        const delegating: AgentFlow = {
            nodes: [
                { key: 'gather', kind: 'read', label: 'Gather', tool: 'list_controls' },
                { key: 'deep', kind: 'subagent', label: 'Deep dive', subagent: 'analyst' },
            ],
            edges: [{ from: 'gather', to: 'deep' }],
        };
        const replay = replayOnFlow(delegating, [
            call(1, 'list_controls'),
            call(2, 'list_controls', { subagent: 'analyst' }),
            call(3, 'delegate', { delegation: { agent: 'analyst' } }),
        ]);
        expect(replay.calls.map((c) => c.nodeId)).toEqual(['gather', 'deep', 'deep']);
        expect(replay.nodes.deep.calls).toBe(2);
        expect(replay.deviations).toBe(0);
    });

    it('lists a call no step names, and does not light anything for it', () => {
        const replay = replayOnFlow(LINEAR, [call(1, 'list_assets'), call(2, 'activate_skill')]);
        expect(replay.calls.map((c) => c.unplaced)).toEqual(['NOT_DRAWN', 'ENGINE_TOOL']);
        expect(replay.notDrawn).toBe(1);
        expect(Object.keys(replay.nodes)).toEqual([]);
    });

    it('counts a failed call on the step it belongs to', () => {
        const replay = replayOnFlow(LINEAR, [call(1, 'list_controls', { status: 'FAILED' })]);
        expect(replay.nodes.a).toEqual({ calls: 1, failed: 1, deviation: false, firstSeq: 1 });
    });
});

describe('a form-built agent replayed on its tools', () => {
    const ids = ['hub', 'tool:list_controls', 'tool:propose_finding', 'skill:repository:evidence-review'];

    it('lights each tool node a call called, and the skill it activated', () => {
        const replay = replayOnTools(ids, [
            call(1, 'activate_skill', { inputJson: JSON.stringify({ name: 'evidence-review', version: 1 }) }),
            call(2, 'propose_finding'),
            call(3, 'list_controls'),
        ]);
        expect(replay.drawing).toBe('TOOLS');
        expect(replay.calls.map((c) => c.nodeId)).toEqual([
            'skill:repository:evidence-review',
            'tool:propose_finding',
            'tool:list_controls',
        ]);
    });

    it('never calls anything a deviation: the drawing has no order', () => {
        const replay = replayOnTools(ids, [call(1, 'propose_finding'), call(2, 'list_controls'), call(3, 'propose_finding')]);
        expect(replay.deviations).toBe(0);
        expect(replay.calls.every((c) => !c.deviation)).toBe(true);
    });

    it('lists a call of a tool the view does not draw, and calls the engine tools engine tools', () => {
        const replay = replayOnTools(ids, [call(1, 'list_assets'), call(2, 'delegate'), call(3, 'checkpoint')]);
        expect(replay.calls.map((c) => c.unplaced)).toEqual(['NOT_DRAWN', 'ENGINE_TOOL', 'ENGINE_TOOL']);
        expect(replay.notDrawn).toBe(1);
    });
});
