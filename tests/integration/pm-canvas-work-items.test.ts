/**
 * "Create work items" from a canvas's shapes, against a real database
 * (Islestone module A30a; Islestone's `canvas-work-items.test.ts`, sub-phase
 * 4.2c, same licensor; its owner decision 393):
 *
 *   - one item a shape through the create path, in order, each
 *     `WORK_ITEM_CREATED` naming the canvas and the assignee's bells rung; one
 *     `WORK_ITEMS_CREATED_FROM_CANVAS` with counts and ids, never a title;
 *   - all or nothing: a refusal on any row names the row and its shape, and
 *     leaves no item and no number used;
 *   - a canvas only: a text page, an archived project's canvas and a deleted
 *     one are refused;
 *   - the keys past the route's own are asked, each refusal audited.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { CreateCanvasWorkItemsSchema } from '@/app-layer/schemas/pm/canvas.schemas';
import { createWorkItemsFromCanvas } from '@/app-layer/usecases/pm/canvas-work-items';
import { setTypeField } from '@/app-layer/usecases/pm/field-set';
import { setElectricalDesignSettings } from '@/app-layer/usecases/pm/electrical-design-settings';
import { createPage, deletePage } from '@/app-layer/usecases/pm/page';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItemType } from '@/app-layer/usecases/pm/work-item-type';
import { verifyAuditChain } from '@/lib/audit';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { CANVAS_CREATE_ITEMS_MAX, CANVAS_ITEM_TITLE_MAX } from '@/lib/pm/canvas/work-items';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const tenantId = `pm-cwi-${SUITE}`;
const ORG = `pm-cwi-org-${SUITE}`;
const users: Record<string, string> = {};
const w: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

const ROLES: Record<string, [Role, string]> = { owner: ['OWNER', 'OWNER'], member: ['EDITOR', 'MEMBER'], viewer: ['READER', 'VIEWER'] };

function as(key: string) {
    const [role, pmRole] = ROLES[key]!;
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(role, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(role), moduleRoles as never),
    });
}
const without = (ctx: ReturnType<typeof as>, domain: 'pm_pages' | 'pm_projects', action: string) => ({
    ...ctx,
    appPermissions: { ...ctx.appPermissions, [domain]: { ...ctx.appPermissions[domain], [action]: false } },
});

/** A refusal's status and details. */
async function refusal(p: Promise<unknown>): Promise<Record<string, unknown>> {
    try {
        await p;
    } catch (err) {
        const e = err as { details?: Record<string, unknown>; status?: number };
        return { status: e.status, ...e.details };
    }
    return { status: 'done' };
}

const body = (items: Array<{ title: string } & ({ shapeId: string } | { line: string })>, over: Record<string, unknown> = {}) =>
    CreateCanvasWorkItemsSchema.parse({ projectId: w.project, typeId: w.type, items, ...over });
const one = (over: Record<string, unknown> = {}) => body([{ shapeId: 'shape:one', title: 'One' }], over);
const itemCount = () => prisma.workItem.count({ where: { tenantId } });

