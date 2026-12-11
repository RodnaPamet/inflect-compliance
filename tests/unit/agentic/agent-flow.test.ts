/**
 * THE AGENT FLOW AS DATA (Phase 1 of `docs/ai-architecture/langflow.md`).
 *
 * `src/lib/agentic/agent-flow.ts` is pure, so each graph rule is proved here
 * against the checker itself; the writer, the hash and the database are proved
 * in `tests/integration/agent-profile-flow.test.ts`.
 */
import {
    checkAgentFlow,
    checkFlowSubagentMatch,
    compileFlow,
    FLOW_CHECKPOINT_TOOL_NAME,
    flowSegments,
    renderFlowStep,
    FLOW_SUBAGENT_NAME_PATTERN,
    describeFlowForReview,
    flowToolNames,
    flowToolsAgree,
    FLOW_MAX_NODES,
    parseStoredAgentFlow,
    serializeAgentFlow,
    topologicalOrder,
    type AgentFlow,
} from '@/lib/agentic/agent-flow';
import { runMessage } from '@/lib/agentic/flue/run-message';
import { flowStepKindsNotRun, SUBAGENT_NAME_PATTERN } from '@/lib/agentic/agent-profile';
import {
    OPERATOR_FLOW_INTRO,
    OPERATOR_INSTRUCTIONS_CLOSE,
    OPERATOR_INSTRUCTIONS_INTRO,
    OPERATOR_INSTRUCTIONS_OPEN,
    operatorInstructionsLines,
} from '@/lib/agentic/operator-instructions';
import { AgentProfileVersionSchema } from '@/app-layer/schemas/agent-profile.schemas';
import type { WorkflowDefinition, ProfileRunSpec } from '@/lib/agentic/workflow-types';
import { assertEngineRunsProfiles } from '@/app-layer/usecases/agent-profile-runs';

const READ = (key: string, tool = 'list_risks') => ({ key, kind: 'read' as const, label: `read ${key}`, tool });
const PROPOSE = (key: string, tool = 'propose_risks') => ({ key, kind: 'propose' as const, label: `propose ${key}`, tool });
const SYNTH = (key: string) => ({ key, kind: 'synthesis' as const, label: `answer ${key}` });
const CHECK = (key: string) => ({ key, kind: 'checkpoint' as const, label: `a person approves ${key}` });
const SUBAGENT = (key: string, subagent = 'rater') => ({ key, kind: 'subagent' as const, label: `delegate ${key}`, subagent });
/** A step stored before Phase 5.6, naming another profile. */
const RETIRED = (key: string, profileRef = 'prof-rater') => ({ key, kind: 'subagent' as const, label: `delegate ${key}`, profileRef });

function ok(raw: unknown): AgentFlow {
    const r = checkAgentFlow(raw);
    if (!r.ok) throw new Error(`expected a valid flow, got ${r.reason}`);
    return r.flow;
}
function reason(raw: unknown): string {
    const r = checkAgentFlow(raw);
    return r.ok ? 'OK' : r.reason;
}

