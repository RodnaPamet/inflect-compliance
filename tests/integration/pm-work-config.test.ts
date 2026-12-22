/**
 * The PM module's work configuration (Islestone module A2a): teams and their
 * workflows, work item types, labels and projects, through the usecases the
 * routes call, against a real database.
 *
 * The workspace holds PM (the release flag names it and its organization
 * holds the grant); a second workspace does not, so every usecase answers it
 * 404. Contexts carry the module role's keys (`withModuleRoles`), as the
 * request context builder lays them.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import { createTeam, deleteTeam, getTeam, updateTeam } from '@/app-layer/usecases/pm/team';
import { createWorkflowState, deleteWorkflowState, updateWorkflowState } from '@/app-layer/usecases/pm/workflow-state';
import { createWorkItemType, listWorkItemTypes, updateWorkItemType } from '@/app-layer/usecases/pm/work-item-type';
import { createLabel, deleteLabel, listLabels } from '@/app-layer/usecases/pm/label';
import { createProject, deleteProject, getProject, listProjects, restoreProject, setProjectArchived, updateProject } from '@/app-layer/usecases/pm/project';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-cfg-a-${SUITE}`;
const B = `pm-cfg-b-${SUITE}`;
const ORG = `pm-cfg-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

/** A context of `key` in `tenantId`, holding `pmRole`'s keys. */
function as(key: string, pmRole: string | null, tenantId = A, inflectRole: Role = 'OWNER') {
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

const reason = (p: Promise<unknown>) =>
    p.then(
        () => 'written',
        (e: { details?: { reason?: string }; status?: number; message: string }) => e.details?.reason ?? `${e.status}: ${e.message}`,
    );

describeFn('the PM work configuration', () => {
    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const key of ['owner', 'member']) {
            const email = `pm-cfg-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
            await prisma.tenantMembership.create({ data: { tenantId: A, userId: users[key], role: key === 'owner' ? 'OWNER' : 'EDITOR' } });
        }
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: { in: [A, B] } }, data: { assigneeId: null } });
        // The bells the writes above rang (A12b).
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

    it('a new team carries the seeded workflow (one default, a Done and a Cancelled) and the workspace its default types', async () => {
        const team = await createTeam(as('owner', 'OWNER'), { name: 'Core' });
        expect(team.workflowStates.map((s) => s.name)).toEqual(['Backlog', 'Todo', 'In progress', 'In review', 'Done', 'Cancelled']);
        expect(team.workflowStates.filter((s) => s.isDefault).map((s) => s.name)).toEqual(['Todo']);
        expect((await listWorkItemTypes(as('owner', 'OWNER'))).map((t) => t.name)).toEqual(['Feature', 'Bug', 'Chore']);
        expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'TEAM_CREATED', entityId: team.id } })).toBe(1);
    });

    it('the keys come from the module role: a MEMBER reads but does not configure, and the refusal is audited', async () => {
        const team = (await prisma.team.findFirstOrThrow({ where: { tenantId: A, name: 'Core' } }));
        expect((await getTeam(as('member', 'MEMBER', A, 'EDITOR'), team.id)).id).toBe(team.id);
        expect(await reason(createTeam(as('member', 'MEMBER', A, 'EDITOR'), { name: 'Nope' }))).toBe('PM_ADMIN_MANAGE_REQUIRED');
        expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED', userId: users.member } })).toBeGreaterThan(0);
        // No module role reads nothing.
        expect(await reason(getTeam(as('member', null, A, 'EDITOR'), team.id))).toBe('PM_PROJECTS_VIEW_REQUIRED');
    });

    it('a workspace that does not hold PM is a 404 for every usecase', async () => {
        expect(await reason(createTeam(as('owner', 'OWNER', B), { name: 'Elsewhere' }))).toBe('MODULE_NOT_GRANTED');
        expect(await reason(listProjects(as('owner', 'OWNER', B)))).toBe('MODULE_NOT_GRANTED');
    });

    it("a team keeps its default and its last Done; a state of another team is a 404", async () => {
        const owner = as('owner', 'OWNER');
        const team = await prisma.team.findFirstOrThrow({ where: { tenantId: A, name: 'Core' } });
        const other = await createTeam(owner, { name: 'Other' });
        const states = await prisma.workflowState.findMany({ where: { teamId: team.id } });
        const todo = states.find((s) => s.name === 'Todo')!;
        const done = states.find((s) => s.name === 'Done')!;
        expect(await reason(updateWorkflowState(owner, team.id, todo.id, { archived: true }))).toBe('STATE_IS_DEFAULT');
        expect(await reason(updateWorkflowState(owner, team.id, done.id, { archived: true }))).toBe('LAST_STATE_OF_CATEGORY');
        expect(await reason(updateWorkflowState(owner, other.id, todo.id, { name: 'Hijack' }))).toMatch(/^404/);
        const shipped = await createWorkflowState(owner, team.id, { name: 'Shipped', category: 'DONE', position: { afterId: done.id } });
        const ordered = (await getTeam(owner, team.id)).workflowStates.map((s) => s.name);
        expect(ordered.indexOf('Shipped')).toBe(ordered.indexOf('Done') + 1);
        expect(await reason(updateWorkflowState(owner, team.id, done.id, { archived: true }))).toBe('written');
        expect(await reason(updateWorkflowState(owner, team.id, shipped.id, { archived: true }))).toBe('LAST_STATE_OF_CATEGORY');
    });

    it('a project takes a prefix the workspace never used; a rename retires the old one for good', async () => {
        const owner = as('owner', 'OWNER');
        const team = await prisma.team.findFirstOrThrow({ where: { tenantId: A, name: 'Core' } });
        const project = await createProject(owner, { teamId: team.id, name: 'Website', keyPrefix: 'web' });
        expect(project.keyPrefix).toBe('WEB');
        expect(await reason(createProject(owner, { teamId: team.id, name: 'Again', keyPrefix: 'WEB' }))).toBe('KEY_PREFIX_TAKEN');
        expect(await reason(createProject(owner, { teamId: team.id, name: 'Bad', keyPrefix: '1X' }))).toBe('KEY_PREFIX_INVALID');
        await updateProject(owner, project.id, { keyPrefix: 'SITE' });
        expect(await reason(createProject(owner, { teamId: team.id, name: 'Reuse', keyPrefix: 'WEB' }))).toBe('KEY_PREFIX_TAKEN');
        const other = await prisma.team.findFirstOrThrow({ where: { tenantId: A, name: 'Other' } });
        expect(await reason(updateProject(owner, project.id, { teamId: other.id }))).toBe('PROJECT_TEAM_FIXED');
        expect(await prisma.projectKeyPrefix.findMany({ where: { tenantId: A, projectId: project.id }, orderBy: { prefix: 'asc' } })).toMatchObject([
            { prefix: 'SITE', retiredAt: null },
            { prefix: 'WEB', retiredAt: expect.any(Date) },
        ]);
    });

    it('archive keeps a project readable but out of the list; delete hides it; restore brings it back', async () => {
        const owner = as('owner', 'OWNER');
        const project = await prisma.project.findFirstOrThrow({ where: { tenantId: A, keyPrefix: 'SITE' } });
        await setProjectArchived(owner, project.id, true);
        expect((await listProjects(owner)).map((p) => p.id)).not.toContain(project.id);
        expect((await listProjects(owner, { includeArchived: true })).map((p) => p.id)).toContain(project.id);
        expect((await getProject(owner, project.id)).archivedAt).not.toBeNull();
        await setProjectArchived(owner, project.id, false);
        await deleteProject(owner, project.id);
        expect(await reason(getProject(owner, project.id))).toMatch(/^404/);
        expect((await restoreProject(owner, project.id)).deletedAt).toBeNull();
        expect(await reason(deleteTeam(owner, project.teamId!))).toBe('TEAM_HAS_PROJECTS');
    });

    it("a state's delete moves its items to the named state, with the move's timestamps and a version each", async () => {
        const owner = as('owner', 'OWNER');
        const team = await prisma.team.findFirstOrThrow({ where: { tenantId: A, name: 'Core' } });
        const project = await prisma.project.findFirstOrThrow({ where: { tenantId: A, keyPrefix: 'SITE' } });
        const type = await prisma.workItemType.findFirstOrThrow({ where: { tenantId: A, name: 'Bug' } });
        const review = await prisma.workflowState.findFirstOrThrow({ where: { teamId: team.id, name: 'In review' } });
        const done = await prisma.workflowState.findFirstOrThrow({ where: { teamId: team.id, name: 'Shipped' } });
        const item = await prisma.workItem.create({
            data: { tenantId: A, teamId: team.id, projectId: project.id, number: 1, typeId: type.id, title: 'Fix', stateId: review.id, stateCategory: 'STARTED', createdByUserId: users.owner, sortKey: 'a0' },
        });
        expect(await reason(deleteWorkflowState(owner, team.id, review.id))).toBe('STATE_HAS_WORK_ITEMS');
        const out = await deleteWorkflowState(owner, team.id, review.id, { moveToStateId: done.id });
        expect(out).toEqual({ deleted: true, movedItems: 1 });
        const moved = await prisma.workItem.findUniqueOrThrow({ where: { id: item.id } });
        expect(moved).toMatchObject({ stateId: done.id, stateCategory: 'DONE', version: item.version + 1 });
        expect(moved.completedAt).not.toBeNull();
    });

    it('a label name is unique where it lives; its delete takes it off every item and bumps each version', async () => {
        const owner = as('owner', 'OWNER');
        const label = await createLabel(owner, { name: 'Urgent' });
        expect(await reason(createLabel(owner, { name: 'Urgent' }))).toBe('LABEL_NAME_TAKEN');
        const item = await prisma.workItem.findFirstOrThrow({ where: { tenantId: A, number: 1 } });
        await prisma.workItemLabel.create({ data: { tenantId: A, workItemId: item.id, labelId: label.id } });
        expect(await deleteLabel(owner, label.id)).toEqual({ deleted: true, detachedFrom: 1 });
        expect((await prisma.workItem.findUniqueOrThrow({ where: { id: item.id } })).version).toBe(item.version + 1);
        expect((await listLabels(owner)).map((l) => l.name)).not.toContain('Urgent');
    });

    it('a type is renamed, reordered and archived; the names stay unique', async () => {
        const owner = as('owner', 'OWNER');
        const spike = await createWorkItemType(owner, { name: 'Spike', icon: 'bolt', color: '#112233' });
        const feature = (await listWorkItemTypes(owner)).find((t) => t.name === 'Feature')!;
        await updateWorkItemType(owner, spike.id, { position: { beforeId: feature.id } });
        expect((await listWorkItemTypes(owner))[0]!.name).toBe('Spike');
        await updateWorkItemType(owner, spike.id, { archived: true });
        expect((await listWorkItemTypes(owner)).map((t) => t.name)).not.toContain('Spike');
        expect(await reason(createWorkItemType(owner, { name: 'Bug' }))).toBe('TYPE_NAME_TAKEN');
        expect(await reason(createTeam(owner, { name: 'Core' }))).toBe('TEAM_NAME_TAKEN');
        expect((await updateTeam(owner, (await prisma.team.findFirstOrThrow({ where: { tenantId: A, name: 'Other' } })).id, { name: 'Platform' }))?.name).toBe('Platform');
    });
});
