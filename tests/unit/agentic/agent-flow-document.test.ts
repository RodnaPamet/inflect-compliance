/**
 * The agent-flow editor's document (Phase 3 of docs/ai-architecture/langflow.md):
 * logic and layout kept apart, the round-trip contract, and diagnostics that
 * are the server's own rules.
 */
import { AgentProfileVersionSchema } from '@/app-layer/schemas/agent-profile.schemas';
import {
    checkAgentFlow,
    FLOW_MAX_NODES,
    serializeAgentFlow,
    type AgentFlow,
} from '@/lib/agentic/agent-flow';
import { PROFILE_MEMORY_OFF } from '@/lib/agentic/memory/profile-memory';
import {
    AGENT_FLOW_PALETTE,
    diagnoseFlowDraft,
    diffFlows,
    draftChangesFlow,
    draftFromFlow,
    flowFromDraft,
    flowVersionBody,
    layoutForDraft,
    nextNodeKey,
    type FlowDiagnosticContext,
    type FlowDraft,
    type FlowDraftNode,
    type FlowVersionBase,
} from '@/lib/processes/agent-flow/agent-flow-document';

const FLOW: AgentFlow = {
    nodes: [
        { key: 'read-1', kind: 'read', label: 'Read posture', tool: 'get_compliance_posture' },
        { key: 'synthesis-1', kind: 'synthesis', label: 'Answer' },
    ],
    edges: [{ from: 'read-1', to: 'synthesis-1' }],
};

const CTX: FlowDiagnosticContext = {
    grants: ['get_compliance_posture', 'list_risks', 'propose_finding'],
    subagents: [],
    outputKind: 'ANSWER_AND_PROPOSALS',
    deferredToolNames: [],
    memory: PROFILE_MEMORY_OFF,
};

const BASE = {
    instructions: 'Review the posture.',
    skillRefs: [{ origin: 'repository' as const, name: 'posture' }],
    modelTier: 'balanced',
    effort: 'medium',
    maxTurns: 8,
    outputKind: 'ANSWER_AND_PROPOSALS',
    allowedTriggers: ['ASK'],
    compactionThresholdTokens: 40_000,
    subagents: [] as FlowVersionBase['subagents'],
    deferredToolNames: [] as string[],
    memory: PROFILE_MEMORY_OFF,
};
/** `BASE` as the route is sent it: a setting that is off or empty is left out, as the Behaviour tab does. */
const SENT_BASE = {
    instructions: BASE.instructions,
    skillRefs: BASE.skillRefs,
    modelTier: BASE.modelTier,
    effort: BASE.effort,
    maxTurns: BASE.maxTurns,
    outputKind: BASE.outputKind,
    allowedTriggers: BASE.allowedTriggers,
    compactionThresholdTokens: BASE.compactionThresholdTokens,
};

describe('the round-trip contract (#2963, for an agent flow)', () => {
    it('loading a version and saving it with no edit produces the same flowJson, byte for byte', () => {
        const stored = serializeAgentFlow(FLOW);
        const checked = checkAgentFlow(flowFromDraft(draftFromFlow(FLOW)));
        expect(checked.ok).toBe(true);
        if (checked.ok) expect(serializeAgentFlow(checked.flow)).toBe(stored);
    });

    it('an unedited draft is no change, so the editor offers no save and writes no spurious DRAFT', () => {
        expect(draftChangesFlow(FLOW, draftFromFlow(FLOW))).toBe(false);
    });

    it('reordering connections, which carries no meaning, is no change', () => {
        const flow: AgentFlow = {
            nodes: [...FLOW.nodes, { key: 'read-2', kind: 'read', label: 'Read risks', tool: 'list_risks' }],
            edges: [
                { from: 'read-1', to: 'synthesis-1' },
                { from: 'read-2', to: 'synthesis-1' },
            ],
        };
        const draft = draftFromFlow(flow);
        draft.edges.reverse();
        expect(draftChangesFlow(flow, draft)).toBe(false);
    });

    it('a changed label, tool or connection is a change', () => {
        const relabelled = draftFromFlow(FLOW);
        relabelled.nodes[0].label = 'Read the posture';
        expect(draftChangesFlow(FLOW, relabelled)).toBe(true);
        const unconnected = draftFromFlow(FLOW);
        unconnected.edges = [];
        expect(draftChangesFlow(FLOW, unconnected)).toBe(true);
    });

    it('a label differing only by surrounding space is the stored label, as the writer trims it', () => {
        const padded = draftFromFlow(FLOW);
        padded.nodes[0].label = '  Read posture ';
        expect(draftChangesFlow(FLOW, padded)).toBe(false);
        expect((flowFromDraft(padded) as AgentFlow).nodes[0].label).toBe('Read posture');
    });
});

