/**
 * THE `run_code` TOOL — agent code execution, Step 3
 * (`docs/agent-code-execution-design.md`, "The tool", "Data in", "Data out",
 * "Capacity and the gateway").
 *
 * An agent writes a Python program and runs it, in its run's own sandbox on
 * Inflect's OpenShell gateway, with no network, over results its own tools
 * already returned. The tool is ENGINE-NEUTRAL and goes through the funnel
 * like every tool: an invocation that carries this module's binding gets the
 * tool appended to its read surface (`allReadTools`), `offerToolSet` narrows
 * it, and every call is `runGuardedTool` → `runReadTool` → this arm. So the
 * arguments are egress-scanned before anything runs, and the RESULT (the
 * program's stdout and stderr, and the list of files) is scanned for
 * injection and secrets exactly as a read result is, before the model reads it.
 *
 * ═══ NOTHING REACHES IT YET ═══
 *
 * `CODE_EXECUTION_ACTIVE` (`./brake.ts`) is false, so the arm refuses every
 * call by name (`CODE_EXECUTION_OFF`) before it stages, claims, starts or
 * creates anything. Behind the brake the arm asks the code-execution switch
 * on every call (`codeExecutionDecisionFor`: the deployment's
 * `AGENT_CODE_EXECUTION` and the workspace owner's toggle) and refuses
 * `CODE_EXECUTION_OFF` when it is off.
 *
 * The tool is offered only where Step 4's keys all hold: it is loadable only
 * when the invocation's manifest lists it, which the Tool Runner does only for
 * a profile version naming it, on an engine whose `RUNS_CODE` entry is true,
 * while the switch is on; and the register must grant it, which `grantAgentTool`
 * does only while the switch is on.
 *
 * ═══ DATA IN (D-CX-6, owner decision 2026-12-19) ═══
 *
 * Only the program text and results THIS run's own tools returned, named by
 * reference and copied as the guard let them through. A reference names the
 * tool call by the id the model holds for it (`toolUseId`). It is honoured
 * only when:
 *
 *   - THIS run's offer kept the result (`aroundCall` below, which keeps only
 *     the text a guarded call RETURNED, so a call the guard flagged, or that
 *     failed, was never kept): otherwise `INPUT_NOT_THIS_RUN`. A result of
 *     another run, another tenant's, an earlier segment's (the keeper is in
 *     memory) and an id nobody issued all read the same, on purpose: naming
 *     which would tell a run something about a run it cannot see;
 *   - the run's LEDGER, read now under the run's tenant, holds that call as a
 *     DONE `TOOL_CALL` of the same tool at the step the engine named:
 *     otherwise `INPUT_NOT_A_TOOL_RESULT`;
 *   - the ledger's guard verdict for that step is CLEAN: otherwise
 *     `INPUT_FLAGGED_BY_GUARD`.
 *
 * Every reference is checked before anything is staged; one refusal refuses
 * the call and nothing is sent to the gateway. Each input is copied in as
 * `/work/in/<name>.json`, holding `{ "tool", "text" }`: the tool's name and the
 * exact text the model read. A file a person attaches to a run is a later
 * decision.
 *
 * ═══ ORDER OF A CALL ═══
 *
 *   brake → inputs → staging bounds → (first call of the segment: an earlier
 *   segment's sandbox removed → capacity claim → gateway start → create →
 *   lease → SANDBOX_CREATED) → lifetime → `code-runner run` → `code-runner
 *   collect` → artefacts stored, encrypted → the result.
 *
 * The claim is taken before the gateway is started and the sandbox created
 * (`CODE_SANDBOX_CAPACITY`, never queued), and an unreachable or unstartable
 * gateway is a refused call (`SANDBOX_UNREACHABLE`): there is no local arm.
 *
 * ═══ LIMITS ═══
 *
 * Per call 60 seconds (the protocol's `execution_timeout` AND Inflect's own
 * abort signal a few seconds behind it), never more than the sandbox's
 * remaining lifetime. Per run 15 minutes of sandbox lifetime: a call that
 * finds it spent is refused `CODE_SANDBOX_LIFETIME_EXCEEDED`, the sandbox is
 * deleted, and every later call of the segment is refused the same way.
 * stdout and stderr are each cut at 64 KiB by the transport (`truncated`);
 * the read-back keeps at most 10 files and 5 MiB and says what it left out.
 *
 * @module lib/agentic/code-execution/run-code-tool
 */
