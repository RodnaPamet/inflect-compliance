/**
 * A role in the PM module from a directory group (Islestone, part 8.3b), on
 * real rows: what a Microsoft sign-in and a SCIM push decide, what they leave
 * to a person, who may map a group to such a role, and what the database
 * refuses. The rule is `usecases/module-roles-from-groups.ts`'s; the form says it
 * in words (`tests/rendered/entra-group-mappings-module-role.test.tsx`).
 */
import type { Prisma, PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { syncModuleRolesAtSignIn } from '@/lib/auth/entra-module-role-sync';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import {
    createEntraGroupMapping,
    deleteEntraGroupMapping,
    updateEntraGroupMapping,
} from '@/app-layer/usecases/entra-group-mappings';
import { MODULE_ROLE_MODULE_NOT_HELD, setMembershipModuleRole } from '@/app-layer/usecases/module-roles';
import { syncModuleRoleFromGroups } from '@/app-layer/usecases/module-roles-from-groups';
import { scimCreateGroup, scimPatchGroup } from '@/app-layer/usecases/scim-groups';
import type { RequestContext } from '@/app-layer/types';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const ORG = `pm-groups-org-${SUITE}`;
const A = `pm-groups-a-${SUITE}`; // holds PM
const B = `pm-groups-b-${SUITE}`; // the flag does not name it
const DIRECTORY = randomUUID();
const G = { admins: randomUUID(), members: randomUUID(), viewers: randomUUID(), plain: randomUUID() };
let orgId = '';
let providerId = '';
const users: Record<string, string> = {};
const memberships: Record<string, string> = {};
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

const member = async (tenantId: string, key: string, role: Role) => {
    const email = `pm-groups-${key}-${SUITE}@example.com`;
    users[key] ??= (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
    memberships[key] = (await prisma.tenantMembership.create({ data: { tenantId, userId: users[key], role } })).id;
};
const as = (key: string, role: Role, tenantId = A, overrides: Partial<RequestContext> = {}) =>
    makeRequestContext(role, { tenantId, userId: users[key], role, ...overrides });
const provider = (tenantId: string, emailDomains: string[] = []) => ({
    tenantId,
    name: 'entra-id',
    type: 'ENTRA_ID' as const,
    isEnabled: true,
    emailDomains,
    configJson: { aadTenantId: DIRECTORY, clientId: randomUUID(), groupClaimMode: 'securityGroup' },
});
const map = (aadGroupId: string, pmRole: string | null, priority = 0, tenantId = A) =>
    prisma.tenantEntraGroupMapping.create({ data: { tenantId, aadGroupId, role: 'READER', pmRole, priority } });
/** A Microsoft sign-in of one person, in the groups given. */
const signIn = (key: string, aadGroups: string[], over: Partial<Parameters<typeof syncModuleRolesAtSignIn>[0]> = {}) =>
    syncModuleRolesAtSignIn({
        userId: users[key],
        aadGroups,
        aadGroupsComplete: true,
        signInDirectoryId: DIRECTORY,
        signInEmail: `${key}@example.com`,
        ...over,
    });
const row = (key: string, tenantId = A) =>
    prisma.tenantModuleRole.findUnique({
        where: { tenantId_userId_module: { tenantId, userId: users[key], module: 'PM' } },
        select: { role: true, version: true, groupVersion: true },
    });
const resolved = async (key: string) => (await resolveTenantContext({ tenantSlug: A }, users[key])).moduleRoles?.PM;
const auditOf = (key: string) =>
    prisma.auditLog.findMany({
        where: { tenantId: A, action: 'MEMBER_MODULE_ROLE_CHANGED', entityId: memberships[key] },
        orderBy: { createdAt: 'asc' },
    });
const byHand = async (key: string, role: string | null) =>
    setMembershipModuleRole(as('admin', 'ADMIN'), memberships[key], {
        module: 'PM',
        role,
        version: (await row(key))?.version ?? null,
    });
const refusal = (p: Promise<unknown>) =>
    p.then(
        () => 'written',
        (e: { details?: { reason?: string }; status?: number; message: string }) => e.details?.reason ?? `${e.status}: ${e.message}`,
    );

describeFn('a role in the module from a directory group', () => {
    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        providerId = (await prisma.tenantIdentityProvider.create({ data: provider(A) })).id;
        await prisma.tenantIdentityProvider.create({ data: provider(B) });
        await member(A, 'owner', 'OWNER');
        await member(A, 'admin', 'ADMIN');
        await member(A, 'editor', 'EDITOR');
        await member(A, 'pushed', 'EDITOR');
        await member(A, 'auditor', 'EXTERNAL_AUDITOR');
        await member(B, 'elsewhere', 'ADMIN');
    });

    beforeEach(async () => {
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenantEntraGroupMapping.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.scimGroup.deleteMany({ where: { tenantId: A } });
        await prisma.tenantIdentityProvider.update({ where: { id: providerId }, data: { emailDomains: [] } });
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        const mine = { where: { tenantId: { in: [A, B] } } };
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.tenantEntraGroupMapping.deleteMany(mine);
        await prisma.scimGroup.deleteMany(mine);
        await prisma.userIdentityLink.deleteMany(mine);
        await prisma.tenantIdentityProvider.deleteMany(mine);
        await prisma.tenantMembership.deleteMany(mine);
        await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    it('a sign-in gives the role the group names, audited by id, and the next request holds it', async () => {
        await map(G.viewers, 'VIEWER');
        const before = (await auditOf('editor')).length;
        await signIn('editor', [G.viewers]);
        expect(await row('editor')).toEqual({ role: 'VIEWER', version: 1, groupVersion: 1 });
        expect(await resolved('editor')).toBe('VIEWER');

        const rows = (await auditOf('editor')).slice(before);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ actorType: 'SYSTEM', userId: users.editor });
        expect(rows[0].detailsJson).toMatchObject({
            targetUserId: users.editor,
            before: { module: 'PM', role: null },
            after: { module: 'PM', role: 'VIEWER' },
            source: 'entra_group_sync',
            matchedGroupIds: [G.viewers],
        });

        await signIn('editor', [G.viewers]);
        expect(await row('editor')).toEqual({ role: 'VIEWER', version: 1, groupVersion: 1 });
        expect(await auditOf('editor')).toHaveLength(before + 1);
    });

    it('of several groups the highest priority decides, then the role that may do more; one that names none says nothing', async () => {
        await map(G.admins, 'ADMIN', 1);
        await map(G.viewers, 'VIEWER', 9);
        await map(G.plain, null, 100);
        await signIn('editor', [G.admins, G.viewers, G.plain]);
        expect(await row('editor')).toMatchObject({ role: 'VIEWER' });

        await prisma.tenantEntraGroupMapping.updateMany({ where: { tenantId: A, aadGroupId: G.admins }, data: { priority: 9 } });
        await signIn('editor', [G.viewers, G.admins, G.plain]);
        expect(await row('editor')).toEqual({ role: 'ADMIN', version: 2, groupVersion: 2 });
    });

    it('somebody who left the group has the default of their workspace role again', async () => {
        await map(G.admins, 'ADMIN');
        await signIn('editor', [G.admins]);
        expect(await resolved('editor')).toBe('ADMIN');
        await signIn('editor', [G.plain]);
        expect(await row('editor')).toBeNull();
        expect(await resolved('editor')).toBe('MEMBER'); // EDITOR gives MEMBER (decision 817)
        expect((await auditOf('editor')).at(-1)?.detailsJson).toMatchObject({
            before: { role: 'ADMIN' },
            after: { role: null },
        });
    });

    it('the same when the mapping itself is gone, or names no role in the module any more', async () => {
        const mapping = await map(G.admins, 'ADMIN');
        await signIn('editor', [G.admins]);
        await prisma.tenantEntraGroupMapping.delete({ where: { id: mapping.id } });
        await signIn('editor', [G.admins]);
        expect(await row('editor')).toBeNull();
    });

    it('a role given by hand stands, joining a group or leaving one; set back to the default, the groups decide', async () => {
        await map(G.viewers, 'VIEWER');
        await byHand('editor', 'ADMIN');
        await signIn('editor', [G.viewers]);
        await signIn('editor', []);
        expect(await row('editor')).toEqual({ role: 'ADMIN', version: 1, groupVersion: null });

        await byHand('editor', null);
        await signIn('editor', [G.viewers]);
        expect(await row('editor')).toMatchObject({ role: 'VIEWER' });

        // By hand over a group's role: a person's from then on.
        await byHand('editor', 'MEMBER');
        expect(await row('editor')).toEqual({ role: 'MEMBER', version: 2, groupVersion: null });
        await signIn('editor', [G.viewers]);
        expect(await row('editor')).toMatchObject({ role: 'MEMBER', version: 2 });
    });

    it('a write by a container that does not know who gives a role makes it a person\'s', async () => {
        await map(G.viewers, 'VIEWER');
        await signIn('editor', [G.viewers]);
        // What the release before this one writes: role and version, nothing else.
        await prisma.tenantModuleRole.updateMany({
            where: { tenantId: A, userId: users.editor, version: 1 },
            data: { role: 'OWNER', version: { increment: 1 } },
        });
        await signIn('editor', [G.viewers]);
        await signIn('editor', []);
        expect(await row('editor')).toMatchObject({ role: 'OWNER', version: 2 });
    });

    it('a sign-in counts only from the workspace\'s directory and domains, and with every group read', async () => {
        await map(G.admins, 'ADMIN');
        await signIn('editor', [G.admins], { signInDirectoryId: randomUUID() });
        await signIn('editor', [G.admins], { signInDirectoryId: null });
        await signIn('editor', [G.admins], { aadGroupsComplete: false });
        expect(await row('editor')).toBeNull();

        await signIn('editor', [G.admins]);
        await signIn('editor', [], { aadGroupsComplete: false });
        await signIn('editor', [], { signInDirectoryId: randomUUID() });
        await prisma.tenantIdentityProvider.update({ where: { id: providerId }, data: { emailDomains: ['contoso.example'] } });
        await signIn('editor', []);
        expect(await row('editor')).toMatchObject({ role: 'ADMIN', version: 1 });
    });

    it('never asks about the workspace owner or an outside auditor, and leaves a workspace without the module alone', async () => {
        await map(G.viewers, 'VIEWER');
        await map(G.viewers, 'VIEWER', 0, B);
        await signIn('owner', [G.viewers]);
        await signIn('auditor', [G.viewers]);
        await signIn('elsewhere', [G.viewers]);
        expect(await row('owner')).toBeNull();
        expect(await row('auditor')).toBeNull();
        expect(await row('elsewhere', B)).toBeNull();
        expect(await resolved('owner')).toBe('OWNER');
        const elsewhere = { tenantId: B, userId: users.elsewhere, aadGroups: [G.viewers] };
        const source = { kind: 'SIGN_IN', directoryId: DIRECTORY, email: null } as const;
        expect(await syncModuleRoleFromGroups({ ...elsewhere, source })).toBe('MODULE_NOT_HELD');
    });

    it('the database refuses a mapping to the owner or a guest, and such a role from a group', async () => {
        await expect(map(G.admins, 'OWNER')).rejects.toThrow(/pmRole_known/);
        await expect(map(G.admins, 'GUEST')).rejects.toThrow(/pmRole_known/);
        const given = (role: string): Prisma.TenantModuleRoleUncheckedCreateInput => ({
            tenantId: A,
            userId: users.editor,
            module: 'PM',
            role,
            groupVersion: 1,
        });
        await expect(prisma.tenantModuleRole.create({ data: given('OWNER') })).rejects.toThrow(/no_owner_or_guest/);
        await expect(prisma.tenantModuleRole.create({ data: given('GUEST') })).rejects.toThrow(/TENANT_MODULE_ROLE_GUEST/);
        await prisma.tenantModuleRole.create({ data: given('ADMIN') });
    });

    describe('a SCIM push', () => {
        const subject = `ext-${SUITE}`;
        const push = (externalId: string, members = [{ value: subject }]) =>
            scimCreateGroup({ tenantId: A }, { externalId, displayName: externalId, members });
        const leave = (id: string) =>
            scimPatchGroup({ tenantId: A }, id, [{ op: 'Remove', path: 'members', value: [{ value: subject }] }]);

        beforeAll(async () => {
            await prisma.userIdentityLink.create({
                data: { tenantId: A, userId: users.pushed, providerId, externalSubject: subject, emailAtLinkTime: 'pushed@example.com' },
            });
        });

        it('gives and takes away at once, when every mapped group is one the provider pushes', async () => {
            await map(G.viewers, 'VIEWER');
            const group = await push(G.viewers);
            expect(await row('pushed')).toEqual({ role: 'VIEWER', version: 1, groupVersion: 1 });
            await leave(group.id);
            expect(await row('pushed')).toBeNull();
        });

        it('knows a group by its id whatever the case it was mapped in (#6822)', async () => {
            await map(G.viewers.toUpperCase(), 'VIEWER');
            await push(G.viewers);
            expect(await row('pushed')).toMatchObject({ role: 'VIEWER' });
            await signIn('editor', [G.viewers]);
            expect(await row('editor')).toMatchObject({ role: 'VIEWER' });
            // And nobody maps it a second time.
            const again = createEntraGroupMapping(as('owner', 'OWNER'), { aadGroupId: G.viewers, role: 'READER' });
            expect(await refusal(again)).toMatch(/already exists/);
        });

        it('decides nothing while a mapped group is not among those it pushes: it cannot know who is in it', async () => {
            await map(G.members, 'MEMBER', 5);
            await map(G.viewers, 'VIEWER');
            await signIn('pushed', [G.members]);
            await push(G.viewers);
            expect(await row('pushed')).toMatchObject({ role: 'MEMBER' });
        });

        it("never gives the module's Admin, which waits for a sign-in, and takes away one given there", async () => {
            await map(G.admins, 'ADMIN');
            const group = await push(G.admins);
            expect(await row('pushed')).toBeNull();
            await signIn('pushed', [G.admins]);
            expect(await row('pushed')).toMatchObject({ role: 'ADMIN' });
            await leave(group.id);
            expect(await row('pushed')).toBeNull();
        });

        it('leaves a workspace admin alone, as it does with the workspace role', async () => {
            await map(G.viewers, 'VIEWER');
            await push(G.viewers, []);
            const pushedAdmin = { tenantId: A, userId: users.admin, aadGroups: [G.viewers] };
            expect(await syncModuleRoleFromGroups({ ...pushedAdmin, source: { kind: 'SCIM_PUSH' } })).toBe('NOT_ASKED');
            expect(await row('admin')).toBeNull();
        });
    });

    describe('who maps a group to a role in the module', () => {
        const body = (over: object = {}) => ({ aadGroupId: G.members, role: 'READER', pmRole: 'MEMBER', ...over });
        const withoutMembersKey = () => {
            const ctx = as('admin', 'ADMIN');
            return { ...ctx, appPermissions: { ...ctx.appPermissions, admin: { ...ctx.appPermissions.admin, members: false } } };
        };

        it('an admin does, and changes it; the audit row says so', async () => {
            const made = await createEntraGroupMapping(as('admin', 'ADMIN'), body());
            expect(made.pmRole).toBe('MEMBER');
            expect((await updateEntraGroupMapping(as('admin', 'ADMIN'), made.id, { pmRole: null })).pmRole).toBeNull();
            const [last] = await prisma.auditLog.findMany({
                where: { tenantId: A, entity: 'TenantEntraGroupMapping', entityId: made.id },
                orderBy: { createdAt: 'desc' },
                take: 1,
            });
            expect(last.detailsJson).toMatchObject({ before: { pmRole: 'MEMBER' }, after: { pmRole: null } });
        });

        it('a body that says nothing of the module changes nothing of it', async () => {
            const made = await createEntraGroupMapping(as('admin', 'ADMIN'), body());
            expect((await updateEntraGroupMapping(as('admin', 'ADMIN'), made.id, { priority: 7 })).pmRole).toBe('MEMBER');
            const plain = await createEntraGroupMapping(as('admin', 'ADMIN'), { aadGroupId: G.plain, role: 'READER' });
            expect(plain.pmRole).toBeNull();
        });

        it.each([
            ['somebody without the members key', withoutMembersKey],
            ['an API key', () => as('admin', 'ADMIN', A, { apiKeyId: 'key-1' })],
        ])('refuses %s, on every write that changes what such a mapping gives', async (_label, ctx) => {
            const made = await createEntraGroupMapping(as('admin', 'ADMIN'), body());
            const plain = await createEntraGroupMapping(as('admin', 'ADMIN'), { aadGroupId: G.plain, role: 'READER' });
            expect(await refusal(createEntraGroupMapping(ctx(), body({ aadGroupId: G.viewers })))).toMatch(/^403/);
            expect(await refusal(updateEntraGroupMapping(ctx(), plain.id, { pmRole: 'ADMIN' }))).toMatch(/^403/);
            expect(await refusal(updateEntraGroupMapping(ctx(), made.id, { pmRole: null }))).toMatch(/^403/);
            expect(await refusal(updateEntraGroupMapping(ctx(), made.id, { priority: 9 }))).toMatch(/^403/);
            expect(await refusal(deleteEntraGroupMapping(ctx(), made.id))).toMatch(/^403/);
            // What it may do to a mapping that gives no role in the module is unchanged.
            await updateEntraGroupMapping(ctx(), plain.id, { priority: 9 });
        });

        it.each(['OWNER', 'GUEST', 'EDITOR'])('no mapping names %s', async (pmRole) => {
            expect(await refusal(createEntraGroupMapping(as('owner', 'OWNER'), body({ pmRole })))).not.toBe('written');
        });

        it('a workspace without the module names none, and may still clear one', async () => {
            const ctx = as('elsewhere', 'ADMIN', B);
            expect(await refusal(createEntraGroupMapping(ctx, body()))).toBe(MODULE_ROLE_MODULE_NOT_HELD);
            const old = await map(G.members, 'MEMBER', 0, B);
            expect((await updateEntraGroupMapping(ctx, old.id, { pmRole: null })).pmRole).toBeNull();
            expect(await refusal(updateEntraGroupMapping(ctx, old.id, { pmRole: 'VIEWER' }))).toBe(MODULE_ROLE_MODULE_NOT_HELD);
        });
    });
});
