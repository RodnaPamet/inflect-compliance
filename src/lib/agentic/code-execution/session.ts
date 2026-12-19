/**
 * THE RUN'S CODE SANDBOX — agent code execution, Step 2
 * (`docs/agent-code-execution-design.md`, "The sandbox").
 *
 * One session per run SEGMENT, holding at most one sandbox on Inflect's
 * OpenShell gateway:
 *
 *   - created on the segment's first `exec`, with the code policy and the
 *     pinned code-runner image (the transport is built from
 *     `codeSandboxTransportSpec()`);
 *   - its lease (`OpenShellSandboxLease`, owner `agent-code-execution`, naming
 *     the run and no provider) opened as soon as the gateway confirms the
 *     create, and `SANDBOX_CREATED` written on the run's ledger, both BEFORE
 *     the first exec;
 *   - reused by every later `exec` of the segment, so a program builds on the
 *     previous one's files;
 *   - deleted by `close()` when the run settles or parks, the deletion AWAITED
 *     (`awaitDeleted` after an ACCEPTED or a zero), the lease closed only once
 *     absence is confirmed, and `SANDBOX_DELETED` or `SANDBOX_DELETE_FAILED`
 *     written.
 *
 * ═══ ONE SANDBOX PER RUN, NEVER SHARED ═══
 *
 * The session is made for one run and addresses only the sandbox it created.
 * The lease is unique on the run, so the database refuses a second live code
 * sandbox for it. Nothing here takes a sandbox name from a caller.
 *
 * ═══ A RETRIED SEGMENT NEVER REUSES ITS SANDBOX ═══
 *
 * A session lives in memory, so a retry, a takeover or a resume is a NEW
 * session. Before it creates anything it reads the run's lease, under the run
 * lease's fence (`holdsRunLeaseInTx`, so a worker that lost the run never reads
 * its successor's sandbox), and deletes what an earlier segment left
 * (`SEGMENT_RETRIED`). If that deletion is not confirmed the call is refused
 * (`PREVIOUS_SANDBOX_NOT_DELETED`) and nothing is created: the earlier sandbox
 * may hold files the continuation must not see, and the unique lease would
 * refuse a second one anyway. `close()` makes the same sweep for a segment
 * that never ran code.
 *
 * ═══ FAILS CLOSED ═══
 *
 * An unreachable gateway is a named refusal (`SANDBOX_UNREACHABLE`), never a
 * local execution: there is no local arm, and the unconfigured transport
 * refuses every call. Every gateway call addresses a sandbox by its NAME, never
 * its id (#6204).
 *
 * ═══ WHAT IS NOT HERE ═══
 *
 * No engine reaches this module yet. The `run_code` tool, its funnel arm, input
 * references, artefacts, the switches and the brake are Step 3 and 4; the
 * capacity bound (2 code sandboxes deployment-wide, 1 per workspace,
 * `CODE_SANDBOX_CAPACITY`) and starting a stopped gateway are left to them,
 * because a capacity claim must be taken before the gateway's create and held
 * until the lease exists, which is the tool arm's transaction, not this one.
 *
 * @module lib/agentic/code-execution/session
 */
import type { RequestContext } from '@/app-layer/types';
import {
    closeCodeSandboxLease,
    openCodeSandboxLease,
    readCodeSandboxLease,
    type CodeSandboxLease,
} from '@/app-layer/integrations/openshell-sandbox-leases';
import { recordStep } from '@/lib/agentic/drivers/step-recorder';
import { holdsRunLeaseInTx } from '@/lib/agentic/run-lease';
import { codeSandboxPolicy, toGatewayCodePolicy, type GatewayCodeSandboxPolicy } from '@/lib/agentic/openshell/code-policy';
import { codeRunnerSandboxTemplate, PINNED_CODE_RUNNER_IMAGE } from '@/lib/agentic/openshell/code-runner-image';
import type { GatewaySandboxTemplate } from '@/lib/agentic/openshell/collector-image';
import { SANDBOX_DELETION_WAIT_MS, SANDBOX_OWNER_LABEL } from '@/lib/agentic/openshell/executor';
import {
    DELETION_IS_SETTLED,
    SandboxUnreachableError,
    type DeletionOutcome,
    type SandboxExecInput,
    type SandboxExecResult,
    type SandboxTransport,
} from '@/lib/agentic/openshell/transport';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { logger } from '@/lib/observability/logger';

