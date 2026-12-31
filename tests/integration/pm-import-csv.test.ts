/**
 * CSV imports, end to end on a real database (Islestone module A39a;
 * Islestone's `tests/integration/import-csv.test.ts`, sub-phase 5.5a, same
 * licensor; its owner decisions 725 to 742).
 *
 * The jobs run here as the worker runs them, the queue replaced by a recorder:
 *
 *   - the dry run writes nothing but its staged copy, and its counts are the
 *     import's, kind by kind and outcome by outcome;
 *   - stopped, resumed, delivered twice or met by a closed switch, an import
 *     writes every row once;
 *   - the same file again changes nothing; a changed one updates what nobody
 *     touched, keeps what somebody edited and creates the new;
 *   - keys, parents, people, custom fields, comments; one import at a time;
 *   - undo deletes what nobody changed, and an import again restores it;
 *   - an arrival is no completion, creation or bell; an import rings once, at
 *     its end, and writes no automation event;
 *   - a file that arrives short is refused; a row's text is plain text.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import type { PrismaClient } from '@prisma/client';

const mockQueued: Array<{ name: string; data: Record<string, unknown>; jobId?: string }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: async (name: string, data: Record<string, unknown>, opts?: { jobId?: string }) => {
        mockQueued.push({ name, data, jobId: opts?.jobId });
        return { id: `job-${mockQueued.length}` };
    },
}));

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { KnowledgeSourceRepository } from '@/app-layer/repositories/pm/KnowledgeSourceRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { WorkItemTransitionRepository } from '@/app-layer/repositories/pm/WorkItemTransitionRepository';
import type { RequestContext } from '@/app-layer/types';
import { pmTenantPurgeHook } from '@/app-layer/usecases/pm/file-tenant-purge';
import { processImportDryRun, processImportUndo, processImportWrite, purgeStagedImports, restartStuckImports } from '@/app-layer/usecases/pm/import-run';
import { searchWorkspace } from '@/app-layer/usecases/pm/search';
import {
    cancelImport,
    createCsvImport,
    getWorkImport,
    listImportEntities,
    listImportPeople,
    listWorkImports,
    refusedRowsCsv,
    requestDryRun,
    resumeImport,
    setImportMapping,
    setImportPeople,
    startImport,
    stopImport,
    undoImport,
} from '@/app-layer/usecases/pm/work-import';
import { setWorkItemState, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { verifyAuditChain } from '@/lib/audit';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { runPmImportWatchdog } from '@/lib/modules/pm/jobs';
import { temporaryStagedPath } from '@/lib/pm/files/config';
import type { CsvMapping } from '@/lib/pm/import/csv-mapping';
import type { WorkImportDto } from '@/lib/pm/import/types';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { markFromOutside } from '../helpers/pm-from-outside-backfill';
import { withKnowledgeOpen } from '../helpers/pm-knowledge-open';
import { outcomeOf, reaches, stopAt, untilWaiting } from '../helpers/two-at-once';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;

/**
 * The large file's rows: every 100th without a title, every 20th with a comment, every 10th a sub-item of the one
 * before. 600 here; `IMPORT_CSV_ROWS=50000` is Islestone's Hardening H5 (module HF), stopped, resumed and imported a
 * second time like the 600; it took 30 minutes, at about 32 rows a second.
 */
function importRows(raw: string | undefined): number {
    const n = raw ? Number(raw) : 600;
    if (!Number.isInteger(n) || n < 600 || n > 100_000 || n % 100 !== 0) throw new Error(`IMPORT_CSV_ROWS is a whole number of hundreds from 600 to 100,000, not "${raw}"`);
    return n;
}
const BIG = importRows(process.env.IMPORT_CSV_ROWS);
jest.setTimeout(Math.max(240_000, BIG * 200));
const REFUSED = BIG / 100;
const COMMENTS = BIG / 20 - REFUSED;
const DAY_MS = 86_400_000;

const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const csvOf = (rows: string[][]) => `${rows.map((r) => r.map(cell).join(',')).join('\n')}\n`;

const TITLE: CsvMapping['columns'] = [{ target: 'title' }];
const KEYED: CsvMapping['columns'] = [{ target: 'sourceKey' }, { target: 'title' }, { target: 'status' }];