describe('layout and logic kept apart', () => {
    it('moving a step changes the layout and never the flow', () => {
        const draft = draftFromFlow(FLOW);
        const before = layoutForDraft(draft);
        const after = layoutForDraft(draft, { 'read-1': { x: before['read-1'].x + 400, y: 900 } });
        expect(after['read-1']).toEqual({ x: before['read-1'].x + 400, y: 900 });
        expect(after['synthesis-1']).toEqual(before['synthesis-1']);
        // The flow the save would send is untouched by any layout.
        expect(draftChangesFlow(FLOW, draft)).toBe(false);
    });

    it('the save body carries the flow and no position, and the layout carries no logic', () => {
        const draft = draftFromFlow(FLOW);
        const layout = layoutForDraft(draft, { 'read-1': { x: 1, y: 2 } });
        const body = flowVersionBody(BASE, draft);
        const text = JSON.stringify(body);
        expect(text).not.toMatch(/"(x|y|position|positions|layout)":/);
        expect(body).not.toHaveProperty('toolNames');
        for (const at of Object.values(layout)) expect(Object.keys(at).sort()).toEqual(['x', 'y']);
    });

    it('the save body is the edited version whole, with only the flow replaced', () => {
        const body = flowVersionBody(BASE, draftFromFlow(FLOW));
        expect(body).toEqual({ ...SENT_BASE, flow: FLOW });
    });

    it('the save body carries compaction, the waits and the memory settings, so a flow save never resets one', () => {
        const memory = { mode: 'RECALL_AND_REMEMBER' as const, retentionDays: 90 as const, categories: ['FACT' as const] };
        const body = flowVersionBody(
            { ...BASE, compactionThresholdTokens: 0, deferredToolNames: ['propose_finding'], memory },
            draftFromFlow(FLOW),
        );
        expect(body).toEqual({
            ...SENT_BASE,
            compactionThresholdTokens: 0,
            deferredToolNames: ['propose_finding'],
            memory,
            flow: FLOW,
        });
        // And what is sent is what the version route's strict schema accepts.
        expect(AgentProfileVersionSchema.safeParse(body).success).toBe(true);
    });

    it('the save body carries the version\'s sub-agents through whole, so a flow save never drops them (5.6)', () => {
        const subagents: FlowVersionBase['subagents'] = [
            {
                name: 'rater',
                instructions: 'Rate each risk.',
                toolNames: ['get_compliance_posture'],
                skillRefs: [{ origin: 'repository', name: 'posture' }],
                maxTurns: 3,
            },
        ];
        expect(flowVersionBody({ ...BASE, subagents }, draftFromFlow(FLOW))).toEqual({
            ...SENT_BASE,
            subagents,
            flow: FLOW,
        });
    });

    it('the layout is deterministic for a draft', () => {
        expect(layoutForDraft(draftFromFlow(FLOW))).toEqual(layoutForDraft(draftFromFlow(FLOW)));
    });
});

describe('the palette offers the flow kinds, the checkpoint among them since its enforcement (5.1)', () => {
    it('is exactly read, propose, synthesis, subagent and checkpoint', () => {
        expect([...AGENT_FLOW_PALETTE]).toEqual(['read', 'propose', 'synthesis', 'subagent', 'checkpoint']);
    });

    it('a new step gets a free key the server accepts', () => {
        const draft = draftFromFlow(FLOW);
        expect(nextNodeKey(draft, 'read')).toBe('read-2');
        expect(nextNodeKey(draft, 'propose')).toBe('propose-1');
    });
});

