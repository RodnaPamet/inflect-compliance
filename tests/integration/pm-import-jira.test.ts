/**
 * Jira Cloud imports, end to end on a real database against a fake Jira site
 * (Islestone module A39d; Islestone's `tests/integration/import-jira.test.ts`,
 * sub-phase 5.5b, same licensor; its owner decisions 719 to 736). The site is
 * `tests/fixtures/pm-import/jira-site.ts`, served where `safeFetch` stands, so no
 * test reaches a real host; the jobs run as the worker runs them, the queue
 * replaced by a recorder:
 *
 *   - connecting checks the site and the token, on the site or on Atlassian's
 *     gateway, stores neither in clear, and a refused token stores nothing;
 *   - the dry run reads the site a page at a time (a throttled page waits and is
 *     read again) and writes nothing; its counts are the import's, kind by kind,
 *     outcome by outcome, every refused row by its code;
 *   - attachments come through the one media hop without the credential, are
 *     checked for malware like any upload, and ring nobody;
 *   - an import again changes nothing, an undo deletes what the import made and
 *     another import restores it;
 *   - a refused credential, an unreadable answer, a redirect elsewhere and a
 *     removed source each stop the import with their code.
 *
 * `JIRA_FIXTURE_ISSUES` sets the site's size (500 unless set).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import type { PrismaClient } from '@prisma/client';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-import-jira-'));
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

// Every request the import sends goes to the fake site; nothing else is reachable.
const mockJira: { current: { safeFetch(url: string, init?: RequestInit): Promise<Response> } | null } = { current: null };
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    ...jest.requireActual('@/app-layer/automation/webhook-safety'),
    safeFetch: (url: string, init?: RequestInit) => {
        if (!mockJira.current) throw new Error('no fake Jira installed');
        return mockJira.current.safeFetch(url, init);
    },
}));

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { checkUpload } from '@/app-layer/usecases/pm/file-check';
import { processImportDryRun, processImportUndo, processImportWrite } from '@/app-layer/usecases/pm/import-run';
import { connectJiraSource, createJiraImport, listImportSources, readImportSourceCatalogue, removeImportSource } from '@/app-layer/usecases/pm/import-source';
import { listImportedChanges } from '@/app-layer/usecases/pm/imported-change';
import { getWorkImport, listImportEntities, listImportPeople, refusedRowsCsv, requestDryRun, resumeImport, setImportMapping, setImportPeople, startImport, stopImport, undoImport } from '@/app-layer/usecases/pm/work-import';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { verifyAuditChain } from '@/lib/audit';
import { resetScannerHealthForTests } from '@/lib/pm/files/scanner';
import { suggestJiraLinks, suggestJiraPriorities, suggestJiraStatuses, suggestJiraTypes, type JiraMapping } from '@/lib/pm/import/jira-mapping';
import type { WorkImportDto } from '@/lib/pm/import/types';
import { resetStorageProvider } from '@/lib/storage';

import { buildJiraSite, expectedJira, jiraFixtureSize, LEFT_FIELD, LINK, type JiraFixtureSite } from '../fixtures/pm-import/jira-site';
import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { FakeJiraSite } from '../helpers/pm-fake-jira';
import { LocalClamd } from '../helpers/pm-files-clamd';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const N = jiraFixtureSize(process.env.JIRA_FIXTURE_ISSUES ?? '500');
jest.setTimeout(Math.max(240_000, N * 400));

const ENV = ['PM_IMPORTS', 'PM_IMPORT_JIRA', 'PM_FILES', 'STORAGE_PROVIDER', 'CLAMAV_HOST'] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

describeFn('Jira Cloud imports into the PM module', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-jira');
    const small = new PmAnalyticsWorld(prismaTestClient(), 'pm-jira-s');
    const clamd = new LocalClamd();
    const want = expectedJira(N);
    let site: JiraFixtureSite;
    let fake: FakeJiraSite;
    let sourceId = '';
    let imp: WorkImportDto;

    const emailOf = (world: PmAnalyticsWorld, key: string) => `${key}-${world.tenantId}@example.com`;

    beforeAll(async () => {
        process.env.PM_IMPORTS = '1';
        process.env.PM_IMPORT_JIRA = '1';
        process.env.PM_FILES = '1';
        process.env.STORAGE_PROVIDER = 'local';
        process.env.CLAMAV_HOST = `127.0.0.1:${await clamd.start()}`;
        resetScannerHealthForTests();
        resetStorageProvider();
        await small.open();
        await w.open();
        process.env.MODULE_PREVIEW_PM_TENANTS = `${w.tenantId},${small.tenantId}`;
        site = buildJiraSite(N, { emails: [emailOf(w, 'owner'), emailOf(w, 'member'), 'stranger@example.invalid'] });
        fake = new FakeJiraSite(site);
        mockJira.current = fake;
    });
    afterAll(async () => {
        mockJira.current = null;
        await clamd.stop();
        for (const world of [w, small]) {
            const { tenantId } = world;
            await prisma.tenant.updateMany({ where: { id: tenantId }, data: { deletedAt: new Date() } });
            await prisma.workItem.deleteMany({ where: { tenantId } });
            await prisma.fileUpload.deleteMany({ where: { tenantId } });
            await prisma.storedFile.deleteMany({ where: { tenantId } });
            await prisma.storedFileRemoval.deleteMany({ where: { tenantId } });
        }
        await w.close();
        await small.close();
        for (const k of ENV) {
            if (saved[k] === undefined) delete process.env[k];
            else process.env[k] = saved[k];
        }
        resetStorageProvider();
        fs.rmSync(ROOT, { recursive: true, force: true });
    });
    afterEach(() => {
        mockJira.current = fake;
    });

    const reason = async (p: Promise<unknown>) =>
        p.then(
            () => 'fulfilled',
            (err: { status?: number; details?: { reason?: string } }) => `${err.status} ${err.details?.reason}`,
        );

    async function mappingFor(world: PmAnalyticsWorld, i: WorkImportDto, target: JiraMapping['target']): Promise<JiraMapping> {
        const cat = i.jira!.catalogue;
        const states = (await prisma.workflowState.findMany({ where: { tenantId: world.tenantId, teamId: world.teamId, archivedAt: null }, orderBy: { sortKey: 'asc' } })).map((s) => ({ id: s.id, name: s.name, category: s.category }));
        const types = (await listWorkItemTypes(world.as('owner'))).map((t) => ({ id: t.id, name: t.name }));
        return {
            version: 1,
            kind: 'jira',
            target,
            statuses: suggestJiraStatuses(cat.statuses, states),
            types: suggestJiraTypes(cat.types, types),
            defaultTypeId: world.typeId,
            priorities: suggestJiraPriorities(cat.priorities),
            // Clones are not imported; Duplicate is read as Relates, as suggested.
            links: { ...suggestJiraLinks(cat.linkTypes), [LINK.cloners]: 'ignore' },
            defaults: {},
        };
    }

    /** The dry run's jobs, until one of them ends the reading. */
    async function dryRun(world: PmAnalyticsWorld, i: WorkImportDto, opts: { fresh?: boolean } = {}): Promise<WorkImportDto> {
        await requestDryRun(world.as('owner'), i.id, i.version, opts);
        let outcome = '';
        for (let n = 0; n < 20 && outcome !== 'done' && outcome !== 'failed'; n++) outcome = (await processImportDryRun({ tenantId: world.tenantId, importId: i.id })).outcome;
        return getWorkImport(world.as('owner'), i.id);
    }
    /** Everybody the import suggests, the rest nobody; then the dry run a decision asks for. */
    async function peopled(world: PmAnalyticsWorld, i: WorkImportDto): Promise<WorkImportDto> {
        const people = await listImportPeople(world.as('owner'), i.id);
        if (people.every((p) => p.decided)) return i;
        return dryRun(world, await setImportPeople(world.as('owner'), i.id, people.map((p) => ({ sourceUserId: p.sourceUserId, userId: p.matchedUserId ?? p.suggestedUserId })), i.version));
    }
    async function runChunks(world: PmAnalyticsWorld, id: string, most = 10_000): Promise<WorkImportDto> {
        for (let n = 0; n < most; n++) {
            const { status, cursorJson } = await prisma.workImport.findUniqueOrThrow({ where: { id }, select: { status: true, cursorJson: true } });
            if (status !== 'IMPORTING') break;
            const cursor = cursorJson as { phase?: string; ordinal?: number } | null;
            await processImportWrite({ tenantId: world.tenantId, importId: id, ordinal: cursor?.phase === 'items' ? (cursor.ordinal ?? 0) : -1 });
        }
        return getWorkImport(world.as('owner'), id);
    }

    // ─── Connecting ──────────────────────────────────────────────────────────

    it('refuses a site that is no Jira Cloud site, a token Jira refuses and a person who does not import, and stores nothing', async () => {
        const owner = w.as('owner');
        const credential = { email: site.email, token: site.token };
        expect([
            await reason(connectJiraSource(owner, { site: 'jira.example.com', ...credential })),
            await reason(connectJiraSource(owner, { site: site.site, email: site.email, token: 'wrong-token' })),
            await reason(connectJiraSource(w.as('member'), { site: site.site, ...credential })),
        ]).toEqual(['400 SITE_INVALID', '400 SOURCE_REFUSED', '403 PM_ADMIN_MANAGE_REQUIRED']);
        expect(await prisma.importSource.count({ where: { tenantId: w.tenantId } })).toBe(0);
        expect([...new Set(fake.requests.map((r) => new URL(r.url).hostname))].filter((h) => h !== site.site && h !== 'api.atlassian.com')).toEqual([]);
    });

    it('connects with a token on the site, kept encrypted and shown by its last four characters', async () => {
        const dto = await connectJiraSource(w.as('owner'), { site: `https://${site.site.toUpperCase()}/`, email: site.email, token: site.token });
        sourceId = dto.id;
        expect(dto).toMatchObject({ kind: 'JIRA', site: site.site, credentialHint: site.token.slice(-4), refused: false });
        const row = await prisma.$queryRaw<Array<{ credential: string; workspace: string }>>`SELECT "credentialEncrypted" AS credential, "sourceWorkspaceId" AS workspace FROM "pm"."ImportSource" WHERE "id" = ${dto.id}`;
        expect(row[0]!.workspace).toBe(site.cloudId);
        expect(row[0]!.credential).toMatch(/^v[12]:/);
        expect(row[0]!.credential).not.toContain(site.token);
        // The site connected again is one source, with the new token.
        expect((await connectJiraSource(w.as('owner'), { site: site.site, email: site.email, token: site.token })).id).toBe(dto.id);
        expect((await listImportSources(w.as('owner'))).map((s) => s.id)).toEqual([dto.id]);
        expect((await readImportSourceCatalogue(w.as('owner'), dto.id)).projects.map((p) => p.key)).toEqual(['ALP', 'OTH']);
        // Neither the token nor the account reached the audit trail.
        const audit = JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: w.tenantId, entity: 'ImportSource' } }));
        expect([audit.includes('IMPORT_SOURCE_CONNECTED'), audit.includes(site.token), audit.includes(site.email)]).toEqual([true, false, false]);
    });

    // ─── The dry run and the import ──────────────────────────────────────────

    it('reads the project a page at a time, a throttled page again after its wait, and counts what the import will do', async () => {
        const owner = w.as('owner');
        imp = await createJiraImport(owner, { sourceId, projectKey: 'ALP' });
        expect(imp.status).toBe('MAPPING');
        expect(imp.jira!.catalogue.fields).toEqual({ sprint: 'customfield_10020', storyPoints: 'customfield_10016', startDate: 'customfield_10015' });
        const mapping = await mappingFor(w, imp, { kind: 'new', teamId: w.teamId, name: 'Alpine', keyPrefix: 'ALP' });
        expect(await reason(setImportMapping(owner, imp.id, { ...mapping, statuses: { nope: w.states.UNSTARTED } }, imp.version))).toBe('400 MAPPING_INVALID');
        imp = await setImportMapping(owner, imp.id, mapping, imp.version);

        fake.throttle = 1;
        fake.throttleOn = /search\/jql/;
        await requestDryRun(owner, imp.id, imp.version);
        mockQueued.length = 0;
        expect((await processImportDryRun({ tenantId: w.tenantId, importId: imp.id })).outcome).toBe('waiting');
        expect(mockQueued.map((q) => [q.name, q.opts?.delay])).toEqual([['pm-import-dry-run', 7_000]]);
        expect((await processImportDryRun({ tenantId: w.tenantId, importId: imp.id })).outcome).toBe('done');
        imp = await getWorkImport(owner, imp.id);
        expect(imp.status).toBe('CHECKED');
        // The comments beyond the twenty the search carries, and the histories in bulk.
        expect(fake.count(/\/issue\/\d+\/comment/)).toBeGreaterThan(0);
        expect(fake.count(/changelog\/bulkfetch/)).toBeGreaterThanOrEqual(Math.ceil(N / 100));
        // Nothing but the staged copy is written.
        expect(await prisma.workItem.count({ where: { tenantId: w.tenantId } })).toBe(0);

        const people = await listImportPeople(owner, imp.id);
        expect(people.flatMap((p) => (p.suggestedUserId ? [p.suggestedUserId] : [])).sort()).toEqual([w.users.owner!, w.users.member!].sort());
        const searches = fake.count(/search\/jql/);
        imp = await peopled(w, imp);
        // Planned again from the staged copy: the site is not read again.
        expect(fake.count(/search\/jql/)).toBe(searches);

        const dry = imp.dryRun!;
        const linkRefused = Object.fromEntries(Object.entries(want.linkRefused).filter(([, v]) => v > 0));
        const filesRefused = want.attachments - want.attachmentsOnWritten;
        expect(dry.rows).toBe(N);
        expect(dry.counts).toEqual({
            PROJECT: { CREATED: 1 },
            // The sprint still ahead, and the one version with a release date to come.
            CYCLE: { CREATED: 1 },
            MILESTONE: { CREATED: 1 },
            // ui, backend, API, "Sprint: Sprint 1" and "Version: v2.0".
            LABEL: { CREATED: 5 },
            WORK_ITEM: { CREATED: want.written, REFUSED: want.refused },
            COMMENT: { CREATED: want.commentsOnWritten },
            RELATION: { CREATED: want.relations.BLOCKS + want.relations.RELATES, REFUSED: Object.values(linkRefused).reduce((a, b) => a + b, 0) },
            ATTACHMENT: { CREATED: want.attachmentsOnWritten, ...(filesRefused ? { REFUSED: filesRefused } : {}) },
        });
        expect(dry.refused).toEqual({ ...want.refusedByCode, ...linkRefused, ...(filesRefused ? { ITEM_NOT_IMPORTED: filesRefused } : {}) });
        expect(dry.keys).toEqual({ kept: want.written, renumbered: 0 });
        expect(dry.changes).toBe(want.changes);
        const { severity, customer, ...counted } = want.left;
        expect(dry.notImported).toEqual({ worklogs: want.worklogs, votes: want.votes, comments: want.commentsBeyond, links: want.cloners, ...counted, customUnread: 0, estimates: want.estimates, hidden: 0 });
        expect(dry.leftFields).toEqual([{ name: 'Severity', column: null, count: severity }, { name: 'Customer', column: null, count: customer }]);
        // Their names are the site's: only the counts stand in the clear.
        expect(JSON.stringify((await prisma.workImport.findUniqueOrThrow({ where: { id: imp.id }, select: { dryRunCountsJson: true } })).dryRunCountsJson)).not.toMatch(/Severity|Customer/);
        expect(dry.attachmentBytes).toBeGreaterThan(0);
        expect((await listImportEntities(owner, imp.id, { outcome: 'PLANNED_REFUSED' })).rows.map((r) => r.code)).toContain('WOULD_CYCLE');
    });

    it('imports, stopped, resumed and throttled on the way: the counts are the dry run\'s', async () => {
        const owner = w.as('owner');
        await prisma.notification.deleteMany({ where: { tenantId: w.tenantId } });
        imp = await startImport(owner, imp.id, imp.version);
        mockQueued.length = 0;
        imp = await runChunks(w, imp.id, 3);
        imp = await stopImport(owner, imp.id, imp.version);
        expect(imp.status).toBe('STOPPED');
        imp = await resumeImport(owner, imp.id, imp.version);
        fake.throttle = 1;
        fake.throttleOn = /attachment\/content/;
        imp = await runChunks(w, imp.id);
        expect(imp).toMatchObject({ status: 'COMPLETED', failureCode: null });
        expect(imp.outcome!.counts).toEqual(imp.dryRun!.counts);
        expect(imp.outcome!.refused).toEqual(imp.dryRun!.refused);
        expect(imp.outcome!.changes).toBe(want.changes);
        expect(mockQueued.filter((q) => q.name === 'pm-import-write' && q.opts?.delay === 7_000)).toHaveLength(1);
        const refused = await refusedRowsCsv(owner, imp.id, 'en');
        expect(refused.body).toContain('LINK_OUTSIDE_IMPORT');
    });

    it('writes what Jira held: keys, parents, states, the cycle, the milestone, labels, relations, comments and history', async () => {
        const { tenantId } = w;
        const projectId = imp.project!.id;
        const items = await prisma.workItem.findMany({
            where: { tenantId, projectId, deletedAt: null },
            select: { id: true, number: true, parentId: true, stateCategory: true, cycleId: true, milestoneId: true, assigneeId: true, description: true, descriptionJson: true, createdAt: true, completedAt: true },
        });
        expect(items).toHaveLength(want.written);
        const n = new Map(items.map((i) => [i.number, i]));
        expect([n.get(8)!.parentId, n.get(14)!.parentId]).toEqual([n.get(1)!.id, n.get(13)!.id]);
        expect([2, 1, 5, 4].map((k) => n.get(k)!.stateCategory)).toEqual(['UNSTARTED', 'STARTED', 'DONE', 'DONE']);
        expect(n.get(1)!.createdAt.toISOString()).toBe('2025-01-01T01:00:00.000Z');
        const cycles = await prisma.cycle.findMany({ where: { tenantId, teamId: w.teamId } });
        expect(cycles.map((c) => c.name)).toEqual(['Sprint 2']);
        expect([n.get(2)!.cycleId, n.get(3)!.cycleId]).toEqual([cycles[0]!.id, null]);
        const milestones = await prisma.milestone.findMany({ where: { tenantId, projectId } });
        expect(milestones.map((m) => m.name)).toEqual(['v1.0']);
        expect(n.get(16)!.milestoneId).toBe(milestones[0]!.id);
        expect([n.get(1)!.assigneeId, n.get(4)!.assigneeId]).toEqual([w.users.member, null]);
        expect(JSON.stringify(n.get(19)!.descriptionJson)).not.toContain('javascript:');
        const labels = await prisma.label.findMany({ where: { tenantId }, select: { name: true } });
        expect(labels.map((l) => l.name).sort()).toEqual(['API', 'Sprint: Sprint 1', 'Version: v2.0', 'backend', 'ui']);
        const ofItems = { tenantId, workItem: { projectId } };
        const relations = await prisma.workItemRelation.groupBy({ by: ['type'], where: { tenantId }, _count: true });
        expect(Object.fromEntries(relations.map((r) => [r.type, r._count]))).toEqual(want.relations);
        expect(await prisma.pmComment.count({ where: { ...ofItems, deletedAt: null } })).toBe(want.commentsOnWritten);
        expect(await prisma.importedChange.count({ where: { tenantId } })).toBe(want.changes);

        // An item's history from its source, oldest first, read with the item's visibility.
        const { changes, source, next } = await listImportedChanges(w.as('member'), n.get(10)!.id);
        expect(changes.map((c) => [c.field, c.from, c.to])).toEqual([
            ['status', 'To Do', 'Done'],
            ['priority', 'Medium', 'High'],
        ]);
        expect([source, next]).toEqual([{ sourceKind: 'JIRA', sourceKey: 'ALP-10' }, null]);
        expect(changes[1]!.who).toBeNull();
        expect(await reason(listImportedChanges(small.as('owner'), n.get(10)!.id))).toMatch(/^404/);
    });

    it('took each attachment through the one media hop without the credential, and through the malware check; nobody hears of one', async () => {
        const { tenantId } = w;
        const media = fake.requests.filter((r) => r.url.startsWith('https://api.media.atlassian.com/'));
        expect(media.length).toBeGreaterThanOrEqual(want.attachmentsOnWritten);
        expect(media.filter((r) => r.authorized)).toEqual([]);
        const hosts = new Set(fake.requests.filter((r) => !r.url.endsWith('/rest/api/3/myself')).map((r) => new URL(r.url).hostname));
        expect([...hosts].sort()).toEqual([site.site, 'api.media.atlassian.com'].sort());

        const checks = mockQueued.filter((q) => q.name === 'pm-file-check').map((q) => String(q.data.uploadId));
        expect(checks).toHaveLength(want.attachmentsOnWritten);
        const files = () => prisma.attachment.findMany({ where: { tenantId, workItem: { projectId: imp.project!.id } }, select: { storedFile: { select: { check: true } } } });
        expect((await files()).map((a) => a.storedFile.check)).toEqual(checks.map(() => 'PENDING'));
        const system = await buildTenantSystemJobContext({ tenantId, job: 'pm-file-check' });
        // The first is found to be malware; the rest are clean.
        const [bad, ...good] = checks;
        await checkUpload(system, bad!, { scanner: { scan: async () => ({ kind: 'FOUND', engine: 'test', signature: 'Test.Signature' }) } });
        for (const id of good) await checkUpload(system, id, { scanner: { scan: async () => ({ kind: 'CLEAN', engine: 'test' }) } });
        expect((await files()).map((a) => a.storedFile.check).sort()).toEqual([...good.map(() => 'CLEAN'), 'QUARANTINED']);
        expect(fs.readdirSync(path.join(ROOT, 'staging')).filter((f) => f.startsWith('import-'))).toEqual([]);
        // The import's end and the held file ring its starter; no watcher hears of an imported file.
        const bells = await prisma.notification.findMany({ where: { tenantId }, select: { type: true, userId: true } });
        expect(bells.filter((b) => b.userId !== w.users.owner)).toEqual([]);
        expect(bells.map((b) => b.type).sort()).toEqual(['PM_FILE_QUARANTINED', 'PM_IMPORT_COMPLETED']);
    });

    /** "Import again" of the whole project, dry run and import. */
    async function again(previousImportId: string, corrected: Partial<JiraMapping> = {}): Promise<WorkImportDto> {
        const owner = w.as('owner');
        let next = await createJiraImport(owner, { sourceId, projectKey: 'ALP', previousImportId });
        expect(next.jira!.mapping).toEqual(imp.jira!.mapping);
        if (Object.keys(corrected).length > 0) next = await setImportMapping(owner, next.id, { ...next.jira!.mapping!, ...corrected }, next.version);
        next = await peopled(w, await dryRun(w, next));
        const planned = next.dryRun!.counts;
        next = await runChunks(w, (await startImport(owner, next.id, next.version)).id);
        expect(next).toMatchObject({ status: 'COMPLETED', failureCode: null });
        expect(next.outcome!.counts).toEqual(planned);
        return next;
    }

    it('an import again with nothing changed in Jira changes nothing', async () => {
        const counts = (await again(imp.id)).outcome!.counts;
        expect(counts).toMatchObject({
            WORK_ITEM: { UNCHANGED: want.written, REFUSED: want.refused },
            COMMENT: { UNCHANGED: want.commentsOnWritten },
            CYCLE: { UNCHANGED: 1 },
            MILESTONE: { UNCHANGED: 1 },
            RELATION: { UNCHANGED: want.relations.BLOCKS + want.relations.RELATES },
            ATTACHMENT: { UNCHANGED: want.attachmentsOnWritten },
        });
        const { tenantId } = w;
        expect(await prisma.workItem.count({ where: { tenantId, deletedAt: null } })).toBe(want.written);
        expect(await prisma.attachment.count({ where: { tenantId } })).toBe(want.attachmentsOnWritten);
        expect(await prisma.importedChange.count({ where: { tenantId } })).toBe(want.changes);
    });

    it('an undo deletes what the import made, and another import makes it anew as its corrected mapping says, links, files and all', async () => {
        const owner = w.as('owner');
        const now = await getWorkImport(owner, imp.id);
        await undoImport(owner, imp.id, { confirmation: 'ALP' }, now.version);
        await processImportUndo({ tenantId: w.tenantId, importId: imp.id });
        expect((await getWorkImport(owner, imp.id)).status).toBe('UNDONE');
        const { tenantId } = w;
        expect(await prisma.workItem.count({ where: { tenantId, deletedAt: null } })).toBe(0);
        const live = { tenantId, deletedAt: null } as const;
        const keysOf = async () => (await prisma.workItem.findMany({ where: live, select: { number: true }, orderBy: { number: 'asc' } })).map((i) => i.number);
        const priorities = Object.fromEntries(Object.keys(imp.jira!.mapping!.priorities).map((id) => [id, 'LOW' as const]));
        const remade = await again(imp.id, { priorities });
        const relations = want.relations.BLOCKS + want.relations.RELATES;
        expect(remade.outcome!.counts).toMatchObject({
            PROJECT: { CREATED: 1 },
            WORK_ITEM: { CREATED: want.written, REFUSED: want.refused },
            COMMENT: { CREATED: want.commentsOnWritten },
            MILESTONE: { CREATED: 1 },
            RELATION: { CREATED: relations },
            ATTACHMENT: { CREATED: want.attachmentsOnWritten },
        });
        expect(remade.dryRun!.keys).toEqual(imp.dryRun!.keys);
        expect(remade.project!.id).not.toBe(imp.project!.id);
        expect(await keysOf()).toHaveLength(want.written);
        expect(await prisma.workItem.count({ where: { ...live, projectId: remade.project!.id, priority: { notIn: ['LOW', 'NONE'] } } })).toBe(0);
        expect(await prisma.workItemRelation.count({ where: { tenantId, from: { deletedAt: null }, to: { deletedAt: null } } })).toBe(relations);
        expect(await prisma.attachment.count({ where: { tenantId, workItem: { deletedAt: null } } })).toBe(want.attachmentsOnWritten);
        expect(await prisma.importedChange.count({ where: { tenantId, workItem: { deletedAt: null } } })).toBe(want.changes);
        // Undone in its turn, what it made anew is its own to take back.
        await undoImport(owner, remade.id, { confirmation: 'ALP' }, (await getWorkImport(owner, remade.id)).version);
        await processImportUndo({ tenantId, importId: remade.id });
        expect((await getWorkImport(owner, remade.id)).undo).toEqual({ deleted: want.written, kept: 0, projectDeleted: true });
        expect((await verifyAuditChain(tenantId)).valid).toBe(true);
    });

    // ─── What stops an import ────────────────────────────────────────────────

    /** A Jira import of a small site into its own project, up to its dry run. */
    async function smallImport(prefix: string, setup: (f: FakeJiraSite) => void, jql: string | null = null): Promise<{ f: FakeJiraSite; imp: WorkImportDto; source: string }> {
        const s = buildJiraSite(200, { seed: 11 });
        const f = new FakeJiraSite(s);
        mockJira.current = f;
        const owner = small.as('owner');
        const source = (await connectJiraSource(owner, { site: s.site, email: s.email, token: s.token })).id;
        let i = await createJiraImport(owner, { sourceId: source, projectKey: 'ALP', jql });
        i = await setImportMapping(owner, i.id, await mappingFor(small, i, { kind: 'new', teamId: small.teamId, name: prefix, keyPrefix: prefix }), i.version);
        setup(f);
        return { f, imp: await dryRun(small, i), source };
    }

    it('a refused credential stops the dry run and marks the source; an answer it cannot read stops it too', async () => {
        const refused = await smallImport('REF', (f) => (f.refuse = true));
        expect(refused.imp).toMatchObject({ status: 'FAILED', failureCode: 'SOURCE_REFUSED' });
        expect((await listImportSources(small.as('owner'))).map((s) => s.refused)).toEqual([true]);
        // Connected again, it is no longer refused.
        const garbled = await smallImport('GAR', (f) => (f.garbleSearch = true));
        expect(garbled.imp).toMatchObject({ status: 'FAILED', failureCode: 'SOURCE_UNREADABLE' });
        expect((await listImportSources(small.as('owner'))).map((s) => s.refused)).toEqual([false]);
    });

    it('sends a JQL filter as given, and refuses an issue it brings from another project', async () => {
        const jql = 'project = ALP AND labels = backend ORDER BY key';
        const { f, imp: checked } = await smallImport('JQL', (fk) => (fk.extraIssues = [{ ...fk.fixture.issues[1]!, id: '99002', key: 'OTH-2' }]), jql);
        expect(checked.status).toBe('CHECKED');
        expect(checked.dryRun!.refused.OUTSIDE_PROJECT).toBe(1);
        expect(f.requests.find((r) => r.url.endsWith('/search/jql'))!.body).toMatchObject({ jql, maxResults: 100 });
    });

    it('reads a page again without the custom fields when they are too much for one answer, and says whose were not counted', async () => {
        const { f, imp: checked } = await smallImport('BIG', (fk) => (fk.tooLargeWith = new Set([LEFT_FIELD.customer])));
        expect(checked).toMatchObject({ status: 'CHECKED', dryRun: { rows: f.fixture.issues.length, leftFields: [], notImported: { customUnread: f.fixture.issues.length } } });
    });

    it('a scoped token is answered on the gateway, and the source reads there', async () => {
        const s = buildJiraSite(200);
        const f = new FakeJiraSite(s);
        f.scopedOnly = true;
        mockJira.current = f;
        const dto = await connectJiraSource(small.as('owner'), { site: s.site, email: s.email, token: s.token });
        const before = f.requests.length;
        await readImportSourceCatalogue(small.as('owner'), dto.id);
        const after = f.requests.slice(before);
        expect(after.length).toBeGreaterThan(0);
        expect(after.filter((r) => !r.url.startsWith(`https://api.atlassian.com/ex/jira/${s.cloudId}/`))).toEqual([]);
    });

    it('an attachment redirected anywhere but the media origin stops the import, and leaves no file behind', async () => {
        const { f, imp: checked } = await smallImport('EGR', () => undefined);
        f.mediaRedirectTo = () => 'https://169.254.169.254/latest/meta-data/';
        const ready = await peopled(small, checked);
        const run = await runChunks(small, (await startImport(small.as('owner'), ready.id, ready.version)).id);
        expect(run).toMatchObject({ status: 'FAILED', failureCode: 'SOURCE_EGRESS_REFUSED' });
        expect(f.requests.filter((r) => r.url.startsWith('https://169.254.169.254'))).toEqual([]);
        expect(await prisma.attachment.count({ where: { tenantId: small.tenantId } })).toBe(0);
        expect(await prisma.fileUpload.count({ where: { tenantId: small.tenantId } })).toBe(0);
        expect(fs.readdirSync(path.join(ROOT, 'staging')).filter((n) => n.startsWith('import-'))).toEqual([]);
        // Resumed once Jira answers as it should, it goes on where it stopped.
        f.mediaRedirectTo = null;
        const resumed = await resumeImport(small.as('owner'), run.id, run.version);
        expect(await runChunks(small, resumed.id)).toMatchObject({ status: 'COMPLETED' });
        expect(await prisma.attachment.count({ where: { tenantId: small.tenantId } })).toBe(1);
    });

    it('a removed source destroys its credential, and an import of it stops', async () => {
        // The project the import above made is here: another prefix is refused, not left aside.
        expect(await reason(smallImport('REM', () => undefined))).toBe('409 IMPORT_PROJECT_STILL_HERE');
        const { imp: checked, source } = await smallImport('EGR', () => undefined);
        await removeImportSource(small.as('owner'), source);
        expect(await prisma.importSource.findUniqueOrThrow({ where: { id: source }, select: { credentialEncrypted: true, credentialHint: true } })).toMatchObject({ credentialEncrypted: null });
        expect(await reason(readImportSourceCatalogue(small.as('owner'), source))).toMatch(/^404/);
        const stopped = await dryRun(small, checked, { fresh: true });
        expect(stopped).toMatchObject({ status: 'FAILED', failureCode: 'SOURCE_REMOVED' });
        expect(stopped.jira!.sourceRemoved).toBe(true);
    });

    it('a closed switch keeps Jira shut: no act, and no job reads or writes', async () => {
        const { imp: checked, source } = await smallImport('EGR', () => undefined);
        process.env.PM_IMPORT_JIRA = '0';
        try {
            expect(await reason(readImportSourceCatalogue(small.as('owner'), source))).toMatch(/^404/);
            expect(await reason(requestDryRun(small.as('owner'), checked.id, checked.version))).toMatch(/^404/);
            const before = mockJira.current as FakeJiraSite;
            const asked = before.requests.length;
            await prisma.workImport.update({ where: { id: checked.id }, data: { status: 'CHECKING' } });
            expect((await processImportDryRun({ tenantId: small.tenantId, importId: checked.id })).outcome).toBe('skipped');
            expect(before.requests).toHaveLength(asked);
            // What is kept can still be seen and removed.
            expect((await listImportSources(small.as('owner'))).map((s) => s.id)).toEqual([source]);
        } finally {
            process.env.PM_IMPORT_JIRA = '1';
        }
    });
});
