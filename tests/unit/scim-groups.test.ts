/* eslint-disable @typescript-eslint/no-explicit-any -- test-mock pattern. */
/**
 * EI-3 — SCIM Groups: create/patch reconcile memberships through the EI-2
 * engine (`syncEntraMembershipRole`) on the current `TenantEntraGroupMapping`.
 */
const mockDb = {
    scimGroup: { findMany: jest.fn(), findFirst: jest.fn(), create: jest.fn(), update: jest.fn(), deleteMany: jest.fn() },
    tenantEntraGroupMapping: { updateMany: jest.fn() },
    userIdentityLink: { findMany: jest.fn() },
};
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: (_ctx: any, fn: (db: any) => any) => fn(mockDb),
}));
jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    default: { userIdentityLink: { findMany: (...a: any[]) => mockDb.userIdentityLink.findMany(...a) } },
}));
const syncMock = jest.fn();
jest.mock('@/lib/auth/entra-group-sync', () => ({
    syncEntraMembershipRole: (...a: unknown[]) => syncMock(...a),
}));
// The role in the PM module the same groups give (Islestone, 8.3b): its rules
// run against real rows in tests/integration/module-role-from-groups.test.ts.
const decideModuleRoles = jest.fn().mockResolvedValue(false);
const moduleRoleMock = jest.fn();
jest.mock('@/app-layer/usecases/module-roles-from-groups', () => ({
    groupsDecideModuleRoles: () => decideModuleRoles(),
    syncModuleRoleFromGroups: (...a: unknown[]) => moduleRoleMock(...a),
}));

import {
    scimCreateGroup,
    scimDeleteGroup,
    scimGroupResource,
    scimListGroups,
    scimPatchGroup,
    scimReplaceGroup,
} from '@/app-layer/usecases/scim-groups';
import { ScimUnresolvableMemberError } from '@/lib/scim/auth';
import { ScimInvalidPatchError } from '@/lib/scim/patch';
import { SCIM_ASSIGNABLE_ROLES, SCIM_GROUP_ASSIGNABLE_ROLES } from '@/lib/scim/roles';

/**
 * Every reconcile from this path must carry the SCIM Groups role ceiling — the
 * pushed `externalId` is matched against mappings where ADMIN is a legal
 * target, so dropping this argument is the #2200 escalation. Asserting the FULL
 * call object (not `objectContaining`) is deliberate: an omitted
 * `assignableRoles` has to fail here.
 */
const reconcileCall = (userId: string, aadGroups: string[]) => ({
    userId,
    tenantId: 't1',
    aadGroups,
    assignableRoles: SCIM_GROUP_ASSIGNABLE_ROLES,
});

describe('the SCIM Groups ceiling (#2200, #3699 deploy 2)', () => {
    it('is the SCIM Users ceiling plus exactly AI_ADMIN — ADMIN and OWNER stay out', () => {
        expect([...SCIM_GROUP_ASSIGNABLE_ROLES].sort()).toEqual([...SCIM_ASSIGNABLE_ROLES, 'AI_ADMIN'].sort());
        expect(SCIM_GROUP_ASSIGNABLE_ROLES).not.toContain('ADMIN');
        expect(SCIM_GROUP_ASSIGNABLE_ROLES).not.toContain('OWNER');
        // The Users path's ceiling is untouched: a `roles[]` value never confers it.
        expect(SCIM_ASSIGNABLE_ROLES).not.toContain('AI_ADMIN');
    });
});

const ctx = { tenantId: 't1' };
beforeEach(() => jest.clearAllMocks());

/**
 * The `externalSubject` in each fixture is load-bearing, not decoration.
 * `resolveUserIds` now REFUSES a member value that resolves to no link rather
 * than silently returning [] — returning [] wrote an empty `memberIds` and
 * re-reconciled every former member, wiping the group from what looked like a
 * no-op request. To report WHICH supplied values failed, the resolver selects
 * `externalSubject` alongside `userId`, so a fixture omitting it now reads as
 * "nothing resolved".
 */
