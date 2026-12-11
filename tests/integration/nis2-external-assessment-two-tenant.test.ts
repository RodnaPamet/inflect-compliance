/**
 * External NIS2 assessment intake under two tenants (#6287, epic #6286).
 *
 * Through the real usecases and the real extraction service with RLS live:
 * tenant B cannot list, read, upload into, remove from or re-read tenant A's
 * assessment; B's extraction of A's file finds nothing to do; B reads none of
 * A's passages; and the database refuses a B row that points at A's stored
 * file or A's assessment even when the usecase is bypassed. The passages A's
 * file yields are encrypted at rest. An archive (#6294) is held the same way:
 * B's unpack of A's archive does nothing, B reads none of A's archives, the
 * database refuses a B archive naming A's file or assessment, and A's own
 * unpack takes the documents in through the upload intake.
 */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { createHash, randomUUID } from 'crypto';
import { DB_URL, DB_AVAILABLE } from './db-helper';
import {
    addNis2ExternalAssessmentFiles,
    createNis2ExternalAssessment,
    getNis2ExternalAssessment,
    listNis2ExternalAssessments,
    removeNis2ExternalAssessmentFile,
    rereadNis2ExternalAssessmentFile,
} from '@/app-layer/usecases/nis2-external-assessment';
import { extractNis2ExternalFile } from '@/app-layer/services/nis2-external-extract';
import { unpackNis2ExternalArchive } from '@/app-layer/services/nis2-external-unpack';
import JSZip from 'jszip';
import { runInTenantContext } from '@/lib/db-context';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => ({ id: 'job' })) }));

const globalPrisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: DB_URL }),
    transactionOptions: TENANT_TX_OPTIONS,
});
const describeFn = DB_AVAILABLE ? describe : describe.skip;

const TAG = `nis2ext-${randomUUID().slice(0, 8)}`;
const A = `t-${TAG}-a`;
const B = `t-${TAG}-b`;
let USER_A = '';
let USER_B = '';

const ctxOf = (tenantId: string, userId: string) =>
    makeRequestContext('OWNER', { tenantId, userId, role: 'OWNER' });

const TEXT =
    'Information security policy. The board approves this policy annually. ' +
    'Incidents are reported to the CSIRT within 24 hours of detection.';
const BYTES = new TextEncoder().encode(TEXT);
const SHA = createHash('sha256').update(BYTES).digest('hex');

async function storedFile(tenantId: string, userId: string): Promise<string> {
    return (
        await globalPrisma.fileRecord.create({
            data: {
                tenantId,
                pathKey: `${tenantId}/${randomUUID()}.txt`,
                originalName: 'policy.txt',
                mimeType: 'text/plain',
                sizeBytes: BYTES.byteLength,
                sha256: SHA,
                status: 'STORED',
                scanStatus: 'CLEAN',
                uploadedByUserId: userId,
            },
        })
    ).id;
}

