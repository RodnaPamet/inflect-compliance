/**
 * What moves into a private project, or out of one (Islestone module 8.4d; Islestone's
 * roadmap 8.4, same licensor), against a real database, as `app_user`: a work item with
 * all below it, a page with its tree, a request waiting in an intake.
 *
 * Whoever moves it is told first who loses it and who gains it; the same move sent again
 * with that said goes through, and whoever lost it is named on it no more, in the same
 * transaction. Its old address answers them as one that never led anywhere. Beside the
 * moves stand the two ways a record comes back with somebody's name on it: a closed item
 * opened again, and a deleted one restored.
 */
jest.mock('@/app-layer/jobs/queue', () => ({ ...jest.requireActual('@/app-layer/jobs/queue'), enqueue: async () => ({ id: 'job' }) }));

import type { PrismaClient } from '@prisma/client';

import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import type { RequestContext } from '@/app-layer/types';
import { setProjectIntake } from '@/app-layer/usecases/pm/intake-settings';
import { getIntakeRequest, moveIntakeRequest } from '@/app-layer/usecases/pm/intake-request';
import { createPage, deletePage, getPage, movePage, restorePage } from '@/app-layer/usecases/pm/page';
import { createProject } from '@/app-layer/usecases/pm/project';
import { addProjectPeople, makeProjectPrivate, takeOutOfProject } from '@/app-layer/usecases/pm/project-access';
import { createWorkItem, deleteWorkItem, getWorkItem, getWorkItemByKey, restoreWorkItem, setWorkItemState } from '@/app-layer/usecases/pm/work-item';
import { addWatcher } from '@/app-layer/usecases/pm/work-item-collab';
import { askWhoSees } from '@/app-layer/usecases/pm/project-crossing';
import { moveWorkItemToProject } from '@/app-layer/usecases/pm/work-item-moves';
import { runInPmReadContext } from '@/lib/pm/db-context';
import type { MoveChangesSight } from '@/lib/pm/projects/access';
import { encryptField, hashForLookup } from '@/lib/security/encryption';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld, type PmRoleName } from '../helpers/pm-analytics-world';
import { clearProjects } from '../helpers/pm-holdings';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(240_000);

type Refused = { status?: number; message: string; details?: Partial<MoveChangesSight> };
const refused = (p: Promise<unknown>): Promise<Refused | null> => p.then(() => null, (e: Refused) => ({ status: e.status, message: e.message, details: e.details }));

