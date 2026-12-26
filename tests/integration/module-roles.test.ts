/**
 * The one writer of `TenantModuleRole`, `setMembershipModuleRole` (owner
 * decisions 802 and 817 to 820; the Islestone module map, section 5,
 * "Writers"; pull request P5), against the real database: who may set a
 * module role, for whom, to what, the conditional write on the row's version,
 * the audit row naming the member by id, and what the next request resolves.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import { listTenantMembers } from '@/app-layer/usecases/tenant-admin';
import {
    MODULE_ROLE_CHANGED_MEANWHILE,
    MODULE_ROLE_CONFINED_ROLE,
    MODULE_ROLE_MEMBER_NOT_ACTIVE,
    MODULE_ROLE_MODULE_NOT_HELD,
    MODULE_ROLE_NO_LAYER,
    MODULE_ROLE_NOT_ASSIGNABLE,
    MODULE_ROLE_OWNER_TIER,
    MODULE_ROLE_WORKSPACE_OWNER,
    setMembershipModuleRole,
} from '@/app-layer/usecases/module-roles';
import type { RequestContext } from '@/app-layer/types';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const ORG = `pm-writer-org-${SUITE}`;
const A = `pm-writer-a-${SUITE}`; // holds PM
const B = `pm-writer-b-${SUITE}`; // the flag does not name it
let orgId = '';
const users: Record<string, string> = {};
const memberships: Record<string, string> = {};
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

const member = async (tenantId: string, key: string, role: Role, extra: Record<string, unknown> = {}) => {
    const email = `pm-writer-${key}-${SUITE}@example.com`;
    users[key] ??= (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
    memberships[key] = (await prisma.tenantMembership.create({ data: { tenantId, userId: users[key], role, ...extra } })).id;
};
const as = (key: string, role: Role, tenantId = A, overrides: Partial<RequestContext> = {}) =>
    makeRequestContext(role, { tenantId, userId: users[key], role, ...overrides });
const reason = (p: Promise<unknown>) =>
    p.then(
        () => 'written',
        (e: { details?: { reason?: string }; status?: number; message: string }) => e.details?.reason ?? `${e.status}: ${e.message}`,
    );
const pmRoleRow = (key: string) =>
    prisma.tenantModuleRole.findUnique({ where: { tenantId_userId_module: { tenantId: A, userId: users[key], module: 'PM' } } });
const auditRows = () =>
    prisma.auditLog.findMany({ where: { tenantId: A, action: 'MEMBER_MODULE_ROLE_CHANGED' }, orderBy: { createdAt: 'asc' } });

describeFn('setMembershipModuleRole', () => {
    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        await member(A, 'owner', 'OWNER');
        await member(A, 'admin', 'ADMIN');
        await member(A, 'editor', 'EDITOR');
        await member(A, 'reader', 'READER');
        await member(A, 'gone', 'EDITOR', { status: 'DEACTIVATED' });
        await member(A, 'auditor', 'EXTERNAL_AUDITOR');
        await member(B, 'otherAdmin', 'ADMIN');
        await member(B, 'otherEditor', 'EDITOR');
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    it('an admin sets a role, audited by id; the next request reads it', async () => {
        const res = await setMembershipModuleRole(as('admin', 'ADMIN'), memberships.editor, { module: 'PM', role: 'VIEWER', version: null });
        expect(res).toMatchObject({ role: 'VIEWER', previousRole: null, version: 1, changed: true, userId: users.editor });
        expect(await pmRoleRow('editor')).toMatchObject({ role: 'VIEWER', version: 1 });
        const rows = await auditRows();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ entity: 'TenantMembership', entityId: memberships.editor });
        expect(rows[0].detailsJson).toMatchObject({
            targetUserId: users.editor,
            before: { module: 'PM', role: null },
            after: { module: 'PM', role: 'VIEWER' },
        });
        expect(JSON.stringify(rows[0].detailsJson)).not.toContain('@example.com');
        const ctx = await resolveTenantContext({ tenantSlug: A }, users.editor);
        expect(ctx.moduleRoles?.PM).toBe('VIEWER');
    });

    it('the same role again changes nothing and writes nothing', async () => {
        const res = await setMembershipModuleRole(as('admin', 'ADMIN'), memberships.editor, { module: 'PM', role: 'VIEWER', version: 1 });
        expect(res).toMatchObject({ changed: false, version: 1 });
        expect(await auditRows()).toHaveLength(1);
    });

    it('a change names the version it read: a stale one is refused (409)', async () => {
        expect(await reason(setMembershipModuleRole(as('admin', 'ADMIN'), memberships.editor, { module: 'PM', role: 'MEMBER', version: null }))).toBe(
            MODULE_ROLE_CHANGED_MEANWHILE,
        );
        expect(await reason(setMembershipModuleRole(as('admin', 'ADMIN'), memberships.editor, { module: 'PM', role: 'MEMBER', version: 7 }))).toBe(
            MODULE_ROLE_CHANGED_MEANWHILE,
        );
        const res = await setMembershipModuleRole(as('admin', 'ADMIN'), memberships.editor, { module: 'PM', role: 'MEMBER', version: 1 });
        expect(res).toMatchObject({ role: 'MEMBER', previousRole: 'VIEWER', version: 2, changed: true });
    });

    it('removing the row returns the member to the default (decision 817)', async () => {
        const res = await setMembershipModuleRole(as('admin', 'ADMIN'), memberships.editor, { module: 'PM', role: null, version: 2 });
        expect(res).toMatchObject({ role: null, version: null, changed: true });
        expect(await pmRoleRow('editor')).toBeNull();
        const ctx = await resolveTenantContext({ tenantSlug: A }, users.editor);
        expect(ctx.moduleRoles?.PM).toBe('MEMBER'); // EDITOR → MEMBER
    });

    it("the module's OWNER needs the owner key, both ways (decision 818)", async () => {
        expect(await reason(setMembershipModuleRole(as('admin', 'ADMIN'), memberships.reader, { module: 'PM', role: 'OWNER', version: null }))).toBe(
            MODULE_ROLE_OWNER_TIER,
        );
        const made = await setMembershipModuleRole(as('owner', 'OWNER'), memberships.reader, { module: 'PM', role: 'OWNER', version: null });
        expect(made.changed).toBe(true);
        expect(await reason(setMembershipModuleRole(as('admin', 'ADMIN'), memberships.reader, { module: 'PM', role: 'VIEWER', version: 1 }))).toBe(
            MODULE_ROLE_OWNER_TIER,
        );
        expect(await reason(setMembershipModuleRole(as('admin', 'ADMIN'), memberships.reader, { module: 'PM', role: null, version: 1 }))).toBe(
            MODULE_ROLE_OWNER_TIER,
        );
        await setMembershipModuleRole(as('owner', 'OWNER'), memberships.reader, { module: 'PM', role: null, version: 1 });
    });

    it.each([
        ['GUEST, which only a guest of a project is (8.4f)', { module: 'PM', role: 'GUEST' }, MODULE_ROLE_NOT_ASSIGNABLE],
        ['a role the module does not name', { module: 'PM', role: 'EDITOR' }, MODULE_ROLE_NOT_ASSIGNABLE],
        ['a module with no layer', { module: 'CRM', role: 'ADMIN' }, MODULE_ROLE_NO_LAYER],
    ])('refuses %s', async (_label, body, code) => {
        expect(await reason(setMembershipModuleRole(as('admin', 'ADMIN'), memberships.editor, { ...body, version: null }))).toBe(code);
    });

    it.each([
        ['the workspace owner, always the module owner', 'owner', MODULE_ROLE_WORKSPACE_OWNER],
        ['a confined membership', 'auditor', MODULE_ROLE_CONFINED_ROLE],
        ['a member who is not active', 'gone', MODULE_ROLE_MEMBER_NOT_ACTIVE],
    ])('refuses a role for %s', async (_label, key, code) => {
        expect(await reason(setMembershipModuleRole(as('owner', 'OWNER'), memberships[key], { module: 'PM', role: 'VIEWER', version: null }))).toBe(code);
        expect(await pmRoleRow(key)).toBeNull();
    });

    it('refuses a workspace that does not hold the module', async () => {
        expect(
            await reason(
                setMembershipModuleRole(as('otherAdmin', 'ADMIN', B), memberships.otherEditor, { module: 'PM', role: 'VIEWER', version: null }),
            ),
        ).toBe(MODULE_ROLE_MODULE_NOT_HELD);
    });

    it('a membership of another workspace is not found', async () => {
        expect(await reason(setMembershipModuleRole(as('admin', 'ADMIN'), memberships.otherEditor, { module: 'PM', role: 'VIEWER', version: null }))).toMatch(
            /^404/,
        );
    });

    it('refuses a caller without the members key, a key and an agent, before reading', async () => {
        expect(await reason(setMembershipModuleRole(as('editor', 'EDITOR'), memberships.reader, { module: 'PM', role: 'VIEWER', version: null }))).toMatch(
            /^403/,
        );
        expect(
            await reason(
                setMembershipModuleRole(as('admin', 'ADMIN', A, { apiKeyId: 'key-1' }), memberships.reader, { module: 'PM', role: 'VIEWER', version: null }),
            ),
        ).toMatch(/^403/);
        expect(
            await reason(
                setMembershipModuleRole(as('admin', 'ADMIN', A, { agentId: 'agent-1' }), memberships.reader, { module: 'PM', role: 'VIEWER', version: null }),
            ),
        ).toMatch(/^403/);
        expect(await pmRoleRow('reader')).toBeNull();
    });

    it('the members list carries each row with its version', async () => {
        await setMembershipModuleRole(as('admin', 'ADMIN'), memberships.editor, { module: 'PM', role: 'VIEWER', version: null });
        const list = await listTenantMembers(as('admin', 'ADMIN'));
        const editor = list.find((m) => m.id === memberships.editor);
        expect(editor?.moduleRoles).toEqual([{ module: 'PM', role: 'VIEWER', version: 1 }]);
    });
});
