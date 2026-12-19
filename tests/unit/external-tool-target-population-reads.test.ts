/**
 * Unit tests — the target populations' own reads, with the database mocked.
 *
 * The integration suite proves each population's bound against a real
 * database. What it cannot easily reach is the defensive narrowing each read
 * does on what comes back: a link whose account hop is missing, or a worker
 * whose HRIS handle reads null despite the filter, must land on "not in the
 * population", never on a TypeError or an `undefined` member. The same holds
 * for the reviewer's labels: an id with no linked person shows as the raw id,
 * which means it is simply absent from the label map.
 */
import { makeRequestContext } from '../helpers/make-context';

const db = {
    identityAccountLink: { findMany: jest.fn() },
    employee: { findMany: jest.fn() },
};

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, fn: (d: unknown) => unknown) => fn(db)),
}));

import { resolveTargetPopulation, TARGET_POPULATIONS } from '@/app-layer/usecases/external-tool-target-populations';

const ctx = makeRequestContext('ADMIN');

beforeEach(() => {
    jest.clearAllMocks();
});

describe('terminated_employee_entra_account_ids', () => {
    const entry = TARGET_POPULATIONS.terminated_employee_entra_account_ids;

    it('keeps only links whose account hop came back with an id', async () => {
        db.identityAccountLink.findMany.mockResolvedValue([
            { connectedAccount: { externalUserId: 'aad-1' } },
            { connectedAccount: null },
            { connectedAccount: { externalUserId: '' } },
            { connectedAccount: { externalUserId: 'aad-2' } },
        ]);

        await expect(entry.resolve(ctx, 10)).resolves.toEqual(['aad-1', 'aad-2']);
        expect(db.identityAccountLink.findMany.mock.calls[0][0].take).toBe(10);
    });

    it('labels an account by its linked person, and leaves an unlinked one out', async () => {
        db.identityAccountLink.findMany.mockResolvedValue([
            { connectedAccount: { externalUserId: 'aad-1' }, employee: { fullName: 'Ana Petrova', workEmail: 'ana@example.test' } },
            { connectedAccount: { externalUserId: 'aad-2' }, employee: null },
            { connectedAccount: null, employee: { fullName: 'No Account', workEmail: 'none@example.test' } },
        ]);

        const labels = await entry.label!(ctx, ['aad-1', 'aad-2', 'aad-3']);

        expect([...labels.entries()]).toEqual([['aad-1', 'Ana Petrova (ana@example.test)']]);
        const arg = db.identityAccountLink.findMany.mock.calls[0][0];
        expect(arg.where.connectedAccount).toEqual({ externalUserId: { in: ['aad-1', 'aad-2', 'aad-3'] } });
        // Bounded by its input.
        expect(arg.take).toBe(3);
    });

    it('labels nothing, and reads nothing, for no ids', async () => {
        const labels = await entry.label!(ctx, []);
        expect(labels.size).toBe(0);
        expect(db.identityAccountLink.findMany).not.toHaveBeenCalled();
    });
});

describe('onboarding_employee_entra_account_ids', () => {
    it('keeps only links whose account hop came back with an id', async () => {
        db.identityAccountLink.findMany.mockResolvedValue([
            { connectedAccount: { externalUserId: 'aad-new' } },
            { connectedAccount: undefined },
        ]);

        await expect(TARGET_POPULATIONS.onboarding_employee_entra_account_ids.resolve(ctx, 5)).resolves.toEqual(['aad-new']);
    });
});

describe('terminated_employee_hris_record_ids', () => {
    it('drops a worker whose handle reads null', async () => {
        db.employee.findMany.mockResolvedValue([{ hrisRecordId: 'hr-1' }, { hrisRecordId: null }]);

        await expect(TARGET_POPULATIONS.terminated_employee_hris_record_ids.resolve(ctx, 5)).resolves.toEqual(['hr-1']);
    });
});

describe('resolveTargetPopulation', () => {
    it('reports a read that threw something other than an Error as text', async () => {
        db.employee.findMany.mockRejectedValue('connection reset');

        await expect(resolveTargetPopulation(ctx, 'terminated_employee_hris_record_ids')).resolves.toEqual({
            state: 'unresolvable',
            key: 'terminated_employee_hris_record_ids',
            detail: 'connection reset',
        });
    });
});