describe('scimCreateGroup', () => {
    it('creates the group + reconciles resolved members', async () => {
        mockDb.userIdentityLink.findMany.mockResolvedValue([{ userId: 'u1', externalSubject: 'ext-u1' }]);
        mockDb.scimGroup.create.mockResolvedValue({ id: 'g1', externalId: 'oid1', displayName: 'Leads', memberIds: ['u1'] });
        mockDb.scimGroup.findMany.mockResolvedValue([{ externalId: 'oid1' }]);

        await scimCreateGroup(ctx, { externalId: 'oid1', displayName: 'Leads', members: [{ value: 'ext-u1' }] });

        expect(mockDb.scimGroup.create).toHaveBeenCalled();
        // the added user is reconciled with their full group set
        expect(syncMock).toHaveBeenCalledWith(reconcileCall('u1', ['oid1']));
    });
});

describe('the role in the PM module the same groups give', () => {
    const onePerson = () => {
        mockDb.userIdentityLink.findMany.mockResolvedValue([{ userId: 'u1', externalSubject: 'ext-u1' }]);
        mockDb.scimGroup.create.mockResolvedValue({ id: 'g1', externalId: 'oid1', displayName: 'Leads', memberIds: ['u1'] });
        mockDb.scimGroup.findMany.mockResolvedValue([{ externalId: 'oid1' }]);
        return scimCreateGroup(ctx, { externalId: 'oid1', displayName: 'Leads', members: [{ value: 'ext-u1' }] });
    };

    it('is asked as a push, after the workspace role, only where groups decide any', async () => {
        await onePerson();
        expect(moduleRoleMock).not.toHaveBeenCalled();

        decideModuleRoles.mockResolvedValueOnce(true);
        moduleRoleMock.mockResolvedValueOnce('SET');
        await onePerson();
        expect(moduleRoleMock).toHaveBeenCalledWith({
            tenantId: 't1',
            userId: 'u1',
            aadGroups: ['oid1'],
            source: { kind: 'SCIM_PUSH' },
        });
    });

    it('its failure does not fail the push', async () => {
        decideModuleRoles.mockResolvedValueOnce(true);
        moduleRoleMock.mockRejectedValueOnce(new Error('the database is away'));
        await expect(onePerson()).resolves.toMatchObject({ id: 'g1' });
        expect(syncMock).toHaveBeenCalledWith(reconcileCall('u1', ['oid1']));
    });
});

describe('scimPatchGroup', () => {
    it('add members → resolves + reconciles each added user', async () => {
        mockDb.scimGroup.findFirst.mockResolvedValue({ id: 'g1', externalId: 'oid1', displayName: 'Leads', memberIds: [] });
        mockDb.userIdentityLink.findMany.mockResolvedValue([{ userId: 'u2', externalSubject: 'ext-u2' }]);
        mockDb.scimGroup.update.mockResolvedValue({});
        mockDb.scimGroup.findMany.mockResolvedValue([{ externalId: 'oid1' }]);

        await scimPatchGroup(ctx, 'g1', [{ op: 'add', path: 'members', value: [{ value: 'ext-u2' }] }]);

        expect(syncMock).toHaveBeenCalledWith(reconcileCall('u2', ['oid1']));
    });

    it('remove members → reconciles the removed user (now in fewer groups)', async () => {
        mockDb.scimGroup.findFirst.mockResolvedValue({ id: 'g1', externalId: 'oid1', displayName: 'Leads', memberIds: ['u3'] });
        mockDb.userIdentityLink.findMany.mockResolvedValue([{ userId: 'u3', externalSubject: 'ext-u3' }]);
        mockDb.scimGroup.update.mockResolvedValue({});
        mockDb.scimGroup.findMany.mockResolvedValue([]); // no longer in any group

        await scimPatchGroup(ctx, 'g1', [{ op: 'remove', path: 'members', value: [{ value: 'ext-u3' }] }]);

        expect(syncMock).toHaveBeenCalledWith(reconcileCall('u3', []));
    });

    it('displayName replace → syncs the linked mapping name, no membership churn', async () => {
        mockDb.scimGroup.findFirst.mockResolvedValue({ id: 'g1', externalId: 'oid1', displayName: 'Old', memberIds: [] });
        mockDb.scimGroup.update.mockResolvedValue({});

        await scimPatchGroup(ctx, 'g1', [{ op: 'replace', path: 'displayName', value: 'New' }]);

        expect(mockDb.tenantEntraGroupMapping.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({ data: { aadGroupName: 'New' } }),
        );
        expect(syncMock).not.toHaveBeenCalled();
    });
});

