/**
 * The rows read and the list's `ids` filter (Islestone module A28a; Islestone's
 * `work-item-rows.test.ts`, sub-phase 4.3a, same licensor; its owner decision
 * 430), against a real database, as `app_user`: each id answered with its list
 * row, its custom-field values included, or `{ id, access: 'none' }` alike for
 * a deleted, missing or another workspace's item; at most 100 ids; refused
 * without the key; nothing audited.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import type { RequestContext } from '@/app-layer/types';
import { WorkItemRepository, workItemListSelectWithValues } from '@/app-layer/repositories/pm/WorkItemRepository';
import { createCustomField, setWorkItemCustomFieldValue } from '@/app-layer/usecases/pm/custom-field';
import { createFirm } from '@/app-layer/usecases/pm/firms';
import { createLabel } from '@/app-layer/usecases/pm/label';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { setWorkItemRecurrence } from '@/app-layer/usecases/pm/recurrence';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, deleteWorkItem, getWorkItem, listWorkItems, setWorkItemWaitingOn } from '@/app-layer/usecases/pm/work-item';
import { addComment, deleteComment, watchWorkItem } from '@/app-layer/usecases/pm/work-item-collab';
import { addWorkItemLabels, setWorkItemLabels } from '@/app-layer/usecases/pm/work-item-labels';
import { getWorkItemRows } from '@/app-layer/usecases/pm/work-item-rows';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { runInTenantReadContext } from '@/lib/db-context';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-rows-a-${SUITE}`;
const B = `pm-rows-b-${SUITE}`;
const ORG = `pm-rows-org-${SUITE}`;
const users: Record<string, string> = {};
const ids: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

function as(key: string, pmRole = 'OWNER', tenantId = A, inflectRole: Role = 'OWNER'): RequestContext {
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

describeFn('the rows read', () => {
    let projectId = '';
    let fieldId = '';

    const addUser = async (key: string, tenantId: string) => {
        const email = `pm-rows-${key}-${SUITE}@example.com`;
        users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
        await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role: 'OWNER' } });
        await prisma.tenantModuleRole.create({ data: { tenantId, userId: users[key]!, module: 'PM', role: 'OWNER' } });
    };

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const id of [A, B]) await prisma.tenant.create({ data: { id, name: id, slug: id, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        await addUser('olive', A);
        await addUser('bea', B);
        const olive = as('olive');
        const teamId = (await createTeam(olive, { name: 'Core' })).id;
        const typeId = (await listWorkItemTypes(olive))[0]!.id;
        projectId = (await createProject(olive, { teamId, name: 'Platform', keyPrefix: 'PLT' })).id;
        const archivedId = (await createProject(olive, { teamId, name: 'Old', keyPrefix: 'OLD' })).id;
        ids.live = (await createWorkItem(olive, { projectId, typeId, title: 'Live', priority: 'HIGH' })).id;
        ids.gone = (await createWorkItem(olive, { projectId, typeId, title: 'Gone' })).id;
        ids.archived = (await createWorkItem(olive, { projectId: archivedId, typeId, title: 'Archived' })).id;
        fieldId = (await createCustomField(olive, projectId, { name: 'Customer', type: 'TEXT' })).id;
        await setWorkItemCustomFieldValue(olive, ids.live, fieldId, 'Acme');
        await deleteWorkItem(olive, ids.gone);
        await setProjectArchived(olive, archivedId, true);

        const bea = as('bea', 'OWNER', B);
        const otherTeam = (await createTeam(bea, { name: 'Core' })).id;
        const otherProject = (await createProject(bea, { teamId: otherTeam, name: 'Theirs', keyPrefix: 'THR' })).id;
        ids.foreign = (await createWorkItem(bea, { projectId: otherProject, typeId: (await listWorkItemTypes(bea))[0]!.id, title: 'Theirs' })).id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const both = { in: [A, B] };
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: both }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId: both } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: both } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: both } });
        await prisma.tenant.deleteMany({ where: { id: both } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        const everyone = [`sys_${A}`, `sys_${B}`, ...Object.values(users)];
        await deleteAuditRowsForUsers(prisma, everyone);
        await prisma.user.deleteMany({ where: { id: { in: everyone } } });
        await prisma.$disconnect();
    });

    it('answers each id once, in the order asked: the list row, or "none" alike for a deleted, missing or foreign item; nothing audited', async () => {
        const before = await prisma.auditLog.count({ where: { tenantId: A } });
        const viewer = as('olive', 'VIEWER');
        const { rows } = await getWorkItemRows(viewer, [ids.live!, ids.gone!, 'missing', ids.foreign!, ids.archived!, ids.live!]);
        expect(rows.map((r) => r.id)).toEqual([ids.live, ids.gone, 'missing', ids.foreign, ids.archived]);
        // The one-project list's own row: the same fields and the same values.
        const listed = (await listWorkItems(viewer, { projectId })).items.find((i) => i.id === ids.live)!;
        expect(rows[0]).toEqual({ ...listed, access: 'read' });
        expect(rows[0]).toMatchObject({ key: expect.stringMatching(/^PLT-\d+$/), title: 'Live', priority: 'HIGH', customFields: { [fieldId]: 'Acme' } });
        expect(rows.slice(1, 4)).toEqual([ids.gone, 'missing', ids.foreign].map((id) => ({ id, access: 'none' })));
        // An archived project's item is readable, as on its own page.
        expect(rows[4]).toMatchObject({ id: ids.archived, access: 'read', title: 'Archived' });
        expect(await prisma.auditLog.count({ where: { tenantId: A } })).toBe(before);
    });

    it("what one statement brings beside a page's rows is what the relations hold: labels, values of every kind, a repeat and a firm", async () => {
        const olive = as('olive');
        const typeId = (await listWorkItemTypes(olive))[0]!.id;
        const full = (await createWorkItem(olive, { projectId, typeId, title: 'Full', dueDate: '2026-03-02' })).id;
        const bare = (await createWorkItem(olive, { projectId, typeId, title: 'Bare' })).id;
        const labelIds: string[] = [];
        for (const name of ['Zeta', 'Alpha', 'Mid']) labelIds.push((await createLabel(olive, { name: `${name} ${SUITE}` })).id);
        await setWorkItemLabels(olive, full, labelIds);
        const value = async (type: 'NUMBER' | 'DATE' | 'CHECKBOX' | 'MULTI_SELECT', of: (options: string[]) => unknown) => {
            const field = await createCustomField(olive, projectId, { name: `As ${type}`, type, ...(type === 'MULTI_SELECT' ? { options: [{ name: 'One' }, { name: 'Two' }] } : {}) });
            await setWorkItemCustomFieldValue(olive, full, field.id, of(field.options.map((o) => o.id)) as never);
            return field;
        };
        const number = await value('NUMBER', () => 123456789.123456);
        const date = await value('DATE', () => '2026-02-28');
        await value('CHECKBOX', () => true);
        const several = await value('MULTI_SELECT', (options) => options);
        await setWorkItemRecurrence(olive, full, { frequency: 'WEEKLY', interval: 1, weekdays: [1], leadDays: 0 });
        const { firmId } = await createFirm(olive, { name: 'Acme' });
        await setWorkItemWaitingOn(olive, full, { firmId });

        const asked = [full, bare, ids.live!];
        const [beside, related] = await runInTenantReadContext(olive, async (db) => [
            await WorkItemRepository.rowsByIds(db, olive, { kind: 'ALL' }, asked),
            await db.workItem.findMany({ where: { id: { in: asked } }, select: workItemListSelectWithValues }),
        ]);
        const byId = <T extends { id: string }>(rows: readonly T[]) => [...rows].sort((a, b) => a.id.localeCompare(b.id));
        expect(byId(beside)).toEqual(byId(related).map((r) => ({ ...r, reviewRounds: [], glance: { agentStatus: null, files: 0 } })));

        const row = (await listWorkItems(olive, { projectId })).items.find((i) => i.id === full)!;
        expect(row).toMatchObject({
            labelIds: [...labelIds].sort(),
            repeats: true,
            waitingOnFirm: { id: firmId, name: 'Acme' },
            customFields: { [number.id]: 123456789.123456, [date.id]: '2026-02-28', [several.id]: several.options.map((o) => o.id) },
        });
        expect(row).not.toHaveProperty('glance');
        expect(row).not.toHaveProperty('waitingOnFirmId');
    });

    it("what the details' own statement brings is what the relations hold: the project, state, type, labels, a live parent and the counts", async () => {
        const olive = as('olive');
        const typeId = (await listWorkItemTypes(olive))[0]!.id;
        const make = async (title: string, parentId?: string) => (await createWorkItem(olive, { projectId, typeId, title, ...(parentId ? { parentId } : {}) })).id;
        const top = await make('Top');
        const item = await make('Middle', top);
        const [kept, dropped] = [await make('Kept', item), await make('Dropped', item)];
        await deleteWorkItem(olive, dropped);
        const labelIds: string[] = [];
        for (const name of ['Second', 'First']) labelIds.push((await createLabel(olive, { name: `${name} ${SUITE}`, color: '#1d4ed8' })).id);
        await setWorkItemLabels(olive, item, labelIds);
        await addComment(olive, item, { body: 'Stays' });
        await deleteComment(olive, item, (await addComment(olive, item, { body: 'Goes' })).id);
        await watchWorkItem(olive, item);
        const { firmId } = await createFirm(olive, { name: 'Waited for' });
        await setWorkItemWaitingOn(olive, item, { firmId });

        // As the details were read before: relation by relation.
        const relations = (id: string) => runInTenantReadContext(olive, async (db) => {
            const r = await db.workItem.findFirstOrThrow({
                where: { id },
                select: {
                    ...workItemListSelectWithValues,
                    description: true,
                    descriptionJson: true,
                    project: { select: { id: true, name: true, keyPrefix: true, archivedAt: true } },
                    state: { select: { id: true, name: true, category: true } },
                    type: { select: { id: true, name: true, icon: true, color: true } },
                    parent: { select: { id: true, number: true, title: true, deletedAt: true, project: { select: { keyPrefix: true } } } },
                    labels: { select: { labelId: true, label: { select: { id: true, name: true, color: true } } }, orderBy: { labelId: 'asc' } },
                    _count: { select: { subItems: { where: { deletedAt: null } }, comments: { where: { deletedAt: null } }, watchers: true } },
                },
            });
            const { _count: counts, parent, ...rest } = r;
            const live = parent && !parent.deletedAt ? { id: parent.id, number: parent.number, title: parent.title, keyPrefix: parent.project.keyPrefix } : null;
            return { ...rest, counts, parent: live, reviewRounds: [], glance: { agentStatus: null, files: 0 } };
        });
        const details = (id: string) => runInTenantReadContext(olive, (db) => WorkItemRepository.getById(db, olive, { kind: 'ALL' }, id));

        const read = await details(item);
        expect(read).toEqual(await relations(item));
        expect(read).toMatchObject({ parent: { id: top, title: 'Top', keyPrefix: 'PLT' }, counts: { subItems: 1, comments: 1 }, waitingOnFirm: { id: firmId, firmName: 'Waited for' } });
        expect(read!.labels.map((l) => l.labelId)).toEqual([...labelIds].sort());
        // With nothing beside it, with a value, and in an archived project.
        for (const id of [top, ids.live!, ids.archived!]) expect(await details(id)).toEqual(await relations(id));
        // A parent that was deleted while its sub-item stayed is not named.
        await prisma.workItem.update({ where: { id: item }, data: { deletedAt: new Date() } });
        expect((await details(kept))!.parent).toBeNull();
        expect(await details(kept)).toEqual(await relations(kept));
        // A deleted item, a missing one and another workspace's have no details.
        for (const id of [item, 'missing', ids.foreign!]) expect(await details(id)).toBeNull();
    });

    it('a list shows the first twenty labels of an item, and its details show every one', async () => {
        const olive = as('olive');
        const { id } = await createWorkItem(olive, { projectId, typeId: (await listWorkItemTypes(olive))[0]!.id, title: 'Labelled' });
        const names = Array.from({ length: 60 }, (_, i) => `L${i} ${SUITE}`);
        await prisma.label.createMany({ data: names.map((name) => ({ tenantId: A, name, sortKey: name.toLowerCase(), color: '#1d4ed8' })) });
        const labels = (await prisma.label.findMany({ where: { tenantId: A, name: { in: names } }, select: { id: true }, orderBy: { id: 'asc' } })).map((l) => l.id);
        for (const some of [labels.slice(0, 50), labels.slice(50)]) await addWorkItemLabels(olive, id, some);
        expect((await getWorkItem(olive, id)).labelIds).toEqual(labels);
        const { rows } = await getWorkItemRows(olive, [id]);
        expect(rows[0]).toMatchObject({ labelIds: labels.slice(0, 20) });
    });

    it('a new item leaves its own entries in the audit trail, and none for the counter its number came from', async () => {
        const olive = as('olive');
        const { id } = await createWorkItem(olive, { projectId, typeId: (await listWorkItemTypes(olive))[0]!.id, title: 'Numbered' });
        expect(await prisma.auditLog.count({ where: { tenantId: A, entity: 'WorkItem', entityId: id, userId: users.olive } })).toBeGreaterThan(0);
        expect(await prisma.auditLog.count({ where: { tenantId: A, entity: 'ProjectKeySequence' } })).toBe(0);
    });

    it('refuses more than 100 ids and a guest', async () => {
        const many = Array.from({ length: 101 }, (_, i) => `id${i}`);
        await expect(getWorkItemRows(as('olive'), many)).rejects.toMatchObject({ status: 400, details: { reason: 'TOO_MANY_ROWS' } });
        await expect(getWorkItemRows(as('olive'), many.slice(0, 100))).resolves.toEqual({ rows: many.slice(0, 100).map((id) => ({ id, access: 'none' })) });
        await expect(getWorkItemRows(as('olive', 'GUEST'), [ids.live!])).rejects.toMatchObject({ status: 403 });
        await expect(getWorkItemRows(as('olive'), [])).resolves.toEqual({ rows: [] });
    });

    it("the list's ids filter keeps the list's own rules: what the other filters exclude is not answered", async () => {
        const asked = [ids.live, ids.gone, ids.foreign, ids.archived].join(',');
        const named = async (extra: Record<string, unknown>) => (await listWorkItems(as('olive'), { ids: asked, ...extra })).items.map((i) => i.id).sort();
        expect(await named({})).toEqual([ids.live]);
        expect(await named({ priority: 'LOW' })).toEqual([]);
        expect(await named({ includeArchived: true })).toEqual([ids.live, ids.archived].sort());
        const many = Array.from({ length: 101 }, (_, i) => `id${i}`).join(',');
        await expect(listWorkItems(as('olive'), { ids: many })).rejects.toMatchObject({ status: 400, details: { reason: 'IDS_FILTER_INVALID' } });
    });
});
