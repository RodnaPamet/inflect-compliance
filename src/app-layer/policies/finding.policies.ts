import type { RequestContext } from '../types';
import { forbidden } from '@/lib/errors/types';
import { holdsAuditFieldworkKey } from '@/lib/audit-fieldwork';

/**
 * Finding-register floors (#5369 for the writes).
 *
 * The routes take `findings.create` / `findings.edit` (#4574), but
 * `createFinding` / `updateFinding` asserted only the role-tier write, so any
 * caller that reached them another way — approving an agent's FINDING
 * proposal, a materialiser, a vulnerability conversion — skipped the key a
 * custom role can withhold on a write-capable base. Same shape as
 * `assertCanCreateControl`: the coarse write AND, when a granular layer is
 * present, the flag explicitly granted.
 */
function granularFindingsDenied(ctx: RequestContext, flag: 'view' | 'create' | 'edit'): boolean {
    // No granular layer at all → honour the coarse check only.
    if (!ctx.appPermissions) return false;
    // Granular layer present → the flag must be explicitly granted.
    return ctx.appPermissions.findings?.[flag] !== true;
}

/**
 * Viewing findings: the coarse read tier AND `findings.view`. Every built-in
 * role that can read holds the key, so the granular half only narrows a custom
 * role or an API key's scopes.
 */
export function assertCanReadFindings(ctx: RequestContext): void {
    if (!ctx.permissions.canRead || granularFindingsDenied(ctx, 'view')) {
        throw forbidden('You do not have permission to view findings.');
    }
}

/** Whether `assertCanReadFindings` admits this context, for a read that omits findings rather than refusing. */
export function canReadFindings(ctx: RequestContext): boolean {
    try {
        assertCanReadFindings(ctx);
        return true;
    } catch {
        return false;
    }
}

/**
 * Create a finding: `findings.create`, and the role-tier write OR audit
 * fieldwork's key (#6035). The Auditor role holds `findings.create` and raises
 * findings through `audits.fieldwork` while staying on rung 2; the key a custom
 * role withholds still binds every role, and the route asks it first.
 */
export function assertCanCreateFinding(ctx: RequestContext): void {
    if (granularFindingsDenied(ctx, 'create') || !(ctx.permissions.canWrite || holdsAuditFieldworkKey(ctx))) {
        throw forbidden('You do not have permission to create findings.');
    }
}

/**
 * The finding fields that are the CLIENT's to set (owner decision 2026-11-29):
 * who owns the remediation, by when, why it happened and what will be done. An
 * auditor raising a finding through fieldwork alone describes it and leaves
 * these to the client.
 */
export const CLIENT_FINDING_FIELDS = ['assigneeUserId', 'owner', 'dueDate', 'rootCause', 'correctiveAction'] as const;

export type ClientFindingField = (typeof CLIENT_FINDING_FIELDS)[number];

/**
 * Refuse a finding raised through audit fieldwork alone (no `canWrite`) that
 * sets a client field (#6035): 403, reason `FIELDWORK_FINDING_SETS_CLIENT_FIELDS`,
 * naming the `fields`. A caller with the role-tier write sets them as before.
 * A field that is absent, null or empty is not being set.
 */
export function assertFieldworkFindingLeavesClientFields(
    ctx: RequestContext,
    data: Partial<Record<ClientFindingField, unknown>>,
): void {
    if (ctx.permissions.canWrite) return;
    const fields = CLIENT_FINDING_FIELDS.filter((f) => data[f] !== undefined && data[f] !== null && data[f] !== '');
    if (fields.length > 0) {
        throw forbidden(
            'An auditor raising a finding leaves its assignee, owner, due date, root cause and corrective action to the client.',
            { reason: 'FIELDWORK_FINDING_SETS_CLIENT_FIELDS', fields },
        );
    }
}

/** Edit a finding: the role-tier write and `findings.edit`. */
export function assertCanUpdateFinding(ctx: RequestContext): void {
    if (!ctx.permissions.canWrite || granularFindingsDenied(ctx, 'edit')) {
        throw forbidden('You do not have permission to edit findings.');
    }
}
