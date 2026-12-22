/**
 * Capacity and time off in the PM module (Islestone module A21a), against a real
 * database, as `app_user`:
 *
 *   - the catalogue: the CHECKs, the team link clearing its own column, the
 *     membership cascades, row-level security forced;
 *   - the type held apart: the three codes' ciphertexts have one length, a
 *     plaintext insert is refused, no audit row or bell holds the code, the
 *     read omits the key for a caller who may not see it;
 *   - capacity: the default, a member's rows from a Monday, a future change
 *     removed and one in effect kept, a deleted team falling back to the
 *     workspace's calendar;
 *   - time off: one row per person and date, versions (409 for the whole
 *     write), two writes of one date racing, another person's only with
 *     `pm_workload.manage`, a person only, the bell to the person when somebody
 *     else writes it, never mailed;
 *   - member removal taking capacity and time off with the membership, and a
 *     write racing it refused;
 *   - two-workspace isolation.
 *
 * Islestone's `tests/integration/workload.test.ts` (3.5a; its owner decisions 284
 * to 303), same licensor, on the module's tables, keys and contexts.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import type { RequestContext } from '@/app-layer/types';
import { listPmInbox } from '@/app-layer/usecases/pm/inbox';
import { updateMyPmNotificationPreferences } from '@/app-layer/usecases/pm/notification-preferences';
import { createTeam, deleteTeam } from '@/app-layer/usecases/pm/team';
import { listTimeOff, removeTimeOffDays, setTimeOffDays } from '@/app-layer/usecases/pm/time-off';
import { getMemberCapacity, getWorkloadSettings, listWorkloadMembers, removeMemberCapacity, setMemberCapacity, setWorkloadSettings } from '@/app-layer/usecases/pm/workload-capacity';
import { addWorkspaceHolidays, setWorkspaceWorkingCalendar } from '@/app-layer/usecases/pm/working-calendar';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { verifyAuditChain } from '@/lib/audit';
import { runInTenantContext } from '@/lib/db-context';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-off-a-${SUITE}`;
const B = `pm-off-b-${SUITE}`;
const ORG = `pm-off-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const CODES = /SICK|VACATION|"OTHER"/;

/** The error's `details.reason`, or its status and message. */
async function reasonOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const e = err as { details?: { reason?: string }; status?: number; message?: string };
        return e.details?.reason ?? `${e.status ?? ''} ${e.message ?? ''}`;
    }
    return 'no error';
}

/** A date `n` days after 2037-03-02, a Monday far after today. */
function day(n: number): string {
    return new Date(Date.UTC(2037, 2, 2) + n * 86_400_000).toISOString().slice(0, 10);
}

