/**
 * Who opens the PM module's change-notice stream, and the re-check's verdicts
 * (Islestone; module map, F2d). The gate (`assertPm`) is stood in for, so the
 * test is about the stream's own rules: a person with a session, the viewer
 * built from the module role's keys, and `access` / `changed` / `ok` from a
 * rebuilt member context, one resolution per person.
 */
const mockAssertPm = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('@/app-layer/usecases/pm/policy', () => ({ assertPm: (...a: unknown[]) => mockAssertPm(...a) }));
jest.mock('@/app-layer/context-system', () => ({ resolveMemberContext: jest.fn() }));
const mockRead = jest.fn(async (_ctx: unknown, fn: (db: unknown) => unknown) => fn({}));
jest.mock('@/lib/pm/db-context', () =>
    strictMock('@/lib/pm/db-context', jest.requireActual('@/lib/pm/db-context'), { runInPmReadContext: (...a: unknown[]) => mockRead(...(a as [unknown, () => unknown])) }),
);
const mockAccess = jest.fn(async (..._a: unknown[]): Promise<ProjectAccess> => ({ privateIds: [], peopleIn: new Map(), allIds: [] }));
const mockGuests = jest.fn(async (..._a: unknown[]): Promise<ReadonlyMap<string, ReadonlySet<string>>> => new Map([['u1', new Set(['p1'])]]));
jest.mock('@/app-layer/repositories/pm/ProjectAccessRepository', () => ({ ProjectAccessRepository: { accessOf: (...a: unknown[]) => mockAccess(...a), guestsIn: (...a: unknown[]) => mockGuests(...a) } }));

import { strictMock } from '../../../helpers/strict-mock';
import { openChangeNoticeStream, recheckChangeNoticeStreams, type StreamHolder } from '@/app-layer/usecases/pm/change-notice-stream';
import type { ProjectAccess } from '@/app-layer/repositories/pm/ProjectAccessRepository';
import type { RequestContext } from '@/app-layer/types';
import { pmGuestPermissions } from '@/lib/modules/pm/contract/guest-routes';
import { pmPermissionsForRole } from '@/lib/modules/pm/contract/roles';
import { pmNoticeKeysOf } from '@/lib/pm/live/notice-filter';

function ctx(role: 'OWNER' | 'MEMBER' | 'VIEWER' | 'GUEST' | null, extra: Partial<RequestContext> = {}): RequestContext {
    return {
        requestId: 'r1',
        userId: 'u1',
        tenantId: 't1',
        heldModules: ['PM'],
        appPermissions: { ...(role ? pmPermissionsForRole(role) : {}) },
        moduleRoles: role ? { PM: role } : {},
        ...extra,
    } as unknown as RequestContext;
}

beforeEach(() => {
    mockAssertPm.mockClear();
    mockRead.mockClear();
    mockAccess.mockClear();
});

describe('opening a stream', () => {
    it("asks the module's gate and pm.view, and holds the viewer's notice keys", async () => {
        const holder = await openChangeNoticeStream(ctx('VIEWER'), 'sess-1');
        expect(mockAssertPm).toHaveBeenCalledWith(expect.anything(), ['pm', 'view'], 'PmChangeNoticeStream');
        expect(holder.viewer).toEqual({ userId: 'u1', keys: pmNoticeKeysOf(pmPermissionsForRole('VIEWER')), visibility: { kind: 'ALL' } });
    });

    it("holds the projects of the person's module role, by the policy every read asks", async () => {
        expect((await openChangeNoticeStream(ctx('GUEST'), 'sess-1')).viewer.visibility).toEqual({ kind: 'GRANTED', projectIds: ['p1'], projectsOnly: true });
        expect((await openChangeNoticeStream(ctx('GUEST', { userId: 'u2' }), 'sess-1')).viewer.visibility).toEqual({ kind: 'GRANTED', projectIds: [], projectsOnly: true });
    });

    it('refuses an API key and an agent before the gate, and a request with no sign-in session', async () => {
        await expect(openChangeNoticeStream(ctx('OWNER', { apiKeyId: 'k1' }), null)).rejects.toMatchObject({ status: 403 });
        await expect(openChangeNoticeStream(ctx('OWNER', { agentId: 'a1' }), 'sess-1')).rejects.toMatchObject({ status: 403 });
        await expect(openChangeNoticeStream(ctx('OWNER'), null)).rejects.toMatchObject({ status: 401 });
        expect(mockAssertPm).not.toHaveBeenCalled();
    });
});