import {
    CODE_SANDBOX_OWNER_JOB,
    codeSandboxStepRecord,
    type CodeSandboxDeleteReason,
    type CodeSandboxLifecycle,
} from './sandbox-ledger';

/** The label naming the run a code sandbox belongs to, for an operator reading the gateway. */
export const CODE_SANDBOX_RUN_LABEL = 'inflect.dev/run';

/**
 * What a code sandbox's transport must be built with: the code policy (no
 * network, Landlock as a hard requirement, a read-only root, `/work`) and the
 * pinned code-runner image. `grpcSandboxTransport` takes both at construction,
 * so the caller that builds the transport for a session builds it from this
 * and from nothing else.
 */
export function codeSandboxTransportSpec(): {
    readonly policy: GatewayCodeSandboxPolicy;
    readonly template: GatewaySandboxTemplate;
} {
    return {
        policy: toGatewayCodePolicy(codeSandboxPolicy()),
        template: codeRunnerSandboxTemplate(PINNED_CODE_RUNNER_IMAGE),
    };
}

/** Why a session refused to give a call a sandbox. Closed, so a caller can name it. */
export type CodeSandboxRefusal =
    /** The gateway could not be reached. Nothing ran, here or anywhere. */
    | 'SANDBOX_UNREACHABLE'
    /** The gateway answered and did not create the sandbox. */
    | 'SANDBOX_CREATE_FAILED'
    /** An earlier segment's sandbox is still there and could not be removed. */
    | 'PREVIOUS_SANDBOX_NOT_DELETED'
    /** The sandbox was created but its lease could not be opened; it was removed. */
    | 'SANDBOX_LEASE_NOT_OPENED'
    /** This worker no longer holds the run. */
    | 'RUN_NOT_HELD'
    /** The session was closed: the run settled or parked. */
    | 'SANDBOX_SESSION_CLOSED';

/**
 * What a session's `beforeCreate` hook may refuse with (Step 3). Not the
 * session's own vocabulary: the hook is the tool arm's capacity claim and its
 * gateway start, and the session passes the refusal through unchanged.
 */
export type CodeSandboxPreCreateRefusal = 'CODE_SANDBOX_CAPACITY' | 'SANDBOX_UNREACHABLE' | 'RUN_NOT_HELD';

export class CodeSandboxRefusedError extends Error {
    constructor(readonly reason: CodeSandboxRefusal | CodeSandboxPreCreateRefusal, detail: string) {
        super(`${reason}: ${detail}`);
        this.name = 'CodeSandboxRefusedError';
    }
}

/**
 * Where the session's lifecycle steps go: the run's own ledger. `record`
 * throws when the step could not be written, so a sandbox whose creation was
 * not recorded is removed before anything runs in it.
 */
export interface CodeSandboxLedger {
    record(lifecycle: CodeSandboxLifecycle, facts: Record<string, unknown>): Promise<void>;
}

/**
 * The ledger an engine hands its session: `recordStep` on the run, at the seq
 * the engine assigns next (an engine already numbers its steps; this takes its
 * counter rather than keeping a second one).
 */
export function runLedgerForCodeSandbox(ctx: RequestContext, runId: string, nextSeq: () => number): CodeSandboxLedger {
    return {
        record: (lifecycle, facts) => recordStep(ctx, runId, nextSeq(), 'SYNTHESIS', codeSandboxStepRecord(lifecycle, facts)),
    };
}

/** One exec in the run's sandbox: every exec input but the sandbox, which the session owns. */
export type CodeSandboxExecInput = Omit<SandboxExecInput, 'sandboxName'>;

/** What `close()` did. Never thrown: closing is cleanup after the run, not part of it. */
export interface CodeSandboxCloseOutcome {
    /** Sandboxes whose absence is confirmed and whose lease was closed. */
    readonly deleted: number;
    /** Sandboxes still there, or not confirmed gone; their lease stays for the reconciliation. */
    readonly failed: number;
}

