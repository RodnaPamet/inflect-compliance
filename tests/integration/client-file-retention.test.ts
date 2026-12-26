/**
 * An audit firm sets how long a client's files are kept (Infleqt Audit, owner
 * decision 24), through the real usecases, the real sweep and purge, and the
 * local file store.
 */
import type { Prisma, PrismaClient } from '@prisma/client';
import JSZip from 'jszip';

import { prismaTestClient } from '../helpers/db';
import { evidenceRequestWorld, textFile, type Scene } from '../helpers/evidence-request-world';
import { getStorageProvider } from '@/lib/storage';
import { purgeClientFilesPastPeriod, purgeExpiredEvidenceOlderThan } from '@/app-layer/jobs/data-lifecycle';
import { runEvidenceRetentionSweep } from '@/app-layer/jobs/retention';
import { getClientFileRetention, setClientFileRetention } from '@/app-layer/usecases/client-file-retention';
import { getClientEvidenceRequest, uploadClientRequestFile } from '@/app-layer/usecases/client-evidence-requests';
import { copyEvidenceRequestsForward, getEvidenceRequest } from '@/app-layer/usecases/audit-evidence-requests';
import { exportEvidenceRequestsWorkbook } from '@/app-layer/usecases/evidence-request-export';
import { replaceEvidenceFile } from '@/app-layer/usecases/evidence';
import { archiveEvidence, unarchiveEvidence, updateEvidenceRetention } from '@/app-layer/usecases/evidence-retention';
import type { ClientFilesPastDue } from '@/lib/client/file-retention';

jest.setTimeout(120_000);

const prisma: PrismaClient = prismaTestClient();
const world = evidenceRequestWorld(prisma);
const partner = () => world.ctx('home', 'partner');
const tenantId = () => partner().tenantId;

const yearsAgo = (n: number, days = 0): Date => {
    const d = new Date();
    d.setUTCFullYear(d.getUTCFullYear() - n);
    d.setUTCDate(d.getUTCDate() - days);
    return d;
};
const plusYears = (d: Date, n: number): Date => {
    const out = new Date(d);
    out.setUTCFullYear(out.getUTCFullYear() + n);
    return out;
};
const reasonOf = async (p: Promise<unknown>) =>
    p.then(
        () => 'ALLOWED',
        (e: { details?: { reason?: string } }) => e.details?.reason ?? String(e),
    );

/** As if everything on the request had been uploaded then. */
async function uploadedAt(scene: Scene, at: Date): Promise<void> {
    const files = [(await itemOf(scene)).fileRecordId, (await templateOf(scene)).fileRecordId].filter((id) => id !== null);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.auditEvidenceRequestClientItem.updateMany({ where: { requestId: scene.request }, data: { createdAt: at } });
        await tx.auditEvidenceRequestTemplate.updateMany({ where: { requestId: scene.request }, data: { createdAt: at } });
        await tx.fileRecord.updateMany({ where: { id: { in: files } }, data: { createdAt: at } });
    });
}
const stored = (pathKey: string) => getStorageProvider().head(pathKey).then(() => true, () => false);
const itemOf = (s: Scene) => prisma.auditEvidenceRequestClientItem.findUniqueOrThrow({ where: { id: s.item }, include: { fileRecord: true } });
const templateOf = (s: Scene) => prisma.auditEvidenceRequestTemplate.findUniqueOrThrow({ where: { id: s.template }, include: { fileRecord: true } });
const evidenceOf = async (s: Scene) =>
    prisma.evidence.findUniqueOrThrow({ where: { id: (await itemOf(s)).promotedEvidenceId as string } });
const setPeriod = (years: number | null, expectedYears: number | null, confirmed?: ClientFilesPastDue) =>
    setClientFileRetention(partner(), { years, expectedYears, ...(confirmed ? { confirmed } : {}) });
