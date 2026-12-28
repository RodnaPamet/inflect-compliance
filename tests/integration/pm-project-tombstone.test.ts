/**
 * A purged project somebody recorded time in leaves a tombstone (Islestone
 * modules A19 and A20; its owner decisions 281 and 305), against a real
 * database, as `app_user`:
 *
 *   - the catalogue: `Project.purgedAt` and its CHECK, the team CHECK, the time
 *     entries' link DEFERRABLE INITIALLY IMMEDIATE;
 *   - a purge of a project no time names deletes it, as before;
 *   - one that time names keeps the row (key, name, stamps, `purgedAt`; no team,
 *     due date or initiative) and its rates, removes its items and everything it
 *     holds, and keeps every entry, an approved week's too: the week, the sheet,
 *     the totals with their amounts and the export read as before;
 *   - nothing but time reads it: not restored, listed, opened by its key or
 *     purged again, its key never reused, its team free to be deleted;
 *   - one workspace's purge leaves another's, and the purge of a whole deleted
 *     workspace leaves nothing of a tombstone or its time.
 *
 * Islestone's `tests/integration/project-tombstone.test.ts` (3.4c and 3.4d),
 * same licensor.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { getBillableRates, setProjectRate } from '@/app-layer/usecases/pm/billable-rate';
import { createCustomField } from '@/app-layer/usecases/pm/custom-field';
import { createIntakeForm } from '@/app-layer/usecases/pm/intake-form';
import { setProjectIntake } from '@/app-layer/usecases/pm/intake-settings';
import { createMilestone } from '@/app-layer/usecases/pm/milestone';
import { createPage } from '@/app-layer/usecases/pm/page';
import { createProject, deleteProject, getProject, listDeletedProjects, listProjects, restoreProject } from '@/app-layer/usecases/pm/project';
import { createRecipientList } from '@/app-layer/usecases/pm/recipient-list';
import { createSavedView } from '@/app-layer/usecases/pm/saved-view';
import { createTeam, deleteTeam } from '@/app-layer/usecases/pm/team';
import { addTimeEntry, deleteTimeEntry, getTimeWeek } from '@/app-layer/usecases/pm/time-entry';
import { exportTimeEntries, getTimeTotals } from '@/app-layer/usecases/pm/time-totals';
import { approveTimesheet, getTimesheet, setTimeSettings, submitTimesheet } from '@/app-layer/usecases/pm/timesheet';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { purgeWorkspaceWorkItems, WORK_ITEM_PURGE_DAYS } from '@/app-layer/usecases/pm/work-item-purge';
import { createWorkItemTemplate } from '@/app-layer/usecases/pm/work-item-template';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import { verifyAuditChain } from '@/lib/audit';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { runInPmContext } from '@/lib/pm/db-context';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-tomb-a-${SUITE}`;
const B = `pm-tomb-b-${SUITE}`;
/** A workspace deleted and purged whole. */
const C = `pm-tomb-c-${SUITE}`;
const ALL = [A, B, C];
const ORG = `pm-tomb-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

function as(key: string, pmRole: string, inflectRole: Role, tenantId = A) {
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(inflectRole, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules: ['PM'],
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

/** A day of the week starting 2003-03-03 (a Monday), `n` days in: long past. */
const day = (n: number) => new Date(Date.UTC(2003, 2, 3) + n * 86_400_000).toISOString().slice(0, 10);
const later = () => new Date(Date.now() + (WORK_ITEM_PURGE_DAYS + 1) * 86_400_000);
const purge = async (tenantId = A) => purgeWorkspaceWorkItems(await buildTenantSystemJobContext({ tenantId, job: 'pm-work-item-purge' }), later());
const row = (id: string) => prisma.project.findUniqueOrThrow({ where: { id } });

describeFn('project tombstones', () => {
    let owner: ReturnType<typeof as>;
    let member: ReturnType<typeof as>;
    let ownerB: ReturnType<typeof as>;
    let typeId = '';
    let teamId = '';

    /** A project with an item and its sub-item. */
    async function world(prefix: string, ctx = owner, team = teamId, type = typeId) {
        const project = await createProject(ctx, { teamId: team, name: `Project ${prefix}`, keyPrefix: prefix, dueDate: '2003-12-31' });
        const item = await createWorkItem(ctx, { projectId: project.id, typeId: type, title: `${prefix} work` });
        await createWorkItem(ctx, { projectId: project.id, typeId: type, title: `${prefix} sub`, parentId: item.id });
        return { projectId: project.id, itemId: item.id };
    }

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = ALL.join(',');
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of ALL) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, role, tenantId, pmRole] of [
            ['owner', 'OWNER', A, 'OWNER'],
            ['member', 'EDITOR', A, 'MEMBER'],
            ['ownerB', 'OWNER', B, 'OWNER'],
            ['ownerC', 'OWNER', C, 'OWNER'],
            ['memberC', 'EDITOR', C, 'MEMBER'],
        ] as Array<[string, Role, string, string]>) {
            const email = `pm-tomb-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
            await prisma.tenantModuleRole.create({ data: { tenantId, userId: users[key]!, module: 'PM', role: pmRole as never } });
        }
        owner = as('owner', 'OWNER', 'OWNER');
        member = as('member', 'MEMBER', 'EDITOR');
        ownerB = as('ownerB', 'OWNER', 'OWNER', B);
        teamId = (await createTeam(owner, { name: 'Clients' })).id;
        typeId = (await listWorkItemTypes(owner))[0]!.id;
        await setTimeSettings(owner, { currency: 'EUR', approvalRequired: true });
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const all = { in: ALL };
        await deleteAuditRowsForTenants(prisma, ALL);
        await prisma.tenant.updateMany({ where: { id: all }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId: all } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: all } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: all } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: all } });
        await prisma.tenant.deleteMany({ where: { id: all } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        const people = [...Object.values(users), ...ALL.map((t) => `sys_${t}`)];
        await deleteAuditRowsForUsers(prisma, people);
        await prisma.user.deleteMany({ where: { id: { in: people } } });
        await prisma.$disconnect();
    });

    it('the catalogue: the mark, both CHECKs and the deferrable link; a live or deleted project keeps its team and its time', async () => {
        const checks = await prisma.$queryRaw<Array<{ name: string; def: string }>>`
            SELECT conname::text AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint
             WHERE conrelid = 'pm."Project"'::regclass AND contype = 'c' AND conname IN ('Project_purged_is_tombstone', 'Project_team_unless_tombstone') ORDER BY 1`;
        expect(checks).toEqual([
            { name: 'Project_purged_is_tombstone', def: 'CHECK ((("purgedAt" IS NULL) OR (("deletedAt" IS NOT NULL) AND ("dueDate" IS NULL) AND ("initiativeId" IS NULL))))' },
            { name: 'Project_team_unless_tombstone', def: 'CHECK ((("teamId" IS NOT NULL) OR ("purgedAt" IS NOT NULL)))' },
        ]);
        const link = await prisma.$queryRaw<Array<{ condeferrable: boolean; condeferred: boolean }>>`
            SELECT condeferrable, condeferred FROM pg_constraint WHERE conname = 'TimeEntry_projectId_tenantId_fkey' AND conrelid = 'pm."TimeEntry"'::regclass`;
        expect(link).toEqual([{ condeferrable: true, condeferred: false }]);
        const w = await world('TBA');
        await addTimeEntry(member, { workItemId: w.itemId, workDate: day(70), minutes: 5 });
        await expect(prisma.project.delete({ where: { id: w.projectId } })).rejects.toThrow(/TimeEntry_projectId_tenantId_fkey/);
        await expect(prisma.project.update({ where: { id: w.projectId }, data: { teamId: null } })).rejects.toThrow(/Project_team_unless_tombstone/);
        await expect(prisma.project.update({ where: { id: w.projectId }, data: { purgedAt: new Date() } })).rejects.toThrow(/Project_purged_is_tombstone/);
    });

    it('a purged project no time names is deleted, as before', async () => {
        const w = await world('TBN');
        await deleteProject(owner, w.projectId);
        expect(await purge()).toEqual({ items: 2, projects: 1, tombstones: 0 });
        expect(await prisma.project.count({ where: { id: w.projectId } })).toBe(0);
        expect(await reasonOf(createProject(owner, { teamId, name: 'Again', keyPrefix: 'TBN' }))).toBe('KEY_PREFIX_TAKEN');
    });

    it('a project restored and deleted again since the purge read it is kept', async () => {
        const w = await world('TBK');
        await addTimeEntry(member, { workItemId: w.itemId, workDate: day(1), minutes: 15, billable: false });
        await deleteProject(owner, w.projectId);
        const before = new Date(Date.now() - WORK_ITEM_PURGE_DAYS * 86_400_000);
        expect(await runInPmContext(owner, (db) => WorkItemRepository.tombstoneProject(db, owner, w.projectId, before, new Date()))).toBe(0);
        expect(await prisma.project.findUniqueOrThrow({ where: { id: w.projectId }, select: { purgedAt: true, teamId: true } })).toEqual({ purgedAt: null, teamId });
        // What the later tests count starts without it.
        await prisma.timeEntry.deleteMany({ where: { projectId: w.projectId } });
        await prisma.workItem.deleteMany({ where: { projectId: w.projectId } });
        await prisma.project.delete({ where: { id: w.projectId } });
    });

    it("a tombstone of one time names: its children gone; its entries, their approved week, the totals' amounts and the export as they were", async () => {
        const w = await world('TBT');
        const where = { where: { projectId: w.projectId } };
        await createCustomField(owner, w.projectId, { name: 'Stage', type: 'TEXT' });
        await createMilestone(owner, w.projectId, { name: 'Launch' });
        await createWorkItemTemplate(owner, w.projectId, { name: 'Template', title: 'From it' });
        await createRecipientList(owner, w.projectId, { name: 'Desk', userIds: [member.userId] });
        await setProjectIntake(owner, w.projectId, { enabled: true, notifyUserIds: [] });
        await createIntakeForm(owner, { projectId: w.projectId, name: 'Form', definition: { fields: [] } } as Parameters<typeof createIntakeForm>[1]);
        await createSavedView(member, { name: 'Ours', visibility: 'SHARED', projectId: w.projectId, layout: 'LIST', config: { filters: {}, sort: 'manual', laneBy: 'none' } });
        await createPage(owner, { projectId: w.projectId, title: 'Notes' });
        const rates = [await setProjectRate(owner, w.projectId, { effectiveFrom: day(0), hourlyRateMinor: 12_000 }), await setProjectRate(owner, w.projectId, { effectiveFrom: day(8), hourlyRateMinor: null })];
        // One entry of an approved week, its rate fixed, and one of an open week that the rates still price.
        const frozen = await addTimeEntry(member, { workItemId: w.itemId, workDate: day(1), minutes: 90, billable: true, description: 'kept text' });
        const sheet = (await submitTimesheet(member, { week: day(0) })).timesheet!;
        await approveTimesheet(owner, sheet.id);
        const open = await addTimeEntry(member, { workItemId: w.itemId, workDate: day(7), minutes: 30, billable: true });
        const filter = { from: day(0), to: day(13) };
        const read = async () => {
            const [approved, following, totals] = [await getTimesheet(owner, sheet.id), await getTimeWeek(member, { week: day(7) }), await getTimeTotals(owner, { filter, groupBy: 'project' })];
            return {
                sheet: { status: approved.timesheet.status, sums: approved.sums, days: approved.dayTotals },
                week: { total: following.totalMinutes, days: following.dayTotals },
                totals: { total: totals.total, groups: totals.groups.map(({ subject: _, ...numbers }) => numbers) },
            };
        };
        const before = await read();
        expect(before.totals.total).toMatchObject({ minutes: 120, amountMinor: 24_000 });
        expect(before.sheet).toMatchObject({ status: 'APPROVED', sums: { minutes: 90 } });
        await deleteProject(owner, w.projectId);
        const deleted = await row(w.projectId);

        expect(await purge()).toEqual({ items: 2, projects: 1, tombstones: 1 });

        const { updatedAt: _changed, purgedAt, ...kept } = await row(w.projectId);
        expect(purgedAt).toBeInstanceOf(Date);
        const { updatedAt: _was, purgedAt: _none, ...then } = deleted;
        expect(kept).toEqual({ ...then, teamId: null, dueDate: null, version: then.version + 1 });
        const left = {
            items: await prisma.workItem.count(where),
            fields: await prisma.customField.count(where),
            milestones: await prisma.milestone.count(where),
            templates: await prisma.workItemTemplate.count(where),
            lists: await prisma.recipientList.count(where),
            intake: await prisma.projectIntake.count(where),
            forms: await prisma.intakeForm.count(where),
            views: await prisma.savedView.count(where),
            pages: await prisma.page.count(where),
        };
        expect(left).toEqual({ items: 0, fields: 0, milestones: 0, templates: 0, lists: 0, intake: 0, forms: 0, views: 0, pages: 0 });
        expect(await prisma.timeEntry.findMany({ ...where, orderBy: { workDate: 'asc' }, select: { id: true, workItemId: true, minutes: true, frozenRateMinor: true } })).toEqual([
            { id: frozen.id, workItemId: null, minutes: 90, frozenRateMinor: 12_000 },
            { id: open.id, workItemId: null, minutes: 30, frozenRateMinor: null },
        ]);

        expect(await read()).toEqual(before);
        const [group] = (await getTimeTotals(member, { filter, groupBy: 'project' })).groups;
        expect(group!.subject).toEqual({ kind: 'project', projectId: w.projectId, name: 'Project TBT', keyPrefix: 'TBT', teamId: null, deleted: true });
        expect((await getTimeWeek(member, { week: day(7) })).entries.map((e) => e.item)).toEqual([{ kind: 'deleted' }]);
        const csv = String((await exportTimeEntries(owner, { filter, format: 'csv', locale: 'en' })).body).split('\n');
        expect(csv.slice(1)).toEqual([
            `"${day(1)}","member","TBT","Deleted item","","1.50","90","Yes","120.00","180.00","kept text"`,
            `"${day(7)}","member","TBT","Deleted item","","0.50","30","Yes","120.00","60.00",""`,
        ]);
        // The rates are the same rows, a removed level ("no rate from") among them.
        const ofProject = (await getBillableRates(owner)).rates.filter((r) => r.projectId === w.projectId);
        expect(ofProject.map((r) => [r.id, r.effectiveFrom, r.hourlyRateMinor])).toEqual(rates.map((r) => [r.id, r.effectiveFrom, r.hourlyRateMinor]));
        const audit = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, action: 'WORK_ITEM_PURGED' }, orderBy: { createdAt: 'desc' } });
        expect(audit.metadataJson).toEqual(expect.objectContaining({ items: 2, projects: 1, tombstones: 1 }));
    });

    it('nothing but time reads a tombstone: not restored, listed, opened or purged again; its key is never reused; it stays when its time goes', async () => {
        const w = await world('TBR');
        const entry = await addTimeEntry(member, { workItemId: w.itemId, workDate: day(21), minutes: 15 });
        await deleteProject(owner, w.projectId);
        expect((await purge()).tombstones).toBe(1);
        expect(await reasonOf(restoreProject(owner, w.projectId))).toMatch(/^404/);
        expect(await reasonOf(getProject(owner, w.projectId))).toMatch(/^404/);
        expect(await reasonOf(setProjectRate(owner, w.projectId, { effectiveFrom: day(0), hourlyRateMinor: 1 }))).toMatch(/^404/);
        expect((await listProjects(owner, { includeArchived: true })).filter((p) => p.id === w.projectId)).toEqual([]);
        // Deleted a moment ago by its own date, and yet not offered back (f5).
        expect((await row(w.projectId)).deletedAt!.getTime()).toBeGreaterThan(Date.now() - 60_000);
        expect((await listDeletedProjects(owner)).projects.filter((p) => p.id === w.projectId)).toEqual([]);
        expect(await purge()).toEqual({ items: 0, projects: 0, tombstones: 0 });
        expect(await reasonOf(createProject(owner, { teamId, name: 'Again', keyPrefix: 'TBR' }))).toBe('KEY_PREFIX_TAKEN');
        await expect(prisma.project.update({ where: { id: w.projectId }, data: { deletedAt: null } })).rejects.toThrow(/Project_purged_is_tombstone/);
        await deleteTimeEntry(member, entry.id);
        await purge();
        expect(await prisma.project.count({ where: { id: w.projectId } })).toBe(1);
    });

    it('a team only tombstones named is deleted; one a deleted project still names is held', async () => {
        const team = await createTeam(owner, { name: 'Closing' });
        const w = await world('TBH', owner, team.id);
        await addTimeEntry(member, { workItemId: w.itemId, workDate: day(28), minutes: 10 });
        await deleteProject(owner, w.projectId);
        expect(await reasonOf(deleteTeam(owner, team.id))).toBe('TEAM_HAS_PROJECTS');
        await purge();
        await deleteTeam(owner, team.id);
        expect(await prisma.team.count({ where: { id: team.id } })).toBe(0);
        expect(await prisma.timeEntry.count({ where: { projectId: w.projectId } })).toBe(1);
    });

    it("one workspace's purge leaves another's projects, and another workspace never reads a tombstone; the audit chain is whole", async () => {
        const w = await world('TBI');
        await addTimeEntry(member, { workItemId: w.itemId, workDate: day(35), minutes: 10 });
        await deleteProject(owner, w.projectId);
        expect(await purge(B)).toEqual({ items: 0, projects: 0, tombstones: 0 });
        expect((await row(w.projectId)).purgedAt).toBeNull();
        await purge();
        expect((await row(w.projectId)).purgedAt).toBeInstanceOf(Date);
        expect(await runInPmContext(ownerB, (db) => db.project.count({ where: { id: w.projectId } }))).toBe(0);
        expect(await runInPmContext(ownerB, (db) => db.project.deleteMany({ where: { id: w.projectId } }))).toEqual({ count: 0 });
        expect((await verifyAuditChain(A)).valid).toBe(true);
    });

    it('the purge of a whole deleted workspace removes a tombstone, its rates and its time, an approved week among it', async () => {
        const ownerC = as('ownerC', 'OWNER', 'OWNER', C);
        const memberC = as('memberC', 'MEMBER', 'EDITOR', C);
        await setTimeSettings(ownerC, { currency: 'EUR', approvalRequired: true });
        const team = (await createTeam(ownerC, { name: 'Core' })).id;
        const type = (await listWorkItemTypes(ownerC))[0]!.id;
        const w = await world('CCC', ownerC, team, type);
        await setProjectRate(ownerC, w.projectId, { effectiveFrom: day(0), hourlyRateMinor: 5_000 });
        await addTimeEntry(memberC, { workItemId: w.itemId, workDate: day(1), minutes: 60, billable: true });
        await approveTimesheet(ownerC, (await submitTimesheet(memberC, { week: day(0) })).timesheet!.id);
        await deleteProject(ownerC, w.projectId);
        expect((await purge(C)).tombstones).toBe(1);
        const where = { where: { tenantId: C } };
        const counts = async () => ({
            projects: await prisma.project.count(where),
            entries: await prisma.timeEntry.count(where),
            sheets: await prisma.timesheet.count(where),
            rates: await prisma.billableRate.count(where),
            teams: await prisma.team.count(where),
        });
        expect(await counts()).toEqual({ projects: 1, entries: 1, sheets: 1, rates: 1, teams: 1 });
        await prisma.tenant.update({ where: { id: C }, data: { deletedAt: new Date() } });

        await purgeSoftDeletedTenants({ tenantId: C });

        expect(await counts()).toEqual({ projects: 0, entries: 0, sheets: 0, rates: 0, teams: 0 });
    });
});