describeFn('what moves into a private project and out of one', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-cross');
    let owner: RequestContext;
    /** One everybody sees, one of Lena and Mia, one of Lena alone, one of the same two as the first private one. */
    let open = '';
    let both = '';
    let lenas = '';
    let twin = '';

    const as = (key: string, role: PmRoleName = 'MEMBER') => w.as(key, role);
    const item = async (projectId: string, over: Record<string, unknown> = {}) => createWorkItem(owner, { projectId, typeId: w.typeId, title: 'Beam', ...over } as never);
    const named = async (id: string) => {
        const row = await prisma.workItem.findUniqueOrThrow({ where: { id }, include: { watchers: { select: { userId: true } } } });
        return { assigneeId: row.assigneeId, waitingOnUserId: row.waitingOnUserId, watchers: row.watchers.map((x) => x.userId).filter((id_) => id_ !== w.users.owner) };
    };
    const mark = async (projectId: string) => (await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).accessCleanupAskedAt;

    beforeAll(async () => {
        await w.open();
        for (const key of ['lena', 'mia']) await w.addMember(key, 'EDITOR', key);
        owner = w.as('owner');
        const make = async (keyPrefix: string, ...people: string[]) => (await createProject(owner, { teamId: w.teamId, name: `The ${keyPrefix}`, keyPrefix, ...(people.length > 0 ? { isPrivate: true, userIds: people.map((p) => w.users[p]!) } : {}) })).id;
        open = await make('OPEN');
        both = await make('BOTH', 'lena', 'mia');
        lenas = await make('LENA', 'lena');
        twin = await make('TWIN', 'lena', 'mia');
        for (const projectId of [open, both, lenas]) await setProjectIntake(owner, projectId, { enabled: true, notifyUserIds: [] } as never);
    });
    afterAll(async () => {
        await clearProjects(w);
        await w.close();
    });

    describe('a work item', () => {
        it('asks first, with who loses it and what is taken off them, and moves nothing until that is said', async () => {
            const top = await item(open, { assigneeId: w.users.mia });
            const below = await item(open, { parentId: top.id, assigneeId: w.users.lena });
            await addWatcher(owner, below.id, w.users.mia!);
            const asked = await refused(moveWorkItemToProject(owner, top.id, { projectId: lenas }));
            expect(asked).toMatchObject({ status: 409, message: 'This move changes who can see it. Confirm it to go on.', details: { reason: 'MOVE_CHANGES_WHO_SEES', gaining: 0, held: { ASSIGNEE: 1, WATCHER: 1 } } });
            // Everybody with a role but Lena, the Owner and the guest, who sees no project here.
            expect(asked!.details!.losing).toEqual({ count: 4, names: expect.arrayContaining(['admin', 'member', 'mia', 'viewer']) });
            expect((await getWorkItem(owner, top.id)).projectId).toBe(open);
            expect((await named(top.id)).assigneeId).toBe(w.users.mia);

            const moved = await moveWorkItemToProject(owner, top.id, { projectId: lenas, confirmWhoSees: true });
            expect(moved.movedCount).toBe(2);
            expect([await named(top.id), await named(below.id)]).toEqual([
                { assigneeId: null, waitingOnUserId: null, watchers: [] },
                { assigneeId: w.users.lena, waitingOnUserId: null, watchers: [] },
            ]);
            expect(await mark(lenas)).not.toBeNull();
        });

        it('leads nowhere by its old key for whoever cannot see where it went, as a key that never was', async () => {
            const it_ = await item(open);
            const old = `OPEN-${it_.number}`;
            await moveWorkItemToProject(owner, it_.id, { projectId: lenas, confirmWhoSees: true });
            expect((await getWorkItemByKey(as('lena'), old)).item.id).toBe(it_.id);
            const never = await refused(getWorkItemByKey(as('mia'), 'OPEN-99999'));
            expect(await refused(getWorkItemByKey(as('mia'), old))).toEqual(never);
            expect(never).toMatchObject({ status: 404 });
            expect(await refused(getWorkItem(as('mia'), it_.id))).toMatchObject({ status: 404 });
        });

        it('says who gains it on the way out, and takes it from nobody', async () => {
            const it_ = await item(both, { assigneeId: w.users.mia });
            expect(await refused(moveWorkItemToProject(as('lena'), it_.id, { projectId: open }))).toMatchObject({ details: { losing: { count: 0, names: [] }, gaining: 3, held: {} } });
            await moveWorkItemToProject(as('lena'), it_.id, { projectId: open, confirmWhoSees: true });
            expect((await named(it_.id)).assigneeId).toBe(w.users.mia);
        });

        it('says both ways between two private projects, and nothing where the same people see both', async () => {
            const it_ = await item(both, { assigneeId: w.users.mia });
            expect(await refused(moveWorkItemToProject(owner, it_.id, { projectId: lenas }))).toMatchObject({ details: { losing: { count: 1, names: ['mia'] }, gaining: 0, held: { ASSIGNEE: 1 } } });
            // Not asked: Lena and Mia see both, and so do the Owners.
            await moveWorkItemToProject(owner, it_.id, { projectId: twin });
            expect((await named(it_.id)).assigneeId).toBe(w.users.mia);
            // Nor between two projects everybody sees.
            const plain = await item(open, { assigneeId: w.users.mia });
            expect(await refused(moveWorkItemToProject(owner, plain.id, { projectId: w.projectId }))).toBeNull();
        });

        it('goes nowhere its mover cannot see, whatever they confirm, in the words of a project that is not there', async () => {
            const it_ = await item(open);
            const nowhere = await refused(moveWorkItemToProject(as('mia'), it_.id, { projectId: 'nowhere', confirmWhoSees: true }));
            expect(await refused(moveWorkItemToProject(as('mia'), it_.id, { projectId: lenas, confirmWhoSees: true }))).toEqual(nowhere);
            expect(nowhere).toMatchObject({ status: 404 });
        });

        it('keeps who did it once it is closed, and lets go of whoever cannot see it when it is opened again', async () => {
            const done = await item(both, { assigneeId: w.users.mia, stateId: w.states.DONE });
            await moveWorkItemToProject(owner, done.id, { projectId: lenas, confirmWhoSees: true });
            expect((await named(done.id)).assigneeId).toBe(w.users.mia);
            await setWorkItemState(owner, done.id, { stateId: w.states.STARTED });
            expect((await named(done.id)).assigneeId).toBeNull();
        });

        it('comes back from Recently deleted without the people who lost the project meanwhile', async () => {
            const lost = await item(both, { assigneeId: w.users.mia });
            const kept = await item(both, { assigneeId: w.users.lena });
            for (const { id } of [lost, kept]) await deleteWorkItem(owner, id);
            await takeOutOfProject(owner, both, w.users.mia!);
            for (const { id } of [lost, kept]) await restoreWorkItem(owner, id);
            expect([(await named(lost.id)).assigneeId, (await named(kept.id)).assigneeId]).toEqual([null, w.users.lena]);
            await addProjectPeople(owner, both, { userIds: [w.users.mia!] });
        });
    });

    describe('a page', () => {
        const page = async (projectId: string | null, parentId?: string) => (await createPage(owner, { projectId, title: 'Rules', ...(parentId ? { parentId } : {}) })).id;
        const watch = (pageId: string, who: string) => prisma.pageWatcher.createMany({ data: [{ tenantId: w.tenantId, pageId, userId: w.users[who]! }], skipDuplicates: true });
        const watchers = async (pageId: string) => (await prisma.pageWatcher.findMany({ where: { pageId, userId: { not: w.users.owner } } })).map((x) => x.userId).sort();

        it('of the workspace, or its whole tree, asks first and lets go of its watchers who lose it', async () => {
            const top = await page(null);
            const below = await page(null, top);
            for (const id of [top, below]) for (const who of ['lena', 'mia']) await watch(id, who);
            const into = { projectId: lenas, parentId: null };
            expect(await refused(movePage(owner, top, into))).toMatchObject({ status: 409, details: { reason: 'MOVE_CHANGES_WHO_SEES', losing: { count: 4 }, gaining: 0, held: { PAGE_WATCHER: 2 } } });
            expect(await refused(getPage(as('mia'), below))).toBeNull();
            await movePage(owner, top, { ...into, confirmWhoSees: true });
            expect([await watchers(top), await watchers(below)]).toEqual([[w.users.lena], [w.users.lena]]);
            expect(await refused(getPage(as('mia'), below))).toMatchObject({ status: 404 });
            // Back to the workspace: everybody gains it, and that is asked as well.
            expect(await refused(movePage(owner, top, { projectId: null, parentId: null }))).toMatchObject({ details: { losing: { count: 0 }, gaining: 4, held: {} } });
            // A move within its own tree is no such move.
            expect(await refused(movePage(owner, below, { projectId: lenas, parentId: null }))).toBeNull();
        });

        it('comes back from Recently deleted without the watchers who lost the project meanwhile', async () => {
            const id = await page(both);
            for (const who of ['lena', 'mia']) await watch(id, who);
            await deletePage(owner, id);
            await takeOutOfProject(owner, both, w.users.mia!);
            await restorePage(owner, id);
            expect(await watchers(id)).toEqual([w.users.lena]);
            await addProjectPeople(owner, both, { userIds: [w.users.mia!] });
        });
    });

    it('a request asks first, names nobody of the workspace who holds it, and is gone for whoever cannot see it', async () => {
        const request = await prisma.intakeRequest.create({
            data: { tenantId: w.tenantId, projectId: open, channel: 'EMAIL', senderCheck: 'VERIFIED', title: 'A leak', requestBody: encryptField('It drips'), requesterDisplayName: encryptField('Somebody'), sourceDedupeHash: hashForLookup(`leak-${w.tenantId}`) },
        });
        const move = (over = {}) => moveIntakeRequest(owner, request.id, { projectId: lenas, ...over }, request.version);
        expect(await refused(move())).toMatchObject({ status: 409, details: { reason: 'MOVE_CHANGES_WHO_SEES', losing: { count: 4 }, gaining: 0, held: {} } });
        await move({ confirmWhoSees: true });
        expect((await getIntakeRequest(as('lena'), request.id)).id).toBe(request.id);
        expect(await refused(getIntakeRequest(as('mia'), request.id))).toMatchObject({ status: 404 });
    });

    it('a move between two open projects is asked nothing, and in a workspace with no guest who is named on it is not even read', async () => {
        const held = jest.fn(async () => []);
        const ask = (from: string | null, to: string | null) => refused(runInPmReadContext(owner, (db) => askWhoSees(db, owner, { from, to }, undefined, held)));
        const other = (await createProject(owner, { teamId: w.teamId, name: 'Other', keyPrefix: 'OTHER' })).id;
        const guests = jest.spyOn(PmMemberRepository, 'guests').mockResolvedValue([]);
        for (const [from, to] of [[open, other], [open, null], [null, open], [both, both]] as const) expect(await ask(from, to)).toBeNull();
        expect(held).not.toHaveBeenCalled();
        guests.mockRestore();
        // The world's guest is in neither project, so nobody gains or loses it; who is named on it may still be one of them (8.4g).
        expect(await ask(open, other)).toBeNull();
        expect(held).toHaveBeenCalledTimes(1);
        held.mockClear();
        expect(await ask(open, both)).toMatchObject({ status: 409 });
        expect(held).toHaveBeenCalledTimes(1);
    });

    it('a project made private counts for the very next move', async () => {
        const fresh = (await createProject(owner, { teamId: w.teamId, name: 'Fresh', keyPrefix: 'FRESH' })).id;
        const it_ = await item(open, { assigneeId: w.users.mia });
        await makeProjectPrivate(owner, fresh, { userIds: [] });
        expect(await refused(moveWorkItemToProject(owner, it_.id, { projectId: fresh }))).toMatchObject({ details: { held: { ASSIGNEE: 1 } } });
    });
});