describe('a flow is a bounded acyclic graph', () => {
    it('a cycle is refused', () => {
        const nodes = [READ('a'), READ('b'), SYNTH('c')];
        expect(reason({ nodes, edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }] })).toBe('OK');
        expect(reason({ nodes, edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'a' }] })).toBe('FLOW_CYCLE');
        expect(topologicalOrder({ nodes, edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }] })).toBeNull();
    });

    it('a step cannot follow itself, and a connection names steps the flow has', () => {
        expect(reason({ nodes: [READ('a')], edges: [{ from: 'a', to: 'a' }] })).toBe('FLOW_SELF_EDGE');
        expect(reason({ nodes: [READ('a')], edges: [{ from: 'a', to: 'ghost' }] })).toBe('FLOW_UNKNOWN_EDGE_END');
        expect(reason({ nodes: [READ('a'), READ('a')], edges: [] })).toBe('FLOW_DUPLICATE_KEY');
        expect(reason({ nodes: [READ('a'), SYNTH('b')], edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'b' }] })).toBe(
            'FLOW_DUPLICATE_EDGE',
        );
    });

    it('a flow has at most as many steps as a run may take', () => {
        const at = Array.from({ length: FLOW_MAX_NODES }, (_, i) => READ(`n${i}`));
        expect(reason({ nodes: at, edges: [] })).toBe('OK');
        expect(reason({ nodes: [...at, READ('one-more')], edges: [] })).toBe('FLOW_TOO_MANY_NODES');
    });

    it('a checkpoint is a step a flow may draw, beside its enforcement (5.1, D-L2-2)', () => {
        expect(reason({ nodes: [READ('a'), CHECK('gate')], edges: [{ from: 'a', to: 'gate' }] })).toBe('OK');
        // Nothing beyond its key, kind and label.
        expect(reason({ nodes: [READ('a'), { ...CHECK('gate'), tool: 'list_risks' }], edges: [] })).toBe('FLOW_INVALID');
    });

    it('anything the flow does not name is refused, never dropped', () => {
        expect(reason({ nodes: [{ ...READ('a'), scope: 'admin:*' }], edges: [] })).toBe('FLOW_INVALID');
        expect(reason({ nodes: [READ('a')], edges: [], grants: ['propose_risks'] })).toBe('FLOW_INVALID');
        expect(reason({ nodes: [{ key: 'a', kind: 'synthesis', label: 'x', tool: 'list_risks' }], edges: [] })).toBe('FLOW_INVALID');
    });

    it('a sub-agent step names exactly one target, by name (5.6)', () => {
        expect(reason({ nodes: [READ('a'), { key: 'b', kind: 'subagent', label: 'x' }], edges: [] })).toBe('FLOW_SUBAGENT_TARGET');
        expect(
            reason({ nodes: [READ('a'), { ...SUBAGENT('b'), profileRef: 'p' }], edges: [] }),
        ).toBe('FLOW_SUBAGENT_TARGET');
        // A sub-agent's name is a sub-agent's name: the pattern the version's own list holds.
        expect(reason({ nodes: [READ('a'), SUBAGENT('b', 'Risk-Rater')], edges: [] })).toBe('FLOW_INVALID');
        expect(reason({ nodes: [READ('a'), SUBAGENT('b')], edges: [] })).toBe('OK');
        // A stored pre-5.6 step still READS, so its version can be shown and refused by name.
        expect(reason({ nodes: [READ('a'), RETIRED('b')], edges: [] })).toBe('OK');
    });

    it("the flow's sub-agent name pattern is the version's", () => {
        expect(FLOW_SUBAGENT_NAME_PATTERN.source).toBe(SUBAGENT_NAME_PATTERN.source);
        expect(FLOW_SUBAGENT_NAME_PATTERN.flags).toBe(SUBAGENT_NAME_PATTERN.flags);
    });
});

