/**
 * WHAT WAS GIVEN TO A MEMBERSHIP ENDS WITH IT.
 *
 * Three things are given to one member by a person allowed to give them, and
 * no role brings them: restricted access (payroll, bank, treasury), a line of
 * defence, and a role within a module. They belong to the membership they were
 * given to. So:
 *
 *   - whatever ENDS a membership and keeps the row (the members page, the
 *     directory, an access review, the removal of the workspace) clears all
 *     three in the same transaction, after its status write has locked the row
 *     (`clearStandingInTx`);
 *   - whatever DELETES the row takes them with it, and reads them first
 *     (`readStandingInTx`);
 *   - whatever BRINGS BACK a membership clears them again: a grant that
 *     overtook the end, or a membership ended before this rule, still holds
 *     something. The person returns with what the act says and nothing else;
 *   - the audit row of the act names what was cleared
 *     (`standingClearedDetails`), so an owner can give it again on purpose.
 *
 * Each is cleared by a function in its own one-writer file, which can only
 * clear. This module adds no authority: the act it is part of was decided by
 * its caller.
 *
 * AN AUDITOR AGENT'S OWNER. An auditor agent is independent only while its
 * owner is an active, second-line member. A caller that ends a membership
 * therefore takes the independence lock FIRST in its transaction
 * (`lockAuditorIndependence`, before the owner lock and any row), and calls
 * `reportAuditorsOfEndedMembersInTx` after its writes, which raises the same
 * finding a changed line raises. It never refuses the act, and never suspends
 * the auditor.
 *
 * `tests/guards/ended-membership-clears-its-standing.test.ts` lists every file
 * that ends a membership.
 */
import type { LineOfDefence, Prisma, TenantModuleRole } from '@prisma/client';

import { runWithAuditContext } from '@/lib/audit-context';
import type { PrismaTx } from '@/lib/db-context';
import { buildSystemContext } from '../context-system';
import type { RequestContext } from '../types';
import { lockAuditorIndependenceAcross, reconcileAuditorIndependenceInTx } from './auditor-independence';
import { clearLinesOfDefenceInTx } from './membership-line-of-defence';
import { clearRestrictedAccessInTx, HOLDS_RESTRICTED_ACCESS } from './membership-restricted-access';
import { clearModuleRolesInTx } from './module-roles';

/** What one membership held. */
export interface HeldStanding {
    readonly tenantId: string;
    readonly userId: string;
    readonly restrictedAccess: readonly string[];
    readonly lineOfDefence: LineOfDefence | null;
    readonly moduleRoles: ReadonlyArray<Pick<TenantModuleRole, 'module' | 'role'>>;
}

/**
 * The memberships in `scope` that hold any of the three; one that holds none
 * is left out. Without a `userId` the scope is the whole workspace.
 */
export async function readStandingInTx(
    db: Pick<PrismaTx, 'tenantMembership'>,
    scope: { tenantId: string | { in: string[] }; userId?: string },
): Promise<HeldStanding[]> {
    return db.tenantMembership.findMany({
        where: {
            ...scope,
            OR: [HOLDS_RESTRICTED_ACCESS, { lineOfDefence: { not: null } }, { moduleRoles: { some: {} } }],
        },
        select: {
            tenantId: true,
            userId: true,
            restrictedAccess: true,
            lineOfDefence: true,
            moduleRoles: { select: { module: true, role: true }, orderBy: { module: 'asc' } },
        },
        orderBy: [{ tenantId: 'asc' }, { userId: 'asc' }],
    });
}

/** Clear all three for one member, or for the whole workspace, and say what was cleared. */
export async function clearStandingInTx(
    db: Pick<PrismaTx, 'tenantMembership' | 'tenantModuleRole'>,
    scope: { tenantId: string; userId?: string },
): Promise<HeldStanding[]> {
    const held = await readStandingInTx(db, scope);
    const holding = (has: (s: HeldStanding) => boolean) => held.filter(has).map((s) => s.userId);
    await clearRestrictedAccessInTx(db, scope.tenantId, holding((s) => s.restrictedAccess.length > 0));
    await clearLinesOfDefenceInTx(db, scope.tenantId, holding((s) => s.lineOfDefence !== null));
    await clearModuleRolesInTx(db, scope.tenantId, holding((s) => s.moduleRoles.length > 0));
    return held;
}

/** What an audit row says was cleared: codes only. `null` when nothing was held. */
export function clearedCodes(held: HeldStanding | undefined) {
    if (!held) return null;
    const { restrictedAccess, lineOfDefence, moduleRoles } = held;
    return { restrictedAccess, lineOfDefence, moduleRoles };
}

/** The same as a member of `detailsJson`, absent when nothing was held. */
export function standingClearedDetails(held: HeldStanding | undefined): Record<string, unknown> {
    const standingCleared = clearedCodes(held);
    return standingCleared ? { standingCleared } : {};
}

/**
 * Raise the independence finding for every auditor agent owned by a member
 * whose line of defence has just ended. After the write that ended it, under
 * the lock the caller took first. One tenant: `ctx`'s.
 */
export async function reportAuditorsOfEndedMembersInTx(
    db: PrismaTx,
    ctx: RequestContext,
    held: readonly HeldStanding[],
): Promise<void> {
    const ownerUserIds = held.filter((s) => s.lineOfDefence !== null).map((s) => s.userId);
    if (ownerUserIds.length === 0) return;
    await reconcileAuditorIndependenceInTx(db, ctx, { trigger: 'OWNER_MEMBERSHIP_ENDED', ownerUserIds });
}

/**
 * What one person holds in each workspace of an organization, before an act of
 * the organization ends any of those memberships. Takes the independence lock
 * of every one of them first, so call it before the transaction locks a
 * workspace's owners or writes a membership.
 */
export async function readOrgStandingInTx(
    db: Prisma.TransactionClient,
    organizationId: string,
    userId: string,
): Promise<ReadonlyMap<string, HeldStanding>> {
    const memberships = await db.tenantMembership.findMany({
        where: { userId, OR: [{ tenant: { organizationId } }, { provisionedByOrgId: organizationId }] },
        select: { tenantId: true },
    });
    const tenantIds = memberships.map((m) => m.tenantId);
    if (tenantIds.length === 0) return new Map();
    await lockAuditorIndependenceAcross(db, tenantIds);
    const held = await readStandingInTx(db, { tenantId: { in: tenantIds }, userId });
    return new Map(held.map((s) => [s.tenantId, s]));
}

/**
 * `reportAuditorsOfEndedMembersInTx` for an act of the organization, which has
 * no workspace context of its own: each finding is raised in its workspace, by
 * the platform, and encrypted under that workspace's key.
 */
export async function reportAuditorsAcrossInTx(
    db: PrismaTx,
    requestId: string,
    ended: readonly HeldStanding[],
): Promise<void> {
    for (const held of ended) {
        if (held.lineOfDefence === null) continue;
        const ctx = buildSystemContext({ tenantId: held.tenantId, job: 'membership-end', requestId });
        await runWithAuditContext({ tenantId: held.tenantId, requestId, source: 'system' }, () =>
            reportAuditorsOfEndedMembersInTx(db, ctx, [held]),
        );
    }
}
