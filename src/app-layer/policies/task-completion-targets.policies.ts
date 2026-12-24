/**
 * Pointing a task at a record that completing it will change takes that
 * record's own write permission.
 *
 * Asked when the pointer is SET, never when the task is completed: an assignee
 * who holds only the task keys still completes a remediation task somebody with
 * the record's permission, or the product itself, gave them. A task that only
 * mentions a control (any type but `CONTROL_GAP`) changes nothing on completion
 * and asks for nothing here.
 */
import type { RequestContext } from '../types';
import { completionTargetsOf, type CompletionPointers } from '../domain/task-completion-targets';
import { assertCanUpdateControl } from './control.policies';
import { assertCanEditEvidence } from './evidence.policies';
import { assertCanUpdateFinding } from './finding.policies';
import { assertCanWritePolicies } from './policy.policies';

/**
 * `after` is the task as the write would leave it, `before` as it stands (absent
 * for a new task). Only a target the write ADDS is asked about, so an edit that
 * resends what the task already points at passes.
 */
export function assertMaySetCompletionTargets(
    ctx: RequestContext,
    after: CompletionPointers,
    before: CompletionPointers = {},
): void {
    const next = completionTargetsOf(after);
    const held = completionTargetsOf(before);
    if (next.findingId && next.findingId !== held.findingId) assertCanUpdateFinding(ctx);
    if (
        (next.controlId && next.controlId !== held.controlId)
        || (next.testPlanId && next.testPlanId !== held.testPlanId)
    ) {
        assertCanUpdateControl(ctx);
    }
}

/** A link from a reminder task to the kind of record the reminder is about. */
export function assertMayLinkCompletionTarget(
    ctx: RequestContext,
    task: CompletionPointers,
    entityType: string,
): void {
    const { linkedRecord } = completionTargetsOf(task);
    if (linkedRecord === null || linkedRecord !== entityType) return;
    if (linkedRecord === 'POLICY') assertCanWritePolicies(ctx);
    else assertCanEditEvidence(ctx);
}