describe('checkpoints split a flow into segments whose tools are held back (5.1)', () => {
    // a (list_risks) → g1 → b (list_controls) → g2 → c (propose_risks); x (get_framework_status) reached by no checkpoint.
    const FLOW = {
        nodes: [READ('a'), CHECK('g1'), READ('b', 'list_controls'), CHECK('g2'), PROPOSE('c'), READ('x', 'get_framework_status')],
        edges: [
            { from: 'a', to: 'g1' },
            { from: 'g1', to: 'b' },
            { from: 'b', to: 'g2' },
            { from: 'g2', to: 'c' },
        ],
    };

    it('each segment offers the tools of the steps no unapproved checkpoint reaches, cumulative', () => {
        const segments = flowSegments(ok(FLOW));
        expect(segments).toEqual({
            ok: true,
            checkpoints: ['g1', 'g2'],
            segmentTools: [
                ['get_framework_status', 'list_risks'],
                ['get_framework_status', 'list_controls', 'list_risks'],
                ['get_framework_status', 'list_controls', 'list_risks', 'propose_risks'],
            ],
        });
        const compiled = compileFlow(ok(FLOW));
        expect(compiled.checkpoints).toEqual(['g1', 'g2']);
        expect(compiled.segmentTools).toEqual(segments.ok ? segments.segmentTools : []);
        // The version's tools are every segment's: the last segment holds them all.
        expect(compiled.segmentTools.at(-1)).toEqual(flowToolNames(ok(FLOW)));
    });

    it('a flow with no checkpoint is one segment holding every tool', () => {
        const compiled = compileFlow(ok({ nodes: [READ('a'), PROPOSE('b')], edges: [] }));
        expect(compiled.checkpoints).toEqual([]);
        expect(compiled.segmentTools).toEqual([['list_risks', 'propose_risks']]);
    });

    it('checkpoints that are not one chain are refused, naming the pair', () => {
        const parallel = {
            nodes: [READ('a'), CHECK('g1'), CHECK('g2'), READ('b', 'list_controls')],
            edges: [
                { from: 'a', to: 'g1' },
                { from: 'a', to: 'g2' },
                { from: 'g1', to: 'b' },
            ],
        };
        const r = checkAgentFlow(parallel);
        expect(r.ok ? 'OK' : [r.reason, r.detail]).toEqual(['FLOW_CHECKPOINTS_UNORDERED', ['g1', 'g2']]);
    });

    it('a checkpoint before any tool is refused: the run would have nothing to do before it stops', () => {
        expect(reason({ nodes: [CHECK('g'), READ('a')], edges: [{ from: 'g', to: 'a' }] })).toBe('FLOW_CHECKPOINT_BEFORE_ANY_TOOL');
    });

    it('the operator\'s block tells the model to call `checkpoint` there', () => {
        expect(renderFlowStep({ kind: 'CHECKPOINT', label: 'A person confirms' }, 2)).toBe(
            `2. [CHECKPOINT] A person confirms (call ${FLOW_CHECKPOINT_TOOL_NAME} and wait for a person; the later steps' tools are offered once they approve)`,
        );
    });

    it('the Tool Runner performs a checkpoint, and no other engine does', () => {
        const compiled = compileFlow(ok(FLOW));
        expect(flowStepKindsNotRun('tool-runner', compiled)).toEqual([]);
        for (const driver of ['managed-agents', 'flue', 'static'] as const) {
            expect(flowStepKindsNotRun(driver, compiled)).toContain('CHECKPOINT');
        }
    });
});

describe('the exact match between a flow and the version\'s sub-agents (5.6)', () => {
    const flow = (...nodes: unknown[]) => ok({ nodes: [READ('a'), ...nodes], edges: [] });
    const reasonOf = (f: AgentFlow, names: string[]) => {
        const m = checkFlowSubagentMatch(f, names);
        return m.ok ? 'OK' : `${m.reason}:${m.detail.join(',')}`;
    };

    it('every sub-agent named by a step and every step naming one passes; a step may name one twice', () => {
        expect(reasonOf(flow(SUBAGENT('b', 'rater'), SUBAGENT('c', 'scorer')), ['rater', 'scorer'])).toBe('OK');
        expect(reasonOf(flow(SUBAGENT('b', 'rater'), SUBAGENT('c', 'rater')), ['rater'])).toBe('OK');
        expect(reasonOf(flow(), [])).toBe('OK');
    });

    it('a step naming a sub-agent the version does not define is refused, naming the step', () => {
        expect(reasonOf(flow(SUBAGENT('b', 'rater')), [])).toBe('FLOW_SUBAGENT_UNKNOWN:b');
        expect(reasonOf(flow(SUBAGENT('b', 'rater')), ['scorer'])).toBe('FLOW_SUBAGENT_UNKNOWN:b');
    });

    it('a sub-agent no step names is refused, naming the sub-agent', () => {
        expect(reasonOf(flow(SUBAGENT('b', 'rater')), ['rater', 'scorer'])).toBe('SUBAGENT_NOT_IN_FLOW:scorer');
        expect(reasonOf(flow(), ['rater'])).toBe('SUBAGENT_NOT_IN_FLOW:rater');
    });

    it('a step naming another profile matches nothing, and is named first', () => {
        expect(reasonOf(flow(RETIRED('b')), [])).toBe('FLOW_SUBAGENT_PROFILE_RETIRED:b');
        expect(reasonOf(flow(RETIRED('b'), SUBAGENT('c', 'rater')), ['rater'])).toBe('FLOW_SUBAGENT_PROFILE_RETIRED:b');
    });
});