describeFn('CSV imports into the PM module', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-imp');
    const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-import-'));
    const saved = { switch: process.env.PM_IMPORTS, staging: process.env.PM_FILE_UPLOAD_STAGING_PATH };
    let owner: RequestContext;
    let system: RequestContext;
    let big: WorkImportDto;

    beforeAll(async () => {
        process.env.PM_IMPORTS = '1';
        process.env.PM_FILE_UPLOAD_STAGING_PATH = staging;
        await w.open();
        owner = w.as('owner');
        system = await buildTenantSystemJobContext({ tenantId: w.tenantId, job: 'pm-import-test' });
    });
    afterAll(async () => {
        await w.close();
        fs.rmSync(staging, { recursive: true, force: true });
        if (saved.switch === undefined) delete process.env.PM_IMPORTS;
        else process.env.PM_IMPORTS = saved.switch;
        if (saved.staging === undefined) delete process.env.PM_FILE_UPLOAD_STAGING_PATH;
        else process.env.PM_FILE_UPLOAD_STAGING_PATH = saved.staging;
    });
    beforeEach(() => {
        mockQueued.length = 0;
    });
    afterEach(() => jest.restoreAllMocks());

    const reason = async (p: Promise<unknown>) =>
        p.then(
            () => 'fulfilled',
            (err: { status?: number; details?: { reason?: string } }) => `${err.status} ${err.details?.reason}`,
        );
    const waitingFiles = () => (fs.existsSync(path.join(staging, 'imports')) ? fs.readdirSync(path.join(staging, 'imports')) : []);

    function upload(ctx: RequestContext, text: string, opts: { previousImportId?: string; declaredBytes?: number; name?: string } = {}) {
        const bytes = new TextEncoder().encode(text);
        async function* body() {
            for (let i = 0; i < bytes.length; i += 65_536) yield bytes.subarray(i, i + 65_536);
        }
        return createCsvImport(ctx, body(), { fileName: opts.name ?? 'work.csv', declaredBytes: opts.declaredBytes ?? bytes.length, previousImportId: opts.previousImportId ?? null });
    }

    function mappingFor(target: CsvMapping['target'], columns: CsvMapping['columns'], extra: Partial<CsvMapping> = {}): CsvMapping {
        const statuses = { todo: w.states.UNSTARTED, 'in progress': w.states.STARTED, done: w.states.DONE };
        return { version: 1, target, columns, statuses, types: {}, defaultTypeId: w.typeId, priorities: {}, defaults: {}, ...extra };
    }
    const intoNew = (name: string, keyPrefix: string): CsvMapping['target'] => ({ kind: 'new', teamId: w.teamId, name, keyPrefix });
    const intoPlatform = (): CsvMapping['target'] => ({ kind: 'existing', projectId: w.projectId });

    async function dryRun(ctx: RequestContext, imp: WorkImportDto): Promise<WorkImportDto> {
        await requestDryRun(ctx, imp.id, imp.version);
        await processImportDryRun({ tenantId: w.tenantId, importId: imp.id });
        return getWorkImport(ctx, imp.id);
    }

    /** Upload, map and dry-run a file. */
    async function checked(rows: string[][], mapping: CsvMapping, opts: { previousImportId?: string; ctx?: RequestContext } = {}): Promise<WorkImportDto> {
        const ctx = opts.ctx ?? owner;
        const imp = await upload(ctx, csvOf(rows), opts);
        return dryRun(ctx, await setImportMapping(ctx, imp.id, mapping, imp.version));
    }

    const cursorOf = async (id: string) => (await prisma.workImport.findUniqueOrThrow({ where: { id }, select: { status: true, cursorJson: true } })) as { status: string; cursorJson: { phase?: string; ordinal?: number } | null };
    async function chunk(id: string) {
        const { cursorJson } = await cursorOf(id);
        return processImportWrite({ tenantId: w.tenantId, importId: id, ordinal: cursorJson?.phase === 'items' ? (cursorJson.ordinal ?? 0) : -1 });
    }

    /** The chain's chunks as the worker runs them, at most `most`. */
    async function runChunks(id: string, most = 1_000): Promise<WorkImportDto> {
        for (let i = 0; i < most && (await cursorOf(id)).status === 'IMPORTING'; i++) await chunk(id);
        return getWorkImport(owner, id);
    }
    const imported = async (imp: WorkImportDto, ctx = owner) => runChunks((await startImport(ctx, imp.id, imp.version)).id);
    async function undone(id: string, confirmation: string) {
        const now = await getWorkImport(owner, id);
        await undoImport(owner, id, { confirmation }, now.version);
        await processImportUndo({ tenantId: w.tenantId, importId: id });
        return getWorkImport(owner, id);
    }

    const itemsOf = (projectId: string) =>
        prisma.workItem.findMany({
            where: { tenantId: w.tenantId, projectId, deletedAt: null },
            select: { id: true, number: true, title: true, description: true, parentId: true, stateCategory: true, version: true, sortKey: true, assigneeId: true },
            orderBy: { number: 'asc' },
        });

    const bigRows = (): string[][] => [
        ['Issue key', 'Summary', 'Status', 'Description', 'Parent', 'Comment'],
        ...Array.from({ length: BIG }, (_, at) => {
            const i = at + 1;
            const parent = i % 10 === 0 ? `BIG-${i - 1}` : i === 7 ? 'BIG-999999' : '';
            return [`BIG-${i}`, i % 100 === 0 ? '' : `Row ${i}`, ['Done', 'Todo', 'In progress'][i % 3]!, `About row ${i}`, parent, i % 20 === 0 ? `A comment on ${i}` : ''];
        }),
    ];
    const bigMapping = () =>
        mappingFor(intoNew('Big import', 'BIG'), [{ target: 'sourceKey' }, { target: 'title' }, { target: 'status' }, { target: 'description' }, { target: 'parent' }, { target: 'comment' }]);

    describe('one large file', () => {
        it('the dry run says what the import will do, and writes nothing else', async () => {
            const made = await upload(owner, csvOf(bigRows()));
            expect(made).toMatchObject({ status: 'MAPPING', file: { fileName: 'work.csv', rowCount: BIG, delimiter: ',' } });
            expect(waitingFiles()).toHaveLength(1);
            const mapped = await setImportMapping(owner, made.id, bigMapping(), made.version);
            big = await dryRun(owner, mapped);
            expect(big.status).toBe('CHECKED');
            expect(big.dryRun).toMatchObject({
                rows: BIG,
                counts: { WORK_ITEM: { CREATED: BIG - REFUSED, REFUSED }, COMMENT: { CREATED: COMMENTS }, PROJECT: { CREATED: 1 } },
                refused: { TITLE_MISSING: REFUSED },
                notes: { PARENT_NOT_FOUND: 1 },
                keys: { kept: BIG - REFUSED, renumbered: 0 },
                blocking: 0,
            });
            expect(await prisma.project.count({ where: { tenantId: w.tenantId, keyPrefix: 'BIG' } })).toBe(0);
            expect(waitingFiles()).toEqual([]);
            const [staged] = await prisma.$queryRaw<Array<{ payload: string; scope: string }>>`
                SELECT s."payloadEncrypted" AS "payload", i."scopeEncrypted" AS "scope" FROM "pm"."ImportStagedEntity" s JOIN "pm"."WorkImport" i ON i."id" = s."workImportId"
                 WHERE i."id" = ${big.id} AND s."ordinal" = 0`;
            expect([staged!.payload, staged!.scope].map((v) => /^v[12]:/.test(v))).toEqual([true, true]);
        });

        it('one import of a workspace runs at a time', async () => {
            big = await startImport(owner, big.id, big.version);
            expect(mockQueued).toEqual([{ name: 'pm-import-write', data: { tenantId: w.tenantId, importId: big.id, ordinal: -1 }, jobId: `pm-import-${big.id}-project` }]);
            const other = await upload(owner, 'Title\nx\n');
            const mapped = await setImportMapping(owner, other.id, mappingFor(intoPlatform(), TITLE), other.version);
            expect(await reason(requestDryRun(owner, mapped.id, mapped.version))).toBe('409 IMPORT_IN_PROGRESS');
            expect((await cancelImport(owner, mapped.id, mapped.version)).status).toBe('CANCELLED');
            expect(waitingFiles()).toEqual([]);
        });

        it('stopped, resumed, delivered twice or met by a closed switch, a chunk writes once or nothing', async () => {
            big = await runChunks(big.id, 2);
            big = await stopImport(owner, big.id, big.version);
            const stopped = await cursorOf(big.id);
            expect((await chunk(big.id)).outcome).toBe('skipped');
            expect(await cursorOf(big.id)).toEqual(stopped);
            big = await resumeImport(owner, big.id, big.version);
            expect((await chunk(big.id)).outcome).toBe('next');
            const at = (await cursorOf(big.id)).cursorJson!.ordinal!;
            expect((await processImportWrite({ tenantId: w.tenantId, importId: big.id, ordinal: at - 100 })).outcome).toBe('skipped');
            process.env.PM_IMPORTS = '0';
            try {
                expect((await chunk(big.id)).outcome).toBe('skipped');
                expect(await restartStuckImports(system, new Date(Date.now() + DAY_MS))).toEqual({ restarted: 0 });
            } finally {
                process.env.PM_IMPORTS = '1';
            }
            expect((await cursorOf(big.id)).cursorJson!.ordinal).toBe(at);
            expect(await prisma.workItem.count({ where: { tenantId: w.tenantId, project: { keyPrefix: 'BIG' } } })).toBe(at - at / 100);
        });

        it('the watchdog queues a stalled step again, under the id the chain uses', async () => {
            await prisma.workImport.update({ where: { id: big.id }, data: { progressedAt: new Date(Date.now() - 3_600_000) } });
            const at = (await cursorOf(big.id)).cursorJson!.ordinal!;
            expect(await restartStuckImports(system)).toEqual({ restarted: 1 });
            expect(mockQueued).toEqual([{ name: 'pm-import-write', data: { tenantId: w.tenantId, importId: big.id, ordinal: at }, jobId: `pm-import-${big.id}-${at}` }]);
        });

        it('the watchdog deletes what a stopped upload left a day ago, where files are closed too (#6906)', async () => {
            const [old, fresh] = [temporaryStagedPath('import'), temporaryStagedPath('import')];
            fs.mkdirSync(path.dirname(old), { recursive: true });
            for (const file of [old, fresh]) fs.writeFileSync(file, 'half');
            const dayAgo = new Date(Date.now() - 25 * 3_600_000);
            fs.utimesSync(old, dayAgo, dayAgo);
            expect(await runPmImportWatchdog({ tenantId: w.tenantId })).toMatchObject({ leftovers: 1 });
            expect([old, fresh].map((file) => fs.existsSync(file))).toEqual([false, true]);
            fs.rmSync(fresh);
        });

        it('completes with the counts of its dry run, the numbers, the order and the parents of the file', async () => {
            big = await runChunks(big.id);
            expect(big.status).toBe('COMPLETED');
            expect(big.outcome!.counts).toEqual(big.dryRun!.counts);
            expect(big.outcome!.refused).toEqual(big.dryRun!.refused);
            const items = await itemsOf(big.project!.id);
            expect(items).toHaveLength(BIG - REFUSED);
            expect(items.filter((i) => i.title !== `Row ${i.number}`)).toEqual([]);
            const keys = items.map((i) => i.sortKey);
            expect(keys).toEqual([...keys].sort());
            expect(keys.filter((k) => k.length > 6)).toEqual([]);
            const byNumber = new Map(items.map((i) => [i.number, i]));
            expect([byNumber.get(20)!.parentId, byNumber.get(7)!.parentId]).toEqual([byNumber.get(19)!.id, null]);
            // Each says for good that its words came from outside (6.3e2).
            const unmarked = () => prisma.workItem.count({ where: { tenantId: w.tenantId, projectId: big.project!.id, fromOutside: false } });
            expect(await unmarked()).toBe(0);
            await prisma.workItem.updateMany({ where: { projectId: big.project!.id }, data: { fromOutside: false } });
            await markFromOutside(prisma);
            expect(await unmarked()).toBe(0);
            const comments = await prisma.pmComment.findMany({ where: { tenantId: w.tenantId, workItem: { projectId: big.project!.id } }, select: { authorUserId: true } });
            expect(comments).toHaveLength(COMMENTS);
            // No author named: the workspace's system user wrote it.
            expect(new Set(comments.map((c) => c.authorUserId))).toEqual(new Set([system.userId]));
        });

        it('rings its starter once, mails nobody and tells no automation rule', async () => {
            const bells = await prisma.notification.findMany({ where: { tenantId: w.tenantId }, select: { userId: true, type: true, message: true, linkUrl: true } });
            expect(bells).toEqual([
                {
                    userId: w.users.owner,
                    type: 'PM_IMPORT_COMPLETED',
                    message: `Work items created: ${BIG - REFUSED}, updated: 0, refused: ${REFUSED}. Open the import for the details.`,
                    linkUrl: `/t/${w.tenantId}/admin/pm/import/${big.id}`,
                },
            ]);
            expect(await prisma.notificationOutbox.count({ where: { tenantId: w.tenantId } })).toBe(0);
            expect(await prisma.automationEvent.count({ where: { tenantId: w.tenantId } })).toBe(0);
        });

        it('an arrival is no completion and no creation; a completion here is one, with no lead time', async () => {
            const scope = { visibility: { kind: 'ALL' as const }, projectIds: [big.project!.id], teamIds: null, cycle: null, milestone: null, itemIds: null };
            const window = () => ({ from: new Date(Date.now() - DAY_MS), to: new Date(Date.now() + DAY_MS), asOf: new Date() });
            const counts = () => runInPmReadContext(owner, (db) => WorkItemTransitionRepository.windowCounts(db, owner, scope, window()));
            expect(await counts()).toEqual({ done: 0, created: 0 });
            const done = (await itemsOf(big.project!.id)).find((i) => i.stateCategory === 'DONE')!;
            const reopened = await setWorkItemState(owner, done.id, { stateId: w.states.UNSTARTED }, done.version);
            await setWorkItemState(owner, done.id, { stateId: w.states.DONE }, reopened.version);
            expect((await counts()).done).toBe(1);
            const durations = await runInPmReadContext(owner, (db) => WorkItemTransitionRepository.completionDurations(db, owner, scope, window(), 10));
            expect(durations.map((d) => d.createdAt)).toEqual([null]);
        });

        it('lists its refused rows, as rows and as CSV', async () => {
            const refused: Awaited<ReturnType<typeof listImportEntities>>['rows'] = [];
            let after: number | null = null;
            do {
                const page = await listImportEntities(owner, big.id, { outcome: 'REFUSED', ...(after === null ? {} : { after }) });
                refused.push(...page.rows);
                after = page.next;
            } while (after !== null);
            expect(refused.map((r) => [r.line, r.code])).toEqual(Array.from({ length: REFUSED }, (_, i) => [(i + 1) * 100 + 1, 'TITLE_MISSING']));
            const { body } = await refusedRowsCsv(owner, big.id, 'en');
            expect(body.split(/\r?\n/)[1]).toMatch(/^"?101"?,"?TITLE_MISSING"?,"?BIG-100"?,/);
            expect((await listWorkImports(owner)).map((i) => [i.status, i.created])).toContainEqual(['COMPLETED', BIG - REFUSED]);
        });

        it('the same file again changes nothing', async () => {
            const again = await checked(bigRows(), bigMapping(), { previousImportId: big.id });
            expect(again.dryRun!.counts).toEqual({ PROJECT: { UNCHANGED: 1 }, WORK_ITEM: { UNCHANGED: BIG - REFUSED, REFUSED }, COMMENT: { UNCHANGED: COMMENTS } });
            const run = await imported(again);
            expect(run).toMatchObject({ status: 'COMPLETED', previousImportId: big.id });
            expect(run.outcome!.counts).toEqual(again.dryRun!.counts);
            expect(await itemsOf(big.project!.id)).toHaveLength(BIG - REFUSED);
        });

        it('the staged copy goes 30 days after the end; the record of what was written stays', async () => {
            // A cancelled import gave its copy up as it was cancelled.
            expect(await purgeStagedImports(system)).toEqual({ purged: 0, rows: 0, abandoned: 0 });
            const later = new Date(Date.now() + 31 * DAY_MS);
            expect(await purgeStagedImports(system, later)).toEqual({ purged: 2, rows: 2 * BIG, abandoned: 0 });
            expect(await prisma.importedEntity.count({ where: { firstImportId: big.id, entityKind: 'WORK_ITEM' } })).toBe(BIG - REFUSED);
        });
    });

    describe('a small file', () => {
        const rows = [['Issue key', 'Summary', 'Status'], ['SML-1', 'First', 'Todo'], ['SML-2', 'Second', 'Todo'], ['SML-3', 'Third', 'Todo']];
        const mapping = () => mappingFor(intoNew('Small', 'SML'), KEYED);
        let first: WorkImportDto;

        it('a changed file updates what nobody touched, keeps what somebody edited and creates the new', async () => {
            first = await imported(await checked(rows, mapping()));
            const second = (await itemsOf(first.project!.id))[1]!;
            await updateWorkItem(owner, second.id, { title: 'Second, edited here' }, second.version);
            const changed = [rows[0]!, ['SML-1', 'First, changed', 'Todo'], ['SML-2', 'Second, changed', 'Todo'], rows[3]!, ['SML-4', 'Fourth', 'Todo']];
            const next = await checked(changed, mapping(), { previousImportId: first.id });
            expect(next.dryRun!.counts.WORK_ITEM).toEqual({ UPDATED: 1, KEPT_EDITED: 1, UNCHANGED: 1, CREATED: 1 });
            const done = await imported(next);
            expect(done.outcome!.counts).toEqual(next.dryRun!.counts);
            expect((await itemsOf(first.project!.id)).map((i) => [i.number, i.title])).toEqual([[1, 'First, changed'], [2, 'Second, edited here'], [3, 'Third'], [4, 'Fourth']]);

            // Undoing the second import takes back the one item it made.
            expect(await undone(done.id, 'SML')).toMatchObject({ status: 'UNDONE', undo: { deleted: 1, kept: 0, projectDeleted: false } });
            expect((await itemsOf(first.project!.id)).map((i) => i.number)).toEqual([1, 2, 3]);
        });

        it('an undo asks for the key, keeps what a person changed, and an import again makes the rest anew under their own numbers', async () => {
            const now = await getWorkImport(owner, first.id);
            expect(await reason(undoImport(owner, first.id, { confirmation: 'NOPE' }, now.version))).toBe('400 CONFIRMATION_MISMATCH');
            expect(await undone(first.id, 'sml')).toMatchObject({ status: 'UNDONE', undo: { deleted: 2, kept: 1, projectDeleted: false } });
            expect((await itemsOf(first.project!.id)).map((i) => i.number)).toEqual([2]);
            const again = await checked(rows, mapping(), { previousImportId: first.id });
            expect(again.dryRun!.counts.WORK_ITEM).toMatchObject({ CREATED: 2 });
            const remade = await imported(again);
            expect(remade.outcome!.counts).toEqual(again.dryRun!.counts);
            expect((await itemsOf(first.project!.id)).map((i) => i.number)).toEqual([1, 2, 3]);
        });

        it('undone whole, the project the import made goes too, and its next import makes it anew', async () => {
            const one = [['Summary'], ['Only one']];
            const made = await imported(await checked(one, mappingFor(intoNew('Alone', 'ALN'), TITLE)));
            expect(await undone(made.id, 'ALN')).toMatchObject({ undo: { deleted: 1, kept: 0, projectDeleted: true } });
            const again = await checked(one, mappingFor(intoNew('Alone', 'ALN'), TITLE));
            expect(again.dryRun!.counts).toEqual({ PROJECT: { CREATED: 1 }, WORK_ITEM: { CREATED: 1 } });
            expect((await imported(again)).outcome!.counts).toEqual(again.dryRun!.counts);
        });

        it('what an import writes, its undo deletes and its next import makes anew is due in the knowledge index, a chunk in one statement (6.5b2)', async () => {
            const file = [['Summary', 'Comment'], ...Array.from({ length: 12 }, (_, i) => [`Found by meaning ${i}`, i < 3 ? `a comment of six words ${i}` : ''])];
            const map = () => mappingFor(intoNew('Meaning', 'MNG'), [{ target: 'title' }, { target: 'comment' }]);
            const mark = jest.spyOn(KnowledgeSourceRepository, 'markDue');
            await withKnowledgeOpen(async () => {
                const written = async (made: WorkImportDto) => {
                    const items = (await itemsOf(made.project!.id)).map((i) => i.id);
                    const comments = await prisma.pmComment.findMany({ where: { workItemId: { in: items } }, select: { id: true } });
                    return { items, all: [...items, ...comments.map((c) => c.id)].sort() };
                };
                const due = async (items: string[]) => (await prisma.knowledgeSource.findMany({ where: { workItemId: { in: items }, dueAt: { not: null } } })).map((r) => r.commentId ?? r.workItemId).sort();
                const made = await imported(await checked(file, map()));
                const first = await written(made);
                expect(first.all).toHaveLength(15);
                expect(mark.mock.calls.length).toBeLessThanOrEqual(2);
                expect(await due(first.items)).toEqual(first.all);
                const settled = () => prisma.$executeRaw`UPDATE pm."KnowledgeSource" SET "dueAt" = NULL, "indexedAt" = now(), "revision" = 'test' WHERE "tenantId" = ${w.tenantId}`;
                await settled();
                await undone(made.id, 'MNG');
                expect(await due(first.items)).toEqual(first.all);
                await settled();
                const remade = await imported(await checked(file, map()));
                expect(remade.outcome!.counts.WORK_ITEM).toEqual({ CREATED: 12 });
                const second = await written(remade);
                expect(second.all).toHaveLength(15);
                expect(await due(second.items)).toEqual(second.all);
            });
        });

        it("into an existing project, the file's keys take new numbers and are still found by search", async () => {
            const last = (await itemsOf(w.projectId)).at(-1)?.number ?? 0;
            const run = await imported(await checked([['Issue key', 'Summary', 'Status'], ['OLD-5', 'Five', 'Todo'], ['OLD-6', 'Six', 'Todo']], mappingFor(intoPlatform(), KEYED)));
            expect(run.dryRun!.keys).toEqual({ kept: 0, renumbered: 0 });
            const made = (await itemsOf(w.projectId)).slice(-2);
            expect(made.map((i) => [i.number, i.title])).toEqual([[last + 1, 'Five'], [last + 2, 'Six']]);
            const { hits } = await searchWorkspace(owner, 'old-6');
            expect(hits.map((h) => h.id)).toEqual([made[1]!.id]);
        });

        it('writes a cell as plain text: no markup, no mention', async () => {
            const nasty = `<img src=x onerror=alert(1)> @[Mia](user:${w.users.member}) hello`;
            const run = await imported(await checked([['Summary', 'Description'], [`<b>Bold</b> title`, nasty]], mappingFor(intoPlatform(), [{ target: 'title' }, { target: 'description' }])));
            expect(run.outcome!.counts.WORK_ITEM).toEqual({ CREATED: 1 });
            const item = (await itemsOf(w.projectId)).at(-1)!;
            expect(item.title).toBe('Bold title');
            expect(await prisma.mention.count({ where: { tenantId: w.tenantId } })).toBe(0);
        });
    });

    it("an Asana project's export: its columns suggested, sub-tasks under the task their parent's name says, and what stays behind named with its count", async () => {
        const header = ['Task ID', 'Created At', 'Completed At', 'Last Modified', 'Name', 'Section/Column', 'Assignee', 'Assignee Email', 'Start Date', 'Due Date', 'Tags', 'Notes', 'Projects', 'Parent task', 'Blocked By (Dependencies)', 'Blocking (Dependencies)'];
        const task = (id: string, name: string, over: Partial<Record<string, string>> = {}) => header.map((h) => ({ 'Task ID': id, Name: name, 'Created At': '2026-11-02', 'Last Modified': '2026-11-20', Projects: 'Launch', ...over })[h] ?? '');
        // A sub-task may come before its parent in the file.
        const file = [
            header,
            task('1201', 'Print the leaflets', { 'Parent task': 'Leaflets', 'Blocked By (Dependencies)': 'Leaflets' }),
            task('1202', 'Leaflets', { 'Section/Column': 'Doing', Tags: 'print,autumn', Notes: 'Two languages', 'Due Date': '2026-12-01' }),
            task('1203', 'Review', {}),
            task('1204', 'Review', {}),
            task('1205', 'Collect the comments', { 'Parent task': 'Review' }),
        ];
        const imp = await upload(owner, csvOf(file));
        const run = await imported(await dryRun(owner, await setImportMapping(owner, imp.id, mappingFor(intoNew('Launch', 'ASA'), imp.suggested), imp.version)));
        expect(run.dryRun).toMatchObject({ notes: { PARENT_NOT_UNIQUE: 1 }, leftFields: [{ name: 'Last Modified', column: 4, count: 5 }, { name: 'Projects', column: 13, count: 5 }, { name: 'Blocked By (Dependencies)', column: 15, count: 1 }] });
        // The names are the file's: only the counts stand in the clear.
        expect(JSON.stringify((await prisma.workImport.findUniqueOrThrow({ where: { id: run.id }, select: { dryRunCountsJson: true } })).dryRunCountsJson)).not.toContain('Projects');
        expect(run.outcome!.counts).toEqual(run.dryRun!.counts);
        const items = await prisma.workItem.findMany({ where: { projectId: run.project!.id }, select: { title: true, dueDate: true, parent: { select: { title: true } }, labels: { select: { label: { select: { name: true } } } } }, orderBy: { number: 'asc' } });
        const byTitle = new Map(items.map((i) => [i.title, i]));
        expect([byTitle.get('Print the leaflets')!.parent?.title, byTitle.get('Collect the comments')!.parent]).toEqual(['Leaflets', null]);
        expect(byTitle.get('Leaflets')!.labels.map((l) => l.label.name).sort()).toEqual(['autumn', 'print']);
    });

    describe('people', () => {
        const rows = () => [['Summary', 'Assignee'], ['For the member', `member-${w.tenantId}@example.com`], ['For a stranger', 'stranger@example.invalid']];
        const columns: CsvMapping['columns'] = [{ target: 'title' }, { target: 'assignee' }];

        const set = (status: 'ACTIVE' | 'DEACTIVATED') => prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: w.users.member }, data: { status } });

        it('an exact address is a suggestion until confirmed, and nobody is told', async () => {
            const before = await prisma.notification.count({ where: { tenantId: w.tenantId } });
            let imp = await checked(rows(), mappingFor(intoPlatform(), columns));
            const people = await listImportPeople(owner, imp.id);
            expect(people.map((p) => [p.name, p.suggestedUserId, p.decided]).sort()).toEqual([[rows()[1]![1], w.users.member, false], ['stranger@example.invalid', null, false]]);
            // The form sends a suggestion as its reader's choice, so whoever may not be chosen any more is not suggested (8.1d).
            await set('DEACTIVATED');
            expect((await listImportPeople(owner, imp.id)).map((p) => [p.suggestedUserId, p.decided])).toEqual([[null, false], [null, false]]);
            await set('ACTIVE');
            const stored = await prisma.$queryRaw<Array<{ id: string; name: string }>>`SELECT "sourceUserId" AS "id", "displayNameEncrypted" AS "name" FROM "pm"."ImportPersonMatch" WHERE "workImportId" = ${imp.id}`;
            expect(stored.filter((p) => p.id.includes('@') || !/^v[12]:/.test(p.name))).toEqual([]);
            expect(await reason(startImport(owner, imp.id, imp.version))).toBe('409 PEOPLE_UNDECIDED');
            const decide = (userId: string | null) => setImportPeople(owner, imp.id, people.map((p) => ({ sourceUserId: p.sourceUserId, userId: p.suggestedUserId ? userId : null })), imp.version);
            expect(await reason(decide('nobody-here'))).toBe('400 NOT_A_MEMBER');
            imp = await decide(w.users.member!);
            imp = await imported(await dryRun(owner, imp));
            expect(imp.status).toBe('COMPLETED');
            expect((await itemsOf(w.projectId)).slice(-2).map((i) => i.assigneeId)).toEqual([w.users.member, null]);
            // The one bell is the import's own end.
            expect(await prisma.notification.count({ where: { tenantId: w.tenantId } })).toBe(before + 1);
        });

        it('a match that stands is saved again with somebody deactivated since, and they are matched to nobody new (8.1d)', async () => {
            const imp = await checked(rows(), mappingFor(intoPlatform(), columns));
            const [known, stranger] = (await listImportPeople(owner, imp.id)).sort((a, b) => Number(b.suggestedUserId !== null) - Number(a.suggestedUserId !== null));
            const save = (strangerIs: string | null, version: number) =>
                setImportPeople(owner, imp.id, [{ sourceUserId: known!.sourceUserId, userId: w.users.member! }, { sourceUserId: stranger!.sourceUserId, userId: strangerIs }], version);
            const first = await save(null, imp.version);
            await set('DEACTIVATED');
            try {
                const again = await save(null, first.version);
                expect((await listImportPeople(owner, imp.id)).map((p) => p.matchedUserId).filter(Boolean)).toEqual([w.users.member]);
                expect(await reason(save(w.users.member!, again.version))).toBe('400 NOT_A_MEMBER');
                await cancelImport(owner, imp.id, again.version);
            } finally {
                await set('ACTIVE');
            }
        });

        /** What a member's removal and an import again ask for: an item of theirs, and their membership (#6908). */
        it.each<[string, ...string[][]]>([
            ['changes an item of theirs', ['LVG-1', 'First, changed', 'LEAVER', '', '']],
            ['comments on one', ['LVG-1', 'First', 'LEAVER', '', 'A word']],
            ['puts an item under one', ['LVG-1', 'First', 'LEAVER', '', ''], ['LVG-9', 'New', 'LEAVER', 'LVG-1', '']],
        ])('that %s while they are removed takes its turn, and they are gone after it', async (what, ...rows) => {
            const key = `leaver${what.length}`;
            await w.addMember(key, 'EDITOR');
            const head = ['Issue key', 'Summary', 'Assignee', 'Parent', 'Comment'];
            const theirs = (r: string[]) => r.map((v) => (v === 'LEAVER' ? `${key}-${w.tenantId}@example.com` : v));
            const mapping = mappingFor(intoNew(`Leaving ${what.length}`, `LV${what.length}`), [{ target: 'sourceKey' }, { target: 'title' }, { target: 'assignee' }, { target: 'parent' }, { target: 'comment' }]);
            const ready = async (rows: string[][], previousImportId?: string) => {
                const imp = await checked([head, ...rows.map(theirs)], mapping, { previousImportId });
                const people = await listImportPeople(owner, imp.id);
                return dryRun(owner, await setImportPeople(owner, imp.id, people.map((p) => ({ sourceUserId: p.sourceUserId, userId: w.users[key]! })), imp.version));
            };
            const first = await imported(await ready([['LVG-1', 'First', 'LEAVER', '', '']]));
            const again = await ready(rows, first.id);
            await startImport(owner, again.id, again.version);
            await runChunks(again.id, 1);
            const [named] = stopAt(PmMemberRepository, 'lockActiveUserIds', ['after']);
            const writes = outcomeOf(chunk(again.id));
            await reaches(named!, writes);
            const { id: membershipId } = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: w.tenantId, userId: w.users[key]! } });
            const removal = outcomeOf(removeTenantMember(owner, { membershipId }));
            await untilWaiting(prisma, 1);
            named!.goOn();
            expect([await writes, await removal]).toEqual(['done', 'done']);
            expect((await runChunks(again.id)).status).toBe('COMPLETED');
            expect((await itemsOf(first.project!.id)).map((i) => i.assigneeId)).toEqual(rows.map(() => null));
        });

        it('stops when the person it acts for has left the workspace', async () => {
            const imp = await checked([['Summary'], ['Never written']], mappingFor(intoPlatform(), TITLE), { ctx: w.as('admin') });
            await startImport(w.as('admin'), imp.id, imp.version);
            await prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: w.users.admin }, data: { status: 'DEACTIVATED' } });
            await chunk(imp.id);
            const failed = await getWorkImport(owner, imp.id);
            expect(failed).toMatchObject({ status: 'FAILED', failureCode: 'IMPORTER_GONE', viewer: { resume: true } });
            await prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: w.users.admin }, data: { status: 'ACTIVE' } });
            // Another administrator takes it over.
            expect((await runChunks((await resumeImport(owner, failed.id, failed.version)).id)).status).toBe('COMPLETED');
        });

        it('is refused to a member, and to an agent or a key acting for an owner', async () => {
            expect(await reason(listWorkImports(w.as('member')))).toBe('403 PM_ADMIN_MANAGE_REQUIRED');
            expect(await reason(listWorkImports({ ...owner, apiKeyId: 'key-1' }))).toBe('403 NOT_A_PERSON');
        });
    });

    describe('the file', () => {
        it('that arrives short, too long or not as a table is refused, and nothing is kept', async () => {
            const text = 'Title\nx\n';
            expect(await reason(upload(owner, text, { declaredBytes: text.length + 1 }))).toBe('400 IMPORT_CSV_FILE_INCOMPLETE');
            expect(await reason(upload(owner, text, { declaredBytes: 11 * 1024 * 1024 }))).toBe('400 IMPORT_CSV_FILE_TOO_LARGE');
            expect(await reason(upload(owner, 'Title\n"never closed\n'))).toBe('400 IMPORT_CSV_UNTERMINATED_QUOTE');
            expect(await reason(upload(owner, 'Title\n'))).toBe('400 IMPORT_CSV_NO_ROWS');
            expect(waitingFiles()).toEqual([]);
        });

        it('left waiting for 30 days is deleted with its import, and with its workspace', async () => {
            const left = await upload(owner, 'Title\nx\n');
            expect(waitingFiles()).toHaveLength(1);
            await pmTenantPurgeHook.beforePurge!(w.tenantId);
            expect(waitingFiles()).toEqual([]);
            const abandoned = await purgeStagedImports(system, new Date(Date.now() + 31 * DAY_MS));
            expect(abandoned.abandoned).toBe(1);
            expect((await getWorkImport(owner, left.id)).status).toBe('CANCELLED');
        });

        it('a stale version is a conflict', async () => {
            const imp = await upload(owner, 'Title\nx\n');
            await setImportMapping(owner, imp.id, mappingFor(intoPlatform(), TITLE), imp.version);
            expect(await reason(requestDryRun(owner, imp.id, imp.version))).toBe('409 VERSION_CONFLICT');
        });
    });

    it('keeps the audit chain whole', async () => {
        expect((await verifyAuditChain(w.tenantId)).valid).toBe(true);
    });
});