import { AsyncLocalStorage } from 'node:async_hooks';

import { z } from 'zod';

import type { RequestContext } from '@/app-layer/types';
import { storeCodeArtefacts, type StoredCodeArtefact } from '@/app-layer/integrations/code-execution-artefacts';
import {
    buildStagingTar,
    CODE_CALL_TIMEOUT_MS,
    CODE_INPUT_MAX_BYTES,
    CODE_INPUT_MAX_FILES,
    CODE_INPUT_NAME,
    CODE_PROGRAM_MAX_BYTES,
    CODE_READBACK_STDOUT_LIMIT_BYTES,
    CODE_RUNNER_COLLECT_ARGS,
    CODE_RUNNER_ENTRYPOINT,
    CODE_RUNNER_RUN_ARGS,
    CODE_STREAM_LIMIT_BYTES,
    CodeStagingRefusedError,
    parseReadBack,
    type ReadBackRefusal,
    type ReadBackTruncation,
} from '@/lib/agentic/openshell/code-staging';
import {
    SandboxExecIncompleteError,
    SandboxUnreachableError,
    type SandboxExecResult,
    type SandboxTransport,
} from '@/lib/agentic/openshell/transport';
import { gatewayIsReady, type StartResult } from '@/lib/sandbox-runtime/gateway-start';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { ForbiddenError } from '@/lib/errors/types';
import type { McpReadTool } from '@/lib/mcp/tools/types';

import type { CodeExecutionBinding, CodeExecutionCallScope } from './binding-types';
import { codeStepOutputOf, RUN_CODE_STEP_TOOL, type CodeStepOutput } from './code-step-view';
import { CODE_EXECUTION_ACTIVE } from './brake';
import { codeExecutionDecisionFor } from '../agent-switches-policy';
import { codeExecutionOffMessage } from './switch';
import { claimCodeSandboxSlot, releaseCodeSandboxSlot } from './capacity';
import {
    CodeSandboxRefusedError,
    openCodeSandboxSession,
    runLedgerForCodeSandbox,
    type CodeSandboxCloseOutcome,
    type CodeSandboxSession,
} from './session';

export const RUN_CODE_TOOL_NAME = RUN_CODE_STEP_TOOL;

/**
 * The run statuses a segment ends in that a person continues (or, on Managed
 * Agents, that another execution continues in the same session): the code
 * sandbox closes as parked. Every engine that runs code reads this one set.
 */
export const CODE_SANDBOX_PARKED_STATUSES: ReadonlySet<string> = new Set(['AWAITING_APPROVAL', 'PAUSED']);

/** A run's sandbox lives at most this long from its create (design: "per run a 15-minute sandbox lifetime"). */
export const CODE_SANDBOX_LIFETIME_MS = 15 * 60 * 1000;
/**
 * How long after the gateway's own `execution_timeout` Inflect's abort fires.
 * The gateway is asked to stop the program first; the signal is the bound that
 * holds when it does not answer.
 */
export const CODE_CALL_ABORT_GRACE_MS = 5_000;
/** How many guarded results one segment keeps for a later `run_code` to name. Oldest dropped first. */
export const CODE_KEPT_RESULTS_MAX = 200;

