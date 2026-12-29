/**
 * The PM module's calendar read (Islestone module A17), against a real
 * database, as `app_user`:
 *
 *   - a project's calendar holds the items due in the window (a closed one
 *     included, shown done), counts the undated ones and leaves out items due
 *     outside the window, deleted items and other projects' items; it carries
 *     the team's cycles overlapping the window, the project's milestones and
 *     due date in the window, and the team's working calendar with only the
 *     window's holidays; a read writes no audit row;
 *   - the list's filters apply through the list's own `where`: the calendar
 *     and the list with the same filters hold the same items in the window;
 *   - a cycle filter shows that cycle's band, a milestone filter that
 *     milestone and the team's calendar;
 *   - cycles and milestones a caller may not read are named in `omitted`,
 *     never silently dropped;
 *   - a window longer than 62 days or reversed is a 400 `CALENDAR_RANGE`;
 *   - a window over 2,000 items is refused with the count, never cut; a
 *     narrower filter is read;
 *   - a guest and a person with no role in the module are refused, audited;
 *     another workspace sees nothing;
 *   - the route answers the usecase's read, a field filter included, and
 *     refuses a missing or malformed window.
 *
 * Islestone's `tests/integration/work-item-calendar.test.ts`, same licensor.
 */
import { NextRequest } from 'next/server';
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import type { RequestContext } from '@/app-layer/types';

let mockCtx: RequestContext;
jest.mock('@/app-layer/context', () => ({ ...jest.requireActual('@/app-layer/context'), getTenantCtx: async () => mockCtx }));

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { fromEpochDay, todayIn } from '@/app-layer/domain/pm/schedule/calendar';
import { createCycle, setWorkItemCycle } from '@/app-layer/usecases/pm/cycle';
import { createMilestone, setWorkItemMilestone } from '@/app-layer/usecases/pm/milestone';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, deleteWorkItem, listWorkItems, setWorkItemState } from '@/app-layer/usecases/pm/work-item';
import { getWorkItemCalendar } from '@/app-layer/usecases/pm/work-item-calendar';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { addTeamHolidays, setTeamWorkingCalendar } from '@/app-layer/usecases/pm/working-calendar';
import { AppError } from '@/lib/errors/types';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { CALENDAR_ITEM_LIMIT, type CalendarResponse } from '@/lib/pm/work-items/calendar';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-cal-a-${SUITE}`;
const B = `pm-cal-b-${SUITE}`;
const ORG = `pm-cal-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