describe('scimGroupResource', () => {
    it('emits members from the resolved user ids, never from the pushed JSON', () => {
        const resource = scimGroupResource({ id: 'g1', externalId: 'oid1', displayName: 'Leads', memberIds: ['u1', 'u2'] });
        expect(resource).toEqual({
            schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'],
            id: 'g1',
            externalId: 'oid1',
            displayName: 'Leads',
            members: [{ value: 'u1', type: 'User' }, { value: 'u2', type: 'User' }],
            meta: { resourceType: 'Group' },
        });
    });
});

describe('scimListGroups with no options', () => {
    it('reads the first page of 100 with no filter', async () => {
        mockDb.scimGroup.findMany.mockResolvedValue([]);
        (mockDb.scimGroup as any).count = jest.fn().mockResolvedValue(0);
        const r = await scimListGroups(ctx);
        expect(mockDb.scimGroup.findMany).toHaveBeenCalledWith({
            where: { tenantId: 't1' },
            orderBy: { createdAt: 'asc' },
            skip: 0,
            take: 100,
        });
        expect(r).toEqual({ groups: [], total: 0, startIndex: 1 });
    });

    it('never reads more than 200 a page, whatever count asks', async () => {
        mockDb.scimGroup.findMany.mockResolvedValue([]);
        (mockDb.scimGroup as any).count = jest.fn().mockResolvedValue(0);
        await scimListGroups(ctx, { count: 5000 });
        expect(mockDb.scimGroup.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 200 }));
    });
});

describe('scimCreateGroup member normalisation', () => {
    it('drops members that are not { value: string } and keeps a string display', async () => {
        mockDb.userIdentityLink.findMany.mockResolvedValue([{ userId: 'u1', externalSubject: 'ext-u1' }]);
        mockDb.scimGroup.create.mockResolvedValue({ id: 'g1' });
        mockDb.scimGroup.findMany.mockResolvedValue([{ externalId: 'oid1' }]);

        await scimCreateGroup(ctx, {
            externalId: 'oid1',
            displayName: 'Leads',
            members: [
                null,
                'ext-u1',
                { value: 42 },
                { value: '   ' },
                { value: ' ext-u1 ', display: 'Ann' },
                { value: 'ext-u1', display: 7 },
            ] as any,
        });

        expect(mockDb.userIdentityLink.findMany).toHaveBeenCalledWith({
            where: { tenantId: 't1', externalSubject: { in: ['ext-u1', 'ext-u1'] } },
            select: { userId: true, externalSubject: true },
        });
        expect(mockDb.scimGroup.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                memberIds: ['u1'],
                membersJson: [{ value: 'ext-u1', display: 'Ann' }, { value: 'ext-u1' }],
            }),
        });
    });

    it('creates an empty group without reading identity links when members is not an array', async () => {
        mockDb.scimGroup.create.mockResolvedValue({ id: 'g1' });

        await scimCreateGroup(ctx, { externalId: 'oid1', displayName: 'Leads', members: 'ext-u1' as any });

        expect(mockDb.userIdentityLink.findMany).not.toHaveBeenCalled();
        expect(mockDb.scimGroup.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ memberIds: [], membersJson: [] }),
        });
        expect(syncMock).not.toHaveBeenCalled();
    });

    it('refuses a member no identity link resolves, and writes nothing', async () => {
        mockDb.userIdentityLink.findMany.mockResolvedValue([{ userId: 'u1', externalSubject: 'ext-u1' }]);

        await expect(
            scimCreateGroup(ctx, {
                externalId: 'oid1',
                displayName: 'Leads',
                members: [{ value: 'ext-u1' }, { value: 'user-id-from-a-get' }],
            }),
        ).rejects.toBeInstanceOf(ScimUnresolvableMemberError);
        expect(mockDb.scimGroup.create).not.toHaveBeenCalled();
        expect(syncMock).not.toHaveBeenCalled();
    });
});