/** Every reason the tool refuses a call. Closed, so a caller and a test can name it. */
export type RunCodeRefusal =
    | 'CODE_EXECUTION_OFF'
    | 'INPUT_NOT_THIS_RUN'
    | 'INPUT_NOT_A_TOOL_RESULT'
    | 'INPUT_FLAGGED_BY_GUARD'
    | 'INPUT_TOO_LARGE'
    | 'PROGRAM_TOO_LARGE'
    | 'PROGRAM_EMPTY'
    | 'TOO_MANY_INPUTS'
    | 'INPUT_NAME_INVALID'
    | 'INPUT_NAME_DUPLICATED'
    | 'STAGING_TOO_LARGE'
    | 'CODE_SANDBOX_CAPACITY'
    | 'SANDBOX_UNREACHABLE'
    | 'SANDBOX_CREATE_FAILED'
    | 'PREVIOUS_SANDBOX_NOT_DELETED'
    | 'SANDBOX_LEASE_NOT_OPENED'
    | 'RUN_NOT_HELD'
    | 'SANDBOX_SESSION_CLOSED'
    | 'CODE_SANDBOX_LIFETIME_EXCEEDED'
    | 'CODE_CALL_TIMED_OUT'
    | 'CODE_EXEC_INCOMPLETE';

/** A refused `run_code` call. The message starts with the reason, which the model and the ledger read. */
export class RunCodeRefusedError extends ForbiddenError {
    constructor(
        readonly reason: RunCodeRefusal,
        detail: string,
    ) {
        super(`${reason}: ${detail}`, { reason });
        this.name = 'RunCodeRefusedError';
    }
}

const refuse = (reason: RunCodeRefusal, detail: string): never => {
    throw new RunCodeRefusedError(reason, detail);
};

// ─── the tool's input ───────────────────────────────────────────────────────

const inputRefSchema = z
    .object({
        name: z.string().regex(CODE_INPUT_NAME),
        toolUseId: z.string().min(1).max(200),
    })
    .strict();

export const runCodeArgsSchema = z
    .object({
        language: z.literal('python'),
        code: z.string().min(1).max(CODE_PROGRAM_MAX_BYTES),
        inputs: z.array(inputRefSchema).max(CODE_INPUT_MAX_FILES).optional(),
    })
    .strict();

export type RunCodeArgs = z.infer<typeof runCodeArgsSchema>;

const RUN_CODE_INPUT_SCHEMA: Record<string, unknown> = {
    type: 'object',
    additionalProperties: false,
    required: ['language', 'code'],
    properties: {
        language: { type: 'string', enum: ['python'], description: 'The only language: Python 3.12.' },
        code: {
            type: 'string',
            description:
                'The program. It runs in /work, which persists across this run\'s calls. ' +
                'Print what you want back; write files to /work/out to keep them.',
        },
        inputs: {
            type: 'array',
            maxItems: CODE_INPUT_MAX_FILES,
            description:
                'Earlier tool results of THIS run to copy in, each as /work/in/<name>.json holding ' +
                '{"tool": ..., "text": ...}, "text" being exactly the result you read.',
            items: {
                type: 'object',
                additionalProperties: false,
                required: ['name', 'toolUseId'],
                properties: {
                    name: { type: 'string', pattern: CODE_INPUT_NAME.source },
                    toolUseId: { type: 'string', description: 'The id of the earlier tool call whose result to copy in.' },
                },
            },
        },
    },
};

const RUN_CODE_DESCRIPTION =
    'Run a Python 3.12 program in this run\'s own sandbox, with pandas, NumPy, SciPy, Matplotlib and openpyxl ' +
    'and NO network. Use it to compute exactly over results your tools already returned (name them in ' +
    '`inputs`), not to fetch anything. Returns the exit code, stdout and stderr (each at most 64 KiB) and the ' +
    'files left in /work/out (at most 10 files, 5 MiB). One call runs at most 60 seconds; the sandbox lives ' +
    'at most 15 minutes.';

/**
 * The tool as an engine declares it to a model ahead of the run: Managed
 * Agents provisions its agent with the tools a profile version names
 * (agent code execution, Step 7), so `run_code` must be expressible there
 * exactly as the Tool Runner offers it. The same three values the tool below
 * carries, so the two cannot drift.
 */