describeFn("the PM module's capacity and time off", () => {
    let owner: RequestContext;
    let admin: RequestContext;
    let member: RequestContext;
    let viewer: RequestContext;
    let ownerB: RequestContext;

    /** A member of `tenantId` with this role in the module, and their context (a request id of its own). */
    async function mk(key: string, pmRole: string, inflectRole: Role, tenantId = A): Promise<RequestContext> {
        const email = `pm-off-${key}-${SUITE}@example.com`;
        users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
        await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role: inflectRole } });
        await prisma.tenantModuleRole.create({ data: { tenantId, userId: users[key]!, module: 'PM', role: pmRole as never } });
        const moduleRoles = { PM: pmRole };
        return makeRequestContext(inflectRole, {
            tenantId,
            tenantSlug: tenantId,
            userId: users[key],
            requestId: `${SUITE}-${key}`,
            heldModules: ['PM'],
            moduleRoles,
            appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
        });
    }
    /** The same person in another request. */
    const again = (ctx: RequestContext): RequestContext => ({ ...ctx, requestId: `${SUITE}-${randomUUID()}` });
    const bellsOf = (key: string) => prisma.notification.findMany({ where: { tenantId: A, userId: users[key], type: 'PM_TIME_OFF_CHANGED_BY_OTHER' }, orderBy: { createdAt: 'asc' } });
    const membershipOf = async (key: string) => (await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: A, userId: users[key] } })).id;

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        owner = await mk('owner', 'OWNER', 'OWNER');
        admin = await mk('admin', 'ADMIN', 'ADMIN');
        member = await mk('member', 'MEMBER', 'EDITOR');
        viewer = await mk('viewer', 'VIEWER', 'READER');
        ownerB = await mk('ownerB', 'OWNER', 'OWNER', B);
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    describe('the catalogue', () => {
        it('holds the CHECKs, the team link clearing its own column, the cascades and forced row-level security', async () => {
            const checks = await prisma.$queryRaw<Array<{ conname: string }>>`
                SELECT conname::text FROM pg_constraint
                 WHERE conrelid IN ('pm."TimeOff"'::regclass, 'pm."MemberCapacity"'::regclass, 'pm."TenantWorkloadSettings"'::regclass) AND contype = 'c'
                 ORDER BY conname`;
            expect(checks.map((c) => c.conname)).toEqual([
                'MemberCapacity_effective_monday',
                'MemberCapacity_version_positive',
                'MemberCapacity_weekly_minutes_range',
                'TenantWorkloadSettings_version_positive',
                'TenantWorkloadSettings_weekly_minutes_range',
                'TimeOff_minutes_range',
                'TimeOff_type_ciphertext',
                'TimeOff_version_positive',
            ]);
            const fks = await prisma.$queryRaw<Array<{ conname: string; def: string }>>`
                SELECT conname::text, pg_get_constraintdef(oid)::text AS def FROM pg_constraint
                 WHERE conname IN ('MemberCapacity_calendarTeamId_tenantId_fkey', 'MemberCapacity_tenantId_userId_fkey', 'TimeOff_tenantId_userId_fkey') ORDER BY conname`;
            expect(fks[0]?.def).toContain('ON DELETE SET NULL ("calendarTeamId")');
            expect(fks[1]?.def).toContain('ON DELETE CASCADE');
            expect(fks[2]?.def).toContain('ON DELETE CASCADE');
            const rls = await prisma.$queryRaw<Array<{ relname: string }>>`
                SELECT relname::text FROM pg_class
                 WHERE relnamespace = 'pm'::regnamespace AND relname IN ('TimeOff', 'MemberCapacity', 'TenantWorkloadSettings') AND relforcerowsecurity ORDER BY relname`;
            expect(rls.map((r) => r.relname)).toEqual(['MemberCapacity', 'TenantWorkloadSettings', 'TimeOff']);
        });
    });

    describe('the type, held apart (decision 287)', () => {
        it('stores the three codes as ciphertexts of one length, and refuses a plaintext type', async () => {
            await setTimeOffDays(member, {
                days: [
                    { day: day(0), minutes: null, type: 'VACATION' },
                    { day: day(1), minutes: 240, type: 'SICK' },
                    { day: day(2), minutes: null, type: 'OTHER' },
                ],
            });
            const raw = await prisma.$queryRaw<Array<{ offType: string }>>`SELECT "offType" FROM pm."TimeOff" WHERE "tenantId" = ${A} AND "userId" = ${member.userId} ORDER BY "day"`;
            expect(raw).toHaveLength(3);
            expect(raw.filter((r) => !/^v[12]:/.test(r.offType) || /SICK|VACATION|OTHER/.test(r.offType))).toEqual([]);
            expect(new Set(raw.map((r) => r.offType.length)).size).toBe(1);
            await expect(
                prisma.$executeRaw`INSERT INTO pm."TimeOff" ("id", "tenantId", "userId", "day", "offType", "createdByUserId", "updatedByUserId", "updatedAt")
                    VALUES ('plain', ${A}, ${member.userId}, '2037-06-01', 'SICK', ${member.userId}, ${member.userId}, now())`,
            ).rejects.toThrow(/TimeOff_type_ciphertext/);
        });

        it('shows the type to the person and to who manages workload, and omits the key for everyone else', async () => {
            const window = { from: day(0), to: day(6) };
            expect((await listTimeOff(member, window)).days.map((d) => d.type)).toEqual(['VACATION', 'SICK', 'OTHER']);
            expect((await listTimeOff(admin, { ...window, userId: member.userId })).days.map((d) => d.type)).toEqual(['VACATION', 'SICK', 'OTHER']);
            const colleague = await listTimeOff(viewer, { ...window, userId: member.userId });
            expect(colleague.typeShown).toBe(false);
            expect(colleague.days.map((d) => d.minutes)).toEqual([null, 240, null]);
            expect(colleague.days.filter((d) => 'type' in d)).toEqual([]);
            expect(JSON.stringify(colleague)).not.toMatch(CODES);
            // An API key never reads a type, even its person's own.
            expect((await listTimeOff({ ...member, apiKeyId: 'key_1' }, window)).typeShown).toBe(false);
        });

        it('writes no type into the audit trail or the bell, which names who and the dates and is never mailed', async () => {
            await setTimeOffDays(again(admin), { userId: viewer.userId, days: [{ day: day(7), minutes: 60, type: 'SICK' }] });
            const audit = await prisma.auditLog.findMany({ where: { tenantId: A, entity: 'TimeOff' } });
            expect(audit.filter((row) => row.action === 'TIME_OFF_SET').length).toBe(2);
            expect(audit.filter((row) => CODES.test(JSON.stringify(row)))).toEqual([]);
            const bells = await bellsOf('viewer');
            expect(bells.map((b) => [b.title, b.message, b.linkUrl])).toEqual([['Time off changed for you', `admin recorded time off for you on ${day(7)}.`, `/t/${A}/pm/workload`]]);
            expect(await prisma.notificationOutbox.count({ where: { tenantId: A } })).toBe(0);
            // It is the reader's own: the Inbox shows it to them.
            expect((await listPmInbox(viewer, { view: 'unread' })).items.map((r) => r.type)).toContain('PM_TIME_OFF_CHANGED_BY_OTHER');
            expect(await reasonOf(updateMyPmNotificationPreferences(viewer, [{ type: 'PM_TIME_OFF_CHANGED_BY_OTHER', inApp: true, email: 'DAILY' }]))).toBe('EMAIL_NOT_OFFERED');
            await expect(
                prisma.pmNotificationPreference.create({ data: { tenantId: A, userId: viewer.userId, type: 'PM_TIME_OFF_CHANGED_BY_OTHER', inApp: true, emailDelivery: 'DAILY' } }),
            ).rejects.toThrow(/PmNotificationPreference_in_app_only_types/);
        });
    });

    describe('capacity', () => {
        it('reads the default as 40 hours until one is saved, and changes it under its version', async () => {
            expect(await getWorkloadSettings(viewer)).toEqual({ defaultWeeklyMinutes: 2400, version: 0 });
            expect(await setWorkloadSettings(owner, { defaultWeeklyMinutes: 2250 })).toEqual({ defaultWeeklyMinutes: 2250, version: 1 });
            expect(await reasonOf(setWorkloadSettings(owner, { defaultWeeklyMinutes: 2400 }, 7))).toBe('VERSION_CONFLICT');
            expect(await reasonOf(setWorkloadSettings(member, { defaultWeeklyMinutes: 2400 }))).toBe('PM_WORKLOAD_MANAGE_REQUIRED');
            expect((await setWorkloadSettings(owner, { defaultWeeklyMinutes: 2400 }, 1)).version).toBe(2);
            expect((await setWorkloadSettings(owner, { defaultWeeklyMinutes: 2400 })).version).toBe(2);
        });

        it("sets a member's capacity from a Monday, keeps history, and removes only a future change", async () => {
            expect(await reasonOf(setMemberCapacity(owner, member.userId, { effectiveFrom: day(1), weeklyMinutes: 1200, calendarTeamId: null }))).toBe('NOT_A_MONDAY');
            await setMemberCapacity(owner, member.userId, { effectiveFrom: '2020-11-02', weeklyMinutes: 1800, calendarTeamId: null });
            const future = await setMemberCapacity(owner, member.userId, { effectiveFrom: day(0), weeklyMinutes: 1200, calendarTeamId: null });
            const replaced = await setMemberCapacity(owner, member.userId, { effectiveFrom: day(0), weeklyMinutes: 1440, calendarTeamId: null }, future.version);
            expect(replaced).toMatchObject({ id: future.id, weeklyMinutes: 1440, version: 2 });
            expect(await reasonOf(setMemberCapacity(owner, member.userId, { effectiveFrom: day(0), weeklyMinutes: 60, calendarTeamId: null }, 1))).toBe('VERSION_CONFLICT');
            expect(await reasonOf(setMemberCapacity(owner, member.userId, { effectiveFrom: day(7), weeklyMinutes: 60, calendarTeamId: null }, 1))).toBe('VERSION_CONFLICT');
            const history = await getMemberCapacity(viewer, member.userId);
            expect(history.rows.map((r) => [r.effectiveFrom, r.weeklyMinutes])).toEqual([
                [day(0), 1440],
                ['2020-11-02', 1800],
            ]);
            expect(await reasonOf(removeMemberCapacity(owner, member.userId, history.rows[1]!.id))).toBe('CAPACITY_IN_EFFECT');
            const row = (await listWorkloadMembers(admin)).members.find((m) => m.userId === member.userId)!;
            expect([row.name, row.inForce?.weeklyMinutes, row.next?.weeklyMinutes]).toEqual(['member', 1800, 1440]);
            expect(await reasonOf(listWorkloadMembers(member))).toBe('PM_WORKLOAD_MANAGE_REQUIRED');
            await removeMemberCapacity(owner, member.userId, replaced.id, replaced.version);
            expect((await getMemberCapacity(viewer, member.userId)).rows).toHaveLength(1);
            const audit = await prisma.auditLog.findMany({ where: { tenantId: A, action: { in: ['MEMBER_CAPACITY_SET', 'MEMBER_CAPACITY_REMOVED', 'WORKLOAD_SETTINGS_SET'] } } });
            expect(audit.map((a) => a.action).sort()).toEqual(['MEMBER_CAPACITY_REMOVED', 'MEMBER_CAPACITY_SET', 'MEMBER_CAPACITY_SET', 'MEMBER_CAPACITY_SET', 'WORKLOAD_SETTINGS_SET', 'WORKLOAD_SETTINGS_SET']);
        });

        it('lets one of two first writes of a Monday win', async () => {
            const writes = await Promise.all([60, 120].map((weeklyMinutes) => reasonOf(setMemberCapacity(owner, admin.userId, { effectiveFrom: day(14), weeklyMinutes, calendarTeamId: null }))));
            expect((await getMemberCapacity(owner, admin.userId)).rows).toHaveLength(1);
            expect(writes.filter((w) => w !== 'no error' && w !== 'VERSION_CONFLICT')).toEqual([]);
        });

        it("names the calendar's holidays in a person's window, and falls back to the workspace's calendar when their team goes", async () => {
            await setWorkspaceWorkingCalendar(owner, { timeZone: 'Europe/Sofia', workingWeekdays: [1, 2, 3, 4, 5] });
            await addWorkspaceHolidays(owner, { holidays: [{ day: day(9), name: 'A holiday' }] });
            const window = await listTimeOff(member, { from: day(7), to: day(13) });
            expect(window.calendar).toEqual({ workingWeekdays: [1, 2, 3, 4, 5], holidays: [day(9)] });

            const team = await createTeam(owner, { name: 'Four days' });
            await setMemberCapacity(owner, viewer.userId, { effectiveFrom: day(0), weeklyMinutes: 2400, calendarTeamId: team.id });
            await deleteTeam(owner, team.id);
            expect((await getMemberCapacity(viewer, viewer.userId)).rows[0]?.calendarTeamId).toBeNull();
            expect(await reasonOf(setMemberCapacity(owner, viewer.userId, { effectiveFrom: day(7), weeklyMinutes: 2400, calendarTeamId: 'no-such-team' }))).toBe('TEAM_NOT_FOUND');
        });
    });

    describe('time off', () => {
        it('replaces a date under its version and refuses the whole write on one mismatch', async () => {
            const [first] = (await listTimeOff(member, { from: day(1), to: day(1) })).days;
            const next = { day: day(1), minutes: 120, type: 'OTHER' as const };
            expect(await reasonOf(setTimeOffDays(member, { days: [next] }))).toBe('VERSION_CONFLICT');
            expect(await reasonOf(setTimeOffDays(member, { days: [{ ...next, version: first!.version }, { day: day(20), minutes: null, type: 'VACATION', version: 3 }] }))).toBe('VERSION_CONFLICT');
            expect((await listTimeOff(member, { from: day(20), to: day(20) })).days).toEqual([]);
            const done = await setTimeOffDays(member, { days: [{ ...next, version: first!.version }] });
            expect(done.days[0]).toMatchObject({ day: day(1), minutes: 120, type: 'OTHER', version: first!.version + 1 });
            expect(await reasonOf(setTimeOffDays(member, { days: [{ day: day(30), minutes: null, type: 'OTHER' }, { day: day(30), minutes: 60, type: 'OTHER' }] }))).toBe('DUPLICATE_DAY');
            expect(await reasonOf(listTimeOff(member, { from: day(0), to: day(366) }))).toBe('TIME_OFF_RANGE');
        });

        it('lets one of two writes of the same date win', async () => {
            const writes = await Promise.all([60, 90].map((minutes) => reasonOf(setTimeOffDays(again(member), { days: [{ day: day(40), minutes, type: 'OTHER' }] }))));
            expect(writes.sort()).toEqual(['VERSION_CONFLICT', 'no error']);
            expect((await listTimeOff(member, { from: day(40), to: day(40) })).days).toHaveLength(1);
        });

        it("refuses another member's time off to who does not manage workload (audited), and any write by a key or a job", async () => {
            expect(await reasonOf(setTimeOffDays(member, { userId: viewer.userId, days: [{ day: day(3), minutes: null, type: 'OTHER' }] }))).toBe('PM_WORKLOAD_MANAGE_REQUIRED');
            expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED', entity: 'TimeOff', entityId: viewer.userId } })).toBe(1);
            expect(await reasonOf(setTimeOffDays({ ...member, apiKeyId: 'key_1' }, { days: [{ day: day(4), minutes: null, type: 'OTHER' }] }))).toBe('NOT_A_PERSON');
            const job: RequestContext = { ...owner, actorType: 'JOB' };
            expect(await reasonOf(setMemberCapacity(job, member.userId, { effectiveFrom: day(14), weeklyMinutes: 60, calendarTeamId: null }))).toBe('NOT_A_PERSON');
            expect(await reasonOf(setWorkloadSettings(job, { defaultWeeklyMinutes: 60 }))).toBe('NOT_A_PERSON');
        });

        it("lets a Viewer record and remove their own time off, and rings nobody for one's own", async () => {
            const before = (await bellsOf('viewer')).length;
            const set = await setTimeOffDays(again(viewer), { days: [{ day: day(21), minutes: null, type: 'VACATION' }] });
            const removal = { days: [{ day: day(21), version: set.days[0]!.version }] };
            expect((await removeTimeOffDays(again(viewer), removal)).removed).toEqual([day(21)]);
            expect(await reasonOf(removeTimeOffDays(again(viewer), removal))).toBe('VERSION_CONFLICT');
            expect(await bellsOf('viewer')).toHaveLength(before);
        });

        it('rings the person once a change by who manages workload, few dates by name and many as a range', async () => {
            const [d] = (await listTimeOff(admin, { from: day(7), to: day(7), userId: viewer.userId })).days;
            await removeTimeOffDays(again(admin), { userId: viewer.userId, days: [{ day: day(7), version: d!.version }] });
            const week = [0, 1, 2, 3, 4].map((n) => ({ day: day(49 + n), minutes: null, type: 'SICK' as const }));
            await setTimeOffDays(again(admin), { userId: viewer.userId, days: week });
            expect((await bellsOf('viewer')).slice(1).map((b) => b.message)).toEqual([
                `admin removed your time off on ${day(7)}.`,
                `admin recorded time off for you on 5 dates from ${day(49)} to ${day(53)}.`,
            ]);
        });
    });

    describe('member removal', () => {
        it("takes the member's capacity and time off with the membership", async () => {
            const leaver = await mk('leaver', 'MEMBER', 'EDITOR');
            await setTimeOffDays(leaver, { days: [{ day: day(5), minutes: null, type: 'SICK' }] });
            await setMemberCapacity(owner, leaver.userId, { effectiveFrom: day(7), weeklyMinutes: 600, calendarTeamId: null });
            await removeTenantMember(owner, { membershipId: await membershipOf('leaver') });
            expect(await prisma.timeOff.count({ where: { tenantId: A, userId: leaver.userId } })).toBe(0);
            expect(await prisma.memberCapacity.count({ where: { tenantId: A, userId: leaver.userId } })).toBe(0);
            expect(await reasonOf(setTimeOffDays(owner, { userId: leaver.userId, days: [{ day: day(6), minutes: null, type: 'OTHER' }] }))).toBe('NOT_A_MEMBER');
            expect(await reasonOf(setMemberCapacity(owner, leaver.userId, { effectiveFrom: day(7), weeklyMinutes: 600, calendarTeamId: null }))).toBe('NOT_A_MEMBER');
            expect(await reasonOf(getMemberCapacity(owner, leaver.userId))).toMatch(/^404/);
        });

        it('never fails a removal racing a time-off write: the write is refused or its row goes with the membership', async () => {
            const racer = await mk('racer', 'MEMBER', 'EDITOR');
            const membershipId = await membershipOf('racer');
            const [write, removal] = await Promise.all([
                reasonOf(setTimeOffDays(racer, { days: [{ day: day(8), minutes: null, type: 'OTHER' }] })),
                reasonOf(removeTenantMember(owner, { membershipId })),
            ]);
            expect(removal).toBe('no error');
            expect(['no error', 'NOT_A_MEMBER']).toContain(write);
            expect(await prisma.timeOff.count({ where: { tenantId: A, userId: racer.userId } })).toBe(0);
        });
    });

    describe('two workspaces', () => {
        it('neither read, change, delete nor plant TenantWorkloadSettings, MemberCapacity or TimeOff rows of each other', async () => {
            await runInTenantContext(ownerB, async (db) => {
                expect(await db.timeOff.count({ where: { tenantId: A } })).toBe(0);
                expect(await db.memberCapacity.count({ where: { tenantId: A } })).toBe(0);
                expect(await db.tenantWorkloadSettings.count({ where: { tenantId: A } })).toBe(0);
                expect((await db.timeOff.updateMany({ where: { tenantId: A }, data: { minutes: 1 } })).count).toBe(0);
                expect((await db.timeOff.deleteMany({ where: { tenantId: A } })).count).toBe(0);
                expect((await db.memberCapacity.deleteMany({ where: { tenantId: A } })).count).toBe(0);
                expect((await db.tenantWorkloadSettings.updateMany({ where: { tenantId: A }, data: { defaultWeeklyMinutes: 1 } })).count).toBe(0);
            });
            await expect(
                runInTenantContext(ownerB, (db) => db.memberCapacity.create({ data: { tenantId: A, userId: member.userId, effectiveFrom: new Date('2037-05-04T00:00:00Z'), weeklyMinutes: 60, createdByUserId: ownerB.userId } })),
            ).rejects.toThrow(/row-level security/);
            await expect(
                runInTenantContext(ownerB, (db) => db.timeOff.createMany({ data: [{ tenantId: A, userId: member.userId, day: new Date('2037-05-04T00:00:00Z'), offType: 'OTHER   ', createdByUserId: ownerB.userId, updatedByUserId: ownerB.userId }] })),
            ).rejects.toThrow(/row-level security/);
            expect(await reasonOf(listTimeOff(ownerB, { from: day(0), to: day(6), userId: member.userId }))).toMatch(/^404/);
            expect((await listTimeOff(member, { from: day(0), to: day(6) })).days.length).toBeGreaterThan(0);
            expect((await getWorkloadSettings(owner)).defaultWeeklyMinutes).toBe(2400);
        });

        it('kept the audit chain whole', async () => {
            expect((await verifyAuditChain(A)).valid).toBe(true);
        });
    });
});