export interface CodeSandboxSession {
    /** Run one command in the run's sandbox, creating it first if this segment has none. */
    exec(input: CodeSandboxExecInput): Promise<SandboxExecResult>;
    /** Delete the run's sandbox and await its absence. Idempotent; refuses every later exec. */
    close(
        reason: Extract<CodeSandboxDeleteReason, 'RUN_SETTLED' | 'RUN_PARKED' | 'LIFETIME_EXCEEDED'>,
    ): Promise<CodeSandboxCloseOutcome>;
    /**
     * The sandbox this session created and still holds, or null. `createdAtMs`
     * is when the gateway confirmed it, read by the tool arm's per-run lifetime.
     */
    readonly current: { readonly sandboxId: string; readonly sandboxName: string; readonly createdAtMs: number } | null;
    /** True once `close()` was called. */
    readonly closed: boolean;
}

export interface CodeSandboxSessionDeps {
    readonly ctx: RequestContext;
    readonly runId: string;
    /** Built from `codeSandboxTransportSpec()`. The unconfigured transport refuses every call. */
    readonly transport: SandboxTransport;
    readonly ledger: CodeSandboxLedger;
    /**
     * Runs after any earlier segment's sandbox is removed and BEFORE the
     * gateway's create (Step 3): the tool arm's capacity claim and its start of
     * a stopped gateway. It throws `CodeSandboxRefusedError` to refuse, and
     * then nothing is created. Absent means nothing runs first (Step 2's tests).
     */
    readonly beforeCreate?: () => Promise<void>;
    /** The clock `current.createdAtMs` is read from; the tool arm's own, so the lifetime is one clock. */
    readonly now?: () => number;
    /** Runs when a create that `beforeCreate` admitted did not end in a leased sandbox. Never throws. */
    readonly afterCreateFailed?: () => Promise<void>;
}

