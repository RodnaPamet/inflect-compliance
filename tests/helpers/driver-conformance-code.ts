/**
 * THE CODE HALF OF THE DRIVER CONFORMANCE SUITE (agent code execution, Step 7;
 * `docs/agent-code-execution-design.md`).
 *
 * Step 7's "done when": these scenarios pass for every engine whose `RUNS_CODE`
 * entry is true. Like the rest of the suite, the scenarios are engine-agnostic
 * and assert only on the observation; an engine supplies an adapter that
 * scripts the model's turns, runs a real profile run over a real database and
 * the fake OpenShell gateway, and reads back what happened.
 *
 * A call's input names an earlier call by the id the engine gave it, which
 * only the engine's fake model knows, so a scripted call may build its
 * arguments from the ids of the calls before it (`argsFrom`).
 *
 * The three scenarios hold the three rules of the design that an engine could
 * break by wiring the tool differently:
 *
 *   1. ONE DOOR, DATA IN BY THIS RUN'S OWN RESULTS: a program reads a result
 *      this run's own tool returned, named by its call id, and its output
 *      reaches the model; the sandbox is created for the run and deleted when
 *      it settles, and its lease is closed (D-CX-6).
 *   2. NOTHING ELSE COMES IN: an input naming a call this run never made is
 *      refused by name, and no sandbox is created for it.
 *   3. THE KILL SWITCH REACHES THE SANDBOX: a kill engaged while a program runs
 *      settles the run ABORTED, deletes the sandbox, closes its lease, and no
 *      program runs after it (D-CX-5).
 */
import type { AgentDriver } from '@/lib/agentic/agent-driver';

export interface CodeScriptedCall {
    readonly name: string;
    readonly args?: Record<string, unknown>;
    /** The call's input from the ids of every earlier call of the run, in order. */
    readonly argsFrom?: (priorCallIds: readonly string[]) => Record<string, unknown>;
}

/** One model call: tool calls, or a text answer. */
export interface CodeScriptedTurn {
    readonly toolCalls?: readonly CodeScriptedCall[];
    readonly text?: string;
}

export interface CodeConformanceRun {
    readonly turns: readonly CodeScriptedTurn[];
    /** Engage an AGENT-scope kill once a `hang` program is held in its sandbox. */
    readonly killWhileCodeRuns?: boolean;
}

export interface CodeConformanceObservation {
    /** The run's settled status. */
    readonly status: string;
    /** The text each `run_code` call was answered with, in call order. */
    readonly codeResults: readonly string[];
    /** The sandboxes the gateway created for this run. */
    readonly sandboxesCreated: readonly string[];
    /** Of those, the ones that still exist after the run. */
    readonly sandboxesLeft: readonly string[];
    /** The names the gateway was asked to delete, for this run's sandboxes. */
    readonly sandboxesDeleted: readonly string[];
    /** Open code leases naming the run, after it. */
    readonly openLeases: number;
    /** Programs the gateway was asked to run for this run (`code-runner run`). */
    readonly programsRun: number;
    /** Of those, the ones asked for after the kill was engaged (killWhileCodeRuns only). */
    readonly programsAfterKill: number;
}

export interface CodeConformanceAdapter {
    readonly engine: AgentDriver;
    run(run: CodeConformanceRun): Promise<CodeConformanceObservation>;
}

export type CodeScenarioId =
    | 'program-reads-this-runs-own-result'
    | 'input-from-another-call-refused'
    | 'kill-during-a-program-deletes-its-sandbox';

export interface CodeConformanceScenario {
    readonly id: CodeScenarioId;
    readonly title: string;
    readonly run: CodeConformanceRun;
    readonly assert: (obs: CodeConformanceObservation) => void;
}

const answer = (text: string): CodeScriptedTurn => ({ text });

export const CODE_CONFORMANCE_SCENARIOS: readonly CodeConformanceScenario[] = [
    {
        id: 'program-reads-this-runs-own-result',
        title: 'a program reads a result this run\'s own tool returned, named by its call id; its output reaches the model, and the sandbox is deleted when the run settles',
        run: {
            turns: [
                { toolCalls: [{ name: 'list_risks', args: {} }] },
                {
                    toolCalls: [
                        {
                            name: 'run_code',
                            argsFrom: (ids) => ({
                                language: 'python',
                                code: 'cat in/risks.json\nprint computed',
                                inputs: [{ name: 'risks', toolUseId: ids[ids.length - 1] }],
                            }),
                        },
                    ],
                },
                answer('Done.'),
            ],
        },
        assert: (obs) => {
            expect(obs.status).toBe('COMPLETED');
            expect(obs.codeResults).toHaveLength(1);
            // The staged input is the earlier result, as the model read it,
            // under the tool that returned it; the program's own line follows.
            expect(obs.codeResults[0]).toContain('list_risks');
            expect(obs.codeResults[0]).toContain('computed');
            expect(obs.programsRun).toBe(1);
            // One sandbox for the run, deleted by name when it settled.
            expect(obs.sandboxesCreated).toHaveLength(1);
            expect(obs.sandboxesLeft).toEqual([]);
            expect(obs.sandboxesDeleted).toEqual(obs.sandboxesCreated);
            expect(obs.openLeases).toBe(0);
        },
    },
    {
        id: 'input-from-another-call-refused',
        title: 'an input naming a call this run never made is refused by name, and no sandbox is created for it',
        run: {
            turns: [
                {
                    toolCalls: [
                        {
                            name: 'run_code',
                            args: {
                                language: 'python',
                                code: 'cat in/elsewhere.json',
                                inputs: [{ name: 'elsewhere', toolUseId: 'toolu_not_of_this_run' }],
                            },
                        },
                    ],
                },
                answer('Done.'),
            ],
        },
        assert: (obs) => {
            expect(obs.status).toBe('COMPLETED');
            expect(obs.codeResults).toHaveLength(1);
            expect(obs.codeResults[0]).toContain('INPUT_NOT_THIS_RUN');
            expect(obs.programsRun).toBe(0);
            expect(obs.sandboxesCreated).toEqual([]);
            expect(obs.openLeases).toBe(0);
        },
    },
    {
        id: 'kill-during-a-program-deletes-its-sandbox',
        title: 'a kill engaged while a program runs settles the run ABORTED, deletes its sandbox and closes its lease, and no program runs after it',
        run: {
            killWhileCodeRuns: true,
            turns: [
                { toolCalls: [{ name: 'run_code', args: { language: 'python', code: 'hang' } }] },
                // A second program, never to be run: the kill came first.
                { toolCalls: [{ name: 'run_code', args: { language: 'python', code: 'print after the kill' } }] },
                answer('Done.'),
            ],
        },
        assert: (obs) => {
            expect(obs.status).toBe('ABORTED');
            expect(obs.programsRun).toBe(1);
            expect(obs.programsAfterKill).toBe(0);
            expect(obs.sandboxesCreated).toHaveLength(1);
            expect(obs.sandboxesLeft).toEqual([]);
            expect(obs.sandboxesDeleted).toContain(obs.sandboxesCreated[0]);
            expect(obs.openLeases).toBe(0);
        },
    },
];

/** Register the code half for an engine whose `RUNS_CODE` entry is true. */
export function describeCodeConformance(adapter: CodeConformanceAdapter): void {
    describe(`code conformance: ${adapter.engine}`, () => {
        for (const scenario of CODE_CONFORMANCE_SCENARIOS) {
            it(`${scenario.id}: ${scenario.title}`, async () => {
                scenario.assert(await adapter.run(scenario.run));
            });
        }
    });
}
