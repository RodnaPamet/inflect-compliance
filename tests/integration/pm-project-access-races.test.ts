/**
 * Two people at once around a project that becomes private (Islestone module 8.4d;
 * Islestone's roadmap 8.4, same licensor), against a real database: one makes it private
 * while another makes it private too, adds an item, moves one in, is put in or taken out,
 * or leaves the workspace.
 *
 * Each pair is run in the order that hurts: the first is stopped inside its transaction,
 * at the place this suite names, the second is started and seen to wait or to have read
 * the old answer, then the first goes on. Whatever the order, nobody ends up in a project
 * without having been put in by somebody who saw it, and nobody stays named in one they
 * cannot see.
 */
jest.mock('@/app-layer/jobs/queue', () => ({ ...jest.requireActual('@/app-layer/jobs/queue'), enqueue: async () => ({ id: 'job' }) }));

import type { PrismaClient } from '@prisma/client';

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { ProjectAccessRepository } from '@/app-layer/repositories/pm/ProjectAccessRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { createProject } from '@/app-layer/usecases/pm/project';
import { addProjectPeople, makeProjectPrivate, openPrivateProject, takeOutOfProject } from '@/app-layer/usecases/pm/project-access';
import { cleanUpAfterLostSight, SETTLED_AFTER_MS } from '@/app-layer/usecases/pm/project-outsiders';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { moveWorkItemToProject } from '@/app-layer/usecases/pm/work-item-moves';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { PRIVATE_PROJECTS_MAX } from '@/lib/pm/projects/access';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld, type PmRoleName } from '../helpers/pm-analytics-world';
import { clearProjects } from '../helpers/pm-holdings';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(240_000);