describe('tools only narrow, and are one list', () => {
    it("a step's tool is of the step's kind", () => {
        expect(reason({ nodes: [READ('a', 'propose_risks')], edges: [] })).toBe('FLOW_TOOL_KIND_MISMATCH');
        expect(reason({ nodes: [READ('a'), PROPOSE('b', 'list_controls')], edges: [] })).toBe('FLOW_TOOL_KIND_MISMATCH');
        // An unknown name is never waved through as a read.
        expect(reason({ nodes: [READ('a', 'not_a_tool')], edges: [] })).toBe('FLOW_TOOL_KIND_MISMATCH');
    });

    it('a flow that names no tool is refused', () => {
        expect(reason({ nodes: [SYNTH('a')], edges: [] })).toBe('FLOW_NAMES_NO_TOOL');
    });

    it("the version's tools are derived from the flow, deduplicated and sorted", () => {
        const flow = ok({ nodes: [READ('a', 'list_risks'), READ('b', 'list_controls'), READ('c', 'list_risks'), SYNTH('d')], edges: [] });
        expect(flowToolNames(flow)).toEqual(['list_controls', 'list_risks']);
        expect(flowToolsAgree(flow, ['list_risks', 'list_controls'])).toBe(true);
        expect(flowToolsAgree(flow, ['list_risks'])).toBe(false);
        expect(flowToolsAgree(flow, ['list_risks', 'list_controls', 'list_findings'])).toBe(false);
    });
});

describe('compileFlow', () => {
    it('a flow with no propose node runs read-only', () => {
        expect(compileFlow(ok({ nodes: [READ('a'), SYNTH('b')], edges: [{ from: 'a', to: 'b' }] })).readOnly).toBe(true);
        expect(compileFlow(ok({ nodes: [READ('a'), PROPOSE('b')], edges: [{ from: 'a', to: 'b' }] })).readOnly).toBe(false);
    });

    it('lists the steps in topological order, ties broken by declaration order', () => {
        const flow = ok({
            nodes: [SYNTH('answer'), READ('risks'), READ('controls', 'list_controls')],
            edges: [
                { from: 'risks', to: 'answer' },
                { from: 'controls', to: 'answer' },
            ],
        });
        expect(compileFlow(flow).stepsSpec).toEqual([
            { kind: 'READ', label: 'read risks', tool: 'list_risks' },
            { kind: 'READ', label: 'read controls', tool: 'list_controls' },
            { kind: 'SYNTHESIS', label: 'answer answer' },
        ]);
    });

    it('two requests describing the same flow store the same text', () => {
        const a = ok({ nodes: [READ('a'), SYNTH('b'), SYNTH('c')], edges: [{ from: 'a', to: 'c' }, { from: 'a', to: 'b' }] });
        const b = ok({ nodes: [{ label: 'read a', tool: 'list_risks', kind: 'read', key: 'a' }, SYNTH('b'), SYNTH('c')], edges: [{ to: 'b', from: 'a' }, { from: 'a', to: 'c' }] });
        expect(serializeAgentFlow(a)).toBe(serializeAgentFlow(b));
        expect(parseStoredAgentFlow(serializeAgentFlow(a))).toEqual(a);
    });

    it('a stored flow this build cannot read is null, never "no flow"', () => {
        expect(parseStoredAgentFlow('not json')).toBeNull();
        expect(parseStoredAgentFlow(JSON.stringify({ nodes: [READ('a'), READ('b')], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }] }))).toBeNull();
    });

    it('a flow rides in the operator\'s block, whole and in order; the run message stays the platform\'s own (5.2)', () => {
        const flow = compileFlow(ok({ nodes: [SYNTH('b'), READ('a')], edges: [{ from: 'a', to: 'b' }] }));
        const def = {
            description: 'Run an agent profile.',
            steps: [{ kind: 'SYNTHESIS', label: 'answer', synthesize: () => ({ text: '' }) }],
        } as Pick<WorkflowDefinition, 'description' | 'steps'>;
        const plain =
            'Run an agent profile.\n\nCover the following, in order. Use the tools you have been given; do not assume.\n1. [SYNTHESIS] answer';
        // The operator's labels never reach the run message, whose step list is
        // the platform's scaffolding: a flow version's message is a plain one's.
        expect(runMessage({ ...def, profile: { flow } as WorkflowDefinition['profile'] })).toBe(plain);
        expect(runMessage(def)).toBe(plain);
        // They ride inside the operator's fence, after the instructions.
        const block = operatorInstructionsLines({ instructions: 'Do the review.', flow }).join('\n');
        expect(block).toBe(
            [
                OPERATOR_INSTRUCTIONS_INTRO,
                OPERATOR_INSTRUCTIONS_OPEN,
                'Do the review.',
                '',
                OPERATOR_FLOW_INTRO,
                '1. [READ] read a (tool: list_risks)',
                '2. [SYNTHESIS] answer b',
                OPERATOR_INSTRUCTIONS_CLOSE,
            ].join('\n'),
        );
        // A version with no flow keeps its block exactly.
        expect(operatorInstructionsLines({ instructions: 'Do the review.' })).toEqual([
            OPERATOR_INSTRUCTIONS_INTRO,
            OPERATOR_INSTRUCTIONS_OPEN,
            'Do the review.',
            OPERATOR_INSTRUCTIONS_CLOSE,
        ]);
    });

    it("the Tool Runner performs read, propose, synthesis and sub-agent steps; a step naming another profile runs nowhere", () => {
        const readOnly = compileFlow(ok({ nodes: [READ('a'), SYNTH('b')], edges: [{ from: 'a', to: 'b' }] }));
        expect(flowStepKindsNotRun('tool-runner', readOnly)).toEqual([]);
        const withSub = { stepsSpec: [...readOnly.stepsSpec, { kind: 'SUBAGENT' as const, label: 'x', subagent: 'rater' }] };
        expect(flowStepKindsNotRun('tool-runner', withSub)).toEqual([]);
        expect(flowStepKindsNotRun('managed-agents', withSub)).toEqual(['READ', 'SYNTHESIS', 'SUBAGENT']);
        // A step naming another profile (pre-5.6) is run by no engine, whatever the table says.
        const retired = { stepsSpec: [...readOnly.stepsSpec, { kind: 'SUBAGENT' as const, label: 'x' }] };
        expect(flowStepKindsNotRun('tool-runner', retired)).toEqual(['SUBAGENT']);
        for (const driver of ['static', 'flue', 'managed-agents'] as const) {
            expect(flowStepKindsNotRun(driver, readOnly)).toEqual(['READ', 'SYNTHESIS']);
        }
    });
});

