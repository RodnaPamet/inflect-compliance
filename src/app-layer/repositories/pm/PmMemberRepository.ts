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
 * the inflect role, a confined role none, but a project's guest is GUEST).
 *
 * Whoever may be named, asked or told is asked for with THE PROJECT it is about
 * (8.4a), because a private project's records may name nobody who cannot open
 * them: `projectId`, or null for what belongs to no project (a goal, a list of the
 * workspace, a person's own week). Several projects at once: `activeSight`, asked
 * item by item. `tests/guards/pm-project-people.test.ts` holds that, and names
 * every caller that says null. The names of people a record names already
 * (`contactsOf`, `partiesOf`) choose nobody, so they take no project.
 *
 * Where the organization buys Islestone by the seat, somebody without one can open none
 * of it (8.1d), so they are chosen nowhere either: neither offered nor accepted as a new
 * name, and neither asked nor told (`seated`). What names them already keeps them, and says
 * who they are, as it does of somebody deactivated (`listNamed`): a seat is given back in a
 * moment.
 */
import { Prisma, type Role } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import { pmPermissionsForRole, resolvePmRole, type PmModuleRole, type PmPermissionSet } from '@/lib/modules/pm/contract/roles';
import { peopleWithoutSeatInTx } from '@/lib/server/module-grants.server';
import type { RequestContext } from '@/app-layer/types';
import type { MemberAway } from '@/lib/pm/work-items/types';
import { peopleWhoSee, seesProject, sightOf, type OfProjects, type ProjectViewer, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { readsStatusReports, writesStatusReports } from '@/app-layer/policies/pm/status-report';

/** At most this many members a picker reads (Islestone's `MEMBERSHIP_SCAN_CAP`). */
const NAMEABLE_TAKE = 5000;

/** A person of the Workload page (A21). */
export interface WorkloadPersonRecord {
    userId: string;
    name: string | null;
    active: boolean;
    /** Not `active` for want of a seat, their membership being ACTIVE (8.1d). */
    withoutSeat?: true;
}

/** Somebody the module's pages name: `away` says why they are offered for nothing new. */
export interface NamedMember {
    id: string;
    name: string | null;
    email: string;
    image: string | null;
    away?: Exclude<MemberAway, 'NOT_SAID'>;
}

/** Whom a workload read is about: every ACTIVE member with a seat, or these; the others among `holders`; `anyStatus` whatever their status. */
export interface WorkloadPeopleQuery {
    active: 'all' | readonly string[];
    holders?: readonly string[];
    anyStatus?: readonly string[];
}

export class PmMemberRepository {
    /** Of `userIds`, the ACTIVE members who see the project, each membership locked `FOR KEY SHARE`. */
    static async lockActiveUserIds(db: PrismaTx, ctx: RequestContext, projectId: OfProjects, userIds: readonly string[]): Promise<Set<string>> {
        return whoSeeAmong(db, ctx, projectId, userIds, true);
    }

    /**
     * The same answer, read without a lock (A7c1: a template's use context,
     * read before the rows a create locks; the create locks each person it
     * then names in its own order).
     */
    static async activeUserIds(db: PrismaTx, ctx: RequestContext, projectId: string | null, userIds: readonly string[]): Promise<Set<string>> {
        return whoSeeAmong(db, ctx, projectId, userIds, false);
    }

    /** Of `userIds`, the ACTIVE members who see the project and whose module role holds what `may` asks (A12b: who a bell about a request may reach). */
    static async activeUserIdsWho(db: PrismaTx, ctx: RequestContext, projectId: string | null, userIds: readonly string[], may: (p: PmPermissionSet) => boolean): Promise<Set<string>> {
        return whoSeeAmong(db, ctx, projectId, userIds, false, may);
    }

    /** Each ACTIVE member among `userIds` whose module role holds what `may` asks, with the projects they see (8.4a): for news of several projects, asked per record with `seesProject`. */
    static async activeSight(db: PrismaTx, ctx: RequestContext, userIds: readonly string[], may: (p: PmPermissionSet) => boolean = () => true): Promise<ReadonlyMap<string, ProjectVisibility>> {
        const members = await activeAmong(db, ctx, userIds, false);
        return sightOf(db, ctx.tenantId, members.filter((m) => may(pmPermissionsForRole(m.role))));
    }

    /** Every ACTIVE guest of the workspace, in whatever project (8.4g): whom a move or a clean-up asks about beside the workspace's own people. */
    static async guests(db: PrismaTx, ctx: RequestContext): Promise<Array<ProjectViewer & { name: string | null; email: string }>> {
        const rows = await db.tenantMembership.findMany({
            where: { tenantId: ctx.tenantId, status: 'ACTIVE', role: { equals: 'PROJECT_GUEST' } },
            orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
            take: NAMEABLE_TAKE,
            select: { userId: true, user: { select: { name: true, email: true } } },
        });
        return rows.map((r) => ({ userId: r.userId, role: resolvePmRole(null, 'PROJECT_GUEST'), name: r.user.name?.trim() || null, email: r.user.email }));
    }

    /**
     * Of `userIds`, the ACTIVE members who may read a page of `projectId`
     * (null: a workspace page): their module role holds `pm_pages.view` and they
     * see the project (A26a; Islestone's `pageMentionableAmong`, its decision 342).
     * `lock` reads each membership `FOR KEY SHARE`, before a row that names it.
     */
    static async pageReadersAmong(db: PrismaTx, ctx: RequestContext, projectId: string | null, userIds: readonly string[], lock: boolean): Promise<Set<string>> {
        return whoSeeAmong(db, ctx, projectId, userIds, lock, (p) => p.pm_pages.view);
    }

    /**
     * Of `userIds`, the ACTIVE members who read the checklists of `projectId`: their
     * module role holds `pm_checklists.view` and they see the project (A33a: who may be
     * named to sign a section off). `lock` reads each membership `FOR KEY SHARE`.
     */
    static async checklistReadersAmong(db: PrismaTx, ctx: RequestContext, projectId: string, userIds: readonly string[], lock: boolean): Promise<Set<string>> {
        return whoSeeAmong(db, ctx, projectId, userIds, lock, (p) => p.pm_checklists.view);
    }

    /**
     * Of `userIds`, the ACTIVE members who may write the status reports of
     * `projectId` (7.4b: who may be named to). `lock` reads each membership `FOR
     * KEY SHARE`, before a row that names them.
     */
    static async statusReportWritersAmong(db: PrismaTx, ctx: RequestContext, projectId: string, userIds: readonly string[], lock: boolean): Promise<Set<string>> {
        return whoSeeAmong(db, ctx, projectId, userIds, lock, writesStatusReports);
    }

    /** Of `userIds`, the ACTIVE members who may read the status reports of `projectId` now (7.4c: whom a filed one may be sent to). */
    static async statusReportReadersAmong(db: PrismaTx, ctx: RequestContext, projectId: string, userIds: readonly string[]): Promise<Set<string>> {
        return whoSeeAmong(db, ctx, projectId, userIds, false, readsStatusReports);
    }

    /**
     * The ACTIVE members who see the project and whose module role holds what `may`
     * asks, Owners before the rest, at most `take` (A20a: who hears of a submitted
     * timesheet when no recipient list is named).
     */
    static async holdersOf(db: PrismaTx, ctx: RequestContext, projectId: string | null, may: (p: PmPermissionSet) => boolean, take: number): Promise<string[]> {
        const holders = await holdersFirstOwners(db, ctx, may);
        const see = await peopleWhoSee(db, ctx.tenantId, projectId, holders);
        return holders.filter((h) => see.has(h.userId)).slice(0, take).map((h) => h.userId);
    }

    /** The same people for news of several projects (8.4a): each with the projects they see, asked per record with `seesProject`. */
    static async sightOfHolders(db: PrismaTx, ctx: RequestContext, may: (p: PmPermissionSet) => boolean, take: number): Promise<ReadonlyMap<string, ProjectVisibility>> {
        return sightOf(db, ctx.tenantId, (await holdersFirstOwners(db, ctx, may)).slice(0, take));
    }

    /** Whether `userId` is an ACTIVE member with any role in the module, their membership locked `FOR KEY SHARE` (A12e: before a row about themselves). */
    static async lockMembership(db: PrismaTx, ctx: RequestContext, userId: string): Promise<boolean> {
        return (await activeAmong(db, ctx, [userId], true)).length === 1;
    }

    /**
     * These people with their role in the module, null for one who has none or is no
     * member any more, whatever their membership's status (8.4d: who of those a
     * project names still sees it; somebody deactivated is asked as if they were back).
     */
    static async viewersAmong(db: PrismaTx, ctx: RequestContext, userIds: readonly string[]): Promise<ProjectViewer[]> {
        const roles = new Map((await membersAmong(db, ctx, userIds, { lock: false, anyStatus: true })).map((m) => [m.userId, m.role]));
        return [...new Set(userIds)].map((userId) => ({ userId, role: roles.get(userId) ?? null }));
    }

    /** Of these people, named somewhere already, those Islestone is closed to for want of a seat (8.1d). A guest, who needs none, is not asked about. */
    static async withoutSeat(db: PrismaTx, ctx: RequestContext, userIds: readonly string[]): Promise<ReadonlySet<string>> {
        return peopleWithoutSeatInTx(db, ctx.tenantId, 'PM', userIds);
    }

    /** Of `userIds`, the ACTIVE members of the workspace's own whom nothing but a seat keeps out of Islestone (8.1d). */
    static async lackOnlyASeat(db: PrismaTx, ctx: RequestContext, userIds: readonly string[]): Promise<ReadonlySet<string>> {
        const away = await PmMemberRepository.withoutSeat(db, ctx, userIds);
        if (away.size === 0) return away;
        return new Set((await membersAmong(db, ctx, [...away], { lock: false, anyStatus: false })).flatMap((m) => (m.role === 'GUEST' ? [] : [m.userId])));
    }

    /** The same people, each membership locked `FOR KEY SHARE`: whom a review step goes on naming though they cannot be asked today, since a seat comes back. */
    static async lockLackingOnlyASeat(db: PrismaTx, ctx: RequestContext, userIds: readonly string[]): Promise<ReadonlySet<string>> {
        return PmMemberRepository.lockMembers(db, ctx, [...(await PmMemberRepository.lackOnlyASeat(db, ctx, userIds))]);
    }

    /** The same of whoever signs in with the address of this lookup hash (8.1d): an email that waits to leave knows its reader by no more. */
    static async lacksOnlyASeatAt(db: PrismaTx, ctx: RequestContext, emailHash: string): Promise<boolean> {
        const member = await db.tenantMembership.findFirst({ where: { tenantId: ctx.tenantId, status: 'ACTIVE', user: { emailHash } }, select: { userId: true } });
        return member !== null && (await PmMemberRepository.lackOnlyASeat(db, ctx, [member.userId])).size > 0;
    }

    /**
     * Of `userIds`, those with a membership here, whatever its status, their role or their
     * seat, each locked `FOR KEY SHARE` (8.1d): whom a form names already, and lets stay when
     * they may not be chosen any more. A removal in flight is waited for, and seen.
     */
    static async lockMembers(db: PrismaTx, ctx: RequestContext, userIds: readonly string[]): Promise<ReadonlySet<string>> {
        const unique = [...new Set(userIds)];
        if (unique.length === 0) return new Set();
        const rows = await db.$queryRaw<Array<{ userId: string }>>`
            SELECT m."userId" FROM "TenantMembership" m
             WHERE m."tenantId" = ${ctx.tenantId} AND m."userId" = ANY(${unique}::text[])
             ORDER BY m."userId" FOR KEY SHARE OF m`;
        return new Set(rows.map((r) => r.userId));
    }

    /** Of `userIds`, each member's name and address, for a bell or an email to them or about what they did (A12d, A12e). */
    static async contactsOf(db: PrismaTx, ctx: RequestContext, userIds: readonly string[]): Promise<Map<string, { name: string | null; email: string; active: boolean }>> {
        const unique = [...new Set(userIds)];
        if (unique.length === 0) return new Map();
        const members = await db.tenantMembership.findMany({
            where: { tenantId: ctx.tenantId, userId: { in: unique } },
            take: unique.length,
            select: { userId: true, status: true, user: { select: { name: true, email: true } } },
        });
        return new Map(members.map((m) => [m.userId, { name: m.user.name?.trim() || null, email: m.user.email, active: m.status === 'ACTIVE' }]));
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
     * with the projects they see, their role's keys and where to write to them (the
     * daily digest, A12e). `scanned` counts the memberships read, so a page of
     * people with no role is not taken for the last. A guest gets no digest
     * (8.4g): it speaks of all of somebody's work here, and what names a guest is
     * written to them at once.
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
        const people = await seated(db, ctx, members.flatMap((m) => {
            const role = resolvePmRole(pmRoleOf.get(m.userId) ?? null, m.customRole?.baseRole ?? m.role);
            return role === null || role === 'GUEST' ? [] : [{ userId: m.userId, name: m.user.name?.trim() || null, email: m.user.email, role, permissions: pmPermissionsForRole(role) }];
        }));
        const sight = await sightOf(db, ctx.tenantId, people);
        return {
            scanned: members.length,
            last: members.at(-1)?.userId ?? null,
            people: people.map((p) => ({ ...p, visibility: sight.get(p.userId)! })),
        };
    }

    /**
     * The people of the Workload page (A21; Islestone's
     * `WorkloadRepository.people`): members holding a role in the module that
     * sees its projects, never a Guest. A page of the workspace, so whose hours it
     * shows is no project's to say; which work it counts is the reader's
     * visibility. Those among `holders` who are DEACTIVATED, or have no seat (8.1d),
     * still hold open work, which shows as over and can be handed on. Oldest membership first, at most `take`; the
     * caller reads one past its limit and refuses above.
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
        const nameable = await peopleWhoSee(db, ctx.tenantId, null, members.map((m) => ({ userId: m.userId, role: resolvePmRole(pmRoleOf.get(m.userId) ?? null, m.customRole?.baseRole ?? m.role) })));
        const people = members.filter((m) => nameable.has(m.userId));
        const unseated = await PmMemberRepository.withoutSeat(db, ctx, people.flatMap((m) => (m.status === 'ACTIVE' ? [m.userId] : [])));
        const evenSo = new Set([...(query.holders ?? []), ...(query.anyStatus ?? [])]);
        return people
            .filter((m) => !unseated.has(m.userId) || evenSo.has(m.userId))
            .slice(0, take)
            .map((m) => ({ userId: m.userId, name: m.user.name?.trim() || null, active: m.status === 'ACTIVE' && !unseated.has(m.userId), ...(unseated.has(m.userId) && { withoutSeat: true as const }) }));
    }

    /**
     * The members a picker offers (Islestone's `GET /users/assignable`): the
     * ACTIVE members who see the project, oldest first, with what a picker shows.
     * Bounded; a workspace past the bound offers its first.
     */
    static async listNameable(db: PrismaTx, ctx: RequestContext, projectId: OfProjects) {
        return (await PmMemberRepository.roster(db, ctx, projectId)).map((m) => m.user);
    }

    /**
     * Whoever the module's pages may name: the members a picker offers when no project is
     * asked about, then those without a seat, then the deactivated, each marked `away`. A
     * page names by this list whoever a record names, so nobody who still has work here
     * reads as nobody, or as a former member. Of somebody deactivated it gives the name
     * alone. No guest is on it: which project they are in is not everybody's to know.
     * Who may be chosen is `listNameable`, and the public API's list and an agent's is
     * `roster`: neither holds anybody who is away.
     */
    static async listNamed(db: PrismaTx, ctx: RequestContext): Promise<NamedMember[]> {
        const members = (await membersOf(db, ctx, ['ACTIVE', 'DEACTIVATED'])).filter((m) => m.role !== 'GUEST');
        const here = members.filter((m) => m.status === 'ACTIVE');
        const gone = members.filter((m) => m.status === 'DEACTIVATED');
        const without = await PmMemberRepository.withoutSeat(db, ctx, here.map((m) => m.userId));
        return [
            ...here.filter((m) => !without.has(m.userId)).map((m) => m.user),
            ...here.filter((m) => without.has(m.userId)).map((m) => ({ ...m.user, away: 'NO_SEAT' as const })),
            ...gone.map((m) => ({ id: m.userId, name: m.user.name, email: '', image: null, away: 'DEACTIVATED' as const })),
        ];
    }

    /**
     * The people of these projects as a guest knows them (8.4f): the ACTIVE members who
     * see one and whom something in it names. Never the workspace's other members, and
     * a name with no address and no picture beside it: a guest is of another company.
     * `away`: they have no seat, so they are named and not offered (8.1d).
     */
    static async namedIn(db: PrismaTx, ctx: RequestContext, projectIds: readonly string[]): Promise<Array<{ id: string; name: string | null; away: boolean }>> {
        if (projectIds.length === 0) return [];
        const of = Prisma.sql`"tenantId" = ${ctx.tenantId} AND "projectId" = ANY(${[...projectIds]}::text[])`;
        const rows = await db.$queryRaw<Array<{ userId: string }>>`
            WITH item AS (SELECT "id", "assigneeId", "waitingOnUserId", "createdByUserId" FROM "pm"."WorkItem" WHERE ${of} AND "deletedAt" IS NULL),
                 page AS (SELECT "id", "createdByUserId" FROM "pm"."Page" WHERE ${of} AND "deletedAt" IS NULL),
                 record AS (SELECT "id", "startedByUserId", "completedByUserId", "cancelledByUserId" FROM "pm"."ChecklistRecord" WHERE ${of}),
                 said AS (
                     SELECT c."id", c."authorUserId" FROM "pm"."PmComment" c JOIN item i ON i."id" = c."workItemId" WHERE c."tenantId" = ${ctx.tenantId} AND c."deletedAt" IS NULL
                     UNION ALL
                     SELECT c."id", c."authorUserId" FROM "pm"."PmComment" c JOIN page p ON p."id" = c."pageId" WHERE c."tenantId" = ${ctx.tenantId} AND c."deletedAt" IS NULL)
            SELECT DISTINCT n."userId" FROM (
                SELECT "userId" FROM "pm"."ProjectMember" WHERE ${of}
                UNION ALL SELECT "assigneeId" FROM item
                UNION ALL SELECT "waitingOnUserId" FROM item
                UNION ALL SELECT "createdByUserId" FROM item
                UNION ALL SELECT "createdByUserId" FROM page
                UNION ALL SELECT "authorUserId" FROM said
                UNION ALL SELECT m."mentionedUserId" FROM "pm"."Mention" m JOIN item i ON i."id" = m."workItemId" WHERE m."tenantId" = ${ctx.tenantId}
                UNION ALL SELECT m."mentionedUserId" FROM "pm"."Mention" m JOIN page p ON p."id" = m."pageId" WHERE m."tenantId" = ${ctx.tenantId}
                UNION ALL SELECT "userId" FROM "pm"."CustomFieldValue" WHERE ${of}
                UNION ALL SELECT "startedByUserId" FROM record
                UNION ALL SELECT "completedByUserId" FROM record
                UNION ALL SELECT "cancelledByUserId" FROM record
                UNION ALL SELECT s."signerUserId" FROM "pm"."ChecklistSignOff" s JOIN record r ON r."id" = s."recordId" WHERE s."tenantId" = ${ctx.tenantId}
                UNION ALL SELECT s."signedByUserId" FROM "pm"."ChecklistSignOff" s JOIN record r ON r."id" = s."recordId" WHERE s."tenantId" = ${ctx.tenantId}
                UNION ALL SELECT c."recordedByUserId" FROM "pm"."CheckResult" c JOIN record r ON r."id" = c."recordId" WHERE c."tenantId" = ${ctx.tenantId}
                UNION ALL SELECT "filedByUserId" FROM "pm"."StatusReport" WHERE ${of} AND "filedAt" IS NOT NULL
            ) n WHERE n."userId" IS NOT NULL`;
        // Somebody without a seat is named all the same: what they did here stays theirs.
        const members = await membersAmong(db, ctx, rows.map((r) => r.userId), { lock: false, anyStatus: false });
        const sight = await sightOf(db, ctx.tenantId, members, projectIds);
        const theirs = members.filter((m) => projectIds.some((id) => seesProject(sight.get(m.userId), id))).map((m) => m.userId);
        if (theirs.length === 0) return [];
        const without = await PmMemberRepository.withoutSeat(db, ctx, members.flatMap((m) => (m.role === 'GUEST' ? [] : [m.userId])));
        const named = await db.tenantMembership.findMany({
            where: { tenantId: ctx.tenantId, userId: { in: theirs } },
            orderBy: { createdAt: 'asc' },
            take: theirs.length,
            select: { userId: true, user: { select: { name: true } } },
        });
        return named.map((m) => ({ id: m.userId, name: m.user.name?.trim() || null, away: without.has(m.userId) }));
    }

    /**
     * The members a project's records may name (ACTIVE, and they see it) whose sign-in
     * address hashes to one of `hashes`: an import's suggestions for the people a file names (A39a;
     * Islestone's decision 728: an exact address only, never a name).
     */
    static async nameableByEmailHashes(db: PrismaTx, ctx: RequestContext, projectId: string | null, hashes: readonly string[]): Promise<Map<string, string>> {
        const unique = [...new Set(hashes)];
        if (unique.length === 0) return new Map();
        const rows = await db.tenantMembership.findMany({
            where: { tenantId: ctx.tenantId, status: 'ACTIVE', user: { emailHash: { in: unique } } },
            take: unique.length,
            select: { userId: true, user: { select: { emailHash: true } } },
        });
        const nameable = await whoSeeAmong(db, ctx, projectId, rows.map((r) => r.userId), false);
        return new Map(rows.flatMap((r) => (r.user.emailHash && nameable.has(r.userId) ? [[r.user.emailHash, r.userId] as const] : [])));
    }

    /** Those same members a picker offers, each with their resolved role in the module (the public API's roster, A37b). */
    static async roster(db: PrismaTx, ctx: RequestContext, projectId: OfProjects) {
        const members = await seated(db, ctx, await membersOf(db, ctx, ['ACTIVE']));
        const see = await peopleWhoSee(db, ctx.tenantId, projectId, members);
        return members.filter((m) => see.has(m.userId)).map(({ user, role }) => ({ user, role }));
    }
}

/** The members of these statuses who hold a role in the module, the active ones first and each group oldest first, with what a picker shows. */
async function membersOf(db: PrismaTx, ctx: RequestContext, statuses: ReadonlyArray<'ACTIVE' | 'DEACTIVATED'>) {
    const memberships = await db.tenantMembership.findMany({
        where: { tenantId: ctx.tenantId, status: { in: [...statuses] } },
        // As the statuses are declared: ACTIVE stands before DEACTIVATED.
        orderBy: [{ status: 'asc' }, { createdAt: 'asc' }],
        take: NAMEABLE_TAKE * statuses.length,
        select: {
            userId: true,
            status: true,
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
    return memberships.flatMap((m) => {
        const role = resolvePmRole(pmRoleOf.get(m.userId) ?? null, m.customRole?.baseRole ?? m.role);
        return role === null ? [] : [{ userId: m.userId, user: m.user, role, status: m.status }];
    });
}

/**
 * Of these members, those Islestone is open to: where it is bought by the seat, the ones
 * who hold a seat, and the guests, who need none (8.1d). Read from nothing while Islestone
 * is not sold by the seat.
 */
async function seated<T extends { userId: string; role: PmModuleRole }>(db: PrismaTx, ctx: RequestContext, members: readonly T[]): Promise<T[]> {
    const without = await PmMemberRepository.withoutSeat(db, ctx, members.flatMap((m) => (m.role === 'GUEST' ? [] : [m.userId])));
    return members.filter((m) => !without.has(m.userId));
}

/** The ACTIVE members whose module role holds what `may` asks, Owners before the rest, each group oldest first. */
async function holdersFirstOwners(db: PrismaTx, ctx: RequestContext, may: (p: PmPermissionSet) => boolean): Promise<Array<ProjectViewer & { role: PmModuleRole }>> {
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
    const holders = await seated(db, ctx, members.flatMap((m) => {
        const role = resolvePmRole(pmRoleOf.get(m.userId) ?? null, m.customRole?.baseRole ?? m.role);
        return role !== null && may(pmPermissionsForRole(role)) ? [{ userId: m.userId, role }] : [];
    }));
    return [...holders.filter((h) => h.role === 'OWNER'), ...holders.filter((h) => h.role !== 'OWNER')];
}

/** Of `userIds`, the ACTIVE members who see the project, whose module role holds what `may` asks. */
async function whoSeeAmong(db: PrismaTx, ctx: RequestContext, projectId: OfProjects, userIds: readonly string[], lock: boolean, may: (p: PmPermissionSet) => boolean = () => true): Promise<Set<string>> {
    const members = await activeAmong(db, ctx, userIds, lock);
    return peopleWhoSee(db, ctx.tenantId, projectId, members.filter((m) => may(pmPermissionsForRole(m.role))));
}

/** The ACTIVE members among `userIds` who hold a role in the module, and a seat where it is bought by the seat, with their role. */
const activeAmong = async (db: PrismaTx, ctx: RequestContext, userIds: readonly string[], lock: boolean) => seated(db, ctx, await membersAmong(db, ctx, userIds, { lock, anyStatus: false }));

async function membersAmong(db: PrismaTx, ctx: RequestContext, userIds: readonly string[], { lock, anyStatus }: { lock: boolean; anyStatus: boolean }): Promise<Array<ProjectViewer & { role: PmModuleRole }>> {
    const unique = [...new Set(userIds)];
    if (unique.length === 0) return [];
    // The memberships first (locked when asked); then their module roles through the
    // delegate (the role table is never named in raw SQL: it has one writer).
    const rows = await db.$queryRaw<Array<{ userId: string; role: Role; baseRole: Role | null }>>`
        SELECT m."userId", m."role", c."baseRole"
          FROM "TenantMembership" m
          LEFT JOIN "TenantCustomRole" c ON c."id" = m."customRoleId" AND c."tenantId" = m."tenantId"
         WHERE m."tenantId" = ${ctx.tenantId}
           AND m."userId" = ANY(${unique}::text[])
           ${anyStatus ? Prisma.empty : Prisma.sql`AND m."status" = 'ACTIVE'`}
         ORDER BY m."userId"
           ${lock ? Prisma.sql`FOR KEY SHARE OF m` : Prisma.empty}`;
    if (rows.length === 0) return [];
    const stored = await db.tenantModuleRole.findMany({
        where: { tenantId: ctx.tenantId, module: 'PM', userId: { in: rows.map((r) => r.userId) } },
        select: { userId: true, role: true },
    });
    const pmRoleOf = new Map(stored.map((r) => [r.userId, r.role]));
    return rows.flatMap((row) => {
        const role = resolvePmRole(pmRoleOf.get(row.userId) ?? null, row.baseRole ?? row.role);
        return role === null ? [] : [{ userId: row.userId, role }];
    });
}
