/**
 * What the database holds of a guest of a project (module map, 8.4f), whoever writes
 * the row: the module's GUEST belongs to a PROJECT_GUEST membership and to no other,
 * a guest is in a project with a level and nobody else has one, and a membership does
 * not cross the border while it holds anything of the other side. Beside what every
 * confined role is held to: no custom role, no restricted key, no seat.
 */
import { randomUUID } from 'crypto';

import type { PrismaClient, Role } from '@prisma/client';

import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { runInTenantContext } from '@/lib/db-context';
import { PM_GUEST_LEVELS } from '@/lib/modules/pm/contract/guest-routes';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const T = `pm-guest-db-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
let projectId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

const refusal = (p: Promise<unknown>) => p.then(() => 'written', (e: Error) => e.message);
const at = (key: string) => ({ tenantId_userId: { tenantId: T, userId: users[key]! } });
const inModule = (key: string, role: string, extra: Record<string, unknown> = {}) => prisma.tenantModuleRole.create({ data: { tenantId: T, userId: users[key]!, module: 'PM', role, ...extra } });
const inProject = (key: string, guestLevel?: string) => prisma.projectMember.create({ data: { tenantId: T, projectId, userId: users[key]!, addedById: users.owner!, ...(guestLevel ? { guestLevel } : {}) } });

describeFn('a guest of a project, in the database', () => {
    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = T;
        orgId = (await prisma.organization.create({ data: { name: T, slug: T } })).id;
        await prisma.tenant.create({ data: { id: T, name: T, slug: T, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, role] of [['owner', 'OWNER'], ['editor', 'EDITOR'], ['guest', 'PROJECT_GUEST'], ['client', 'EXTERNAL_AUDITOR']] as Array<[string, Role]>) {
            const email = `pm-guest-db-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
            await prisma.tenantMembership.create({ data: { tenantId: T, userId: users[key]!, role } });
        }
        const owner = makeRequestContext('OWNER', { tenantId: T, tenantSlug: T, userId: users.owner!, heldModules: ['PM'], moduleRoles: { PM: 'OWNER' }, appPermissions: withModuleRoles(getPermissionsForRole('OWNER'), { PM: 'OWNER' }) });
        projectId = (await createProject(owner, { teamId: (await createTeam(owner, { name: 'Core' })).id, name: 'Bridge', keyPrefix: 'BRG' })).id;
    });
    afterEach(async () => {
        await prisma.projectMember.deleteMany({ where: { tenantId: T } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: T } });
    });
    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [T]);
        await prisma.tenant.updateMany({ where: { id: T }, data: { deletedAt: new Date() } });
        await prisma.project.deleteMany({ where: { tenantId: T } });
        await prisma.team.deleteMany({ where: { tenantId: T } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: T } });
        await prisma.tenant.deleteMany({ where: { id: T } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    it('the module’s GUEST is theirs alone, and the only role of the module they may hold', async () => {
        expect(await refusal(inModule('editor', 'GUEST'))).toMatch(/TENANT_MODULE_ROLE_GUEST/);
        expect(await refusal(inModule('client', 'GUEST'))).toMatch(/TENANT_MODULE_ROLE_CONFINED/);
        expect(await refusal(inModule('guest', 'VIEWER'))).toMatch(/TENANT_MODULE_ROLE_CONFINED/);
        expect(await refusal(inModule('guest', 'GUEST', { groupVersion: 1 }))).toMatch(/no_owner_or_guest/);
        await inModule('guest', 'GUEST');
        expect(await refusal(prisma.tenantModuleRole.updateMany({ where: { tenantId: T, userId: users.guest! }, data: { role: 'ADMIN' } }))).toMatch(/TENANT_MODULE_ROLE_CONFINED/);
        // A member's role that is changed into a guest's by the row alone.
        await inModule('editor', 'MEMBER');
        expect(await refusal(prisma.tenantModuleRole.updateMany({ where: { tenantId: T, userId: users.editor! }, data: { role: 'GUEST' } }))).toMatch(/TENANT_MODULE_ROLE_GUEST/);
    });

    it('a guest is in a project with a level it knows, and nobody else has one', async () => {
        expect(await refusal(inProject('guest'))).toMatch(/PROJECT_MEMBER_GUEST_LEVEL/);
        expect(await refusal(inProject('editor', 'READ'))).toMatch(/PROJECT_MEMBER_GUEST_LEVEL/);
        expect(await refusal(inProject('guest', 'ADMIN'))).toMatch(/ProjectMember_guest_level_known/);
        // The three the module names, no fewer: a level that is added there and not here is refused, and found here.
        for (const level of PM_GUEST_LEVELS) {
            await inProject('guest', level);
            await prisma.projectMember.deleteMany({ where: { tenantId: T } });
        }
        await inProject('editor');
        expect(await refusal(prisma.projectMember.updateMany({ where: { tenantId: T }, data: { guestLevel: 'READ' } }))).toMatch(/PROJECT_MEMBER_GUEST_LEVEL/);
        // The application's own role may not change a row at all: a level is written with its row.
        const ctx = makeRequestContext('OWNER', { tenantId: T, userId: users.owner!, heldModules: ['PM'] });
        expect(await refusal(runInTenantContext(ctx, (db) => db.projectMember.updateMany({ where: { tenantId: T }, data: { addedById: users.owner! } })))).toMatch(/permission denied/);
    });

    it('a membership crosses the border with nothing of the other side', async () => {
        const becomes = (key: string, role: Role) => prisma.tenantMembership.update({ where: at(key), data: { role } });
        await inProject('editor');
        expect(await refusal(becomes('editor', 'PROJECT_GUEST'))).toMatch(/PROJECT_MEMBER_GUEST_LEVEL/);
        await prisma.projectMember.deleteMany({ where: { tenantId: T } });
        await inModule('editor', 'MEMBER');
        expect(await refusal(becomes('editor', 'PROJECT_GUEST'))).toMatch(/TENANT_MODULE_ROLE_CONFINED/);

        await inProject('guest', 'CONTRIBUTE');
        expect(await refusal(becomes('guest', 'EDITOR'))).toMatch(/PROJECT_MEMBER_GUEST_LEVEL/);
        await prisma.projectMember.deleteMany({ where: { tenantId: T } });
        await inModule('guest', 'GUEST');
        expect(await refusal(becomes('guest', 'EDITOR'))).toMatch(/TENANT_MODULE_ROLE_CONFINED/);
        // Every other move is as it was: a member who is in a project and holds a role changes theirs.
        await inProject('editor');
        await becomes('editor', 'READER');
        await becomes('editor', 'EDITOR');
    });

    it('carries no custom role and no restricted key, and none is built on the role', async () => {
        const custom = await prisma.tenantCustomRole.create({ data: { tenantId: T, name: 'Outside', baseRole: 'READER', permissionsJson: {} } });
        expect(await refusal(prisma.tenantMembership.update({ where: at('guest'), data: { customRoleId: custom.id } }))).toMatch(/built_in_scope_role_no_custom_role/);
        expect(await refusal(prisma.tenantMembership.update({ where: at('guest'), data: { restrictedAccess: ['erp.payroll_view'] } }))).toMatch(/restricted_access_not_confined/);
        expect(await refusal(prisma.tenantCustomRole.create({ data: { tenantId: T, name: 'Built', baseRole: 'PROJECT_GUEST', permissionsJson: {} } }))).toMatch(/base_role_not_built_in_scope/);
        await prisma.tenantCustomRole.delete({ where: { id: custom.id } });
    });

    it('keeps no seat: the count of the module’s seats goes by them', async () => {
        const seats = async () => Number((await prisma.$queryRaw<Array<{ n: number }>>`SELECT organization_module_seat_count(${orgId}, 'PM') AS n`)[0]!.n);
        const before = await seats();
        await prisma.organizationModuleSeat.createMany({ data: [users.editor!, users.guest!].map((userId) => ({ organizationId: orgId, module: 'PM' as const, state: 'CLAIMED' as const, userId, claimedAt: new Date() })) });
        expect((await seats()) - before).toBe(1);
        await prisma.organizationModuleSeat.deleteMany({ where: { organizationId: orgId } });
    });

    it('a request resolves them as the module’s guest without a key of anything, with the row and without', async () => {
        for (const withRow of [false, true]) {
            if (withRow) await inModule('guest', 'GUEST');
            const ctx = await resolveTenantContext({ tenantSlug: T }, users.guest!);
            expect({ role: ctx.role, pm: ctx.moduleRoles?.PM, held: ctx.heldModules?.includes('PM') }).toEqual({ role: 'PROJECT_GUEST', pm: 'GUEST', held: true });
            expect(ctx.appPermissions).toEqual(getPermissionsForRole('PROJECT_GUEST'));
            expect(JSON.stringify(ctx.appPermissions)).not.toContain('true');
        }
    });
});
