/**
 * A ROLE IN ISLESTONE FROM A DIRECTORY GROUP (part 8.3b;
 * `docs/inflect-business/islestone-module.md`, "As built (8.3b …)").
 *
 * An Entra group mapping may name a role in the PM module beside the role in
 * the workspace (`TenantEntraGroupMapping.pmRole`). This decides, for one
 * member of one workspace, what their groups give them, and hands it to the one
 * writer of module roles (`module-roles.ts`). The rule, as the form says it:
 *
 *   - of the person's groups that name a role, the highest priority decides,
 *     and at the same priority the role that may do more;
 *   - somebody in none of them any more loses the role their groups gave and
 *     has the default from their workspace role again;
 *   - a role a person gave by hand stands, until it is set back to the default;
 *   - no group gives or takes the module's OWNER, and the workspace's OWNER,
 *     always the module's, is not asked about.
 *
 * It decides only on what it may trust and knows whole. A SIGN-IN counts from
 * the workspace's own directory and allowed domains, as for the workspace role
 * (`src/lib/auth/entra-group-sync.ts`). A SCIM PUSH knows only the groups the
 * provider pushes, so it decides nothing while a mapped group is not among
 * them; it touches no membership SCIM may not touch, and never gives the
 * module's ADMIN (`SCIM_GROUP_PM_ROLES`). What a push leaves, the next Microsoft
 * sign-in decides.
 *
 * A workspace that does not hold the module: nothing is given and nothing is
 * taken, as withdrawing it leaves every module role.
 */
import { randomUUID } from 'node:crypto';

import { emailDomainAllowed, isConfiguredDirectory } from '@/lib/auth/entra-gate-scope';
import { directoryGroupKey, resolveModuleRoleFromGroups } from '@/lib/auth/entra-role-mapping';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { announceAccessChange } from '@/lib/modules/access-changes';
import { PM_ROLE_LAYER } from '@/lib/modules/role-layers';
import { isConfinedRole } from '@/lib/roles';
import { SCIM_GROUP_PM_ROLES, isScimStatusProtectedRole } from '@/lib/scim/roles';
import { buildSystemContext } from '../context-system';
import { parseEntraConfig } from '../schemas/entra-provider.schemas';
import { setModuleRoleFromGroupInTx, workspaceHoldsModuleInTx, type GroupModuleRoleOutcome } from './module-roles';

/** Where the list of groups comes from, and so what it may decide. */
export type GroupSource =
    | {
          readonly kind: 'SIGN_IN';
          /** The directory (`tid`) the Microsoft account belongs to; null when the token named none. */
          readonly directoryId: string | null;
          readonly email: string | null;
      }
    | { readonly kind: 'SCIM_PUSH' };

export type GroupModuleRoleDecision =
    | GroupModuleRoleOutcome
    /** No active membership, or one whose role in the module is not a group's to decide. */
    | 'NOT_ASKED'
    /** No mapping names a role in the module and no group ever gave this person one. */
    | 'NOTHING_MAPPED'
    /** A sign-in from another directory or domain, or a push that knows only some of the groups. */
    | 'NOT_THEIRS_TO_SAY'
    | 'MODULE_NOT_HELD';

/** Whether these groups are the workspace's own and all of those that matter. */
async function mayDecide(
    db: PrismaTx,
    tenantId: string,
    source: GroupSource,
    mappedGroupIds: readonly string[],
): Promise<boolean> {
    if (source.kind === 'SCIM_PUSH') {
        const keys = new Set(mappedGroupIds.map(directoryGroupKey));
        const spelled = [...new Set([...mappedGroupIds, ...keys])];
        const pushed = await db.scimGroup.findMany({
            where: { tenantId, externalId: { in: spelled } },
            select: { externalId: true },
            distinct: ['externalId'],
            take: spelled.length,
        });
        return new Set(pushed.map((g) => directoryGroupKey(g.externalId))).size === keys.size;
    }
    const provider = await db.tenantIdentityProvider.findFirst({
        where: { tenantId, type: 'ENTRA_ID' },
        select: { configJson: true, emailDomains: true },
    });
    return (
        isConfiguredDirectory(source.directoryId, parseEntraConfig(provider?.configJson)?.aadTenantId) &&
        emailDomainAllowed(source.email, provider?.emailDomains ?? [])
    );
}