export const RUN_CODE_TOOL_DEFINITION: { readonly name: string; readonly description: string; readonly inputSchema: Record<string, unknown> } = {
    name: RUN_CODE_TOOL_NAME,
    description: RUN_CODE_DESCRIPTION,
    inputSchema: RUN_CODE_INPUT_SCHEMA,
};

// ─── the result ─────────────────────────────────────────────────────────────

export interface RunCodeResult {
    readonly exitCode: number | null;
    readonly signal: string | null;
    readonly stdout: string;
    readonly stdoutTruncated: boolean;
    readonly stderr: string;
    readonly stderrTruncated: boolean;
    /** Exit 125 with the runner's refusal line: the program never ran. */
    readonly runnerRefused: boolean;
    readonly files: ReadonlyArray<Pick<StoredCodeArtefact, 'artefactId' | 'name' | 'size' | 'sha256'>>;
    readonly filesTruncated: boolean;
    readonly filesTruncation: readonly ReadBackTruncation[];
    readonly filesRefused: ReadonlyArray<{ readonly reason: ReadBackRefusal }>;
    readonly sandboxLifetimeRemainingMs: number;
}

const RUNNER_REFUSED_EXIT = 125;
const RUNNER_REFUSED_LINE = '[code-runner] REFUSED:';

// ─── the kept results (D-CX-6) ──────────────────────────────────────────────

interface KeptResult {
    readonly stepSeq: number | undefined;
    readonly toolName: string;
    /** The guarded text, or null when it was larger than one input may be. */
    readonly text: string | null;
    readonly bytes: number;
}

/** What the arm needs from outside, so a test can supply a fake gateway and a fake start. */
export interface CodeExecutionRunDeps {
    readonly ctx: RequestContext;
    readonly runId: string;
    /** The engine's next ledger seq, for the sandbox's lifecycle steps. */
    readonly nextSeq: () => number;
    /** Built from `codeSandboxTransportSpec()`; `codeSandboxTransportFromEnv` in production. */
    readonly transport: () => Promise<SandboxTransport>;
    /** Starts a stopped gateway and waits for it; `startCodeGatewayFromEnv` in production. */
    readonly startGateway: () => Promise<StartResult | null>;
    readonly now?: () => number;
}

/** One run segment's code execution: the binding its invocation carries, and the close its settle calls. */
export interface CodeExecutionRun {
    readonly binding: CodeExecutionBinding;
    /**
     * Close the run's sandbox when the run settles or parks. A no-op when the
     * segment made no sandbox: nothing is read or written. Never throws.
     */
    close(reason: 'RUN_SETTLED' | 'RUN_PARKED'): Promise<CodeSandboxCloseOutcome>;
}

/**
 * Open one run segment's code execution. Creates nothing and reads nothing
 * until a `run_code` call is admitted past the brake and its inputs.
 */