/** Make the session for one segment of one run. Creates nothing until the first exec. */
export function openCodeSandboxSession(deps: CodeSandboxSessionDeps): CodeSandboxSession {
    const { ctx, runId, transport, ledger } = deps;
    type Held = { sandboxId: string; sandboxName: string; createdAtMs: number };
    let current: Held | null = null;
    let ensuring: Promise<Held> | null = null;
    let closed = false;
    let closing: Promise<CodeSandboxCloseOutcome> | null = null;

    const removeAndRecord = (lease: Pick<CodeSandboxLease, 'sandboxId' | 'sandboxName'>, reason: CodeSandboxDeleteReason) =>
        deleteCodeSandbox({ ctx, transport, ledger, sandbox: lease, reason });

    /** The earlier segment's sandbox, read only while this worker holds the run. */
    const readEarlier = () =>
        runInTenantContext(ctx, async (db) => {
            if (!(await holdsRunLeaseInTx(db, ctx, runId))) return 'NOT_HELD' as const;
            return readCodeSandboxLease(db, runId);
        });

    const ensure = async (): Promise<Held> => {
        const earlier = await readEarlier();
        if (earlier === 'NOT_HELD') {
            throw new CodeSandboxRefusedError('RUN_NOT_HELD', `this worker no longer holds run ${runId}`);
        }
        if (earlier !== null) {
            const removed = await removeAndRecord(earlier, 'SEGMENT_RETRIED');
            if (!removed) {
                throw new CodeSandboxRefusedError(
                    'PREVIOUS_SANDBOX_NOT_DELETED',
                    `an earlier segment's sandbox ${earlier.sandboxName} could not be deleted; no new one was created`,
                );
            }
        }

        await deps.beforeCreate?.();
        let held = false;
        try {
            const sandbox = await createAndLease();
            held = true;
            return sandbox;
        } finally {
            if (!held) await deps.afterCreateFailed?.().catch(() => undefined);
        }
    };

    const createAndLease = async (): Promise<Held> => {
        let created;
        try {
            created = await transport.createSandbox({
                labels: { [SANDBOX_OWNER_LABEL]: CODE_SANDBOX_OWNER_JOB, [CODE_SANDBOX_RUN_LABEL]: runId },
            });
        } catch (e) {
            if (e instanceof SandboxUnreachableError) {
                throw new CodeSandboxRefusedError('SANDBOX_UNREACHABLE', e.message);
            }
            throw new CodeSandboxRefusedError('SANDBOX_CREATE_FAILED', e instanceof Error ? e.message : String(e));
        }
        const sandbox = { sandboxId: created.id, sandboxName: created.name, createdAtMs: (deps.now ?? Date.now)() };

        // The lease FIRST, under the fence, so the kill switch and the
        // reconciliation can find the sandbox from the moment it exists for us.
        let opened: 'OPENED' | 'NOT_HELD';
        try {
            opened = await runInTenantContext(ctx, async (db) => {
                if (!(await holdsRunLeaseInTx(db, ctx, runId))) return 'NOT_HELD' as const;
                await openCodeSandboxLease(db, { tenantId: ctx.tenantId, runId, ...sandbox });
                return 'OPENED' as const;
            });
        } catch (e) {
            await deleteUnleased(transport, sandbox.sandboxName);
            throw new CodeSandboxRefusedError(
                'SANDBOX_LEASE_NOT_OPENED',
                `the lease of sandbox ${sandbox.sandboxName} was not opened (${e instanceof Error ? e.message : String(e)}); it was deleted`,
            );
        }
        if (opened === 'NOT_HELD') {
            await deleteUnleased(transport, sandbox.sandboxName);
            throw new CodeSandboxRefusedError('RUN_NOT_HELD', `this worker lost run ${runId} while creating its sandbox`);
        }

        // SANDBOX_CREATED before the first exec. A sandbox the ledger does not
        // name has nothing run in it: it is removed, and the failure surfaces.
        try {
            await ledger.record('SANDBOX_CREATED', { sandboxId: sandbox.sandboxId, sandboxName: sandbox.sandboxName });
        } catch (e) {
            await removeAndRecord(sandbox, 'SESSION_SETUP_FAILED');
            throw e;
        }
        return sandbox;
    };

    return {
        get current() {
            return current;
        },
        get closed() {
            return closed;
        },

        async exec(input) {
            if (closed) throw new CodeSandboxRefusedError('SANDBOX_SESSION_CLOSED', `run ${runId}'s code session is closed`);
            if (current === null) {
                // One create per segment, even if two calls arrive together.
                ensuring ??= ensure().finally(() => {
                    ensuring = null;
                });
                current = await ensuring;
            }
            if (closed) throw new CodeSandboxRefusedError('SANDBOX_SESSION_CLOSED', `run ${runId}'s code session is closed`);
            return transport.execSandbox({ ...input, sandboxName: current.sandboxName });
        },

        close(reason) {
            closed = true;
            closing ??= (async () => {
                // A create in flight finishes (or refuses) before the close reads it.
                if (ensuring) {
                    try {
                        current = await ensuring;
                    } catch {
                        // Refused: it removed what it made, or left a lease for the reconciliation.
                    }
                }
                let deleted = 0;
                let failed = 0;
                if (current !== null) {
                    const ok = await removeAndRecord(current, reason);
                    if (ok) deleted += 1;
                    else failed += 1;
                    current = null;
                    return { deleted, failed };
                }
                // This segment ran no code. An earlier segment's sandbox is still
                // swept, while this worker holds the run.
                try {
                    const earlier = await readEarlier();
                    if (earlier !== 'NOT_HELD' && earlier !== null) {
                        const ok = await removeAndRecord(earlier, 'SEGMENT_RETRIED');
                        if (ok) deleted += 1;
                        else failed += 1;
                    }
                } catch (e) {
                    logger.warn('code sandbox: the run lease could not be read at close; left for the reconciliation', {
                        component: 'agentic-code-execution',
                        runId,
                        error: e instanceof Error ? e.message : String(e),
                    });
                }
                return { deleted, failed };
            })();
            return closing;
        },
    };
}

/** What deleting one sandbox and awaiting its absence came to. */
export interface ConfirmedDeletion {
    readonly outcome: DeletionOutcome;
    /** True only when the gateway's outcome was settled or `awaitDeleted` resolved. */
    readonly confirmedAbsent: boolean;
    readonly error: string | null;
}

/**
 * Delete a sandbox by NAME and confirm it is gone. Never throws.
 *
 * ACCEPTED means admitted, not performed, and the proto3 zero carries no
 * assurance, so both are followed by `awaitDeleted` on its own bound. Absence
 * is confirmed only by a settled outcome or by that wait resolving.
 */
