/**
 * The PM module's time entries and timer (Islestone modules A19c and A19d),
 * against a real database, as `app_user`:
 *
 *   - the catalogue: one running timer per person per workspace, the CHECKs,
 *     the item's link clearing only its own column, row-level security with
 *     the module policy, the grants;
 *   - adding time: one work item, open and closed items, never a deleted item
 *     or an archived project; to the minute; a day of at most 24 hours, also
 *     under parallel writes; the description sanitised and encrypted, never
 *     audited;
 *   - changing and deleting one's own entries only; a delete for good, the
 *     audit keeping its date and minutes;
 *   - the timer: one per person, its day in the browser's zone, a second start
 *     recording the first, 12 hours at most, under 30 seconds discarded, a
 *     race of two starts, a full day, and its stop when its person is removed;
 *   - a person only: an API key, an agent and a job refused with an audited
 *     403;
 *   - the week and an item's time, and who sees what;
 *   - entries staying with their project on a move, kept on an item's purge
 *     and on their project's (its tombstone, `pm-project-tombstone.test.ts`),
 *     and kept when their person leaves the workspace;
 *   - the week My time's page opens on (A19d2), and who each time page opens
 *     for (A20c);
 *   - two-workspace isolation.
 *
 * Islestone's `tests/integration/time-entries.test.ts` (3.4b; its owner
 * decisions 260 to 267, 277 and 278), same licensor, on the module's tables,
 * keys and contexts.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

jest.mock('@/app-layer/context', () => ({ ...jest.requireActual('@/app-layer/context'), getTenantCtx: async () => mockCtx }));
jest.mock('next/navigation', () => ({
    ...jest.requireActual('next/navigation'),
    notFound: () => {
        throw new Error('NEXT_NOT_FOUND');
    },
    redirect: (to: string) => {
        throw new Error(`NEXT_REDIRECT ${to}`);
    },
}));

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { createProject, deleteProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import {
    addTimeEntry,
    deleteTimeEntry,
    getRunningTimer,
    getTimeWeek,
    getWorkItemTime,
    startTimer,
    stopTimer,
    updateTimeEntry,
} from '@/app-layer/usecases/pm/time-entry';
import { getTimesheetWeek } from '@/app-layer/usecases/pm/timesheet';
import { createWorkItem, deleteWorkItem, setWorkItemState } from '@/app-layer/usecases/pm/work-item';
import { moveWorkItemToProject } from '@/app-layer/usecases/pm/work-item-moves';
import { purgeWorkspaceWorkItems, WORK_ITEM_PURGE_DAYS } from '@/app-layer/usecases/pm/work-item-purge';
import { createWorkItemType } from '@/app-layer/usecases/pm/work-item-type';
import { listWorkflowStates } from '@/app-layer/usecases/pm/workflow-state';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { env } from '@/env';
import { verifyAuditChain } from '@/lib/audit';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { getPermissionsForRole, withHeldModules, withModuleRoles } from '@/lib/permissions';
import { myTimePageContext, timesheetsPageContext, timeTotalsPageContext } from '@/lib/pm/server/time-pages.server';
import { weekStartOf } from '@/lib/pm/time/week';
import { hashForLookup } from '@/lib/security/encryption';

/** Whoever opens a page of the browser. */
let mockCtx: RequestContext;

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-time-a-${SUITE}`;
const B = `pm-time-b-${SUITE}`;
const ORG = `pm-time-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

