/**
 * What the clean-up after a lost project came to (Islestone module 8.4d):
 * `pm.access.cleanup`, counted by outcome: `project` gone through to the end, `left` for
 * the next run, `item` with somebody taken off. A `left` that keeps growing is a project
 * whose clean-up fails. No workspace, project or person is an attribute. Server-only.
 */
import { metrics } from '@opentelemetry/api';

export type AccessCleanupCounted = 'project' | 'left' | 'item';

let counter: ReturnType<ReturnType<typeof metrics.getMeter>['createCounter']> | undefined;

/** Count `n` of `outcome`. Never throws. */
export function recordPmAccessCleanup(outcome: AccessCleanupCounted, n: number): void {
    if (n <= 0) return;
    try {
        counter ??= metrics.getMeter('inflect-compliance').createCounter('pm.access.cleanup', {
            description: 'Projects and work items tidied after people lost sight of a project',
            unit: '1',
        });
        counter.add(n, { outcome });
    } catch {
        // A metric never fails the work it counts.
    }
}