describeFn('External NIS2 assessment — tenant isolation', () => {
    let assessA = '';
    let assessB = '';
    let recordA = '';
    let recordB = '';
    let fileA = '';

    beforeAll(async () => {
        for (const id of [A, B]) {
            await globalPrisma.tenant.upsert({ where: { id }, update: {}, create: { id, name: id, slug: id } });
        }
        USER_A = (await globalPrisma.user.create({ data: { email: `${TAG}-a@example.test`, emailHash: `${TAG}-a` } })).id;
        USER_B = (await globalPrisma.user.create({ data: { email: `${TAG}-b@example.test`, emailHash: `${TAG}-b` } })).id;
        // The unpack job acts as the archive's uploader, read again from their membership.
        await globalPrisma.tenantMembership.create({ data: { tenantId: A, userId: USER_A, role: 'ADMIN', status: 'ACTIVE' } });

        assessA = (await createNis2ExternalAssessment(ctxOf(A, USER_A), { title: 'Client A' })).id;
        assessB = (await createNis2ExternalAssessment(ctxOf(B, USER_B), { title: 'Client B' })).id;
        recordA = await storedFile(A, USER_A);
        recordB = await storedFile(B, USER_B);
        fileA = (
            await globalPrisma.nis2ExternalAssessmentFile.create({
                data: { tenantId: A, assessmentId: assessA, fileRecordId: recordA, originalName: 'policy.txt' },
            })
        ).id;
    });

    afterAll(async () => {
        if (USER_A) {
            await globalPrisma.nis2ExternalAssessment.deleteMany({ where: { tenantId: { in: [A, B] } } });
            await globalPrisma.tenantMembership.deleteMany({ where: { tenantId: { in: [A, B] } } });
            await globalPrisma.fileRecord.deleteMany({ where: { tenantId: { in: [A, B] } } });
            await deleteAuditRowsForTenants(globalPrisma, A);
            await deleteAuditRowsForTenants(globalPrisma, B);
            await globalPrisma.user.deleteMany({ where: { id: { in: [USER_A, USER_B] } } });
            await globalPrisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        }
        await globalPrisma.$disconnect();
    });

    it("B's extraction of A's file finds nothing to do and writes nothing", async () => {
        const result = await extractNis2ExternalFile(
            { tenantId: B, fileId: fileA },
            { readBytes: async () => BYTES },
        );
        expect(result.outcome).toBe('NOT_PENDING');
        const row = await globalPrisma.nis2ExternalAssessmentFile.findUnique({ where: { id: fileA } });
        expect(row?.status).toBe('PENDING');
    });

    it("A's extraction reads the file into passages, encrypted at rest (positive control)", async () => {
        const result = await extractNis2ExternalFile(
            { tenantId: A, fileId: fileA },
            { readBytes: async () => BYTES },
        );
        expect(result.outcome).toBe('READY');
        expect(result.chunks).toBeGreaterThan(0);

        const row = await globalPrisma.nis2ExternalAssessmentFile.findUnique({ where: { id: fileA } });
        expect(row).toMatchObject({ status: 'READY', statusReason: null });
        expect(row?.chunkCount).toBe(result.chunks);

        const raw = await globalPrisma.nis2ExternalAssessmentChunk.findMany({ where: { fileId: fileA } });
        expect(raw.length).toBe(result.chunks);
        for (const c of raw) expect(c.text).toMatch(/^v[12]:/);

        const readable = await runInTenantContext(ctxOf(A, USER_A), (db) =>
            db.nis2ExternalAssessmentChunk.findMany({ where: { fileId: fileA } }),
        );
        expect(readable.map((c) => c.text).join(' ')).toContain('CSIRT within 24 hours');
    });

    it("B's list and read see none of A's assessment", async () => {
        const listB = await listNis2ExternalAssessments(ctxOf(B, USER_B));
        expect(listB.map((r) => r.id)).toEqual([assessB]);
        await expect(getNis2ExternalAssessment(ctxOf(B, USER_B), assessA)).rejects.toThrow(/not found/i);

        const detailA = await getNis2ExternalAssessment(ctxOf(A, USER_A), assessA);
        expect(detailA.files.map((f) => f.id)).toEqual([fileA]);
    });

    it("B reads none of A's passages or file rows", async () => {
        const chunks = await runInTenantContext(ctxOf(B, USER_B), (db) =>
            db.nis2ExternalAssessmentChunk.findMany({ where: { fileId: fileA } }),
        );
        expect(chunks).toEqual([]);
        const files = await runInTenantContext(ctxOf(B, USER_B), (db) =>
            db.nis2ExternalAssessmentFile.findMany({ where: { assessmentId: assessA } }),
        );
        expect(files).toEqual([]);
    });

    it("B cannot upload into, remove from or re-read A's assessment", async () => {
        const file = new File([BYTES], 'b.txt', { type: 'text/plain' });
        await expect(addNis2ExternalAssessmentFiles(ctxOf(B, USER_B), assessA, [file])).rejects.toThrow(/not found/i);
        await expect(removeNis2ExternalAssessmentFile(ctxOf(B, USER_B), assessA, fileA)).rejects.toThrow(/not found/i);
        await expect(rereadNis2ExternalAssessmentFile(ctxOf(B, USER_B), assessA, fileA)).rejects.toThrow(/not found/i);
        // Naming its own assessment does not reach A's file either.
        await expect(removeNis2ExternalAssessmentFile(ctxOf(B, USER_B), assessB, fileA)).rejects.toThrow(/not found/i);
        expect(await globalPrisma.nis2ExternalAssessmentFile.count({ where: { id: fileA } })).toBe(1);
    });

    it("the database refuses a B row pointing at A's stored file or A's assessment", async () => {
        await expect(
            runInTenantContext(ctxOf(B, USER_B), (db) =>
                db.nis2ExternalAssessmentFile.create({
                    data: { tenantId: B, assessmentId: assessB, fileRecordId: recordA, originalName: 'x' },
                }),
            ),
        ).rejects.toThrow();
        // Even the global client cannot join across tenants: the composite FK holds.
        await expect(
            globalPrisma.nis2ExternalAssessmentFile.create({
                data: { tenantId: B, assessmentId: assessA, fileRecordId: recordB, originalName: 'x' },
            }),
        ).rejects.toThrow();
        expect(await globalPrisma.nis2ExternalAssessmentFile.count({ where: { tenantId: B } })).toBe(0);
    });

    it('the database refuses a READY row with no passages, and a reason on a READY row', async () => {
        const row = await globalPrisma.nis2ExternalAssessmentFile.create({
            data: { tenantId: B, assessmentId: assessB, fileRecordId: recordB, originalName: 'b.txt' },
        });
        await expect(
            globalPrisma.nis2ExternalAssessmentFile.update({ where: { id: row.id }, data: { status: 'READY' } }),
        ).rejects.toThrow();
        await expect(
            globalPrisma.nis2ExternalAssessmentFile.update({ where: { id: row.id }, data: { status: 'FAILED' } }),
        ).rejects.toThrow();
        await globalPrisma.nis2ExternalAssessmentFile.delete({ where: { id: row.id } });
    });

    it("removing A's file deletes its passages and keeps the stored file", async () => {
        await removeNis2ExternalAssessmentFile(ctxOf(A, USER_A), assessA, fileA);
        expect(await globalPrisma.nis2ExternalAssessmentFile.count({ where: { id: fileA } })).toBe(0);
        expect(await globalPrisma.nis2ExternalAssessmentChunk.count({ where: { fileId: fileA } })).toBe(0);
        expect(await globalPrisma.fileRecord.count({ where: { id: recordA } })).toBe(1);
    });

    describe('archives (#6294)', () => {
        let archiveA = '';
        let zipRecordA = '';
        let zipBytes: Buffer = Buffer.alloc(0);

        beforeAll(async () => {
            const zip = new JSZip();
            zip.file('policies/incident-procedure.txt', `${TEXT} Archive copy ${TAG}.`);
            zip.file('photo.png', 'not a document');
            zipBytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
            zipRecordA = (
                await globalPrisma.fileRecord.create({
                    data: {
                        tenantId: A,
                        pathKey: `${A}/${randomUUID()}.zip`,
                        originalName: 'dump.zip',
                        mimeType: 'application/zip',
                        sizeBytes: zipBytes.byteLength,
                        sha256: createHash('sha256').update(zipBytes).digest('hex'),
                        status: 'STORED',
                        scanStatus: 'CLEAN',
                        uploadedByUserId: USER_A,
                    },
                })
            ).id;
            archiveA = (
                await globalPrisma.nis2ExternalAssessmentArchive.create({
                    data: { tenantId: A, assessmentId: assessA, fileRecordId: zipRecordA, originalName: 'dump.zip', uploadedById: USER_A },
                })
            ).id;
        });

        it("B's unpack of A's archive finds nothing to do", async () => {
            const result = await unpackNis2ExternalArchive(
                { tenantId: B, archiveId: archiveA },
                { readArchive: async () => zipBytes },
            );
            expect(result.outcome).toBe('NOT_PENDING');
            const row = await globalPrisma.nis2ExternalAssessmentArchive.findUnique({ where: { id: archiveA } });
            expect(row?.status).toBe('PENDING');
        });

        it("B reads none of A's archives", async () => {
            const rows = await runInTenantContext(ctxOf(B, USER_B), (db) =>
                db.nis2ExternalAssessmentArchive.findMany({ where: { assessmentId: assessA } }),
            );
            expect(rows).toEqual([]);
        });

        it("the database refuses a B archive naming A's stored file or A's assessment", async () => {
            await expect(
                runInTenantContext(ctxOf(B, USER_B), (db) =>
                    db.nis2ExternalAssessmentArchive.create({
                        data: { tenantId: B, assessmentId: assessB, fileRecordId: zipRecordA, originalName: 'x.zip', uploadedById: USER_B },
                    }),
                ),
            ).rejects.toThrow();
            await expect(
                globalPrisma.nis2ExternalAssessmentArchive.create({
                    data: { tenantId: B, assessmentId: assessA, fileRecordId: recordB, originalName: 'x.zip', uploadedById: USER_B },
                }),
            ).rejects.toThrow();
            expect(await globalPrisma.nis2ExternalAssessmentArchive.count({ where: { tenantId: B } })).toBe(0);
        });

        it('the database refuses an UNPACKED archive that took nothing, and a FAILED one with no reason', async () => {
            const row = await globalPrisma.nis2ExternalAssessmentArchive.create({
                data: { tenantId: B, assessmentId: assessB, fileRecordId: recordB, originalName: 'b.zip', uploadedById: USER_B },
            });
            await expect(
                globalPrisma.nis2ExternalAssessmentArchive.update({ where: { id: row.id }, data: { status: 'UNPACKED' } }),
            ).rejects.toThrow();
            await expect(
                globalPrisma.nis2ExternalAssessmentArchive.update({ where: { id: row.id }, data: { status: 'FAILED' } }),
            ).rejects.toThrow();
            await globalPrisma.nis2ExternalAssessmentArchive.delete({ where: { id: row.id } });
        });

        it("A's unpack takes the document in through the upload intake and names the rest", async () => {
            const result = await unpackNis2ExternalArchive(
                { tenantId: A, archiveId: archiveA },
                { readArchive: async () => zipBytes },
            );
            expect(result).toMatchObject({ outcome: 'UNPACKED', entries: 2, added: 1, refused: 1 });

            const detail = await getNis2ExternalAssessment(ctxOf(A, USER_A), assessA);
            expect(detail.files.map((f) => f.originalName)).toContain('policies/incident-procedure.txt');
            const archive = detail.archives.find((a) => a.id === archiveA);
            expect(archive).toMatchObject({ status: 'UNPACKED', addedCount: 1, refusedCount: 1 });
            expect(archive?.entries).toContainEqual({ name: 'photo.png', outcome: 'REFUSED', code: 'FILE_TYPE_NOT_ALLOWED' });

            // The document's stored file names its uploader, not the job.
            const taken = await globalPrisma.nis2ExternalAssessmentFile.findFirst({
                where: { assessmentId: assessA, originalName: 'policies/incident-procedure.txt' },
                select: { uploadedById: true, fileRecord: { select: { uploadedByUserId: true } } },
            });
            expect(taken).toEqual({ uploadedById: USER_A, fileRecord: { uploadedByUserId: USER_A } });
        });
    });
});
