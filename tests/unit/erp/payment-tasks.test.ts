/** The approval of a payment batch as a task in the shared engine (P21.2). */
const mockCreate = jest.fn(); const mockList = jest.fn(); const mockChange = jest.fn(); const mockChanged = jest.fn();
jest.mock('@/app-layer/usecases/task-module', () => ({
    __esModule: true,
    createModuleTaskInTx: (...a: unknown[]) => mockCreate(...a),
    listModuleTasksInTx: (...a: unknown[]) => mockList(...a),
    changeModuleTaskInTx: (...a: unknown[]) => mockChange(...a),
    moduleTasksChanged: (...a: unknown[]) => mockChanged(...a),
    moduleTaskFingerprint: (parts: unknown[]) => parts.join('|'),
}));

import { closeApprovalTasksInTx, openApprovalTaskInTx, paymentTasksChanged } from '@/app-layer/usecases/erp/payment-tasks';
import type { PrismaTx } from '@/lib/db-context';
import { makeRequestContext } from '../../helpers/make-context';

const db = {} as PrismaTx;
const ctx = makeRequestContext('ADMIN');

beforeEach(() => { for (const m of [mockCreate, mockList, mockChange, mockChanged]) m.mockReset(); });

it('asks an approver once per revision, naming the number and nothing else', async () => {
    mockCreate.mockResolvedValue({ task: { id: 't1' } });
    await expect(openApprovalTaskInTx(db, ctx, { id: 'b1', batchNumber: 7, revision: 2 }, 'approver')).resolves.toBe('t1');
    const input = mockCreate.mock.calls[0][3];
    expect(mockCreate.mock.calls[0][2]).toBe('ERP');
    expect(input).toMatchObject({ title: 'Approve payment batch 7', assigneeUserId: 'approver', createKey: 'erp:payment-approval:b1:2', links: [{ entityType: 'PAYMENT_BATCH', entityId: 'b1' }] });
    expect(input.description).toBeUndefined();
});

it('closes every open task as done, and counts only those that moved', async () => {
    mockList.mockResolvedValue([{ id: 't1', version: 1 }, { id: 't2', version: 4 }]);
    mockChange.mockResolvedValueOnce({ id: 't1' }).mockResolvedValueOnce(null);
    await expect(closeApprovalTasksInTx(db, ctx, 'b1', 'CLOSED')).resolves.toBe(1);
    expect(mockList.mock.calls[0][3]).not.toHaveProperty('assigneeUserId');
    expect(mockChange.mock.calls.map((c) => [c[3], c[4], c[5].status, c[5].completedAt instanceof Date])).toEqual([['t1', 1, 'CLOSED', true], ['t2', 4, 'CLOSED', true]]);
});

it('gives up one approver\'s task without calling it done', async () => {
    mockList.mockResolvedValue([{ id: 't1', version: 1 }]);
    mockChange.mockResolvedValue({ id: 't1' });
    await expect(closeApprovalTasksInTx(db, ctx, 'b1', 'CANCELED', 'approver')).resolves.toBe(1);
    expect(mockList.mock.calls[0][3]).toMatchObject({ assigneeUserId: 'approver', about: { entityType: 'PAYMENT_BATCH', entityId: 'b1' } });
    expect(mockChange.mock.calls[0][5]).toEqual({ status: 'CANCELED' });
});

it('refreshes the shared lists only when a task moved', async () => {
    await paymentTasksChanged(ctx, 0);
    expect(mockChanged).not.toHaveBeenCalled();
    await paymentTasksChanged(ctx, 1);
    expect(mockChanged).toHaveBeenCalledTimes(1);
});
