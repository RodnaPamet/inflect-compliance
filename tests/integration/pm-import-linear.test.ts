/**
 * Linear imports, end to end on a real database against a fake Linear (Islestone
 * module A40a; Islestone's owner decisions 719 to 736, its sub-phase 5.5c). The
 * workspace is `tests/fixtures/pm-import/linear-workspace.ts`, served where
 * `safeFetch` stands, so no test reaches a real host; the jobs run as the worker
 * runs them, the queue replaced by a recorder. What the run shares with Jira's is
 * held by `pm-import-jira.test.ts`; here is what Linear's own reading makes of it:
 *
 *   - a key is checked, kept encrypted and shown by its last four characters;
 *   - the dry run reads the team a page at a time (a throttled page waits), writes
 *     nothing, and counts what the import then does;
 *   - the items, the cycle, the milestone, the labels, the links, the comments, the
 *     history and the files are what Linear held;
 *   - an import again changes nothing, and an undo deletes what was made;
 *   - a key refused, a part of an answer and a closed switch stop it.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import type { PrismaClient } from '@prisma/client';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-import-linear-'));
// Platform's local store reads its root once, when it is loaded.
process.env.FILE_STORAGE_ROOT = path.join(ROOT, 'store');
process.env.PM_FILE_UPLOAD_STAGING_PATH = path.join(ROOT, 'staging');

const mockQueued: Array<{ name: string; data: Record<string, unknown>; opts?: { jobId?: string; delay?: number } }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: async (name: string, data: Record<string, unknown>, opts?: { jobId?: string; delay?: number }) => {
        mockQueued.push({ name, data, opts });
        return { id: `job-${mockQueued.length}` };
    },
}));

// Every request the import sends goes to the fake Linear; nothing else is reachable.
const mockLinear: { current: { safeFetch(url: string, init?: RequestInit): Promise<Response> } | null } = { current: null };
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    ...jest.requireActual('@/app-layer/automation/webhook-safety'),
    safeFetch: (url: string, init?: RequestInit) => {
        if (!mockLinear.current) throw new Error('no fake Linear installed');
        return mockLinear.current.safeFetch(url, init);
    },
}));

import { connectLinearSource, createLinearImport } from '@/app-layer/usecases/pm/import-linear-source';
import { processImportDryRun, processImportUndo, processImportWrite } from '@/app-layer/usecases/pm/import-run';
import { readImportSourceCatalogue, removeImportSource } from '@/app-layer/usecases/pm/import-source';
import { listImportedChanges } from '@/app-layer/usecases/pm/imported-change';
import { getWorkImport, listImportEntities, listImportPeople, requestDryRun, setImportMapping, setImportPeople, startImport, undoImport } from '@/app-layer/usecases/pm/work-import';
import { resetScannerHealthForTests } from '@/lib/pm/files/scanner';
import { LinearMappingSchema, suggestLinearStatuses, type LinearMapping } from '@/lib/pm/import/linear-mapping';
import type { WorkImportDto } from '@/lib/pm/import/types';
import { resetStorageProvider } from '@/lib/storage';

import { buildLinearWorkspace, type LinearFixture } from '../fixtures/pm-import/linear-workspace';
import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { FakeLinear } from '../helpers/pm-fake-linear';
import { LocalClamd } from '../helpers/pm-files-clamd';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(240_000);

const ENV = ['PM_IMPORTS', 'PM_IMPORT_JIRA', 'PM_IMPORT_LINEAR', 'PM_FILES', 'STORAGE_PROVIDER', 'CLAMAV_HOST'] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

describeFn('Linear imports into the PM module', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-linear');
    const clamd = new LocalClamd();
    let fixture: LinearFixture;
    let fake: FakeLinear;
    let sourceId = '';
    let imp: WorkImportDto;

    beforeAll(async () => {
        process.env.PM_IMPORTS = '1';
        process.env.PM_IMPORT_LINEAR = '1';
        delete process.env.PM_IMPORT_JIRA;
        process.env.PM_FILES = '1';
        process.env.STORAGE_PROVIDER = 'local';
        process.env.CLAMAV_HOST = `127.0.0.1:${await clamd.start()}`;
        resetScannerHealthForTests();
        resetStorageProvider();
        await w.open();
        process.env.MODULE_PREVIEW_PM_TENANTS = w.tenantId;
        fixture = buildLinearWorkspace(45, [`owner-${w.tenantId}@example.com`, 'stranger@example.invalid']);
        fake = new FakeLinear(fixture);
        mockLinear.current = fake;
    });
    afterAll(async () => {
        mockLinear.current = null;
        await clamd.stop();
        const { tenantId } = w;
        await prisma.tenant.updateMany({ where: { id: tenantId }, data: { deletedAt: new Date() } });
        await prisma.workItem.deleteMany({ where: { tenantId } });
        await prisma.fileUpload.deleteMany({ where: { tenantId } });
        await prisma.storedFile.deleteMany({ where: { tenantId } });
        await prisma.storedFileRemoval.deleteMany({ where: { tenantId } });
        await w.close();
        for (const k of ENV) {
            if (saved[k] === undefined) delete process.env[k];
            else process.env[k] = saved[k];
        }
        resetStorageProvider();
        fs.rmSync(ROOT, { recursive: true, force: true });
    });

    const reason = async (p: Promise<unknown>) =>
        p.then(
            () => 'fulfilled',
            (err: { status?: number; details?: { reason?: string } }) => `${err.status} ${err.details?.reason}`,
        );

    async function mappingFor(i: WorkImportDto): Promise<LinearMapping> {
        const states = (await prisma.workflowState.findMany({ where: { tenantId: w.tenantId, teamId: w.teamId, archivedAt: null }, orderBy: { sortKey: 'asc' } })).map((s) => ({ id: s.id, name: s.name, category: s.category }));
        return LinearMappingSchema.parse({
            version: 1,
            kind: 'linear',
            target: { kind: 'new', teamId: w.teamId, name: 'Alpine', keyPrefix: 'ALP' },
            statuses: suggestLinearStatuses(i.linear!.catalogue.statuses, states),
            defaultTypeId: w.typeId,
        });
    }
    async function dryRun(i: WorkImportDto): Promise<WorkImportDto> {
        await requestDryRun(w.as('owner'), i.id, i.version);
        let outcome = '';
        for (let n = 0; n < 10 && outcome !== 'done' && outcome !== 'failed'; n++) outcome = (await processImportDryRun({ tenantId: w.tenantId, importId: i.id })).outcome;
        return getWorkImport(w.as('owner'), i.id);
    }
    /** Everybody the import suggests, the rest nobody; then the dry run a decision asks for. */
    async function peopled(i: WorkImportDto): Promise<WorkImportDto> {
        const people = await listImportPeople(w.as('owner'), i.id);
        if (people.every((p) => p.decided)) return i;
        return dryRun(await setImportPeople(w.as('owner'), i.id, people.map((p) => ({ sourceUserId: p.sourceUserId, userId: p.suggestedUserId })), i.version));
    }
    async function run(i: WorkImportDto): Promise<WorkImportDto> {
        await startImport(w.as('owner'), i.id, i.version);
        for (let n = 0; n < 100; n++) {
            const { status, cursorJson } = await prisma.workImport.findUniqueOrThrow({ where: { id: i.id }, select: { status: true, cursorJson: true } });
            if (status !== 'IMPORTING') break;
            const cursor = cursorJson as { phase?: string; ordinal?: number } | null;
            await processImportWrite({ tenantId: w.tenantId, importId: i.id, ordinal: cursor?.phase === 'items' ? (cursor.ordinal ?? 0) : -1 });
        }
        return getWorkImport(w.as('owner'), i.id);
    }

    it('refuses a key Linear refuses and a person who does not import; keeps a good one encrypted', async () => {
        const owner = w.as('owner');
        expect([await reason(connectLinearSource(owner, { token: 'lin_api_wrong' })), await reason(connectLinearSource(w.as('member'), { token: fixture.apiKey }))]).toEqual(['400 SOURCE_REFUSED', '403 PM_ADMIN_MANAGE_REQUIRED']);
        expect(await prisma.importSource.count({ where: { tenantId: w.tenantId } })).toBe(0);
        const dto = await connectLinearSource(owner, { token: fixture.apiKey });
        sourceId = dto.id;
        expect(dto).toMatchObject({ kind: 'LINEAR', site: 'linear.app/alpine-works', label: 'Alpine Works', credentialHint: 'wxyz', refused: false });
        const [row] = await prisma.$queryRaw<Array<{ credential: string; workspace: string }>>`SELECT "credentialEncrypted" AS credential, "sourceWorkspaceId" AS workspace FROM "pm"."ImportSource" WHERE "id" = ${dto.id}`;
        expect([row!.workspace, /^v[12]:/.test(row!.credential), row!.credential.includes(fixture.apiKey)]).toEqual(['org1', true, false]);
        expect((await connectLinearSource(owner, { token: fixture.apiKey })).id).toBe(dto.id);
        expect((await readImportSourceCatalogue(owner, dto.id)).projects.map((p) => p.key)).toEqual(['ALP', 'OTH']);
        const audit = JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: w.tenantId, entity: 'ImportSource' } }));
        expect([audit.includes('IMPORT_SOURCE_CONNECTED'), audit.includes(fixture.apiKey)]).toEqual([true, false]);
    });

    it('reads the team a page at a time, a throttled page again after its wait, and counts what the import will do', async () => {
        const owner = w.as('owner');
        expect(await reason(createLinearImport(owner, { sourceId, teamId: 'team-none' }))).toBe('400 SOURCE_NOT_FOUND');
        imp = await createLinearImport(owner, { sourceId, teamId: 'team-alp' });
        expect([imp.sourceKind, imp.jira, imp.linear!.catalogue.team.key]).toEqual(['LINEAR', null, 'ALP']);
        expect(await reason(requestDryRun(owner, imp.id, imp.version))).toBe('409 MAPPING_MISSING');
        const mapping = await mappingFor(imp);
        expect(await reason(setImportMapping(owner, imp.id, { ...mapping, statuses: { nope: w.states.UNSTARTED } }, imp.version))).toBe('400 MAPPING_INVALID');
        imp = await setImportMapping(owner, imp.id, mapping, imp.version);

        fake.throttle = 1;
        fake.throttleOn = /^Issues$/;
        await requestDryRun(owner, imp.id, imp.version);
        mockQueued.length = 0;
        expect((await processImportDryRun({ tenantId: w.tenantId, importId: imp.id })).outcome).toBe('waiting');
        expect(mockQueued.map((q) => [q.name, q.opts?.delay])).toEqual([['pm-import-dry-run', 9_000]]);
        expect((await processImportDryRun({ tenantId: w.tenantId, importId: imp.id })).outcome).toBe('done');
        expect(await prisma.workItem.count({ where: { tenantId: w.tenantId } })).toBe(0);

        const people = await listImportPeople(owner, imp.id);
        expect(people.map((p) => [p.name, p.suggestedUserId]).sort()).toEqual([
            ['Ana', w.users.owner],
            ['Ben', null],
        ]);
        const read = fake.count(/^Issues$/);
        imp = await peopled(await getWorkImport(owner, imp.id));
        // Planned again from the staged copy: Linear is not read again.
        expect(fake.count(/^Issues$/)).toBe(read);

        expect(imp.dryRun).toMatchObject({
            rows: 44,
            counts: {
                PROJECT: { CREATED: 1 },
                CYCLE: { CREATED: 1 },
                MILESTONE: { CREATED: 1 },
                // bug, "Area: API", "Milestone: Beta" and "Cycle: Winter".
                LABEL: { CREATED: 4 },
                WORK_ITEM: { CREATED: 44 },
                COMMENT: { CREATED: 13 },
                // One Blocks and two Relates; back to front, and to another team's issue, refused.
                RELATION: { CREATED: 3, REFUSED: 2 },
                ATTACHMENT: { CREATED: 2, REFUSED: 2 },
            },
            refused: { WOULD_CYCLE: 1, LINK_OUTSIDE_IMPORT: 1, FILE_UNAVAILABLE: 1, FILE_EMPTY: 1 },
            notes: { PARENT_NOT_FOUND: 1 },
            keys: { kept: 44, renumbered: 0 },
            changes: 5,
            attachmentBytes: 34,
            blocking: 0,
        });
        expect(imp.dryRun!.notImported).toEqual({ comments: 0, reactions: 2, external: 2, trashed: 1, initiatives: 2, links: 1, estimates: 1, hidden: 0 });
        expect((await listImportEntities(owner, imp.id, { outcome: 'PLANNED_REFUSED' })).rows.map((r) => `${r.code} ${r.title}`).sort()).toEqual(
            ['FILE_EMPTY file', 'FILE_UNAVAILABLE notes', 'LINK_OUTSIDE_IMPORT Blocks: OTH-1 → ALP-5', 'WOULD_CYCLE Blocks: ALP-2 → ALP-3'].sort(),
        );
    });

    it("imports what the dry run counted: the items, the cycle, the milestone, the links, the history and the files", async () => {
        const { tenantId } = w;
        fake.throttle = 1;
        fake.throttleOn = /uploads\.linear\.app/;
        imp = await run(imp);
        expect(imp).toMatchObject({ status: 'COMPLETED', failureCode: null });
        expect(imp.outcome!.counts).toEqual(imp.dryRun!.counts);
        expect(imp.outcome!.refused).toEqual(imp.dryRun!.refused);

        const projectId = imp.project!.id;
        const items = await prisma.workItem.findMany({ where: { tenantId, projectId, deletedAt: null }, include: { cycle: true, milestone: true } });
        const n = new Map(items.map((i) => [i.number, i]));
        expect([items.length, n.has(7)]).toEqual([44, false]);
        expect([1, 2, 3, 4, 6].map((k) => n.get(k)!.stateCategory)).toEqual(['STARTED', 'UNSTARTED', 'DONE', 'CANCELLED', 'DONE']);
        expect([n.get(1)!.priority, n.get(1)!.assigneeId, n.get(1)!.cycle?.name, n.get(1)!.milestone?.name]).toEqual(['URGENT', w.users.owner, 'Cycle 12', 'Launch']);
        expect([n.get(2)!.parentId, n.get(5)!.parentId]).toEqual([n.get(1)!.id, null]);
        expect((await prisma.label.findMany({ where: { tenantId }, select: { name: true } })).map((l) => l.name).sort()).toEqual(['Area: API', 'Cycle: Winter', 'Milestone: Beta', 'bug']);
        const relations = await prisma.workItemRelation.groupBy({ by: ['type'], where: { tenantId }, _count: true });
        expect(Object.fromEntries(relations.map((r) => [r.type, r._count]))).toEqual({ BLOCKS: 1, RELATES: 2 });
        const files = await prisma.storedFile.findMany({ where: { tenantId }, select: { byteCount: true } });
        expect(files.map((f) => Number(f.byteCount)).sort((a, b) => a - b)).toEqual([14, 20]);
        const { changes, source } = await listImportedChanges(w.as('member'), n.get(1)!.id);
        expect([changes.map((c) => c.field), source]).toEqual([['priority', 'description', 'status', 'labels'], { sourceKind: 'LINEAR', sourceKey: 'ALP-1' }]);
    });

    it('sends the key to Linear alone: its API and its own files', () => {
        expect([...new Set(fake.requests.map((r) => r.host))].sort()).toEqual(['api.linear.app', 'uploads.linear.app']);
    });

    it('changes nothing when imported again, and an undo deletes what it made', async () => {
        const owner = w.as('owner');
        const team = (teamId: string) => createLinearImport(owner, { sourceId, teamId, previousImportId: imp.id });
        expect(await reason(team('team-oth'))).toBe('409 NOT_IMPORTABLE_AGAIN');
        let again = await team('team-alp');
        expect(again.linear!.mapping).toEqual(imp.linear!.mapping);
        again = await run(await peopled(await dryRun(again)));
        expect(again.status).toBe('COMPLETED');
        expect(again.outcome!.counts).toEqual(again.dryRun!.counts);
        expect(again.outcome!.counts.WORK_ITEM).toEqual({ UNCHANGED: 44 });
        expect(await prisma.workItem.count({ where: { tenantId: w.tenantId, deletedAt: null } })).toBe(44);

        await undoImport(owner, imp.id, { confirmation: 'ALP' }, (await getWorkImport(owner, imp.id)).version);
        for (let n = 0; n < 20 && (await processImportUndo({ tenantId: w.tenantId, importId: imp.id })).outcome === 'next'; n++);
        expect((await getWorkImport(owner, imp.id)).status).toBe('UNDONE');
        expect(await prisma.workItem.count({ where: { tenantId: w.tenantId, deletedAt: null } })).toBe(0);
    });

    it('stops with its code on a part of an answer and on a key refused since, keeping what was read', async () => {
        const owner = w.as('owner');
        const made = await createLinearImport(owner, { sourceId, teamId: 'team-alp' });
        const one = await setImportMapping(owner, made.id, await mappingFor(made), made.version);
        fake.failOn = { pattern: /^Issues$/, code: 'INTERNAL_SERVER_ERROR' };
        expect((await dryRun(one)).failureCode).toBe('SOURCE_UNREADABLE');
        fake.failOn = { pattern: /^Issues$/, code: 'AUTHENTICATION_ERROR', status: 400 };
        expect((await dryRun(await getWorkImport(owner, one.id))).failureCode).toBe('SOURCE_REFUSED');
        expect((await prisma.importSource.findUniqueOrThrow({ where: { id: sourceId } })).refusedAt).not.toBeNull();
        fake.failOn = null;
        expect((await dryRun(await getWorkImport(owner, one.id))).status).toBe('CHECKED');
    });

    it('is a 404 while Linear is closed, its source still removable', async () => {
        const owner = w.as('owner');
        process.env.PM_IMPORT_LINEAR = '0';
        try {
            expect([await reason(createLinearImport(owner, { sourceId, teamId: 'team-alp' })), await reason(readImportSourceCatalogue(owner, sourceId)), await reason(connectLinearSource(owner, { token: fixture.apiKey }))]).toEqual(['404 undefined', '404 undefined', '404 undefined']);
            expect(await removeImportSource(owner, sourceId)).toEqual({ removed: true });
        } finally {
            process.env.PM_IMPORT_LINEAR = '1';
        }
        expect(await reason(readImportSourceCatalogue(owner, sourceId))).toBe('404 undefined');
    });
});