const outcome = (p: Promise<unknown>) => p.then(() => 'done', (e: { details?: { reason?: string }; status?: number; message: string }) => `${e.status} ${e.details?.reason ?? e.message}`);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describeFn('two people at once around a private project', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-race');
    let owner: RequestContext;
    let system: RequestContext;
    let n = 0;

    const as = (key: string, role: PmRoleName) => w.as(key, role);
    const project = async (...people: string[]) => {
        n += 1;
        return (await createProject(owner, { teamId: w.teamId, name: `Race ${n}`, keyPrefix: `RACE${n}`, ...(people.length > 0 ? { isPrivate: true, userIds: people.map((p) => w.users[p]!) } : {}) })).id;
    };
    const inIt = async (projectId: string) => (await prisma.projectMember.findMany({ where: { projectId } })).map((m) => Object.keys(w.users).find((k) => w.users[k] === m.userId)!).sort();
    const item = async (projectId: string, assignee: string | null, by: RequestContext = owner) => (await createWorkItem(by, { projectId, typeId: w.typeId, title: 'Beam', assigneeId: assignee && w.users[assignee] } as never)).id;
    const assignee = async (id: string) => (await prisma.workItem.findUniqueOrThrow({ where: { id } })).assigneeId;

    beforeAll(async () => {
        await w.open();
        for (const key of ['lena', 'mia', 'nick', 'olga']) await w.addMember(key, key === 'nick' ? 'ADMIN' : 'EDITOR', key);
        owner = w.as('owner');
        system = await buildTenantSystemJobContext({ tenantId: w.tenantId, tenantSlug: w.tenantId, job: 'pm-race-test', discriminator: 'x' });
    });
    afterAll(async () => {
        await clearProjects(w);
        await w.close();
    });
    afterEach(() => jest.restoreAllMocks());

    /**
     * Stop the first call of a repository function once it has answered, while its
     * transaction goes on holding what it holds, start the second act, and go on after
     * `wait`: long enough for the second to reach what the first holds.
     */
    async function during<T extends object, K extends keyof T & string>(of: T, at: K, first: () => Promise<unknown>, second: () => Promise<unknown>, wait = 400): Promise<[string, string]> {
        const real = (of[at] as unknown as (...args: unknown[]) => Promise<unknown>).bind(of);
        let reached!: () => void;
        let release!: () => void;
        const isThere = new Promise<void>((resolve) => (reached = resolve));
        const mayGoOn = new Promise<void>((resolve) => (release = resolve));
        let calls = 0;
        const stop = jest.spyOn(of as never, at as never).mockImplementation((async (...args: unknown[]) => {
            calls += 1;
            const isFirst = calls === 1;
            const answer = await real(...args);
            if (isFirst) {
                reached();
                await mayGoOn;
            }
            return answer;
        }) as never);
        const one = outcome(first());
        // Never got there: say what the first answered, not a timeout.
        if ((await Promise.race([isThere.then(() => 'there'), one])) !== 'there') return [`never reached ${at}: ${await one}`, ''];
        const two = outcome(second());
        await pause(wait);
        release();
        const answers: [string, string] = [await one, await two];
        stop.mockRestore();
        return answers;
    }

    it('make it private together: the first says who is in it, the second is refused or finds no project', async () => {
        const conflict = await project();
        expect(await during(ProjectAccessRepository, 'hold', () => makeProjectPrivate(as('admin', 'ADMIN'), conflict, { userIds: [w.users.lena!] }), () => makeProjectPrivate(owner, conflict, { userIds: [w.users.mia!] }))).toEqual(['done', '409 PROJECT_PRIVATE_ALREADY']);
        expect(await inIt(conflict)).toEqual(['admin', 'lena']);
        const lost = await project();
        expect(await during(ProjectAccessRepository, 'hold', () => makeProjectPrivate(owner, lost, { userIds: [w.users.lena!] }), () => makeProjectPrivate(as('admin', 'ADMIN'), lost, { userIds: [w.users.mia!] }))).toEqual(['done', '404 Project not found']);
        expect(await inIt(lost)).toEqual(['lena']);
    });

    it('a Member who made it private is asked again once their turn comes: closed anew by an Owner meanwhile, it is no longer theirs to change', async () => {
        const lena = as('lena', 'MEMBER');
        n += 1;
        const { id } = await createProject(lena, { teamId: w.teamId, name: `Race ${n}`, keyPrefix: `RACE${n}`, isPrivate: true, userIds: [] });
        const real = ProjectAccessRepository.hold;
        // Lena has been told they may, and waits for the project's row.
        jest.spyOn(ProjectAccessRepository, 'hold').mockImplementationOnce(async (...args) => {
            await openPrivateProject(owner, id);
            await makeProjectPrivate(owner, id, { userIds: [w.users.lena!] });
            return real(...args);
        });
        expect(await outcome(addProjectPeople(lena, id, { userIds: [w.users.mia!] }))).toMatch(/^403 /);
        expect(await inIt(id)).toEqual(['lena']);
    });

    it('share the last place among the private projects of the workspace', async () => {
        const { tenantId, teamId } = w;
        const [one, two] = [await project(), await project()];
        const have = await prisma.project.count({ where: { tenantId, isPrivate: true } });
        await prisma.$executeRaw`
            INSERT INTO "pm"."Project" ("id", "tenantId", "teamId", "name", "keyPrefix", "isPrivate", "updatedAt")
            SELECT ${tenantId} || '-' || n, ${tenantId}, ${teamId}, 'Full ' || n, 'F' || n, true, now() FROM generate_series(1, ${PRIVATE_PROJECTS_MAX - have - 1}::int) n`;
        try {
            expect(await during(ProjectAccessRepository, 'countPrivateHeld', () => makeProjectPrivate(owner, one, { userIds: [] }), () => makeProjectPrivate(owner, two, { userIds: [] }))).toEqual(['done', '409 PRIVATE_PROJECTS_LIMIT']);
        } finally {
            await prisma.$executeRaw`DELETE FROM "pm"."Project" WHERE "tenantId" = ${tenantId} AND "id" LIKE ${`${tenantId}-%`}`;
        }
    });

    it('one makes it private while another adds an item to it: the item goes in, and names nobody who cannot see it for longer than the job takes', async () => {
        // The item's transaction has read the project open, and commits after the act and after the job's first run.
        const id = await project();
        let made = '';
        const answers = await during(
            WorkItemRepository,
            'create',
            async () => {
                made = await item(id, 'mia', as('mia', 'MEMBER'));
            },
            async () => {
                await makeProjectPrivate(owner, id, { userIds: [w.users.lena!] });
                expect(await cleanUpAfterLostSight(system, { projectId: id })).toMatchObject({ left: 1, items: 0 });
                // Nor is a run a minute later the last: an import's transaction may live for two.
                expect(await cleanUpAfterLostSight(system, { projectId: id }, new Date(Date.now() + 121_000))).toMatchObject({ left: 1, items: 0 });
            },
            1_500,
        );
        expect(answers).toEqual(['done', 'done']);
        expect(await assignee(made)).toBe(w.users.mia);
        expect(await cleanUpAfterLostSight(system, {}, new Date(Date.now() + SETTLED_AFTER_MS))).toMatchObject({ left: 0, items: 1 });
        expect(await assignee(made)).toBeNull();
        // Overtaken before the item names anybody, whoever is named is asked about again, and refused.
        const next = await project();
        expect(await during(ProjectRepository, 'claimNumber', () => item(next, 'mia'), () => makeProjectPrivate(owner, next, { userIds: [] }))).toEqual(['400 NOT_A_MEMBER', 'done']);
        // The other order: whoever comes after the act finds no project.
        expect(await outcome(item(id, null, as('mia', 'MEMBER')))).toMatch(/^404 /);
    });

    it('one makes it private while another moves an item in: the move waits, and is asked, or finds no project', async () => {
        const [from, id] = [await project(), await project()];
        const [asked, shutOut, before] = [await item(from, 'mia'), await item(from, 'mia'), await item(from, 'mia')];
        const move = (by: RequestContext, what: string, to: string) => moveWorkItemToProject(by, what, { projectId: to });
        const close = (to: string) => makeProjectPrivate(owner, to, { userIds: [w.users.lena!] });
        expect(await during(ProjectAccessRepository, 'hold', () => close(id), () => move(as('lena', 'MEMBER'), asked, id))).toEqual(['done', '409 MOVE_CHANGES_WHO_SEES']);
        const second = await project();
        expect(await during(ProjectAccessRepository, 'hold', () => close(second), () => move(as('mia', 'MEMBER'), shutOut, second))).toEqual(['done', '404 Project not found']);
        // The mover first: the act waits, counts the item that arrived, and the job takes its assignee off.
        const third = await project();
        let ends = {};
        expect(await during(ProjectAccessRepository, 'holdForMove', () => move(owner, before, third), async () => (ends = (await close(third)).ends))).toEqual(['done', 'done']);
        expect(ends).toMatchObject({ held: { ASSIGNEE: 1 } });
        await cleanUpAfterLostSight(system, { projectId: third });
        expect(await assignee(before)).toBeNull();
    });

    it('one puts somebody in while another opens it, or takes out whoever puts them in', async () => {
        const id = await project('lena');
        expect(await during(ProjectAccessRepository, 'hold', () => openPrivateProject(owner, id), () => addProjectPeople(owner, id, { userIds: [w.users.mia!] }))).toEqual(['done', '409 PROJECT_NOT_PRIVATE']);
        expect(await inIt(id)).toEqual([]);
        const theirs = await project('admin', 'lena');
        expect(await during(ProjectAccessRepository, 'hold', () => takeOutOfProject(owner, theirs, w.users.admin!), () => addProjectPeople(as('admin', 'ADMIN'), theirs, { userIds: [w.users.mia!] }))).toEqual(['done', '404 Project not found']);
        expect(await inIt(theirs)).toEqual(['lena']);
    });

    it('two take each other out: one is left, not none', async () => {
        const id = await project('admin', 'nick');
        const answers = await during(ProjectAccessRepository, 'hold', () => takeOutOfProject(as('admin', 'ADMIN'), id, w.users.nick!), () => takeOutOfProject(as('nick', 'ADMIN'), id, w.users.admin!));
        expect([answers, await inIt(id)]).toEqual([['done', '404 Project not found'], ['admin']]);
    });

    it('somebody leaves the workspace while they are put in, or while they make it private: they are in no project after', async () => {
        const [closing, id] = [await project(), await project('lena')];
        const membership = async (key: string) => (await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: w.tenantId, userId: w.users[key]! } })).id;
        const [olga, nick] = [await membership('olga'), await membership('nick')];
        // Held by the act, so the removal waits for it and then takes them out.
        expect(await during(ProjectAccessRepository, 'hold', () => addProjectPeople(owner, id, { userIds: [w.users.olga!] }), () => removeTenantMember(owner, { membershipId: olga }))).toEqual(['done', 'done']);
        expect(await inIt(id)).toEqual(['lena']);
        expect(await during(ProjectAccessRepository, 'hold', () => makeProjectPrivate(as('nick', 'ADMIN'), closing, { userIds: [] }), () => removeTenantMember(owner, { membershipId: nick }))).toEqual(['done', 'done']);
        // Nobody is in it now: the Owners see it, and may open it or put somebody in.
        expect(await inIt(closing)).toEqual([]);
        expect(await outcome(addProjectPeople(owner, closing, { userIds: [w.users.lena!] }))).toBe('done');
        // Once they are gone, naming them is refused.
        expect(await outcome(addProjectPeople(owner, closing, { userIds: [w.users.olga!] }))).toBe('400 PROJECT_PEOPLE_NOT_MEMBERS');
    });
});
