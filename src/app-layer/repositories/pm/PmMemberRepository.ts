/**
 * The people a PM write names (Islestone module A2; Islestone's
 * `MembershipRepository.lockActiveUserIds`, same licensor).
 *
 * A person a work item names (its assignee, later whom it waits on) is an
 * ACTIVE member of the workspace who holds a role in the module that sees
 * its projects, their membership read `FOR KEY SHARE` for the rest of the
 * transaction (Islestone's issue #113, owner decision 280): a member's
 * removal past its membership lock is waited for and the person refused, a
 * 400, never the key's P2003. The module role is resolved as every request
 * context resolves it (`resolvePmRole`: the stored row, else the default from
 * the inflect role, a confined role none).
 */
import { Prisma, type Role } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import { pmPermissionsForRole, resolvePmRole, type PmModuleRole, type PmPermissionSet } from '@/lib/modules/pm/contract/roles';
import type { RequestContext } from '@/app-layer/types';
import { resolveProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { readsStatusReports, writesStatusReports } from '@/app-layer/policies/pm/status-report';

/** The module roles a work item may name: every role that sees the projects. */
const NAMEABLE_ROLES: ReadonlySet<string> = new Set(['OWNER', 'ADMIN', 'MEMBER', 'VIEWER']);

/** At most this many members a picker reads (Islestone's `MEMBERSHIP_SCAN_CAP`). */
const NAMEABLE_TAKE = 5000;

/** A person of the Workload page (A21). */
export interface WorkloadPersonRecord {
    userId: string;
    name: string | null;
    active: boolean;
}

/** Whom a workload read is about: every ACTIVE member, or these; the DEACTIVATED among `holders`; `anyStatus` whatever their status. */
export interface WorkloadPeopleQuery {
    active: 'all' | readonly string[];
    holders?: readonly string[];
    anyStatus?: readonly string[];
}

export class PmMemberRepository {
    /** Of `userIds`, the ACTIVE members holding a nameable module role, each membership locked `FOR KEY SHARE`. */
    static async lockActiveUserIds(db: PrismaTx, ctx: RequestContext, userIds: readonly string[]): Promise<Set<string>> {
        return nameableAmong(db, ctx, userIds, true);
    }

    /**
     * The same answer, read without a lock (A7c1: a template's use context,
     * read before the rows a create locks; the create locks each person it
     * then names in its own order).
     */
    static async activeUserIds(db: PrismaTx, ctx: RequestContext, userIds: readonly string[]): Promise<Set<string>> {
        return nameableAmong(db, ctx, userIds, false);
    }

    /** Of `userIds`, the ACTIVE members whose module role holds what `may` asks (A12b: who a bell about a request may reach). */
    static async activeUserIdsWho(db: PrismaTx, ctx: RequestContext, userIds: readonly string[], may: (p: PmPermissionSet) => boolean): Promise<Set<string>> {
        return activeAmong(db, ctx, userIds, false, (role) => may(pmPermissionsForRole(role)));
    }

    /**
     * Of `userIds`, the ACTIVE members who may read a page of `projectId`
     * (null: a workspace page): their module role holds `pm_pages.view` and sees
     * the project (A26a; Islestone's `pageMentionableAmong`, its decision 342).
     * `lock` reads each membership `FOR KEY SHARE`, before a row that names it.
     */
    static async pageReadersAmong(db: PrismaTx, ctx: RequestContext, projectId: string | null, userIds: readonly string[], lock: boolean): Promise<Set<string>> {
        return activeAmong(db, ctx, userIds, lock, (role) => {
            if (!pmPermissionsForRole(role).pm_pages.view) return false;
            if (projectId === null) return true;
            const v = resolveProjectVisibility({ moduleRoles: { PM: role } });
            return v.kind === 'ALL' || v.projectIds.includes(projectId);
        });
    }

    /**
     * Of `userIds`, the ACTIVE members who read the checklists of `projectId`: their
     * module role holds `pm_checklists.view` and sees the project (A33a: who may be
     * named to sign a section off). `lock` reads each membership `FOR KEY SHARE`.
     */
    static async checklistReadersAmong(db: PrismaTx, ctx: RequestContext, projectId: string, userIds: readonly string[], lock: boolean): Promise<Set<string>> {
        return activeAmong(db, ctx, userIds, lock, (role) => {
            if (!pmPermissionsForRole(role).pm_checklists.view) return false;
            const v = resolveProjectVisibility({ moduleRoles: { PM: role } });
            return v.kind === 'ALL' || v.projectIds.includes(projectId);
        });
    }

    /**
     * Of `userIds`, the ACTIVE members who may write the status reports of
     * `projectId` (7.4b: who may be named to). `lock` reads each membership `FOR
     * KEY SHARE`, before a row that names them.
     */
    static async statusReportWritersAmong(db: PrismaTx, ctx: RequestContext, projectId: string, userIds: readonly string[], lock: boolean): Promise<Set<string>> {
        return activeAmong(db, ctx, userIds, lock, (role) => writesStatusReports(pmPermissionsForRole(role)) && roleSees(role, projectId));
    }

    /** Of `userIds`, the ACTIVE members who may read the status reports of `projectId` now (7.4c: whom a filed one may be sent to). */
    static async statusReportReadersAmong(db: PrismaTx, ctx: RequestContext, projectId: string, userIds: readonly string[]): Promise<Set<string>> {
        return activeAmong(db, ctx, userIds, false, (role) => readsStatusReports(pmPermissionsForRole(role)) && roleSees(role, projectId));
    }

    /**
     * The ACTIVE members whose module role holds what `may` asks, Owners
     * before the rest, at most `take` (A20a: who hears of a submitted timesheet
     * when no recipient list is named).
     */
    static async holdersOf(db: PrismaTx, ctx: RequestContext, may: (p: PmPermissionSet) => boolean, take: number): Promise<string[]> {
        const members = await db.tenantMembership.findMany({
            where: { tenantId: ctx.tenantId, status: 'ACTIVE' },
            orderBy: { createdAt: 'asc' },
            take: NAMEABLE_TAKE,
            select: { userId: true, role: true, customRole: { select: { baseRole: true } } },
        });
        const stored = members.length === 0 ? [] : await db.tenantModuleRole.findMany({
            where: { tenantId: ctx.tenantId, module: 'PM', userId: { in: members.map((m) => m.userId) } },
            select: { userId: true, role: true },
        });
        const pmRoleOf = new Map(stored.map((r) => [r.userId, r.role]));
        const holders = members.flatMap((m) => {
            const role = resolvePmRole(pmRoleOf.get(m.userId) ?? null, m.customRole?.baseRole ?? m.role);
            return role !== null && may(pmPermissionsForRole(role)) ? [{ userId: m.userId, owner: role === 'OWNER' }] : [];
        });
        return [...holders.filter((h) => h.owner), ...holders.filter((h) => !h.owner)].slice(0, take).map((h) => h.userId);
    }

    /** Whether `userId` is an ACTIVE member with any role in the module, their membership locked `FOR KEY SHARE` (A12e: before a row about themselves). */
    static async lockMembership(db: PrismaTx, ctx: RequestContext, userId: string): Promise<boolean> {
        return (await activeAmong(db, ctx, [userId], true, () => true)).has(userId);
    }

    /** Of `userIds`, each member's name and address, for a bell or an email to them or about what they did (A12d, A12e). */
    static async contactsOf(db: PrismaTx, ctx: RequestContext, userIds: readonly string[]): Promise<Map<string, { name: string | null; email: string }>> {
        const unique = [...new Set(userIds)];
        if (unique.length === 0) return new Map();
        const members = await db.tenantMembership.findMany({
            where: { tenantId: ctx.tenantId, userId: { in: unique } },
            take: unique.length,
            select: { userId: true, user: { select: { name: true, email: true } } },
        });
        return new Map(members.map((m) => [m.userId, { name: m.user.name?.trim() || null, email: m.user.email }]));
    }

    /** Of `userIds`, those who hold a membership in the workspace, of any status, with their name (A22b: whom work waited on; a person with none is a former member). */
    static async partiesOf(db: PrismaTx, ctx: RequestContext, userIds: readonly string[]): Promise<Map<string, { name: string | null; active: boolean }>> {
        const unique = [...new Set(userIds)];
        if (unique.length === 0) return new Map();
        const members = await db.tenantMembership.findMany({
            where: { tenantId: ctx.tenantId, userId: { in: unique } },
            take: unique.length,
            select: { userId: true, status: true, user: { select: { name: true } } },
        });
        return new Map(members.map((m) => [m.userId, { name: m.user.name?.trim() || null, active: m.status === 'ACTIVE' }]));
    }

    /**
     * One page of the ACTIVE members holding a role in the module, by user id,
     * with that role, its keys and where to write to them (the daily digest,
     * A12e). `scanned` counts the memberships read, so a page of people with no
     * role is not taken for the last.
     */
    static async rolePage(db: PrismaTx, ctx: RequestContext, afterUserId: string | null, take: number) {
        const members = await db.tenantMembership.findMany({
            where: { tenantId: ctx.tenantId, status: 'ACTIVE', ...(afterUserId ? { userId: { gt: afterUserId } } : {}) },
            orderBy: { userId: 'asc' },
            take,
            select: { userId: true, role: true, customRole: { select: { baseRole: true } }, user: { select: { name: true, email: true } } },
        });
        const stored = members.length === 0 ? [] : await db.tenantModuleRole.findMany({
            where: { tenantId: ctx.tenantId, module: 'PM', userId: { in: members.map((m) => m.userId) } },
            select: { userId: true, role: true },
        });
        const pmRoleOf = new Map(stored.map((r) => [r.userId, r.role]));
        return {
            scanned: members.length,
            last: members.at(-1)?.userId ?? null,
            people: members.flatMap((m) => {
                const role = resolvePmRole(pmRoleOf.get(m.userId) ?? null, m.customRole?.baseRole ?? m.role);
                if (role === null) return [];
                return [{ userId: m.userId, name: m.user.name?.trim() || null, email: m.user.email, role, permissions: pmPermissionsForRole(role) }];
            }),
        };
    }

    /**
     * The people of the Workload page (A21; Islestone's
     * `WorkloadRepository.people`): members holding a role in the module that
     * sees its projects, never a Guest. The DEACTIVATED among `holders` still
     * hold open work, which shows as over and can be handed on. Oldest
     * membership first, at most `take`; the caller reads one past its limit and
     * refuses above.
     */
    static async workloadPeople(db: PrismaTx, ctx: RequestContext, query: WorkloadPeopleQuery, take: number): Promise<WorkloadPersonRecord[]> {
        const or: Prisma.TenantMembershipWhereInput[] = [];
        if (query.active === 'all') or.push({ status: 'ACTIVE' });
        else if (query.active.length > 0) or.push({ status: 'ACTIVE', userId: { in: [...query.active] } });
        if (query.holders?.length) or.push({ status: 'DEACTIVATED', userId: { in: [...query.holders] } });
        if (query.anyStatus?.length) or.push({ userId: { in: [...query.anyStatus] } });
        if (or.length === 0) return [];
        const members = await db.tenantMembership.findMany({
            where: { tenantId: ctx.tenantId, OR: or },
            orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
            take: NAMEABLE_TAKE,
            select: { userId: true, status: true, role: true, customRole: { select: { baseRole: true } }, user: { select: { name: true } } },
        });
        const stored = members.length === 0 ? [] : await db.tenantModuleRole.findMany({
            where: { tenantId: ctx.tenantId, module: 'PM', userId: { in: members.map((m) => m.userId) } },
            select: { userId: true, role: true },
        });
        const pmRoleOf = new Map(stored.map((r) => [r.userId, r.role]));
        return members
            .filter((m) => {
                const role = resolvePmRole(pmRoleOf.get(m.userId) ?? null, m.customRole?.baseRole ?? m.role);
                return role !== null && NAMEABLE_ROLES.has(role);
            })
            .slice(0, take)
            .map((m) => ({ userId: m.userId, name: m.user.name?.trim() || null, active: m.status === 'ACTIVE' }));
    }

    /**
     * The members a picker offers (Islestone's `GET /users/assignable`): the
     * ACTIVE members holding a nameable module role, oldest first, with what a
     * picker shows. Bounded; a workspace past the bound offers its first.
     */
    static async listNameable(db: PrismaTx, ctx: RequestContext) {
        return (await PmMemberRepository.roster(db, ctx)).map((m) => m.user);
    }

    /**
     * The nameable members (ACTIVE, never a guest) whose sign-in address hashes to
     * one of `hashes`: an import's suggestions for the people a file names (A39a;
     * Islestone's decision 728: an exact address only, never a name).
     */
    static async nameableByEmailHashes(db: PrismaTx, ctx: RequestContext, hashes: readonly string[]): Promise<Map<string, string>> {
        const unique = [...new Set(hashes)];
        if (unique.length === 0) return new Map();
        const rows = await db.tenantMembership.findMany({
            where: { tenantId: ctx.tenantId, status: 'ACTIVE', user: { emailHash: { in: unique } } },
            take: unique.length,
            select: { userId: true, user: { select: { emailHash: true } } },
        });
        const nameable = await nameableAmong(db, ctx, rows.map((r) => r.userId), false);
        return new Map(rows.flatMap((r) => (r.user.emailHash && nameable.has(r.userId) ? [[r.user.emailHash, r.userId] as const] : [])));
    }

    /** The same members, each with their resolved role in the module (the public API's roster, A37b). */
    static async roster(db: PrismaTx, ctx: RequestContext) {
        const memberships = await db.tenantMembership.findMany({
            where: { tenantId: ctx.tenantId, status: 'ACTIVE' },
            orderBy: { createdAt: 'asc' },
            take: NAMEABLE_TAKE,
            select: {
                userId: true,
                role: true,
                customRole: { select: { baseRole: true } },
                user: { select: { id: true, name: true, email: true, image: true } },
            },
        });
        if (memberships.length === 0) return [];
        const stored = await db.tenantModuleRole.findMany({
            where: { tenantId: ctx.tenantId, module: 'PM', userId: { in: memberships.map((m) => m.userId) } },
            select: { userId: true, role: true },
        });
        const pmRoleOf = new Map(stored.map((r) => [r.userId, r.role]));
        return memberships
            .flatMap((m) => {
                const role = resolvePmRole(pmRoleOf.get(m.userId) ?? null, m.customRole?.baseRole ?? m.role);
                return role !== null && NAMEABLE_ROLES.has(role) ? [{ user: m.user, role }] : [];
            });
    }
}

/** Whether a module role sees a project. */
function roleSees(role: PmModuleRole, projectId: string): boolean {
    const v = resolveProjectVisibility({ moduleRoles: { PM: role } });
    return v.kind === 'ALL' || v.projectIds.includes(projectId);
}

function nameableAmong(db: PrismaTx, ctx: RequestContext, userIds: readonly string[], lock: boolean): Promise<Set<string>> {
    return activeAmong(db, ctx, userIds, lock, (role) => NAMEABLE_ROLES.has(role));
}

/** Of `userIds`, the ACTIVE members whose resolved module role `admits`. */
async function activeAmong(db: PrismaTx, ctx: RequestContext, userIds: readonly string[], lock: boolean, admits: (role: PmModuleRole) => boolean): Promise<Set<string>> {
    const unique = [...new Set(userIds)];
    if (unique.length === 0) return new Set();
    // The memberships first (locked when asked); then their module roles through the
    // delegate (the role table is never named in raw SQL: it has one writer).
    const rows = await db.$queryRaw<Array<{ userId: string; role: Role; baseRole: Role | null }>>`
        SELECT m."userId", m."role", c."baseRole"
          FROM "TenantMembership" m
          LEFT JOIN "TenantCustomRole" c ON c."id" = m."customRoleId" AND c."tenantId" = m."tenantId"
         WHERE m."tenantId" = ${ctx.tenantId}
           AND m."userId" = ANY(${unique}::text[])
           AND m."status" = 'ACTIVE'
         ORDER BY m."userId"
           ${lock ? Prisma.sql`FOR KEY SHARE OF m` : Prisma.empty}`;
    if (rows.length === 0) return new Set();
    const stored = await db.tenantModuleRole.findMany({
        where: { tenantId: ctx.tenantId, module: 'PM', userId: { in: rows.map((r) => r.userId) } },
        select: { userId: true, role: true },
    });
    const pmRoleOf = new Map(stored.map((r) => [r.userId, r.role]));
    const out = new Set<string>();
    for (const row of rows) {
        const role = resolvePmRole(pmRoleOf.get(row.userId) ?? null, row.baseRole ?? row.role);
        if (role !== null && admits(role)) out.add(row.userId);
    }
    return out;
}
