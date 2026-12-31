/**
 * A MEMBERSHIP'S RESTRICTED ACCESS — the one writer of
 * `TenantMembership.restrictedAccess` (Inflect Business P02.1c; U20, owner
 * decision 2026-12-13).
 *
 * Payroll, bank and treasury data are reached through keys no role carries,
 * OWNER and ADMIN included (`RESTRICTED_PERMISSION_KEYS` in
 * `src/lib/permissions.ts`). A person holds one only while it is in this
 * column, which the request context lays over the role's set
 * (`withRestrictedAccess`). So the writer is narrow on every axis:
 *
 *   • THE KEY: the route carries a literal
 *     `requirePermission('admin.owner_management')`, which among the built-in
 *     roles only OWNER holds. Re-asserted here so a second caller of this
 *     function cannot reach it with less.
 *   • THE BUILT-IN ROLE: the caller's role must be OWNER. A custom role can
 *     carry `owner_management` when an OWNER authors it; U20 has an OWNER
 *     grant payroll access, not whoever an OWNER once delegated a key to. An
 *     ADMIN can never grant it, to anybody, themselves included.
 *   • A PERSON: a context speaking for an API key, an agent or a job is
 *     refused.
 *   • ADDING needs a member who can hold it: an ACTIVE membership that is not
 *     an External auditor or a Client (those hold nothing; a CHECK backs it),
 *     in a workspace that holds ERP, whose keys these are, or whose owner can
 *     still take ERP's records away after it ended (#6956). TAKING AWAY is
 *     always allowed, whatever the member's status or the workspace's modules,
 *     so a grant can be withdrawn after ERP is.
 *
 * An OWNER may grant a key to their own membership (a workspace with one OWNER
 * otherwise could never see its own payroll). The audit row says so
 * (`ownMembership`), as it says who granted what to whom on every change.
 *
 * The body is the whole set the membership should hold. The write is
 * conditional on the set it replaces, so two OWNERs changing one member at
 * once cannot silently drop each other's change: the second is refused and
 * re-reads. Setting the set it already holds changes nothing and writes
 * nothing.
 *
 * What was given ends with the membership. `clearRestrictedAccessInTx`, the
 * file's second write, can only empty the column: the code that ends or brings
 * back a membership calls it (`membership-standing.ts`), and a person who
 * returns holds a key again only once an OWNER grants it again.
 */
import type { Prisma } from '@prisma/client';

import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { RESTRICTED_PERMISSION_KEYS, type RestrictedPermissionKey } from '@/lib/permissions';
import { isConfinedRole } from '@/lib/roles';
import { tenantHoldsModule } from '@/lib/server/module-grants.server';
import { logEvent } from '../events/audit';
import { SetRestrictedAccessSchema } from '../schemas/membership-restricted-access.schemas';
import type { RequestContext } from '../types';
import { isModuleExportOpen } from './module-owner-export';

export const RESTRICTED_ACCESS_MEMBER_NOT_ACTIVE = 'RESTRICTED_ACCESS_MEMBER_NOT_ACTIVE';
export const RESTRICTED_ACCESS_CONFINED_ROLE = 'RESTRICTED_ACCESS_CONFINED_ROLE';
export const RESTRICTED_ACCESS_MODULE_NOT_HELD = 'RESTRICTED_ACCESS_MODULE_NOT_HELD';
export const RESTRICTED_ACCESS_CHANGED_MEANWHILE = 'RESTRICTED_ACCESS_CHANGED_MEANWHILE';

/** The gate, before anything is read. See the module docstring. */
function assertCanSetRestrictedAccess(ctx: RequestContext): void {
    if (ctx.appPermissions?.admin?.owner_management !== true) {
        throw forbidden('Only an owner can grant access to payroll, medical, bank or treasury data.');
    }
    if (ctx.role !== 'OWNER') {
        throw forbidden('Access to payroll, medical, bank or treasury data is granted by an owner, never by a custom role.');
    }
    if (ctx.apiKeyId !== undefined || ctx.agentId !== undefined || ctx.actorType === 'JOB') {
        throw forbidden('Access to payroll, medical, bank or treasury data is granted by a person, never by a credential.');
    }
}