describe('the re-check', () => {
    const holder = (userId: string, role: 'OWNER' | 'MEMBER' | 'VIEWER'): StreamHolder => ({
        viewer: { userId, keys: pmNoticeKeysOf(pmPermissionsForRole(role)), visibility: { kind: 'ALL' } },
    });

    it('resolves each person once, and answers per stream', async () => {
        const resolve = jest.fn(async (_t: string, userId: string): Promise<RequestContext | null> => {
            switch (userId) {
                case 'same':
                    return ctx('MEMBER', { userId });
                case 'gone':
                    return null;
                case 'promoted':
                    // The same view keys as a MEMBER: the notices heard do not change.
                    return ctx('OWNER', { userId });
                case 'narrowed': {
                    // Still reads the module, no longer its work items.
                    const narrowed = ctx('MEMBER', { userId });
                    const perms = narrowed.appPermissions as unknown as Record<string, Record<string, boolean>>;
                    perms.pm_work_items = { ...perms.pm_work_items, view: false };
                    return narrowed;
                }
                case 'no-module':
                    return ctx('MEMBER', { userId, heldModules: [] });
                case 'no-view':
                    return ctx(null, { userId });
                default:
                    throw new Error(userId);
            }
        });
        const holders = [
            holder('same', 'MEMBER'),
            holder('same', 'MEMBER'),
            holder('gone', 'MEMBER'),
            holder('promoted', 'MEMBER'),
            holder('narrowed', 'MEMBER'),
            holder('no-module', 'MEMBER'),
            holder('no-view', 'MEMBER'),
        ];
        await expect(recheckChangeNoticeStreams('t1', holders, resolve)).resolves.toEqual(['ok', 'ok', 'access', 'ok', 'changed', 'access', 'access']);
        expect(resolve).toHaveBeenCalledTimes(6);
        // What all of them see is one read, of those who still read the module alone.
        expect(mockRead).toHaveBeenCalledTimes(1);
        expect(mockAccess.mock.calls.map((c) => c[2])).toEqual([['same', 'promoted', 'narrowed']]);
    });

    it("keeps a guest's stream while they keep their project, though a rebuilt guest holds no key of their own (8.4f)", async () => {
        const opened = await openChangeNoticeStream(ctx('GUEST', { appPermissions: pmGuestPermissions({ needs: 'READ' }) as never }), 'sess-1');
        expect(opened.viewer.keys).toEqual({ work_items: true, projects: true, cycles: false, views: false, pages: true, checklists: true, automations: false });
        const rebuilt = async () => ctx('GUEST');
        await expect(recheckChangeNoticeStreams('t1', [opened], rebuilt)).resolves.toEqual(['ok']);
        mockGuests.mockResolvedValueOnce(new Map());
        await expect(recheckChangeNoticeStreams('t1', [opened], rebuilt)).resolves.toEqual(['changed']);
        // The workspace holds the module no more, or they are no member.
        await expect(recheckChangeNoticeStreams('t1', [opened], async () => ctx('GUEST', { heldModules: [] }))).resolves.toEqual(['access']);
        await expect(recheckChangeNoticeStreams('t1', [opened], async () => null)).resolves.toEqual(['access']);
    });

    it('ends a stream as changed when a project closes to its person, and leaves the others (8.4a)', async () => {
        mockAccess.mockResolvedValueOnce({ privateIds: ['p2'], peopleIn: new Map([['p2', new Set(['inside'])]]), allIds: ['p1', 'p2'] });
        const people = ['inside', 'outside'].map((userId) => holder(userId, 'MEMBER'));
        await expect(recheckChangeNoticeStreams('t1', people, async (_t, userId) => ctx('MEMBER', { userId }))).resolves.toEqual(['ok', 'changed']);
    });

    it('asks nothing for no streams', async () => {
        const resolve = jest.fn();
        await expect(recheckChangeNoticeStreams('t1', [], resolve)).resolves.toEqual([]);
        expect(resolve).not.toHaveBeenCalled();
        expect(mockRead).not.toHaveBeenCalled();
    });
});
