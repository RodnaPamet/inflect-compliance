/**
 * The records a task's completion writes to, read off the task itself.
 *
 * Resolving or closing a task closes the finding it points at, stamps the
 * control it re-attests as tested, moves a policy's review date or rolls an
 * evidence review date (`usecases/task-source-reconcile.ts`). That happens when
 * the task is completed, by whoever it is assigned to, under the task keys
 * alone. So the right to change the record is asked when the task is pointed at
 * it (`policies/task-completion-targets.policies.ts`).
 *
 * Both sides read THIS function, so the records that are written and the
 * records that are asked about cannot drift apart.
 */

/** The task's own fields the answer depends on. */
export interface CompletionPointers {
    type?: string | null;
    source?: string | null;
    controlId?: string | null;
    findingId?: string | null;
    metadataJson?: unknown;
}

export interface CompletionTargets {
    /** Closed as verified, whatever the task's type. */
    findingId: string | null;
    /** Stamped as tested. A control a task merely mentions is not here. */
    controlId: string | null;
    /** The plan whose automated check is queued with the stamp. */
    testPlanId: string | null;
    /** The kind of LINK whose record is moved forward, for a reminder task. */
    linkedRecord: 'POLICY' | 'EVIDENCE' | null;
}

function metadataId(metadata: unknown, key: 'findingId' | 'testPlanId'): string | null {
    if (metadata === null || typeof metadata !== 'object') return null;
    const value = (metadata as Record<string, unknown>)[key];
    return typeof value === 'string' && value !== '' ? value : null;
}

export function completionTargetsOf(task: CompletionPointers): CompletionTargets {
    const controlId = task.type === 'CONTROL_GAP' ? task.controlId || null : null;
    return {
        // The column first, then the metadata of rows written before it existed.
        findingId: task.findingId || metadataId(task.metadataJson, 'findingId'),
        controlId,
        testPlanId: controlId ? metadataId(task.metadataJson, 'testPlanId') : null,
        linkedRecord:
            task.source === 'POLICY_REVIEW' ? 'POLICY'
            : task.source === 'EVIDENCE_EXPIRY' ? 'EVIDENCE'
            : null,
    };
}
