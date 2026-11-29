/**
 * THE AUDIT FIELDWORK FLOOR (#6035), as a pure predicate.
 *
 * `canWrite || (canRead && audits.fieldwork)`: recording an audit checklist
 * item's result and notes, and raising a finding. OWNER, ADMIN and EDITOR clear
 * it through `canWrite`; the Auditor role, which stays on rung 2, clears it
 * through its `audits.fieldwork` key. The policy
 * (`src/app-layer/policies/audit-fieldwork.policies.ts`) throws on it, and a
 * page offers a fieldwork control exactly where it holds, so the two cannot
 * disagree.
 *
 * Client-safe: no server imports. Only fieldwork reads it — a reach test
 * (`tests/guards/audit-fieldwork-floor-reach.test.ts`) pins every importer, so
 * no control, evidence or policy write path can reach for it.
 */
import type { PermissionSet } from '@/lib/permissions';

export interface FieldworkPermissionInput {
    permissions: { canRead?: boolean; canWrite?: boolean };
    appPermissions?: Pick<PermissionSet, 'audits'> | null;
}

/**
 * The key half of the floor: `canRead` and `audits.fieldwork`. A write path
 * that already has its own `canWrite` rule (raising a finding: `canWrite` AND
 * `findings.create`) ORs this in, rather than the whole floor, so the key a
 * custom role withholds on a write-capable base still binds there.
 */
export function holdsAuditFieldworkKey({ permissions, appPermissions }: FieldworkPermissionInput): boolean {
    return permissions.canRead === true && appPermissions?.audits?.fieldwork === true;
}

export function mayDoAuditFieldwork(input: FieldworkPermissionInput): boolean {
    return input.permissions.canWrite === true || holdsAuditFieldworkKey(input);
}
