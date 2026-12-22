/**
 * The PM module's recipient lists (Islestone module A12g), against a real
 * database, as `app_user`: the two scopes and their keys; one name a scope;
 * people who are active members with a role in the module; archived and
 * restored, never deleted, and naming nobody meanwhile; a list copied onto an
 * item's watchers; the one list a project's intake may ring beside its notify
 * list; and the catalogue: the CHECKs, the uniques, the grants, the policies,
 * and nothing of one workspace's read or written from another.
 *
 * Islestone's `tests/integration/recipient-lists.test.ts` (2.7e), same
 * licensor; its owner decisions 138 to 142.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { resolveListRecipients } from '@/app-layer/notifications/pm/recipient-list';
import { createIntakeForm } from '@/app-layer/usecases/pm/intake-form';
import { sendIntakeRequest } from '@/app-layer/usecases/pm/intake-request';
import { listProjectIntakeSettings, setProjectIntake } from '@/app-layer/usecases/pm/intake-settings';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import {
    addRecipientListAsWatchers,
    changeRecipientListMembers,
    createRecipientList,
    getRecipientList,
    listProjectRecipientLists,
    listRecipientLists,
    setRecipientListArchived,
    setRecipientListMembers,
    updateRecipientList,
} from '@/app-layer/usecases/pm/recipient-list';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { listWatchers, unwatchWorkItem, watchWorkItem } from '@/app-layer/usecases/pm/work-item-collab';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { runInPmContext } from '@/lib/pm/db-context';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-rcpl-a-${SUITE}`;
const B = `pm-rcpl-b-${SUITE}`;
const ORG = `pm-rcpl-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

function as(key: string, pmRole = 'MEMBER', inflectRole: Role = 'EDITOR', tenantId = A) {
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
const owner = () => as('owner', 'OWNER', 'OWNER');
const viewer = () => as('vic', 'VIEWER', 'READER');
const other = () => as('bea', 'OWNER', 'OWNER', B);
const ids = (...keys: string[]) => keys.map((k) => users[k]!).sort();
const refused = (status: number, reason?: string) => ({ status, ...(reason ? { details: expect.objectContaining({ reason }) } : {}) });

describeFn('the PM recipient lists', () => {
    let projectId = '';
    let opsId = '';
    let teamId = '';
    let typeId = '';

    const addUser = async (key: string, role: Role, tenantId = A) => {
        const email = `pm-rcpl-${key}-${SUITE}@example.com`;
        users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
        await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
        return users[key]!;
    };
    const audits = (entityId: string, action: string) => prisma.auditLog.count({ where: { tenantId: A, entityId, action } });

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const id of [A, B]) await prisma.tenant.create({ data: { id, name: id, slug: id, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, role] of [['owner', 'OWNER'], ['max', 'EDITOR'], ['mia', 'EDITOR'], ['vic', 'READER'], ['noone', 'AI_ADMIN']] as const) await addUser(key, role);
        await addUser('bea', 'OWNER', B);
        teamId = (await createTeam(owner(), { name: 'Core' })).id;
        projectId = (await createProject(owner(), { teamId, name: 'Support', keyPrefix: 'SUP' })).id;
        opsId = (await createProject(owner(), { teamId, name: 'Ops', keyPrefix: 'OPS' })).id;
        typeId = (await listWorkItemTypes(owner()))[0]!.id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const both = { in: [A, B] };
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: both }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId: both } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: both } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: both } });
        await prisma.tenant.deleteMany({ where: { id: both } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    describe('of the workspace', () => {
        it('are created under the module’s administration key, sanitised and audited; anyone who reads projects reads them', async () => {
            const list = await createRecipientList(owner(), null, { name: '  <b>Leads</b>  ', description: 'Team <i>leads</i>', userIds: ids('max', 'vic') });
            expect(list).toMatchObject({ projectId: null, name: 'Leads', description: 'Team leads', archived: false });
            expect([...list.memberUserIds].sort()).toEqual(ids('max', 'vic'));
            expect(await audits(list.id, 'RECIPIENT_LIST_CREATED')).toBe(1);
            for (const ctx of [as('max'), viewer()]) await expect(createRecipientList(ctx, null, { name: 'Mine' })).rejects.toMatchObject(refused(403));
            expect((await getRecipientList(viewer(), null, list.id)).name).toBe('Leads');
            await expect(listRecipientLists(as('noone', 'GUEST', 'AI_ADMIN'))).rejects.toMatchObject(refused(403));
        });

        it('keep one name a scope, and take only active members with a role in the module', async () => {
            await expect(createRecipientList(owner(), null, { name: 'Leads' })).rejects.toMatchObject(refused(409, 'RECIPIENT_LIST_NAME_TAKEN'));
            await addUser('off', 'EDITOR');
            await prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: users.off }, data: { status: 'DEACTIVATED' } });
            for (const key of ['off', 'noone', 'bea']) await expect(createRecipientList(owner(), null, { name: 'Off', userIds: [users[key]!] })).rejects.toMatchObject(refused(400));
            await expect(createRecipientList(owner(), null, { name: ' <i></i> ' })).rejects.toMatchObject(refused(400));
            // The same name is free in a project's scope.
            await expect(createRecipientList(owner(), projectId, { name: 'Leads' })).resolves.toMatchObject({ projectId, name: 'Leads' });
        });

        it('are renamed, and their people set and changed, each once in the audit log', async () => {
            const list = await createRecipientList(owner(), null, { name: 'Reviewers' });
            expect(await updateRecipientList(owner(), null, list.id, { name: 'Release reviewers', description: 'Who signs off' })).toMatchObject({ name: 'Release reviewers', description: 'Who signs off' });
            await expect(updateRecipientList(owner(), null, list.id, { name: 'Leads' })).rejects.toMatchObject(refused(409, 'RECIPIENT_LIST_NAME_TAKEN'));
            expect([...(await setRecipientListMembers(owner(), null, list.id, ids('max', 'mia'))).memberUserIds].sort()).toEqual(ids('max', 'mia'));
            const changed = await changeRecipientListMembers(owner(), null, list.id, { add: ids('owner'), remove: ids('max') });
            expect([...changed.memberUserIds].sort()).toEqual(ids('mia', 'owner'));
            // A change that changes nothing writes nothing.
            await changeRecipientListMembers(owner(), null, list.id, { add: ids('owner') });
            await updateRecipientList(owner(), null, list.id, { name: 'Release reviewers' });
            expect(await audits(list.id, 'RECIPIENT_LIST_MEMBERS_CHANGED')).toBe(2);
            expect(await audits(list.id, 'RECIPIENT_LIST_UPDATED')).toBe(1);
            await expect(changeRecipientListMembers(owner(), null, list.id, { add: ids('mia'), remove: ids('mia') })).rejects.toMatchObject(refused(400));
        });

        it('are archived and restored, and read-only meanwhile', async () => {
            const list = await createRecipientList(owner(), null, { name: 'Old', userIds: ids('mia') });
            expect((await setRecipientListArchived(owner(), null, list.id, true)).archived).toBe(true);
            await expect(updateRecipientList(owner(), null, list.id, { name: 'Older' })).rejects.toMatchObject(refused(409, 'RECIPIENT_LIST_ARCHIVED'));
            await expect(changeRecipientListMembers(owner(), null, list.id, { add: ids('max') })).rejects.toMatchObject(refused(409, 'RECIPIENT_LIST_ARCHIVED'));
            expect((await listRecipientLists(owner())).map((l) => l.id)).not.toContain(list.id);
            expect((await listRecipientLists(owner(), { includeArchived: true })).map((l) => l.id)).toContain(list.id);
            expect(await setRecipientListArchived(owner(), null, list.id, false)).toMatchObject({ archived: false, memberUserIds: ids('mia') });
            expect([await audits(list.id, 'RECIPIENT_LIST_ARCHIVED'), await audits(list.id, 'RECIPIENT_LIST_RESTORED')]).toEqual([1, 1]);
        });
    });

    describe('of a project', () => {
        it('are changed by whoever edits projects, and found only under their own project', async () => {
            const list = await createRecipientList(as('max'), projectId, { name: 'Support desk', userIds: ids('mia') });
            expect(list.projectId).toBe(projectId);
            await expect(createRecipientList(viewer(), projectId, { name: 'Nope' })).rejects.toMatchObject(refused(403));
            for (const scope of [opsId, null]) await expect(getRecipientList(owner(), scope, list.id)).rejects.toMatchObject(refused(404));
            await expect(setRecipientListArchived(owner(), opsId, list.id, true)).rejects.toMatchObject(refused(404));
            expect((await listProjectRecipientLists(viewer(), projectId)).map((l) => l.name)).toContain('Support desk');
        });

        it('are usable there with the workspace’s, while live', async () => {
            const ops = await createRecipientList(owner(), opsId, { name: 'Ops only' });
            const usable = (await listRecipientLists(viewer(), { projectId })).map((l) => l.name);
            expect(usable).toEqual(expect.arrayContaining(['Leads', 'Support desk']));
            expect(usable).not.toContain('Ops only');
            expect((await listRecipientLists(owner(), { usable: true })).map((l) => l.id)).toContain(ops.id);
        });

        it('are read-only while the project is archived', async () => {
            const p = await createProject(owner(), { teamId, name: 'Frozen', keyPrefix: 'FRZ' });
            const list = await createRecipientList(owner(), p.id, { name: 'Frozen list' });
            await setProjectArchived(owner(), p.id, true);
            await expect(changeRecipientListMembers(owner(), p.id, list.id, { add: ids('mia') })).rejects.toMatchObject(refused(409, 'PROJECT_ARCHIVED'));
            expect((await listProjectRecipientLists(owner(), p.id)).map((l) => l.id)).toEqual([list.id]);
        });
    });

    describe('added to an item’s watchers', () => {
        it('copy the people who may see it now; the rest are skipped, and nobody is told', async () => {
            await addUser('later', 'EDITOR');
            const list = await createRecipientList(owner(), projectId, { name: 'Watchers', userIds: ids('max', 'vic', 'mia', 'later') });
            await prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: users.later }, data: { status: 'DEACTIVATED' } });
            const item = await createWorkItem(owner(), { projectId, typeId, title: 'Launch' });
            await watchWorkItem(as('mia'), item.id);
            const before = await prisma.notification.count({ where: { tenantId: A } });

            const result = await addRecipientListAsWatchers(owner(), item.id, list.id);
            expect({ ...result, added: [...result.added].sort() }).toEqual({ listId: list.id, added: ids('max', 'vic'), alreadyWatching: ids('mia'), skipped: 1 });
            expect(await prisma.notification.count({ where: { tenantId: A } })).toBe(before);

            // A copy: each person stops watching on their own, and the list is unchanged.
            await unwatchWorkItem(viewer(), item.id);
            expect((await listWatchers(owner(), item.id)).map((w) => w.userId)).not.toContain(users.vic);
            expect((await getRecipientList(owner(), projectId, list.id)).memberUserIds).toContain(users.vic);
            expect((await addRecipientListAsWatchers(as('max'), item.id, list.id)).added).toEqual([users.vic]);
            // Nobody new to add: no entry.
            expect((await addRecipientListAsWatchers(as('max'), item.id, list.id)).added).toEqual([]);
            expect(await audits(item.id, 'WORK_ITEM_WATCHERS_ADDED_FROM_LIST')).toBe(2);
        });

        it('are refused from another project, archived, or by whoever may not edit the item', async () => {
            const item = await createWorkItem(owner(), { projectId, typeId, title: 'Elsewhere' });
            const ops = await createRecipientList(owner(), opsId, { name: 'Ops watchers', userIds: ids('max') });
            await expect(addRecipientListAsWatchers(owner(), item.id, ops.id)).rejects.toMatchObject(refused(400));
            const old = await createRecipientList(owner(), null, { name: 'Archived watchers', userIds: ids('max') });
            await setRecipientListArchived(owner(), null, old.id, true);
            await expect(addRecipientListAsWatchers(owner(), item.id, old.id)).rejects.toMatchObject(refused(409, 'RECIPIENT_LIST_ARCHIVED'));
            await expect(addRecipientListAsWatchers(viewer(), item.id, old.id)).rejects.toMatchObject(refused(403));
        });
    });

    describe('named by a project’s intake', () => {
        let formId = '';
        let listId = '';
        const rungFor = async (title: string) =>
            (await prisma.notification.findMany({ where: { tenantId: A, type: 'PM_INTAKE_REQUEST_RECEIVED', message: { contains: title } }, select: { userId: true } })).map((n) => n.userId).sort();

        beforeAll(async () => {
            listId = (await createRecipientList(owner(), projectId, { name: 'Intake desk', userIds: ids('owner', 'mia', 'vic', 'max') })).id;
            formId = (await createIntakeForm(owner(), { projectId, name: 'Ask', definition: { fields: [] } })).id;
        });

        it('may be a live list of the workspace or the project, and nothing else', async () => {
            const ops = await createRecipientList(owner(), opsId, { name: 'Ops intake' });
            const old = await createRecipientList(owner(), null, { name: 'Old intake' });
            await setRecipientListArchived(owner(), null, old.id, true);
            for (const id of [ops.id, old.id, 'nothing']) await expect(setProjectIntake(owner(), projectId, { enabled: true, recipientListId: id })).rejects.toMatchObject(refused(400));
            expect(await setProjectIntake(owner(), projectId, { enabled: true, notifyUserIds: ids('owner'), recipientListId: listId })).toMatchObject({ recipientListId: listId });
            expect((await listProjectIntakeSettings(owner())).find((p) => p.projectId === projectId)?.recipientListId).toBe(listId);
            const entry = await prisma.auditLog.findFirst({ where: { tenantId: A, action: 'PROJECT_INTAKE_UPDATED' }, orderBy: { createdAt: 'desc' } });
            expect(entry?.detailsJson).toMatchObject({ changedFields: expect.arrayContaining(['recipientListId']) });
            // Left out of a later change, it stays.
            expect(await setProjectIntake(owner(), projectId, { enabled: true })).toMatchObject({ recipientListId: listId });
        });

        it('rings each person once, only who reads intake, never the sender; and nobody while it is archived', async () => {
            await sendIntakeRequest(as('max'), formId, { title: 'Union please', answers: {} });
            // The owner is on both; the Viewer may not read intake; Max sent it.
            expect(await rungFor('Union please')).toEqual(ids('owner', 'mia'));
            await setRecipientListArchived(owner(), projectId, listId, true);
            await sendIntakeRequest(as('max'), formId, { title: 'While archived', answers: {} });
            expect(await rungFor('While archived')).toEqual(ids('owner'));
            await setRecipientListArchived(owner(), projectId, listId, false);
            expect(await setProjectIntake(owner(), projectId, { enabled: true, recipientListId: null })).toMatchObject({ recipientListId: null, notifyUserIds: ids('owner') });
        });
    });

    describe('in the database', () => {
        it('a removed member leaves every list; a project’s end takes its lists and clears no intake but its own', async () => {
            await addUser('gone', 'EDITOR');
            const a = await createRecipientList(owner(), null, { name: 'Gone A', userIds: ids('gone', 'mia') });
            await prisma.tenantMembership.deleteMany({ where: { tenantId: A, userId: users.gone } });
            expect((await getRecipientList(owner(), null, a.id)).memberUserIds).toEqual(ids('mia'));
            const p = await createProject(owner(), { teamId, name: 'Ends', keyPrefix: 'END' });
            const own = await createRecipientList(owner(), p.id, { name: 'Ends list', userIds: ids('mia') });
            await setProjectIntake(owner(), p.id, { enabled: true, recipientListId: own.id });
            await prisma.recipientList.delete({ where: { id: own.id } });
            expect(await prisma.projectIntake.findFirst({ where: { projectId: p.id }, select: { tenantId: true, recipientListId: true } })).toEqual({ tenantId: A, recipientListId: null });
        });

        it('the names, lengths, grants and policies are held', async () => {
            const checks = await prisma.$queryRaw<Array<{ conname: string }>>`SELECT conname FROM pg_constraint WHERE conrelid = 'pm."RecipientList"'::regclass AND contype = 'c' ORDER BY conname`;
            expect(checks.map((c) => c.conname)).toEqual(['RecipientList_description_length', 'RecipientList_name_length']);
            const uniques = await prisma.$queryRaw<Array<{ indexname: string }>>`SELECT indexname FROM pg_indexes WHERE schemaname = 'pm' AND tablename = 'RecipientList' AND indexdef LIKE '% WHERE %' ORDER BY indexname`;
            expect(uniques.map((u) => u.indexname)).toEqual(['RecipientList_project_name', 'RecipientList_workspace_name']);
            const plant = (data: { name: string; description?: string; projectId?: string }) => prisma.recipientList.create({ data: { tenantId: A, createdById: users.owner!, ...data } });
            await expect(plant({ name: 'x'.repeat(81) })).rejects.toThrow(/RecipientList_name_length/);
            await expect(plant({ name: 'Long', description: 'x'.repeat(501) })).rejects.toThrow(/RecipientList_description_length/);
            await expect(plant({ name: 'Leads' })).rejects.toThrow(/Unique constraint/);
            await expect(plant({ name: 'Leads', projectId })).rejects.toThrow(/Unique constraint/);

            const grants = await prisma.$queryRaw<Array<{ table_name: string; privilege_type: string }>>`
                SELECT table_name, privilege_type FROM information_schema.role_table_grants
                 WHERE table_schema = 'pm' AND grantee = 'app_user' AND table_name IN ('RecipientList', 'RecipientListMember')`;
            const by = (t: string) => grants.filter((g) => g.table_name === t).map((g) => g.privilege_type).sort();
            expect(by('RecipientList')).toEqual(['INSERT', 'SELECT', 'UPDATE']);
            expect(by('RecipientListMember')).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
            const policies = await prisma.$queryRaw<Array<{ tablename: string; policyname: string }>>`
                SELECT tablename, policyname FROM pg_policies WHERE schemaname = 'pm' AND tablename IN ('RecipientList', 'RecipientListMember')`;
            for (const t of ['RecipientList', 'RecipientListMember']) {
                expect(policies.filter((p) => p.tablename === t).map((p) => p.policyname).sort()).toEqual(['module_visibility', 'superuser_bypass', 'tenant_isolation', 'tenant_isolation_insert']);
            }
        });

        it('nothing of A’s is read or written from B, and a list resolves in its own workspace only', async () => {
            const list = await createRecipientList(owner(), null, { name: 'Isolated', userIds: ids('max') });
            await expect(listRecipientLists(other())).resolves.toEqual([]);
            await expect(getRecipientList(other(), null, list.id)).rejects.toMatchObject(refused(404));
            await runInPmContext(other(), async (db) => {
                expect(await db.recipientList.count({ where: { tenantId: A } })).toBe(0);
                expect(await db.recipientListMember.count({ where: { tenantId: A } })).toBe(0);
                expect((await db.recipientList.updateMany({ where: { tenantId: A }, data: { name: 'Hijacked' } })).count).toBe(0);
                expect((await db.recipientListMember.deleteMany({ where: { tenantId: A } })).count).toBe(0);
                expect((await resolveListRecipients(db, other(), { listIds: [list.id], projectId, may: () => true })).named).toEqual([]);
            });
            await expect(runInPmContext(other(), (db) => db.recipientList.create({ data: { tenantId: A, name: 'Planted', createdById: users.bea! } }))).rejects.toThrow();
            await expect(runInPmContext(other(), (db) => db.recipientListMember.create({ data: { tenantId: A, listId: list.id, userId: users.mia!, addedById: users.bea! } }))).rejects.toThrow();
        });
    });
});
