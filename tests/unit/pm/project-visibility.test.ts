/**
 * Whose sight of a project the PM module's rule gives (Islestone module 8.4a;
 * `src/app-layer/policies/pm/project-visibility.ts`). No project can be private
 * yet, so the private ones here are put in where 8.4b will read them
 * (`ProjectAccessRepository.accessOf`): the rule is asked before its column is.
 */
import { peopleWhoSee, seesProject, sightOf, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { ProjectAccessRepository, type ProjectAccess } from '@/app-layer/repositories/pm/ProjectAccessRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { tenantSystemUserId } from '@/lib/tenant-system-user';

const DB = {} as PrismaTx;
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
    });

    it('is none for a guest and for no role, whoever is in the project, and asks nothing', async () => {
        for (const role of ['GUEST', null, 'SOMETHING_ELSE']) expect(await sees('inside', role)).toEqual(NONE);
        expect(accessOf).not.toHaveBeenCalled();
    });

    it('is everything while nothing is private, so no list of projects is ever bound', async () => {
        accessOf.mockImplementation(asBuilt);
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

    it('asks nothing for what belongs to no project', async () => {
        await peopleWhoSee(DB, 't1', null, viewers);
        expect(accessOf).not.toHaveBeenCalled();
    });
});

it('a visibility covers the projects it names, and no visibility covers none', () => {
    expect(seesProject({ kind: 'ALL' }, 'closed')).toBe(true);
    expect(seesProject({ kind: 'GRANTED', projectIds: ['open'] }, 'open')).toBe(true);
    expect(seesProject({ kind: 'GRANTED', projectIds: ['open'] }, 'closed')).toBe(false);
    expect(seesProject(undefined, 'open')).toBe(false);
});
