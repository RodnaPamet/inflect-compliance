/**
 * WHAT THE MODULE'S WRITES TELL THE KNOWLEDGE INDEX (Islestone module 6.5b2), by
 * the module's own use cases on real rows with RLS live:
 *
 *   1. every write of a text marks its source due, that one and no other; a
 *      write of anything else marks nothing;
 *   2. a delete, a restore and a move mark the record and its comments;
 *   3. however much one transaction writes, one statement marks it; one that
 *      rolls back marks nothing; two people wait only over the same text;
 *   4. while the index is closed, what it knows is still marked, and nothing is
 *      added;
 *   5. a move takes the passages along, and a purge leaves none.
 */
import type { PrismaClient } from '@prisma/client';

import { KnowledgeSourceRepository } from '@/app-layer/repositories/pm/KnowledgeSourceRepository';
import { markKnowledge } from '@/app-layer/repositories/pm/knowledge-marks';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { CommentRepository } from '@/app-layer/repositories/pm/WorkItemCollabRepository';
import { MOVE_NOW_MAX_PASSAGES } from '@/app-layer/usecases/module-knowledge';
import { deletePage, movePage, renamePage, restorePage } from '@/app-layer/usecases/pm/page';
import { addPageComment, deletePageComment, editPageComment, resolvePageComment } from '@/app-layer/usecases/pm/page-comment';
import { purgeWorkspacePages } from '@/app-layer/usecases/pm/page-purge';
import { deleteProject, restoreProject } from '@/app-layer/usecases/pm/project';
import { createWorkItem, deleteWorkItem, restoreWorkItem, setWorkItemState, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { bulkDeleteWorkItems, bulkSetWorkItemDueDate } from '@/app-layer/usecases/pm/work-item-bulk';
import { addComment, deleteComment, editComment } from '@/app-layer/usecases/pm/work-item-collab';
import { moveWorkItemToProject, reorderWorkItem } from '@/app-layer/usecases/pm/work-item-moves';
import { purgeWorkspaceWorkItems } from '@/app-layer/usecases/pm/work-item-purge';
import { createWorkItemTemplate } from '@/app-layer/usecases/pm/work-item-template';
import { listWorkflowStates } from '@/app-layer/usecases/pm/workflow-state';
import type { PrismaTx } from '@/lib/db-context';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { deferBeforeCommit } from '@/lib/pm/live/collector';

import { prismaTestClient } from '../helpers/db';
import { DAY, paragraphs, PmKnowledgeWorld } from '../helpers/pm-knowledge-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
const w = new PmKnowledgeWorld(prisma, 'pm-km');
jest.setTimeout(120_000);

const FIVE_WORDS = 'the mail holds an expired link';

describeFn('what the module’s writes tell the knowledge index', () => {
    beforeAll(async () => {
        process.env.PM_KNOWLEDGE = '1';
        await w.open();
    });
    beforeEach(() => {
        process.env.PM_KNOWLEDGE = '1';
        w.embedder.texts = [];
    });
    afterEach(() => jest.restoreAllMocks());
    afterAll(() => w.close());

    const rowsOf = (id: string) => prisma.knowledgeSource.findMany({ where: { OR: [{ workItemId: id }, { pageId: id }] }, orderBy: { commentId: { sort: 'asc', nulls: 'first' } } });

    describe('1. a text written', () => {
        let item = '';
        let page = '';
        let comment = '';
        let pageComment = '';

        beforeAll(async () => {
            item = await w.item('Sign-in fails', { description: 'The mail is late.' });
            comment = (await addComment(w.owner(), item, { body: FIVE_WORDS })).id;
            page = await w.page('Runbook');
            pageComment = (await addPageComment(w.owner(), page, { body: FIVE_WORDS })).id;
        });

        it('a new item, page or comment is a source of its own, due', async () => {
            expect(await rowsOf(item)).toMatchObject([{ commentId: null, dueAt: expect.any(Date) }, { commentId: comment, dueAt: expect.any(Date) }]);
            expect(await rowsOf(page)).toMatchObject([{ commentId: null, dueAt: expect.any(Date) }, { commentId: pageComment, dueAt: expect.any(Date) }]);
        });

        it.each<[string, () => Promise<unknown>, () => string[]]>([
            ['an item’s title', () => w.edit(item, { title: 'Nobody can sign in' }), () => [item]],
            ['an item’s description', () => w.edit(item, { description: 'The mail never comes.' }), () => [item]],
            ['a description emptied', () => w.edit(item, { description: '' }), () => [item]],
            ['a comment edited', () => editComment(w.owner(), item, comment, { body: 'the link is old by an hour' }), () => [comment]],
            ['a page renamed', async () => renamePage(w.owner(), page, 'Sign-in runbook', (await prisma.page.findUniqueOrThrow({ where: { id: page } })).version), () => [page]],
            ['a page’s body stored', () => w.body(page, 'Ask for the address.'), () => [page]],
            ['a page comment edited', () => editPageComment(w.owner(), page, pageComment, { body: 'who owns the second step now' }), () => [pageComment]],
        ])('%s marks it, and nothing else', async (_label, act, marked) => {
            expect(await w.marksOf(act)).toEqual(marked());
        });

        it('a state, a priority, a date, an order and a resolved thread mark nothing', async () => {
            const states = await listWorkflowStates(w.owner(), w.teamId);
            const now = (await prisma.workItem.findUniqueOrThrow({ where: { id: item } })).stateId;
            const other = await w.item('Beside it');
            const marked = await w.marksOf(async () => {
                await setWorkItemState(w.owner(), item, { stateId: states.find((s) => s.id !== now && s.category !== 'DONE' && s.category !== 'CANCELLED')!.id });
                await updateWorkItem(w.owner(), item, { priority: 'HIGH' });
                await bulkSetWorkItemDueDate(w.owner(), { workItemIds: [item, other], dueDate: '2027-05-01' });
                await reorderWorkItem(w.owner(), other, { beforeId: item });
                await resolvePageComment(w.owner(), page, pageComment, true);
            });
            expect(marked).toEqual([]);
        });

        it('a template’s item and its sub-items are each marked', async () => {
            const template = await createWorkItemTemplate(w.owner(), w.one, { name: 'Release', title: 'Release', typeId: w.typeId, subItems: [{ title: 'Notes' }, { title: 'Build' }] });
            let made = '';
            const marked = await w.marksOf(async () => (made = (await createWorkItem(w.owner(), { projectId: w.one, templateId: template.id })).id));
            const subs = await prisma.workItem.findMany({ where: { parentId: made }, select: { id: true } });
            expect(subs).toHaveLength(2);
            expect(marked).toEqual([made, ...subs.map((s) => s.id)].sort());
        });

        it('a comment deleted is marked, an item’s and a page’s with its replies', async () => {
            const gone = (await addComment(w.owner(), item, { body: FIVE_WORDS })).id;
            const root = (await addPageComment(w.owner(), page, { body: FIVE_WORDS })).id;
            const reply = (await addPageComment(w.owner(), page, { body: FIVE_WORDS, parentCommentId: root })).id;
            expect(await w.marksOf(() => deleteComment(w.owner(), item, gone))).toEqual([gone]);
            expect(await w.marksOf(() => deletePageComment(w.owner(), page, root))).toEqual([root, reply].sort());
        });
    });

    describe('2. a record deleted, restored or moved', () => {
        it('an item, its sub-items and every comment on them, both ways', async () => {
            const top = await w.item('Top');
            const sub = await w.item('Sub', { parentId: top });
            const c = (await addComment(w.owner(), sub, { body: FIVE_WORDS })).id;
            expect(await w.marksOf(() => deleteWorkItem(w.owner(), top))).toEqual([top, sub, c].sort());
            expect(await w.marksOf(() => restoreWorkItem(w.owner(), top))).toEqual([top, sub, c].sort());
            expect(await w.marksOf(() => moveWorkItemToProject(w.owner(), top, { projectId: w.two }))).toEqual([top, sub, c].sort());
        });

        it('a page, the pages below it and every comment on them, both ways; a move inside its tree marks nothing', async () => {
            const top = await w.page('Top');
            const sub = await w.page('Sub', w.one, top);
            const c = (await addPageComment(w.owner(), sub, { body: FIVE_WORDS })).id;
            expect(await w.marksOf(() => deletePage(w.owner(), top))).toEqual([top, sub, c].sort());
            expect(await w.marksOf(() => restorePage(w.owner(), top))).toEqual([top, sub, c].sort());
            expect(await w.marksOf(() => movePage(w.owner(), sub, { projectId: w.one, parentId: null }))).toEqual([]);
            expect(await w.marksOf(() => movePage(w.owner(), sub, { projectId: null, parentId: null }))).toEqual([sub, c].sort());
        });

        it('a project deleted or restored writes no row, however many it holds', async () => {
            const projectId = await w.project('PDL');
            await w.item('Kept', { projectId });
            expect(await w.marksOf(() => deleteProject(w.owner(), projectId))).toEqual([]);
            expect(await w.marksOf(() => restoreProject(w.owner(), projectId))).toEqual([]);
        });
    });

    describe('3. one transaction, one statement', () => {
        it('a bulk delete of twenty items with their comments marks them all in one', async () => {
            const ids: string[] = [];
            for (let i = 0; i < 20; i += 1) ids.push(await w.item(`Bulk ${i}`));
            const c = (await addComment(w.owner(), ids[3]!, { body: FIVE_WORDS })).id;
            await w.settleAll();
            const mark = jest.spyOn(KnowledgeSourceRepository, 'markDue');
            await bulkDeleteWorkItems(w.owner(), ids);
            expect(mark).toHaveBeenCalledTimes(1);
            expect(await w.dueIds()).toEqual([...ids, c].sort());
        });

        it('a change that rolls back marks nothing', async () => {
            const id = await w.item('Rolled back');
            const marked = await w.marksOf(() =>
                expect(
                    runInPmContext(w.owner(), async (db) => {
                        await WorkItemRepository.updateVersioned(db, w.owner(), { kind: 'ALL' }, id, undefined, { title: 'Never' });
                        deferBeforeCommit(db, w.tenantId, async () => {
                            throw new Error('after the mark');
                        });
                    }),
                ).rejects.toThrow('after the mark'),
            );
            expect(marked).toEqual([]);
        });

        it('two people who write other texts do not wait for each other, two comments on one item included', async () => {
            const [a, b] = [await w.item('Hers'), await w.item('Theirs')];
            await w.settleAll();
            let marked = () => {};
            const isMarked = new Promise<void>((r) => (marked = r));
            let commit = () => {};
            const mayCommit = new Promise<void>((r) => (commit = r));
            // Marked, and held open: its rows are locked until it commits.
            const first = runInPmContext(w.owner(), async (db) => {
                await WorkItemRepository.updateVersioned(db, w.owner(), { kind: 'ALL' }, a, undefined, { title: 'Hers, edited' });
                await CommentRepository.create(db, w.owner(), a, { body: FIVE_WORDS, bodyJson: '{}' });
                deferBeforeCommit(db, w.tenantId, async () => {
                    marked();
                    await mayCommit;
                });
            });
            await isMarked;
            try {
                await runInPmContext(w.owner(), async (db) => {
                    await db.$executeRaw`SET LOCAL lock_timeout = '500ms'`;
                    await WorkItemRepository.updateVersioned(db, w.owner(), { kind: 'ALL' }, b, undefined, { title: 'Theirs, edited' });
                    await CommentRepository.create(db, w.owner(), a, { body: FIVE_WORDS, bodyJson: '{}' });
                });
            } finally {
                commit();
                await first;
            }
            expect(await w.dueIds()).toHaveLength(4);
        });

        it('a read marks nothing, and neither does a transaction the module did not open', async () => {
            const say = (db: PrismaTx) => markKnowledge(db, w.owner(), { workItemIds: ['x'] });
            await expect(runInPmReadContext(w.owner(), async (db) => say(db))).rejects.toThrow(/a read context writes nothing/);
            expect(() => say({} as PrismaTx)).toThrow(/not opened by runInPmContext/);
            await expect(runInPmContext(w.owner(w.other), async (db) => say(db))).rejects.toThrow(/bound to another workspace/);
        });
    });

    describe('4. while the index is closed', () => {
        it('a text it knows is marked, a new one gets no row', async () => {
            const known = await w.item('Known');
            const c = (await addComment(w.owner(), known, { body: FIVE_WORDS })).id;
            delete process.env.PM_KNOWLEDGE;
            let made = '';
            const marked = await w.marksOf(async () => {
                await w.edit(known, { title: 'Known, edited' });
                await editComment(w.owner(), known, c, { body: 'another five words are here' });
                made = await w.item('New');
                await w.edit(made, { title: 'New, edited' });
                await addComment(w.owner(), known, { body: FIVE_WORDS });
            });
            expect(marked).toEqual([known, c].sort());
            expect(await rowsOf(made)).toEqual([]);
            expect(await w.marksOf(() => deleteWorkItem(w.owner(), known))).toEqual([known, c].sort());
        });
    });

    describe('5. the passages', () => {
        const aged = new Date(Date.now() - 31 * DAY);
        const indexed = async (...ids: string[]) => {
            for (let i = 0; i < 20 && (await w.run({ passages: 10_000 })).outcome !== 'COVERED'; i += 1);
            return w.stored(...ids);
        };
        const at = (id: string, scope: string | null) => ({ id, scope, vectorScope: scope });
        const byId = (...rows: Array<ReturnType<typeof at>>) => rows.sort((a, b) => (a.id < b.id ? -1 : 1));

        it('follow an item, its sub-items and their comments to another project at once, embedding nothing', async () => {
            const top = await w.item('Moves with everything');
            const sub = await w.item('Moves too', { parentId: top });
            const c = (await addComment(w.owner(), sub, { body: FIVE_WORDS })).id;
            expect(await indexed(top, sub, c)).toEqual(byId(at(top, w.one), at(sub, w.one), at(c, w.one)));
            w.embedder.texts = [];
            await moveWorkItemToProject(w.owner(), top, { projectId: w.two });
            expect(await w.stored(top, sub, c)).toEqual(byId(at(top, w.two), at(sub, w.two), at(c, w.two)));
            // The mark of the move brings a run, which finds everything right.
            await w.run();
            expect(w.embedder.texts).toEqual([]);
        });

        it('follow a page to the workspace’s pages; more than a move carries come with the next run', async () => {
            const page = await w.page('Long');
            await w.body(page, ...paragraphs(MOVE_NOW_MAX_PASSAGES + 1, 'long').split('\n\n'));
            const c = (await addPageComment(w.owner(), page, { body: FIVE_WORDS })).id;
            await indexed();
            await movePage(w.owner(), page, { projectId: null, parentId: null });
            expect((await w.stored(page)).map((r) => r.scope)).toEqual([w.one]);
            w.embedder.texts = [];
            expect(await indexed(page, c)).toEqual(byId(at(page, null), at(c, null)));
            expect(w.embedder.texts).toEqual([]);
        });

        it('go with a purged item and page, their comments’ too, though the index is closed and no run came', async () => {
            const item = await w.item('To be purged');
            const ic = (await addComment(w.owner(), item, { body: FIVE_WORDS })).id;
            const page = await w.page('To be purged');
            const pc = (await addPageComment(w.owner(), page, { body: FIVE_WORDS })).id;
            const kept = await w.item('Stays');
            expect(await indexed(item, ic, page, pc, kept)).toHaveLength(5);
            delete process.env.PM_KNOWLEDGE;
            await deleteWorkItem(w.owner(), item);
            await deletePage(w.owner(), page);
            await prisma.workItem.update({ where: { id: item }, data: { deletedAt: aged } });
            await prisma.page.update({ where: { id: page }, data: { deletedAt: aged } });
            expect(await w.stored(item, ic, page, pc)).toHaveLength(4);
            await purgeWorkspaceWorkItems(w.owner());
            await purgeWorkspacePages(w.owner());
            expect(await prisma.workItem.count({ where: { id: item } })).toBe(0);
            expect(await prisma.page.count({ where: { id: page } })).toBe(0);
            expect(await w.stored(item, ic, page, pc, kept)).toEqual([at(kept, w.one)]);
        });

        it('go with a purged project: its items’, its pages’ and those a move left in another scope; a project restored in time keeps them', async () => {
            const [gone, back] = [await w.project('PGO'), await w.project('PBK')];
            const item = await w.item('In it', { projectId: gone });
            const page = await w.page('In it', gone);
            const pc = (await addPageComment(w.owner(), page, { body: FIVE_WORDS })).id;
            const moved = await w.page('Long, moved into it');
            await w.body(moved, ...paragraphs(MOVE_NOW_MAX_PASSAGES + 1, 'far').split('\n\n'));
            const safe = await w.item('In the other', { projectId: back });
            await indexed();
            await movePage(w.owner(), moved, { projectId: gone, parentId: null });
            expect((await w.stored(moved)).map((r) => r.scope)).toEqual([w.one]);

            for (const id of [gone, back]) {
                await deleteProject(w.owner(), id);
                await prisma.project.update({ where: { id }, data: { deletedAt: aged } });
            }
            await restoreProject(w.owner(), back);
            const outcome = await purgeWorkspaceWorkItems(w.owner());
            expect(outcome.projects).toBe(1);
            expect(await prisma.page.count({ where: { id: { in: [page, moved] } } })).toBe(0);
            expect(await w.stored(item, page, pc, moved, safe)).toEqual([at(safe, back)]);
            expect(await prisma.knowledgeSource.count({ where: { tenantId: w.tenantId, OR: [{ workItemId: item }, { pageId: { in: [page, moved] } }] } })).toBe(0);
        });
    });
});