export function openCodeExecutionRun(deps: CodeExecutionRunDeps): CodeExecutionRun {
    const { ctx, runId } = deps;
    const now = deps.now ?? Date.now;
    const kept = new Map<string, KeptResult>();
    // Step 5: a call's result, held until the guard lets it through (then
    // `released`, which the engine reads once into the step's output) or the
    // call throws (then dropped). Only what the model was shown is recorded.
    const produced = new Map<string, RunCodeResult>();
    const released = new Map<string, CodeStepOutput>();
    const scope = new AsyncLocalStorage<CodeExecutionCallScope>();
    let session: CodeSandboxSession | null = null;
    let lifetimeSpent = false;

    const sessionFor = async (): Promise<CodeSandboxSession> => {
        if (session) return session;
        const transport = await deps.transport();
        session = openCodeSandboxSession({
            ctx,
            runId,
            transport,
            ledger: runLedgerForCodeSandbox(ctx, runId, deps.nextSeq),
            beforeCreate: async () => {
                const claim = await claimCodeSandboxSlot(ctx, runId);
                if (!claim.ok) {
                    if (claim.reason === 'RUN_NOT_HELD') {
                        throw new CodeSandboxRefusedError('RUN_NOT_HELD', `this worker does not hold run ${runId}`);
                    }
                    throw new CodeSandboxRefusedError(
                        'CODE_SANDBOX_CAPACITY',
                        claim.bound === 'WORKSPACE'
                            ? 'this workspace already has a code sandbox running; try again when its run ends'
                            : 'the deployment\'s code sandboxes are all in use; try again later',
                    );
                }
                let start: StartResult | null;
                try {
                    start = await deps.startGateway();
                } catch (e) {
                    await releaseCodeSandboxSlot(ctx, runId);
                    throw new CodeSandboxRefusedError(
                        'SANDBOX_UNREACHABLE',
                        `the gateway could not be started (${e instanceof Error ? e.message : String(e)})`,
                    );
                }
                // `null` means this deploy names no gateway instance to start
                // (a local gateway, or none): the create below then decides.
                if (start !== null && !gatewayIsReady(start.outcome)) {
                    await releaseCodeSandboxSlot(ctx, runId);
                    throw new CodeSandboxRefusedError(
                        'SANDBOX_UNREACHABLE',
                        `the gateway did not become ready: ${start.outcome}` +
                            (start.status !== undefined ? ` (HTTP ${start.status})` : '') +
                            ` after ${start.waitedMs}ms`,
                    );
                }
            },
            afterCreateFailed: () => releaseCodeSandboxSlot(ctx, runId),
            now,
        });
        return session;
    };

    /** D-CX-6: resolve every reference, or refuse the whole call before anything is staged. */
    const resolveInputs = async (refs: RunCodeArgs['inputs']) => {
        const list = refs ?? [];
        const found = list.map((ref) => {
            const k = kept.get(ref.toolUseId);
            if (!k) {
                return refuse(
                    'INPUT_NOT_THIS_RUN',
                    `input ${ref.name} names a tool call this run did not make, or whose result it did not keep`,
                );
            }
            if (k.text === null) {
                return refuse(
                    'INPUT_TOO_LARGE',
                    `input ${ref.name} is ${k.bytes} bytes; the most one input may be is ${CODE_INPUT_MAX_BYTES}`,
                );
            }
            if (k.stepSeq === undefined) {
                return refuse('INPUT_NOT_A_TOOL_RESULT', `input ${ref.name}: the engine named no ledger step for that call`);
            }
            return { ref, kept: k, stepSeq: k.stepSeq, text: k.text };
        });
        if (found.length === 0) return [];
        const steps = await runInTenantContext(ctx, (db) =>
            db.workflowStep.findMany({
                where: { tenantId: ctx.tenantId, runId, seq: { in: found.map((f) => f.stepSeq) } },
                select: { seq: true, kind: true, status: true, toolCalled: true, guardVerdict: true },
                take: CODE_INPUT_MAX_FILES,
            }),
        );
        for (const f of found) {
            const step = steps.find((s) => s.seq === f.stepSeq);
            if (!step || step.kind !== 'TOOL_CALL' || step.status !== 'DONE' || step.toolCalled !== f.kept.toolName) {
                refuse('INPUT_NOT_A_TOOL_RESULT', `input ${f.ref.name}: the run's ledger holds no completed ${f.kept.toolName} call at that step`);
            }
            if (step?.guardVerdict !== 'CLEAN') {
                refuse('INPUT_FLAGGED_BY_GUARD', `input ${f.ref.name}: the guard did not pass that result clean`);
            }
        }
        return found.map((f) => ({
            name: f.ref.name,
            content: Buffer.from(JSON.stringify({ tool: f.kept.toolName, text: f.text }), 'utf8'),
        }));
    };

    /** One exec with the call's two deadlines: the gateway's own, and Inflect's signal behind it. */
    const execBounded = async (
        s: CodeSandboxSession,
        input: { args: readonly string[]; stdin?: Uint8Array; outputLimitBytes: number; timeoutMs: number },
    ): Promise<SandboxExecResult> => {
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), input.timeoutMs + CODE_CALL_ABORT_GRACE_MS);
        try {
            return await s.exec({
                file: CODE_RUNNER_ENTRYPOINT,
                args: input.args,
                ...(input.stdin ? { stdin: input.stdin } : {}),
                executionTimeoutMs: input.timeoutMs,
                outputLimitBytes: input.outputLimitBytes,
                signal: abort.signal,
            });
        } catch (e) {
            if (e instanceof CodeSandboxRefusedError) return refuse(e.reason, e.message);
            if (abort.signal.aborted) return refuse('CODE_CALL_TIMED_OUT', `the call ran past ${input.timeoutMs}ms`);
            if (e instanceof SandboxUnreachableError) return refuse('SANDBOX_UNREACHABLE', e.message);
            if (e instanceof SandboxExecIncompleteError) return refuse('CODE_EXEC_INCOMPLETE', e.message);
            throw e;
        } finally {
            clearTimeout(timer);
        }
    };

    const remainingLifetime = (s: CodeSandboxSession): number =>
        s.current === null ? CODE_SANDBOX_LIFETIME_MS : CODE_SANDBOX_LIFETIME_MS - (now() - s.current.createdAtMs);

    const runCode = async (args: RunCodeArgs): Promise<RunCodeResult> => {
        // 1. THE BRAKE, before anything is read, staged, claimed or started.
        if (!CODE_EXECUTION_ACTIVE) {
            refuse('CODE_EXECUTION_OFF', 'agent code execution is not turned on in this deployment');
        }
        // 1b. THE SWITCH (Step 4, keys 1 and 2), read on every call, so an
        //     owner turning it off stops the next call of a run already moving.
        const decision = await codeExecutionDecisionFor({ tenantId: ctx.tenantId });
        if (!decision.on) refuse('CODE_EXECUTION_OFF', codeExecutionOffMessage(decision.basis));
        if (lifetimeSpent) {
            refuse('CODE_SANDBOX_LIFETIME_EXCEEDED', `this run's sandbox reached its ${CODE_SANDBOX_LIFETIME_MS / 60_000}-minute lifetime`);
        }
        const call = scope.getStore();

        // 2. THE INPUTS (D-CX-6), then 3. the staging bounds. Both before the
        //    gateway is asked anything.
        const inputs = await resolveInputs(args.inputs);
        let stdin: Buffer;
        try {
            stdin = buildStagingTar({ program: args.code, inputs });
        } catch (e) {
            if (e instanceof CodeStagingRefusedError) return refuse(e.reason, e.message);
            throw e;
        }

        // 4. THE PER-RUN LIFETIME, on a sandbox this segment already holds.
        const s = await sessionFor();
        if (s.current !== null && remainingLifetime(s) <= 0) {
            lifetimeSpent = true;
            await s.close('LIFETIME_EXCEEDED');
            await releaseCodeSandboxSlot(ctx, runId);
            refuse('CODE_SANDBOX_LIFETIME_EXCEEDED', `this run's sandbox reached its ${CODE_SANDBOX_LIFETIME_MS / 60_000}-minute lifetime and was deleted`);
        }
        const timeoutMs = Math.max(1, Math.min(CODE_CALL_TIMEOUT_MS, remainingLifetime(s)));

        // 5. RUN. The first exec of the segment creates the sandbox (capacity,
        //    gateway start, create, lease, SANDBOX_CREATED) inside the session.
        const ran = await execBounded(s, {
            args: CODE_RUNNER_RUN_ARGS,
            stdin,
            outputLimitBytes: CODE_STREAM_LIMIT_BYTES,
            timeoutMs,
        });
        const runnerRefused = ran.exitCode === RUNNER_REFUSED_EXIT && ran.stderr.startsWith(RUNNER_REFUSED_LINE);

        // 6. READ BACK `/work/out`, bounded, and store it encrypted.
        let files: RunCodeResult['files'] = [];
        let filesTruncated = false;
        let filesTruncation: readonly ReadBackTruncation[] = [];
        let filesRefused: RunCodeResult['filesRefused'] = [];
        if (!runnerRefused) {
            const collected = await execBounded(s, {
                args: CODE_RUNNER_COLLECT_ARGS,
                outputLimitBytes: CODE_READBACK_STDOUT_LIMIT_BYTES,
                timeoutMs: Math.max(1, Math.min(CODE_CALL_TIMEOUT_MS, remainingLifetime(s))),
            });
            const back = parseReadBack(collected.stdout, collected.stdoutTruncated);
            filesTruncated = back.truncated;
            filesTruncation = back.reasons;
            filesRefused = back.refused;
            if (back.files.length > 0) {
                const stored = await runInTenantContext(ctx, (db) =>
                    storeCodeArtefacts(db, {
                        tenantId: ctx.tenantId,
                        runId,
                        stepSeq: call?.stepSeq ?? null,
                        files: back.files,
                    }),
                );
                files = stored.map(({ artefactId, name, size, sha256 }) => ({ artefactId, name, size, sha256 }));
            }
        }

        const result: RunCodeResult = {
            exitCode: ran.exitCode,
            signal: ran.signal,
            stdout: ran.stdout,
            stdoutTruncated: ran.stdoutTruncated,
            stderr: ran.stderr,
            stderrTruncated: ran.stderrTruncated,
            runnerRefused,
            files,
            filesTruncated,
            filesTruncation,
            filesRefused,
            sandboxLifetimeRemainingMs: Math.max(0, remainingLifetime(s)),
        };
        if (call) produced.set(call.toolCallId, result);
        return result;
    };

    const tool: McpReadTool<RunCodeArgs> = {
        name: RUN_CODE_TOOL_NAME,
        description: RUN_CODE_DESCRIPTION,
        inputSchema: RUN_CODE_INPUT_SCHEMA,
        argsSchema: runCodeArgsSchema,
        // The capability gate's own scope and nothing wider: the tool reads
        // nothing of the tenant but what this run's tools already returned.
        // Who may use it at all is Step 4's four keys.
        resourceScope: { resource: 'mcp', action: 'read' },
        authorize: {
            basis: 'effective',
            mirrors:
                'none: no human route runs model-written code; the tool reads only results this run already holds, ' +
                'and Step 4 adds the deployment, workspace, register and profile keys',
        },
        run: (_ctx, args) => runCode(args),
    };

    const binding: CodeExecutionBinding = {
        tool: tool as McpReadTool<unknown>,
        aroundCall: async (callScope, call) => {
            let text: string;
            try {
                text = await scope.run(callScope, call);
            } catch (e) {
                // Refused, or flagged by the guard: nothing of it is recorded.
                produced.delete(callScope.toolCallId);
                throw e;
            }
            const result = produced.get(callScope.toolCallId);
            produced.delete(callScope.toolCallId);
            if (result) {
                released.set(callScope.toolCallId, codeStepOutputOf(result));
                while (released.size > CODE_KEPT_RESULTS_MAX) {
                    const oldest = released.keys().next().value;
                    if (oldest === undefined) break;
                    released.delete(oldest);
                }
            }
            const bytes = Buffer.byteLength(text, 'utf8');
            kept.delete(callScope.toolCallId);
            kept.set(callScope.toolCallId, {
                stepSeq: callScope.stepSeq,
                toolName: callScope.toolName,
                text: bytes > CODE_INPUT_MAX_BYTES ? null : text,
                bytes,
            });
            while (kept.size > CODE_KEPT_RESULTS_MAX) {
                const oldest = kept.keys().next().value;
                if (oldest === undefined) break;
                kept.delete(oldest);
            }
            return text;
        },
        takeReleasedResult: (toolCallId) => {
            const out = released.get(toolCallId);
            released.delete(toolCallId);
            return out;
        },
    };

    return {
        binding,
        close: async (reason) => {
            if (session === null) return { deleted: 0, failed: 0 };
            const held = session.current !== null;
            // `close()` never throws: a sandbox it could not remove keeps its
            // lease, which the reconciliation finds, and its step says so.
            const outcome = await session.close(reason);
            if (held) await releaseCodeSandboxSlot(ctx, runId);
            return outcome;
        },
    };
}
