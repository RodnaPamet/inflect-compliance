/**
 * Search over the names of files attached to the PM module's items and pages
 * (Islestone module A32g), against a real database as `app_user`:
 *
 *   - attaching a file writes its name's vector in the same transaction, its words
 *     set apart; removing it, or the comment it came with, removes the vector;
 *   - `searchFiles` answers items and `searchPageFiles` pages, each once by its best
 *     file, with the file's name as the snippet, and tells nothing of a removed file,
 *     a deleted item, page or comment, an archived project's, or another
 *     workspace's; a reader without the key finds none, or is refused;
 *   - evidence of a check result is never indexed, nor found;
 *   - the table is isolated between two workspaces, the functions read the
 *     transaction's workspace whatever the context names, and answer nothing
 *     without a workspace, without the module held or outside the visibility input;
 *   - the rebuild writes missing vectors and keeps their time, removes one that
 *     raced a removal, and changes nothing on a second run;
 *   - with the deployment's files closed nothing is found.
 *
 * Islestone's cases of `tests/integration/search-definer.test.ts` and
 * `files-isolation.test.ts` (sub-phases 4.4b and 4.4c; its owner decisions 245, 250,
 * 452 and 477), same licensor.
 */
import type { PrismaClient } from '@prisma/client';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: async () => ({ id: 'job' }) }));

