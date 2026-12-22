import type { RequestContext } from '../types';
import { forbidden } from '@/lib/errors/types';

/**
 * Audit register policies: the audits themselves. Cycles, packs and shares are
 * `audit-readiness.policies.ts`, which asks the same key beside its role sets.
 */

/**
 * `true` when the granular layer says this reader does not see audits. Same
 * contract as `control.policies.ts`: an absent `appPermissions` honours the
 * coarse check alone, a present one must grant the key.
 */
export function auditsViewDenied(ctx: RequestContext): boolean {
    if (!ctx.appPermissions) return false;
    return ctx.appPermissions.audits?.view !== true;
}

/** Viewing audits: the coarse read tier AND `audits.view`. */
export function assertCanReadAudits(ctx: RequestContext): void {
    if (!ctx.permissions.canRead || auditsViewDenied(ctx)) {
        throw forbidden('You do not have permission to view audits.');
    }
}

/** Whether `assertCanReadAudits` admits this context, for a read that omits audits rather than refusing. */
export function canReadAudits(ctx: RequestContext): boolean {
    try {
        assertCanReadAudits(ctx);
        return true;
    } catch {
        return false;
    }
}

/**
 * Creating or changing an audit: the coarse write tier AND `audits.view`.
 *
 * Not `audits.manage`: the built-in Editor writes audits and does not hold that
 * key (#4129 records the same for cycles and packs), so asking it would take
 * audits away from every Editor. `view` is the key a custom role switches off
 * to close the domain.
 */
export function assertCanWriteAudits(ctx: RequestContext): void {
    if (!ctx.permissions.canWrite || auditsViewDenied(ctx)) {
        throw forbidden('You do not have permission to change audits.');
    }
}
