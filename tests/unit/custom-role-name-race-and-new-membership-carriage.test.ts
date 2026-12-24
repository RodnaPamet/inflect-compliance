/**
 * Custom roles: how the loser of a name race is told (every shape of the
 * partial unique index's P2002 is read as a name clash, anything else is
 * rethrown), the update's name and description handling, and the carriage
 * check for a membership that does not exist yet.
 */
import { getPermissionsForRole } from '@/lib/permissions';

const mockTx = {
    tenantCustomRole: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn(), findMany: jest.fn() },
    tenantMembership: { groupBy: jest.fn() },
};
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockTx)),
}));
const mockLogEvent = jest.fn();
jest.mock('@/app-layer/events/audit', () => ({ logEvent: (...a: unknown[]) => mockLogEvent(...a) }));

import {
    assertCustomRoleCarriageInTx,
    createCustomRole,
    updateCustomRole,
} from '@/app-layer/usecases/custom-roles';
import { ConflictError, ValidationError } from '@/lib/errors/types';
import { makeRequestContext } from '../helpers/make-context';
import type { PrismaTx } from '@/lib/db-context';

const ctx = makeRequestContext('ADMIN');
const EDITOR_PERMISSIONS = getPermissionsForRole('EDITOR');
const createInput = () => ({ name: 'Petar reviewers', baseRole: 'EDITOR' as const, permissionsJson: EDITOR_PERMISSIONS });
const TAKEN = 'A custom role named "Petar reviewers" already exists in this tenant.';

function p2002(meta: unknown): Error {
    return Object.assign(new Error('Unique constraint failed'), { code: 'P2002', meta });
}

beforeEach(() => {
    jest.clearAllMocks();
    for (const group of Object.values(mockTx)) for (const fn of Object.values(group)) fn.mockReset();
    mockTx.tenantCustomRole.findFirst.mockResolvedValue(null);
    mockTx.tenantMembership.groupBy.mockResolvedValue([]);
});

describe('createCustomRole losing a name race', () => {
    it.each([
        ['the driver adapter naming the index', { driverAdapterError: { cause: { constraint: { index: 'TenantCustomRole_tenantId_name_key' } } } }],
        ['the driver adapter naming the columns', { driverAdapterError: { cause: { constraint: { fields: ['tenantId', 'name'] } } } }],
        ['the engine naming the index', { target: 'TenantCustomRole_tenantId_name_key' }],
        ['the engine naming the columns', { target: ['tenantId', 'name'] }],
    ])('reads %s as the name being taken', async (_label, meta) => {
        mockTx.tenantCustomRole.create.mockRejectedValue(p2002(meta));
        const err = await createCustomRole(ctx, createInput()).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ValidationError);
        expect((err as Error).message).toBe(TAKEN);
        expect(mockLogEvent).not.toHaveBeenCalled();
    });

    it.each([
        ['a unique violation on other columns', p2002({ target: ['tenantId', 'slug'] })],
        ['a unique violation with no metadata', p2002(undefined)],
        ['a driver adapter error with no constraint', p2002({ driverAdapterError: {} })],
        ['another database error', Object.assign(new Error('deadlock'), { code: 'P2034' })],
    ])('rethrows %s unchanged', async (_label, failure) => {
        mockTx.tenantCustomRole.create.mockRejectedValue(failure);
        await expect(createCustomRole(ctx, createInput())).rejects.toBe(failure);
    });

    it('rethrows a null rejection unchanged', async () => {
        mockTx.tenantCustomRole.create.mockRejectedValue(null);
        await expect(createCustomRole(ctx, createInput())).rejects.toBeNull();
    });
});

