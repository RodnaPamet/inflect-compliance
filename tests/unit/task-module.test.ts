/**
 * The task engine's module primitives (Inflect Business P05.1b, U23): what
 * every module's writer asks before it touches a task. The row policies and
 * the full command flow are exercised against the database in
 * tests/integration/crm-tasks.test.ts; this holds the refusals that come
 * before any query.
 */
jest.mock('@/app-layer/repositories/TaskRepository', () => ({ TaskRepository: { mintKey: jest.fn() } }));
jest.mock('@/app-layer/events/audit', () => ({ logEvent: jest.fn() }));

import { bindModuleTaskWriter, moduleTaskFingerprint, refuseModuleTaskWrite } from '@/app-layer/usecases/task-module';
import { makeRequestContext } from '../helpers/make-context';
import type { PrismaTx } from '@/lib/db-context';

function fakeDb() {
    const executeRawUnsafe = jest.fn(async () => 1);
    return { db: { $executeRawUnsafe: executeRawUnsafe } as unknown as PrismaTx, executeRawUnsafe };
}

describe('the generic paths refuse a module task by name', () => {
    it('lets a batch of legacy tasks through', () => {
        expect(() => refuseModuleTaskWrite([{ sourceModule: null }, {}])).not.toThrow();
        expect(() => refuseModuleTaskWrite([])).not.toThrow();
    });

    it('refuses the whole batch when any task belongs to a module', () => {
        expect(() => refuseModuleTaskWrite([{ sourceModule: null }, { sourceModule: 'CRM' }])).toThrow(
            expect.objectContaining({ status: 409, details: { reason: 'MODULE_TASK_OWN_ROUTES' } }),
        );
    });
});

describe('naming a module as the transaction\'s task writer', () => {
    it('names it for a person in a workspace that holds the module, for this transaction only', async () => {
        const { db, executeRawUnsafe } = fakeDb();
        await bindModuleTaskWriter(db, makeRequestContext('EDITOR', { heldModules: ['CRM'] }), 'CRM');
        expect(executeRawUnsafe).toHaveBeenCalledWith(`SELECT set_config('app.task_writer_module', $1, true)`, 'CRM');
    });

    it('refuses a module the workspace does not hold, before any query', async () => {
        const { db, executeRawUnsafe } = fakeDb();
        await expect(bindModuleTaskWriter(db, makeRequestContext('OWNER', { heldModules: ['CRM'] }), 'ERP')).rejects.toMatchObject({
            status: 404,
            details: { reason: 'MODULE_NOT_GRANTED' },
        });
        await expect(bindModuleTaskWriter(db, makeRequestContext('OWNER', { heldModules: undefined }), 'CRM')).rejects.toMatchObject({
            status: 404,
        });
        expect(executeRawUnsafe).not.toHaveBeenCalled();
    });

    it('refuses a context that names no person', async () => {
        const { db, executeRawUnsafe } = fakeDb();
        await expect(
            bindModuleTaskWriter(db, makeRequestContext('OWNER', { heldModules: ['CRM'], userId: '' }), 'CRM'),
        ).rejects.toMatchObject({ status: 403, details: { reason: 'MODULE_TASK_NEEDS_PERSON' } });
        expect(executeRawUnsafe).not.toHaveBeenCalled();
    });
});

describe('a create command\'s fingerprint', () => {
    it('is the same for the same input and differs when any part, or its place, changes', () => {
        const a = moduleTaskFingerprint(['acc', null, 'Call back', undefined]);
        expect(moduleTaskFingerprint(['acc', null, 'Call back', null])).toBe(a);
        expect(moduleTaskFingerprint(['acc', null, 'Call back!', null])).not.toBe(a);
        expect(moduleTaskFingerprint([null, 'acc', 'Call back', null])).not.toBe(a);
        expect(a).toMatch(/^[0-9a-f]{64}$/);
    });
});
