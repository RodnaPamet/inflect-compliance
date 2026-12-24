/**
 * A PM project's due date and start after due (Islestone module A14),
 * against a real database:
 *
 *   - a project's due date is set on create and changed on edit, returned as
 *     `YYYY-MM-DD`, audited by naming the field, and moves no item or
 *     milestone; a viewer cannot change it;
 *   - a project template carries it as an offset from the day it is saved,
 *     dated from today when used, unless the create names its own;
 *   - start after due is refused on every date write (400 `START_AFTER_DUE`):
 *     a create, an edit of either date, the bulk due-date change, which names
 *     the items; an edit that touches neither date is not refused;
 *   - a repeat whose source has its start after its due date makes copies
 *     without a start, named in `skipped`.
 *
 * Islestone's `tests/integration/project-due-date.test.ts`, same licensor, on
 * the module's tables, keys and contexts.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { addDays, dayKey } from '@/app-layer/domain/pm/cycle';
import { cycleToday } from '@/app-layer/usecases/pm/cycle';
import { createMilestone, listMilestones } from '@/app-layer/usecases/pm/milestone';
import { createProject, getProject, listProjects, restoreProject, deleteProject, setProjectArchived, updateProject } from '@/app-layer/usecases/pm/project';
import { saveProjectAsTemplate } from '@/app-layer/usecases/pm/project-template';
import { setWorkItemRecurrence } from '@/app-layer/usecases/pm/recurrence';
import { runWorkspaceRecurrences } from '@/app-layer/usecases/pm/recurrence-run';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, getWorkItem, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { bulkSetWorkItemDueDate } from '@/app-layer/usecases/pm/work-item-bulk';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-pdue-${SUITE}`;
const ORG = `pm-pdue-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

/** A context of `key`, holding `pmRole`'s keys. */
function as(key: string, pmRole: string, inflectRole: Role = 'OWNER') {
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(inflectRole, {
        tenantId: A,
        tenantSlug: A,
        userId: users[key],
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}

const reason = (p: Promise<unknown>) =>
    p.then(
        () => 'written',
        (e: { details?: { reason?: string }; status?: number; message: string }) => e.details?.reason ?? `${e.status}: ${e.message}`,
    );
/** A day `n` days from today, `YYYY-MM-DD`. */
const day = (n: number) => dayKey(addDays(cycleToday(), n));

describeFn("the PM project's due date and start after due", () => {
    let teamId = '';
    let projectId = '';
    let typeId = '';

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, role] of [['owner', 'OWNER'], ['member', 'EDITOR'], ['viewer', 'READER']] as const) {
            const email = `pm-pdue-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
            await prisma.tenantMembership.create({ data: { tenantId: A, userId: users[key], role } });
        }
        const owner = as('owner', 'OWNER');
        teamId = (await createTeam(owner, { name: 'Core' })).id;
        projectId = (await createProject(owner, { teamId, name: 'Dated', keyPrefix: 'DAT', dueDate: '2027-03-14' })).id;
        typeId = (await listWorkItemTypes(owner))[0]!.id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A]);
        await prisma.tenant.updateMany({ where: { id: A }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: A }, data: { assigneeId: null, milestoneId: null } });
        // The bells the writes above rang (A12b).
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: A } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: A } });
        await prisma.tenant.deleteMany({ where: { id: A } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    describe("a project's due date (decision 188)", () => {
        it('is set on create, read as YYYY-MM-DD, and audited by name', async () => {
            const viewer = as('viewer', 'VIEWER');
            expect((await getProject(viewer, projectId)).dueDate).toBe('2027-03-14');
            expect((await listProjects(viewer)).find((p) => p.id === projectId)?.dueDate).toBe('2027-03-14');
            const created = await prisma.auditLog.findFirst({ where: { tenantId: A, entityId: projectId, action: 'PROJECT_CREATED' } });
            expect(created?.detailsJson).toMatchObject({ changedFields: ['dueDate'] });
            const plain = await createProject(as('owner', 'OWNER'), { teamId, name: 'No date', keyPrefix: 'NOD' });
            expect(plain.dueDate).toBeNull();
            const undated = await prisma.auditLog.findFirst({ where: { tenantId: A, entityId: plain.id, action: 'PROJECT_CREATED' } });
            expect(undated?.detailsJson).not.toHaveProperty('changedFields');
        });

        it('is changed and cleared on edit, the version moving, and moves nothing else', async () => {
            const owner = as('owner', 'OWNER');
            const member = as('member', 'MEMBER');
            await createMilestone(owner, projectId, { name: 'Beta', dueDate: '2027-02-01' });
            const item = await createWorkItem(owner, { projectId, typeId, title: 'Untouched', dueDate: '2027-04-01' });
            const before = await getProject(owner, projectId);
            const changed = await updateProject(member, projectId, { dueDate: '2027-05-01' });
            expect(changed).toMatchObject({ dueDate: '2027-05-01', version: before.version + 1 });
            const entry = await prisma.auditLog.findFirst({ where: { tenantId: A, entityId: projectId, action: 'PROJECT_UPDATED' }, orderBy: { createdAt: 'desc' } });
            expect(entry?.detailsJson).toMatchObject({ changedFields: ['dueDate'] });
            // The same date again changes nothing.
            expect((await updateProject(member, projectId, { dueDate: '2027-05-01' })).version).toBe(changed.version);
            expect((await updateProject(owner, projectId, { dueDate: null })).dueDate).toBeNull();
            expect((await getWorkItem(owner, item.id)).dueDate).toBe('2027-04-01');
            expect((await listMilestones(owner, projectId)).find((m) => m.name === 'Beta')?.dueDate).toBe('2027-02-01');
            expect(await reason(updateProject(as('viewer', 'VIEWER'), projectId, { dueDate: '2027-06-01' }))).toBe('PM_PROJECTS_EDIT_REQUIRED');
            expect(await reason(updateProject(owner, projectId, { dueDate: '2027-02-30' }))).toBe('DUE_DATE_INVALID');
            // The other writes of a project keep and return it.
            await updateProject(owner, projectId, { dueDate: '2027-03-14' });
            expect((await updateProject(owner, projectId, { name: 'Renamed' })).dueDate).toBe('2027-03-14');
            expect((await setProjectArchived(owner, projectId, true)).dueDate).toBe('2027-03-14');
            expect((await setProjectArchived(owner, projectId, false)).dueDate).toBe('2027-03-14');
            await deleteProject(owner, projectId);
            expect((await restoreProject(owner, projectId)).dueDate).toBe('2027-03-14');
        });

        it('a project template carries it as days from today; a due date the create names wins', async () => {
            const owner = as('owner', 'OWNER');
            const source = await createProject(owner, { teamId, name: 'Source', keyPrefix: 'SRC', dueDate: day(30) });
            const template = await saveProjectAsTemplate(owner, { fromProjectId: source.id, name: 'Dated' });
            const made = await createProject(owner, { teamId, name: 'Made', keyPrefix: 'MAD', templateId: template.id });
            expect(made.dueDate).toBe(day(30));
            expect(await getProject(owner, made.id)).toMatchObject({ dueDate: day(30), version: 1 });
            const audited = await prisma.auditLog.findFirst({ where: { tenantId: A, entityId: made.id, action: 'PROJECT_CREATED' } });
            expect(audited?.detailsJson).toMatchObject({ changedFields: ['dueDate'] });
            const named = await createProject(owner, { teamId, name: 'Named', keyPrefix: 'NAM', templateId: template.id, dueDate: day(5) });
            expect((await getProject(owner, named.id)).dueDate).toBe(day(5));
            const cleared = await createProject(owner, { teamId, name: 'Cleared', keyPrefix: 'CLR', templateId: template.id, dueDate: null });
            expect((await getProject(owner, cleared.id)).dueDate).toBeNull();
            const undated = await createProject(owner, { teamId, name: 'Undated', keyPrefix: 'UND' });
            const plain = await saveProjectAsTemplate(owner, { fromProjectId: undated.id, name: 'Undated' });
            expect((await createProject(owner, { teamId, name: 'Plain', keyPrefix: 'PLN', templateId: plain.id })).dueDate).toBeNull();
        });
    });

    describe('start after due is refused', () => {
        it('on a create and on an edit of either date, never on an edit that touches neither', async () => {
            const owner = as('owner', 'OWNER');
            expect(await reason(createWorkItem(owner, { projectId, typeId, title: 'Backwards', startDate: day(5), dueDate: day(2) }))).toBe('START_AFTER_DUE');
            const item = await createWorkItem(owner, { projectId, typeId, title: 'Edited', startDate: day(1), dueDate: day(4) });
            expect(await reason(updateWorkItem(owner, item.id, { startDate: day(6) }))).toBe('START_AFTER_DUE');
            expect(await reason(updateWorkItem(owner, item.id, { dueDate: day(0) }))).toBe('START_AFTER_DUE');
            expect((await updateWorkItem(owner, item.id, { startDate: day(4) })).startDate).toBe(day(4));
            // A row that reached the database another way stays as it is; a title edit is not refused.
            await prisma.workItem.update({ where: { id: item.id }, data: { startDate: new Date(`${day(9)}T00:00:00Z`) } });
            const current = await getWorkItem(owner, item.id);
            expect((await updateWorkItem(owner, item.id, { title: 'Renamed' }, current.version)).startDate).toBe(day(9));
            expect((await updateWorkItem(owner, item.id, { startDate: null })).startDate).toBeNull();
        });

        it('on the bulk due-date change, naming the items, and nothing is written', async () => {
            const owner = as('owner', 'OWNER');
            const a = await createWorkItem(owner, { projectId, typeId, title: 'Bulk a', startDate: day(3) });
            const b = await createWorkItem(owner, { projectId, typeId, title: 'Bulk b' });
            await expect(bulkSetWorkItemDueDate(owner, { workItemIds: [a.id, b.id], dueDate: day(1) })).rejects.toMatchObject({
                status: 400,
                details: { reason: 'START_AFTER_DUE', workItemIds: [a.id] },
            });
            expect((await getWorkItem(owner, b.id)).dueDate).toBeNull();
            await bulkSetWorkItemDueDate(owner, { workItemIds: [a.id, b.id], dueDate: day(3) });
            expect((await getWorkItem(owner, a.id)).dueDate).toBe(day(3));
        });

        it('a repeat whose source has its start after its due date copies no start, and names it', async () => {
            const owner = as('owner', 'OWNER');
            const source = await createWorkItem(owner, { projectId, typeId, title: 'Daily', dueDate: day(0) });
            const rule = await setWorkItemRecurrence(owner, source.id, { frequency: 'DAILY', interval: 1, weekdays: [], leadDays: 0 });
            await prisma.workItem.update({ where: { id: source.id }, data: { startDate: new Date(`${day(2)}T00:00:00Z`) } });
            const sys = await buildTenantSystemJobContext({ tenantId: A, job: 'pm-work-item-recurrence' });
            expect((await runWorkspaceRecurrences(sys, addDays(cycleToday(), 1))).created).toBe(1);
            const copy = await prisma.workItem.findFirst({ where: { tenantId: A, recurrenceId: rule.id, occurrenceOn: new Date(`${day(1)}T00:00:00Z`) } });
            expect(copy?.startDate).toBeNull();
            const entry = await prisma.auditLog.findFirst({ where: { tenantId: A, entityId: copy!.id, action: 'WORK_ITEM_CREATED' } });
            expect(JSON.stringify(entry?.metadataJson)).toContain('startDate:afterDue');
        });
    });
});