describe('the request body', () => {
    const base = {
        instructions: 'Summarise the open risks.',
        skillRefs: [],
        modelTier: 'balanced',
        effort: 'medium',
        maxTurns: 5,
        outputKind: 'ANSWER_ONLY',
        allowedTriggers: ['TEST_RUN'],
    };
    const flow = { nodes: [READ('a')], edges: [] };

    it('a version with a flow does not list its tools beside it: they are derived', () => {
        expect(AgentProfileVersionSchema.safeParse({ ...base, flow }).success).toBe(true);
        expect(AgentProfileVersionSchema.safeParse({ ...base, toolNames: ['list_risks'] }).success).toBe(true);
        const both = AgentProfileVersionSchema.safeParse({ ...base, flow, toolNames: ['list_risks'] });
        expect(both.success).toBe(false);
        expect(JSON.stringify(both.error?.issues)).toContain('FLOW_TOOLS_ARE_DERIVED');
        expect(AgentProfileVersionSchema.safeParse(base).success).toBe(false);
    });
});

describe('what the approver is shown is everything the hash covers', () => {
    const SUB = SUBAGENT;
    const base = ok({
        nodes: [READ('a'), SUB('b'), SYNTH('c')],
        edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }],
    });
    const text = describeFlowForReview(base);

    it('lists every step in run order with its key, tool and sub-agent, then every connection', () => {
        expect(text.split('\n')).toEqual([
            '1. [READ] read a (tool: list_risks) {a}',
            '2. [SUBAGENT] delegate b (sub-agent: rater) {b}',
            '3. [SYNTHESIS] answer c {c}',
            '',
            'a -> b',
            'b -> c',
        ]);
    });

    it('a change to any stored fact of the flow changes the text the reviewer reads', () => {
        const variants: AgentFlow[] = [
            ok({ nodes: [{ ...READ('a'), label: 'read a, and every owner email' }, SUB('b'), SYNTH('c')], edges: base.edges }),
            ok({ nodes: [READ('a', 'list_controls'), SUB('b'), SYNTH('c')], edges: base.edges }),
            ok({ nodes: [READ('a'), SUB('b', 'scorer'), SYNTH('c')], edges: base.edges }),
            ok({ nodes: [READ('a'), RETIRED('b'), SYNTH('c')], edges: base.edges }),
            ok({ nodes: [READ('a'), SUB('b'), SYNTH('c')], edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }] }),
            ok({ nodes: [READ('a'), SUB('b'), SYNTH('c')], edges: [{ from: 'b', to: 'c' }] }),
        ];
        for (const v of variants) {
            expect(serializeAgentFlow(v)).not.toBe(serializeAgentFlow(base));
            expect(describeFlowForReview(v)).not.toBe(text);
        }
    });

    it('a step stored before 5.6 shows the profile it named, so its reviewer sees why it is refused', () => {
        expect(describeFlowForReview(ok({ nodes: [READ('a'), RETIRED('b')], edges: [] })).split('\n')[1]).toBe(
            '2. [SUBAGENT] delegate b {b} (profile: prof-rater)',
        );
    });

    it('a flow with no connections says so rather than showing nothing', () => {
        expect(describeFlowForReview(ok({ nodes: [READ('a')], edges: [] })).split('\n').at(-1)).toBe('(no connections)');
    });
});

