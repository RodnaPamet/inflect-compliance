/**
 * The PM module's gate and keys (Islestone; module map, F1).
 *
 * Every PM usecase calls `pmGate` first: the caller can read, and the
 * workspace holds PM now (404 otherwise, the same answer as an unknown route).
 * Then one key of the module's domains (`pm`, `pm_…`), which come from the
 * person's role WITHIN the module (owner decision 802: `withModuleRoles`), and
 * are all false where the workspace does not hold PM. A refusal about WHO acts
 * writes a hash-chained `AUTHZ_DENIED` row before it throws.
 *
 * Never read a role here: module code asks keys, and reads a role only
 * through `moduleRoleOf` (the module map, section 5).
 */
import { withAutomationStamp } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import { assertCanRead } from '@/app-layer/policies/common';
import { assertTenantHoldsModule, MODULE_READ_ONLY } from '@/lib/server/module-grants.server';
import { appendAuditEntry } from '@/lib/audit';
import { forbidden } from '@/lib/errors/types';
import type { PmPermissionDomain, PmPermissionSet } from '@/lib/modules/pm/contract/roles';

/** A key of the module: one of its domains and one of that domain's actions. */
export type PmKey = { [D in PmPermissionDomain]: [D, keyof PmPermissionSet[D] & string] }[PmPermissionDomain];

/**
 * The caller can read and the workspace holds PM. A project's guest reads nothing of
 * the workspace (rung 0), so the coarse question would refuse them everywhere; the
 * gate of their request has asked a narrower one, the list of what a guest may open
 * (8.4f), and only it sets `projectGuest`. The key below still decides.
 */
export async function pmGate(ctx: RequestContext): Promise<void> {
    if (!ctx.projectGuest) assertCanRead(ctx);
    await assertTenantHoldsModule(ctx, 'PM');
}

/** Whether the workspace may only read the module now: its plan lapsed (8.1b). */
export function mayOnlyReadPm(ctx: Pick<RequestContext, 'readOnlyModules'>): boolean {
    return ctx.readOnlyModules?.includes('PM') === true;
}

/**
 * Refuse a write that a key to READ admits, while the module may only be read: an
 * agent writing its own session, or a person whom a provider sent back to finish
 * what they began (their calendar, their Slack account). The door that refuses a
 * write (`assertModuleAdmitsRequest`) stands before the module's own paths, and the
 * addresses that providers return to are outside them. Every other write comes
 * through that door or asks a key that is off then.
 */
export function assertPmTakesWrites(ctx: Pick<RequestContext, 'readOnlyModules'>): void {
    if (mayOnlyReadPm(ctx)) throw forbidden('This module is read-only for this workspace.', { reason: MODULE_READ_ONLY });
}

/** Whether the context holds the module key `domain.action`. */
export function holdsPmKey(ctx: Pick<RequestContext, 'appPermissions'>, ...[domain, action]: PmKey): boolean {
    const set = ctx.appPermissions?.[domain] as Record<string, boolean> | undefined;
    return set?.[action] === true;
}

/** The refusal reason of a key, e.g. `PM_WORK_ITEMS_EDIT_REQUIRED`. */
export function pmKeyReason(...[domain, action]: PmKey): string {
    return `${domain}_${action}_REQUIRED`.toUpperCase();
}

/** The workspace holds PM and the context holds `domain.action`. */
export async function assertPm(
    ctx: RequestContext,
    key: PmKey,
    entity = 'PmRecord',
    entityId = '-',
): Promise<void> {
    await pmGate(ctx);
    if (!holdsPmKey(ctx, ...key)) {
        const reason = pmKeyReason(...key);
        await appendAuditEntry({
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            actorType: ctx.actorType ?? 'USER',
            entity,
            entityId,
            action: 'AUTHZ_DENIED',
            requestId: ctx.requestId,
            detailsJson: { category: 'access', event: 'authz_denied', reason },
            metadataJson: withAutomationStamp(ctx, { role: ctx.role, reason }),
        }).catch(() => undefined);
        throw forbidden('You do not have permission to do this in Islestone.', { reason });
    }
}

/**
 * A refusal a usecase decides after the key admitted the caller (a comment
 * of another person, say): the same `AUTHZ_DENIED` entry a key refusal
 * writes, then a 403 naming the reason.
 */
export async function refusePm(ctx: RequestContext, entity: string, entityId: string, reason: string, message: string): Promise<never> {
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.actorType ?? 'USER',
        entity,
        entityId,
        action: 'AUTHZ_DENIED',
        requestId: ctx.requestId,
        detailsJson: { category: 'access', event: 'authz_denied', reason },
        metadataJson: withAutomationStamp(ctx, { role: ctx.role, reason }),
    }).catch(() => undefined);
    throw forbidden(message, { reason });
}