const pastDue = async (years: number) => (await getClientFileRetention(partner(), { forYears: years })).pastDue;
const finishAudit = (s: Scene) => prisma.audit.update({ where: { id: s.audit }, data: { status: 'COMPLETED' } });
const purge = (now?: Date) => purgeClientFilesPastPeriod({ tenantId: tenantId(), now });
const purged = (rows: Array<{ purged: number }>) => rows.map((r) => r.purged);

beforeAll(world.open);
afterAll(async () => {
    const tenants = [tenantId(), world.ctx('sibling', 'partner').tenantId];
    await prisma.tenantSecuritySettings.deleteMany({ where: { tenantId: { in: tenants } } });
    await world.close();
    await prisma.$disconnect();
});
beforeEach(async () => {
    await prisma.tenantSecuritySettings.deleteMany({ where: { tenantId: tenantId() } });
    // What an earlier test accepted is no longer the period's.
    await prisma.evidence.updateMany({ where: { tenantId: tenantId() }, data: { retentionSetBy: 'PERSON' } });
});

describe('setting the period', () => {
    it('is a partner’s or manager’s own act, in an audit firm’s workspace only', async () => {
        await expect(setClientFileRetention(world.ctx('home', 'auditor'), { years: 3, expectedYears: null })).rejects.toMatchObject({ status: 403 });
        await expect(getClientFileRetention(world.ctx('home', 'manager'))).rejects.toMatchObject({ status: 403 });
        expect(await reasonOf(setClientFileRetention({ ...partner(), apiKeyId: 'key-1' }, { years: 3, expectedYears: null }))).toBe('NOT_A_PERSON');

        const { organizationId } = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId() } });
        await prisma.organization.update({ where: { id: organizationId! }, data: { productEdition: 'COMPLIANCE' } });
        try {
            expect(await reasonOf(setPeriod(3, null))).toBe('NOT_IN_EDITION');
            expect(await reasonOf(getClientFileRetention(partner()))).toBe('NOT_IN_EDITION');
        } finally {
            await prisma.organization.update({ where: { id: organizationId! }, data: { productEdition: 'AUDIT' } });
        }
        expect(await getClientFileRetention(partner())).toEqual({ years: null, pastDue: null });
    });

    it('names the period it read, and is audited with both', async () => {
        // A manager may set it as a partner does.
        await setClientFileRetention(world.ctx('home', 'answerer'), { years: 3, expectedYears: null });
        expect(await reasonOf(setPeriod(5, null))).toBe('CLIENT_FILE_RETENTION_CHANGED_MEANWHILE');
        await setPeriod(5, 3);
        expect(await setPeriod(5, 5)).toEqual({ years: 5, changed: false });
        const rows = await prisma.auditLog.findMany({
            where: { tenantId: tenantId(), action: 'CLIENT_FILE_RETENTION_CHANGED' },
            orderBy: { createdAt: 'asc' },
        });
        expect(rows.map((r) => r.detailsJson)).toEqual([
            expect.objectContaining({ before: { clientFileRetentionYears: null }, after: { clientFileRetentionYears: 3 } }),
            expect.objectContaining({ before: { clientFileRetentionYears: 3 }, after: { clientFileRetentionYears: 5 } }),
        ]);
    });

    it('the database holds 1 to 15', async () => {
        for (const bad of [0, 16]) {
            await expect(
                prisma.tenantSecuritySettings.create({ data: { tenantId: tenantId(), clientFileRetentionYears: bad } }),
            ).rejects.toThrow(/client_file_retention_years/);
        }
    });

    it('asks to confirm the files already past it, by number', async () => {
        const s = await world.scene('home', 'SUBMITTED');
        await uploadedAt(s, yearsAgo(4));
        // Live audit: nothing would go.
        expect(await pastDue(3)).toEqual({ requestFiles: 0, evidenceFiles: 0 });
        await finishAudit(s);
        expect(await pastDue(3)).toEqual({ requestFiles: 2, evidenceFiles: 0 });
        expect(await pastDue(5)).toEqual({ requestFiles: 0, evidenceFiles: 0 });

        expect(await reasonOf(setPeriod(3, null))).toBe('CLIENT_FILE_RETENTION_NOT_CONFIRMED');
        expect(await reasonOf(setPeriod(3, null, { requestFiles: 1, evidenceFiles: 0 }))).toBe('CLIENT_FILE_RETENTION_NOT_CONFIRMED');
        expect((await getClientFileRetention(partner())).years).toBeNull();
        await setPeriod(3, null, { requestFiles: 2, evidenceFiles: 0 });
        expect((await getClientFileRetention(partner())).years).toBe(3);
    });
});

