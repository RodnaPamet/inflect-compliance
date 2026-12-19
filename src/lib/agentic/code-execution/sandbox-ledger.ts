/**
 * THE CODE SANDBOX LEDGER STEP: what a `code-execution-sandbox` SYNTHESIS step
 * records about one run's sandbox (agent code execution, Step 2,
 * `docs/agent-code-execution-design.md`).
 *
 * The twin of `managed-agents/session-ledger.ts`, and its own module with no
 * imports beyond a type for the same reason: the two writers of these steps
 * write the SAME shape without the second loading the first's graph:
 *
 *   - the run's session (`./session.ts`), which records the sandbox CREATED
 *     before its first exec, then DELETED or DELETE_FAILED when the run
 *     settles or parks, or when a retried segment finds an earlier segment's
 *     sandbox;
 *   - the data-lifecycle reconciliation (`usecases/code-sandbox-reconcile.ts`),
 *     which records DELETED when it removes a sandbox whose run has stopped.
 *
 * Ids and codes only, never content: the sandbox's gateway id and name, and
 * why it was deleted. The step is FAILED exactly when the lifecycle is
 * DELETE_FAILED, as the session step is, so the plaintext status column says
 * what the encrypted `inputJson` says.
 *
 * @module lib/agentic/code-execution/sandbox-ledger
 */
import type { StepRecord } from '@/lib/agentic/drivers/step-recorder';

/**
 * The `OpenShellSandboxLease.ownerJob` of a run's code sandbox. The CHECK
 * `OpenShellSandboxLease_code_sandbox_shape` names this literal: a lease with
 * it carries a run and no provider, and every other lease the reverse.
 */
export const CODE_SANDBOX_OWNER_JOB = 'agent-code-execution';

/** The label of the ledger step that records the sandbox's lifecycle. */
export const CODE_SANDBOX_STEP_LABEL = 'code-execution-sandbox';

/** What the step says happened to the sandbox. */
export type CodeSandboxLifecycle = 'SANDBOX_CREATED' | 'SANDBOX_DELETED' | 'SANDBOX_DELETE_FAILED';

/**
 * Why the sandbox was deleted. Closed, so a reader can count by it.
 *
 *   - RUN_SETTLED: the run ended (completed, failed, aborted);
 *   - RUN_PARKED: the run is waiting for a person (a deferral, a checkpoint,
 *     a guard flag) or was paused; whatever continues it is a new segment;
 *   - SEGMENT_RETRIED: a later segment of the run found it, and never reuses it;
 *   - SESSION_SETUP_FAILED: the sandbox was created but the session could not
 *     record it, so it is removed before anything ran in it;
 *   - RECONCILED: the daily pass found it with its run no longer running;
 *   - LIFETIME_EXCEEDED: it reached the per-run 15-minute lifetime (Step 3),
 *     so the call that found it so was refused and it was removed.
 */
export type CodeSandboxDeleteReason =
    | 'LIFETIME_EXCEEDED'
    | 'RUN_SETTLED'
    | 'RUN_PARKED'
    | 'SEGMENT_RETRIED'
    | 'SESSION_SETUP_FAILED'
    | 'RECONCILED';

/** The step record for one lifecycle event of one sandbox. */
export function codeSandboxStepRecord(lifecycle: CodeSandboxLifecycle, facts: Record<string, unknown>): StepRecord {
    return {
        status: lifecycle === 'SANDBOX_DELETE_FAILED' ? 'FAILED' : 'DONE',
        label: CODE_SANDBOX_STEP_LABEL,
        input: { lifecycle, ...facts },
    };
}
