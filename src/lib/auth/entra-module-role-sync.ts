/**
 * At a Microsoft sign-in, let the person's groups decide their role in the PM
 * module (Islestone, part 8.3b), in every workspace where they may: one that
 * names a role in the module on a group mapping, or where a group gave this
 * person one before, which ends when no group gives it any more. One read
 * answers which those are, so a sign-in costs nothing more anywhere else. The
 * rule is `usecases/module-roles-from-groups.ts`'s.
 *
 * Beside the workspace role's sync (`entra-group-sync.ts`) and after it, never
 * inside: a fault here changes neither the workspace role nor the group gate,
 * and never blocks the sign-in. The usecase is loaded only where a workspace
 * needs it, because the sign-in path loads no module's code.
 */
import { edgeLogger } from '@/lib/observability/edge-logger';
import prisma from '@/lib/prisma';

export async function syncModuleRolesAtSignIn(input: {
    readonly userId: string;
    readonly aadGroups: readonly string[];
    /** False when `aadGroups` is a prefix of the membership (#5600): it decides nothing. */
    readonly aadGroupsComplete: boolean;
    readonly signInDirectoryId: string | null;
    readonly signInEmail: string | null;
}): Promise<void> {
    if (!input.aadGroupsComplete) return;
    const report = (err: unknown, tenantId?: string) =>
        edgeLogger.error('A role in a module could not be set from directory groups', {
            component: 'entra',
            tenantId,
            error: err instanceof Error ? err.message : String(err),
        });
    try {
        const memberships = await prisma.tenantMembership.findMany({
            where: {
                userId: input.userId,
                status: 'ACTIVE',
                tenant: { deletedAt: null },
                OR: [
                    { tenant: { entraGroupMappings: { some: { pmRole: { not: null } } } } },
                    { moduleRoles: { some: { groupVersion: { not: null } } } },
                ],
            },
            select: { tenantId: true },
        });
        if (memberships.length === 0) return;
        const { syncModuleRoleFromGroups } = await import('@/app-layer/usecases/module-roles-from-groups');
        for (const { tenantId } of memberships) {
            // Each workspace decides in a transaction of its own; one that
            // fails is reported and the others are still asked.
            await syncModuleRoleFromGroups({
                tenantId,
                userId: input.userId,
                aadGroups: input.aadGroups,
                source: { kind: 'SIGN_IN', directoryId: input.signInDirectoryId, email: input.signInEmail },
            }).catch((err: unknown) => report(err, tenantId));
        }
    } catch (err) {
        report(err);
    }
}