describe('a file accepted into the evidence register', () => {
    it('gets its date at the acceptance, counted from the upload', async () => {
        await world.scene('home', 'OPEN');
        await setPeriod(3, null);
        const s = await world.scene('home', 'ACCEPTED');
        const item = await itemOf(s);
        expect(await evidenceOf(s)).toMatchObject({
            retentionPolicy: 'FIXED_DATE',
            retentionUntil: plusYears(item.createdAt, 3),
            retentionSetBy: 'CLIENT_PERIOD',
        });
    });

    it('gets no date without a period', async () => {
        await world.scene('home', 'OPEN');
        const s = await world.scene('home', 'ACCEPTED');
        expect(await evidenceOf(s)).toMatchObject({ retentionPolicy: 'NONE', retentionUntil: null, retentionSetBy: null });
    });

    it('is dated when the period is set, dated again when it changes, and undated when it is removed', async () => {
        const s = await world.scene('home', 'ACCEPTED');
        const { createdAt } = await itemOf(s);
        await setPeriod(2, null);
        expect((await evidenceOf(s)).retentionUntil).toEqual(plusYears(createdAt, 2));
        await setPeriod(7, 2);
        expect((await evidenceOf(s)).retentionUntil).toEqual(plusYears(createdAt, 7));
        // Evidence the client did not provide is not the period's.
        expect((await prisma.evidence.findUniqueOrThrow({ where: { id: s.linkedEvidence } })).retentionUntil).toBeNull();
        await setPeriod(null, 7);
        expect(await evidenceOf(s)).toMatchObject({ retentionPolicy: 'NONE', retentionUntil: null, retentionSetBy: null });
    });

    it('keeps a date a person set, or their choice of none', async () => {
        const s = await world.scene('home', 'ACCEPTED');
        await uploadedAt(s, yearsAgo(4));
        const { id } = await evidenceOf(s);
        const own = new Date('2031-05-01T00:00:00.000Z');
        await updateEvidenceRetention(partner(), id, { retentionUntil: own.toISOString(), retentionPolicy: 'FIXED_DATE' });
        await setPeriod(2, null);
        expect((await evidenceOf(s)).retentionUntil).toEqual(own);

        await updateEvidenceRetention(partner(), id, { retentionUntil: null, retentionPolicy: 'NONE' });
        await setPeriod(3, 2);
        expect((await evidenceOf(s)).retentionUntil).toBeNull();
    });

    it('is archived by the sweep, comes back under a longer period, and one a person brought back is left alone', async () => {
        const s = await world.scene('home', 'ACCEPTED');
        await uploadedAt(s, yearsAgo(4));
        expect(await pastDue(3)).toEqual({ requestFiles: 0, evidenceFiles: 1 });
        await setPeriod(3, null, { requestFiles: 0, evidenceFiles: 1 });
        await runEvidenceRetentionSweep({ tenantId: tenantId() });
        expect(await evidenceOf(s)).toMatchObject({ isArchived: true, expiredAt: expect.any(Date) });

        await setPeriod(10, 3);
        expect(await evidenceOf(s)).toMatchObject({ isArchived: false, expiredAt: null });

        await setPeriod(3, 10, { requestFiles: 0, evidenceFiles: 1 });
        await runEvidenceRetentionSweep({ tenantId: tenantId() });
        await unarchiveEvidence(partner(), (await evidenceOf(s)).id);
        await setPeriod(2, 3);
        expect(await evidenceOf(s)).toMatchObject({ isArchived: false, retentionUntil: null, retentionSetBy: 'PERSON' });
    });

    it('archived by hand, stays archived when a longer period, or none, ends the lapse', async () => {
        const s = await world.scene('home', 'ACCEPTED');
        await uploadedAt(s, yearsAgo(4));
        await archiveEvidence(partner(), (await evidenceOf(s)).id);
        const lapse = async (from: number | null) => {
            await setPeriod(3, from, { requestFiles: 0, evidenceFiles: 1 });
            await runEvidenceRetentionSweep({ tenantId: tenantId() });
            expect(await evidenceOf(s)).toMatchObject({ isArchived: true, expiredAt: expect.any(Date) });
        };
        await lapse(null);
        await setPeriod(10, 3);
        expect(await evidenceOf(s)).toMatchObject({ isArchived: true, expiredAt: null });
        await lapse(10);
        await setPeriod(null, 3);
        expect(await evidenceOf(s)).toMatchObject({ isArchived: true, expiredAt: null, retentionUntil: null });
    });

    it('is not asked about again once the sweep has archived it, and keeps its deletion date', async () => {
        const s = await world.scene('home', 'ACCEPTED');
        await uploadedAt(s, yearsAgo(6));
        await setPeriod(3, null, { requestFiles: 0, evidenceFiles: 1 });
        await runEvidenceRetentionSweep({ tenantId: tenantId() });
        const { expiredAt } = await evidenceOf(s);
        expect(await pastDue(5)).toEqual({ requestFiles: 0, evidenceFiles: 0 });
        await setPeriod(5, 3);
        expect(await evidenceOf(s)).toMatchObject({ isArchived: true, expiredAt });
    });

    it('counts from the upload of the file that replaced it, and takes the client’s own upload with it', async () => {
        const s = await world.scene('home', 'ACCEPTED');
        await uploadedAt(s, yearsAgo(4));
        const { id } = await evidenceOf(s);
        const original = (await itemOf(s)).fileRecord!;
        await replaceEvidenceFile(partner(), id, textFile('corrected'));
        const { fileRecord: current } = await prisma.evidence.findUniqueOrThrow({ where: { id }, include: { fileRecord: true } });

        expect(await pastDue(3)).toEqual({ requestFiles: 0, evidenceFiles: 0 });
        await setPeriod(3, null);
        expect(await evidenceOf(s)).toMatchObject({ retentionUntil: plusYears(current!.createdAt, 3), retentionSetBy: 'CLIENT_PERIOD' });
        await runEvidenceRetentionSweep({ tenantId: tenantId() });
        await finishAudit(s);
        await purgeExpiredEvidenceOlderThan({ tenantId: tenantId(), now: new Date(Date.now() + 366 * 86_400_000) });
        expect(await evidenceOf(s)).toMatchObject({ isArchived: false, expiredAt: null });
        expect([await stored(current!.pathKey), await stored(original.pathKey)]).toEqual([true, true]);

        await runEvidenceRetentionSweep({ tenantId: tenantId(), now: new Date(plusYears(current!.createdAt, 3).getTime() + 86_400_000) });
        const later = new Date(plusYears(current!.createdAt, 4).getTime() + 3 * 86_400_000);
        await purgeExpiredEvidenceOlderThan({ tenantId: tenantId(), now: later });
        await purge(later);
        expect(await prisma.evidence.count({ where: { id } })).toBe(0);
        expect([await stored(current!.pathKey), await stored(original.pathKey)]).toEqual([false, false]);
    });

    it('is dated again when its file is replaced while a period is in force, and comes back if it had lapsed', async () => {
        const s = await world.scene('home', 'ACCEPTED');
        await uploadedAt(s, yearsAgo(4));
        await setPeriod(3, null, { requestFiles: 0, evidenceFiles: 1 });
        await runEvidenceRetentionSweep({ tenantId: tenantId() });
        const { id } = await evidenceOf(s);
        await replaceEvidenceFile(partner(), id, textFile('newer'));
        const { fileRecord: current } = await prisma.evidence.findUniqueOrThrow({ where: { id }, include: { fileRecord: true } });
        expect(await evidenceOf(s)).toMatchObject({ retentionUntil: plusYears(current!.createdAt, 3), isArchived: false, expiredAt: null });

        // A date a person set is not moved.
        const own = new Date('2031-05-01T00:00:00.000Z');
        await updateEvidenceRetention(partner(), id, { retentionUntil: own.toISOString(), retentionPolicy: 'FIXED_DATE' });
        await replaceEvidenceFile(partner(), id, textFile('newest'));
        expect((await evidenceOf(s)).retentionUntil).toEqual(own);
    });

    it('its bytes go once the record is purged and the audit is over, even when somebody archived it first', async () => {
        const s = await world.scene('home', 'ACCEPTED');
        await uploadedAt(s, yearsAgo(4));
        await setPeriod(3, null, { requestFiles: 0, evidenceFiles: 1 });
        const { fileRecord } = await itemOf(s);
        expect(await stored(fileRecord!.pathKey)).toBe(true);
        const evidence = await evidenceOf(s);
        await prisma.evidence.update({ where: { id: evidence.id }, data: { isArchived: true } });
        await runEvidenceRetentionSweep({ tenantId: tenantId() });
        await finishAudit(s);
        // The register still stands for the file.
        expect(purged(await purge())).toEqual([0, 1]);
        expect((await itemOf(s)).fileRecordId).toBe(fileRecord!.id);

        const later = new Date(Date.now() + 366 * 86_400_000);
        await purgeExpiredEvidenceOlderThan({ tenantId: tenantId(), now: later });
        expect(await prisma.evidence.count({ where: { id: evidence.id } })).toBe(0);
        expect(purged(await purge(later))).toEqual([1, 0]);
        expect(await itemOf(s)).toMatchObject({ fileRecordId: null, deletedFileName: fileRecord!.originalName, fileDeletedAt: later });
        expect(await stored(fileRecord!.pathKey)).toBe(false);
    });
});

