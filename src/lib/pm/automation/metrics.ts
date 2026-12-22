/**
 * Automation's metric (Islestone module A35b; Islestone's
 * `automation.execution`, sub-phase 5.1a, same licensor): how each execution
 * of a rule ended, by its closed code and what started it. No workspace, rule
 * or person id is an attribute. Server-only.
 */
import { metrics } from '@opentelemetry/api';

let executions: ReturnType<ReturnType<typeof metrics.getMeter>['createCounter']> | undefined;

/** Count one execution. Never throws. */
export function recordAutomationExecution(attrs: { status: string; reason: string | null; cause: string }): void {
    try {
        executions ??= metrics.getMeter('inflect-compliance').createCounter('pm.automation.execution', {
            description: 'Executions of automation rules, by outcome',
            unit: '1',
        });
        executions.add(1, { status: attrs.status, reason: attrs.reason ?? 'none', cause: attrs.cause });
    } catch {
        // A metric never fails the run it describes.
    }
}