describe('scimReplaceGroup', () => {
    it('replaces name and members and reconciles the union of old and new members', async () => {
        mockDb.userIdentityLink.findMany.mockResolvedValue([{ userId: 'u2', externalSubject: 'ext-u2' }]);
        mockDb.scimGroup.findFirst
            .mockResolvedValueOnce({ id: 'g1', externalId: 'oid1', displayName: 'Old', memberIds: ['u1', 'u2'] })
            .mockResolvedValueOnce({ id: 'g1', externalId: 'oid1', displayName: 'New', memberIds: ['u2'] });
        mockDb.scimGroup.update.mockResolvedValue({});
        mockDb.scimGroup.findMany.mockResolvedValue([]);

        const out = await scimReplaceGroup(ctx, 'g1', { displayName: 'New', members: [{ value: 'ext-u2' }] });

        expect(mockDb.scimGroup.update).toHaveBeenCalledWith({
            where: { id: 'g1' },
            data: { displayName: 'New', memberIds: ['u2'], membersJson: [{ value: 'ext-u2' }] },
        });
        expect(syncMock.mock.calls.map((c) => c[0].userId)).toEqual(['u1', 'u2']);
        expect(out).toEqual({ id: 'g1', externalId: 'oid1', displayName: 'New', memberIds: ['u2'] });
    });

    it('leaves the members alone when the body names none', async () => {
        mockDb.scimGroup.findFirst.mockResolvedValue({ id: 'g1', externalId: 'oid1', displayName: 'Old', memberIds: ['u1'] });
        mockDb.scimGroup.update.mockResolvedValue({});
        mockDb.scimGroup.findMany.mockResolvedValue([{ externalId: 'oid1' }]);

        await scimReplaceGroup(ctx, 'g1', { displayName: 'Renamed' });

        expect(mockDb.scimGroup.update).toHaveBeenCalledWith({ where: { id: 'g1' }, data: { displayName: 'Renamed' } });
        expect(syncMock).toHaveBeenCalledWith(reconcileCall('u1', ['oid1']));
    });

    it('leaves the name alone when the body names no displayName', async () => {
        mockDb.scimGroup.findFirst.mockResolvedValue({ id: 'g1', externalId: 'oid1', displayName: 'Old', memberIds: [] });
        mockDb.scimGroup.update.mockResolvedValue({});

        await scimReplaceGroup(ctx, 'g1', { members: [] });

        expect(mockDb.scimGroup.update).toHaveBeenCalledWith({
            where: { id: 'g1' },
            data: { memberIds: [], membersJson: [] },
        });
        expect(syncMock).not.toHaveBeenCalled();
    });

    it('writes and reconciles nothing for a group that does not exist', async () => {
        mockDb.scimGroup.findFirst.mockResolvedValue(null);

        const out = await scimReplaceGroup(ctx, 'missing', { displayName: 'X' });

        expect(out).toBeNull();
        expect(mockDb.scimGroup.update).not.toHaveBeenCalled();
        expect(syncMock).not.toHaveBeenCalled();
    });
});