describe('the daily pass over request files', () => {
    it('deletes nothing without a period, before it, or on a live audit’s request', async () => {
        const s = await world.scene('home', 'SUBMITTED');
        await uploadedAt(s, yearsAgo(4));
        await setPeriod(3, null);
        expect(purged(await purge())).toEqual([0, 0]);

        await finishAudit(s);
        await setPeriod(5, 3);
        expect(purged(await purge())).toEqual([0, 0]);
        await setPeriod(null, 5);
        expect(purged(await purge())).toEqual([0, 0]);
        expect((await itemOf(s)).fileRecord?.status).toBe('STORED');
    });

    it.each(['the audit is completed', 'the audit is cancelled', 'the request is cancelled'])('deletes both kinds once %s', async (when) => {
        const s = await world.scene('home', 'SUBMITTED');
        await uploadedAt(s, yearsAgo(3, 1));
        await setPeriod(3, null);
        if (when.startsWith('the request')) {
            await prisma.auditEvidenceRequest.update({ where: { id: s.request }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledByUserId: s.auditor } });
        } else {
            await prisma.audit.update({ where: { id: s.audit }, data: { status: when.endsWith('completed') ? 'COMPLETED' : 'CANCELLED' } });
        }
        const item = await itemOf(s);
        const template = await templateOf(s);

        expect((await purgeClientFilesPastPeriod({ tenantId: tenantId(), dryRun: true })).map((r) => r.scanned)).toEqual([1, 1]);
        expect((await itemOf(s)).fileRecordId).toBe(item.fileRecordId);

        expect(purged(await purge())).toEqual([1, 1]);
        for (const file of [item.fileRecord!, template.fileRecord!]) {
            expect(await stored(file.pathKey)).toBe(false);
            expect(await prisma.fileRecord.findUniqueOrThrow({ where: { id: file.id } })).toMatchObject({ status: 'DELETED', deletedAt: expect.any(Date) });
        }
        expect(await templateOf(s)).toMatchObject({ fileRecordId: null, deletedFileName: template.fileRecord!.originalName, fileDeletedAt: expect.any(Date) });
        // Attested by count, one row a table; a second run finds nothing.
        const attested = await prisma.auditLog.findMany({
            where: { tenantId: tenantId(), action: 'DATA_PURGED', entity: { startsWith: 'AuditEvidenceRequest' }, createdAt: { gte: item.fileRecord!.updatedAt } },
            orderBy: { createdAt: 'desc' },
            take: 2,
        });
        expect(attested.map((r) => [r.entity, JSON.parse(r.details!)]).sort()).toEqual([
            ['AuditEvidenceRequestClientItem', expect.objectContaining({ purged: 1, basis: 'CLIENT_FILE_PERIOD' })],
            ['AuditEvidenceRequestTemplate', expect.objectContaining({ purged: 1, basis: 'CLIENT_FILE_PERIOD' })],
        ]);
        expect(purged(await purge())).toEqual([0, 0]);
    });

    it('the firm sees the name and the day; the client that it is no longer kept, with no date and no template', async () => {
        const s = await world.scene('home', 'SUBMITTED');
        await uploadedAt(s, yearsAgo(4));
        await setPeriod(3, null);
        await finishAudit(s);
        const name = (await itemOf(s)).fileRecord!.originalName;
        await purge();

        const firm = await getEvidenceRequest(partner(), s.request);
        expect(firm.clientItems[0]).toMatchObject({ fileName: name, sizeBytes: null, safety: null, fileDeletedAt: expect.any(String) });
        expect(firm.templates![0]).toMatchObject({ fileName: expect.stringContaining('template-'), safety: null, fileDeletedAt: expect.any(String) });

        // The export says so too, and next year's request starts without the template.
        const book = await exportEvidenceRequestsWorkbook(partner(), { view: 'TEAM', search: '', showFinished: true, state: { audit: [s.audit] } }, 'en');
        const documents = await (await JSZip.loadAsync(book.bytes)).file('xl/worksheets/sheet2.xml')!.async('string');
        expect(documents).toContain('File deleted');
        expect(documents.split(new Date().toISOString().slice(0, 10)).length - 1).toBe(2);
        const copy = await copyEvidenceRequestsForward(partner(), { fromAuditId: s.audit, toAuditId: s.nextAudit, requestIds: [s.request] });
        expect(copy.templatesCopied).toBe(0);

        const client = await getClientEvidenceRequest(world.ctx('home', 'manager'), s.request);
        expect(client.items[0]).toMatchObject({ fileName: name, fileDeleted: true, canDownload: false });
        expect(client.items[0]).not.toHaveProperty('fileDeletedAt');
        expect(client.templates).toEqual([]);
    });

    it('a template two requests share stays while a live request holds it', async () => {
        const s = await world.scene('home', 'SUBMITTED');
        const template = await templateOf(s);
        const next = await prisma.auditEvidenceRequest.create({
            data: { tenantId: tenantId(), auditId: s.nextAudit, number: 90, title: 'Next year', createdByUserId: s.auditor },
        });
        await prisma.auditEvidenceRequestTemplate.create({
            data: { tenantId: tenantId(), requestId: next.id, fileRecordId: template.fileRecordId, addedByUserId: s.auditor },
        });
        await uploadedAt(s, yearsAgo(4));
        await setPeriod(3, null);
        await finishAudit(s);
        await purge();
        expect((await templateOf(s)).fileRecordId).toBeNull();
        expect(await prisma.fileRecord.findUniqueOrThrow({ where: { id: template.fileRecordId! } })).toMatchObject({ status: 'STORED' });
    });

    it('follows each workspace’s own period, and never a firm that left the audit edition', async () => {
        const s = await world.scene('home', 'SUBMITTED');
        const sibling = await world.scene('sibling', 'SUBMITTED');
        await setPeriod(3, null);
        for (const scene of [s, sibling]) {
            await uploadedAt(scene, yearsAgo(4));
            await finishAudit(scene);
        }
        const { organizationId } = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId() } });
        await prisma.organization.update({ where: { id: organizationId! }, data: { productEdition: 'COMPLIANCE' } });
        try {
            expect(purged(await purge())).toEqual([0, 0]);
        } finally {
            await prisma.organization.update({ where: { id: organizationId! }, data: { productEdition: 'AUDIT' } });
        }
        // As the nightly job calls it: every workspace in one pass. The sibling set no period, then a longer one.
        await purgeClientFilesPastPeriod();
        expect((await itemOf(s)).fileRecordId).toBeNull();
        expect((await itemOf(sibling)).fileRecord?.status).toBe('STORED');
        const next = await world.scene('home', 'SUBMITTED');
        await uploadedAt(next, yearsAgo(4));
        await finishAudit(next);
        await setClientFileRetention(world.ctx('sibling', 'partner'), { years: 5, expectedYears: null });
        await purgeClientFilesPastPeriod();
        expect((await itemOf(next)).fileRecordId).toBeNull();
        expect((await itemOf(sibling)).fileRecord?.status).toBe('STORED');
    });

    it('the database lets a file go once, leaving its name, and never while the register holds it', async () => {
        const s = await world.scene('home', 'ACCEPTED');
        const gone = { fileRecordId: null, deletedFileName: 'x', fileDeletedAt: new Date() };
        await expect(prisma.auditEvidenceRequestClientItem.update({ where: { id: s.item }, data: gone })).rejects.toThrow(/IMMUTABLE/);
        await expect(
            prisma.auditEvidenceRequestTemplate.update({ where: { id: s.template }, data: { ...gone, deletedFileName: null } }),
        ).rejects.toThrow(/file_shape/);
        await prisma.auditEvidenceRequestTemplate.update({ where: { id: s.template }, data: gone });
        await expect(
            prisma.auditEvidenceRequestTemplate.update({ where: { id: s.template }, data: { deletedFileName: 'y' } }),
        ).rejects.toThrow(/IMMUTABLE/);
    });
});