describe('diagnostics are the server rules, shown before save', () => {
    const codes = (draft: FlowDraft, ctx = CTX) => diagnoseFlowDraft(draft, ctx).map((d) => d.code);

    it('a valid draft has none, and the server schema accepts it', () => {
        expect(codes(draftFromFlow(FLOW))).toEqual([]);
        expect(checkAgentFlow(flowFromDraft(draftFromFlow(FLOW))).ok).toBe(true);
    });

    it('a cycle is named with the writer’s own reason', () => {
        const draft = draftFromFlow(FLOW);
        draft.edges.push({ from: 'synthesis-1', to: 'read-1' });
        const server = checkAgentFlow(flowFromDraft(draft));
        expect(server.ok).toBe(false);
        expect(codes(draft)).toEqual([server.ok ? 'none' : server.reason]);
        expect(codes(draft)).toEqual(['FLOW_CYCLE']);
    });

    it('a tool the agent is not granted is refused by name, on its step', () => {
        const draft = draftFromFlow(FLOW);
        draft.nodes[0].tool = 'list_vendors';
        expect(diagnoseFlowDraft(draft, CTX)).toEqual([{ code: 'TOOL_NOT_GRANTED', nodeKey: 'read-1' }]);
    });

    it('too many steps is refused', () => {
        const nodes = Array.from({ length: FLOW_MAX_NODES + 1 }, (_, i) => ({
            key: `read-${i + 1}`,
            kind: 'read' as const,
            label: 'Read',
            tool: 'get_compliance_posture',
        }));
        expect(codes({ nodes, edges: [] })).toContain('FLOW_TOO_MANY_NODES');
    });

    it("a subagent step names one of the version's own sub-agents (5.6)", () => {
        const sub = (target: Partial<FlowDraftNode>): FlowDraft => ({
            nodes: [...draftFromFlow(FLOW).nodes, { key: 'subagent-1', kind: 'subagent', label: 'Delegate', ...target }],
            edges: [],
        });
        const withRater = { ...CTX, subagents: [{ name: 'rater', toolNames: ['get_compliance_posture'] }] };
        expect(codes(sub({}), withRater)).toEqual(['FLOW_STEP_NEEDS_SUBAGENT']);
        expect(codes(sub({ subagent: 'scorer' }), withRater)).toEqual(['FLOW_SUBAGENT_UNKNOWN']);
        expect(codes(sub({ profileRef: 'prof-other' }), withRater)).toEqual(['FLOW_SUBAGENT_PROFILE_RETIRED']);
        expect(codes(sub({ subagent: 'rater' }), withRater)).toEqual([]);
    });

    it('every sub-agent of the version is named by a step, and uses only the flow\'s tools (5.6)', () => {
        const diagnose = (subagents: FlowDiagnosticContext['subagents']) =>
            diagnoseFlowDraft(draftFromFlow(FLOW), { ...CTX, subagents });
        expect(diagnose([{ name: 'rater', toolNames: ['get_compliance_posture'] }])).toEqual([
            { code: 'SUBAGENT_NOT_IN_FLOW', subagent: 'rater' },
        ]);
        const named: FlowDraft = {
            nodes: [...draftFromFlow(FLOW).nodes, { key: 'subagent-1', kind: 'subagent', label: 'Delegate', subagent: 'rater' }],
            edges: [],
        };
        expect(diagnoseFlowDraft(named, { ...CTX, subagents: [{ name: 'rater', toolNames: ['list_risks'] }] })).toEqual([
            { code: 'SUBAGENT_TOOL_NOT_IN_VERSION', subagent: 'rater' },
        ]);
    });

    it('a propose step in an answer-only version is refused', () => {
        const draft: FlowDraft = {
            nodes: [{ key: 'propose-1', kind: 'propose', label: 'Propose', tool: 'propose_finding' }],
            edges: [],
        };
        expect(codes(draft, { ...CTX, outputKind: 'ANSWER_ONLY' })).toEqual(['FLOW_OUTPUT_KIND_CONFLICT']);
        expect(codes(draft)).toEqual([]);
    });

    it('a version whose calls wait for a person takes no flow, and the editor says so before the save', () => {
        expect(diagnoseFlowDraft(draftFromFlow(FLOW), { ...CTX, deferredToolNames: ['propose_finding'] })).toEqual([
            { code: 'DEFERRED_TOOLS_WITH_FLOW' },
        ]);
    });

    it('memory and the recall_memory step must agree, both ways', () => {
        const recalls = { mode: 'RECALL' as const, retentionDays: null, categories: ['FACT' as const] };
        expect(diagnoseFlowDraft(draftFromFlow(FLOW), { ...CTX, memory: recalls })).toEqual([
            { code: 'MEMORY_RECALL_TOOL_REQUIRED' },
        ]);
        const withRecall = draftFromFlow(FLOW);
        withRecall.nodes[0].tool = 'recall_memory';
        const grants = [...CTX.grants, 'recall_memory'];
        expect(diagnoseFlowDraft(withRecall, { ...CTX, grants, memory: recalls })).toEqual([]);
        expect(diagnoseFlowDraft(withRecall, { ...CTX, grants })).toEqual([{ code: 'MEMORY_RECALL_TOOL_WITHOUT_RECALL' }]);
    });

    it('a step with no tool or no label says so', () => {
        const draft: FlowDraft = { nodes: [{ key: 'read-1', kind: 'read', label: ' ' }], edges: [] };
        expect(codes(draft).sort()).toEqual(['FLOW_LABEL_EMPTY', 'FLOW_STEP_NEEDS_TOOL']);
    });

    it('an empty draft is not a flow', () => {
        expect(codes({ nodes: [], edges: [] })).toEqual(['FLOW_EMPTY']);
    });
});

describe('the approver’s diff', () => {
    it('names every step added, removed and changed, and every connection', () => {
        const after: AgentFlow = {
            nodes: [
                { key: 'read-1', kind: 'read', label: 'Read the posture', tool: 'get_compliance_posture' },
                { key: 'read-2', kind: 'read', label: 'Read risks', tool: 'list_risks' },
            ],
            edges: [{ from: 'read-1', to: 'read-2' }],
        };
        const diff = diffFlows(FLOW, after);
        expect(diff.nodes).toEqual({ 'read-1': 'changed', 'read-2': 'added', 'synthesis-1': 'removed' });
        expect(diff.edgesAdded).toEqual(['read-1->read-2']);
        expect(diff.edgesRemoved).toEqual(['read-1->synthesis-1']);
        expect(diff.same).toBe(false);
    });

    it('the same flow is no change', () => {
        expect(diffFlows(FLOW, FLOW).same).toBe(true);
    });
});