import type { ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { AttachmentSearchVectorRepository } from '@/app-layer/repositories/pm/AttachmentSearchVectorRepository';
import { onCheckResult, onItem, onPage, type FilePlace } from '@/app-layer/repositories/pm/FileRepository';
import type { RequestContext } from '@/app-layer/types';
import { removeWorkItemAttachment } from '@/app-layer/usecases/pm/attachment';
import { searchFiles, searchPageFiles } from '@/app-layer/usecases/pm/attachment-search';
import { createChecklist } from '@/app-layer/usecases/pm/checklist';
import { recordCheckResult, startChecklistRecord } from '@/app-layer/usecases/pm/checklist-record';
import { attachFileInTx } from '@/app-layer/usecases/pm/file-upload';
import { createPage, deletePage } from '@/app-layer/usecases/pm/page';
import { addPageComment, deletePageComment } from '@/app-layer/usecases/pm/page-comment';
import { setProjectArchived } from '@/app-layer/usecases/pm/project';
import { rebuildSearchIndex } from '@/app-layer/usecases/pm/search-index';
import { createWorkItem, deleteWorkItem, restoreWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addComment, deleteComment } from '@/app-layer/usecases/pm/work-item-collab';
import { runInTenantContext } from '@/lib/db-context';
import { runInPmContext } from '@/lib/pm/db-context';

import { prismaTestClient } from '../helpers/db';
import { checklistContent, makeChecklistWorld, type ChecklistWorld } from '../helpers/pm-checklist-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const ALL: ProjectVisibility = { kind: 'ALL' };
const savedFiles = process.env.PM_FILES;
const vectorOf = async (attachmentId: string) =>
    (await prisma.$queryRaw<Array<{ workItemId: string | null; pageId: string | null; commentId: string | null; lexemes: string; updatedAt: Date }>>`
        SELECT "workItemId", "pageId", "commentId", "lexemes"::text AS "lexemes", "updatedAt" FROM "pm"."AttachmentSearchVector" WHERE "attachmentId" = ${attachmentId}`)[0] ?? null;

describeFn("search over attached files' names", () => {
    let world: ChecklistWorld;
    const owner = () => world.owner();
    const member = () => world.member();
    const item = async (title: string, projectId = world.projectId) => (await createWorkItem(owner(), { projectId, typeId: world.typeId, title } as never)).id;
    const page = async (title: string, projectId: string | null = null) => (await createPage(owner(), { projectId, title })).id;
    /** A file of `fileName` attached as the upload's end attaches it. */
    async function attach(place: FilePlace, fileName: string, commentId: string | null = null, ctx: RequestContext = member()): Promise<string> {
        const parent = commentId !== null ? 'COMMENT' : place.pageId !== null ? 'PAGE' : place.checkResultId !== null ? 'CHECK_RESULT' : 'WORK_ITEM';
        return runInPmContext(ctx, async (db) => {
            const file = await db.storedFile.create({ data: { tenantId: ctx.tenantId, provider: 'LOCAL', fileName, byteCount: BigInt(1), uploadedByUserId: ctx.userId, nextCheckAt: new Date() } });
            return (await attachFileInTx(db, ctx, file, { parent, ...place, commentId, placement: 'LISTED' })).id;
        });
    }
    const found = async (q: string, ctx = member()) => (await searchFiles(ctx, q)).hits.map((h) => h.id).sort();
    const foundPages = async (q: string, ctx = member()) => (await searchPageFiles(ctx, q)).hits.map((h) => h.id).sort();
    const refusal = (p: Promise<unknown>) => p.then(() => null, (e: { status?: number }) => e.status ?? 0);

    beforeAll(async () => {
        process.env.PM_FILES = '1';
        world = await makeChecklistWorld(prisma, 'afs');
    });

    afterAll(async () => {
        if (savedFiles === undefined) delete process.env.PM_FILES;
        else process.env.PM_FILES = savedFiles;
        const both = { in: [world.a, world.b] };
        await prisma.attachment.deleteMany({ where: { tenantId: both } });
        await prisma.storedFile.deleteMany({ where: { tenantId: both } });
        await prisma.storedFileRemoval.deleteMany({ where: { tenantId: both } });
        await world.end();
        await prisma.$disconnect();
    });

    it('writes a name with its words apart, finds the item by any of them, and loses it with the file', async () => {
        const id = await item('Pay the supplier');
        const file = await attach(onItem(id), 'Договор_finalVersion-v2.PDF');
        expect(await vectorOf(file)).toMatchObject({ workItemId: id, pageId: null, commentId: null });
        expect([await found('договори'), await found('version'), await found('final')]).toEqual([[id], [id], [id]]);
        const { hits, meta } = await searchFiles(member(), 'договор');
        expect(hits).toEqual([expect.objectContaining({ type: 'workItem', id, title: 'Pay the supplier', matchedIn: 'attachment', snippet: 'Договор_finalVersion-v2.PDF', href: expect.stringMatching(/\/pm\/work-items\/DEP-\d+$/) })]);
        expect(meta).toMatchObject({ perTypeCounts: { workItem: 1 }, truncated: false, contentMatchesBounded: false });
        await removeWorkItemAttachment(member(), id, file);
        expect([await vectorOf(file), await found('договор')]).toEqual([null, []]);
    });

    it("finds an item once by its best file, by a comment's too, and neither once the comment is deleted", async () => {
        const id = await item('Harbour works');
        const other = await item('Quay works');
        await attach(onItem(id), 'tide table.xlsx');
        await attach(onItem(id), 'tide.xlsx');
        const comment = await addComment(member(), other, { body: 'See the table' } as never);
        const said = await attach(onItem(other), 'tide readings.csv', comment.id);
        expect((await searchFiles(member(), 'tide')).hits.map((h) => h.id).sort()).toEqual([id, other].sort());
        expect(await vectorOf(said)).toMatchObject({ workItemId: other, commentId: comment.id });
        await deleteComment(member(), other, comment.id);
        expect([await vectorOf(said), await found('tide')]).toEqual([null, [id]]);
    });

    it('tells nothing of a deleted item, an archived project or files the deployment closed, and finds a restored one', async () => {
        const gone = await item('Deleted one');
        await attach(onItem(gone), 'lighthouse plan.pdf');
        const archived = await item('Archived one', world.otherProjectId);
        await attach(onItem(archived), 'lighthouse survey.pdf');
        expect(await found('lighthouse')).toEqual([gone, archived].sort());
        await deleteWorkItem(owner(), gone);
        await setProjectArchived(owner(), world.otherProjectId, true);
        expect(await found('lighthouse')).toEqual([]);
        await restoreWorkItem(owner(), gone);
        await setProjectArchived(owner(), world.otherProjectId, false);
        expect(await found('lighthouse')).toEqual([gone, archived].sort());
        process.env.PM_FILES = '0';
        const closed = [await found('lighthouse'), await foundPages('lighthouse')];
        process.env.PM_FILES = '1';
        expect(closed).toEqual([[], []]);
    });

    it("finds pages by their own files and their comments', in the trees their reader sees", async () => {
        const workspace = await page('Runbook');
        const project = await page('Berth notes', world.projectId);
        await attach(onPage(workspace), 'pilotage chart.png');
        const comment = await addPageComment(member(), project, { body: 'The chart' });
        const said = await attach(onPage(project), 'pilotage_list.pdf', comment.id);
        const { hits } = await searchPageFiles(member(), 'pilotage');
        expect(hits.map((h) => [h.type, h.id, h.matchedIn, h.subtitle]).sort()).toEqual([['page', workspace, 'attachment', null], ['page', project, 'attachment', null]].sort());
        // Items' search finds no page, and pages' no item.
        expect(await found('pilotage')).toEqual([]);
        await deletePageComment(member(), project, comment.id);
        expect([await vectorOf(said), await foundPages('pilotage')]).toEqual([null, [workspace]]);
        await deletePage(owner(), workspace);
        expect(await foundPages('pilotage')).toEqual([]);
    });

    it('never indexes the evidence of a check result', async () => {
        const { checklist } = await createChecklist(member(), world.projectId, checklistContent('Doors'));
        const inside = checklist.current.sections.find((s) => s.signOffRequired)!;
        const record = await startChecklistRecord(member(), { checklistId: checklist.id, projectId: world.projectId, signers: { [inside.sectionKey]: world.users.mia! } });
        const { result } = await recordCheckResult(member(), record.id, record.sections[0]!.checks[0]!.id, { value: 'PASSED' });
        const evidence = await attach(onCheckResult(result.id), 'padlock photo.jpg');
        expect([await vectorOf(evidence), await found('padlock'), await foundPages('padlock')]).toEqual([null, [], []]);
        await rebuildSearchIndex(owner(), { force: true });
        expect(await vectorOf(evidence)).toBeNull();
    });

    it('is a reader\'s own: one without the key finds none or is refused, and another workspace nothing', async () => {
        const id = await item('Secret dredging');
        const pageId = await page('Dredging page');
        const file = await attach(onItem(id), 'dredging map.pdf');
        await attach(onPage(pageId), 'dredging map.pdf');
        expect(await found('dredging', world.viewer())).toEqual([id]);
        expect([await refusal(searchFiles(world.as('noone', 'NONE', 'READER'), 'dredging')), await refusal(searchPageFiles(world.as('noone', 'NONE', 'READER'), 'dredging'))]).toEqual([403, 403]);
        expect([await found('dredging', world.outsider()), await foundPages('dredging', world.outsider())]).toEqual([[], []]);
        expect(await runInPmContext(world.outsider(), (db) => db.$queryRaw<unknown[]>`SELECT 1 FROM "pm"."AttachmentSearchVector"`)).toEqual([]);
        // A context that names A inside B's transaction still reads B's; a write naming A's attachment is refused.
        const forged = await runInPmContext(world.outsider(), async (db) => [
            (await AttachmentSearchVectorRepository.matchItems(db, owner(), ALL, 'dredging', 100)).matches,
            (await AttachmentSearchVectorRepository.matchPages(db, owner(), ALL, 'dredging', 100)).matches,
        ]);
        expect(forged).toEqual([[], []]);
        await expect(
            runInPmContext(world.outsider(), (db) => AttachmentSearchVectorRepository.replaceForAttachment(db, world.outsider(), file, { workItemId: id, pageId: null, commentId: null }, 'stolen')),
        ).rejects.toThrow();
    });

    it('matches nothing outside the visibility input, without the module held or without a workspace', async () => {
        const read = (ctx: RequestContext, v: ProjectVisibility) =>
            runInTenantContext(ctx, async (db) => [
                (await AttachmentSearchVectorRepository.matchItems(db, ctx, v, 'dredging', 100)).matches.length,
                (await AttachmentSearchVectorRepository.matchPages(db, ctx, v, 'dredging', 100)).matches.length,
            ]);
        expect(await read(owner(), ALL)).toEqual([1, 1]);
        // The workspace's own pages are every page reader's; a project's items follow its grant.
        expect(await read(owner(), { kind: 'GRANTED', projectIds: [] })).toEqual([0, 1]);
        expect(await read({ ...owner(), heldModules: [] }, ALL)).toEqual([0, 0]);
        const counts = await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe('SET LOCAL ROLE app_user');
            await tx.$executeRawUnsafe(`SELECT set_config('app.held_modules', 'PM', true)`);
            const n = async (fn: string) => Number((await tx.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "pm"."${fn}"('dredging', true, '{}', 1000)`))[0]!.n);
            return [await n('search_attachment_names'), await n('search_page_attachment_names')];
        });
        expect(counts).toEqual([0, 0]);
    });

    it('is rebuilt: what is missing is written with its time kept, what raced a removal goes, and a second run changes nothing', async () => {
        const id = await item('Rebuilt');
        const [kept, missing, raced] = [await attach(onItem(id), 'anchor one.pdf'), await attach(onItem(id), 'anchor two.pdf'), await attach(onItem(id), 'anchor three.pdf')];
        await prisma.$executeRaw`DELETE FROM "pm"."AttachmentSearchVector" WHERE "attachmentId" = ${missing}`;
        await prisma.$executeRaw`UPDATE "pm"."AttachmentSearchVector" SET "updatedAt" = now() - interval '5 days' WHERE "attachmentId" = ${kept}`;
        await prisma.attachment.update({ where: { id: raced }, data: { deletedAt: new Date(), deletionId: 'raced' } });
        const time = (await vectorOf(kept))!.updatedAt;
        expect(await rebuildSearchIndex(owner())).toMatchObject({ fileNames: 1, removed: 1, complete: true });
        expect((await vectorOf(missing))!.lexemes).toContain("'anchor'");
        expect(await vectorOf(raced)).toBeNull();
        expect(await rebuildSearchIndex(owner())).toMatchObject({ fileNames: 0, removed: 0 });
        await rebuildSearchIndex(owner(), { force: true });
        expect((await vectorOf(kept))!.updatedAt).toEqual(time);
        const audit = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: world.a, action: 'SEARCH_INDEX_REBUILT' }, orderBy: { createdAt: 'desc' } });
        expect(JSON.stringify(audit)).not.toMatch(/anchor/i);
    });
});
