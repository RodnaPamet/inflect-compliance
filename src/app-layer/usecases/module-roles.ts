/**
 * A MEMBER'S MODULE ROLE — the one writer of `TenantModuleRole` (owner
 * decisions 802, 817 to 820; `docs/inflect-business/islestone-module.md`,
 * section 5, "Writers").
 *
 * A module that declares a role layer (today PM, Islestone's module) takes its
 * keys from the person's role WITHIN the module: the row, else the default
 * from the inflect role (decision 817). This file sets or removes that row.
 *
 *   • THE KEY (decision 818): the route carries a literal
 *     `requirePermission('admin.members')`; re-asserted here so a second
 *     caller cannot reach it with less. Making somebody the module's OWNER, or
 *     changing a module OWNER's role, also needs `admin.owner_management`.
 *   • A PERSON: a context speaking for an API key, an agent or a job is
 *     refused.
 *   • THE MODULE: one that declares a layer, and that the workspace holds.
 *     Removing a row is allowed even after the module is withdrawn.
 *   • THE ROLE: one the layer offers a writer (`assignableRoles`; PM's GUEST
 *     waits for 8.4, decision 820).
 *   • THE MEMBER: an ACTIVE membership, never an External auditor or a Client
 *     (a trigger refuses their row too), never inflect's OWNER, who is always
 *     the module's OWNER whatever a row says.
 *   • THE VERSION: the caller names the row's version as it read it (`null`:
 *     no row), and the write is conditional on it, so two admins changing one
 *     member at once cannot silently drop each other's change (409).
 *
 * Every change writes one `MEMBER_MODULE_ROLE_CHANGED` row naming the member
 * by id. A call that changes nothing writes nothing.
 *
 * A module role ends with the membership. Deleting a membership takes its rows
 * by the foreign key; where the membership stays (a deactivation), or comes
 * back, `membership-standing.ts` calls `clearModuleRolesInTx`, which can only
 * delete. A person who returns has the default from their inflect role until
 * somebody gives them a role in the module again.
 *
 * `tests/guards/module-role-single-writer.test.ts` holds this file as the only
 * writer of the table.
 */
import { Prisma } from '@prisma/client';

import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { announceAccessChange } from '@/lib/modules/access-changes';
import { GRANTED_MODULES, type GrantedModuleId } from '@/lib/modules/gate';
import { MODULE_ROLE_LAYERS } from '@/lib/modules/role-layers';
import { tenantHoldsModule } from '@/lib/server/module-grants.server';
import { logEvent } from '../events/audit';
import { SetModuleRoleSchema } from '../schemas/module-roles.schemas';
import type { RequestContext } from '../types';

export const MODULE_ROLE_NO_LAYER = 'MODULE_ROLE_NO_LAYER';
export const MODULE_ROLE_MODULE_NOT_HELD = 'MODULE_ROLE_MODULE_NOT_HELD';
export const MODULE_ROLE_NOT_ASSIGNABLE = 'MODULE_ROLE_NOT_ASSIGNABLE';
export const MODULE_ROLE_MEMBER_NOT_ACTIVE = 'MODULE_ROLE_MEMBER_NOT_ACTIVE';
export const MODULE_ROLE_CONFINED_ROLE = 'MODULE_ROLE_CONFINED_ROLE';
export const MODULE_ROLE_WORKSPACE_OWNER = 'MODULE_ROLE_WORKSPACE_OWNER';
export const MODULE_ROLE_OWNER_TIER = 'MODULE_ROLE_OWNER_TIER';
export const MODULE_ROLE_CHANGED_MEANWHILE = 'MODULE_ROLE_CHANGED_MEANWHILE';

/** The two roles that hold nothing, whatever is set. */
const CONFINED_ROLES: readonly string[] = ['EXTERNAL_AUDITOR', 'CLIENT'];

function isGrantedModule(value: string): value is GrantedModuleId {
    return (GRANTED_MODULES as readonly string[]).includes(value);
}

function assertCanSetModuleRole(ctx: RequestContext): void {
    if (ctx.appPermissions?.admin?.members !== true) {
        throw forbidden('Only a holder of the members key can set a module role.');
    }
    if (ctx.apiKeyId !== undefined || ctx.agentId !== undefined || ctx.actorType === 'JOB') {
        throw forbidden('A module role is set by a person, never by a credential.');
    }
}

function changedMeanwhile(): ConflictError {
    return new ConflictError("This member's module role changed meanwhile. Reload and try again.", {
        reason: MODULE_ROLE_CHANGED_MEANWHILE,
    });
}

export interface ModuleRoleResult {
    readonly membershipId: string;
    readonly userId: string;
    readonly module: string;
    readonly role: string | null;
    readonly previousRole: string | null;
    /** The row's version after the call; `null` when no row remains. */
    readonly version: number | null;
    readonly changed: boolean;
}

/**
 * Delete these people's module roles, in the transaction that ends or brings
 * back their membership. No key is asked for: this only takes away, and the
 * caller has already decided the act it is part of.
 */
