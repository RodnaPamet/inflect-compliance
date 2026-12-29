/**
 * Who is told that a person's seat of a module was given or taken
 * (`announceSeatChange`, Islestone module 8.1d): the module it is of, once for
 * each workspace that holds it. One workspace's failure keeps no other from
 * hearing of it, and the caller hears of none. Which workspaces those are:
 * `tests/integration/module-seats.test.ts`.
 */
import { announceSeatChange } from '@/lib/modules/access-changes';

const mockChanged = jest.fn<Promise<void>, [string, readonly string[]]>();
jest.mock('@/lib/modules/pm/access-changes', () => ({ pmAccessChangeHook: { accessChanged: (tenantId: string, userIds: readonly string[]) => mockChanged(tenantId, userIds) } }));

beforeEach(() => mockChanged.mockReset().mockResolvedValue());

describe('a seat given or taken', () => {
    it('is told of each workspace, also after one that failed', async () => {
        mockChanged.mockImplementation(async (tenantId) => {
            if (tenantId === 't-1') throw new Error('redis is away');
        });
        await announceSeatChange('PM', 'u-1', async () => ['t-1', 't-2', 't-3']);
        expect(mockChanged.mock.calls).toEqual([['t-1', ['u-1']], ['t-2', ['u-1']], ['t-3', ['u-1']]]);
    });

    it('is told to nobody when the workspaces cannot be read, and the caller goes on', async () => {
        await expect(announceSeatChange('PM', 'u-1', async () => Promise.reject(new Error('database is away')))).resolves.toBeUndefined();
        expect(mockChanged).not.toHaveBeenCalled();
    });
});
