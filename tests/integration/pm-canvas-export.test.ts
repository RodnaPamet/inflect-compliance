/**
 * A canvas's drawing exported, recorded, against a real database (Islestone
 * module A30c; the export is Islestone's sub-phase 4.2d, its owner decision 384,
 * same licensor; the record is this module's own, as the Markdown export's of
 * A27c is):
 *
 *   - a reader records one `PAGE_EXPORTED` with the format and what was taken,
 *     and is answered the file's name; the entry says neither the title nor a
 *     word of the drawing;
 *   - an electrical design's tables are recorded as CSV in the same way (A34e),
 *     and a whiteboard has none;
 *   - a text page, a page the reader cannot see, a deleted one and a body that
 *     says anything else are refused, and nothing is recorded.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';

import { setElectricalDesignSettings } from '@/app-layer/usecases/pm/electrical-design-settings';
import { createPage, deletePage } from '@/app-layer/usecases/pm/page';
import { recordCanvasExport } from '@/app-layer/usecases/pm/page-export';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { verifyAuditChain } from '@/lib/audit';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

let mockCtx: ReturnType<typeof makeRequestContext>;
jest.mock('@/app-layer/context', () => ({ ...jest.requireActual('@/app-layer/context'), getTenantCtx: async () => mockCtx }));

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const tenantId = `pm-cex-${SUITE}`;
const ORG = `pm-cex-org-${SUITE}`;
const users: Record<string, string> = {};
const w: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const ROLES: Record<string, [Role, string]> = { owner: ['OWNER', 'OWNER'], viewer: ['READER', 'VIEWER'], guest: ['PROJECT_GUEST', 'GUEST'] };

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
const exportsOf = () => prisma.auditLog.findMany({ where: { tenantId, action: 'PAGE_EXPORTED' }, orderBy: { createdAt: 'asc' } });
async function post(key: string, pageId: string, body: unknown): Promise<Response> {
    mockCtx = as(key);
    const { POST } = await import('@/app/api/t/[tenantSlug]/pm/pages/[pageId]/canvas/export/route');
    const req = new NextRequest(`http://localhost/api/t/${tenantId}/pm/pages/${pageId}/canvas/export`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return POST(req, { params: Promise.resolve({ tenantSlug: tenantId, pageId }) } as never);
}

describeFn("the export of a canvas's drawing", () => {
    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = tenantId;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        await prisma.tenant.create({ data: { id: tenantId, name: tenantId, slug: tenantId, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, [role, pmRole]] of Object.entries(ROLES)) {
            const email = `pm-cex-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
            await prisma.tenantModuleRole.create({ data: { tenantId, userId: users[key]!, module: 'PM', role: pmRole } });
        }
        const owner = as('owner');
        const team = await createTeam(owner, { name: 'Canvas' });
        w.project = (await createProject(owner, { teamId: team.id, name: 'Web', keyPrefix: 'WEB' })).id;
        w.canvas = (await createPage(owner, { projectId: null, title: 'Идеи: пролет', kind: 'CANVAS' })).id;
        w.text = (await createPage(owner, { projectId: null, title: 'Notes' })).id;
        w.deleted = (await createPage(owner, { projectId: null, title: 'Gone', kind: 'CANVAS' })).id;
        w.board = (await createPage(owner, { projectId: w.project, title: 'Project board', kind: 'CANVAS' })).id;
        await deletePage(owner, w.deleted);
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [tenantId]);
        await prisma.tenant.updateMany({ where: { id: tenantId }, data: { deletedAt: new Date() } });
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

    it('is recorded for any reader with its format and what was taken, and answered with the file name', async () => {
        const res = await post('viewer', w.canvas!, { format: 'png', scope: 'selection' });
        expect([res.status, await res.json()]).toEqual([201, { filename: 'идеи-пролет.png' }]);
        await expect(recordCanvasExport(as('owner'), w.canvas!, { format: 'svg', scope: 'canvas' })).resolves.toEqual({ filename: 'идеи-пролет.svg' });
        const entries = await exportsOf();
        expect(entries.map((e) => [e.userId, e.entity, e.entityId, e.metadataJson])).toEqual([
            [users.viewer, 'Page', w.canvas, expect.objectContaining({ format: 'png', scope: 'selection' })],
            [users.owner, 'Page', w.canvas, expect.objectContaining({ format: 'svg', scope: 'canvas' })],
        ]);
        expect(JSON.stringify(entries)).not.toMatch(/Идеи|идеи|пролет/);
        expect((await verifyAuditChain(tenantId)).valid).toBe(true);
    });

    it("records an electrical design's table as CSV, and none of a whiteboard, which has no tables", async () => {
        await setElectricalDesignSettings(as('owner'), { enabled: true });
        const roof = (await createPage(as('owner'), { projectId: null, title: 'Покрив', kind: 'CANVAS', canvasKind: 'ELECTRICAL_DESIGN' })).id;
        const res = await post('viewer', roof, { format: 'csv', scope: 'billOfMaterials' });
        expect([res.status, await res.json()]).toEqual([201, { filename: 'покрив.csv' }]);
        const entries = await exportsOf();
        expect(entries.at(-1)).toMatchObject({ userId: users.viewer, entityId: roof, metadataJson: { format: 'csv', scope: 'billOfMaterials' } });

        await expect(recordCanvasExport(as('viewer'), w.canvas!, { format: 'csv', scope: 'stringTable' })).rejects.toMatchObject({ status: 400, details: { reason: 'NOT_AN_ELECTRICAL_DESIGN' } });
        // Each format takes its own scopes.
        expect([(await post('viewer', roof, { format: 'csv', scope: 'canvas' })).status, (await post('viewer', roof, { format: 'png', scope: 'stringTable' })).status]).toEqual([400, 400]);
        expect(await exportsOf()).toHaveLength(entries.length);
    });

    it('is refused of a text page, a page the reader cannot see, a deleted one and an unknown format, and nothing is recorded', async () => {
        const recorded = (await exportsOf()).length;
        const PNG = { format: 'png', scope: 'canvas' };
        // One at a time: each call's caller is the mocked session.
        const statuses = [
            (await post('guest', w.board!, PNG)).status,
            (await post('viewer', w.deleted!, PNG)).status,
            (await post('viewer', w.canvas!, { format: 'pdf', scope: 'canvas' })).status,
            (await post('viewer', w.canvas!, { ...PNG, title: 'mine' })).status,
        ];
        expect(statuses).toEqual([403, 404, 400, 400]);
        // Past the permission, a page of a project the caller does not see is not there.
        const seesNoProject = { ...as('guest'), appPermissions: as('viewer').appPermissions };
        await expect(recordCanvasExport(seesNoProject, w.board!, { format: 'png', scope: 'canvas' })).rejects.toMatchObject({ status: 404 });
        await expect(recordCanvasExport(as('viewer'), w.text!, { format: 'png', scope: 'canvas' })).rejects.toMatchObject({ status: 400, details: { reason: 'NOT_A_CANVAS' } });
        expect(await exportsOf()).toHaveLength(recorded);
    });
});
