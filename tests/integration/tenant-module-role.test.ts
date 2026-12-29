/**
 * TenantModuleRole (owner decision 802; the Islestone module map, section 5,
 * pull request P4): a member's role WITHIN a role-layered module.
 *
 * What the database holds, and what a request resolves from it:
 *   - two workspaces never see each other's rows (row-level security);
 *   - a module names its own roles (the CHECK), and a confined membership
 *     holds none (two triggers: the row refused, and a membership that has one
 *     refused a move into a confined role);
 *   - the row goes with the membership;
 *   - `resolveTenantContext` lays the module's keys from the row, else the
 *     default from the inflect role (decision 817), inflect's OWNER always the
 *     module's OWNER, and nothing where the workspace does not hold the module.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { resolveTenantContext } from '@/lib/tenant-context';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const ORG = `pm-roles-org-${SUITE}`;
const A = `pm-roles-a-${SUITE}`; // holds PM
const B = `pm-roles-b-${SUITE}`; // the flag does not name it
let orgId = '';
const users: Record<string, string> = {};
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

const member = async (tenantId: string, key: string, role: Role, extra: Record<string, unknown> = {}) => {
    const email = `pm-roles-${key}-${SUITE}@example.com`;
    users[key] ??= (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
    await prisma.tenantMembership.create({ data: { tenantId, userId: users[key], role, ...extra } });
};
const refusal = (p: Promise<unknown>) => p.then(() => 'written', (e: Error) => e.message);

describeFn('TenantModuleRole', () => {
    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        // The grant is written directly; the grant writer is not under test here.
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        await member(A, 'owner', 'OWNER');
        await member(A, 'editor', 'EDITOR');
        await member(A, 'reader', 'READER');
        await member(A, 'auditor', 'EXTERNAL_AUDITOR');
        await member(B, 'other', 'EDITOR');
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        // A soft-deleted workspace's last owner may go (the last-owner trigger's exemption).
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    describe('what the database refuses', () => {
        it('a role the module does not name', async () => {
            expect(
                await refusal(prisma.tenantModuleRole.create({ data: { tenantId: A, userId: users.editor, module: 'PM', role: 'MAINTAINER' } })),
            ).toMatch(/TenantModuleRole_role_known/);
        });

        it('a row for a module that declares no layer', async () => {
            expect(
                await refusal(prisma.tenantModuleRole.create({ data: { tenantId: A, userId: users.editor, module: 'CRM', role: 'MEMBER' } })),
            ).toMatch(/TenantModuleRole_role_known/);
        });

        it('a row for a confined membership', async () => {
            expect(
                await refusal(prisma.tenantModuleRole.create({ data: { tenantId: A, userId: users.auditor, module: 'PM', role: 'VIEWER' } })),
            ).toMatch(/TENANT_MODULE_ROLE_CONFINED/);
        });

        it('a membership that has a row moving into a confined role, but not a move between product roles', async () => {
            await prisma.tenantModuleRole.create({ data: { tenantId: A, userId: users.reader, module: 'PM', role: 'MEMBER' } });
            expect(
                await refusal(
                    prisma.tenantMembership.update({
                        where: { tenantId_userId: { tenantId: A, userId: users.reader } },
                        data: { role: 'CLIENT', clientLevel: 'CONTRIBUTOR' },
                    }),
                ),
            ).toMatch(/TENANT_MODULE_ROLE_CONFINED/);
            await prisma.tenantMembership.update({
                where: { tenantId_userId: { tenantId: A, userId: users.reader } },
                data: { role: 'AUDITOR' },
            });
            await prisma.tenantMembership.update({
                where: { tenantId_userId: { tenantId: A, userId: users.reader } },
                data: { role: 'READER' },
            });
            await prisma.tenantModuleRole.delete({ where: { tenantId_userId_module: { tenantId: A, userId: users.reader, module: 'PM' } } });
        });
    });

    describe('row-level security', () => {
        beforeAll(async () => {
            await prisma.tenantModuleRole.create({ data: { tenantId: A, userId: users.editor, module: 'PM', role: 'VIEWER' } });
            await prisma.tenantModuleRole.create({ data: { tenantId: B, userId: users.other, module: 'PM', role: 'ADMIN' } });
        });
        afterAll(async () => {
            await prisma.tenantModuleRole.deleteMany({ where: { tenantId: { in: [A, B] } } });
        });
        const ctxOf = (tenantId: string) => makeRequestContext('OWNER', { tenantId, role: 'OWNER' });

        it('A reads its own row only (positive control)', async () => {
            const rows = await runInTenantContext(ctxOf(A), (db) => db.tenantModuleRole.findMany({ where: {} }));
            expect(rows.map((r) => [r.tenantId, r.role])).toEqual([[A, 'VIEWER']]);
        });

        it('B reads its own row only', async () => {
            const rows = await runInTenantContext(ctxOf(B), (db) => db.tenantModuleRole.findMany({ where: {} }));
            expect(rows.map((r) => [r.tenantId, r.role])).toEqual([[B, 'ADMIN']]);
        });

        it("A cannot write a row into B's workspace", async () => {
            const result = await refusal(
                runInTenantContext(ctxOf(A), (db) =>
                    db.tenantModuleRole.update({
                        where: { tenantId_userId_module: { tenantId: B, userId: users.other, module: 'PM' } },
                        data: { role: 'VIEWER' },
                    }),
                ),
            );
            expect(result).not.toBe('written');
            expect((await prisma.tenantModuleRole.findFirstOrThrow({ where: { tenantId: B } })).role).toBe('ADMIN');
        });
    });

    describe('what a request resolves', () => {
        afterEach(async () => {
            await prisma.tenantModuleRole.deleteMany({ where: { tenantId: { in: [A, B] } } });
        });

        it('a member with no row takes the default from the inflect role (decision 817)', async () => {
            const editor = await resolveTenantContext({ tenantSlug: A }, users.editor);
            expect(editor.heldModules).toContain('PM');
            expect(editor.moduleRoles).toEqual({ PM: 'MEMBER' });
            expect(editor.appPermissions.pm_work_items.edit).toBe(true);
            const reader = await resolveTenantContext({ tenantSlug: A }, users.reader);
            expect(reader.moduleRoles).toEqual({ PM: 'VIEWER' });
            expect(reader.appPermissions.pm_work_items.edit).toBe(false);
        });

        it('a row narrows the default, and a request reads it fresh', async () => {
            await prisma.tenantModuleRole.create({ data: { tenantId: A, userId: users.editor, module: 'PM', role: 'VIEWER' } });
            const editor = await resolveTenantContext({ tenantSlug: A }, users.editor);
            expect(editor.moduleRoles).toEqual({ PM: 'VIEWER' });
            expect(editor.appPermissions.pm_work_items).toMatchObject({ view: true, edit: false });
            // inflect's own keys are untouched by the module role.
            expect(editor.appPermissions.controls.edit).toBe(true);
        });

        it("inflect's OWNER is the module's OWNER whatever the row says", async () => {
            await prisma.tenantModuleRole.create({ data: { tenantId: A, userId: users.owner, module: 'PM', role: 'VIEWER' } });
            const owner = await resolveTenantContext({ tenantSlug: A }, users.owner);
            expect(owner.moduleRoles).toEqual({ PM: 'OWNER' });
            expect(owner.appPermissions.pm_admin.allow_files).toBe(true);
            expect(owner.appPermissions.pm_admin.public_links).toBe(true);
            expect(owner.appPermissions.pm_admin.guests).toBe(true);
        });

        it('a workspace that does not hold the module: no module role and no module key, whatever the row says', async () => {
            await prisma.tenantModuleRole.create({ data: { tenantId: B, userId: users.other, module: 'PM', role: 'ADMIN' } });
            const other = await resolveTenantContext({ tenantSlug: B }, users.other);
            expect(other.heldModules).not.toContain('PM');
            expect(other.moduleRoles).toEqual({});
            expect(other.appPermissions.pm_admin.manage).toBe(false);
        });

        it('a confined member holds no module role', async () => {
            const auditor = await prisma.tenantMembership.findUniqueOrThrow({
                where: { tenantId_userId: { tenantId: A, userId: users.auditor } },
            });
            expect(auditor.role).toBe('EXTERNAL_AUDITOR');
            const ctx = await resolveTenantContext({ tenantSlug: A }, users.auditor);
            expect(ctx.moduleRoles).toEqual({ PM: null });
            expect(ctx.appPermissions.pm.view).toBe(false);
        });
    });

    it('the row goes with the membership', async () => {
        await prisma.tenantModuleRole.create({ data: { tenantId: A, userId: users.reader, module: 'PM', role: 'MEMBER' } });
        await prisma.tenantMembership.delete({ where: { tenantId_userId: { tenantId: A, userId: users.reader } } });
        expect(await prisma.tenantModuleRole.count({ where: { tenantId: A, userId: users.reader } })).toBe(0);
    });
});
