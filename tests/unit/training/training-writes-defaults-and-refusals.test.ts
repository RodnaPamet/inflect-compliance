/**
 * Training + background-check writes: who may write (a context with no
 * permission bags is refused), the defaults each write stores when optional
 * input is absent, the refusal of an unknown employee or course, and which
 * background-check statuses are terminal (stamp completedAt) and which are not.
 */
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb)),
}));

import {
    assignTraining,
    completeTrainingAssignment,
    createTrainingCourse,
    listTrainingAssignments,
    recordBackgroundCheck,
} from '@/app-layer/usecases/training';
import type { RequestContext } from '@/app-layer/types';
import { makeRequestContext } from '../../helpers/make-context';

const NOW = new Date('2026-06-01T00:00:00.000Z');
const mockDb = {
    trainingCourse: { create: jest.fn(), findFirst: jest.fn() },
    trainingAssignment: { create: jest.fn(), updateMany: jest.fn(), findMany: jest.fn(), count: jest.fn() },
    backgroundCheck: { create: jest.fn() },
    employee: { findFirst: jest.fn() },
};

/** A context carrying neither permission bag at all. */
function bareContext(): RequestContext {
    const ctx = makeRequestContext('ADMIN');
    return { ...ctx, appPermissions: undefined, permissions: undefined } as unknown as RequestContext;
}

beforeEach(() => {
    jest.clearAllMocks();
    mockDb.employee.findFirst.mockResolvedValue({ id: 'e1' });
    mockDb.trainingCourse.findFirst.mockResolvedValue({ id: 'c1' });
    mockDb.trainingCourse.create.mockImplementation(async (a: { data: unknown }) => a.data);
    mockDb.trainingAssignment.create.mockImplementation(async (a: { data: unknown }) => a.data);
    mockDb.trainingAssignment.updateMany.mockResolvedValue({ count: 0 });
    mockDb.backgroundCheck.create.mockImplementation(async (a: { data: unknown }) => a.data);
});

describe('permission gate', () => {
    it('refuses a write from a context with no permission bags', async () => {
        await expect(createTrainingCourse(bareContext(), { name: 'Sec 101' })).rejects.toThrow(
            'You do not have permission to manage training / background checks.',
        );
        expect(mockDb.trainingCourse.create).not.toHaveBeenCalled();
    });

    it('refuses a context whose app permissions carry no personnel layer', async () => {
        const ctx = makeRequestContext('READER');
        const noLayer = { ...ctx, appPermissions: {} } as unknown as RequestContext;
        await expect(completeTrainingAssignment(noLayer, 'a1', NOW)).rejects.toThrow(/manage training/);
    });

    it('refuses the list read with no app permissions', async () => {
        await expect(listTrainingAssignments(bareContext())).rejects.toThrow(
            'You do not have permission to view training assignments.',
        );
        expect(mockDb.trainingAssignment.findMany).not.toHaveBeenCalled();
    });
});

describe('createTrainingCourse', () => {
    it('stores no provider and a 365-day cadence when neither is given', async () => {
        const row = await createTrainingCourse(makeRequestContext('ADMIN'), { name: 'Sec 101' });
        expect(row).toEqual({ tenantId: 'tenant-1', name: 'Sec 101', provider: null, cadenceDays: 365 });
    });

    it('keeps the provider and cadence it is given', async () => {
        const row = await createTrainingCourse(makeRequestContext('ADMIN'), { name: 'Sec 101', provider: 'KnowBe4', cadenceDays: 90 });
        expect(row).toEqual({ tenantId: 'tenant-1', name: 'Sec 101', provider: 'KnowBe4', cadenceDays: 90 });
    });
});

describe('assignTraining', () => {
    it('refuses an employee the tenant does not hold', async () => {
        mockDb.employee.findFirst.mockResolvedValue(null);
        await expect(assignTraining(makeRequestContext('ADMIN'), { employeeId: 'e9', courseId: 'c1' })).rejects.toThrow(
            'Unknown employee or course.',
        );
        expect(mockDb.trainingAssignment.create).not.toHaveBeenCalled();
    });

    it('refuses a course the tenant does not hold', async () => {
        mockDb.trainingCourse.findFirst.mockResolvedValue(null);
        await expect(assignTraining(makeRequestContext('ADMIN'), { employeeId: 'e1', courseId: 'c9' })).rejects.toThrow(
            'Unknown employee or course.',
        );
    });

    it('stores the due date it is given', async () => {
        const row = await assignTraining(makeRequestContext('ADMIN'), {
            employeeId: 'e1',
            courseId: 'c1',
            dueAt: '2026-07-01T00:00:00.000Z',
        });
        expect(row).toEqual({
            tenantId: 'tenant-1',
            employeeId: 'e1',
            courseId: 'c1',
            dueAt: new Date('2026-07-01T00:00:00.000Z'),
            status: 'ASSIGNED',
        });
    });
});

describe('completeTrainingAssignment', () => {
    it('reports completed:false when no row matched, stamping the current time', async () => {
        const before = Date.now();
        const r = await completeTrainingAssignment(makeRequestContext('ADMIN'), 'missing');
        expect(r).toEqual({ completed: false });
        const data = mockDb.trainingAssignment.updateMany.mock.calls[0][0].data;
        expect(data.status).toBe('COMPLETED');
        expect(data.completedAt.getTime()).toBeGreaterThanOrEqual(before);
    });
});

describe('recordBackgroundCheck', () => {
    it('refuses an employee the tenant does not hold', async () => {
        mockDb.employee.findFirst.mockResolvedValue(null);
        await expect(
            recordBackgroundCheck(makeRequestContext('ADMIN'), { employeeId: 'e9', status: 'PENDING' }, NOW),
        ).rejects.toThrow('Unknown employee.');
        expect(mockDb.backgroundCheck.create).not.toHaveBeenCalled();
    });

    it.each(['CONSIDER', 'FAILED'] as const)('treats %s as terminal and stamps completedAt', async (status) => {
        const row = await recordBackgroundCheck(makeRequestContext('ADMIN'), { employeeId: 'e1', status, provider: 'Checkr' }, NOW);
        expect(row).toMatchObject({ status, provider: 'Checkr', requestedAt: NOW, completedAt: NOW, resultSummary: null });
    });

    it('leaves a PENDING check open, with no result, stamping the current time', async () => {
        const before = Date.now();
        const row = (await recordBackgroundCheck(makeRequestContext('ADMIN'), { employeeId: 'e1', status: 'PENDING' })) as unknown as {
            completedAt: Date | null;
            provider: string | null;
            resultSummary: string | null;
            requestedAt: Date;
        };
        expect(row.completedAt).toBeNull();
        expect(row.provider).toBeNull();
        expect(row.resultSummary).toBeNull();
        expect(row.requestedAt.getTime()).toBeGreaterThanOrEqual(before);
    });
});