describeFn('"Create work items" from a canvas', () => {
    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = tenantId;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        await prisma.tenant.create({ data: { id: tenantId, name: tenantId, slug: tenantId, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, [role, pmRole]] of Object.entries(ROLES)) {
            const email = `pm-cwi-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
            await prisma.tenantModuleRole.create({ data: { tenantId, userId: users[key]!, module: 'PM', role: pmRole } });
        }
        const owner = as('owner');
        const team = await createTeam(owner, { name: 'Canvas' });
        w.project = (await createProject(owner, { teamId: team.id, name: 'Canvas', keyPrefix: 'CAN' })).id;
        w.archived = (await createProject(owner, { teamId: team.id, name: 'Shelved', keyPrefix: 'SHV' })).id;
        w.type = (await createWorkItemType(owner, { name: 'Task of the canvas suite' })).id;
        w.strict = (await createWorkItemType(owner, { name: 'Needs a due date' })).id;
        await setTypeField(owner, w.strict, { field: 'dueDate', requirement: 'REQUIRED' });
        w.canvas = (await createPage(owner, { projectId: w.project, title: 'Workshop', kind: 'CANVAS' })).id;
        w.workspaceCanvas = (await createPage(owner, { projectId: null, title: 'Ideas', kind: 'CANVAS' })).id;
        w.text = (await createPage(owner, { projectId: w.project, title: 'Notes' })).id;
        w.archivedCanvas = (await createPage(owner, { projectId: w.archived, title: 'Old board', kind: 'CANVAS' })).id;
        await setProjectArchived(owner, w.archived, true);
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [tenantId]);
        await prisma.tenant.updateMany({ where: { id: tenantId }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId }, data: { assigneeId: null } });
        await prisma.notification.deleteMany({ where: { tenantId } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId } });
        await prisma.tenant.deleteMany({ where: { id: tenantId } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    it('makes one item a shape, in order, through the create path, and answers each shape with its item', async () => {
        const { items } = await createWorkItemsFromCanvas(
            as('member'),
            w.canvas!,
            body(
                [
                    { shapeId: 'shape:a', title: '  Write   the brief \n ' },
                    { shapeId: 'shape:b', title: 'Book the <b>room</b>' },
                    { shapeId: 'shape:c', title: 'Send the invites' },
                ],
                { priority: 'HIGH', assigneeId: users.owner },
            ),
        );
        expect(items.map((i) => ['shapeId' in i && i.shapeId, i.key, i.title])).toEqual([
            ['shape:a', 'CAN-1', 'Write the brief'],
            ['shape:b', 'CAN-2', 'Book the room'],
            ['shape:c', 'CAN-3', 'Send the invites'],
        ]);
        const ids = items.map((i) => i.workItemId);
        const rows = await prisma.workItem.findMany({ where: { id: { in: ids } }, orderBy: { number: 'asc' } });
        expect(rows.map((r) => [r.id, r.priority, r.projectId, r.createdByUserId])).toEqual(ids.map((id) => [id, 'HIGH', w.project, users.member]));
        const created = await prisma.auditLog.findMany({ where: { tenantId, action: 'WORK_ITEM_CREATED', entityId: { in: ids } } });
        expect(created.map((e) => (e.metadataJson as { fromCanvasPageId?: string }).fromCanvasPageId)).toEqual([w.canvas, w.canvas, w.canvas]);
        const act = await prisma.auditLog.findMany({ where: { tenantId, action: 'WORK_ITEMS_CREATED_FROM_CANVAS' } });
        expect(act.map((e) => [e.entityId, e.userId, e.metadataJson])).toEqual([[w.canvas, users.member, expect.objectContaining({ count: 3, projectId: w.project, workItemIds: ids })]]);
        expect(JSON.stringify(act)).not.toMatch(/brief|room|invites/);
        expect(await prisma.notification.count({ where: { tenantId, userId: users.owner } })).toBe(3);
    });

    it('takes a workspace canvas, its project named in the request', async () => {
        const { items } = await createWorkItemsFromCanvas(as('member'), w.workspaceCanvas!, one());
        expect((await prisma.workItem.findUniqueOrThrow({ where: { id: items[0]!.workItemId } })).projectId).toBe(w.project);
    });

    it('names the row and the shape of a title it refuses, and writes nothing', async () => {
        const before = await itemCount();
        const ask = (items: Array<{ shapeId: string; title: string }>) => refusal(createWorkItemsFromCanvas(as('member'), w.canvas!, body(items)));
        expect(await ask([{ shapeId: 'shape:ok', title: 'Fine' }, { shapeId: 'shape:blank', title: ' <i></i> ' }])).toEqual({ status: 400, reason: 'TITLE_EMPTY', row: 1, shapeId: 'shape:blank' });
        expect(await ask([{ shapeId: 'shape:long', title: 'x'.repeat(CANVAS_ITEM_TITLE_MAX + 1) }])).toEqual({ status: 400, reason: 'TITLE_TOO_LONG', row: 0, shapeId: 'shape:long' });
        expect(await ask([{ shapeId: 'shape:x', title: 'a' }, { shapeId: 'shape:x', title: 'b' }])).toEqual({ status: 400, reason: 'SHAPE_REPEATED', row: 1, shapeId: 'shape:x' });
        expect(await itemCount()).toBe(before);
    });

    it('is all or nothing: a refused create leaves no item and no number used', async () => {
        const before = await itemCount();
        const two = [{ shapeId: 'shape:p', title: 'One' }, { shapeId: 'shape:q', title: 'Two' }];
        expect(await refusal(createWorkItemsFromCanvas(as('member'), w.canvas!, body(two, { typeId: w.strict })))).toMatchObject({ status: 400, reason: 'FIELD_SET_UNMET', row: 0, shapeId: 'shape:p' });
        expect((await refusal(createWorkItemsFromCanvas(as('member'), w.canvas!, body(two, { assigneeId: 'nobody-here' })))).status).toBe(400);
        expect(await itemCount()).toBe(before);
        const last = await prisma.workItem.findFirstOrThrow({ where: { tenantId, projectId: w.project }, orderBy: { number: 'desc' } });
        const next = await createWorkItemsFromCanvas(as('member'), w.canvas!, body(two, { typeId: w.strict, dueDate: '2027-02-01' }));
        expect(next.items.map((i) => i.key)).toEqual([`CAN-${last.number + 1}`, `CAN-${last.number + 2}`]);
    });

    it("makes an item of an electrical design's bill of materials line, and of no other canvas's (A34f)", async () => {
        await setElectricalDesignSettings(as('owner'), { enabled: true });
        const roof = await createPage(as('owner'), { projectId: w.project, title: 'Roof', kind: 'CANVAS', canvasKind: 'ELECTRICAL_DESIGN' });
        const rows = [{ shapeId: 'shape:pv1', title: 'Mount and connect string PV1' }, { line: 'pv-module-0a1b2c3d', title: 'Supply 12 × PV module' }];
        const { items } = await createWorkItemsFromCanvas(as('member'), roof.id, body(rows));
        expect(items).toEqual(rows.map((r) => ({ ...r, workItemId: expect.any(String), key: expect.stringMatching(/^CAN-\d+$/) })));

        const before = await itemCount();
        expect(await refusal(createWorkItemsFromCanvas(as('member'), w.canvas!, body(rows)))).toMatchObject({ status: 400, reason: 'LINE_NOT_ELECTRICAL', row: 1 });
        expect(await refusal(createWorkItemsFromCanvas(as('member'), roof.id, body([rows[1]!, rows[1]!])))).toMatchObject({ status: 400, reason: 'SHAPE_REPEATED', row: 1, line: 'pv-module-0a1b2c3d' });
        expect(await itemCount()).toBe(before);
        const parse = (row: object) => CreateCanvasWorkItemsSchema.safeParse({ projectId: 'p', typeId: 't', items: [{ title: 'x', ...row }] }).success;
        expect([parse({ line: 'Not a key' }), parse({}), parse({ line: 'a', shapeId: 'shape:a' })]).toEqual([false, false, false]);
    });

    it('takes a canvas only, and only one that takes writes', async () => {
        const gone = await createPage(as('owner'), { projectId: null, title: 'Gone', kind: 'CANVAS' });
        await deletePage(as('owner'), gone.id);
        const ask = (pageId: string, over: Record<string, unknown> = {}) => refusal(createWorkItemsFromCanvas(as('member'), pageId, one(over)));
        expect(await ask(w.text!)).toEqual({ status: 400, reason: 'NOT_A_CANVAS' });
        expect(await ask(w.archivedCanvas!)).toEqual({ status: 409, reason: 'PROJECT_ARCHIVED' });
        expect((await ask(gone.id)).status).toBe(404);
        expect((await ask(w.canvas!, { projectId: w.archived })).status).toBe(409);
    });

    it('asks the keys past the route’s own, each refusal audited', async () => {
        const before = await itemCount();
        const people = [as('viewer'), without(as('member'), 'pm_pages', 'edit'), without(as('member'), 'pm_projects', 'view')];
        const answers = await Promise.all(people.map((ctx) => refusal(createWorkItemsFromCanvas(ctx, w.canvas!, one()))));
        expect(answers.map((a) => a.status)).toEqual([403, 403, 403]);
        expect(await itemCount()).toBe(before);
        expect(await prisma.auditLog.count({ where: { tenantId, action: 'AUTHZ_DENIED' } })).toBe(3);
    });

    it('takes a hundred rows and shapes only', () => {
        const parse = (items: unknown[]) => CreateCanvasWorkItemsSchema.safeParse({ projectId: 'p', typeId: 't', items }).success;
        const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ shapeId: `shape:n${i}`, title: `n${i}` }));
        expect([parse(rows(CANVAS_CREATE_ITEMS_MAX)), parse(rows(CANVAS_CREATE_ITEMS_MAX + 1)), parse([]), parse([{ shapeId: 'binding:x', title: 'x' }])]).toEqual([true, false, false, false]);
    });

    it('leaves the audit chain whole', async () => {
        expect((await verifyAuditChain(tenantId)).valid).toBe(true);
    });
});
