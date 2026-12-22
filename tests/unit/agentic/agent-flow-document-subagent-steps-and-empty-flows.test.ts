/**
 * The agent-flow editor's document at its edges: a subagent step opened from
 * a stored flow (one of the version's own sub-agents, or a retired profile
 * reference) round-trips as stored, an absent or empty flow is read as no
 * steps, and a granted tool on a step of the wrong kind is named.
 */
import type { AgentFlow } from '@/lib/agentic/agent-flow';
import { PROFILE_MEMORY_OFF } from '@/lib/agentic/memory/profile-memory';
import {
    diagnoseFlowDraft,
    diffFlows,
    draftChangesFlow,
    draftFromFlow,
    flowFromDraft,
    layoutForDraft,
    type FlowDiagnosticContext,
    type FlowDraft,
} from '@/lib/processes/agent-flow/agent-flow-document';

const SUBAGENT_FLOW: AgentFlow = {
    nodes: [
        { key: 'r', kind: 'read', label: 'Read controls', tool: 'list_controls' },
        { key: 'sa', kind: 'subagent', label: 'Analyse', subagent: 'analyst' },
        { key: 'old', kind: 'subagent', label: 'Old step', profileRef: 'profile_1' },
        { key: 'cp', kind: 'checkpoint', label: 'Check' },
    ],
    edges: [
        { from: 'r', to: 'sa' },
        { from: 'sa', to: 'cp' },
    ],
};

describe('draftFromFlow', () => {
    it('opens no flow as a draft with no steps', () => {
        expect(draftFromFlow(null)).toEqual({ nodes: [], edges: [] });
    });

    it('keeps a subagent step’s sub-agent, or its retired profile reference, as stored', () => {
        const draft = draftFromFlow(SUBAGENT_FLOW);
        expect(draft.nodes).toEqual([
            { key: 'r', kind: 'read', label: 'Read controls', tool: 'list_controls' },
            { key: 'sa', kind: 'subagent', label: 'Analyse', subagent: 'analyst' },
            { key: 'old', kind: 'subagent', label: 'Old step', profileRef: 'profile_1' },
            { key: 'cp', kind: 'checkpoint', label: 'Check' },
        ]);
        expect(flowFromDraft(draft)).toEqual({ nodes: SUBAGENT_FLOW.nodes, edges: SUBAGENT_FLOW.edges });
    });
});

describe('flowFromDraft', () => {
    it('writes an unchosen tool and an unchosen sub-agent as empty strings', () => {
        const draft: FlowDraft = {
            nodes: [
                { key: 'r', kind: 'read', label: ' Read ' },
                { key: 's', kind: 'subagent', label: 'Delegate' },
            ],
            edges: [],
        };
        expect(flowFromDraft(draft)).toEqual({
            nodes: [
                { key: 'r', kind: 'read', label: 'Read', tool: '' },
                { key: 's', kind: 'subagent', label: 'Delegate', subagent: '' },
            ],
            edges: [],
        });
    });

    it('prefers a chosen sub-agent over a retired profile reference on the same step', () => {
        const draft: FlowDraft = {
            nodes: [{ key: 's', kind: 'subagent', label: 'Delegate', subagent: 'analyst', profileRef: 'profile_1' }],
            edges: [],
        };
        expect(flowFromDraft(draft)).toEqual({
            nodes: [{ key: 's', kind: 'subagent', label: 'Delegate', subagent: 'analyst' }],
            edges: [],
        });
    });
});

describe('draftChangesFlow', () => {
    it('an empty draft changes a saved flow, and does not change an absent one', () => {
        const empty: FlowDraft = { nodes: [], edges: [] };
        expect(draftChangesFlow(SUBAGENT_FLOW, empty)).toBe(true);
        expect(draftChangesFlow(null, empty)).toBe(false);
    });

    it('a draft that is not yet a valid flow is a change', () => {
        const draft: FlowDraft = { nodes: [{ key: 'r', kind: 'read', label: 'Read' }], edges: [] };
        expect(draftChangesFlow(null, draft)).toBe(true);
    });

    it('a valid draft is a change when nothing was saved before', () => {
        const draft: FlowDraft = { nodes: [{ key: 'r', kind: 'read', label: 'Read', tool: 'list_controls' }], edges: [] };
        expect(draftChangesFlow(null, draft)).toBe(true);
    });
});

describe('layoutForDraft', () => {
    it('keeps the session’s own position for the steps it names', () => {
        const draft: FlowDraft = {
            nodes: [
                { key: 'a', kind: 'read', label: 'A', tool: 'list_controls' },
                { key: 'b', kind: 'synthesis', label: 'B' },
            ],
            edges: [{ from: 'a', to: 'b' }],
        };
        const computed = layoutForDraft(draft);
        const held = layoutForDraft(draft, { b: { x: 999, y: -5 } });
        expect(held.b).toEqual({ x: 999, y: -5 });
        expect(held.a).toEqual(computed.a);
    });
});

describe('diagnoseFlowDraft', () => {
    const ctx: FlowDiagnosticContext = {
        grants: ['list_controls', 'propose_finding'],
        subagents: [],
        outputKind: 'ANSWER_AND_PROPOSALS',
        deferredToolNames: [],
        memory: PROFILE_MEMORY_OFF,
    };

    it('names a granted tool placed on a step of the other kind', () => {
        const draft: FlowDraft = {
            nodes: [
                { key: 'r', kind: 'read', label: 'Read', tool: 'propose_finding' },
                { key: 'p', kind: 'propose', label: 'Propose', tool: 'list_controls' },
            ],
            edges: [{ from: 'r', to: 'p' }],
        };
        expect(diagnoseFlowDraft(draft, ctx)).toEqual([
            { code: 'FLOW_TOOL_KIND_MISMATCH', nodeKey: 'r' },
            { code: 'FLOW_TOOL_KIND_MISMATCH', nodeKey: 'p' },
        ]);
    });
});

describe('diffFlows', () => {
    it('reads an absent flow on either side as no steps and no connections', () => {
        const added = diffFlows(null, SUBAGENT_FLOW);
        expect(added.nodes).toEqual({ r: 'added', sa: 'added', old: 'added', cp: 'added' });
        expect(added.edgesAdded).toEqual(['r->sa', 'sa->cp']);
        expect(added.edgesRemoved).toEqual([]);
        expect(added.same).toBe(false);

        const removed = diffFlows(SUBAGENT_FLOW, null);
        expect(removed.nodes).toEqual({ r: 'removed', sa: 'removed', old: 'removed', cp: 'removed' });
        expect(removed.edgesRemoved).toEqual(['r->sa', 'sa->cp']);

        expect(diffFlows(null, null)).toEqual({ nodes: {}, edgesAdded: [], edgesRemoved: [], same: true });
    });
});
