/**
 * The deleted projects of the PM module's settings, and what holds a team
 * (Islestone module f5), against a real database, as `app_user`:
 *
 *   - the list says who deleted each project, when, and until when it can come
 *     back, the last one deleted first; a live and an archived one are not in it;
 *   - it asks the key a restore asks (`pm_projects.archive`), of its own workspace;
 *   - a restore brings the items back, and an archived project back as archived;
 *   - after `DELETED_DAYS` days a project is neither listed nor restored, since the
 *     purge may have taken part of it;
 *   - a private project is neither listed to an Admin who is not in it nor restored
 *     by them, and the refusal to delete its team counts it without its name (8.4b);
 *   - that refusal names what holds the team: live projects, archived ones, and
 *     deleted ones with their last day; once they are purged the team may go.
 *
 * What the purge leaves of a project with recorded time is not listed either:
 * `pm-project-tombstone.test.ts`. The routes: `pm-project-canary.test.ts` and
 * `pm-permission-matrix.test.ts`.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { createProject, deleteProject, listDeletedProjects, listProjects, restoreProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam, deleteTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, listWorkItems } from '@/app-layer/usecases/pm/work-item';
import { purgeWorkspaceWorkItems } from '@/app-layer/usecases/pm/work-item-purge';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { DELETED_DAYS } from '@/lib/pm/work-items/deleted-projects';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-del-a-${SUITE}`;
const B = `pm-del-b-${SUITE}`;
const ORG = `pm-del-org-${SUITE}`;
const DAY = 86_400_000;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

/** Everybody: their inflect role, their module role and their workspace. `quiet` gave no name. */
const PEOPLE = {
    owner: ['OWNER', 'OWNER', A],
    admin: ['ADMIN', 'ADMIN', A],
    quiet: ['ADMIN', 'ADMIN', A],
    leaver: ['ADMIN', 'ADMIN', A],
    member: ['EDITOR', 'MEMBER', A],
    ownerB: ['OWNER', 'OWNER', B],
} as const satisfies Record<string, readonly [Role, string, string]>;

function as(who: keyof typeof PEOPLE) {
    const [role, pmRole, tenantId] = PEOPLE[who];
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(role, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[who],
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(role), moduleRoles as never),
    });
}

const refused = (p: Promise<unknown>) =>
    p.then(
        () => ({ status: 200, message: 'done', details: {} as Record<string, unknown> }),
        (e: { status?: number; message: string; details?: Record<string, unknown> }) => ({ status: e.status, message: e.message, details: e.details ?? {} }),
    );