/** Known keys only, once each, in the order `RESTRICTED_PERMISSION_KEYS` lists them. */
function normalise(keys: readonly string[]): RestrictedPermissionKey[] {
    return RESTRICTED_PERMISSION_KEYS.filter((k) => keys.includes(k));
}

/** The memberships that hold a restricted key. */
export const HOLDS_RESTRICTED_ACCESS = {
    restrictedAccess: { isEmpty: false },
} satisfies Prisma.TenantMembershipWhereInput;

/**
 * Empty the column for these people, in the transaction that ends or brings
 * back their membership. No key is asked for: this only takes away, and the
 * caller has already decided the act it is part of.
 */
export async function clearRestrictedAccessInTx(
    db: Pick<PrismaTx, 'tenantMembership'>,
    tenantId: string,
    userIds: readonly string[],
): Promise<void> {
    if (userIds.length === 0) return;
    await db.tenantMembership.updateMany({
        where: { tenantId, userId: { in: [...userIds] } },
        data: { restrictedAccess: [] },
    });
}

export async function setMembershipRestrictedAccess(ctx: RequestContext, membershipId: string, input: unknown) {
    assertCanSetRestrictedAccess(ctx);
    const parsed = SetRestrictedAccessSchema.safeParse(input);
    if (!parsed.success) {
        throw badRequest('keys must list only erp.payroll_view, erp.bank_view, erp.treasury_view and erp.medical_view', parsed.error.issues);
    }
    const next = normalise(parsed.data.keys);

    return runInTenantContext(ctx, async (db) => {
        const membership = await db.tenantMembership.findFirst({
            where: { id: membershipId, tenantId: ctx.tenantId },
            select: { id: true, userId: true, role: true, status: true, restrictedAccess: true },
        });
        if (!membership) throw notFound('Membership not found.');

        const stored = membership.restrictedAccess;
        const previous = normalise(stored);
        const added = next.filter((k) => !previous.includes(k));
        const removed = previous.filter((k) => !next.includes(k));
        const result = {
            membershipId: membership.id,
            userId: membership.userId,
            restrictedAccess: next,
            previousRestrictedAccess: previous,
            added,
            removed,
        };
        if (added.length === 0 && removed.length === 0) return { ...result, changed: false };

        if (added.length > 0) {
            if (membership.status !== 'ACTIVE') {
                throw new ConflictError('Payroll, bank or treasury access is granted only to an active member.', {
                    reason: RESTRICTED_ACCESS_MEMBER_NOT_ACTIVE,
                });
            }
            if (isConfinedRole(membership.role)) {
                throw new ConflictError('An external auditor, a client or a project guest is never granted payroll, medical, bank or treasury access.', {
                    reason: RESTRICTED_ACCESS_CONFINED_ROLE,
                });
            }
            const tenant = await db.tenant.findUnique({
                where: { id: ctx.tenantId },
                select: { id: true, slug: true, organizationId: true },
            });
            if (!tenant || !((await tenantHoldsModule(tenant, 'ERP')) || (await isModuleExportOpen(ctx.tenantId, 'ERP')))) {
                throw new ConflictError('Payroll, bank and treasury access is granted only in a workspace that holds ERP.', {
                    reason: RESTRICTED_ACCESS_MODULE_NOT_HELD,
                });
            }
        }

        const written = await db.tenantMembership.updateMany({
            where: { id: membership.id, tenantId: ctx.tenantId, restrictedAccess: { equals: stored } },
            data: { restrictedAccess: next },
        });
        if (written.count === 0) {
            throw new ConflictError("This member's restricted access changed meanwhile. Reload and try again.", {
                reason: RESTRICTED_ACCESS_CHANGED_MEANWHILE,
            });
        }

        await logEvent(db, ctx, {
            action: 'MEMBER_RESTRICTED_ACCESS_CHANGED',
            entityType: 'TenantMembership',
            entityId: membership.id,
            details: `Restricted access changed: added ${added.join(', ') || 'none'}; removed ${removed.join(', ') || 'none'}`,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'TenantMembership',
                operation: 'updated',
                changedFields: ['restrictedAccess'],
                before: { restrictedAccess: previous },
                after: { restrictedAccess: next },
                added,
                removed,
                ownMembership: membership.userId === ctx.userId,
                targetUserId: membership.userId,
            },
        });

        return { ...result, changed: true };
    });
}
