/**
 * Whose sight of a project the PM module's rule gives (Islestone module 8.4a;
 * `src/app-layer/policies/pm/project-visibility.ts`). The private ones are put in
 * where they are read (`ProjectAccessRepository.accessOf`), whose own reads
 * `tests/integration/pm-private-projects.test.ts` asks of the database.
 */
import { deletedProjectVisibilityWhere, isOpenProject, ofVisibleProjectWhere, openProjects, peopleWhoSee, seesEveryPrivateProject, seesProject, seesProjectOrNone, sightOf, unseenProjects, visibleProjects, whoWouldSee } from '@/app-layer/policies/pm/project-visibility';
import { ProjectAccessRepository, type ProjectAccess } from '@/app-layer/repositories/pm/ProjectAccessRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { tenantSystemUserId } from '@/lib/tenant-system-user';

const queryRaw = jest.fn(async () => [] as Array<{ id: string }>);
const DB = { $queryRaw: queryRaw } as unknown as PrismaTx;
const ALL = { kind: 'ALL' };
const NONE = { kind: 'GRANTED', projectIds: [] };
const OPEN_ONLY = { kind: 'GRANTED', projectIds: ['open'] };

/** Two projects of a workspace, one of them private, `inside` in it. */
const CLOSED: ProjectAccess = { privateIds: ['closed'], peopleIn: new Map([['closed', new Set(['inside'])]]), allIds: ['closed', 'open'] };

const asBuilt = ProjectAccessRepository.accessOf;
const accessOf = jest.spyOn(ProjectAccessRepository, 'accessOf');
beforeEach(() => {
    accessOf.mockReset();
    accessOf.mockResolvedValue(CLOSED);
});
afterAll(() => accessOf.mockRestore());

const sees = (userId: string, role: string | null, extra: Partial<RequestContext> = {}) =>
    visibleProjects({ tenantId: 't1', userId, moduleRoles: role ? { PM: role } : {}, ...extra } as unknown as RequestContext, DB);

