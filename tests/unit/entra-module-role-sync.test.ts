/**
 * At a Microsoft sign-in, a role in a module from directory groups (Islestone,
 * part 8.3b): which workspaces are asked, and that nothing here can stop a
 * sign-in. What a workspace decides runs against real rows in
 * `tests/integration/module-role-from-groups.test.ts`.
 */
const findMany = jest.fn();
const decide = jest.fn();
const logged = jest.fn();
jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    default: { tenantMembership: { findMany: (...a: unknown[]) => findMany(...a) } },
}));
jest.mock('@/lib/observability/edge-logger', () => ({
    __esModule: true,
    edgeLogger: { info: jest.fn(), warn: jest.fn(), error: (...a: unknown[]) => logged(...a) },
}));
jest.mock('@/app-layer/usecases/module-roles-from-groups', () => ({
    syncModuleRoleFromGroups: (...a: unknown[]) => decide(...a),
}));

import { syncModuleRolesAtSignIn } from '@/lib/auth/entra-module-role-sync';

const signIn = {
    userId: 'u1',
    aadGroups: ['g-1'],
    aadGroupsComplete: true,
    signInDirectoryId: 'dir-1',
    signInEmail: 'person@example.com',
};

beforeEach(() => jest.clearAllMocks());

describe('syncModuleRolesAtSignIn', () => {
    it('asks each workspace that has something to decide, as a sign-in', async () => {
        findMany.mockResolvedValue([{ tenantId: 't1' }, { tenantId: 't2' }]);
        decide.mockResolvedValue('UNCHANGED');
        await syncModuleRolesAtSignIn(signIn);
        expect(decide.mock.calls.map(([a]) => a)).toEqual(
            ['t1', 't2'].map((tenantId) => ({
                tenantId,
                userId: 'u1',
                aadGroups: ['g-1'],
                source: { kind: 'SIGN_IN', directoryId: 'dir-1', email: 'person@example.com' },
            })),
        );
        expect(logged).not.toHaveBeenCalled();
    });

    it('a list that was not read whole asks nothing, not even which workspaces', async () => {
        await syncModuleRolesAtSignIn({ ...signIn, aadGroupsComplete: false });
        expect(findMany).not.toHaveBeenCalled();
    });

    it('a workspace that fails is reported and the next is still asked', async () => {
        findMany.mockResolvedValue([{ tenantId: 't1' }, { tenantId: 't2' }]);
        decide.mockRejectedValueOnce(new Error('refused')).mockResolvedValueOnce('SET');
        await expect(syncModuleRolesAtSignIn(signIn)).resolves.toBeUndefined();
        expect(decide).toHaveBeenCalledTimes(2);
        expect(logged).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ tenantId: 't1', error: 'refused' }));
    });

    it('a failed read does not stop the sign-in', async () => {
        findMany.mockRejectedValue(new Error('no database'));
        await expect(syncModuleRolesAtSignIn(signIn)).resolves.toBeUndefined();
        expect(logged).toHaveBeenCalledTimes(1);
    });
});
