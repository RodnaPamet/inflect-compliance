/**
 * THE TWO JOBS THAT KEEP THE KNOWLEDGE INDEX (Islestone module 6.5b2), on records
 * the module's own use cases made, in a real Postgres with RLS live, with a stub
 * in the place of the embedding service.
 *
 *   1. The run: what is due is indexed and settled, newest first, up to its
 *      budget; a second run embeds nothing; a deleted record loses its passages
 *      and a restored one has them again; an edit made meanwhile stays due.
 *   2. A deleted project: found by nobody, its passages kept, and found again at
 *      once when it is restored.
 *   3. What fails is put off and holds nobody back; a dead service stops the run.
 *   4. Closed, or with no service, nothing is read.
 *   5. One run at a time in the deployment (`ioredis-mock`): the others stand in
 *      line and are called one after another.
 *   6. The nightly upkeep: the first fill, what an older revision built, and
 *      passages of no record.
 */
// The stand-in has every command as a method and no `call`, which sends one by its name.
jest.mock('ioredis', () => {
    const Redis = require('ioredis-mock');
    Redis.prototype.call = function call(this: Record<string, (...args: unknown[]) => unknown>, command: string, ...args: unknown[]) {
        return this[command.toLowerCase()]!(...args);
    };
    return Redis;
});

import type { PrismaClient } from '@prisma/client';

import { KnowledgeSourceRepository, KNOWLEDGE_KINDS } from '@/app-layer/repositories/pm/KnowledgeSourceRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { runKnowledgeIndex } from '@/app-layer/usecases/pm/knowledge-index';
import { keepKnowledgeIndex } from '@/app-layer/usecases/pm/knowledge-upkeep';
import { deletePage } from '@/app-layer/usecases/pm/page';
import { addPageComment } from '@/app-layer/usecases/pm/page-comment';
import { deleteProject, restoreProject } from '@/app-layer/usecases/pm/project';
import { deleteWorkItem, restoreWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addComment, deleteComment } from '@/app-layer/usecases/pm/work-item-collab';
import { runInTenantContext } from '@/lib/db-context';
import { moduleKnowledgeSource } from '@/lib/modules/knowledge-sources';
import { runInPmContext } from '@/lib/pm/db-context';
import { KNOWLEDGE_REVISION } from '@/lib/pm/search/knowledge';
import { takeKnowledgeTurn } from '@/lib/pm/search/knowledge-turn';
import { getRedis } from '@/lib/redis';

import { prismaTestClient } from '../helpers/db';
import { paragraphs, PmKnowledgeWorld, REFUSED } from '../helpers/pm-knowledge-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
const w = new PmKnowledgeWorld(prisma, 'pm-kj');
jest.setTimeout(120_000);

const MINUTE = 60_000;
const FIVE_WORDS = 'the mail holds an expired link';
const row = (id: string) => prisma.knowledgeSource.findFirstOrThrow({ where: { OR: [{ commentId: id }, { commentId: null, workItemId: id }, { commentId: null, pageId: id }] } });
const cited = (id: string) => runInTenantContext(w.owner(), (db) => moduleKnowledgeSource('PM', 'WorkItem').cite(db, w.owner(), [id]));