it('a client may still add a file while a period is in force', async () => {
    const s = await world.scene('home', 'OPEN');
    await setPeriod(1, null);
    const item = await uploadClientRequestFile(world.ctx('home', 'manager'), s.request, textFile('after'), {});
    expect(item).toMatchObject({ fileDeleted: false });
});

describe('a period changed while a job is deleting by the old one', () => {
    /** Wait until a session waits for a lock with this statement. False when none did. */
    async function waits(statement: string, unless: () => boolean = () => false): Promise<boolean> {
        for (let i = 0; i < 300 && !unless(); i++) {
            const rows = await prisma.$queryRaw<Array<{ n: bigint }>>`
                SELECT count(*) AS n FROM pg_stat_activity
                 WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE ${`%${statement}%`}
                   AND pid <> pg_backend_pid()`;
            if (Number(rows[0].n) > 0) return true;
            await new Promise((r) => setTimeout(r, 10));
        }
        return false;
    }
    const deletionRecords = () => prisma.auditLog.count({ where: { tenantId: tenantId(), action: 'DATA_PURGED' } });

    it.each([['a longer one', 5], ['none', null]] as const)('to %s: the change is saved first, so request files stay and nothing is recorded', async (_what, years) => {
        const s = await world.scene('home', 'SUBMITTED');
        await uploadedAt(s, yearsAgo(2));
        await setPeriod(1, null);
        await finishAudit(s);
        const [item, template, records] = [await itemOf(s), await templateOf(s), await deletionRecords()];

        // Hold the settings row, so the real change stops between taking its lock and saving.
        let release = () => {};
        const held = new Promise<void>((r) => { release = r; });
        const holder = prisma.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT 1 FROM "TenantSecuritySettings" WHERE "tenantId" = ${tenantId()} FOR UPDATE`;
            await held;
        }, { timeout: 60_000 });
        await new Promise((r) => setTimeout(r, 100));
        const change = setPeriod(years, 1);
        expect(await waits('TenantSecuritySettings')).toBe(true);
        let done = false;
        const run = purge().finally(() => { done = true; });
        await waits('pg_advisory_xact_lock_shared', () => done);
        release();
        await holder;
        expect(await change).toEqual({ years, changed: true });

        expect(purged(await run)).toEqual([0, 0]);
        expect([(await itemOf(s)).fileRecordId, (await templateOf(s)).fileRecordId]).toEqual([item.fileRecordId, template.fileRecordId]);
        expect(await stored(item.fileRecord!.pathKey)).toBe(true);
        expect(await stored(template.fileRecord!.pathKey)).toBe(true);
        expect(await deletionRecords()).toBe(records);
    });

    /** Change the evidence row, and let `job` meet it before the change is saved. */
    async function meetsUnsaved<T>(id: string, data: Prisma.EvidenceUpdateInput, job: () => Promise<T>): Promise<T> {
        let started: Promise<T> | undefined;
        await prisma.$transaction(async (tx) => {
            await tx.evidence.update({ where: { id }, data });
            let done = false;
            started = job().finally(() => { done = true; });
            expect(await waits('"Evidence"', () => done)).toBe(true);
        }, { timeout: 60_000 });
        return started!;
    }

    it('an accepted file whose date moved is not archived, or recorded as expired', async () => {
        const s = await world.scene('home', 'ACCEPTED');
        const { id } = await evidenceOf(s);
        await prisma.evidence.update({ where: { id }, data: { retentionPolicy: 'FIXED_DATE', retentionSetBy: 'CLIENT_PERIOD', retentionUntil: yearsAgo(1) } });

        const later = plusYears(new Date(), 4);
        const swept = await meetsUnsaved(id, { retentionUntil: later }, () => runEvidenceRetentionSweep({ tenantId: tenantId() }));

        expect(swept).toMatchObject({ expired: 0, archived: 0 });
        expect(await evidenceOf(s)).toMatchObject({ isArchived: false, expiredAt: null, retentionUntil: later });
        expect(await prisma.auditLog.count({ where: { entityId: id, action: { in: ['EVIDENCE_EXPIRED', 'EVIDENCE_ARCHIVED'] } } })).toBe(0);
    });

    it('an archived one brought back is not deleted', async () => {
        const s = await world.scene('home', 'ACCEPTED');
        const { id } = await evidenceOf(s);
        const file = (await itemOf(s)).fileRecord!;
        await prisma.evidence.update({ where: { id }, data: { retentionPolicy: 'FIXED_DATE', retentionSetBy: 'CLIENT_PERIOD', isArchived: true, expiredAt: yearsAgo(2), retentionUntil: yearsAgo(2) } });

        const result = await meetsUnsaved(id, { isArchived: false, expiredAt: null }, () => purgeExpiredEvidenceOlderThan({ tenantId: tenantId() }));

        expect(result).toMatchObject({ purged: 0, blocked: 0, failed: 0 });
        expect(await evidenceOf(s)).toMatchObject({ id, isArchived: false });
        expect(await stored(file.pathKey)).toBe(true);
        expect(await prisma.auditLog.count({ where: { entityId: id, action: 'DATA_PURGED' } })).toBe(0);
    });
});