function as(key: string, pmRole: string, inflectRole: Role, tenantId = A, heldModules: GrantedModuleId[] = ['PM']) {
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(inflectRole, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules,
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}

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

/** A date `n` days after 2051-03-06, a Monday (date-only). */
function day(n: number): string {
    return new Date(Date.UTC(2051, 2, 6) + n * 86_400_000).toISOString().slice(0, 10);
}
const at = (n: number) => new Date(`${day(n)}T00:00:00Z`);

describeFn('time entries', () => {
    let owner: ReturnType<typeof as>;
    let member: ReturnType<typeof as>;
    let other: ReturnType<typeof as>;
    let viewer: ReturnType<typeof as>;
    let teamId = '';
    let projectId = '';
    let otherProjectId = '';
    let typeId = '';
    let doneStateId = '';

    const item = async (title = `item ${randomUUID().slice(0, 6)}`, project = projectId) => (await createWorkItem(owner, { projectId: project, typeId, title })).id;

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, role, tenantId] of [
            ['owner', 'OWNER', A],
            ['member', 'EDITOR', A],
            ['other', 'EDITOR', A],
            ['leaver', 'EDITOR', A],
            ['packed', 'EDITOR', A],
            ['viewer', 'READER', A],
            ['ownerB', 'OWNER', B],
        ] as Array<[string, Role, string]>) {
            const email = `pm-time-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
        }
        owner = as('owner', 'OWNER', 'OWNER');
        member = as('member', 'MEMBER', 'EDITOR');
        other = as('other', 'MEMBER', 'EDITOR');
        viewer = as('viewer', 'VIEWER', 'READER');
        teamId = (await createTeam(owner, { name: 'Time' })).id;
        doneStateId = (await listWorkflowStates(owner, teamId)).find((s) => s.category === 'DONE')!.id;
        projectId = (await createProject(owner, { teamId, name: 'Time', keyPrefix: 'TME' })).id;
        otherProjectId = (await createProject(owner, { teamId, name: 'Time other', keyPrefix: 'TMO' })).id;
        typeId = (await createWorkItemType(owner, { name: 'Task of the time suite' })).id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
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

    describe('what the migration declares', () => {
        it('one running timer per person per workspace, the CHECKs, the link clearing its own column', async () => {
            const idx = await prisma.$queryRaw<Array<{ indexdef: string }>>`SELECT indexdef FROM pg_indexes WHERE schemaname = 'pm' AND indexname = 'TimeEntry_one_timer_per_person'`;
            expect(idx[0]?.indexdef).toMatch(/UNIQUE INDEX .* \("tenantId", "userId"\) WHERE \(minutes IS NULL\)/);
            const checks = await prisma.$queryRaw<Array<{ conname: string }>>`
                SELECT conname::text FROM pg_constraint WHERE conrelid = 'pm."TimeEntry"'::regclass AND contype = 'c' ORDER BY conname`;
            expect(checks.map((c) => c.conname)).toEqual([
                'TimeEntry_frozen_rate_billable',
                'TimeEntry_frozen_rate_whole',
                'TimeEntry_minutes_range',
                'TimeEntry_own_time',
                'TimeEntry_running_is_timer',
                'TimeEntry_timer_started_iff_timer',
                'TimeEntry_version_positive',
            ]);
            const fk = await prisma.$queryRaw<Array<{ def: string }>>`
                SELECT pg_get_constraintdef(oid)::text AS def FROM pg_constraint WHERE conrelid = 'pm."TimeEntry"'::regclass AND conname = 'TimeEntry_workItemId_tenantId_fkey'`;
            expect(fk[0]?.def).toContain('ON DELETE SET NULL ("workItemId")');
        });

        it('row-level security is forced, with the canonical policies and the RESTRICTIVE module policy; app_user holds every grant', async () => {
            const rows = await prisma.$queryRaw<Array<{ policyname: string; permissive: string }>>`
                SELECT policyname, permissive FROM pg_policies WHERE schemaname = 'pm' AND tablename = 'TimeEntry'`;
            expect(rows.map((r) => r.policyname).sort()).toEqual(['module_visibility', 'superuser_bypass', 'tenant_isolation', 'tenant_isolation_insert']);
            expect(rows.find((r) => r.policyname === 'module_visibility')?.permissive).toBe('RESTRICTIVE');
            const [rls] = await prisma.$queryRaw<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>`
                SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'pm."TimeEntry"'::regclass`;
            expect(rls).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
            const grants = await prisma.$queryRaw<Array<{ privilege_type: string }>>`
                SELECT privilege_type FROM information_schema.role_table_grants
                 WHERE table_schema = 'pm' AND grantee = 'app_user' AND table_name = 'TimeEntry'`;
            expect(grants.map((g) => g.privilege_type).sort()).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
        });

        it('refuses a row no usecase would write, whatever the writer', async () => {
            const base = { tenantId: A, userId: member.userId, createdByUserId: member.userId, workItemId: await item(), projectId, workDate: at(400) };
            const create = (data: Record<string, unknown>) => prisma.timeEntry.create({ data: { ...base, ...data } as never });
            await expect(create({ minutes: 0, source: 'MANUAL' })).rejects.toThrow(/TimeEntry_minutes_range/);
            await expect(create({ minutes: 1441, source: 'MANUAL' })).rejects.toThrow(/TimeEntry_minutes_range/);
            await expect(create({ minutes: null, source: 'MANUAL' })).rejects.toThrow(/TimeEntry_running_is_timer|TimeEntry_timer_started_iff_timer/);
            await expect(create({ minutes: 10, source: 'TIMER' })).rejects.toThrow(/TimeEntry_timer_started_iff_timer/);
            await expect(create({ createdByUserId: owner.userId, minutes: 10, source: 'MANUAL' })).rejects.toThrow(/TimeEntry_own_time/);
            await expect(create({ minutes: 10, source: 'MANUAL', version: 0 })).rejects.toThrow(/TimeEntry_version_positive/);
            const running = await create({ minutes: null, source: 'TIMER', timerStartedAt: new Date() });
            await expect(create({ minutes: null, source: 'TIMER', timerStartedAt: new Date() })).rejects.toThrow(/Unique constraint/);
            await prisma.timeEntry.delete({ where: { id: running.id } });
        });
    });

    describe('adding time', () => {
        it('records minutes on one item, unrounded, not billable unless said, sanitised and encrypted, the audit naming numbers only', async () => {
            const id = await item('add one');
            const entry = await addTimeEntry(member, { workItemId: id, workDate: day(0), minutes: 37, description: 'Wrote <script>alert(1)</script>the draft' });
            expect(entry).toMatchObject({ userId: member.userId, workItemId: id, projectId, workDate: day(0), minutes: 37, source: 'MANUAL', billable: false, description: 'Wrote the draft', version: 1 });
            const [raw] = await prisma.$queryRaw<Array<{ description: string }>>`SELECT "description" FROM pm."TimeEntry" WHERE id = ${entry.id}`;
            expect(raw!.description).toMatch(/^v\d:/);
            const audit = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, action: 'TIME_ENTRY_CREATED', entityId: entry.id } });
            expect(audit.metadataJson).toMatchObject({ workItemId: id, workDate: day(0), minutes: 37, billable: false, timer: false });
            expect(JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: A, entityId: entry.id } }))).not.toContain('draft');
            expect((await addTimeEntry(member, { workItemId: id, workDate: day(0), minutes: 1, billable: true, description: '  ' }))).toMatchObject({ billable: true, description: null });
        });

        it('takes closed items, refuses deleted items and archived projects', async () => {
            const closed = await item('closed');
            await setWorkItemState(owner, closed, { stateId: doneStateId });
            expect((await addTimeEntry(member, { workItemId: closed, workDate: day(1), minutes: 5 })).minutes).toBe(5);
            const gone = await item('gone');
            await deleteWorkItem(owner, gone);
            expect(await reasonOf(addTimeEntry(member, { workItemId: gone, workDate: day(1), minutes: 5 }))).toBe('404 Work item not found');
            const archived = (await createProject(owner, { teamId, name: 'Archived time', keyPrefix: 'TMA' })).id;
            const inArchived = await item('archived', archived);
            const before = await addTimeEntry(member, { workItemId: inArchived, workDate: day(1), minutes: 5 });
            await setProjectArchived(owner, archived, true);
            expect(await reasonOf(addTimeEntry(member, { workItemId: inArchived, workDate: day(1), minutes: 5 }))).toBe('PROJECT_ARCHIVED');
            expect(await reasonOf(updateTimeEntry(member, before.id, { minutes: 6 }))).toBe('PROJECT_ARCHIVED');
            expect((await getWorkItemTime(member, inArchived)).viewer.track).toBe(false);
        });

        it("holds a person's day to 24 hours, also under parallel writes", async () => {
            const id = await item('full day');
            await addTimeEntry(member, { workItemId: id, workDate: day(2), minutes: 1_400 });
            expect(await reasonOf(addTimeEntry(member, { workItemId: id, workDate: day(2), minutes: 41 }))).toBe('DAY_FULL');
            expect((await addTimeEntry(member, { workItemId: id, workDate: day(2), minutes: 40 })).minutes).toBe(40);
            // Another person's day is their own.
            expect((await addTimeEntry(other, { workItemId: id, workDate: day(2), minutes: 600 })).minutes).toBe(600);
            // Ten writes of 200 minutes at once on one day: the week's lock lets seven through.
            const results = await Promise.allSettled(Array.from({ length: 10 }, () => addTimeEntry(member, { workItemId: id, workDate: day(3), minutes: 200 })));
            expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(7);
            const sum = await prisma.timeEntry.aggregate({ where: { tenantId: A, userId: member.userId, workDate: at(3) }, _sum: { minutes: true } });
            expect(sum._sum.minutes).toBe(1_400);
        });
    });

    describe('changing and deleting', () => {
        it("changes one's own entry, versioned, moving it across weeks; another person's is a 404", async () => {
            const entry = await addTimeEntry(member, { workItemId: await item('change'), workDate: day(4), minutes: 30 });
            const changed = await updateTimeEntry(member, entry.id, { minutes: 45, workDate: day(9), billable: true }, 1);
            expect(changed).toMatchObject({ minutes: 45, workDate: day(9), billable: true, version: 2 });
            expect(await reasonOf(updateTimeEntry(member, entry.id, { minutes: 50 }, 1))).toBe('VERSION_CONFLICT');
            // Nothing changed: no version, no audit entry.
            expect((await updateTimeEntry(member, entry.id, { minutes: 45 }, 2)).version).toBe(2);
            expect(await reasonOf(updateTimeEntry(other, entry.id, { minutes: 50 }))).toBe('404 Time entry not found');
            expect(await reasonOf(deleteTimeEntry(owner, entry.id))).toBe('404 Time entry not found');
            const audits = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'TIME_ENTRY_UPDATED', entityId: entry.id } });
            expect(audits).toHaveLength(1);
            expect(audits[0]!.detailsJson).toMatchObject({ changedFields: ['workDate', 'minutes', 'billable'] });
            expect(audits[0]!.metadataJson).toMatchObject({ fromWorkDate: day(4), fromMinutes: 30, workDate: day(9), minutes: 45 });
            // Re-picking the item records the time in the new item's project.
            const elsewhere = await item('elsewhere', otherProjectId);
            expect((await updateTimeEntry(member, entry.id, { workItemId: elsewhere })).projectId).toBe(otherProjectId);
        });

        it('holds the day an entry moves to, and two changes at once never overfill it', async () => {
            const id = await item('move into a full day');
            await addTimeEntry(member, { workItemId: id, workDate: day(70), minutes: 1_300 });
            const entry = await addTimeEntry(member, { workItemId: id, workDate: day(78), minutes: 100 });
            const results = await Promise.allSettled([updateTimeEntry(member, entry.id, { minutes: 1_440 }), updateTimeEntry(member, entry.id, { workDate: day(70) })]);
            expect(results.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
            const sum = await prisma.timeEntry.aggregate({ where: { tenantId: A, userId: member.userId, workDate: at(70) }, _sum: { minutes: true } });
            expect(sum._sum.minutes).toBeLessThanOrEqual(1_440);
            const small = await addTimeEntry(member, { workItemId: id, workDate: day(79), minutes: 141 });
            expect(await reasonOf(updateTimeEntry(member, small.id, { workDate: day(70) }))).toBe('DAY_FULL');
        });

        it('deletes for good, the audit keeping the date and the minutes', async () => {
            const entry = await addTimeEntry(member, { workItemId: await item('delete'), workDate: day(5), minutes: 25 });
            await deleteTimeEntry(member, entry.id);
            expect(await prisma.timeEntry.count({ where: { id: entry.id } })).toBe(0);
            const audit = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, action: 'TIME_ENTRY_DELETED', entityId: entry.id } });
            expect(audit.metadataJson).toMatchObject({ workDate: day(5), minutes: 25 });
            expect(await reasonOf(deleteTimeEntry(member, entry.id))).toBe('404 Time entry not found');
        });
    });

    describe('the timer', () => {
        const backdate = async (ctx: RequestContext, minutesAgo: number) => {
            const moved = await prisma.timeEntry.updateMany({
                where: { tenantId: A, userId: ctx.userId, minutes: null },
                data: { timerStartedAt: new Date(Date.now() - minutesAgo * 60_000) },
            });
            expect(moved.count).toBe(1);
        };

        it("starts on today in the browser's zone, and a second start stops and records the first", async () => {
            const a = await item('timer a');
            const b = await item('timer b', otherProjectId);
            expect((await getRunningTimer(member)).timer).toBeNull();
            const started = await startTimer(member, { workItemId: a, timeZone: 'Pacific/Kiritimati' });
            expect(started).toMatchObject({ entry: { minutes: null, source: 'TIMER', workItemId: a, billable: false, description: null }, item: { kind: 'visible', id: a, title: 'timer a' }, stoppedCounting: false });
            const kiritimati = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Kiritimati', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
            expect(started.entry.workDate).toBe(kiritimati);
            // It is no entry yet: it cannot be changed, and it counts in no total and in no item's list.
            expect(await reasonOf(updateTimeEntry(member, started.entry.id, { minutes: 5 }))).toBe('TIMER_ON');
            expect(await getWorkItemTime(owner, a)).toMatchObject({ totalMinutes: 0, entries: [] });
            const week = await getTimeWeek(member, { week: kiritimati });
            expect(week.entries.find((e) => e.id === started.entry.id)?.minutes).toBeNull();
            await backdate(member, 42);
            const next = await startTimer(member, { workItemId: b, timeZone: 'Pacific/Kiritimati' });
            expect(next.entry.projectId).toBe(otherProjectId);
            expect((await prisma.timeEntry.findUniqueOrThrow({ where: { id: started.entry.id } })).minutes).toBe(42);
            const audits = await prisma.auditLog.findMany({ where: { tenantId: A, entityId: started.entry.id, action: { startsWith: 'TIME_ENTRY_' } }, orderBy: { createdAt: 'asc' } });
            expect(audits.map((x) => [x.action, (x.metadataJson as { timer?: boolean; reason?: string }).timer, (x.metadataJson as { reason?: string }).reason])).toEqual([
                ['TIME_ENTRY_CREATED', true, undefined],
                ['TIME_ENTRY_UPDATED', true, 'replaced'],
            ]);
            expect((await getRunningTimer(member)).timer?.entry.id).toBe(next.entry.id);
            // Nobody else's timer is in their own read.
            expect((await getRunningTimer(other)).timer).toBeNull();
            expect(await reasonOf(startTimer(member, { workItemId: b, timeZone: 'Not/AZone' }))).toBe('TIME_ZONE_UNKNOWN');
            // Deleting a running timer discards it.
            await deleteTimeEntry(member, next.entry.id);
            expect((await getRunningTimer(member)).timer).toBeNull();
        });

        it('stops at 12 hours, takes fewer minutes, refuses more, and discards under 30 seconds', async () => {
            const id = await item('timer cap');
            await startTimer(other, { workItemId: id, timeZone: 'UTC' });
            await backdate(other, 20 * 60);
            expect((await getRunningTimer(other)).timer?.stoppedCounting).toBe(true);
            expect(await stopTimer(other)).toMatchObject({ entry: { minutes: 720, source: 'TIMER', version: 2 }, discarded: false });

            await startTimer(other, { workItemId: id, timeZone: 'UTC' });
            await backdate(other, 90);
            expect(await reasonOf(stopTimer(other, { minutes: 91 }))).toBe('TIMER_MINUTES');
            const stopped = await stopTimer(other, { minutes: 60 });
            expect(stopped.entry?.minutes).toBe(60);
            // A stopped timer is an entry like any other.
            expect((await updateTimeEntry(other, stopped.entry!.id, { minutes: 55, description: 'less' }, 2)).minutes).toBe(55);

            const quick = await startTimer(other, { workItemId: id, timeZone: 'UTC' });
            expect(await stopTimer(other)).toEqual({ entry: null, discarded: true });
            expect(await prisma.timeEntry.count({ where: { id: quick.entry.id } })).toBe(0);
            expect(await reasonOf(stopTimer(other))).toBe('TIMER_OFF');
        });

        it('leaves one timer when two starts race on two devices', async () => {
            const id = await item('race');
            const results = await Promise.allSettled([startTimer(owner, { workItemId: id, timeZone: 'UTC' }), startTimer(owner, { workItemId: id, timeZone: 'UTC' })]);
            expect(results.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
            expect(await prisma.timeEntry.count({ where: { tenantId: A, userId: owner.userId, minutes: null } })).toBe(1);
            await stopTimer(owner);
        });

        it('refuses a stop, and a start that would stop one, whose day would hold more than 24 hours', async () => {
            const id = await item('timer on a full day');
            const today = new Date().toISOString().slice(0, 10);
            await startTimer(owner, { workItemId: id, timeZone: 'UTC' });
            // Its day is moved off today, so a run across midnight reads one day.
            await prisma.timeEntry.updateMany({ where: { tenantId: A, userId: owner.userId, minutes: null }, data: { workDate: at(300) } });
            await backdate(owner, 60);
            await addTimeEntry(owner, { workItemId: id, workDate: day(300), minutes: 1_400 });
            expect(await reasonOf(stopTimer(owner))).toBe('DAY_FULL');
            expect(await reasonOf(startTimer(owner, { workItemId: id, timeZone: 'UTC' }))).toBe('DAY_FULL');
            expect((await stopTimer(owner, { minutes: 40 })).entry).toMatchObject({ minutes: 40, workDate: day(300) });
            expect((await getTimeWeek(owner, { week: today })).entries.every((e) => e.minutes !== null)).toBe(true);
        });

        it('refuses a machine, a Viewer, a deleted item and an archived project, and names an item that is gone', async () => {
            const id = await item('timer refusals');
            const input = { workItemId: id, timeZone: 'UTC' };
            expect(await reasonOf(startTimer({ ...member, apiKeyId: 'key_1' }, input))).toBe('NOT_A_PERSON');
            expect(await reasonOf(stopTimer({ ...member, agentId: 'agent_1' }))).toBe('NOT_A_PERSON');
            expect(await reasonOf(startTimer(viewer, input))).toBe('PM_TIME_TRACK_REQUIRED');
            expect(await reasonOf(getRunningTimer(viewer))).toBe('PM_TIME_TRACK_REQUIRED');
            await startTimer(member, input);
            await deleteWorkItem(owner, id);
            expect(await reasonOf(startTimer(member, input))).toBe('404 Work item not found');
            // The refused start left the timer on, and its item reads as deleted; it still stops.
            expect((await getRunningTimer(member)).timer?.item).toEqual({ kind: 'deleted' });
            await backdate(member, 5);
            expect((await stopTimer(member)).entry?.minutes).toBe(5);
        });
    });

    describe('a person only', () => {
        it('refuses an API key, an agent and a job with an audited 403, and a Viewer by its key', async () => {
            const id = await item('machines');
            const input = { workItemId: id, workDate: day(6), minutes: 5 };
            const machines = [
                { ...member, apiKeyId: 'key_1', requestId: `${SUITE}-key` },
                { ...member, agentId: 'agent_1', requestId: `${SUITE}-agent` },
                { ...member, actorType: 'JOB' as const, requestId: `${SUITE}-job` },
            ];
            for (const ctx of machines) {
                expect(await reasonOf(addTimeEntry(ctx, input))).toBe('NOT_A_PERSON');
            }
            const denied = await prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED', requestId: { in: machines.map((m) => m.requestId) } } });
            expect(denied).toBe(3);
            expect(await reasonOf(addTimeEntry(viewer, input))).toBe('PM_TIME_TRACK_REQUIRED');
            expect(await prisma.timeEntry.count({ where: { workItemId: id } })).toBe(0);
        });
    });

    describe('reads and who sees what', () => {
        it("reads one's week with its day totals; another member's only with pm_time.approve", async () => {
            const id = await item('week');
            await addTimeEntry(other, { workItemId: id, workDate: day(14), minutes: 60 });
            await addTimeEntry(other, { workItemId: id, workDate: day(16), minutes: 30 });
            await addTimeEntry(other, { workItemId: id, workDate: day(21), minutes: 15 });
            const week = await getTimeWeek(other, { week: day(17) });
            expect(week.weekStart).toBe(day(14));
            expect(week.entries.map((e) => e.minutes)).toEqual([60, 30]);
            expect(week.entries[0]!.item).toMatchObject({ kind: 'visible', id, title: 'week', closed: false });
            expect(week.dayTotals).toEqual([60, 0, 30, 0, 0, 0, 0].map((minutes, i) => ({ date: day(14 + i), minutes })));
            expect(week).toMatchObject({ totalMinutes: 90, viewer: { edit: true } });
            expect(await reasonOf(getTimeWeek(member, { week: day(14), userId: other.userId }))).toBe('TIME_APPROVE_REQUIRED');
            expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED', entity: 'TimeEntry', entityId: other.userId } })).toBe(1);
            expect(await getTimeWeek(owner, { week: day(14), userId: other.userId })).toMatchObject({ totalMinutes: 90, viewer: { edit: false } });
            // Whoever sees everyone's time may read their own week, which they cannot fill.
            expect(await getTimeWeek(viewer, { week: day(14) })).toMatchObject({ totalMinutes: 0, viewer: { edit: false } });
        });

        it('while the module may only be read, whoever sees time reads their own week and writes nothing (8.1)', async () => {
            // As the resolvers hand it on: the keys that write are off.
            const readOnly = (ctx: RequestContext): RequestContext => ({ ...ctx, readOnlyModules: ['PM'], appPermissions: withHeldModules(ctx.appPermissions, ['PM'], ['PM']) });
            const reader = readOnly(member);
            expect(reader.appPermissions.pm_time).toEqual({ view: true, track: false, approve: false, rates: false });
            const id = await item('own week, read only');
            await addTimeEntry(member, { workItemId: id, workDate: day(7), minutes: 45 });
            const before = await getTimeWeek(member, { week: day(7) });
            expect(before.entries.map((e) => e.minutes)).toContain(45);
            expect(await getTimeWeek(reader, { week: day(7) })).toEqual({ ...before, viewer: { edit: false } });
            expect((await getTimesheetWeek(reader, { week: day(7) })).viewer).toEqual({ submit: false, withdraw: false, edit: false });
            expect(await reasonOf(addTimeEntry(reader, { workItemId: id, workDate: day(7), minutes: 1 }))).toBe('PM_TIME_TRACK_REQUIRED');
            // Another member's week stays closed, an approver's key being off too; without the key to see time so does one's own.
            expect(await reasonOf(getTimeWeek(readOnly(owner), { week: day(7), userId: member.userId }))).toBe('TIME_APPROVE_REQUIRED');
            const blind = { ...reader, appPermissions: { ...reader.appPermissions, pm_time: { view: false, track: false, approve: false, rates: false } } };
            expect(await reasonOf(getTimeWeek(blind, { week: day(7) }))).toBe('PM_TIME_TRACK_REQUIRED');
            mockCtx = reader;
            expect((await myTimePageContext(A, day(7))).affordances).toEqual({ track: true, approve: false, view: true });
        });

        it("shows an item's entries and total to pm_time.view, only one's own to pm_time.track alone, nothing to neither", async () => {
            const id = await item('item time');
            await addTimeEntry(member, { workItemId: id, workDate: day(30), minutes: 20 });
            await addTimeEntry(other, { workItemId: id, workDate: day(31), minutes: 50, description: 'mine' });
            const asViewer = await getWorkItemTime(viewer, id);
            expect(asViewer).toMatchObject({ totalMinutes: 70, ownMinutes: 0, viewer: { track: false, viewAll: true } });
            expect(asViewer.entries.map((e) => [e.minutes, e.personName, e.description])).toEqual([[50, 'other', 'mine'], [20, 'member', null]]);
            const holding = (time: { view: boolean; track: boolean }) => ({
                ...member,
                appPermissions: { ...member.appPermissions, pm_time: { ...member.appPermissions.pm_time, ...time } },
            });
            const own = await getWorkItemTime(holding({ view: false, track: true }), id);
            expect(own).toMatchObject({ totalMinutes: null, ownMinutes: 20, viewer: { track: true, viewAll: false } });
            expect(own.entries.map((e) => e.minutes)).toEqual([20]);
            expect(await reasonOf(getWorkItemTime(holding({ view: false, track: false }), id))).toBe('TIME_VIEW_REQUIRED');
        });

        it("pages an item's entries newest first", async () => {
            const id = await item('pages');
            await prisma.timeEntry.createMany({
                data: Array.from({ length: 52 }, (_, n) => ({
                    tenantId: A, userId: other.userId, createdByUserId: other.userId, workItemId: id, projectId, workDate: at(100 + n), minutes: 1, source: 'MANUAL' as const,
                })),
            });
            const first = await getWorkItemTime(owner, id);
            expect(first.entries).toHaveLength(50);
            expect(first.entries[0]!.workDate).toBe(day(151));
            expect(first.totalMinutes).toBe(52);
            const second = await getWorkItemTime(owner, id, { cursor: first.pageInfo.nextCursor });
            expect(second.entries.map((e) => e.workDate)).toEqual([day(101), day(100)]);
            expect(second.pageInfo.hasNextPage).toBe(false);
            expect(await reasonOf(getWorkItemTime(owner, id, { cursor: 'nonsense' }))).toBe('INVALID_CURSOR');
        });
    });

    describe('moves, purges and removal', () => {
        const later = () => new Date(Date.now() + (WORK_ITEM_PURGE_DAYS + 1) * 86_400_000);

        it("keeps an entry with its project on a move, and keeps it, unnamed, on its item's purge", async () => {
            const id = await item('moved');
            const entry = await addTimeEntry(member, { workItemId: id, workDate: day(40), minutes: 10 });
            await moveWorkItemToProject(owner, id, { projectId: otherProjectId });
            expect(await prisma.timeEntry.findUniqueOrThrow({ where: { id: entry.id } })).toMatchObject({ workItemId: id, projectId });
            await deleteWorkItem(owner, id);
            const read = async () => (await getTimeWeek(member, { week: day(40) })).entries.find((e) => e.id === entry.id);
            expect((await read())?.item).toEqual({ kind: 'deleted' });
            await purgeWorkspaceWorkItems(await buildTenantSystemJobContext({ tenantId: A, job: 'pm-work-item-purge' }), later());
            expect(await prisma.timeEntry.findUniqueOrThrow({ where: { id: entry.id } })).toMatchObject({ workItemId: null, projectId, minutes: 10 });
            expect((await read())?.item).toEqual({ kind: 'deleted' });
            expect(await reasonOf(updateTimeEntry(member, entry.id, { minutes: 11 }))).toBe('ITEM_DELETED');
            expect((await updateTimeEntry(member, entry.id, { workItemId: await item('its new item') })).version).toBe(2);
        });

        it("keeps an entry on its project's purge: the items go, the project's row stays, and stays when the entry goes", async () => {
            const kept = (await createProject(owner, { teamId, name: 'Held', keyPrefix: 'TMH' })).id;
            const id = await item('held', kept);
            const entry = await addTimeEntry(member, { workItemId: id, workDate: day(41), minutes: 10 });
            const plain = (await createProject(owner, { teamId, name: 'Plain', keyPrefix: 'TMP' })).id;
            await deleteProject(owner, kept);
            await deleteProject(owner, plain);
            const sys = await buildTenantSystemJobContext({ tenantId: A, job: 'pm-work-item-purge' });
            await purgeWorkspaceWorkItems(sys, later());
            expect(await prisma.project.count({ where: { id: kept } })).toBe(1);
            expect(await prisma.workItem.count({ where: { projectId: kept } })).toBe(0);
            expect(await prisma.timeEntry.findUniqueOrThrow({ where: { id: entry.id } })).toMatchObject({ workItemId: null, projectId: kept, minutes: 10 });
            expect(await prisma.project.count({ where: { id: plain } })).toBe(0);
            // Its person can still delete the entry; a tombstone is never purged (its key stays taken).
            await deleteTimeEntry(member, entry.id);
            await purgeWorkspaceWorkItems(sys, later());
            expect(await prisma.project.findUniqueOrThrow({ where: { id: kept } })).toMatchObject({ purgedAt: expect.any(Date), teamId: null });
        });

        it("keeps a removed member's entries, which an approver still reads, and stops and records their timer", async () => {
            const leaver = as('leaver', 'MEMBER', 'EDITOR');
            const id = await item('leaver');
            await addTimeEntry(leaver, { workItemId: id, workDate: day(50), minutes: 15 });
            const timer = await startTimer(leaver, { workItemId: id, timeZone: 'UTC' });
            await prisma.timeEntry.update({ where: { id: timer.entry.id }, data: { timerStartedAt: new Date(Date.now() - 25 * 60_000) } });
            const membershipId = (await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: A, userId: leaver.userId } })).id;
            await removeTenantMember(owner, { membershipId });
            expect((await getTimeWeek(owner, { week: day(50), userId: leaver.userId })).totalMinutes).toBe(15);
            expect((await prisma.timeEntry.findUniqueOrThrow({ where: { id: timer.entry.id } })).minutes).toBe(25);
            const audit = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, action: 'TIME_ENTRY_UPDATED', entityId: timer.entry.id } });
            expect(audit).toMatchObject({ userId: owner.userId, metadataJson: { minutes: 25, reason: 'member_removed' } });
        });

        it("records only what a removed member's day still holds, and never fails the removal", async () => {
            const packed = as('packed', 'MEMBER', 'EDITOR');
            const id = await item('packed');
            const timer = await startTimer(packed, { workItemId: id, timeZone: 'UTC' });
            await prisma.timeEntry.update({ where: { id: timer.entry.id }, data: { workDate: at(55), timerStartedAt: new Date(Date.now() - 60 * 60_000) } });
            await addTimeEntry(packed, { workItemId: id, workDate: day(55), minutes: 1_410 });
            const membershipId = (await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: A, userId: packed.userId } })).id;
            await removeTenantMember(owner, { membershipId });
            expect((await prisma.timeEntry.findUniqueOrThrow({ where: { id: timer.entry.id } })).minutes).toBe(30);
        });
    });

    describe('the time pages (A19d2, A20c)', () => {
        it("open My time on the asked day's week, or this one for none, a bad one or several", async () => {
            mockCtx = member;
            const { today, weekStart } = await myTimePageContext(A, undefined);
            expect(today).toBe(new Intl.DateTimeFormat('en-CA', { timeZone: env.NOTIFICATIONS_TZ }).format(new Date()));
            expect(weekStart).toBe(weekStartOf(today));
            const affordances = { track: true, approve: false, view: true };
            expect(await myTimePageContext(A, day(17))).toEqual({ affordances, today, weekStart: day(14) });
            for (const bad of ['2051-02-30', 'last', '', [day(17), day(24)]]) expect(await myTimePageContext(A, bad)).toEqual({ affordances, today, weekStart });
        });

        it('open for whom each is: a Viewer goes on to Time totals, a Guest finds none, and only an approver finds Timesheets', async () => {
            mockCtx = as('viewer', 'VIEWER', 'READER');
            expect(await reasonOf(myTimePageContext(A, undefined))).toContain(`NEXT_REDIRECT /t/${A}/pm/time/totals`);
            expect((await timeTotalsPageContext(A)).affordances).toEqual({ track: false, approve: false, view: true });
            expect(await reasonOf(timesheetsPageContext(A))).toContain('NEXT_NOT_FOUND');
            mockCtx = as('viewer', 'GUEST', 'READER');
            for (const page of [myTimePageContext(A, undefined), timeTotalsPageContext(A), timesheetsPageContext(A)]) expect(await reasonOf(page)).toContain('NEXT_NOT_FOUND');
            mockCtx = member;
            expect(await reasonOf(timesheetsPageContext(A))).toContain('NEXT_NOT_FOUND');
            mockCtx = owner;
            expect((await timesheetsPageContext(A)).affordances).toEqual({ track: true, approve: true, view: true });
        });
    });

    describe('isolation', () => {
        it("another workspace reads, changes, deletes and plants none of A's time; without PM nobody reads it", async () => {
            const id = await item('isolated');
            const entry = await addTimeEntry(member, { workItemId: id, workDate: day(60), minutes: 10 });
            const ownerB = as('ownerB', 'OWNER', 'OWNER', B);
            expect(await runInTenantContext(ownerB, (db) => db.timeEntry.count({ where: { tenantId: A } }))).toBe(0);
            expect((await runInTenantContext(ownerB, (db) => db.timeEntry.updateMany({ where: { tenantId: A }, data: { minutes: 1 } }))).count).toBe(0);
            expect((await runInTenantContext(ownerB, (db) => db.timeEntry.deleteMany({ where: { id: entry.id } }))).count).toBe(0);
            await expect(
                runInTenantContext(ownerB, (db) =>
                    db.timeEntry.create({ data: { tenantId: A, userId: ownerB.userId, createdByUserId: ownerB.userId, projectId, workItemId: id, workDate: at(60), minutes: 5, source: 'MANUAL' } }),
                ),
            ).rejects.toThrow(/row-level security/);
            expect(await reasonOf(updateTimeEntry(ownerB, entry.id, { minutes: 2 }))).toBe('404 Time entry not found');
            expect(await reasonOf(getWorkItemTime(ownerB, id))).toBe('404 Work item not found');
            expect(await runInTenantContext(as('owner', 'OWNER', 'OWNER', A, []), (db) => db.timeEntry.count({ where: { tenantId: A } }))).toBe(0);
            expect(await runInTenantContext(owner, (db) => db.timeEntry.count({ where: { id: entry.id } }))).toBe(1);
        });

        it('leaves the audit chain whole', async () => {
            expect((await verifyAuditChain(A)).valid).toBe(true);
        });
    });
});