describe('admission: a drawn flow runs only on an engine that performs every step it draws', () => {
    const spec = (flow?: ProfileRunSpec['flow']): ProfileRunSpec =>
        ({ ...(flow ? { flow } : {}) }) as unknown as ProfileRunSpec;
    const reasonOfCall = (fn: () => void): string => {
        try {
            fn();
        } catch (err) {
            return String((err as { details?: { reason?: unknown } }).details?.reason);
        }
        return 'NO_REFUSAL';
    };

    it('a step naming another profile is never handed to an engine: every engine refuses the flow', () => {
        const compiled = compileFlow(ok({ nodes: [READ('a'), RETIRED('b')], edges: [] }));
        expect(reasonOfCall(() => assertEngineRunsProfiles('tool-runner', spec(compiled)))).toBe('PROFILE_FLOW_NOT_RUNNABLE');
        expect(reasonOfCall(() => assertEngineRunsProfiles('tool-runner', spec()))).toBe('NO_REFUSAL');
        expect(reasonOfCall(() => assertEngineRunsProfiles('static', spec(compiled)))).toBe('PROFILE_NEEDS_REASONING_ENGINE');
    });

    it('a flow of read, propose and synthesis steps runs on the Tool Runner, and on no other engine (5.2)', () => {
        const compiled = compileFlow(ok({ nodes: [READ('a'), PROPOSE('b'), SYNTH('c')], edges: [{ from: 'a', to: 'c' }] }));
        expect(reasonOfCall(() => assertEngineRunsProfiles('tool-runner', spec(compiled)))).toBe('NO_REFUSAL');
        // Managed Agents runs profiles but performs no flow step yet.
        expect(reasonOfCall(() => assertEngineRunsProfiles('managed-agents', spec(compiled)))).toBe('PROFILE_FLOW_NOT_RUNNABLE');
    });

    it("a step naming one of the version's own sub-agents runs on the Tool Runner (5.6)", () => {
        const compiled = compileFlow(ok({ nodes: [READ('a'), SUBAGENT('b')], edges: [{ from: 'a', to: 'b' }] }));
        expect(reasonOfCall(() => assertEngineRunsProfiles('tool-runner', spec(compiled)))).toBe('NO_REFUSAL');
        expect(reasonOfCall(() => assertEngineRunsProfiles('managed-agents', spec(compiled)))).toBe('PROFILE_FLOW_NOT_RUNNABLE');
    });

    it('the refusal names the step kinds the engine does not perform', () => {
        const compiled = compileFlow(ok({ nodes: [READ('a'), RETIRED('b')], edges: [] }));
        let details: unknown = null;
        try {
            assertEngineRunsProfiles('tool-runner', spec(compiled));
        } catch (err) {
            details = (err as { details?: unknown }).details;
        }
        expect(details).toMatchObject({ reason: 'PROFILE_FLOW_NOT_RUNNABLE', stepKinds: ['SUBAGENT'] });
    });
});
