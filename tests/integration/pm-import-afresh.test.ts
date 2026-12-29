/**
 * An import after "Undo import" (module f4): what an undo leaves behind, and
 * that the next import of the same source makes the project as its own mapping
 * says, whether the undone items still wait in Recently deleted or the purge
 * took them. End to end on a real database, on a CSV file (a tracker's import
 * runs the same chain; Jira's own part is `pm-import-jira.test.ts`'s).
 *
 *   - an undo deletes what nobody worked on: an item somebody edited, commented
 *     on, recorded time on or linked stays, and so does a project that holds
 *     something of somebody's own;
 *   - an undone item is made anew, with everything the new mapping gives it,
 *     under the key it had; the deleted copy stays restorable under another;
 *   - an item that is still here is left alone, and an item somebody deleted
 *     from a project that is still here stays deleted;
 *   - an item's detail says whether it came from an import (#6904).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import type { PrismaClient } from '@prisma/client';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: async () => ({ id: 'job' }) }));

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { ImportedChangeRepository } from '@/app-layer/repositories/pm/ImportRepository';
import type { RequestContext } from '@/app-layer/types';
import { processImportDryRun, processImportUndo, processImportWrite } from '@/app-layer/usecases/pm/import-run';
import { listImportedChanges } from '@/app-layer/usecases/pm/imported-change';
import { createPage } from '@/app-layer/usecases/pm/page';
import { deleteProject, restoreProject } from '@/app-layer/usecases/pm/project';
import { makeProjectPrivate } from '@/app-layer/usecases/pm/project-access';
import { searchWorkspace } from '@/app-layer/usecases/pm/search';
import { addTimeEntry } from '@/app-layer/usecases/pm/time-entry';
import { createCsvImport, getWorkImport, requestDryRun, setImportMapping, startImport, undoImport } from '@/app-layer/usecases/pm/work-import';
import { createWorkItem, deleteWorkItem, getWorkItem, getWorkItemByKey, listWorkItems, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addComment } from '@/app-layer/usecases/pm/work-item-collab';
import { moveWorkItemToProject } from '@/app-layer/usecases/pm/work-item-moves';
import { purgeWorkspaceWorkItems } from '@/app-layer/usecases/pm/work-item-purge';
import { addWorkItemRelation } from '@/app-layer/usecases/pm/work-item-relations';
import { verifyAuditChain } from '@/lib/audit';
import { runInPmContext } from '@/lib/pm/db-context';
import type { CsvMapping } from '@/lib/pm/import/csv-mapping';
import type { WorkImportDto } from '@/lib/pm/import/types';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(240_000);
const PURGED = 31 * 86_400_000;

describeFn('an import after an undo', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-afresh');
    const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-afresh-'));
    const saved = { switch: process.env.PM_IMPORTS, staging: process.env.PM_FILE_UPLOAD_STAGING_PATH };
    let owner: RequestContext;
    let system: RequestContext;

    beforeAll(async () => {
        process.env.PM_IMPORTS = '1';
        process.env.PM_FILE_UPLOAD_STAGING_PATH = staging;
        await w.open();
        owner = w.as('owner');
        system = await buildTenantSystemJobContext({ tenantId: w.tenantId, job: 'pm-afresh-test' });
    });
    afterAll(async () => {
        await prisma.timeEntry.deleteMany({ where: { tenantId: w.tenantId } });
        await w.close();
        fs.rmSync(staging, { recursive: true, force: true });
        if (saved.switch === undefined) delete process.env.PM_IMPORTS;
        else process.env.PM_IMPORTS = saved.switch;
        if (saved.staging === undefined) delete process.env.PM_FILE_UPLOAD_STAGING_PATH;
        else process.env.PM_FILE_UPLOAD_STAGING_PATH = saved.staging;
    });

    const reason = async (p: Promise<unknown>) =>
        p.then(
            () => 'fulfilled',
            (err: { status?: number; details?: { reason?: string } }) => `${err.status} ${err.details?.reason}`,
        );

    /** Three issues of project `key`: the second under the first, a comment on each, the labels in a column of their own. */
    const fileOf = (key: string): string[][] => [
        ['Issue key', 'Summary', 'Status', 'Parent', 'Area', 'Comment'],
        [`${key}-1`, 'First', 'Open', '', 'North', `one about ${key}`],
        [`${key}-2`, 'Second', 'Open', `${key}-1`, 'South', `two about ${key}`],
        [`${key}-5`, 'Fifth', 'Shipped', '', 'North', `five about ${key}`],
    ];
    const COLUMNS: CsvMapping['columns'] = [{ target: 'sourceKey' }, { target: 'title' }, { target: 'status' }, { target: 'parent' }, { target: 'ignore' }, { target: 'comment' }];
    const intoNew = (keyPrefix: string, name = keyPrefix, teamId = w.teamId): CsvMapping['target'] => ({ kind: 'new', teamId, name, keyPrefix });
    /** The first try: everything lands in the default state, the area is left out. */
    const wrong = (target: CsvMapping['target']): CsvMapping => ({ version: 1, target, columns: COLUMNS, statuses: {}, types: {}, defaultTypeId: w.typeId, priorities: {}, defaults: {} });
    /** The corrected one: the statuses mapped, the area a label. */
    const right = (target: CsvMapping['target'], states = w.states): CsvMapping => ({
        ...wrong(target),
        columns: COLUMNS.map((c, i) => (i === 4 ? { target: 'labels' as const } : c)),
        statuses: { open: states.STARTED, shipped: states.DONE },
        defaults: { priority: 'HIGH' },
    });

    async function checked(rows: string[][], mapping: CsvMapping): Promise<WorkImportDto> {
        const bytes = new TextEncoder().encode(`${rows.map((r) => r.join(',')).join('\n')}\n`);
        async function* body() {
            yield bytes;
        }
        const made = await createCsvImport(owner, body(), { fileName: 'work.csv', declaredBytes: bytes.length, previousImportId: null });
        const mapped = await setImportMapping(owner, made.id, mapping, made.version);
        await requestDryRun(owner, mapped.id, mapped.version);
        await processImportDryRun({ tenantId: w.tenantId, importId: made.id });
        return getWorkImport(owner, made.id);
    }
    /** Import what the dry run counted, and hold the two against each other. */
    async function imported(imp: WorkImportDto): Promise<WorkImportDto> {
        await startImport(owner, imp.id, imp.version);
        for (let i = 0; i < 50; i++) {
            const { status, cursorJson } = await prisma.workImport.findUniqueOrThrow({ where: { id: imp.id }, select: { status: true, cursorJson: true } });
            if (status !== 'IMPORTING') break;
            const cursor = cursorJson as { phase?: string; ordinal?: number } | null;
            await processImportWrite({ tenantId: w.tenantId, importId: imp.id, ordinal: cursor?.phase === 'items' ? (cursor.ordinal ?? 0) : -1 });
        }
        const done = await getWorkImport(owner, imp.id);
        expect([done.status, done.failureCode, done.outcome?.counts]).toEqual(['COMPLETED', null, imp.dryRun!.counts]);
        return done;
    }
    async function undone(imp: WorkImportDto): Promise<WorkImportDto> {
        const now = await getWorkImport(owner, imp.id);
        await undoImport(owner, imp.id, { confirmation: now.undoConfirmation! }, now.version);
        await processImportUndo({ tenantId: w.tenantId, importId: imp.id });
        return getWorkImport(owner, imp.id);
    }
    const purge = () => purgeWorkspaceWorkItems(system, new Date(Date.now() + PURGED));

    /** The project's live items, by number: what the mapping decides about each. */
    async function itemsOf(projectId: string) {
        const rows = await prisma.workItem.findMany({
            where: { tenantId: w.tenantId, projectId, deletedAt: null },
            select: { id: true, number: true, title: true, stateCategory: true, priority: true, parent: { select: { number: true } }, labels: { select: { label: { select: { name: true } } } }, comments: { where: { deletedAt: null }, select: { id: true } } },
            orderBy: { number: 'asc' },
        });
        return rows.map((r) => ({ id: r.id, said: [r.number, r.title, r.stateCategory, r.priority, r.parent?.number ?? null, r.labels.map((l) => l.label.name).join(), r.comments.length] }));
    }
    const said = async (projectId: string) => (await itemsOf(projectId)).map((i) => i.said);
    const AS_WRONG = [
        [1, 'First', 'UNSTARTED', 'NONE', null, '', 1],
        [2, 'Second', 'UNSTARTED', 'NONE', 1, '', 1],
        [5, 'Fifth', 'UNSTARTED', 'NONE', null, '', 1],
    ];
    const AS_RIGHT = [
        [1, 'First', 'STARTED', 'HIGH', null, 'North', 1],
        [2, 'Second', 'STARTED', 'HIGH', 1, 'South', 1],
        [5, 'Fifth', 'DONE', 'HIGH', null, 'North', 1],
    ];
    const projectOf = (id: string) => prisma.project.findUniqueOrThrow({ where: { id }, select: { id: true, teamId: true, name: true, keyPrefix: true, deletedAt: true, purgedAt: true } });

    describe.each([
        ['while the undone items wait in Recently deleted', false],
        ['after the purge took them', true],
    ])('%s', (_when, purged) => {
        const key = purged ? 'GON' : 'BIN';

        it('makes the project as the corrected mapping says, under the keys it had', async () => {
            const first = await imported(await checked(fileOf(key), wrong(intoNew(key))));
            const was = await itemsOf(first.project!.id);
            expect(was.map((i) => i.said)).toEqual(AS_WRONG);
            expect(await undone(first)).toMatchObject({ undo: { deleted: 3, kept: 0, projectDeleted: true } });
            if (purged) await purge();

            const next = await checked(fileOf(key), right(intoNew(key, 'Made again')));
            expect(next.dryRun!.counts).toEqual({ PROJECT: { CREATED: 1 }, WORK_ITEM: { CREATED: 3 }, LABEL: purged ? { UNCHANGED: 2 } : { CREATED: 2 }, COMMENT: { CREATED: 3 } });
            expect(next.dryRun!.keys).toEqual({ kept: 3, renumbered: 0 });
            const made = await imported(next);
            expect(await projectOf(made.project!.id)).toMatchObject({ name: 'Made again', keyPrefix: key, deletedAt: null });
            expect(await said(made.project!.id)).toEqual(AS_RIGHT);

            // The key names the new item, in the module and in the source's words.
            const now = await itemsOf(made.project!.id);
            expect((await getWorkItemByKey(owner, `${key}-5`)).item.id).toBe(now[2]!.id);
            expect((await searchWorkspace(owner, `${key}-5`)).hits.map((h) => h.id)).toEqual([now[2]!.id]);
            // An arrival is no completion, the second time as the first.
            expect(await prisma.workItemTransition.count({ where: { tenantId: w.tenantId, projectId: made.project!.id, importId: null } })).toBe(0);
        });

        it('leaves the deleted copy as it was, under another prefix, until the purge takes it', async () => {
            const copies = await prisma.project.findMany({ where: { tenantId: w.tenantId, keyPrefix: { startsWith: key }, deletedAt: { not: null } }, select: { id: true, keyPrefix: true } });
            expect(copies.map((c) => c.keyPrefix)).toEqual(purged ? [] : [`${key}2`]);
            if (purged) return;
            await restoreProject(owner, copies[0]!.id);
            expect(await projectOf(copies[0]!.id)).toMatchObject({ keyPrefix: `${key}2`, deletedAt: null });
            expect(await prisma.workItem.count({ where: { projectId: copies[0]!.id, deletedAt: { not: null } } })).toBe(3);
            await deleteProject(owner, copies[0]!.id);
        });

        it('is undone in its turn, and made again in another team', async () => {
            const project = await prisma.project.findFirstOrThrow({ where: { tenantId: w.tenantId, keyPrefix: key, deletedAt: null } });
            const second = await prisma.workImport.findFirstOrThrow({ where: { tenantId: w.tenantId, status: 'COMPLETED' }, orderBy: { createdAt: 'desc' } });
            expect(await undone(await getWorkImport(owner, second.id))).toMatchObject({ undo: { deleted: 3, kept: 0, projectDeleted: true } });
            expect((await projectOf(project.id)).deletedAt).not.toBeNull();
            if (purged) await purge();
            const states = Object.fromEntries((await prisma.workflowState.findMany({ where: { tenantId: w.tenantId, teamId: w.otherTeamId }, orderBy: { sortKey: 'desc' } })).map((s) => [s.category, s.id])) as typeof w.states;
            const made = await imported(await checked(fileOf(key), right(intoNew(key, 'Moved', w.otherTeamId), states)));
            expect(await projectOf(made.project!.id)).toMatchObject({ teamId: w.otherTeamId, keyPrefix: key });
            expect(await said(made.project!.id)).toEqual(AS_RIGHT);
        });
    });

    it('a number somebody took in the undone project is not given to anything else', async () => {
        const first = await imported(await checked(fileOf('NUM'), wrong(intoNew('NUM'))));
        const own = await createWorkItem(owner, { projectId: first.project!.id, typeId: w.typeId, title: 'Written here' });
        expect(own.key).toBe('NUM-6');
        await deleteWorkItem(owner, own.id);
        expect(await undone(first)).toMatchObject({ undo: { projectDeleted: true } });
        const made = await imported(await checked(fileOf('NUM'), right(intoNew('NUM'))));
        expect((await createWorkItem(owner, { projectId: made.project!.id, typeId: w.typeId, title: 'After' })).key).toBe('NUM-7');
    });

    it('a private project made again is private to the same people, from its first moment, and the dry run says so (8.4d)', async () => {
        const rows = fileOf('PRI');
        const people = async (projectId: string) => (await prisma.projectMember.findMany({ where: { projectId } })).map((m) => Object.keys(w.users).find((k) => w.users[k] === m.userId)).sort();
        const lena = await w.addMember('lena', 'EDITOR');
        const first = await imported(await checked(rows, wrong(intoNew('PRI'))));
        expect([first.dryRun!.privateTo, first.project!.isPrivate]).toEqual([undefined, false]);
        await makeProjectPrivate(owner, first.project!.id, { userIds: [w.users.member!, lena] });
        await undone(first);
        // One of them has no place in a project any more when it is made again.
        await prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: lena }, data: { status: 'DEACTIVATED' } });
        const again = await checked(rows, right(intoNew('PRI')));
        expect(again.dryRun!.privateTo).toBe(1);
        const made = await imported(again);
        expect([made.project!.isPrivate, await people(made.project!.id)]).toEqual([true, ['member']]);
        const entry = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: w.tenantId, entityId: made.project!.id, action: 'PROJECT_CREATED' } });
        expect(entry.metadataJson).toMatchObject({ isPrivate: true, userIds: [w.users.member] });
        // Under another prefix too: it is the same source.
        await undone(made);
        const other = await imported(await checked(rows, right(intoNew('PRIX'))));
        expect([other.project!.isPrivate, await people(other.project!.id)]).toEqual([true, ['member']]);
    });

    it('an item\'s detail says whether it, or its history, came from an import, and a list says nothing of it (#6904)', async () => {
        const first = await imported(await checked(fileOf('CAM'), wrong(intoNew('CAM'))));
        const [brought] = await itemsOf(first.project!.id);
        const own = await createWorkItem(owner, { projectId: first.project!.id, typeId: w.typeId, title: 'Written here' });
        const flag = async (id: string) => (await getWorkItem(owner, id)).imported;
        // At once after the import, and on what a write answers.
        expect([await flag(brought!.id), await flag(own.id)]).toEqual([true, false]);
        const { version } = await getWorkItem(owner, brought!.id);
        expect((await updateWorkItem(owner, brought!.id, { priority: 'HIGH' }, version)).imported).toBe(true);
        const { items } = await listWorkItems(owner, { projectId: first.project!.id });
        expect(items).toHaveLength(4);
        expect(items.filter((i) => 'imported' in i)).toEqual([]);
        // What an import records of another kind of row says nothing of the item with that id.
        const record = { tenantId: w.tenantId, sourceKind: 'JIRA' as const, sourceWorkspaceId: 'cloud', firstImportId: first.id, lastImportId: first.id, contentHash: 'a'.repeat(64) };
        await prisma.importedEntity.create({ data: { ...record, entityKind: 'COMMENT', sourceEntityId: 'c-1', recordId: own.id } });
        expect(await flag(own.id)).toBe(false);
        // A restored item whose record went to the one made anew after it keeps its history, and says so.
        const change = { workItemId: own.id, workImportId: first.id, occurredAt: new Date(), ordinal: 0, changeEncrypted: JSON.stringify({ field: 'status', from: 'Open', to: 'Done' }) };
        await runInPmContext(owner, (db) => ImportedChangeRepository.createMany(db, owner, [change]));
        expect(await flag(own.id)).toBe(true);
        expect(await listImportedChanges(owner, own.id)).toMatchObject({ source: null, changes: [{ field: 'status', from: 'Open', to: 'Done' }] });
    });

    it('a prefix tried in between does not spend the first one', async () => {
        const rows = fileOf('TRY');
        await undone(await imported(await checked(rows, wrong(intoNew('TRY')))));
        const other = await imported(await checked(rows, right(intoNew('TRYX'))));
        expect((await said(other.project!.id)).map((s) => s[0])).toEqual([1, 2, 3]);
        await undone(other);
        const made = await imported(await checked(rows, right(intoNew('TRY'))));
        expect(await said(made.project!.id)).toEqual(AS_RIGHT);
        // Another source may not have it: it belongs to this one.
        const stranger = checked([...rows, ['TRY-9', 'Ninth', 'Open', '', '', '']], wrong(intoNew('TRY')));
        expect(await reason(stranger)).toBe('409 KEY_PREFIX_TAKEN');
    });

    it('imported into the wrong project, undone, it can go into one of its own', async () => {
        const rows = fileOf('OWN');
        const first = await imported(await checked(rows, wrong({ kind: 'existing', projectId: w.projectId })));
        await undone(first);
        const made = await imported(await checked(rows, right(intoNew('OWN'))));
        expect(await said(made.project!.id)).toEqual(AS_RIGHT);
        expect(await prisma.workItem.count({ where: { projectId: w.projectId, deletedAt: null } })).toBe(0);
    });

    it('into the same project again, each item takes back its own number', async () => {
        const rows = fileOf('SAM');
        const into = { kind: 'existing' as const, projectId: w.otherProjectId };
        const first = await imported(await checked(rows, { ...wrong(into) }));
        const numbers = (await said(w.otherProjectId)).map((s) => s[0]);
        await undone(first);
        const made = await imported(await checked(rows, wrong(into)));
        expect(made.dryRun!.counts.WORK_ITEM).toEqual({ CREATED: 3 });
        expect((await said(w.otherProjectId)).map((s) => s[0])).toEqual(numbers);
    });

    describe('what somebody worked on', () => {
        let first: WorkImportDto;
        const rows: string[][] = [
            ['Issue key', 'Summary', 'Status', 'Parent', 'Area', 'Comment'],
            ['KPT-1', 'Edited', 'Open', '', 'North', ''],
            ['KPT-2', 'Under the edited', 'Open', 'KPT-1', '', ''],
            ['KPT-3', 'Commented', 'Open', '', '', 'from the source'],
            ['KPT-4', 'Timed', 'Open', '', '', ''],
            ['KPT-5', 'Linked', 'Open', '', '', ''],
            ['KPT-6', 'Untouched', 'Open', '', 'South', 'from the source too'],
            ['KPT-7', 'Deleted here', 'Open', '', '', ''],
        ];

        it('an undo keeps an item somebody edited, commented on, recorded time on or linked, and deletes the rest', async () => {
            first = await imported(await checked(rows, wrong(intoNew('KPT'))));
            const items = await prisma.workItem.findMany({ where: { projectId: first.project!.id }, orderBy: { number: 'asc' } });
            await updateWorkItem(owner, items[0]!.id, { title: 'Edited here' }, items[0]!.version);
            await addComment(owner, items[2]!.id, { body: 'A word of ours' });
            await addTimeEntry(owner, { workItemId: items[3]!.id, workDate: new Date().toISOString().slice(0, 10), minutes: 30 });
            const mine = await createWorkItem(owner, { projectId: w.projectId, typeId: w.typeId, title: 'Mine' });
            await addWorkItemRelation(owner, items[4]!.id, { type: 'RELATES', toId: mine.id });
            await deleteWorkItem(owner, items[6]!.id);
            expect(await undone(first)).toMatchObject({ undo: { deleted: 2, kept: 4, projectDeleted: false } });
            expect((await said(first.project!.id)).map((s) => s[1])).toEqual(['Edited here', 'Commented', 'Timed', 'Linked']);
        });

        it('the next import never makes those a second time, and makes the rest anew in the same project under their own numbers', async () => {
            const next = await checked(rows, right(intoNew('KPT')));
            expect(next.dryRun!.counts).toMatchObject({ PROJECT: { UNCHANGED: 1 }, WORK_ITEM: { CREATED: 2, UPDATED: 3, KEPT_EDITED: 1, SKIPPED: 1 }, COMMENT: { CREATED: 1, UNCHANGED: 1 } });
            expect(next.dryRun!.keys).toEqual({ kept: 2, renumbered: 0 });
            const made = await imported(next);
            expect(made.project!.id).toBe(first.project!.id);
            // One nobody edited is updated as any import again does; its state is the workspace's.
            expect(await said(made.project!.id)).toEqual([
                [1, 'Edited here', 'UNSTARTED', 'NONE', null, '', 0],
                [2, 'Under the edited', 'STARTED', 'HIGH', 1, '', 0],
                [3, 'Commented', 'UNSTARTED', 'HIGH', null, '', 2],
                [4, 'Timed', 'UNSTARTED', 'HIGH', null, '', 0],
                [5, 'Linked', 'UNSTARTED', 'HIGH', null, '', 0],
                [6, 'Untouched', 'STARTED', 'HIGH', null, 'South', 1],
            ]);
        });

        it('undone again, it deletes only what it made; what it met stays', async () => {
            const second = await prisma.workImport.findFirstOrThrow({ where: { tenantId: w.tenantId, status: 'COMPLETED' }, orderBy: { createdAt: 'desc' } });
            expect(await undone(await getWorkImport(owner, second.id))).toMatchObject({ undo: { deleted: 2, kept: 0, projectDeleted: false } });
            expect((await said(first.project!.id)).map((s) => s[0])).toEqual([1, 3, 4, 5]);
        });

        it('asked for in another team while its project is still here, it is refused and says why', async () => {
            expect(await reason(checked(rows, wrong(intoNew('KPT', 'KPT', w.otherTeamId))))).toBe('409 IMPORT_PROJECT_STILL_HERE');
        });

        it('under another prefix it makes a project of its own, and an item whose parent stayed behind comes without it', async () => {
            const next = await checked(rows, right(intoNew('KPX')));
            expect(next.dryRun!.notes).toEqual({ PARENT_ELSEWHERE: 1 });
            const made = await imported(next);
            expect(made.project!.id).not.toBe(first.project!.id);
            expect((await said(made.project!.id)).map((s) => [s[1], s[4]])).toEqual([['Under the edited', null], ['Untouched', null], ['Deleted here', null]]);
            expect((await said(first.project!.id)).map((s) => s[1])).toEqual(['Edited here', 'Commented', 'Timed', 'Linked']);
        });
    });

    it('an item moved to another project, or restored by hand, is here: it is not made a second time', async () => {
        const rows = fileOf('MOV');
        const first = await imported(await checked(rows, wrong(intoNew('MOV'))));
        const items = await prisma.workItem.findMany({ where: { projectId: first.project!.id }, orderBy: { number: 'asc' } });
        await moveWorkItemToProject(owner, items[2]!.id, { projectId: w.projectId });
        expect(await undone(first)).toMatchObject({ undo: { deleted: 2, kept: 1 } });
        const made = await imported(await checked(rows, right(intoNew('MOV'))));
        expect(made.outcome!.counts.WORK_ITEM).toMatchObject({ CREATED: 2 });
        expect((await said(made.project!.id)).map((s) => s[1])).toEqual(['First', 'Second']);
        // Its old key still finds it where it went.
        expect((await getWorkItemByKey(owner, 'MOV-5')).item.id).toBe(items[2]!.id);
    });

    it('a project that holds something of its own stays when its import is undone', async () => {
        const first = await imported(await checked(fileOf('PAG'), wrong(intoNew('PAG'))));
        await createPage(owner, { projectId: first.project!.id, title: 'What we decided' });
        expect(await undone(first)).toMatchObject({ undo: { deleted: 3, kept: 0, projectDeleted: false } });
        const made = await imported(await checked(fileOf('PAG'), right(intoNew('PAG'))));
        expect(made.project!.id).toBe(first.project!.id);
        expect(await said(made.project!.id)).toEqual(AS_RIGHT);
    });

    it('a project deleted by hand, not undone, comes back as it was; deleted after an undo, it is made anew', async () => {
        const rows = fileOf('HND');
        const first = await imported(await checked(rows, wrong(intoNew('HND'))));
        await deleteProject(owner, first.project!.id);
        const back = await checked(rows, right(intoNew('HND')));
        expect(back.dryRun!.counts).toMatchObject({ PROJECT: { RESTORED: 1 } });
        const again = await imported(back);
        expect(again.project!.id).toBe(first.project!.id);

        const [one] = await itemsOf(first.project!.id);
        await addComment(owner, one!.id, { body: 'Kept for this' });
        expect(await undone(await getWorkImport(owner, first.id))).toMatchObject({ undo: { deleted: 2, kept: 1, projectDeleted: false } });
        await deleteProject(owner, first.project!.id);
        const made = await imported(await checked(rows, right(intoNew('HND'))));
        expect(made.project!.id).not.toBe(first.project!.id);
        expect(await said(made.project!.id)).toEqual(AS_RIGHT);
    });

    it('keeps the audit chain whole', async () => {
        expect((await verifyAuditChain(w.tenantId)).valid).toBe(true);
    });
});