describeFn('the deleted projects', () => {
    let teamId = '';
    let typeId = '';
    let n = 0;
    const project = (name: string, team = teamId) => createProject(as('owner'), { teamId: team, name, keyPrefix: `DP${(n += 1)}` });
    /** As if it had been deleted `days` ago. */
    const deletedDaysAgo = (id: string, days: number) => prisma.project.update({ where: { id }, data: { deletedAt: new Date(Date.now() - days * DAY) } });
    const listed = async (who: keyof typeof PEOPLE = 'owner') => (await listDeletedProjects(as(who))).projects;
    const names = async (who: keyof typeof PEOPLE = 'owner') => (await listed(who)).map((p) => p.name);

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [who, [role, , tenantId]] of Object.entries(PEOPLE)) {
            const email = `pm-del-${who}-${SUITE}@example.com`;
            users[who] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: who === 'quiet' ? null : `The ${who}` } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[who]!, role } });
        }
        teamId = (await createTeam(as('owner'), { name: 'Site' })).id;
        typeId = (await listWorkItemTypes(as('owner')))[0]!.id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const all = { in: [A, B] };
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: all }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId: all } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: all } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: all } });
        await prisma.tenant.deleteMany({ where: { id: all } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    it('says who deleted each, when, and until when it can come back, the last one first; a live and an archived one are not in it', async () => {
        const [first, second, third, shelved] = [await project('First'), await project('Second'), await project('Third'), await project('Shelved')];
        await setProjectArchived(as('owner'), shelved.id, true);
        await deleteProject(as('admin'), first.id);
        await deleteProject(as('leaver'), second.id);
        await deleteProject(as('quiet'), third.id);
        await prisma.tenantMembership.deleteMany({ where: { tenantId: A, userId: users.leaver } });

        const answer = await listDeletedProjects(as('admin'));
        expect(answer.truncated).toBe(false);
        expect(answer.projects.map((p) => [p.name, p.deletedBy])).toEqual([
            ['Third', `pm-del-quiet-${SUITE}@example.com`],
            ['Second', null],
            ['First', 'The admin'],
        ]);
        const { deletedAt } = await prisma.project.findUniqueOrThrow({ where: { id: first.id } });
        expect(answer.projects[2]).toEqual({
            id: first.id, name: 'First', keyPrefix: first.keyPrefix, isPrivate: false, deletedBy: 'The admin',
            deletedAt: deletedAt!.toISOString(), restorableUntil: new Date(deletedAt!.getTime() + DELETED_DAYS * DAY).toISOString(),
        });
    });

    it('asks the key a restore asks, and shows a workspace its own', async () => {
        expect((await refused(listDeletedProjects(as('member')))).status).toBe(403);
        expect(await names('ownerB')).toEqual([]);
        expect((await listed()).length).toBeGreaterThan(0);
    });

    it('a restore brings its items back, and an archived one back as archived', async () => {
        const live = await project('Comes back');
        const item = await createWorkItem(as('owner'), { projectId: live.id, typeId, title: 'Kept' });
        const shelved = await project('Comes back archived');
        await setProjectArchived(as('owner'), shelved.id, true);
        for (const { id } of [live, shelved]) await deleteProject(as('owner'), id);
        expect((await names()).slice(0, 2).sort()).toEqual(['Comes back', 'Comes back archived']);
        expect((await listWorkItems(as('owner'), { projectId: live.id } as never)).items).toEqual([]);

        for (const { id } of [live, shelved]) await restoreProject(as('admin'), id);
        expect(await names()).not.toEqual(expect.arrayContaining(['Comes back']));
        expect((await listWorkItems(as('owner'), { projectId: live.id } as never)).items.map((i: { id: string }) => i.id)).toEqual([item.id]);
        const back = (await listProjects(as('owner'), { includeArchived: true })).filter((p) => [live.id, shelved.id].includes(p.id));
        expect(Object.fromEntries(back.map((p) => [p.name, p.archivedAt !== null]))).toEqual({ 'Comes back': false, 'Comes back archived': true });
    });

    it('past its days a project is neither listed nor restored, though the purge has not come yet', async () => {
        const [due, last] = [await project('Due'), await project('Its last day')];
        for (const { id } of [due, last]) await deleteProject(as('owner'), id);
        await deletedDaysAgo(due.id, DELETED_DAYS + 0.01);
        await deletedDaysAgo(last.id, DELETED_DAYS - 0.01);
        const now = await names();
        expect([now.includes('Due'), now.includes('Its last day')]).toEqual([false, true]);
        expect((await refused(restoreProject(as('owner'), due.id))).status).toBe(404);
        expect((await prisma.project.findUniqueOrThrow({ where: { id: due.id } })).deletedAt).not.toBeNull();
        expect((await restoreProject(as('owner'), last.id)).name).toBe('Its last day');
    });

    it('names no private project to an Admin who is not in it, and lets them restore none; its Owner and an Admin in it are told', async () => {
        const hidden = await project('Quiet acquisition');
        await prisma.project.update({ where: { id: hidden.id }, data: { isPrivate: true } });
        await prisma.projectMember.create({ data: { tenantId: A, projectId: hidden.id, userId: users.quiet!, addedById: users.owner! } });
        await deleteProject(as('owner'), hidden.id);

        expect(await names('admin')).not.toContain('Quiet acquisition');
        const no = await refused(restoreProject(as('admin'), hidden.id));
        expect([no.status, no.message]).toEqual([404, 'Deleted project not found']);
        expect(await names('owner')).toContain('Quiet acquisition');
        expect(await names('quiet')).toContain('Quiet acquisition');
        expect((await restoreProject(as('quiet'), hidden.id)).id).toBe(hidden.id);
    });

    describe('what holds a team', () => {
        it('is named: live projects, then archived and deleted ones with their last day; the private one of others is counted', async () => {
            const team = (await createTeam(as('owner'), { name: 'Held' })).id;
            const [binned, shelved, live, more, hidden] = [await project('A binned', team), await project('B shelved', team), await project('C live', team), await project('D binned too', team), await project('E hidden', team)];
            await setProjectArchived(as('owner'), shelved.id, true);
            for (const { id } of [binned, more]) await deleteProject(as('owner'), id);
            await prisma.project.update({ where: { id: hidden.id }, data: { isPrivate: true } });

            const no = await refused(deleteTeam(as('admin'), team));
            expect(no.status).toBe(409);
            expect(no.message).toBe('A team with projects cannot be deleted, and a project cannot be moved to another team. Delete its projects first: a deleted one keeps its team for 30 days, while it can be restored.');
            const until = new Date((await prisma.project.findUniqueOrThrow({ where: { id: binned.id } })).deletedAt!.getTime() + DELETED_DAYS * DAY).toISOString();
            expect(no.details).toEqual({
                reason: 'TEAM_HAS_PROJECTS',
                projects: [
                    { id: live.id, name: 'C live', keyPrefix: live.keyPrefix, status: 'ACTIVE', restorableUntil: null },
                    { id: shelved.id, name: 'B shelved', keyPrefix: shelved.keyPrefix, status: 'ARCHIVED', restorableUntil: null },
                    { id: binned.id, name: 'A binned', keyPrefix: binned.keyPrefix, status: 'DELETED', restorableUntil: until },
                ],
                more: 1,
                unseen: 1,
            });
            expect(JSON.stringify(no)).not.toContain('hidden');
            // The Owner sees every project, and nothing is unseen to them.
            expect((await refused(deleteTeam(as('owner'), team))).details).toMatchObject({ more: 2, unseen: 0 });
        });

        it('is over once its last project is purged', async () => {
            const team = (await createTeam(as('owner'), { name: 'Closing' })).id;
            const last = await project('The last one', team);
            await deleteProject(as('owner'), last.id);
            expect((await refused(deleteTeam(as('owner'), team))).details).toMatchObject({ projects: [{ name: 'The last one', status: 'DELETED' }], more: 0, unseen: 0 });
            await deletedDaysAgo(last.id, DELETED_DAYS + 1);
            await purgeWorkspaceWorkItems(await buildTenantSystemJobContext({ tenantId: A, job: 'pm-work-item-purge' }));
            expect(await deleteTeam(as('owner'), team)).toEqual({ deleted: true });
        });
    });
});
