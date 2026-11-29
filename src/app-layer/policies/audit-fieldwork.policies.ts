import type { RequestContext } from '../types';
import { forbidden } from '@/lib/errors/types';
import { mayDoAuditFieldwork } from '@/lib/audit-fieldwork';

/**
 * The floor of AUDIT FIELDWORK (#6035): `canWrite`, or `canRead` and the
 * `audits.fieldwork` key. Recording a checklist item's result and notes, and
 * raising a finding, take it.
 *
 * The Auditor role stays on rung 2 — raising its rung would admit it to most of
 * the product's writes — and clears this floor through its key, the same shape
 * as the agent-governance floor AI_ADMIN clears (`agent-governance.policies.ts`).
 * It is read only by fieldwork: `tests/guards/audit-fieldwork-floor-reach.test.ts`
 * fails when a control, evidence or policy write path imports it.
 */
export function assertCanDoAuditFieldwork(ctx: RequestContext): void {
    if (!mayDoAuditFieldwork(ctx)) {
        throw forbidden('You do not have permission to record audit fieldwork.');
    }
}
