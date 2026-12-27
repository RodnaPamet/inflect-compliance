/**
 * The module tenant-purge hooks (Islestone module A31a): what the registry
 * declares, that one failing hook stops neither the others nor the purge, and
 * that the PM hook deletes the bytes before the rows that name them and keeps
 * the row of an object the store refuses. Against a real database and store:
 * `tests/integration/pm-files.test.ts`.
 */
const mockRemoval = { removalPage: jest.fn(), deleteRemovals: jest.fn(), uploadIdsOfWorkspace: jest.fn() };
jest.mock('@/app-layer/repositories/pm/FileRepository', () => ({ FILE_REMOVAL_PAGE: 2, FILE_SWEEP_PAGE: 500, FileRepository: mockRemoval }));
jest.mock('@/lib/db-context', () => ({ ...jest.requireActual('@/lib/db-context'), runInGlobalContext: (run: (db: unknown) => unknown) => run({}) }));
const mockDelete = jest.fn();
jest.mock('@/lib/pm/files/storage', () => ({ configuredFileStore: () => 'LOCAL', deleteFileObject: (_store: string, objectKey: string) => mockDelete(objectKey) }));

import { pmTenantPurgeHook } from '@/app-layer/usecases/pm/file-tenant-purge';
import { runTenantPurgeHooks, TENANT_PURGE_DRAINED, TENANT_PURGE_HOOKS, type TenantPurgeHook } from '@/app-layer/usecases/tenant-purge-hooks';
import { TENANT_PURGE_RETAINED } from '@/app-layer/usecases/tenant-purge';
import { GRANTED_MODULES } from '@/lib/modules/gate';

const key = (id: string) => `tenants/t1/pm-files/2026/12/${id}`;
const row = (n: number) => ({ id: BigInt(n), storageKey: key(`f${n}`), provider: 'LOCAL' });

beforeEach(() => jest.resetAllMocks());

it('names every granted module, and drains only what is not retained as a record', () => {
    expect(Object.keys(TENANT_PURGE_HOOKS).sort()).toEqual([...GRANTED_MODULES].sort());
    expect([...TENANT_PURGE_DRAINED]).toEqual(['pm.StoredFileRemoval']);
    expect([...TENANT_PURGE_DRAINED].filter((t) => TENANT_PURGE_RETAINED.has(t))).toEqual([]);
});

it('a hook that fails is logged and the next still runs', async () => {
    const ran: string[] = [];
    const hooks: TenantPurgeHook[] = [
        { drains: [], afterPurge: async () => Promise.reject(new Error('down')) },
        { drains: [], afterPurge: async (id) => void ran.push(id) },
    ];
    await expect(runTenantPurgeHooks('beforePurge', 't1', hooks)).resolves.toBeUndefined();
    await expect(runTenantPurgeHooks('afterPurge', 't1', hooks)).resolves.toBeUndefined();
    expect(ran).toEqual(['t1']);
});

it('deletes each object, then its row, page after page', async () => {
    mockRemoval.removalPage.mockResolvedValueOnce([row(1), row(2)]).mockResolvedValueOnce([row(3)]);
    await pmTenantPurgeHook.afterPurge('t1');
    expect(mockDelete.mock.calls).toEqual([[key('f1')], [key('f2')], [key('f3')]]);
    expect(mockRemoval.deleteRemovals.mock.calls.map((c) => c.slice(1))).toEqual([['t1', [BigInt(1), BigInt(2)]], ['t1', [BigInt(3)]]]);
});

it("keeps the row of an object the store refuses, and of another workspace's key, and stops there", async () => {
    mockRemoval.removalPage.mockResolvedValue([row(1), { ...row(2), storageKey: 'tenants/t2/pm-files/2026/12/f2' }]);
    mockDelete.mockRejectedValueOnce(new Error('refused'));
    await pmTenantPurgeHook.afterPurge('t1');
    expect(mockDelete.mock.calls).toEqual([[key('f1')]]);
    expect(mockRemoval.deleteRemovals).not.toHaveBeenCalled();
    expect(mockRemoval.removalPage).toHaveBeenCalledTimes(1);
});