describe('what the caller sees', () => {
    it('is every project but the private ones they are not in', async () => {
        for (const role of ['ADMIN', 'MEMBER', 'VIEWER']) {
            expect(await sees('outside', role)).toEqual(OPEN_ONLY);
            expect(await sees('inside', role)).toEqual(ALL);
        }
        expect(accessOf).toHaveBeenLastCalledWith(DB, 't1', ['inside']);
    });

    it('is every project for an Owner, who can help when its people leave (question 36)', async () => {
        expect(await sees('outside', 'OWNER')).toEqual(ALL);
        // Whatever is private changes nothing for them, so nothing is read.
        expect(accessOf).not.toHaveBeenCalled();
    });

    it('is none for a guest and for no role, whoever is in the project, and asks nothing', async () => {
        for (const role of ['GUEST', null, 'SOMETHING_ELSE']) expect(await sees('inside', role)).toEqual(NONE);
        expect(accessOf).not.toHaveBeenCalled();
    });

    it('is everything while nothing is private, after one read, so no list of projects is ever bound', async () => {
        accessOf.mockImplementation(asBuilt);
        queryRaw.mockClear();
        expect(await sees('outside', 'MEMBER')).toEqual(ALL);
        expect(queryRaw).toHaveBeenCalledTimes(1);
        for (const role of ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER']) expect(await sees('outside', role)).toEqual(ALL);
    });
});

describe("what an API key's request sees", () => {
    const key = (projectIds: string[] | null) => ({ apiKeyId: 'k1', apiKeyModuleLimits: { PM: { projectIds } } });

    it('is what its creator sees, narrowed to the projects it names', async () => {
        expect(await sees('inside', 'MEMBER', key(['closed']))).toEqual({ kind: 'GRANTED', projectIds: ['closed'] });
        expect(await sees('outside', 'MEMBER', key(['closed', 'open']))).toEqual(OPEN_ONLY);
        expect(await sees('outside', 'MEMBER', key(['closed']))).toEqual(NONE);
        expect(await sees('outside', 'OWNER', key(['closed']))).toEqual({ kind: 'GRANTED', projectIds: ['closed'] });
    });

    it('is the open projects alone for a key that names none, whoever made it', async () => {
        expect(await sees('inside', 'MEMBER', key(null))).toEqual(OPEN_ONLY);
        expect(await sees('outside', 'OWNER', key(null))).toEqual(OPEN_ONLY);
    });

    it('is none when the limit was never read', async () => {
        expect(await sees('inside', 'OWNER', { apiKeyId: 'k1' })).toEqual(NONE);
        expect(await sees('inside', 'OWNER', { apiKeyId: 'k1', apiKeyModuleLimits: {} })).toEqual(NONE);
    });
});

describe('a context that acts for nobody', () => {
    const system = tenantSystemUserId('t1');

    it("is the workspace's system user in a job, and sees every project without a read", async () => {
        for (const role of ['ADMIN', 'MEMBER']) expect(await sees(system, role, { actorType: 'JOB' })).toEqual(ALL);
        expect(accessOf).not.toHaveBeenCalled();
    });

    it('is not a person a job works for, nor the system user outside a job, nor one with no role', async () => {
        expect(await sees('outside', 'ADMIN', { actorType: 'JOB' })).toEqual(OPEN_ONLY);
        expect(await sees(system, 'ADMIN')).toEqual(OPEN_ONLY);
        expect(await sees(system, null, { actorType: 'JOB' })).toEqual(NONE);
    });
});

describe('what several people see', () => {
    const viewers = [
        { userId: 'owner', role: 'OWNER' },
        { userId: 'inside', role: 'MEMBER' },
        { userId: 'outside', role: 'ADMIN' },
        { userId: 'guest', role: 'GUEST' },
        { userId: 'nobody', role: null },
    ];

    it('is each their own answer, from one read', async () => {
        const sight = await sightOf(DB, 't1', viewers);
        expect(Object.fromEntries(sight)).toEqual({ owner: ALL, inside: ALL, outside: OPEN_ONLY, guest: NONE, nobody: NONE });
        expect(accessOf).toHaveBeenCalledTimes(1);
        expect(await sightOf(DB, 't1', [])).toEqual(new Map());
        expect(accessOf).toHaveBeenCalledTimes(1);
    });

    it('decides who may be named for a project, for several at once, and for what belongs to none', async () => {
        const who = async (of: string | string[] | null) => [...(await peopleWhoSee(DB, 't1', of, viewers))];
        expect(await who('open')).toEqual(['owner', 'inside', 'outside']);
        expect(await who('closed')).toEqual(['owner', 'inside']);
        expect(await who(['open', 'closed'])).toEqual(['owner', 'inside']);
        expect(await who(null)).toEqual(['owner', 'inside', 'outside']);
        expect(await who([])).toEqual(['owner', 'inside', 'outside']);
    });

    it('asks nothing for what belongs to no project, and about the projects named alone for what does', async () => {
        await peopleWhoSee(DB, 't1', null, viewers);
        expect(accessOf).not.toHaveBeenCalled();
        await peopleWhoSee(DB, 't1', ['open', 'closed'], viewers);
        expect(accessOf).toHaveBeenLastCalledWith(DB, 't1', viewers.map((v) => v.userId), ['open', 'closed']);
    });
});

describe('what everybody sees', () => {
    it('is every project but the private ones, whoever is in them', async () => {
        expect(await openProjects(DB, 't1')).toEqual(OPEN_ONLY);
        expect(accessOf).toHaveBeenLastCalledWith(DB, 't1', [], undefined);
        expect(await isOpenProject(DB, 't1', 'open')).toBe(true);
        expect(await isOpenProject(DB, 't1', 'closed')).toBe(false);
        expect(accessOf).toHaveBeenLastCalledWith(DB, 't1', [], ['closed']);
    });

    it('is what belongs to no project, without a read', async () => {
        expect(await isOpenProject(DB, 't1', null)).toBe(true);
        expect(accessOf).not.toHaveBeenCalled();
    });
});

describe('what a setting must not name to somebody', () => {
    const ctx = { tenantId: 't1', userId: 'outside' } as RequestContext;

    it('is the private projects they do not see: an open one they were not granted is no secret', async () => {
        expect(await unseenProjects(ctx, DB, { kind: 'GRANTED', projectIds: ['open'] })).toEqual(new Set(['closed']));
        expect(await unseenProjects(ctx, DB, { kind: 'GRANTED', projectIds: ['closed'] })).toEqual(new Set());
    });

    it('is nothing for whoever sees every project, without a read', async () => {
        expect(await unseenProjects(ctx, DB, { kind: 'ALL' })).toEqual(new Set());
        expect(accessOf).not.toHaveBeenCalled();
    });
});

it('a row of the whole workspace is everybody\'s, and one of a project is seen with its project', () => {
    const open = { kind: 'GRANTED', projectIds: ['open'] } as const;
    expect([null, 'open', 'closed'].map((id) => seesProjectOrNone(open, id))).toEqual([true, true, false]);
    expect(ofVisibleProjectWhere(open)).toEqual({ OR: [{ projectId: null }, { projectId: { in: ['open'] } }] });
    // Nothing is asked while every project is visible, so the plans of those reads stay as they were.
    expect(ofVisibleProjectWhere({ kind: 'ALL' })).toEqual({});
});

it('a deleted project is listed to those who would see it restored, while it can be, and never once it is purged (f5)', () => {
    const since = new Date('2026-12-01T00:00:00Z');
    const kept = { deletedAt: { gte: since }, purgedAt: null };
    expect(deletedProjectVisibilityWhere({ kind: 'ALL' }, since)).toEqual(kept);
    expect(deletedProjectVisibilityWhere({ kind: 'GRANTED', projectIds: ['open'] }, since)).toEqual({ ...kept, id: { in: ['open'] } });
    // Whoever sees no project is shown none, rather than every one.
    expect(deletedProjectVisibilityWhere({ kind: 'GRANTED', projectIds: [] }, since)).toEqual({ ...kept, id: { in: [] } });
});

it('a visibility covers the projects it names, and no visibility covers none', () => {
    expect(seesProject({ kind: 'ALL' }, 'closed')).toBe(true);
    expect(seesProject({ kind: 'GRANTED', projectIds: ['open'] }, 'open')).toBe(true);
    expect(seesProject({ kind: 'GRANTED', projectIds: ['open'] }, 'closed')).toBe(false);
    expect(seesProject(undefined, 'open')).toBe(false);
});

describe('who would see a project as it is about to be (8.4d)', () => {
    const VIEWERS = (['OWNER', 'ADMIN', 'MEMBER', 'VIEWER', 'GUEST', null] as const).map((role) => ({ userId: `the ${role}`, role }));
    const would = (isPrivate: boolean, people: string[]) => [...whoWouldSee({ id: 'p', isPrivate, people }, VIEWERS as never)];

    it('is the rule every read asks: everybody with a role but a guest, or its people and the Owners', () => {
        expect(would(false, [])).toEqual(['the OWNER', 'the ADMIN', 'the MEMBER', 'the VIEWER']);
        expect(would(true, [])).toEqual(['the OWNER']);
        // Somebody in it whose role sees no project sees this one no more than any other.
        expect(would(true, ['the VIEWER', 'the GUEST', 'the null'])).toEqual(['the OWNER', 'the VIEWER']);
        // Whoever is written into an open project changes nothing there.
        expect(would(false, ['the GUEST'])).toEqual(would(false, []));
    });

    it('is sure of a private project for an Owner alone', () => {
        expect(VIEWERS.filter((v) => seesEveryPrivateProject(v.role)).map((v) => v.userId)).toEqual(['the OWNER']);
    });
});