describe('scimPatchGroup edge cases', () => {
    const group = () => ({ id: 'g1', externalId: 'oid1', displayName: 'Leads', memberIds: ['u1', 'u3'] });

    it('removes a member named by a filter path (the form Entra sends)', async () => {
        mockDb.scimGroup.findFirst.mockResolvedValue(group());
        mockDb.userIdentityLink.findMany.mockResolvedValue([{ userId: 'u3', externalSubject: 'ext-u3' }]);
        mockDb.scimGroup.update.mockResolvedValue({});
        mockDb.scimGroup.findMany.mockResolvedValue([]);

        await scimPatchGroup(ctx, 'g1', [{ op: 'Remove', path: 'members[value eq "ext-u3"]' }]);

        expect(mockDb.scimGroup.update).toHaveBeenCalledWith({
            where: { id: 'g1' },
            data: { memberIds: ['u1'], displayName: 'Leads' },
        });
        expect(syncMock).toHaveBeenCalledWith(reconcileCall('u3', []));
    });

    it('refuses a members filter path on add, before reading the group', async () => {
        await expect(
            scimPatchGroup(ctx, 'g1', [{ op: 'add', path: 'members[value eq "ext-u3"]', value: [] }]),
        ).rejects.toBeInstanceOf(ScimInvalidPatchError);
        expect(mockDb.scimGroup.findFirst).not.toHaveBeenCalled();
    });

    it('refuses a members filter it cannot read', async () => {
        await expect(
            scimPatchGroup(ctx, 'g1', [{ op: 'remove', path: 'members[display eq "Ann"]' }]),
        ).rejects.toBeInstanceOf(ScimInvalidPatchError);
        expect(mockDb.scimGroup.update).not.toHaveBeenCalled();
    });

    it('adds a single member object with no path and does not duplicate an existing one', async () => {
        mockDb.scimGroup.findFirst.mockResolvedValue(group());
        mockDb.userIdentityLink.findMany.mockResolvedValue([{ userId: 'u1', externalSubject: 'ext-u1' }]);
        mockDb.scimGroup.update.mockResolvedValue({});
        mockDb.scimGroup.findMany.mockResolvedValue([{ externalId: 'oid1' }]);

        await scimPatchGroup(ctx, 'g1', [{ op: 'add', value: { value: 'ext-u1' } }]);

        expect(mockDb.scimGroup.update).toHaveBeenCalledWith({
            where: { id: 'g1' },
            data: { memberIds: ['u1', 'u3'], displayName: 'Leads' },
        });
        expect(syncMock).toHaveBeenCalledWith(reconcileCall('u1', ['oid1']));
    });

    it('treats a member value that is neither an array nor a member as no members', async () => {
        mockDb.scimGroup.findFirst.mockResolvedValue(group());
        mockDb.scimGroup.update.mockResolvedValue({});

        await scimPatchGroup(ctx, 'g1', [
            { op: 'add', path: 'members', value: 'ext-u9' },
            { op: 'remove', path: 'members', value: { display: 'no value' } },
        ]);

        expect(mockDb.userIdentityLink.findMany).not.toHaveBeenCalled();
        expect(mockDb.scimGroup.update).toHaveBeenCalledWith({
            where: { id: 'g1' },
            data: { memberIds: ['u1', 'u3'], displayName: 'Leads' },
        });
        expect(syncMock).not.toHaveBeenCalled();
    });

    it('ignores a replace of members and an add of displayName', async () => {
        mockDb.scimGroup.findFirst.mockResolvedValue(group());
        mockDb.scimGroup.update.mockResolvedValue({});

        await scimPatchGroup(ctx, 'g1', [
            { op: 'replace', path: 'members', value: [] },
            { op: 'add', path: 'displayName', value: 'Not applied' },
            { op: 'replace', path: 'externalId', value: 'oid2' },
        ]);

        expect(mockDb.scimGroup.update).toHaveBeenCalledWith({
            where: { id: 'g1' },
            data: { memberIds: ['u1', 'u3'], displayName: 'Leads' },
        });
    });

    it('keeps the name when a displayName replace carries no value', async () => {
        mockDb.scimGroup.findFirst.mockResolvedValue(group());
        mockDb.scimGroup.update.mockResolvedValue({});

        await scimPatchGroup(ctx, 'g1', [{ op: 'replace', path: 'displayName' }]);

        expect(mockDb.tenantEntraGroupMapping.updateMany).toHaveBeenCalledWith({
            where: { tenantId: 't1', aadGroupId: { in: ['oid1', 'OID1'] } },
            data: { aadGroupName: 'Leads' },
        });
    });

    it('writes nothing for a group that does not exist', async () => {
        mockDb.scimGroup.findFirst.mockResolvedValue(null);

        const out = await scimPatchGroup(ctx, 'missing', [{ op: 'replace', path: 'displayName', value: 'X' }]);

        expect(out).toBeNull();
        expect(mockDb.scimGroup.update).not.toHaveBeenCalled();
        expect(mockDb.tenantEntraGroupMapping.updateMany).not.toHaveBeenCalled();
    });
});

describe('scimDeleteGroup', () => {
    it('deletes the group and reconciles its former members', async () => {
        mockDb.scimGroup.findFirst.mockResolvedValue({ id: 'g1', externalId: 'oid1', memberIds: ['u1'] });
        mockDb.scimGroup.deleteMany.mockResolvedValue({ count: 1 });
        mockDb.scimGroup.findMany.mockResolvedValue([]);

        await expect(scimDeleteGroup(ctx, 'g1')).resolves.toEqual({ ok: true });

        expect(mockDb.scimGroup.deleteMany).toHaveBeenCalledWith({ where: { id: 'g1', tenantId: 't1' } });
        expect(syncMock).toHaveBeenCalledWith(reconcileCall('u1', []));
    });

    it('answers not ok, deleting and reconciling nothing, for a group that does not exist', async () => {
        mockDb.scimGroup.findFirst.mockResolvedValue(null);

        await expect(scimDeleteGroup(ctx, 'missing')).resolves.toEqual({ ok: false });

        expect(mockDb.scimGroup.deleteMany).not.toHaveBeenCalled();
        expect(syncMock).not.toHaveBeenCalled();
    });
});