describeFn('the jobs that keep the knowledge index', () => {
    const savedRedis = process.env.REDIS_URL;

    beforeAll(async () => {
        process.env.PM_KNOWLEDGE = '1';
        delete process.env.REDIS_URL;
        await w.open();
    });
    beforeEach(async () => {
        process.env.PM_KNOWLEDGE = '1';
        w.embedder.texts = [];
        w.embedder.answer = () => null;
        await w.settleAll();
    });
    afterEach(() => jest.restoreAllMocks());
    afterAll(async () => {
        if (savedRedis === undefined) delete process.env.REDIS_URL;
        else process.env.REDIS_URL = savedRedis;
        await w.close();
    });

    describe('1. the run', () => {
        it('indexes what is due and settles it; again, nothing is due and nothing embedded', async () => {
            const item = await w.item('Sign-in fails', { description: 'The mail is late.' });
            const short = (await addComment(w.owner(), item, { body: 'Done, thanks' })).id;
            const page = await w.page('Runbook');
            const c = (await addPageComment(w.owner(), page, { body: FIVE_WORDS })).id;

            expect(await w.run({ after: 0 })).toEqual({ outcome: 'COVERED', indexed: 0, putOff: 0, embedded: 0 });
            expect(await w.run()).toEqual({ outcome: 'COVERED', indexed: 4, putOff: 0, embedded: 3 });
            expect((await w.stored(item, short, page, c)).map((r) => r.id)).toEqual([item, page, c].sort());
            expect(await row(item)).toMatchObject({ dueAt: null, revision: KNOWLEDGE_REVISION, failures: 0 });

            w.embedder.texts = [];
            expect(await w.run()).toEqual({ outcome: 'COVERED', indexed: 0, putOff: 0, embedded: 0 });
            await w.edit(item, { title: 'Sign-in fails' });
            expect(await w.run()).toMatchObject({ indexed: 1, embedded: 0 });
            expect(w.embedder.texts).toEqual([]);
        });

        it('takes the newest change first and stops at its budget; the next run goes on', async () => {
            const [old, mid, fresh] = [await w.item('Oldest change'), await w.item('Middle change'), await w.item('Newest change')];
            for (const [i, id] of [old, mid, fresh].entries()) await prisma.knowledgeSource.updateMany({ where: { workItemId: id }, data: { dueAt: new Date(Date.now() - (10 - i) * MINUTE) } });
            expect(await w.run({ passages: 2 })).toEqual({ outcome: 'MORE_DUE', indexed: 2, putOff: 0, embedded: 2 });
            expect(w.embedder.texts).toEqual(['Newest change', 'Middle change']);
            expect(await w.dueIds()).toEqual([old]);
            expect(await w.run({ passages: 2 })).toMatchObject({ outcome: 'COVERED', indexed: 1 });
        });

        it('a deleted item, comment and page lose their passages; a restored item has them again', async () => {
            const item = await w.item('Comes and goes');
            const c = (await addComment(w.owner(), item, { body: FIVE_WORDS })).id;
            const alone = (await addComment(w.owner(), item, { body: `${FIVE_WORDS} too` })).id;
            const page = await w.page('Goes');
            await w.run();
            expect(await w.stored(item, c, alone, page)).toHaveLength(4);
            await deleteComment(w.owner(), item, alone);
            await deletePage(w.owner(), page);
            await w.run();
            expect((await w.stored(item, c, alone, page)).map((r) => r.id)).toEqual([item, c].sort());
            await deleteWorkItem(w.owner(), item);
            await w.run();
            expect(await w.stored(item, c)).toEqual([]);
            await restoreWorkItem(w.owner(), item);
            await w.run();
            expect((await w.stored(item, c, alone)).map((r) => r.id)).toEqual([item, c].sort());
        });

        it('an edit made while the run embeds the old text stays due, and the next run indexes it', async () => {
            const item = await w.item('The old title');
            w.embedder.answer = async (texts) => {
                if (texts.includes('The old title')) await w.edit(item, { title: 'The new title' });
                return null;
            };
            expect(await w.run({ passages: 1 })).toMatchObject({ indexed: 0 });
            expect(await w.dueIds()).toEqual([item]);
            w.embedder.answer = () => null;
            expect(await w.run()).toMatchObject({ outcome: 'COVERED', indexed: 1, embedded: 1 });
            expect(w.embedder.texts.at(-1)).toBe('The new title');
        });

        it('a run that dies resumes where it was: what it settled is not read again', async () => {
            const ids: string[] = [];
            for (let i = 0; i < 3; i += 1) ids.push(await w.item(`Resumed ${i}`));
            const settle = jest.spyOn(KnowledgeSourceRepository, 'settle').mockRejectedValueOnce(new Error('killed'));
            await expect(w.run()).rejects.toThrow('killed');
            settle.mockRestore();
            expect(await w.dueIds()).toEqual([...ids].sort());
            w.embedder.texts = [];
            // The passages it stored stand; only the settling is left.
            expect(await w.run()).toEqual({ outcome: 'COVERED', indexed: 3, putOff: 0, embedded: 0 });
            expect(w.embedder.texts).toEqual([]);
        });
    });

    it('2. a deleted project’s item is found by nobody and keeps its passages, also when a run comes; restored, it is found at once', async () => {
        const projectId = await w.project('PDR');
        const item = await w.item('In a project that comes back', { projectId });
        await w.run();
        expect((await cited(item)).size).toBe(1);
        await w.edit(item, { title: 'Edited just before' });
        await deleteProject(w.owner(), projectId);
        expect((await cited(item)).size).toBe(0);
        expect(await w.run()).toMatchObject({ outcome: 'COVERED', indexed: 1 });
        expect(await w.stored(item)).toHaveLength(1);
        w.embedder.texts = [];
        await restoreProject(w.owner(), projectId);
        expect((await cited(item)).get(item)).toMatchObject({ title: 'Edited just before' });
        await w.run();
        expect(w.embedder.texts).toEqual([]);
    });

    describe('3. what fails', () => {
        it('one text that always fails is put off, for longer each time, and the others are indexed', async () => {
            const [good, bad] = [await w.item('A good one'), await w.item('A bad one')];
            w.embedder.answer = (texts) => (texts.some((t) => t.includes('bad')) ? REFUSED : null);
            const start = Date.now();
            expect(await w.run()).toMatchObject({ outcome: 'COVERED', indexed: 1, putOff: 1 });
            expect(await w.dueIds()).toEqual([bad]);
            const wait = async () => Math.round(((await row(bad)).dueAt!.getTime() - start) / MINUTE);
            expect([(await row(bad)).failures, await wait()]).toEqual([1, 3 + 15]);
            expect(await w.stored(good)).toHaveLength(1);
            // Not due before its time; then it fails again.
            expect(await w.run({ after: 17 * MINUTE })).toMatchObject({ indexed: 0, putOff: 0 });
            expect(await w.run({ after: 20 * MINUTE })).toMatchObject({ indexed: 0, putOff: 1 });
            expect([(await row(bad)).failures, await wait()]).toEqual([2, 20 + 30]);
            // Another text is another chance: due two minutes from the edit, and counted from nothing.
            await w.edit(bad, { title: 'A mended one' });
            expect(await row(bad)).toMatchObject({ failures: 0 });
            expect(await w.run()).toMatchObject({ outcome: 'COVERED', indexed: 1, putOff: 0 });
        });

        it('a service that is down stops the run after three, and the rest wait untouched', async () => {
            const ids: string[] = [];
            for (let i = 0; i < 5; i += 1) ids.push(await w.item(`Waits ${i}`));
            w.embedder.answer = () => REFUSED;
            expect(await w.run()).toEqual({ outcome: 'FAILING', indexed: 0, putOff: 3, embedded: 0 });
            const rows = await prisma.knowledgeSource.findMany({ where: { workItemId: { in: ids } }, select: { failures: true } });
            expect(rows.map((r) => r.failures).sort()).toEqual([0, 0, 1, 1, 1]);
            w.embedder.answer = () => null;
            expect(await w.run()).toMatchObject({ outcome: 'COVERED', indexed: 2 });
            expect(await w.run({ after: 60 * MINUTE })).toMatchObject({ outcome: 'COVERED', indexed: 3 });
        });
    });

    it('4. closed, or with no store, nothing is read, embedded or settled', async () => {
        const item = await w.item('Waits for the switch');
        const list = jest.spyOn(KnowledgeSourceRepository, 'listDue');
        process.env.PM_KNOWLEDGE = '0';
        expect(await w.run()).toMatchObject({ outcome: 'MODULE_KNOWLEDGE_OFF' });
        expect(await keepKnowledgeIndex(w.owner())).toBeNull();
        expect(list).not.toHaveBeenCalled();
        process.env.PM_KNOWLEDGE = '1';
        const later = { clock: () => new Date(Date.now() + 3 * MINUTE), wake: async () => {} };
        expect(await runKnowledgeIndex(w.owner(), { ...later, deps: { vectors: null } })).toMatchObject({ outcome: 'VECTOR_STORE_DISABLED', indexed: 0, putOff: 0 });
        expect(w.embedder.texts).toEqual([]);
        expect(await w.dueIds()).toEqual([item]);
    });

    describe('5. one run at a time', () => {
        const woken: string[] = [];
        const wake = async (tenantId: string) => void woken.push(tenantId);
        const night = () => new Date('2027-03-01T23:30:00.000Z');
        const noon = () => new Date('2027-03-01T12:00:00.000Z');

        beforeEach(async () => {
            process.env.REDIS_URL = 'redis://127.0.0.1:6379';
            await getRedis()!.flushall();
            woken.length = 0;
        });
        afterEach(async () => {
            await getRedis()!.flushall();
            delete process.env.REDIS_URL;
        });

        it('a second workspace stands in line and is called when the first ends; nobody waits, nobody is called', async () => {
            await w.item('Has something due');
            const held = (await takeKnowledgeTurn('first', wake))!;
            expect(await w.run({ wake })).toMatchObject({ outcome: 'IN_LINE', indexed: 0 });
            expect(w.embedder.texts).toEqual([]);
            expect(await takeKnowledgeTurn('third', wake)).toBeNull();
            await held.end(false);
            expect(woken).toEqual([w.tenantId]);
            // The one that was called takes the turn and calls the next.
            expect(await w.run({ wake })).toMatchObject({ outcome: 'COVERED', indexed: 1 });
            expect(woken).toEqual([w.tenantId, 'third']);
            // Called with nothing due: it takes no turn, and nobody is left to call.
            expect(await w.run({ wake })).toMatchObject({ outcome: 'COVERED', indexed: 0 });
            expect(woken).toHaveLength(2);
        });

        it('one called with nothing due calls the next, so the line does not stop at it', async () => {
            const held = (await takeKnowledgeTurn('first', wake))!;
            expect(await takeKnowledgeTurn('third', wake)).toBeNull();
            // While the turn is taken it calls nobody: whoever has it will.
            expect(await w.run({ wake })).toMatchObject({ outcome: 'COVERED' });
            expect(woken).toEqual([]);
            await getRedis()!.del('pm-knowledge-index:turn');
            expect(await w.run({ wake })).toMatchObject({ outcome: 'COVERED' });
            expect(woken).toEqual(['third']);
            await held.end(false);
        });

        it('a run that lost its turn does not end another’s', async () => {
            const lapsed = (await takeKnowledgeTurn('first', wake))!;
            await getRedis()!.del('pm-knowledge-index:turn');
            const second = (await takeKnowledgeTurn('second', wake))!;
            await lapsed.end(false);
            expect(await takeKnowledgeTurn('third', wake)).toBeNull();
            await second.end(false);
            expect(woken).toEqual(['third']);
        });

        it('by night a workspace with more due goes to the end of the line; by day it waits for the next quarter hour', async () => {
            for (let i = 0; i < 3; i += 1) await w.item(`More ${i}`);
            await prisma.knowledgeSource.updateMany({ where: { tenantId: w.tenantId, dueAt: { not: null } }, data: { dueAt: new Date('2027-03-01T10:00:00.000Z') } });
            expect(await w.run({ wake, passages: 1, clock: noon })).toMatchObject({ outcome: 'MORE_DUE', indexed: 1 });
            expect(woken).toEqual([]);
            await getRedis()!.zadd('pm-knowledge-index:line', 1, 'before');
            expect(await w.run({ wake, passages: 1, clock: night })).toMatchObject({ outcome: 'MORE_DUE', indexed: 1 });
            expect(woken).toEqual(['before']);
            expect(await w.run({ wake, passages: 1, clock: night })).toMatchObject({ outcome: 'COVERED', indexed: 1 });
            expect(woken).toEqual(['before']);
        });

        it('a run that throws gives the turn back', async () => {
            await w.item('Throws');
            jest.spyOn(KnowledgeSourceRepository, 'settle').mockRejectedValueOnce(new Error('killed'));
            await expect(w.run({ wake })).rejects.toThrow('killed');
            expect(await getRedis()!.exists('pm-knowledge-index:turn')).toBe(0);
        });
    });

    describe('6. the nightly upkeep', () => {
        it('adds a row for every live text that has none, older than what is written since; a second night adds none', async () => {
            delete process.env.PM_KNOWLEDGE;
            const item = await w.item('Written before', { description: 'Long ago.' });
            const ic = (await addComment(w.owner(), item, { body: FIVE_WORDS })).id;
            const page = await w.page('Written before');
            const free = await w.page('Of the workspace', null);
            const pc = (await addPageComment(w.owner(), page, { body: FIVE_WORDS })).id;
            const deleted = await w.item('Deleted before');
            const itsComment = (await addComment(w.owner(), deleted, { body: FIVE_WORDS })).id;
            await deleteWorkItem(w.owner(), deleted);
            const gone = await w.project('PFG');
            const inGone = [await w.item('In a deleted project', { projectId: gone }), await w.page('In a deleted project', gone)];
            await deleteProject(w.owner(), gone);
            process.env.PM_KNOWLEDGE = '1';
            const fresh = await w.item('Written since');

            const others = (await w.dueIds()).filter((id) => id !== fresh);
            expect(others).toEqual([]);
            expect(await keepKnowledgeIndex(w.owner())).toEqual({ added: 5, outdated: expect.any(Number), orphans: 0 });
            const due = await w.dueIds();
            expect(due).toEqual(expect.arrayContaining([item, ic, page, free, pc, fresh]));
            for (const id of [deleted, itsComment, ...inGone]) expect(due).not.toContain(id);
            const changed = (await prisma.workItem.findUniqueOrThrow({ where: { id: item } })).updatedAt;
            expect((await row(item)).dueAt).toEqual(changed);
            expect((await row(item)).dueAt!.getTime()).toBeLessThan((await row(fresh)).dueAt!.getTime());
            expect(await keepKnowledgeIndex(w.owner())).toMatchObject({ added: 0 });

            await restoreProject(w.owner(), gone);
            expect(await keepKnowledgeIndex(w.owner())).toMatchObject({ added: 2 });
            // And the index run takes it all.
            await w.run({ passages: 10_000 });
            expect(await w.stored(item, ic, page, free, pc, ...inGone)).toHaveLength(7);
        });

        it('walks a workspace page by page and leaves nothing between two pages', async () => {
            delete process.env.PM_KNOWLEDGE;
            const items: string[] = [];
            for (let i = 0; i < 5; i += 1) items.push(await w.item(`On some page ${i}`));
            process.env.PM_KNOWLEDGE = '1';
            const pages: Array<{ missing: string[]; next: string | null }> = [];
            for (let after: string | null = ''; after !== null; after = pages.at(-1)!.next) {
                const from: string = after;
                pages.push(await runInPmContext(w.owner(), (db) => KnowledgeSourceRepository.behind(db, w.owner(), 'item', from, 2)));
            }
            const live = await prisma.workItem.count({ where: { tenantId: w.tenantId, deletedAt: null } });
            expect(pages).toHaveLength(Math.floor(live / 2) + 1);
            expect(pages.flatMap((p) => p.missing)).toEqual(expect.arrayContaining(items));
            expect(await keepKnowledgeIndex(w.owner())).toMatchObject({ added: items.length });
        });

        it('passes over a record somebody is changing, and does not wait for them', async () => {
            delete process.env.PM_KNOWLEDGE;
            const [busy, free] = [await w.item('Busy'), await w.item('Free')];
            process.env.PM_KNOWLEDGE = '1';
            const added = await runInPmContext(w.owner(), async (db) => {
                await WorkItemRepository.lockForWrite(db, w.owner(), [busy]);
                return (await keepKnowledgeIndex(w.owner()))!.added;
            });
            expect(added).toBe(1);
            expect(await prisma.knowledgeSource.count({ where: { workItemId: free } })).toBe(1);
            expect(await keepKnowledgeIndex(w.owner())).toMatchObject({ added: 1 });
        });

        it('makes due what an older revision built, after what is written since, and embeds nothing that comes out the same', async () => {
            const item = await w.item('Built by an older revision');
            await w.run();
            await prisma.knowledgeSource.updateMany({ where: { tenantId: w.tenantId }, data: { revision: KNOWLEDGE_REVISION } });
            await prisma.knowledgeSource.updateMany({ where: { workItemId: item }, data: { revision: 'paragraph@0+0' } });
            const { indexedAt } = await row(item);
            expect(await keepKnowledgeIndex(w.owner())).toMatchObject({ outdated: 1 });
            expect(await row(item)).toMatchObject({ dueAt: indexedAt });
            w.embedder.texts = [];
            expect(await w.run()).toMatchObject({ outcome: 'COVERED', indexed: 1, embedded: 0 });
            expect(await row(item)).toMatchObject({ dueAt: null, revision: KNOWLEDGE_REVISION });
        });

        it('removes the passages of no record, of each kind, and no other’s', async () => {
            const item = await w.item('Left behind');
            const ic = (await addComment(w.owner(), item, { body: FIVE_WORDS })).id;
            const page = await w.page('Left behind');
            const pc = (await addPageComment(w.owner(), page, { body: FIVE_WORDS })).id;
            const kept = await w.item('Has its record');
            await w.run();
            // As a build before this one purged them: the rows went, the passages did not.
            await prisma.workItem.delete({ where: { id: item } });
            await prisma.page.delete({ where: { id: page } });
            expect(await w.stored(item, ic, page, pc, kept)).toHaveLength(5);
            expect(await keepKnowledgeIndex(w.owner())).toMatchObject({ orphans: 4 });
            expect((await w.stored(item, ic, page, pc, kept)).map((r) => r.id)).toEqual([kept]);
        });

        it('one workspace’s night touches nothing of another’s, whatever it is asked', async () => {
            delete process.env.PM_KNOWLEDGE;
            const item = await w.item('Of the first workspace');
            process.env.PM_KNOWLEDGE = '1';
            expect(await keepKnowledgeIndex(w.owner(w.other))).toEqual({ added: 0, outdated: 0, orphans: 0 });
            await runInPmContext(w.owner(w.other), async (db) => {
                for (const kind of KNOWLEDGE_KINDS) expect(await KnowledgeSourceRepository.add(db, w.owner(w.other), kind, [item])).toBe(0);
            });
            expect(await prisma.knowledgeSource.count({ where: { workItemId: item } })).toBe(0);
        });
    });

    it('a long page is indexed whole, past the budget, and the run then stops', async () => {
        const page = await w.page('Long');
        await w.body(page, ...paragraphs(6, 'long').split('\n\n'));
        const other = await w.item('Waits behind it');
        await prisma.knowledgeSource.updateMany({ where: { workItemId: other }, data: { dueAt: new Date(Date.now() - 60 * MINUTE) } });
        expect(await w.run({ passages: 3 })).toMatchObject({ outcome: 'MORE_DUE', indexed: 1, embedded: 6 });
        expect(await w.dueIds()).toEqual([other]);
    });
});