function as(key: string, pmRole: string | null = 'MEMBER', inflectRole: Role = 'EDITOR', tenantId = A) {
    const moduleRoles = pmRole ? { PM: pmRole } : {};
    return makeRequestContext(inflectRole, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}
const owner = () => as('owner', 'OWNER', 'OWNER');
/** The member with one key's grants changed, as a narrower role would hold them. */
function without(domain: string, action: string): RequestContext {
    const ctx = as('ana');
    const held = ctx.appPermissions as unknown as Record<string, Record<string, boolean>>;
    return { ...ctx, appPermissions: { ...held, [domain]: { ...held[domain], [action]: false } } as never };
}

/** The window: a 42-day grid starting on 2031-03-03 (a Monday). */
const FROM = '2031-03-03';
const TO = '2031-04-13';
const d = (offset: number) => fromEpochDay(Math.round(Date.parse(`${FROM}T00:00:00Z`) / 86_400_000) + offset);
const WINDOW = { from: FROM, to: TO };

describeFn('the PM calendar', () => {
    let teamId = '';
    let otherTeamId = '';
    let projectId = '';
    let otherProjectId = '';
    let bigProjectId = '';
    let typeId = '';
    let cycleId = '';
    let milestoneId = '';
    const ids: Record<string, string> = {};

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const key of ['owner', 'ana', 'boris', 'ownerB']) {
            const email = `pm-cal-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        }
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.owner!, role: 'OWNER' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.ana!, role: 'EDITOR' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.boris!, role: 'EDITOR' } });
        await prisma.tenantMembership.create({ data: { tenantId: B, userId: users.ownerB!, role: 'OWNER' } });
        teamId = (await createTeam(owner(), { name: 'Core' })).id;
        otherTeamId = (await createTeam(owner(), { name: 'Edge' })).id;
        typeId = (await listWorkItemTypes(owner()))[0]!.id;
        projectId = (await createProject(owner(), { teamId, name: 'Platform', keyPrefix: 'CLP', dueDate: d(30) })).id;
        otherProjectId = (await createProject(owner(), { teamId: otherTeamId, name: 'Mobile', keyPrefix: 'CLM' })).id;
        bigProjectId = (await createProject(owner(), { teamId, name: 'Backlog', keyPrefix: 'CLB' })).id;

        cycleId = (await createCycle(owner(), { teamId, name: 'Spring', startsOn: d(-7), endsOn: d(6) })).id;
        await createCycle(owner(), { teamId, name: 'Summer', startsOn: d(100), endsOn: d(113) });
        await createCycle(owner(), { teamId: otherTeamId, name: 'Edge one', startsOn: d(0), endsOn: d(13) });
        milestoneId = (await createMilestone(owner(), projectId, { name: 'Beta', dueDate: d(20) })).id;
        await createMilestone(owner(), projectId, { name: 'GA', dueDate: d(80) });
        await createMilestone(owner(), projectId, { name: 'Someday' });
        await setTeamWorkingCalendar(owner(), teamId, { timeZone: 'Europe/Sofia', workingWeekdays: [1, 2, 3, 4, 5] });
        await addTeamHolidays(owner(), teamId, { holidays: [{ day: d(2), name: 'Liberation Day' }, { day: d(90), name: 'Later' }] });

        const mk = async (title: string, input: Record<string, unknown> = {}, project = projectId) => {
            ids[title] = (await createWorkItem(owner(), { projectId: project, typeId, title, ...input })).id;
        };
        await mk('First', { dueDate: d(0) });
        await mk('Last', { startDate: d(39), dueDate: d(41) });
        await mk('Shipped', { dueDate: d(10) });
        await mk('Before', { dueDate: d(-1) });
        await mk('After', { dueDate: d(42) });
        await mk('Undated');
        await mk('Gone', { dueDate: d(5) });
        await mk('Elsewhere', { dueDate: d(5) }, otherProjectId);
        await setWorkItemCycle(owner(), ids.First!, { cycleId });
        await setWorkItemMilestone(owner(), ids.Shipped!, { milestoneId });
        await deleteWorkItem(owner(), ids.Gone!);
        const done = await prisma.workflowState.findFirstOrThrow({ where: { tenantId: A, teamId, category: 'DONE', archivedAt: null } });
        await setWorkItemState(owner(), ids.Shipped!, { stateId: done.id });
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: { in: [A, B] } }, data: { assigneeId: null, waitingOnUserId: null, cycleId: null, milestoneId: null } });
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

    const titles = (c: CalendarResponse) => c.items.map((i) => i.title).sort();

    it("a project's calendar: the window's items, the undated counted, cycles, milestones, its due date and its team's calendar", async () => {
        const auditBefore = await prisma.auditLog.count({ where: { tenantId: A } });
        const c = await getWorkItemCalendar(as('ana'), { projectId, ...WINDOW });
        expect(titles(c)).toEqual(['First', 'Last', 'Shipped']);
        expect(c.items.find((i) => i.title === 'Shipped')).toMatchObject({ stateCategory: 'DONE', dueDate: d(10), milestoneId, key: expect.stringMatching(/^CLP-\d+$/) });
        expect(c.items.find((i) => i.title === 'Last')).toMatchObject({ startDate: d(39), dueDate: d(41) });
        expect(c.noDueDate).toBe(1);
        // The project's team's cycles overlapping the window, never another team's or one outside it.
        expect(c.cycles.map((cy) => cy.name)).toEqual(['Spring']);
        expect(c.cycles[0]).toMatchObject({ id: cycleId, teamId, startsOn: d(-7), endsOn: d(6) });
        // The milestones due in the window; an undated one and a later one are not drawn.
        expect(c.milestones).toEqual([{ id: milestoneId, projectId, name: 'Beta', dueDate: d(20) }]);
        expect(c.projects.find((p) => p.id === projectId)).toMatchObject({ dueDate: d(30), keyPrefix: 'CLP', archived: false });
        // The team's calendar, with only the window's holidays; today in its zone.
        expect(c.calendar).toMatchObject({ teamId, timeZone: 'Europe/Sofia', workingWeekdays: [1, 2, 3, 4, 5], holidays: [d(2)] });
        expect(c.asOf).toBe(fromEpochDay(todayIn('Europe/Sofia', new Date())));
        expect(c).toMatchObject({ ...WINDOW, omitted: [], truncated: [] });
        // A read writes nothing.
        expect(await prisma.auditLog.count({ where: { tenantId: A } })).toBe(auditBefore);
    });

    it("the workspace's calendar: every visible project's window, the teams' cycles, the workspace calendar", async () => {
        const c = await getWorkItemCalendar(as('ana'), { ...WINDOW });
        expect(titles(c)).toEqual(['Elsewhere', 'First', 'Last', 'Shipped']);
        expect(c.cycles.map((cy) => cy.name).sort()).toEqual(['Edge one', 'Spring']);
        expect(c.calendar.teamId).toBeNull();
        expect(c.noDueDate).toBe(1);
    });

    it("the list's filters apply: the calendar and the list hold the same items in the window", async () => {
        for (const filters of [{ projectId, stateCategory: 'UNSTARTED,BACKLOG' }, { projectId, q: 'Last' }, { assigneeId: 'none' }, { cycleId }]) {
            const c = await getWorkItemCalendar(as('ana'), { ...filters, ...WINDOW });
            const list = await listWorkItems(as('ana'), { ...filters, limit: 100 });
            const inWindow = list.items.filter((i) => i.dueDate !== null && i.dueDate >= FROM && i.dueDate <= TO);
            expect(c.items.map((i) => i.id).sort()).toEqual(inWindow.map((i) => i.id).sort());
        }
    });

    it("a cycle's page shows its band; a milestone's page its milestone and the team's calendar", async () => {
        const byCycle = await getWorkItemCalendar(as('ana'), { cycleId, ...WINDOW });
        expect(titles(byCycle)).toEqual(['First']);
        expect(byCycle.cycles.map((c) => c.id)).toEqual([cycleId]);
        expect(byCycle.calendar.teamId).toBe(teamId);
        const byMilestone = await getWorkItemCalendar(as('ana'), { milestoneId, ...WINDOW });
        expect(titles(byMilestone)).toEqual(['Shipped']);
        expect(byMilestone.milestones.map((m) => m.name)).toEqual(['Beta']);
        expect(byMilestone.calendar.teamId).toBe(teamId);
    });

    it('cycles and milestones a caller may not read are named as omitted, never silently dropped', async () => {
        const noCycles = await getWorkItemCalendar(without('pm_cycles', 'view'), { projectId, ...WINDOW });
        expect(noCycles).toMatchObject({ cycles: [], omitted: ['cycles'] });
        expect(noCycles.milestones).toHaveLength(1);
        const noProjects = await getWorkItemCalendar(without('pm_projects', 'view'), { projectId, ...WINDOW });
        expect(noProjects).toMatchObject({ milestones: [], omitted: ['milestones'] });
        expect(noProjects.projects.every((p) => p.dueDate === null)).toBe(true);
        expect(titles(noProjects)).toEqual(['First', 'Last', 'Shipped']);
    });

    it('a window longer than 62 days, or reversed, is a 400 CALENDAR_RANGE', async () => {
        await expect(getWorkItemCalendar(as('ana'), { from: FROM, to: d(62) })).rejects.toMatchObject({ status: 400, details: { reason: 'CALENDAR_RANGE' } });
        await expect(getWorkItemCalendar(as('ana'), { from: TO, to: FROM })).rejects.toMatchObject({ status: 400, details: { reason: 'CALENDAR_RANGE' } });
        await expect(getWorkItemCalendar(as('ana'), { from: FROM, to: d(61) })).resolves.toMatchObject({ from: FROM });
    });

    it('a guest and a person with no role are refused, audited; another workspace sees nothing', async () => {
        await expect(getWorkItemCalendar(as('boris', 'GUEST'), WINDOW)).rejects.toMatchObject({ status: 403 });
        await expect(getWorkItemCalendar(as('boris', null), WINDOW)).rejects.toMatchObject({ status: 403 });
        expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED', userId: users.boris } })).toBeGreaterThanOrEqual(2);
        // A guest's context that no listed request made (8.4f) sees no project whatever keys it holds, so no item, milestone or project.
        const guest = { ...as('boris', 'GUEST'), appPermissions: as('boris', 'VIEWER').appPermissions };
        expect(await getWorkItemCalendar(guest, { projectId, ...WINDOW })).toMatchObject({ items: [], noDueDate: 0, milestones: [], projects: [], cycles: [] });
        expect(await getWorkItemCalendar(guest, { milestoneId, ...WINDOW })).toMatchObject({ items: [], milestones: [], projects: [], cycles: [] });
        const elsewhere = await getWorkItemCalendar(as('ownerB', 'OWNER', 'OWNER', B), { projectId, cycleId, milestoneId, ...WINDOW });
        expect(elsewhere).toMatchObject({ items: [], noDueDate: 0, cycles: [], milestones: [], projects: [] });
    });

    it('a window over 2,000 items is refused with the count; a narrower filter is read', async () => {
        const state = await prisma.workflowState.findFirstOrThrow({ where: { tenantId: A, teamId, category: 'BACKLOG', archivedAt: null } });
        const n = CALENDAR_ITEM_LIMIT + 1;
        await prisma.workItem.createMany({
            data: Array.from({ length: n }, (_, i) => ({
                tenantId: A,
                projectId: bigProjectId,
                teamId,
                typeId,
                stateId: state.id,
                stateCategory: 'BACKLOG' as const,
                number: 100_000 + i,
                title: i === 0 ? 'needle' : `bulk ${i}`,
                sortKey: `a${String(i).padStart(6, '0')}`,
                dueDate: new Date(`${d(i % 42)}T00:00:00Z`),
                createdByUserId: users.owner!,
            })),
        });
        let refusal: unknown;
        try {
            await getWorkItemCalendar(as('ana'), { projectId: bigProjectId, ...WINDOW });
        } catch (err) {
            refusal = err;
        }
        expect(refusal).toBeInstanceOf(AppError);
        expect(refusal).toMatchObject({ status: 422, code: 'CALENDAR_TOO_LARGE', details: { reason: 'CALENDAR_TOO_LARGE', count: n, limit: CALENDAR_ITEM_LIMIT } });
        const narrow = await getWorkItemCalendar(as('ana'), { projectId: bigProjectId, q: 'needle', ...WINDOW });
        expect(titles(narrow)).toEqual(['needle']);
    });

    describe('the route', () => {
        const call = async (ctx: RequestContext, query: string) => {
            mockCtx = ctx;
            const mod = (await import('@/app/api/t/[tenantSlug]/pm/work-items/calendar/route')) as unknown as Record<string, (req: NextRequest, c: { params: Promise<Record<string, string>> }) => Promise<Response>>;
            const res = await mod.GET!(new NextRequest(`http://localhost/api/t/${A}/pm/work-items/calendar?${query}`), { params: Promise.resolve({ tenantSlug: A }) });
            return { status: res.status, body: (await res.json()) as CalendarResponse };
        };
        const window = `from=${FROM}&to=${TO}`;

        it("answers the usecase's read, the list's order and page size put aside", async () => {
            const res = await call(as('boris', 'VIEWER'), `projectId=${projectId}&order=updated&limit=1&${window}`);
            expect(res.status).toBe(200);
            expect(res.body).toEqual(await getWorkItemCalendar(as('boris', 'VIEWER'), { projectId, ...WINDOW }));
            expect(res.body.items).toHaveLength(3);
        });

        it('refuses a missing, malformed or too long window, an unknown filter and a field it does not know with a 400', async () => {
            for (const query of [`projectId=${projectId}`, `from=2031-02-30&to=${TO}`, `from=${FROM}&to=2031-12-31`, `colour=red&${window}`, `cf.nope=set&${window}`]) {
                expect([query, (await call(as('ana'), query)).status]).toEqual([query, 400]);
            }
        });

        it('refuses a guest, with an AUTHZ_DENIED row naming the key', async () => {
            const where = { tenantId: A, action: 'AUTHZ_DENIED', entityId: 'pm_work_items.view' };
            const before = await prisma.auditLog.count({ where });
            expect((await call(as('boris', 'GUEST'), window)).status).toBe(403);
            expect(await prisma.auditLog.count({ where })).toBe(before + 1);
        });
    });
});