export async function clearModuleRolesInTx(
    db: Pick<PrismaTx, 'tenantModuleRole'>,
    tenantId: string,
    userIds: readonly string[],
): Promise<void> {
    if (userIds.length === 0) return;
    await db.tenantModuleRole.deleteMany({ where: { tenantId, userId: { in: [...userIds] } } });
}

export async function setMembershipModuleRole(
    ctx: RequestContext,
    membershipId: string,
    input: unknown,
): Promise<ModuleRoleResult> {
    assertCanSetModuleRole(ctx);
    const parsed = SetModuleRoleSchema.safeParse(input);
    if (!parsed.success) throw badRequest('Invalid module role request', parsed.error.issues);
    const { module, role, version } = parsed.data;

    const layer = isGrantedModule(module) ? MODULE_ROLE_LAYERS[module] : undefined;
    if (!layer) {
        throw new ConflictError(`The ${module} module has no roles of its own.`, { reason: MODULE_ROLE_NO_LAYER });
    }
    const moduleId = layer.module;
    if (role !== null && !layer.assignableRoles.includes(role)) {
        throw new ConflictError(`${role} is not a role a member can be given in the ${module} module.`, {
            reason: MODULE_ROLE_NOT_ASSIGNABLE,
        });
    }
    const ownerRole = layer.roles[0];

    const result = await runInTenantContext(ctx, async (db) => {
        const membership = await db.tenantMembership.findFirst({
            where: { id: membershipId, tenantId: ctx.tenantId },
            select: { id: true, userId: true, role: true, status: true },
        });
        if (!membership) throw notFound('Membership not found.');

        const row = await db.tenantModuleRole.findUnique({
            where: { tenantId_userId_module: { tenantId: ctx.tenantId, userId: membership.userId, module: moduleId } },
            select: { role: true, version: true },
        });
        if ((row?.version ?? null) !== version) throw changedMeanwhile();

        const previousRole = row?.role ?? null;
        const unchanged: ModuleRoleResult = {
            membershipId: membership.id,
            userId: membership.userId,
            module,
            role: previousRole,
            previousRole,
            version: row?.version ?? null,
            changed: false,
        };
        if (previousRole === role) return unchanged;

        if (
            (role === ownerRole || previousRole === ownerRole) &&
            ctx.appPermissions?.admin?.owner_management !== true
        ) {
            throw forbidden(`Only an owner can make somebody the ${module} module's owner, or change one.`, {
                reason: MODULE_ROLE_OWNER_TIER,
            });
        }

        if (role !== null) {
            if (membership.role === 'OWNER') {
                throw new ConflictError(`A workspace owner is always the ${module} module's owner.`, {
                    reason: MODULE_ROLE_WORKSPACE_OWNER,
                });
            }
            if (CONFINED_ROLES.includes(membership.role)) {
                throw new ConflictError('An external auditor or a client holds no module role.', {
                    reason: MODULE_ROLE_CONFINED_ROLE,
                });
            }
            if (membership.status !== 'ACTIVE') {
                throw new ConflictError('A module role is given only to an active member.', {
                    reason: MODULE_ROLE_MEMBER_NOT_ACTIVE,
                });
            }
            const tenant = await db.tenant.findUnique({
                where: { id: ctx.tenantId },
                select: { id: true, slug: true, organizationId: true },
            });
            if (!tenant || !(await tenantHoldsModule(tenant, moduleId))) {
                throw new ConflictError(`A ${module} module role is given only in a workspace that holds the module.`, {
                    reason: MODULE_ROLE_MODULE_NOT_HELD,
                });
            }
        }

        const key = { tenantId: ctx.tenantId, userId: membership.userId, module: moduleId };
        let nextVersion: number | null;
        if (role === null) {
            const removed = await db.tenantModuleRole.deleteMany({ where: { ...key, version: version ?? 0 } });
            if (removed.count === 0) throw changedMeanwhile();
            nextVersion = null;
        } else if (version === null) {
            try {
                await db.tenantModuleRole.create({ data: { ...key, role } });
            } catch (err) {
                if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw changedMeanwhile();
                throw err;
            }
            nextVersion = 1;
        } else {
            const written = await db.tenantModuleRole.updateMany({
                where: { ...key, version },
                data: { role, version: { increment: 1 } },
            });
            if (written.count === 0) throw changedMeanwhile();
            nextVersion = version + 1;
        }

        await logEvent(db, ctx, {
            action: 'MEMBER_MODULE_ROLE_CHANGED',
            entityType: 'TenantMembership',
            entityId: membership.id,
            details: `${module} module role changed: ${previousRole ?? 'default'} to ${role ?? 'default'}`,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'TenantModuleRole',
                operation: role === null ? 'deleted' : previousRole === null ? 'created' : 'updated',
                changedFields: ['role'],
                before: { module, role: previousRole },
                after: { module, role },
                ownMembership: membership.userId === ctx.userId,
                targetUserId: membership.userId,
            },
        });

        return { ...unchanged, role, version: nextVersion, changed: true };
    });
    if (result.changed) await announceAccessChange(ctx.tenantId, [result.userId]);
    return result;
}