/**
 * Whether groups decide any role in the module here: a mapping names one, or a
 * group gave one before. Asked once for a push of many people, so that a
 * workspace that uses none of this pays one read.
 */
export async function groupsDecideModuleRoles(tenantId: string): Promise<boolean> {
    return runInTenantContext(buildSystemContext({ tenantId, job: 'module-role-from-groups' }), async (db) => {
        const mapping = await db.tenantEntraGroupMapping.findFirst({
            where: { tenantId, pmRole: { not: null } },
            select: { id: true },
        });
        if (mapping) return true;
        const given = await db.tenantModuleRole.findFirst({
            where: { tenantId, groupVersion: { not: null } },
            select: { userId: true },
        });
        return given !== null;
    });
}

/** Decide and write one member's role in the module from their directory groups. */
export async function syncModuleRoleFromGroups(input: {
    readonly tenantId: string;
    readonly userId: string;
    /** Every group the source knows of; the caller asks nothing for a list it could not read whole. */
    readonly aadGroups: readonly string[];
    readonly source: GroupSource;
}): Promise<GroupModuleRoleDecision> {
    const { tenantId, userId, source } = input;
    const layer = PM_ROLE_LAYER;
    // The audit row names the person whose sign-in or push it was, and the
    // machine that wrote it, as the workspace role's does.
    const ctx = {
        ...buildSystemContext({ tenantId, job: 'module-role-from-groups', requestId: randomUUID() }),
        userId,
        actorType: 'SYSTEM' as const,
    };
    const decision = await runInTenantContext(ctx, async (db): Promise<GroupModuleRoleDecision> => {
        const membership = await db.tenantMembership.findFirst({
            where: { tenantId, userId, status: 'ACTIVE' },
            select: {
                id: true,
                role: true,
                moduleRoles: {
                    where: { module: layer.module },
                    select: { role: true, version: true, groupVersion: true },
                    take: 1,
                },
            },
        });
        if (!membership || membership.role === 'OWNER' || isConfinedRole(membership.role)) return 'NOT_ASKED';
        const push = source.kind === 'SCIM_PUSH';
        // The memberships a push may not touch at all: the workspace's admins and owners.
        if (push && isScimStatusProtectedRole(membership.role)) return 'NOT_ASKED';
        const row = membership.moduleRoles[0] ?? null;

        const mappings = (
            await db.tenantEntraGroupMapping.findMany({
                where: { tenantId, pmRole: { not: null } },
                select: { aadGroupId: true, pmRole: true, priority: true },
            })
        ).map(({ pmRole, ...mapping }) => ({ ...mapping, moduleRole: pmRole }));
        if (mappings.length === 0 && row === null) return 'NOTHING_MAPPED';
        if (!(await workspaceHoldsModuleInTx(db, tenantId, layer.module))) return 'MODULE_NOT_HELD';
        if (!(await mayDecide(db, tenantId, source, mappings.map((m) => m.aadGroupId)))) return 'NOT_THEIRS_TO_SAY';

        const { role, matchedGroupIds } = resolveModuleRoleFromGroups(input.aadGroups, mappings, layer.groupRoles);
        if (push && role !== null && !(SCIM_GROUP_PM_ROLES as readonly string[]).includes(role)) {
            return 'NOT_THEIRS_TO_SAY';
        }
        return setModuleRoleFromGroupInTx(
            db,
            ctx,
            { membershipId: membership.id, userId, row },
            layer,
            role,
            matchedGroupIds,
        );
    });
    if (decision === 'SET' || decision === 'REMOVED') await announceAccessChange(tenantId, [userId]);
    return decision;
}