describe('updateCustomRole', () => {
    const existing = {
        id: 'cr-1',
        tenantId: ctx.tenantId,
        name: 'Maria auditors',
        baseRole: 'EDITOR',
        permissionsJson: EDITOR_PERMISSIONS,
        isActive: true,
    };

    beforeEach(() => {
        mockTx.tenantCustomRole.findFirst.mockResolvedValueOnce(existing);
        mockTx.tenantCustomRole.update.mockImplementation(async (args: { data: Record<string, unknown> }) => ({ ...existing, ...args.data }));
    });

    it('refuses a blank name', async () => {
        await expect(updateCustomRole(ctx, 'cr-1', { name: '   ' })).rejects.toThrow(
            'Role name is required and must be 100 characters or fewer.',
        );
        expect(mockTx.tenantCustomRole.update).not.toHaveBeenCalled();
    });

    it('keeps its own name without looking for a duplicate', async () => {
        await updateCustomRole(ctx, 'cr-1', { name: ' Maria auditors ' });
        expect(mockTx.tenantCustomRole.findFirst).toHaveBeenCalledTimes(1);
        expect(mockTx.tenantCustomRole.update.mock.calls[0][0].data).toEqual({ name: 'Maria auditors' });
    });

    it('trims a description and stores a blank or null one as null', async () => {
        await updateCustomRole(ctx, 'cr-1', { description: '  Reviews evidence  ' });
        expect(mockTx.tenantCustomRole.update.mock.calls[0][0].data).toEqual({ description: 'Reviews evidence' });
        expect(mockLogEvent.mock.calls[0][2].detailsJson.changedFields).toEqual(['description']);

        mockTx.tenantCustomRole.findFirst.mockResolvedValueOnce(existing);
        await updateCustomRole(ctx, 'cr-1', { description: '   ' });
        expect(mockTx.tenantCustomRole.update.mock.calls[1][0].data).toEqual({ description: null });

        mockTx.tenantCustomRole.findFirst.mockResolvedValueOnce(existing);
        await updateCustomRole(ctx, 'cr-1', { description: null });
        expect(mockTx.tenantCustomRole.update.mock.calls[2][0].data).toEqual({ description: null });
    });

    it('tells the loser of a rename race that the name is taken', async () => {
        mockTx.tenantCustomRole.findFirst.mockResolvedValueOnce(null);
        mockTx.tenantCustomRole.update.mockRejectedValue(p2002({ target: ['tenantId', 'name'] }));
        const err = await updateCustomRole(ctx, 'cr-1', { name: 'Georgi team' }).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ValidationError);
        expect((err as Error).message).toBe('A custom role named "Georgi team" already exists.');
    });

    it('rethrows any other update failure', async () => {
        const boom = new Error('connection lost');
        mockTx.tenantCustomRole.update.mockRejectedValue(boom);
        await expect(updateCustomRole(ctx, 'cr-1', { description: 'x' })).rejects.toBe(boom);
    });
});

describe('assertCustomRoleCarriageInTx for a membership that does not exist yet', () => {
    const db = mockTx as unknown as PrismaTx;

    it('reads only the new custom role and passes an ordinary one', async () => {
        mockTx.tenantCustomRole.findMany.mockResolvedValue([{ id: 'cr-1', baseRole: 'EDITOR', permissionsJson: EDITOR_PERMISSIONS }]);
        await expect(
            assertCustomRoleCarriageInTx(db, 'tenant-1', { role: 'EDITOR', customRoleId: 'cr-1' }, null, 'invite'),
        ).resolves.toBeUndefined();
        expect(mockTx.tenantCustomRole.findMany.mock.calls[0][0].where).toEqual({ tenantId: 'tenant-1', id: { in: ['cr-1'] } });
    });

    it('refuses a role built on ADMIN for a non-ADMIN invitee', async () => {
        mockTx.tenantCustomRole.findMany.mockResolvedValue([
            { id: 'cr-2', baseRole: 'ADMIN', permissionsJson: getPermissionsForRole('ADMIN') },
        ]);
        const err = await assertCustomRoleCarriageInTx(
            db,
            'tenant-1',
            { role: 'EDITOR', customRoleId: 'cr-2' },
            null,
            'invite',
        ).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ConflictError);
        expect((err as ConflictError).details).toEqual({
            reason: 'CUSTOM_ROLE_ADMIN_BASE_NEEDS_ADMIN_MEMBERSHIP',
            baseRole: 'ADMIN',
        });
    });

    it('judges an id the tenant does not hold as no custom role', async () => {
        mockTx.tenantCustomRole.findMany.mockResolvedValue([]);
        await expect(
            assertCustomRoleCarriageInTx(db, 'tenant-1', { role: 'READER', customRoleId: 'cr-gone' }, null, 'invite'),
        ).resolves.toBeUndefined();
    });
});