export async function deleteAndConfirmAbsent(transport: SandboxTransport, sandboxName: string): Promise<ConfirmedDeletion> {
    let outcome: DeletionOutcome = 'DELETION_OUTCOME_UNSPECIFIED';
    try {
        ({ outcome } = await transport.deleteSandbox({ sandboxName }));
        if (DELETION_IS_SETTLED.includes(outcome)) return { outcome, confirmedAbsent: true, error: null };
        const wait = new AbortController();
        const timer = setTimeout(() => wait.abort(), SANDBOX_DELETION_WAIT_MS);
        try {
            await transport.awaitDeleted({ sandboxName, signal: wait.signal });
        } finally {
            clearTimeout(timer);
        }
        return { outcome, confirmedAbsent: true, error: null };
    } catch (e) {
        return {
            outcome,
            confirmedAbsent: false,
            error: e instanceof SandboxUnreachableError ? 'SANDBOX_UNREACHABLE' : 'SANDBOX_DELETE_UNCONFIRMED',
        };
    }
}

/**
 * Delete one code sandbox, close its lease once it is gone, and record which
 * happened on the run's ledger. Returns whether its absence is confirmed.
 * Never throws: a ledger write that fails is logged, and the lease left by an
 * unconfirmed delete is what the reconciliation finds.
 *
 * Shared by the session and the reconciliation, so the two write the same steps.
 */
export async function deleteCodeSandbox(input: {
    readonly ctx: RequestContext;
    readonly transport: SandboxTransport;
    readonly ledger: CodeSandboxLedger;
    readonly sandbox: Pick<CodeSandboxLease, 'sandboxId' | 'sandboxName'>;
    readonly reason: CodeSandboxDeleteReason;
}): Promise<boolean> {
    const { ctx, transport, ledger, sandbox, reason } = input;
    const deletion = await deleteAndConfirmAbsent(transport, sandbox.sandboxName);
    let leaseClosed = false;
    if (deletion.confirmedAbsent) {
        try {
            ({ closed: leaseClosed } = await runInTenantContext(ctx, (db) =>
                closeCodeSandboxLease(db, { sandboxId: sandbox.sandboxId }),
            ));
        } catch (e) {
            // The sandbox is gone; the lease left behind is closed by the next
            // reconciliation, whose delete then answers ALREADY_ABSENT.
            logger.warn('code sandbox: deleted, but its lease was not closed', {
                component: 'agentic-code-execution',
                sandboxName: sandbox.sandboxName,
                error: e instanceof Error ? e.message : String(e),
            });
        }
    } else {
        logger.error('code sandbox may have leaked: its deletion was not confirmed', {
            component: 'agentic-code-execution',
            sandboxName: sandbox.sandboxName,
            outcome: deletion.outcome,
            failure: deletion.error,
        });
    }
    const lifecycle: CodeSandboxLifecycle = deletion.confirmedAbsent ? 'SANDBOX_DELETED' : 'SANDBOX_DELETE_FAILED';
    try {
        await ledger.record(lifecycle, {
            sandboxId: sandbox.sandboxId,
            sandboxName: sandbox.sandboxName,
            reason,
            outcome: deletion.outcome,
            ...(deletion.confirmedAbsent ? { leaseClosed } : { error: deletion.error }),
        });
    } catch (e) {
        logger.error('code sandbox: its deletion was not recorded on the run', {
            component: 'agentic-code-execution',
            sandboxName: sandbox.sandboxName,
            lifecycle,
            error: e instanceof Error ? e.message : String(e),
        });
    }
    return deletion.confirmedAbsent;
}

/** Remove a sandbox no lease names yet. Never throws; a failure is logged as a leak. */
async function deleteUnleased(transport: SandboxTransport, sandboxName: string): Promise<void> {
    const deletion = await deleteAndConfirmAbsent(transport, sandboxName);
    if (!deletion.confirmedAbsent) {
        logger.error('code sandbox leaked with no lease: its deletion was not confirmed', {
            component: 'agentic-code-execution',
            sandboxName,
            outcome: deletion.outcome,
            failure: deletion.error,
        });
    }
}
