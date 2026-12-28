/**
 * What a guest sent a moment before their access ended (Islestone module 8.4g; round 8 of
 * the reviews), against a real database: their transaction has read that they are in the
 * project and has written, and is held open while another ends their access.
 *
 * Nothing makes either wait for the other, on purpose (`docs/pm/guests.md`, "Another
 * level, and the end"), so the write is committed after the end. This suite holds why that
 * is no harm: it is what they could have sent a second earlier, by its own time too; the
 * project's people read it and they do not; nobody stays named who sees nothing of it; and
 * their next request finds no project.
 *
 * The same around a project that becomes private is `pm-project-access-races.test.ts`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-under-way-'));
// Platform's local store reads its root once, when it is loaded.
process.env.FILE_STORAGE_ROOT = path.join(ROOT, 'store');
process.env.PM_FILE_UPLOAD_STAGING_PATH = path.join(ROOT, 'staging');
jest.mock('@/app-layer/jobs/queue', () => ({ ...jest.requireActual('@/app-layer/jobs/queue'), enqueue: async () => ({ id: 'job' }) }));

import type { PrismaClient } from '@prisma/client';

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { FileRepository } from '@/app-layer/repositories/pm/FileRepository';
import { CommentRepository } from '@/app-layer/repositories/pm/WorkItemCollabRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { listWorkItemAttachments } from '@/app-layer/usecases/pm/attachment';
import { assertOwnUpload, finishUpload, startUpload } from '@/app-layer/usecases/pm/file-upload';
import { saveGuestSettings } from '@/app-layer/usecases/pm/guest-settings';
import { createProject } from '@/app-layer/usecases/pm/project';
import { endGuestAccess } from '@/app-layer/usecases/pm/project-guests';
import { cleanUpAfterLostSight, SETTLED_AFTER_MS } from '@/app-layer/usecases/pm/project-outsiders';
import { createWorkItem, getWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addComment, listComments } from '@/app-layer/usecases/pm/work-item-collab';
import { pmGuestPermissions } from '@/lib/modules/pm/contract/guest-routes';
import { resetScannerHealthForTests } from '@/lib/pm/files/scanner';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { LocalClamd } from '../helpers/pm-files-clamd';
import { clearProjects } from '../helpers/pm-holdings';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(240_000);

const ENV = ['PM_PROJECT_GUESTS', 'PM_FILES', 'CLAMAV_HOST', 'STORAGE_PROVIDER'] as const;
const saved = ENV.map((k) => [k, process.env[k]] as const);

describeFn('what a guest sent a moment before their access ended', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-under-way');
    const clamd = new LocalClamd();
    let owner: RequestContext;
    let system: RequestContext;
    let n = 0;

    beforeAll(async () => {
        Object.assign(process.env, { PM_PROJECT_GUESTS: '1', PM_FILES: '1', STORAGE_PROVIDER: 'local', CLAMAV_HOST: `127.0.0.1:${await clamd.start()}` });
        resetScannerHealthForTests();
        await w.open();
        owner = w.as('owner');
        await saveGuestSettings(owner, { guestsOn: true, levels: ['READ', 'COMMENT', 'CONTRIBUTE'] });
        system = await buildTenantSystemJobContext({ tenantId: w.tenantId, tenantSlug: w.tenantId, job: 'pm-under-way-test', discriminator: 'x' });
    });
    afterAll(async () => {
        await prisma.attachment.deleteMany({ where: { tenantId: w.tenantId } });
        await prisma.fileUpload.deleteMany({ where: { tenantId: w.tenantId } });
        await prisma.storedFile.deleteMany({ where: { tenantId: w.tenantId } });
        await clearProjects(w);
        await w.close();
        await clamd.stop();
        for (const [k, v] of saved) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
        fs.rmSync(ROOT, { recursive: true, force: true });
    });
    afterEach(() => jest.restoreAllMocks());

    /** A project with an item, and a guest who may contribute to it, and to another unless it is their last. */
    async function world(last: boolean) {
        const make = async () => (await createProject(owner, { teamId: w.teamId, name: `Under way ${(n += 1)}`, keyPrefix: `UW${n}` })).id;
        const projects = last ? [await make()] : [await make(), await make()];
        const projectId = projects[0]!;
        const workItemId = (await createWorkItem(owner, { projectId, typeId: w.typeId, title: 'Beam' })).id;
        const key = `guest${n}`;
        const userId = await w.addMember(key, 'PROJECT_GUEST');
        for (const id of projects) await prisma.projectMember.create({ data: { tenantId: w.tenantId, projectId: id, userId, addedById: w.users.owner!, guestLevel: 'CONTRIBUTE' } });
        const base = w.as(key, 'GUEST');
        const guest = { ...base, appPermissions: { ...base.appPermissions, ...pmGuestPermissions({ needs: 'CONTRIBUTE' }) }, projectGuest: { needs: 'CONTRIBUTE' } } as RequestContext;
        return { projectId, workItemId, userId, guest };
    }

    /** Hold the write's transaction open once `of[at]` has written, end the access, and let it go on. Whether the end was committed first. */
    async function endedMeanwhile<T extends object, K extends keyof T & string, R>(of: T, at: K, write: () => Promise<R>, end: () => Promise<unknown>): Promise<{ written: R; endWasFirst: boolean; endedAt: Date }> {
        const real = (of[at] as unknown as (...args: unknown[]) => Promise<unknown>).bind(of);
        let ending: Promise<unknown> | undefined;
        let endWasFirst = false;
        let endedAt = new Date();
        jest.spyOn(of as never, at as never).mockImplementationOnce((async (...args: unknown[]) => {
            const answer = await real(...args);
            ending = end().then(() => {
                endedAt = new Date();
            });
            // Long enough for the end to commit, or to be seen waiting for what this transaction holds.
            endWasFirst = await Promise.race([ending.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1_500))]);
            return answer;
        }) as never);
        const written = await write();
        await ending;
        return { written, endWasFirst, endedAt };
    }

    const readable = (act: Promise<unknown>) => act.then(() => 'read', (err: { status?: number }) => err.status);

    describe.each([
        ['they keep another project', false],
        ['it was their last, so they left the workspace', true],
    ])('%s', (_what, last) => {
        const end = (projectId: string, userId: string) => () => endGuestAccess(owner, projectId, userId);

        it('an item that names them: it stays, and nobody stays named in it', async () => {
            const { projectId, userId, guest } = await world(last);
            const { written, endWasFirst, endedAt } = await endedMeanwhile(WorkItemRepository, 'create', () => createWorkItem(guest, { projectId, typeId: w.typeId, title: 'Sent in time', assigneeId: userId } as never), end(projectId, userId));
            // Leaving the workspace waits for whoever the item names; the end of one place waits for nothing.
            expect(endWasFirst).toBe(!last);
            expect((await prisma.workItem.findUniqueOrThrow({ where: { id: written.id } })).createdAt.getTime()).toBeLessThan(endedAt.getTime());
            expect(await cleanUpAfterLostSight(system, {}, new Date(Date.now() + SETTLED_AFTER_MS))).toMatchObject({ left: 0, items: last ? 0 : 1 });
            expect(await getWorkItem(owner, written.id)).toMatchObject({ title: 'Sent in time', assigneeId: null });
            expect(await prisma.workItemWatcher.count({ where: { tenantId: w.tenantId, userId } })).toBe(0);
            expect(await readable(getWorkItem(guest, written.id))).toBe(404);
        });

        it('a comment: the project’s people read it, and they do not', async () => {
            const { projectId, workItemId, userId, guest } = await world(last);
            const { endWasFirst } = await endedMeanwhile(CommentRepository, 'create', () => addComment(guest, workItemId, { body: 'Sent in time' }), end(projectId, userId));
            expect(endWasFirst).toBe(true);
            expect(JSON.stringify(await listComments(owner, workItemId))).toContain('Sent in time');
            expect(await readable(listComments(guest, workItemId))).toBe(404);
            expect(await readable(addComment(guest, workItemId, { body: 'Too late' }))).toBe(404);
        });

        it('the last byte of a file: it is attached, and one that arrives after the end is not', async () => {
            const { projectId, workItemId, userId, guest } = await world(last);
            const start = async (fileName: string) => (await startUpload(guest, { parent: 'WORK_ITEM', workItemId, fileName, byteCount: BigInt(4) })).id;
            const [inTime, late] = [await start('in-time.txt'), await start('late.txt')];
            const { endWasFirst } = await endedMeanwhile(FileRepository, 'completeUpload', () => finishUpload(guest, inTime), end(projectId, userId));
            expect(endWasFirst).toBe(true);
            expect((await listWorkItemAttachments(owner, workItemId)).attachments.map((a) => a.fileName)).toEqual(['in-time.txt']);
            expect(await readable(listWorkItemAttachments(guest, workItemId))).toBe(404);
            // An upload that is still coming in is asked with each request, and at its end.
            expect([await readable(assertOwnUpload(guest, late)), await readable(finishUpload(guest, late))]).toEqual([404, 404]);
        });
    });
});
